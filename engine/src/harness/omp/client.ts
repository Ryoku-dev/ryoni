import { ompEnvironment } from "./environment";
import { harnessOff } from "../chat-state";
import { spawnHarness } from "../instructions";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import type { ChatImageBlock } from "../../chat-images";
import { parseMasked } from "../../secret-mask";

export type OmpFrame = { id?: string; type: string; [key: string]: unknown };
type Frame = OmpFrame;
type Listener = (frame: Frame) => void;
export type OmpModel = { id: string; provider: string; name?: string };
export class OmpError extends Error {}
export const ompOffMessage = "OMP is turned off in Settings › Other agents.";
export class OmpDisconnected extends OmpError {}
export class OmpModelUnavailable extends OmpError {}

function messageText(value: unknown, role: string) {
  const message = value as { role?: string; content?: unknown } | undefined;
  if (message?.role !== role) return "";
  if (typeof message.content === "string") return message.content.trim();
  return Array.isArray(message.content) ? message.content.flatMap(block => block?.type === "text" && typeof block.text === "string" ? [block.text] : []).join("").trim() : "";
}

const base = ["--mode", "rpc", "--no-tools", "--no-ui", "--no-extensions", "--no-title", "--no-judge", "--no-spotlight", "--no-prewalk", "--offline"];

export async function openOmp(cwd: string, flags: string[] = [], mode: "restricted" | "interactive" | "bot-tools" = "restricted", web = false, signal?: AbortSignal) {
  if (harnessOff("omp")) throw new OmpError(ompOffMessage);
  const restricted = [...base.filter(flag => !web || flag !== "--offline"), "--no-skills", "--no-rules", "--no-context-files"];
  const runtime = mode === "interactive" ? ["--mode", "rpc-ui", "--no-title"] :
    mode === "bot-tools" ? ["--mode", "rpc-ui", ...restricted.slice(2).filter(flag => flag !== "--no-ui")] : restricted;
  const child = spawnHarness("omp", [...runtime, ...flags], { cwd, env: ompEnvironment(cwd), signal, killSignal: "SIGKILL" });
  // Empty profiles can exit before the ready frame. Never send raw stderr to the desktop.
  let missingModel = false;
  const startup = createInterface({ input: child.stderr });
  startup.on("line", line => {
    if (line.includes("No default model selected.") || line.includes("No models available.")) missingModel = true;
  });
  const readers = new Set<Listener>();
  const errors = new AbortController();
  let chunks: { id: string; buffers: Buffer[]; count: number; bytes: number; size: number } | undefined;
  let next = 0;
  let disposed = false;
  function fail(message: string) { errors.abort(new OmpDisconnected(message)); }
  child.on("error", () => fail("OMP could not start."));
  child.stdin.on("error", () => fail("OMP closed the connection."));
  const closed = new Promise<void>(resolve => child.once("close", () => {
    fail("OMP closed the connection.");
    resolve();
  }));

  function emit(frame: Frame) { for (const listener of readers) listener(frame); }
  createInterface({ input: child.stdout }).on("line", line => {
    try {
      const frame = parseMasked(line) as Frame;
      if (frame.type !== "rpc_chunk" && !chunks) { emit(frame); return; }
      const { chunkId, index, count, byteLength, data } = frame;
      if (frame.type !== "rpc_chunk" || typeof chunkId !== "string" || typeof data !== "string"
        || typeof count !== "number" || !Number.isSafeInteger(count) || count < 2 || count > 128
        || typeof byteLength !== "number" || !Number.isSafeInteger(byteLength) || byteLength < 1 || byteLength > 64 * 1024 * 1024) throw new Error("Invalid OMP chunk");
      chunks ??= { id: chunkId, count, bytes: byteLength, buffers: [], size: 0 };
      if (chunks.id !== chunkId || chunks.count !== count || chunks.bytes !== byteLength || index !== chunks.buffers.length) throw new Error("Invalid OMP chunk sequence");
      const payload = Buffer.from(data, "base64");
      chunks.buffers.push(payload);
      chunks.size += payload.length;
      if (chunks.size > byteLength) throw new Error("Invalid OMP chunk size");
      if (chunks.buffers.length === count) {
        if (chunks.size !== byteLength) throw new Error("Incomplete OMP response");
        const data = Buffer.concat(chunks.buffers);
        chunks = undefined;
        emit(parseMasked(new TextDecoder("utf-8", { fatal: true }).decode(data)) as Frame);
      }
    } catch { fail("Ryoni could not read the OMP response."); }
  });

  function expect(predicate: (frame: Frame) => boolean, timeout: number | null = 10_000, signal?: AbortSignal) {
    return new Promise<Frame>((resolve, reject) => {
      const stop = AbortSignal.any([errors.signal, ...(timeout === null ? [] : [AbortSignal.timeout(timeout)]), ...(signal ? [signal] : [])]);
      function finish() { stop.removeEventListener("abort", abort); readers.delete(receive); }
      function abort() { finish(); reject(stop.reason); }
      function receive(frame: Frame) { if (predicate(frame)) { finish(); resolve(frame); } }
      if (stop.aborted) { abort(); return; }
      stop.addEventListener("abort", abort, { once: true });
      readers.add(receive);
    });
  }

  function send(frame: Frame) { if (!errors.signal.aborted) child.stdin.write(`${JSON.stringify(frame)}\n`); }

  async function request<T>(type: string, data: Record<string, unknown> = {}, timeout?: number) {
    const id = `ryoni-${++next}`;
    const response = expect(frame => frame.type === "response" && frame.id === id, timeout);
    send({ id, type, ...data });
    const result = await response.catch(error => {
      if (error instanceof Error && error.name === "TimeoutError") throw new OmpError("OMP took too long to respond. Try opening the conversation again.");
      throw error;
    });
    if (result.success !== true) {
      const reason = typeof result.error === "string" ? result.error : "";
      if (result.code === "session_busy" || /already (?:open|owned|running)|is held|in use by|session claim/i.test(reason)) throw new OmpError("This OMP session is open in another client. Close it there, then try again.");
      if (/restor\w*.*model|model.*(?:not found|unavailable)|no (?:models|api key for)/i.test(reason)) throw new OmpModelUnavailable("OMP could not select this model. Check its connection in Settings › OMP › Accounts.");
      if (/working director|cwd change|different (?:cwd|folder)/i.test(reason)) throw new OmpError("This conversation’s original workspace folder is unavailable.");
      if (type === "goal") {
        if (/goal mode is disabled/i.test(reason)) throw new OmpError("Enable Goal mode in OMP settings to start a goal.");
        if (/exit plan mode/i.test(reason)) throw new OmpError("Turn off Plan mode before starting or resuming a goal.");
        if (/already active|resume or drop the paused goal/i.test(reason)) throw new OmpError("Clear the current goal before setting a new one.");
        if (/no paused goal/i.test(reason)) throw new OmpError("There is no paused goal to resume.");
        if (/no-tools session/i.test(reason)) throw new OmpError("This OMP session has tools turned off, which disables Goal mode.");
        throw new OmpError("OMP could not update the goal.");
      }
      throw new OmpError("OMP could not complete the request.");
    }
    return (result.data ?? {}) as T;
  }

  async function turn(text: string, signal?: AbortSignal, images?: ChatImageBlock[]) {
    const id = `ryoni-${++next}`;
    if (signal?.aborted) throw signal.reason;
    const finished = expect(frame => frame.id === id && (frame.type === "prompt_result" || (frame.type === "response"
      && (frame.success === false || (frame.data as { agentInvoked?: boolean } | undefined)?.agentInvoked === false))), null, signal);
    send({ id, type: "prompt", message: text, images });
    const reply = await finished;
    if (reply.type === "response" && reply.success === true) return { local: true };
    if (reply.status !== "completed") {
      const failure = typeof reply.error === "string" ? reply.error : (reply.error as { message?: string } | undefined)?.message ?? "";
      const context = /request \((\d+) tokens\) exceeds the available context size \((\d+) tokens\)/i.exec(failure);
      if (context) throw new OmpError(`The provider’s context is ${Number(context[2]).toLocaleString()} tokens. This request needs ${Number(context[1]).toLocaleString()}. Choose a model with more context or reduce the project context in OMP settings.`);
      if (/unauthenticated|unauthorized|credential|invalid api key|api key required|status(?: code)? (?:401|403)/i.test(failure)) {
        throw new OmpError("The provider rejected this connection. Open Settings › OMP › Accounts to update it.");
      }
      if (/rate limit|too many requests|quota|status(?: code)? 429/i.test(failure)) throw new OmpError("The provider is rate-limited or out of quota. Try again later or choose another model.");
      if (/connection (?:closed|refused|reset)|timed out|status(?: code)? 50[0-9]/i.test(failure)) throw new OmpError("The model provider lost its connection. Try sending again.");
      if (reply.status === "aborted") throw new OmpError("OMP stopped this turn.");
      throw new OmpError("OMP could not finish the model turn. Check its model and credentials and try again.");
    }
    return { local: reply.agentInvoked === false };
  }

  async function prompt(text: string, signal?: AbortSignal, images?: ChatImageBlock[]) {
    let streamed = "";
    const collect = (frame: Frame) => {
      if (frame.type === "message_end") streamed = messageText(frame.message, "assistant") || streamed;
    };
    readers.add(collect);
    try {
      const result = await turn(text, signal, images);
      if (result.local) return "";
      const outcome = await request<{ text?: string }>("get_last_assistant_text").catch(() => undefined);
      if (streamed || outcome?.text?.trim()) return outcome?.text?.trim() || streamed;
      const { messages } = await request<{ messages?: unknown[] }>("get_messages");
      const transcript = messages ?? [];
      const from = transcript.findLastIndex(message => messageText(message, "user") === text.trim());
      return from < 0 ? "" : transcript.slice(from + 1).map(message => messageText(message, "assistant")).findLast(Boolean) ?? "";
    } finally { readers.delete(collect); }
  }

  async function close() {
    if (disposed) return;
    disposed = true;
    child.stdin.end();
    if (await Promise.race([closed.then(() => true), wait(1000, false, { ref: false })])) return;
    child.kill("SIGTERM");
    await Promise.race([closed, wait(1000)]);
  }

  try {
    // The first start on a fresh profile sets OMP up and took 2.5-10 s here; later starts take
    // under a second. 10 s turned a slow first visit to OMP settings into an error.
    const ready = await expect(frame => frame.type === "ready", 30_000);
    if (Array.isArray(ready.supportedProtocolVersions) && ready.supportedProtocolVersions.includes(2)) {
      await request("negotiate_protocol", { protocolVersion: 2 });
    }
    return { pid: child.pid, request, prompt, turn, send, close, closed, subscribe(listener: Listener) { readers.add(listener); return () => readers.delete(listener); } };
  } catch (error) {
    await close();
    if (missingModel) throw new OmpModelUnavailable("Connect an account in Settings › OMP.");
    throw error;
  } finally { startup.close(); child.stderr.resume(); }
}

// OMP needs a model to start RPC, even for /login. An explicit catalog entry can
// start an unsaved lookup without credentials. Never use this client for a turn.
// An empty profile only says it has no model after OMP has fully started, so every catalog open
// paid for two starts. Remember it until a sign-in is saved (forgetEmptyProfile).
let emptyProfile = false;
export function forgetEmptyProfile() { emptyProfile = false; }

export async function openOmpCatalog(cwd: string) {
  const fallback = ["--no-session", "--model", "ollama-cloud/gpt-oss:120b"];
  if (emptyProfile) return openOmp(cwd, fallback);
  try { return await openOmp(cwd, ["--no-session"]); }
  catch (error) {
    if (!(error instanceof OmpModelUnavailable)) throw error;
    emptyProfile = true;
    return openOmp(cwd, fallback);
  }
}

export type OmpClient = Awaited<ReturnType<typeof openOmp>>;

export function modelKey(model: OmpModel) { return { provider: model.provider, modelId: model.id }; }

export async function ompModels(client: OmpClient) {
  // The first catalog load on a cold OMP profile can outlast a regular RPC.
  return (await client.request<{ models: OmpModel[] }>("get_available_models", {}, 18_000)).models ?? [];
}
