import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import { createReadStream, mkdirSync } from "node:fs";
import { access, mkdir, readdir, rename, rm } from "node:fs/promises";
import { request, type IncomingMessage } from "node:http";
import { arch } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { pipeline } from "node:stream/promises";
import { createZstdDecompress } from "node:zlib";
import type { LocalMachine, LocalModelSettings, LocalStatus } from "../../../desktop/src/harness/local-api";
import { list, record, string } from "../harness/adapter";
import { OmpError } from "../harness/omp/client";
import { end, endStale as endLeftover, freePort, launch } from "./background";
import { downloadFile } from "./download";
import { shapeOf } from "./gguf";
import { command } from "./hardware";
import { onPath } from "./llama";
import { config, enginesFolder, localHome, modelsFolder, save, type OllamaModel } from "./store";

// Ollama (github.com/ollama/ollama, MIT) brings its own library of models, and models on its own servers for people
// who sign in. An Ollama that already runs on this computer is used as it is; otherwise Ryoni runs one of its own.
const feed = () => process.env.RYONI_OLLAMA_API || "https://api.github.com/repos/ollama/ollama/releases/latest";
export const site = () => (process.env.RYONI_OLLAMA_SITE || "https://ollama.com").replace(/\/+$/, "");
// a test must never find the Ollama of the person who runs it
const outside = () => process.env.RYONI_OLLAMA_OUTSIDE ?? (process.env.RYONI_ENGINE_HOME ? "" : "http://127.0.0.1:11434");
const folderOf = (tag: string) => join(enginesFolder, `ollama-${tag}`);
const pidFile = join(enginesFolder, "ollama.pid"), logFile = join(enginesFolder, "ollama.log"), mark = "RYONI_OWNS=ollama";

interface Install { kind: "own" | "path" | "outside"; bin?: string; version?: string }
const versionAt = (url: string) => fetch(`${url}/api/version`, { signal: AbortSignal.timeout(1500) }).then(async reply => reply.ok ? string(record(await reply.json()).version) : undefined, () => undefined);
async function installed(): Promise<Install | undefined> {
  const { ollama } = config();
  if (ollama?.tag) {
    const bin = join(folderOf(ollama.tag), "bin", "ollama");
    if (await access(bin, 1).then(() => true, () => false)) return { kind: "own", bin, version: ollama.tag.replace(/^v/, "") };
  }
  if (!outside()) return undefined;
  const version = await versionAt(outside());
  if (version) return { kind: "outside", version };
  const bin = await onPath("ollama");
  return bin ? { kind: "path", bin } : undefined;
}
export async function about() {
  const at = await installed();
  return { installed: !!at, system: at && at.kind !== "own" || undefined, version: at?.version, running: !!server || at?.kind === "outside" };
}

let release: { at: number; found: Promise<{ tag: string; file: string; url: string; size: number; sha256: string }> } | undefined;
export function newest(force = false) {
  if (!release || force || Date.now() - release.at > 6 * 3600_000) {
    const found = (async () => {
      const reply = await fetch(feed(), { signal: AbortSignal.timeout(20_000), headers: { accept: "application/vnd.github+json" } }).catch(() => undefined);
      if (!reply?.ok) throw new OmpError(reply?.status === 403 || reply?.status === 429 ? "GitHub is limiting requests from this connection. Try again in an hour." : "Could not reach GitHub for Ollama. Check the connection and try again.");
      const about = record(await reply.json()), tag = string(about.tag_name) ?? "", file = `ollama-linux-${arch() === "arm64" ? "arm64" : "amd64"}.tar.zst`;
      const asset = list(about.assets).map(record).find(row => row.name === file), url = string(asset?.browser_download_url), sha256 = /^sha256:([0-9a-f]{64})$/.exec(string(asset?.digest) ?? "")?.[1];
      if (!/^v[\w.-]{1,40}$/.test(tag) || !url || !sha256 || typeof asset?.size !== "number") throw new OmpError("GitHub’s list of Ollama releases could not be read.");
      return { tag, file, url, size: asset.size, sha256 };
    })();
    release = { at: Date.now(), found };
    // the page asks every second: a failure is worth another try in a minute, not at once
    found.catch(() => { if (release?.found === found) release.at -= 6 * 3600_000 - 60_000; });
  }
  return release.found;
}

export async function install(machine: LocalMachine, job: { signal: AbortSignal; received(bytes: number): void; size(bytes: number): void; checking(): void }) {
  const { tag, file, url, size, sha256 } = await newest(true), archive = join(enginesFolder, file), target = folderOf(tag), incoming = `${target}.incoming`;
  job.size(size);
  await mkdir(enginesFolder, { recursive: true, mode: 0o700 });
  await downloadFile({ url, path: archive, size, sha256, signal: job.signal, received: job.received, checking: job.checking });
  await rm(incoming, { recursive: true, force: true });
  await mkdir(incoming, { recursive: true });
  try {
    // most of the download serves NVIDIA cards only: 2.6 GB that would lie here unused. Node unpacks it, as not every system has zstd
    const tar = spawn("tar", ["-xf", "-", "-C", incoming, "--no-same-owner", ...(machine.gpus.some(gpu => gpu.vendor === "nvidia") ? [] : ["--exclude=lib/ollama/cuda_*"])], { stdio: ["pipe", "ignore", "ignore"] });
    const over = new Promise<void>((resolve, reject) => { tar.once("error", reject); tar.once("close", (code, signal) => code === 0 ? resolve() : reject(new Error(`tar ended with ${code ?? signal}`))); });
    // tar ends at the archive's last block, sometimes before its input is closed: whether it unpacked is what tar says itself
    const fed = pipeline(createReadStream(archive), createZstdDecompress(), tar.stdin, { signal: job.signal })
      .catch(error => { if (!["ERR_STREAM_PREMATURE_CLOSE", "EPIPE"].includes(error.code)) throw error; });
    await Promise.all([fed, over]);
    await command(join(incoming, "bin", "ollama"), ["--version"], { timeout: 60_000, env: { ...process.env, HOME: incoming } }).catch(() => { throw new OmpError("This Ollama release does not start on this computer."); });
    await stop();
    await rm(target, { recursive: true, force: true });
    await rename(incoming, target);
  } finally { await rm(incoming, { recursive: true, force: true }); }
  save({ ollama: { tag, models: config().ollama?.models ?? join(modelsFolder(), "ollama") } }, true);
  await rm(archive, { force: true });
  for (const name of await readdir(enginesFolder)) if (name.startsWith("ollama-") && join(enginesFolder, name) !== target) await rm(join(enginesFolder, name), { recursive: true, force: true });
}

export async function remove() {
  const { ollama } = config();
  if (!ollama?.tag) throw new OmpError("This Ollama was installed outside Ryoni. Remove it the way you installed it.");
  await stop();
  save({ ollama: { models: ollama.models } }, true);
  await rm(folderOf(ollama.tag), { recursive: true, force: true });
}

// --- the server

let server: { child: ChildProcess; url: string } | undefined, starting: Promise<string> | undefined;
/** The address of the server Ryoni runs itself. */
export const running = () => server?.url;
/** It takes any key, so Ryoni's own never goes to it. */
export const key = "ollama";
const missing = "Ollama is not on this computer. Install it in Settings › Local models.";
/** The address of a server that answers now, without starting one. */
async function address() {
  if (server) return server.url;
  return (await installed())?.kind === "outside" ? outside() : undefined;
}
export async function up(): Promise<string> {
  const now = await address();
  if (now) return now;
  starting ??= (async () => {
    const at = await installed();
    if (!at?.bin) throw new OmpError(missing);
    mkdirSync(enginesFolder, { recursive: true, mode: 0o700 });
    endStale();
    const port = await freePort(Number(process.env.RYONI_OLLAMA_PORT ?? 7744)), url = `http://127.0.0.1:${port}`, { idle, loaded, reserve, ollama } = config();
    // the one Ryoni installed keeps its sign-in and models to itself; the person's own keeps using theirs
    const own = at.kind === "own", home = join(localHome, "ollama");
    if (own) mkdirSync(home, { recursive: true, mode: 0o700 });
    const env = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !own || !name.startsWith("OLLAMA_"))), ...(own ? { HOME: home, OLLAMA_MODELS: ollama!.models } : { OLLAMA_NOPRUNE: "1" }),
      OLLAMA_HOST: `127.0.0.1:${port}`, OLLAMA_KEEP_ALIVE: idle ? `${idle}m` : "-1", OLLAMA_MAX_LOADED_MODELS: String(loaded), OLLAMA_GPU_OVERHEAD: String(reserve), OLLAMA_NUM_PARALLEL: "1", RYONI_OWNS: "ollama" };
    const child = await launch(at.bin, ["serve"], { env, logFile, pidFile, health: `${url}/api/version` });
    if (!child) throw new OmpError("Ollama did not start. Install it again in Settings › Local models.");
    const mine = server = { child, url };
    child.once("exit", () => { if (server === mine) server = undefined; });
    return url;
  })().finally(() => { starting = undefined; });
  return starting;
}
export const endStale = () => endLeftover(pidFile, mark);
export async function stop() {
  await starting?.catch(() => undefined);
  const { child } = server ?? {};
  server = undefined;
  made.clear();
  await end(child, pidFile);
}

/** Loading and downloading stay silent for longer than fetch is willing to wait. */
const post = (url: string, body: unknown, signal: AbortSignal) => new Promise<IncomingMessage>((resolve, reject) => {
  const going = request(url, { method: "POST", signal, headers: { "content-type": "application/json" } }, resolve);
  going.once("error", error => reject(signal.aborted ? signal.reason : error));
  going.end(JSON.stringify(body));
});
const words = (said: unknown) => `Ollama: ${(string(said) ?? "it gave no reason.").slice(0, 400)}`;
async function call(path: string, body?: unknown, method = body ? "POST" : "GET") {
  const reply = await fetch(await up() + path, { method, body: body ? JSON.stringify(body) : undefined, headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(20_000) })
    .catch(() => { throw new OmpError("Ollama did not answer. Try again in a moment."); });
  const data = record(await reply.json().catch(() => ({})));
  if (!reply.ok) throw new OmpError(words(data.error));
  return data;
}

// --- its models

// "ollama/library/qwen3.5:9b": three parts, which no Hugging Face id has
export const ollamaId = (name: string) => `ollama/${name.includes("/") ? name : `library/${name}`}`;
export const isOllama = (id: string) => /^ollama\/.+\//.test(id);
export const nameOf = (id: string) => id.replace(/^ollama\/(library\/)?/, "");
/** Its name for one size from the library. A name from the page becomes part of a request, so it is checked. */
export function nameFrom(repo: unknown, tag: unknown) {
  if (typeof repo !== "string" || typeof tag !== "string" || !/^\w[\w.-]{0,79}\/\w[\w.-]{0,79}$/.test(repo) || !/^\w[\w.-]{0,79}$/.test(tag)) throw new OmpError("Choose a model from the list.");
  return `${repo.replace(/^library\//, "")}:${tag}`;
}

const known = new Map<string, OllamaModel | undefined>();
async function describe(row: Record<string, unknown>): Promise<OllamaModel | undefined> {
  const name = string(row.name)!, digest = string(row.digest) ?? "", key = `${name}@${digest}`;
  if (!known.has(key)) {
    const said = await call("/api/show", { model: name }), info = record(said.model_info), can = list(said.capabilities).map(String), levels = list(record(said.thinking).values);
    const named = levels.flatMap(level => level === false ? ["none"] : typeof level === "string" ? [level] : []), arch = string(info["general.architecture"]);
    known.set(key, can.length && !can.includes("completion") ? undefined : { name, digest, size: Number(row.size) || 0, quant: string(record(said.details).quantization_level) || undefined, shape: shapeOf(info as Parameters<typeof shapeOf>[0]),
      context: Number(info[`${arch}.context_length`]) || 32_768, tools: can.includes("tools"), vision: can.includes("vision"),
      ...(can.includes("thinking") ? levels.some(level => typeof level === "string") ? { thinking: "effort" as const, levels: named } : { thinking: "switch" as const, ...(levels.length && !levels.includes(false) ? { levels: [] } : {}) } : {}),
      ...(string(row.remote_host) ? { cloud: true as const } : {}) });
  }
  return known.get(key);
}
/** Take over what the server has now. True when that changed. */
export async function look() {
  if (!await address()) return false;
  try {
    const rows = list((await call("/api/tags")).models).map(record).filter(row => string(row.name) && !string(row.name)!.startsWith("ryoni/"));
    const now = (await Promise.all(rows.map(describe))).filter(row => !!row) as OllamaModel[];
    now.sort((a, b) => a.name < b.name ? -1 : 1);
    if (JSON.stringify(now) === JSON.stringify(config().ollamaModels ?? [])) return false;
    save({ ollamaModels: now }, true);
    return true;
  } catch { return false; }
}
/** What is listed: nothing any more once an Ollama from outside Ryoni is gone. */
export const models = async () => config().ollamaModels?.length && (config().ollama || await installed()) ? config().ollamaModels! : [];
export const ready = async () => !!await installed();

export async function pull(name: string, job: { signal: AbortSignal; received(bytes: number): void; size(bytes: number): void; checking(): void }) {
  const reply = await post(`${await up()}/api/pull`, { model: name }, job.signal), parts = new Map<string, { done: number; total: number }>();
  const sum = (key: "done" | "total") => [...parts.values()].reduce((total, part) => total + part[key], 0);
  let done = false;
  try {
    for await (const line of createInterface({ input: reply })) {
      let said: Record<string, unknown>;
      try { said = record(JSON.parse(line)); } catch { continue; }
      if (said.error) throw new OmpError(/not (?:exist|found)/i.test(String(said.error)) ? "Ollama’s library has no such model." : words(said.error));
      const digest = string(said.digest), status = string(said.status) ?? "";
      if (digest && typeof said.total === "number") { parts.set(digest, { done: Number(said.completed) || 0, total: said.total }); job.size(sum("total")); job.received(sum("done")); }
      else if (status.startsWith("verifying")) job.checking();
      else if (status === "success") done = true;
    }
  } catch (error) { job.signal.throwIfAborted(); throw error instanceof OmpError ? error : new OmpError("The download stopped. Check the connection, then resume."); }
  job.signal.throwIfAborted();
  if (!done) throw new OmpError("The download stopped. Check the connection, then resume.");
  await look();
}
/** What a download given up halfway left behind. An Ollama from outside Ryoni clears its own. */
export async function dropParts() {
  const folder = config().ollama?.models;
  if (folder && (await installed())?.kind === "own") for (const name of await readdir(join(folder, "blobs")).catch(() => [])) if (name.includes("-partial")) await rm(join(folder, "blobs", name), { force: true });
}

// Its OpenAI-style address takes no conversation length, and what it picks alone can be 4,096 tokens: less than Ryoni's
// own instructions. So chats use a second name for the same files that carries the settings.
export const ownName = (name: string) => name.startsWith("ryoni/") ? name : `ryoni/${name.replaceAll("/", "__")}`;
const made = new Map<string, string>();
const parameters = (context: number, { temperature, topP, topK, minP, gpuLayers }: LocalModelSettings) => Object.fromEntries(Object.entries({ num_ctx: context, temperature, top_p: topP, top_k: topK, min_p: minP, num_gpu: gpuLayers }).filter(([, value]) => value !== undefined));

/** Names in memory now, as the server lists them. */
export async function loaded(): Promise<Set<string>> {
  const url = await address();
  if (!url) return new Set();
  return fetch(`${url}/api/ps`, { signal: AbortSignal.timeout(5000) }).then(async reply => new Set(list(record(await reply.json()).models).map(row => string(record(row).name) ?? "")), () => new Set<string>());
}
/** Put a model in memory with its settings, and wait until it can answer. */
export async function load(name: string, context: number, settings: LocalModelSettings, signal: AbortSignal) {
  const url = await up(), own = ownName(name), wanted = parameters(context, settings), key = JSON.stringify([url, wanted, config().ollamaModels?.find(row => row.name === name)?.digest]);
  if (made.get(name) !== key) {
    await call("/api/create", { model: own, from: name, parameters: wanted, stream: false });
    made.set(name, key);
  }
  signal.throwIfAborted();
  const { idle } = config(), reply = await post(`${url}/api/generate`, { model: own, stream: false, keep_alive: idle ? `${idle}m` : -1 }, signal).catch(error => { signal.throwIfAborted(); throw new OmpError(server || !config().ollama?.tag ? words(error instanceof Error ? error.message : "") : "Ollama stopped while it loaded the model."); });
  let text = "";
  for await (const part of reply) text += part;
  if (reply.statusCode !== 200) {
    let said: unknown;
    try { said = record(JSON.parse(text)).error; } catch { /* said below */ }
    throw new OmpError(/more system memory|out of memory|requires more/i.test(String(said)) ? "There was not enough memory. Shorten the conversation length, choose a smaller size, or close other apps." : words(said));
  }
  return url;
}
/** Take one model, or every model Ryoni loaded, out of memory. What other apps loaded stays. */
export async function unload(name?: string) {
  const url = await address(), own = name && ownName(name);
  if (url) for (const row of await loaded()) if (own ? row === own : row.startsWith("ryoni/"))
    await fetch(`${url}/api/generate`, { method: "POST", body: JSON.stringify({ model: row, keep_alive: 0 }), signal: AbortSignal.timeout(20_000) }).then(reply => reply.arrayBuffer(), () => undefined);
}
export async function drop(name: string) {
  await call("/api/delete", { model: name }, "DELETE");
  await call("/api/delete", { model: ownName(name) }, "DELETE").catch(() => undefined);
  made.delete(name);
  await look();
}

// --- the account

let waiting: { url: string; until: number } | undefined, timer: NodeJS.Timeout | undefined;
/** Who is signed in, or the page that signs this computer in. Undefined when ollama.com could not say. */
async function whoami(): Promise<{ name: string; plan?: string } | { url: string } | undefined> {
  const reply = await fetch(`${await up()}/api/me`, { method: "POST", signal: AbortSignal.timeout(15_000) }).catch(() => undefined), said = record(await reply?.json().catch(() => ({})));
  const name = string(said.name), url = string(said.signin_url);
  if (reply?.ok && name) return { name: name.slice(0, 80), plan: string(said.plan)?.slice(0, 40) || undefined };
  // the page opens in the person's browser, so it has to be Ollama's own
  return reply?.status === 401 && url && URL.parse(url)?.origin === new URL(site()).origin ? { url } : undefined;
}
function settle(found: Awaited<ReturnType<typeof whoami>>) {
  if (!found) return false;
  const next = "name" in found ? found : undefined;
  if (next) { waiting = undefined; clearInterval(timer); }
  if (JSON.stringify(next) === JSON.stringify(config().ollamaAccount)) return false;
  save({ ollamaAccount: next }, true);
  return true;
}
export const account = (): NonNullable<LocalStatus["account"]> => config().ollamaAccount ?? (waiting && waiting.until > Date.now() ? { url: waiting.url } : {});
/** Ask again when the page opens: someone can sign in or out in a terminal too. True when that changed. */
export const checkAccount = async () => await address() ? settle(await whoami()) : false;
export async function signIn(changed: () => void) {
  const found = await whoami();
  if (!found) throw new OmpError("Could not reach ollama.com. Check the connection and try again.");
  if (settle(found)) changed();
  if ("name" in found) return;
  waiting = { url: found.url, until: Date.now() + 10 * 60_000 };
  clearInterval(timer);
  timer = setInterval(() => {
    if (!waiting || waiting.until < Date.now()) { cancelSignIn(); return; }
    void whoami().then(now => { if (waiting && settle(now)) changed(); }, () => undefined);
  }, Number(process.env.RYONI_OLLAMA_WAIT ?? 3000));
  timer.unref();
}
export const cancelSignIn = () => { waiting = undefined; clearInterval(timer); };
export async function signOut() {
  const reply = await fetch(`${await up()}/api/signout`, { method: "POST", signal: AbortSignal.timeout(15_000) }).catch(() => undefined);
  // 401 says this computer was signed out already
  if (!reply?.ok && reply?.status !== 401) throw new OmpError("Ollama could not sign out. Check the connection and try again.");
  save({ ollamaAccount: undefined }, true);
}
