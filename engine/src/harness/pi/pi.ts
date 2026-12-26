import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { HarnessId } from "../../../../desktop/src/harness/harness-api";
import { harnessNames } from "../../../../desktop/src/harness/harness-api";
import { sessionEvents } from "./events";
import { engineHome } from "../../paths";
import { OmpError } from "../omp/client";
import { count, list, record, string, type HarnessAdapter, type HarnessEvents, type HarnessProbe, type HarnessStart, type ToolContent } from "../adapter";
import { harnessEnvironment, jsonProcess, missing, pendingReplies, readableFailure, run } from "../process";
import { toolsExtension } from "./tools-extension";

// Pi's RPC mode. little-coder is Pi with its own tools and prompts for small local models, so it speaks the same.
// https://github.com/earendil-works/pi-mono and https://github.com/itayinbarr/little-coder
const thinking = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

export function piAdapter({ id, command, install, environment = {}, flags = [], folder }: { id: Extract<HarnessId, "pi" | "little-coder">; command: string; install: string[];
  environment?: NodeJS.ProcessEnv; flags?: string[]; folder?: string }): HarnessAdapter {
  const name = harnessNames[id];
  const env = (cwd: string, extra: NodeJS.ProcessEnv = {}) => harnessEnvironment(cwd, { ...environment, ...(folder ? { PI_CODING_AGENT_DIR: folder } : {}), ...extra });

  function connect(cwd: string, args: string[], extra: NodeJS.ProcessEnv, receive: (message: Record<string, unknown>) => void, closed: (reason?: string) => void, signal?: AbortSignal) {
    const replies = pendingReplies(name);
    const child = jsonProcess(command, [...flags, "--mode", "rpc", ...args], { cwd, env: env(cwd, extra), name, signal }, message => {
      if (message.type === "response") replies.settle(message.id, record(message.data), message.success === false ? string(message.error) ?? "" : undefined);
      else receive(message);
    }, reason => { replies.fail(reason ?? `${name} closed unexpectedly.`); closed(reason); });
    const request = (type: string, fields: Record<string, unknown> = {}, timeout?: number) => {
      const number = replies.id(), answer = replies.wait(number, timeout);
      child.send({ id: number, type, ...fields });
      return answer;
    };
    return { ...child, request };
  }

  /** little-coder answers --version with the version of the Pi inside it. */
  async function ownVersion() {
    if (id !== "little-coder") return;
    for (const path of env(homedir()).PATH!.split(":")) {
      const program = await realpath(join(path, command)).catch(() => undefined);
      const version = program && await readFile(join(dirname(program), "../package.json"), "utf8").then(data => string(JSON.parse(data).version)).catch(() => undefined);
      if (version) return version;
    }
  }

  async function probe(signal?: AbortSignal): Promise<HarnessProbe> {
    let version: string;
    try { version = await ownVersion() ?? await run(command, ["--version"], 12_000, env(homedir()), signal); }
    catch (error) { return { installed: !missing(error), models: [], problem: missing(error) ? undefined : `${name} did not start.` }; }
    const client = connect(homedir(), ["--no-session"], {}, () => undefined, () => undefined, signal);
    try {
      const { models } = await client.request("get_available_models", {}, 40_000);
      const state = record((await client.request("get_state")).model);
      const rows = list(models).map(record).flatMap(row => string(row.id) && string(row.provider) ? [{ provider: String(row.provider), id: String(row.id), name: string(row.name), context: count(row.contextWindow),
        default: row.id === state.id && row.provider === state.provider, efforts: row.reasoning === false ? [] : thinking.filter(level => {
          const map = record(row.thinkingLevelMap);
          return map[level] !== null && (map[level] !== undefined || !["xhigh", "max"].includes(level));
        }) }] : []);
      return { installed: true, version, signedIn: rows.length > 0, models: rows };
    } catch { return { installed: true, version, models: [], problem: `${name} did not answer.` }; }
    finally { await client.close(); }
  }

  async function start(options: HarnessStart, events: HarnessEvents) {
    const extension = join(engineHome, "harness/pi-tools.mjs");
    await mkdir(dirname(extension), { recursive: true, mode: 0o700 });
    await writeFile(extension, toolsExtension, { mode: 0o600 });
    const sessions = join(engineHome, "harness", id, "sessions"), bare = options.builtins !== "all";
    // Pi before 1.0.4, and the one inside little-coder, refuse --no-mcp. RYONI_ONLY keeps MCP tools out of side questions.
    const session = options.ephemeral ? ["--no-session", "--no-prompt-templates", ...(options.strict ? ["--no-mcp"] : [])]
      : ["--session-dir", sessions, ...(options.resume ? ["--session", options.resume] : [])];
    const args = [...session, "--extension", extension,
      options.persona ? "--system-prompt" : "--append-system-prompt", options.instructions,
      ...(options.model ? ["--provider", options.model.provider, "--model", options.model.id] : []), ...(options.effort ? ["--thinking", options.effort] : []),
      ...(bare ? ["--no-builtin-tools", "--no-extensions", "--no-skills", "--no-context-files"] : options.skills.flatMap(path => ["--skill", path]))];

    async function asked(frame: Record<string, unknown>) {
      const method = frame.method, title = string(frame.title) ?? "", choices = list(frame.options).flatMap(option => string(option) ?? []);
      const answer = (fields: Record<string, unknown>) => client.send({ type: "extension_ui_response", id: frame.id, ...fields });
      const tool = /^Allow tool: ([\w.-]+)\n?([\s\S]*)$/.exec(title);
      if (method === "select" && tool) {
        const decision = await events.approve({ title: tool[1], detail: tool[2] || undefined });
        return answer({ value: decision === "always" ? "Approve for This Chat" : decision === "once" ? "Approve Once" : "Deny" });
      }
      if (method === "notify" || method === "setStatus") { const said = string(frame.message ?? frame.statusText); if (said && frame.notifyType !== "info") events.status(said); return; }
      if (method !== "select" && method !== "confirm" && method !== "input" && method !== "editor") return;
      const reply = await events.ask(`${name} needs your input`, [{ id: "answer", question: [title, string(frame.message)].filter(Boolean).join("\n"),
        options: method === "confirm" ? [{ label: "Yes" }, { label: "No" }] : choices.map(label => ({ label })) }]);
      const value = reply?.[0] && (reply[0].selectedOptions[0] ?? reply[0].customInput);
      answer(value === undefined ? { cancelled: true } : method === "confirm" ? { confirmed: value === "Yes" } : { value });
    }

    const observe = sessionEvents(events, name);
    function receive(frame: Record<string, unknown>) {
      if (frame.type === "extension_ui_request") void asked(frame);
      else observe(frame);
    }

    const client = connect(options.cwd, args, { RYONI_TOOLS_URL: options.tools.url, RYONI_TOOLS_TOKEN: options.tools.token, RYONI_ACCESS: options.access ?? "", ...(bare ? { RYONI_ONLY: "1" } : {}), ...(options.only ? { RYONI_EXACT: JSON.stringify(options.only) } : {}) }, receive, events.closed, options.signal);
    let textOnly = false;
    try {
      const state = await client.request("get_state", {}, 45_000);
      if (options.strict) {
        const model = record(state.model);
        if (state.sessionFile || options.model && (model.provider !== options.model.provider || model.id !== options.model.id))
          throw new OmpError("Pi did not open the requested model without a session.");
        textOnly = Array.isArray(model.input) && !model.input.includes("image");
      }
      if (!options.ephemeral && typeof state.sessionId === "string") events.native(state.sessionId, string(state.sessionFile));
      void client.request("get_commands").then(({ commands }) => events.commands(list(commands).map(record).flatMap(row => string(row.name) ? [{ name: String(row.name), source: string(row.source), description: string(row.description)?.slice(0, 250) }] : [])))
        .catch(() => undefined);
    } catch (error) {
      await client.close();
      if (options.strict) throw error;
      throw new OmpError(readableFailure(name, error instanceof Error ? error.message : ""));
    }
    return {
      pid: client.pid,
      async send(said: string, images: ToolContent[]) {
        if (textOnly && images.length) throw new OmpError("Choose a model with image support for this attachment.");
        await client.request("prompt", { message: said, ...(images.length ? { images } : {}) }, 60_000);
      },
      async steer(said: string) { await client.request("steer", { message: said }); },
      async interrupt() { await client.request("abort"); },
      close: () => client.close(),
    };
  }

  return { id, command, install, signIn: id === "pi" ? "pi" : undefined, probe, start };
}

export const pi = piAdapter({ id: "pi", command: "pi", install: ["@earendil-works/pi-coding-agent"] });

// Its launcher edits the settings in Pi's folder every time it starts, so it gets a folder of its own and the user's Pi stays as it is.
export const littleCoder = piAdapter({ id: "little-coder", command: "little-coder", install: ["little-coder"], flags: ["--no-update-check"], folder: join(engineHome, "harness/little-coder/agent") });
