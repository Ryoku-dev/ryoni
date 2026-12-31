import { randomUUID } from "node:crypto";
import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { OmpTodoPhase } from "../../../../desktop/src/chat/chat-api";
import { OmpError } from "../omp/client";
import { engineHome } from "../../paths";
import { count, list, record, string, text, type HarnessAdapter, type HarnessEvents, type HarnessProbe, type HarnessStart, type ToolContent } from "../adapter";
import { chatImageBlock, maxToolImageBytes } from "../../chat-images";
import { harnessEnvironment, jsonProcess, missing, pendingReplies, readableFailure, run } from "../process";

// The same line protocol Anthropic's Agent SDK uses with the program: https://docs.claude.com/en/docs/claude-code/headless
const name = "Claude Code";
const base = ["--print", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--permission-prompt-tool", "stdio"];

function connect(cwd: string, args: string[], env: NodeJS.ProcessEnv, receive: (message: Record<string, unknown>) => void, closed: (reason?: string) => void, signal?: AbortSignal) {
  const replies = pendingReplies(name);
  const child = jsonProcess("claude", [...base, ...args], { cwd, env, name, signal }, message => {
    if (message.type !== "control_response") { receive(message); return; }
    const response = record(message.response);
    replies.settle(response.request_id, record(response.response), response.subtype === "error" ? string(response.error) ?? "" : undefined);
  }, reason => { replies.fail(reason ?? `${name} closed unexpectedly.`); closed(reason); });
  const request = (subtype: string, fields: Record<string, unknown> = {}, timeout?: number) => {
    const id = replies.id(), answer = replies.wait(id, timeout);
    child.send({ type: "control_request", request_id: id, request: { subtype, ...fields } });
    return answer;
  };
  return { ...child, request };
}

async function probe(signal?: AbortSignal): Promise<HarnessProbe> {
  let version: string;
  try { version = (await run("claude", ["--version"], undefined, undefined, signal)).split(" ")[0]; }
  catch (error) { return { installed: !missing(error), models: [], problem: missing(error) ? undefined : "Claude Code did not start." }; }
  const client = connect(homedir(), ["--no-session-persistence", "--strict-mcp-config"], harnessEnvironment(homedir()), () => undefined, () => undefined, signal);
  try {
    const [hello, who] = await Promise.all([client.request("initialize", {}, 20_000),
      // Signed out, it still prints the answer but exits as if it had failed.
      run("claude", ["auth", "status", "--json"], undefined, undefined, signal).catch(error => String(error.stdout ?? "")).then(output => record(JSON.parse(output))).catch(() => undefined)]);
    const account = record(hello.account);
    return { installed: true, version, signedIn: who && typeof who.loggedIn === "boolean" ? who.loggedIn : undefined,
      account: string(account.email) ?? string(who?.email) ?? (who?.authMethod === "api_key" ? "API key" : undefined),
      models: list(hello.models).map(record).flatMap(row => {
        const id = string(row.value);
        return id ? [{ provider: "anthropic", id, name: id === "default" ? `Default (${/currently ([^)]+)/.exec(string(row.description) ?? "")?.[1] ?? "recommended"})` : string(row.displayName),
          default: id === "default", efforts: row.supportsEffort === false ? [] : list(row.supportedEffortLevels).flatMap(level => string(level) ?? []) }] : [];
      }) };
  } catch { return { installed: true, version, models: [], problem: "Claude Code did not answer." }; }
  finally { await client.close(); }
}

const names: Record<string, string> = { Bash: "bash", Read: "read", Edit: "edit", MultiEdit: "edit", NotebookEdit: "edit", Write: "write", Glob: "find", Grep: "grep",
  WebSearch: "web_search", WebFetch: "fetch", Task: "task", Agent: "task", TodoWrite: "todo", TaskCreate: "todo", TaskUpdate: "todo" };
function args(tool: string, input: Record<string, unknown>) {
  if (tool === "Task" || tool === "Agent") return { ...input, task: input.description ?? input.prompt };
  return input.file_path || input.notebook_path ? { ...input, path: input.file_path ?? input.notebook_path } : input;
}

/** Claude Code loads skills from a plugin, so Ryoni's are offered as one. */
async function skillPlugin(folders: string[]) {
  if (!folders.length) return [];
  const root = join(engineHome, "harness/claude-skills");
  return Promise.all(folders.map(async (folder, index) => {
    const plugin = join(root, String(index));
    await mkdir(join(plugin, ".claude-plugin"), { recursive: true, mode: 0o700 });
    await writeFile(join(plugin, ".claude-plugin/plugin.json"), JSON.stringify({ name: index ? `ryoni-${index}` : "ryoni", version: "1.0.0", description: "Skills shared with every harness in Ryoni" }));
    await rm(join(plugin, "skills"), { force: true });
    await symlink(folder, join(plugin, "skills")).catch(error => { if (error.code !== "EEXIST") throw error; });
    return ["--plugin-dir", plugin];
  })).then(rows => rows.flat());
}

async function start(options: HarnessStart, events: HarnessEvents) {
  const bare = options.builtins !== "all", id = options.resume ?? randomUUID();
  const session = options.ephemeral ? ["--no-session-persistence"] : [options.resume ? "--resume" : "--session-id", id];
  const flags = [...session, "--include-partial-messages", "--replay-user-messages",
    options.persona ? "--system-prompt-file" : "--append-system-prompt-file", options.instructions,
    "--mcp-config", JSON.stringify({ mcpServers: { ryoni: { type: "http", alwaysLoad: true, url: options.tools.url, headers: { Authorization: "Bearer ${RYONI_TOOLS_TOKEN}" } } } }),
    ...(options.model && options.model.id !== "default" ? ["--model", options.model.id] : []), ...(options.effort ? ["--effort", options.effort] : []),
    ...(bare ? ["--tools", options.builtins === "web" ? "WebSearch" : "", "--strict-mcp-config", "--setting-sources", ""] : await skillPlugin(options.skills)),
    ...(bare || options.access === "full" ? ["--dangerously-skip-permissions"] : options.access ? ["--permission-mode", "default"] : [])];
  const streamed = new Set<string>(), waiting = new Set<string>(), tools = new Map<string, string>();
  type Status = "pending" | "in_progress" | "completed";
  const tasks: { id: string; content: string; status: Status }[] = [];
  let message = "", usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, spent = options.spent ?? 0, live = false;

  const plan = () => events.todos([{ name: "", tasks: tasks.map(({ content, status }) => ({ content, status })) }] satisfies OmpTodoPhase[]);
  const status = (value: unknown): Status => value === "in_progress" || value === "completed" ? value : "pending";
  function planned(tool: string, input: Record<string, unknown>) {
    if (tool === "TodoWrite") tasks.splice(0, tasks.length, ...list(input.todos).map(record).map((row, index) => ({ id: String(index + 1), content: String(row.content), status: status(row.status) })));
    else if (tool === "TaskCreate") tasks.push({ id: String(tasks.length + 1), content: String(input.subject), status: "pending" });
    else if (tool === "TaskUpdate") {
      const at = tasks.findIndex(task => task.id === String(input.taskId));
      if (at < 0) return;
      if (input.status === "deleted") tasks.splice(at, 1); else tasks[at] = { ...tasks[at], content: string(input.subject) ?? tasks[at].content, status: input.status ? status(input.status) : tasks[at].status };
    } else return;
    plan();
  }

  async function asked(requestId: unknown, request: Record<string, unknown>) {
    const answer = (response: unknown) => client.send({ type: "control_response", response: { subtype: "success", request_id: requestId, response } });
    if (request.subtype !== "can_use_tool") { client.send({ type: "control_response", response: { subtype: "error", request_id: requestId, error: "Not supported" } }); return; }
    const tool = String(request.tool_name), input = record(request.input);
    if (tool === "AskUserQuestion") {
      const questions = list(input.questions).map(record).map((row, index) => ({ id: String(index), question: String(row.question), multi: row.multiSelect === true,
        options: list(row.options).map(option => ({ label: String(record(option).label), description: string(record(option).description) })) }));
      const answers = await events.ask("Claude Code has a question", questions);
      return answer(answers ? { behavior: "allow", updatedInput: { ...input, answers: Object.fromEntries(answers.map(row => [questions[Number(row.id)]?.question, [...row.selectedOptions, ...(row.customInput ? [row.customInput] : [])].join(", ")])) } }
        : { behavior: "deny", message: "The user did not answer." });
    }
    const about = tool === "ExitPlanMode" ? string(input.plan) : string(input.command) ?? string(input.file_path) ?? JSON.stringify(input);
    const decision = await events.approve({ title: tool === "ExitPlanMode" ? "Carry out this plan" : names[tool] ?? tool, detail: [about, string(request.decision_reason)].filter(Boolean).join("\n"), lasting: tool !== "ExitPlanMode" });
    answer(decision === "deny" ? { behavior: "deny", message: "The user declined this." }
      : { behavior: "allow", updatedInput: input, ...(decision === "always" && list(request.permission_suggestions).length ? { updatedPermissions: list(request.permission_suggestions).map(row => ({ ...record(row), destination: "session" })) } : {}) });
  }

  function partial(event: Record<string, unknown>) {
    const index = `${message}:${event.index}`;
    if (event.type === "message_start") {
      const opened = record(event.message), used = record(opened.usage);
      message = String(opened.id);
      streamed.add(message);
      events.step();
      usage = { input: count(used.input_tokens) ?? 0, output: 0, cacheRead: count(used.cache_read_input_tokens) ?? 0, cacheWrite: count(used.cache_creation_input_tokens) ?? 0 };
    } else if (event.type === "content_block_delta") {
      const delta = record(event.delta);
      if (delta.type === "text_delta") events.delta("text", index, String(delta.text));
      if (delta.type === "thinking_delta") events.delta("thinking", index, String(delta.thinking));
    } else if (event.type === "message_delta") {
      const used = record(event.usage);
      usage = { input: count(used.input_tokens) ?? usage.input, output: count(used.output_tokens) ?? 0, cacheRead: count(used.cache_read_input_tokens) ?? usage.cacheRead, cacheWrite: count(used.cache_creation_input_tokens) ?? usage.cacheWrite };
    } else if (event.type === "message_stop") {
      events.usage({ ...usage, context: usage.input + usage.output + usage.cacheRead + usage.cacheWrite });
    }
  }

  function receive(value: Record<string, unknown>) {
    if (value.type === "control_request") { void asked(value.request_id, record(value.request)); return; }
    // A helper Claude started reports through the step that started it.
    if (value.parent_tool_use_id) return;
    const content = record(value.message);
    switch (value.type) {
      case "system":
        if (!options.ephemeral && value.subtype === "init" && typeof value.session_id === "string") {
          const folder = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "projects", options.cwd.replace(/[^a-zA-Z0-9]/g, "-"));
          events.native(value.session_id, join(folder, `${value.session_id}.jsonl`));
        }
        if (value.subtype === "compact_boundary") events.status("Claude Code shortened its memory of this chat.");
        return;
      case "stream_event": partial(record(value.event)); return;
      case "assistant":
        if (options.ephemeral && value.error) return;
        list(content.content).map(record).forEach((block, index) => {
          if (block.type === "tool_use") {
            const tool = String(block.name), input = record(block.input);
            tools.set(String(block.id), tool);
            events.toolStart({ id: String(block.id), name: names[tool] ?? tool, args: args(tool, input) });
            planned(tool, input);
          } else if (!streamed.has(String(content.id)) && content.model !== "<synthetic>") {
            if (block.type === "text") events.block("text", `${content.id}:${index}`, String(block.text));
            if (block.type === "thinking") events.block("thinking", `${content.id}:${index}`, String(block.thinking));
          }
        });
        return;
      case "user": {
        if (value.isReplay === true) { waiting.delete(String(value.uuid)); return; }
        for (const block of list(content.content).map(record)) if (block.type === "tool_result") {
          const output: ToolContent[] = typeof block.content === "string" ? text(block.content) : list(block.content).map(record).flatMap(part => {
            if (part.type === "text") return text(String(part.text));
            const source = record(part.source), image = part.type === "image" && chatImageBlock({ data: source.data, mimeType: source.media_type }, maxToolImageBytes);
            return image ? [image] : [];
          });
          events.toolEnd(String(block.tool_use_id), { content: output, isError: block.is_error === true });
        }
        return;
      }
      case "result": {
        const total = count(value.total_cost_usd) ?? 0, models = Object.values(record(value.modelUsage)).map(record);
        events.usage({ cost: Math.max(0, total - spent), window: Math.max(0, ...models.map(row => count(row.contextWindow) ?? 0)) || undefined });
        spent = total;
        // Something sent during the turn that Claude has not read yet starts a turn of its own.
        if (waiting.size && value.is_error !== true) { waiting.clear(); return; }
        waiting.clear();
        live = false;
        events.end(value.is_error === true ? { error: string(value.result) ?? list(value.errors).join("\n") } : {});
      }
    }
  }

  const client = connect(options.cwd, flags, harnessEnvironment(options.cwd, { RYONI_TOOLS_TOKEN: options.tools.token, MCP_TOOL_TIMEOUT: "3600000", ...(bare ? { ENABLE_TOOL_SEARCH: "false" } : {}) }), receive, events.closed, options.signal);
  try {
    const hello = await client.request("initialize", {}, 45_000);
    events.commands(list(hello.commands).map(record).flatMap(row => string(row.name) ? [{ name: String(row.name), description: string(row.description)?.slice(0, 250), source: name,
      input: { hint: string(row.argumentHint) || undefined } }] : []));
  } catch (error) {
    await client.close();
    if (options.strict) throw error;
    throw new OmpError(readableFailure(name, error instanceof Error ? error.message : ""));
  }
  const write = (said: string, images: { mimeType: string; data: string }[] = []) => {
    const uuid = randomUUID();
    if (live) waiting.add(uuid);
    live = true;
    client.send({ type: "user", uuid, session_id: id, parent_tool_use_id: null, message: { role: "user",
      content: [...(said ? [{ type: "text", text: said }] : []), ...images.map(image => ({ type: "image", source: { type: "base64", media_type: image.mimeType, data: image.data } }))] } });
  };
  return {
    pid: client.pid,
    async send(said: string, images: { mimeType: string; data: string }[]) { write(said, images); },
    async steer(said: string) { write(said); },
    async interrupt() { await client.request("interrupt"); },
    close: () => client.close(),
  };
}

export const claude: HarnessAdapter = { id: "claude", command: "claude", install: ["@anthropic-ai/claude-code"], signIn: "claude auth login", probe, start };
