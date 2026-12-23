import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import { chatImageBlock, maxToolImageBytes } from "../../chat-images";
import { parseMasked } from "../../secret-mask";
import { OmpError } from "../omp/client";
import { count, list, record, string, text, type HarnessAdapter, type HarnessEvents, type HarnessProbe, type HarnessStart, type ToolContent } from "../adapter";
import { harnessEnvironment, missing, readableFailure, retrying, run } from "../process";

// OpenCode runs as a local server: https://opencode.ai/docs/server/. Every chat gets its own, with a password, on loopback.
const name = "OpenCode";

/** The loopback port each running `opencode serve` listens on, by the pid Ryoni spawned. The 1.x npm
 *  launcher runs the real server as a child, so the ports chip drops the server by its port, not its pid. */
const ports = new Map<number, number>();
export const opencodePort = (pid?: number) => pid === undefined ? undefined : ports.get(pid);

export async function serve(cwd: string, config: Record<string, unknown>, extra: NodeJS.ProcessEnv, closed: (reason?: string) => void) {
  const password = randomBytes(24).toString("base64url");
  const child = spawn("opencode", ["serve", "--hostname", "127.0.0.1", "--port", "0"], { cwd, stdio: ["ignore", "pipe", "pipe"],
    env: harnessEnvironment(cwd, { ...extra, OPENCODE_SERVER_PASSWORD: password, OPENCODE_CONFIG_CONTENT: JSON.stringify({ autoupdate: false, share: "disabled", ...config }) }) });
  let over = false, failure: string | undefined;
  const stopped = new AbortController();
  const done = new Promise<void>(resolve => {
    const finish = (reason?: string) => { if (over) return; over = true; failure = reason; stopped.abort(); closed(reason); resolve(); };
    child.once("error", error => finish(missing(error) ? `${name} is not installed. Install it in Settings › Other agents.` : `Ryoni could not start ${name}.`));
    child.once("close", () => { if (child.pid !== undefined) ports.delete(child.pid); finish(); });
  });
  async function close() {
    if (over) return;
    child.kill("SIGTERM");
    if (!await Promise.race([done.then(() => true), wait(2000, false)])) child.kill("SIGKILL");
  }
  const address = await new Promise<string>((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => reject(new OmpError(`${name} took too long to start.`)), 30_000);
    const read = (data: Buffer) => {
      output = (output + data.toString()).slice(-4000);
      const found = /listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(output)?.[1];
      if (found) { clearTimeout(timer); resolve(found); }
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    void done.then(() => { clearTimeout(timer); reject(new OmpError(failure ?? `${name} closed while starting.`)); });
  }).catch(async error => { await close(); throw error; });
  if (child.pid !== undefined && !over) ports.set(child.pid, Number(new URL(address).port));
  const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
  // OpenCode 2 moved its API under /api and wraps replies in {data}; 1.x answers at the root
  const v2 = await fetch(address + "/api/config", { headers: { authorization }, signal: AbortSignal.timeout(5_000) })
    .then(reply => reply.ok && (reply.headers.get("content-type") ?? "").includes("json")).catch(() => false);
  async function api(path: string, body?: unknown, method = body === undefined ? "GET" : "POST", timeout = 45_000): Promise<unknown> {
    const response = await fetch(address + (v2 ? "/api" : "") + path, { method, headers: { authorization, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.any([stopped.signal, AbortSignal.timeout(timeout)]) });
    const reply = await response.text();
    if (!response.ok) throw new OmpError(readableFailure(name, string(record(record(safe(reply)).data).message) ?? string(record(record(safe(reply)).error).message) ?? `HTTP ${response.status}`));
    return safe(reply);
  }
  async function events(receive: (event: Record<string, unknown>) => void) {
    const response = await fetch(address + (v2 ? "/api" : "") + "/event", { headers: { authorization }, signal: stopped.signal });
    if (!response.body) throw new OmpError(`${name} closed unexpectedly.`);
    void (async () => {
      let rest = "";
      for await (const part of response.body!.pipeThrough(new TextDecoderStream()) as unknown as AsyncIterable<string>) {
        rest += part;
        const lines = rest.split("\n");
        rest = lines.pop() ?? "";
        for (const line of lines) if (line.startsWith("data:")) receive(record(safe(line.slice(5))));
      }
    })().catch(() => undefined).finally(() => { if (!over) void close(); });
  }
  return { pid: child.pid, api, events, close, v2 };
}

function safe(value: string): unknown { try { return parseMasked(value); } catch { return undefined; } }

async function probe(): Promise<HarnessProbe> {
  let version: string;
  try { version = await run("opencode", ["--version"]); }
  catch (error) { return { installed: !missing(error), models: [], problem: missing(error) ? undefined : "OpenCode did not start." }; }
  try {
    const server = await serve(homedir(), {}, {}, () => undefined);
    try {
      if (server.v2) {
        // 2.x fills its model catalog a few seconds after the server starts; wait for it rather than report none
        let rows: Record<string, unknown>[] = [];
        const deadline = Date.now() + 10_000;
        for (;;) {
          rows = list(record(await server.api("/model")).data).map(record);
          if (rows.length || Date.now() > deadline) break;
          await wait(500);
        }
        const def = record(record(await server.api("/model/default").catch(() => ({}))).data);
        const current = string(def.providerID) ? `${def.providerID}/${def.modelID ?? def.id}` : undefined;
        const models = rows.filter(row => row.type === "chat" && row.status !== "deprecated" && row.enabled !== false && record(row.capabilities).tools !== false)
          .map(row => ({ provider: String(row.providerID), id: String(row.modelID ?? row.id), name: string(row.name), context: count(record(row.limit).context) || undefined,
            efforts: list(row.variants).map(record).flatMap(variant => string(variant.id) ?? []),
            default: current ? current === `${row.providerID}/${row.modelID ?? row.id}` : false }));
        if (models.length) return { installed: true, version, signedIn: true, models };
        const connected = list(record(await server.api("/provider").catch(() => ({}))).data).map(record).flatMap(row => string(row.id) ?? []);
        return { installed: true, version, signedIn: false, models, problem: connected.length
          ? `OpenCode is signed in to ${connected.join(", ")} but offers no models that can use tools.` : "OpenCode has no providers yet." };
      }
      const { providers, default: defaults } = record(await server.api("/config/providers"));
      const current = string(record(await server.api("/config")).model);
      const models = list(providers).map(record).flatMap(provider => Object.values(record(provider.models)).map(record).filter(row => row.status !== "deprecated" && record(row.capabilities).toolcall !== false).map(row => ({
        provider: String(provider.id), id: String(row.id), name: string(row.name), context: count(record(row.limit).context) || undefined, efforts: Object.keys(record(row.variants)),
        default: current ? current === `${provider.id}/${row.id}` : record(defaults)[String(provider.id)] === row.id && provider === list(providers)[0] })));
      if (models.length) return { installed: true, version, signedIn: true, models };
      const connected = list(record(await server.api("/provider").catch(() => ({}))).connected).flatMap(id => string(id) ?? []);
      return { installed: true, version, signedIn: false, models, problem: connected.length
        ? `OpenCode is signed in to ${connected.join(", ")} but offers no models that can use tools.` : "OpenCode has no providers yet." };
    } finally { await server.close(); }
  } catch { return { installed: true, version, models: [], problem: "OpenCode did not answer." }; }
}

const names: Record<string, string> = { patch: "edit", apply_patch: "edit", multiedit: "edit", glob: "find", list: "ls", shell: "bash", websearch: "web_search", webfetch: "fetch", todowrite: "todo", todoread: "todo" };
const args = (input: Record<string, unknown>) => input.filePath ? { ...input, path: input.filePath } : input.description && input.prompt ? { ...input, task: input.description } : input;
const modelRef = (model: { provider: string; id: string }, effort?: string) => ({ providerID: model.provider, id: model.id, ...(effort ? { variant: effort } : {}) });
// OpenCode 2 reports tool output as typed content parts instead of one string
const toolContent = (rows: unknown[]): ToolContent[] => rows.map(record).flatMap(part => part.type === "text" ? text(String(part.text ?? ""))
  : part.type === "file" ? (() => { const image = chatImageBlock({ mimeType: String(part.mime), data: String(part.uri).replace(/^data:[^,]*,/, "") }, maxToolImageBytes); return image ? [image] : []; })() : []);

async function start(options: HarnessStart, events: HarnessEvents) {
  const bare = options.builtins !== "all", agent = bare || options.persona ? "ryoni" : undefined;
  const permission = bare ? { "*": "deny", "ryoni_*": "allow", ...(options.builtins === "web" ? { websearch: "allow" } : {}) } : options.access === "full" ? { "*": "allow" }
    : options.access ? { "*": "allow", bash: "ask", edit: "ask", webfetch: "ask", task: "ask", external_directory: "ask", doom_loop: "ask", "ryoni_*": "ask" } : undefined;
  const server = await serve(options.cwd, {
    mcp: { ryoni: { type: "remote", url: options.tools.url, enabled: true, oauth: false, timeout: 3_600_000, headers: { Authorization: "Bearer {env:RYONI_TOOLS_TOKEN}" } } },
    ...(permission ? { permission } : {}), ...(options.skills.length && !bare ? { skills: { paths: options.skills } } : {}),
    ...(agent ? { agent: { ryoni: { mode: "primary", description: "A Ryoni bot", prompt: options.instructions, ...(permission ? { permission } : {}) } } } : {}),
  }, { RYONI_TOOLS_TOKEN: options.tools.token }, events.closed);
  const replies = new Set<string>(), counted = new Set<string>(), given = new Map<string, Record<string, unknown>>();
  let session = options.resume ?? "", titled = !!options.resume, active = false, failure: string | undefined, aborted = false;

  // A refused permission cancels the request, so its own reply can find it gone. That is not a failure to show.
  const answer = (path: string, body: unknown, gone = false) => void server.api(path, body).catch(() => gone || events.status(`${name} did not take the answer.`));
  let denied: string | undefined;
  async function permit(request: Record<string, unknown>) {
    const meta = record(request.metadata), tool = String(request.permission), call = String(record(request.tool).callID);
    let detail = string(meta.command) ?? string(meta.filepath);
    // For a connected tool it asks just before it tells what the tool was given.
    for (let tries = 0; !detail && request.tool && tries < 20 && !(detail = JSON.stringify(given.get(call))); tries++) await wait(50);
    const decision = await events.approve({ title: names[tool] ?? tool, detail: detail ?? list(request.patterns).join("\n") });
    answer(`/permission/${request.id}/reply`, { reply: decision === "deny" ? "reject" : decision }, decision === "deny");
  }
  async function question(request: Record<string, unknown>) {
    const asked = list(request.questions).map(record).map((row, index) => ({ id: String(index), question: String(row.question), multi: row.multiple === true,
      options: list(row.options).map(option => ({ label: String(record(option).label), description: string(record(option).description) })) }));
    const answers = await events.ask("OpenCode has a question", asked);
    if (!answers) return answer(`/question/${request.id}/reject`, {});
    answer(`/question/${request.id}/reply`, { answers: asked.map(row => { const given = answers.find(item => item.id === row.id); return [...given?.selectedOptions ?? [], ...(given?.customInput ? [given.customInput] : [])]; }) });
  }

  function part(value: Record<string, unknown>) {
    if (!replies.has(String(value.messageID))) return;
    const id = String(value.id);
    if (value.type === "text" && record(value.time).end) events.block("text", id, String(value.text));
    if (value.type === "reasoning" && record(value.time).end) events.block("thinking", id, String(value.text));
    if (value.type !== "tool") return;
    const state = record(value.state), tool = String(value.tool), call = String(value.callID);
    if (state.status === "pending") return;
    given.set(call, record(state.input));
    if (state.status === "running" || !counted.has(call)) { counted.add(call); events.toolStart({ id: call, name: names[tool] ?? tool, args: args(record(state.input)) }); }
    if (state.status === "running") { const output = string(record(state.metadata).output); if (output) events.toolUpdate(call, output); }
    if (state.status === "completed") events.toolEnd(call, { content: [...text(String(state.output ?? "")), ...list(state.attachments).map(record).flatMap<ToolContent>(file => {
      const image = chatImageBlock({ mimeType: file.mime, data: String(file.url).replace(/^data:[^,]*,/, "") }, maxToolImageBytes);
      return image ? [image] : [];
    })] });
    if (state.status === "error") events.toolEnd(call, { content: text(String(state.error ?? "")), isError: true });
  }

  function receive(event: Record<string, unknown>) {
    const data = record(event.properties);
    if (!session || (data.sessionID ?? record(data.info).sessionID) !== session) return;
    switch (event.type) {
      case "message.updated": {
        const info = record(data.info), id = String(info.id);
        if (info.role !== "assistant") return;
        if (!replies.has(id)) { replies.add(id); events.step(); }
        if (!record(info.time).completed || counted.has(id)) return;
        counted.add(id);
        const tokens = record(info.tokens), cache = record(tokens.cache);
        const used = { input: count(tokens.input) ?? 0, output: (count(tokens.output) ?? 0) + (count(tokens.reasoning) ?? 0), cacheRead: count(cache.read) ?? 0, cacheWrite: count(cache.write) ?? 0 };
        events.usage({ ...used, cost: count(info.cost), context: used.input + used.output + used.cacheRead + used.cacheWrite });
        return;
      }
      case "message.part.updated": part(record(data.part)); return;
      case "message.part.delta": if (replies.has(String(data.messageID)) && data.field === "text") events.delta(thoughts.has(String(data.partID)) ? "thinking" : "text", String(data.partID), String(data.delta)); return;
      case "permission.asked": void permit(data); return;
      case "question.asked": void question(data); return;
      case "todo.updated": events.todos([{ name: "", tasks: list(data.todos).map(record).map(row => ({ content: String(row.content),
        status: row.status === "in_progress" || row.status === "completed" ? row.status : row.status === "cancelled" ? "abandoned" : "pending" })) }]); return;
      case "session.status": { const status = record(data.status); events.status(status.type === "retry" ? retrying(name, string(status.message)) : undefined); return; }
      case "session.compacted": events.status("OpenCode shortened its memory of this chat."); return;
      case "session.error": {
        const error = record(data.error);
        if (error.name === "MessageAbortedError") aborted = true; else failure = string(record(error.data).message) ?? string(error.name) ?? "";
        return;
      }
      case "session.idle": if (active) { active = false; events.end(aborted ? { aborted } : failure !== undefined ? { error: failure } : {}); failure = undefined; aborted = false; }
    }
  }
  // OpenCode 2: explicit text/reasoning/tool events instead of message parts, and forms instead of questions
  const toolNames = new Map<string, string>();
  async function permit2(request: Record<string, unknown>) {
    const action = String(request.action);
    const detail = string(record(request.metadata).command) ?? list(request.resources).map(String).join("\n");
    const decision = await events.approve({ title: names[action] ?? action, detail });
    if (decision === "deny") denied = names[action] ?? action;
    answer(`/session/${session}/permission/${request.id}/reply`, { decision: decision === "deny" ? "reject" : decision }, decision === "deny");
  }
  async function form2(form: Record<string, unknown>) {
    const fields = list(form.fields).map(record).filter(field => !field.hidden);
    const optionsOf = (field: Record<string, unknown>) => list(field.options).map(record);
    const asked = fields.map((field, index) => ({ id: String(index), question: String(field.title ?? field.key), multi: field.type === "multiselect",
      options: optionsOf(field).map(option => ({ label: String(option.label ?? option.value), description: string(option.description) })) }));
    const answers = await events.ask(String(form.title ?? "OpenCode has a question"), asked);
    if (!answers) return answer(`/session/${session}/form/${form.id}/reply`, { answer: {} });
    const value: Record<string, unknown> = {};
    fields.forEach((field, index) => {
      const given = answers.find(item => item.id === String(index));
      if (!given) return;
      const options = optionsOf(field);
      const chosen = (given.selectedOptions ?? []).map(label => options.find(option => String(option.label ?? option.value) === label)?.value ?? label).map(String);
      if (field.type === "multiselect") value[String(field.key)] = chosen;
      else if (field.type === "boolean") value[String(field.key)] = chosen.includes("true") || given.customInput === "true";
      else value[String(field.key)] = given.customInput ?? chosen[0] ?? "";
    });
    answer(`/session/${session}/form/${form.id}/reply`, { answer: value });
  }
  function receive2(event: Record<string, unknown>) {
    const data = record(event.data);
    if (!session || data.sessionID !== session) return;
    const key = `${data.assistantMessageID}:${data.ordinal}`;
    switch (event.type) {
      case "session.text.delta": events.delta("text", key, String(data.delta)); return;
      case "session.reasoning.delta": events.delta("thinking", key, String(data.delta)); return;
      case "session.tool.input.started": toolNames.set(String(data.id), String(data.name)); return;
      case "session.tool.called": {
        const id = String(data.id), tool = toolNames.get(id) ?? "tool";
        events.toolStart({ id, name: names[tool] ?? tool, args: args(record(data.input)) });
        return;
      }
      case "session.tool.progress": { const output = string(record(data.metadata).output); if (output) events.toolUpdate(String(data.id), output); return; }
      case "session.tool.success": events.toolEnd(String(data.id), { content: toolContent(list(data.content)) }); return;
      case "session.tool.failed": events.toolEnd(String(data.id), { content: text(String(record(data.error).message ?? "The tool failed.")), isError: true }); return;
      case "session.step.ended": {
        const tokens = record(data.tokens), cache = record(tokens.cache);
        const used = { input: count(tokens.input) ?? 0, output: (count(tokens.output) ?? 0) + (count(tokens.reasoning) ?? 0), cacheRead: count(cache.read) ?? 0, cacheWrite: count(cache.write) ?? 0 };
        events.usage({ ...used, cost: count(data.cost), context: used.input + used.output + used.cacheRead + used.cacheWrite });
        return;
      }
      case "session.retry.scheduled": events.status(retrying(name, string(record(data.error).message))); return;
      case "session.compaction.started": events.status("OpenCode shortened its memory of this chat."); return;
      case "session.execution.interrupted":
        if (data.reason === "user") aborted = true;
        else if (denied) { aborted = true; events.status(`Stopped because you denied ${denied}.`); } else failure = "OpenCode stopped.";
        denied = undefined;
        if (active) { active = false; events.end(aborted ? { aborted } : { error: failure }); failure = undefined; aborted = false; }
        return;
      case "session.execution.failed":
        // 2.x ends every run with a session.execution.* event and sends no idle after it
        failure = string(record(data.error).message) ?? string(record(data.error).type) ?? "";
        if (active) { active = false; events.end({ error: failure }); failure = undefined; }
        return;
      case "session.step.failed": failure = string(record(data.error).message) ?? string(record(data.error).type) ?? ""; return;
      case "session.execution.succeeded":
      case "session.idle": if (active) { active = false; events.end(aborted ? { aborted } : failure !== undefined ? { error: failure } : {}); failure = undefined; aborted = false; } return;
      case "permission.asked": void permit2(data); return;
      case "form.created": void form2(record(data.form)); return;
    }
  }
  // A part says what it is once, when it opens. Its text follows without saying so again.
  const thoughts = new Set<string>();
  const watch = (event: Record<string, unknown>) => {
    if (server.v2) return receive2(event);
    const opened = record(record(event.properties).part);
    if (event.type === "message.part.updated" && opened.type === "reasoning") thoughts.add(String(opened.id));
    receive(event);
  };

  try {
    await server.events(watch);
    if (options.resume) await server.api(`/session/${options.resume}`);
    else if (server.v2) session = String(record(record(await server.api("/session", { title: "Ryoni", ...(agent ? { agent } : {}), ...(options.model ? { model: modelRef(options.model, options.effort) } : {}) })).data).id);
    else session = String(record(await server.api("/session", { title: "Ryoni" })).id);
    events.native(session);
    void server.api("/command").then(rows => events.commands(list(server.v2 ? record(rows).data : rows).map(record).flatMap(row => string(row.name) ? [{ name: String(row.name), description: string(row.description)?.slice(0, 250), source: name }] : []))).catch(() => undefined);
  } catch (error) { await server.close(); throw error instanceof OmpError ? error : new OmpError(readableFailure(name, string((error as Error)?.message) ?? "")); }

  async function post(said: string, images: { mimeType: string; data: string }[]) {
    const command = /^\/([\w:.-]+)(?:\s+([\s\S]*))?$/.exec(said.trim());
    // OpenCode's own session list should read as the chat does, not as a row of "Ryoni"
    const title = said.replace(/\s+/g, " ").trim().slice(0, 40).trim();
    if (!titled && title) { titled = true; void server.api(`/session/${session}`, { title }, "PATCH").catch(() => undefined); }
    active = true; denied = undefined;
    if (server.v2) {
      // 2.x takes the model on the session, not on each prompt
      if (options.model) await server.api(`/session/${session}/model`, { model: modelRef(options.model, options.effort) }).catch(() => undefined);
      if (command) {
        void server.api(`/session/${session}/command`, { name: command[1], text: command[2] ?? "" }).catch(() => undefined);
        return;
      }
      await server.api(`/session/${session}/prompt`, { text: said, files: images.map(image => ({ uri: `data:${image.mimeType};base64,${image.data}` })) });
      return;
    }
    const choice = options.model && { providerID: options.model.provider, modelID: options.model.id };
    if (command) {
      // This one answers only when the turn is over, and the events already report it.
      void server.api(`/session/${session}/command`, { command: command[1], arguments: command[2] ?? "", ...(agent ? { agent } : {}), ...(options.model ? { model: `${options.model.provider}/${options.model.id}` } : {}) }).catch(() => undefined);
      return;
    }
    await server.api(`/session/${session}/prompt_async`, { ...(choice ? { model: choice } : {}), ...(options.effort ? { variant: options.effort } : {}), ...(agent ? { agent } : { system: options.instructions }),
      parts: [...(said ? [{ type: "text", text: said }] : []), ...images.map(image => ({ type: "file", mime: image.mimeType, url: `data:${image.mimeType};base64,${image.data}` }))] });
  }
  return {
    pid: server.pid,
    send: post,
    async steer(said: string) { await post(said, []); },
    async interrupt() { await server.api(`/session/${session}/${server.v2 ? "interrupt" : "abort"}`, {}); },
    close: () => server.close(),
  };
}

export const opencode: HarnessAdapter = { id: "opencode", command: "opencode", install: ["@opencode/cli"], signIn: "opencode auth login", probe, start };
