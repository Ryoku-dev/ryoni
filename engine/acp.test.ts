// ACP agents against a fake agent: a script that speaks the Agent Client Protocol over stdin and stdout.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { HarnessEvents } from "./src/harness/adapter";

const root = await mkdtemp(join(tmpdir(), "ryoni-acp-"));
process.env.RYONI_ENGINE_HOME = root;
after(() => rm(root, { recursive: true, force: true }));

// asks to run a command, reads a file through Ryoni, streams a thought and an answer, then ends the turn
const agent = join(root, "fake-agent.mjs");
await writeFile(agent, `
import { createInterface } from "node:readline";
const send = value => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...value }) + "\\n");
const waiting = new Map(); let next = 0;
const ask = (method, params) => new Promise(resolve => { const id = "a" + ++next; waiting.set(id, resolve); send({ id, method, params }); });
const update = (sessionId, update) => send({ method: "session/update", params: { sessionId, update } });
let signedIn = !process.env.WANTS_SIGN_IN, model = "small", files;
// OpenCode offers its models as a grouped config option; other agents use the models field
const offer = () => process.env.MODEL_STYLE === "config"
  ? { configOptions: [{ id: "model", category: "model", type: "select", currentValue: model, options: [{ group: "fake", name: "Fake", options: [{ value: "small", name: "Small" }, { value: "big", name: "Big" }] }] }] }
  : { models: { currentModelId: model, availableModels: [{ modelId: "small", name: "Small" }, { modelId: "big", name: "Big" }] } };
createInterface({ input: process.stdin }).on("line", async line => {
  const message = JSON.parse(line);
  if (!message.method) return waiting.get(message.id)?.(message.result);
  const { id, method, params } = message;
  if (method === "initialize") files = params.clientCapabilities.fs;
  if (method === "initialize") return send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false, promptCapabilities: { image: true }, mcpCapabilities: { http: true } },
    authMethods: process.env.WANTS_SIGN_IN ? [{ id: "browser", name: "Sign in" }] : [] } });
  if (method === "authenticate") { signedIn = params.methodId === "browser"; return send({ id, result: {} }); }
  if (method === "session/new") return signedIn ? send({ id, result: { sessionId: "s1", ...offer() } }) : send({ id, error: { code: -32000, message: "Authentication required" } });
  if (method === "session/set_model" && !process.env.MODEL_STYLE) { model = params.modelId; return send({ id, result: {} }); }
  if (method === "session/set_config_option" && process.env.MODEL_STYLE === "config" && params.configId === "model") { model = params.value; return send({ id, result: offer() }); }
  if (method === "session/cancel") return;
  if (method === "session/prompt") {
    const s = params.sessionId;
    update(s, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Thinking. " } });
    update(s, { sessionUpdate: "tool_call", toolCallId: "t1", title: "Run tests", kind: "execute", status: "pending", rawInput: { command: "npm test" } });
    const permission = await ask("session/request_permission", { sessionId: s, toolCall: { toolCallId: "t1", title: "Run tests", rawInput: { command: "npm test" } },
      options: [{ optionId: "yes", name: "Allow", kind: "allow_once" }, { optionId: "no", name: "Reject", kind: "reject_once" }] });
    const file = await ask("fs/read_text_file", { sessionId: s, path: process.env.READ_ME, line: 2, limit: 1 });
    if (process.env.TEST_WRITE) {
      await ask("fs/write_text_file", { sessionId: s, path: process.env.READ_ME + ".edited", content: "must be approved" });
      if (files.readTextFile || files.writeTextFile) update(s, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "File access offered." } });
    }
    update(s, { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed", content: [{ type: "content", content: { type: "text", text: "picked " + permission.outcome.optionId } }] });
    update(s, { sessionUpdate: "plan", entries: [{ content: "Check", status: "completed" }] });
    update(s, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Line two says " } });
    update(s, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: (file?.content ?? "unavailable") + ". Prompt had " + params.prompt.length + " parts on " + model + "." } });
    return send({ id, result: { stopReason: "end_turn" } });
  }
  send({ id, error: { code: -32601, message: "no " + method } });
});
`);
const readMe = join(root, "notes.txt");
await writeFile(readMe, "one\ntwo\nthree\n");

function recorder() {
  const seen: string[] = [], texts: Record<string, string> = {};
  let done: (value: { error?: string; aborted?: boolean }) => void;
  const ended = new Promise<{ error?: string; aborted?: boolean }>(resolve => { done = resolve; });
  const events = {
    native: id => seen.push(`native ${id}`), step: () => seen.push("step"), status: () => undefined, closed: () => undefined,
    delta: (kind, block, text) => { texts[`${kind}:${block}`] = (texts[`${kind}:${block}`] ?? "") + text; },
    block: (kind, _block, text) => seen.push(`${kind}: ${text}`),
    toolStart: tool => seen.push(`tool ${tool.name} ${tool.args.command}`), toolUpdate: () => undefined,
    toolEnd: (id, result) => seen.push(`end ${id} ${(result.content[0] as { text: string }).text}`),
    todos: phases => seen.push(`todo ${phases[0].tasks[0].content} ${phases[0].tasks[0].status}`),
    approve: async request => { seen.push(`approve ${request.title}: ${request.detail}`); return "once" as const; },
    usage: () => undefined, subagent: () => undefined, commands: () => undefined, ask: async () => undefined,
    end: result => done(result),
  } as HarnessEvents;
  return { events, seen, texts, ended };
}

const start = { cwd: root, instructions: "Be brief.", builtins: "all" as const, tools: { url: "http://127.0.0.1:1/mcp", token: "tok" }, skills: [] };

test("an added agent answers, asks before its tools and reads files through Ryoni", async () => {
  const { addAgent, readAgents, acp } = await import("./src/harness/acp/acp");
  // the agent gets a clean environment plus only what was saved with it
  await addAgent({ agent: { name: "Fake Agent", command: process.execPath, args: [agent], env: { READ_ME: readMe } } });
  assert.deepEqual(readAgents().map(item => [item.id, item.name]), [["custom-fake-agent", "Fake Agent"]]);
  // a first session shows the agent's own models, and the one it starts with
  assert.deepEqual((await acp.probe()).models, [{ provider: "custom-fake-agent", id: "small", name: "Small", default: true }, { provider: "custom-fake-agent", id: "big", name: "Big" }]);
  const { events, seen, ended } = recorder();
  const run = await acp.start({ ...start, model: { provider: "custom-fake-agent", id: "small" } }, events);
  await run.send("Check this.", [{ mimeType: "image/png", data: "AAAA" }]);
  assert.deepEqual(await ended, {});
  await run.close();
  assert.deepEqual(seen, ["native s1", "step", "thinking: Thinking. ", "tool bash npm test", "approve Run tests: npm test", "end t1 picked yes", "todo Check completed",
    "text: Line two says two. Prompt had 2 parts on small."]);
});

test("an agent that asks for a sign-in gets one, and a bot never runs its tools", async () => {
  const { acp, addAgent } = await import("./src/harness/acp/acp");
  await addAgent({ agent: { name: "Signing Agent", command: process.execPath, args: [agent], env: { READ_ME: readMe, WANTS_SIGN_IN: "1", TEST_WRITE: "1" } } });
  const { events, seen, ended } = recorder();
  assert.deepEqual((await acp.probe()).models.filter(item => item.provider === "custom-signing-agent"), [{ provider: "custom-signing-agent", id: "default", name: "Signing Agent" }],
    "an agent that wants a sign-in first lists one default model until a chat opens");
  const run = await acp.start({ ...start, builtins: "none", persona: true, resume: "old-session", model: { provider: "custom-signing-agent", id: "default" } }, events);
  await run.send("Hello", []);
  await ended;
  await run.close();
  assert.ok(seen.includes("end t1 picked no"), "a bot's agent tools are refused");
  await assert.rejects(readFile(readMe + ".edited"), { code: "ENOENT" });
  assert.ok(seen.includes("text: Line two says unavailable. Prompt had 2 parts on small."), "no file access and current bot instructions even without native resume");
  assert.ok(seen.includes("native s1"), "it signed in, then opened a session");
});

test("a removed ACP agent or model cannot silently route a prompt elsewhere", async () => {
  const { acp } = await import("./src/harness/acp/acp");
  for (const model of [{ provider: "removed", id: "small" }, { provider: "custom-fake-agent", id: "removed" }]) {
    const { events } = recorder();
    await assert.rejects(async () => {
      const run = await acp.start({ ...start, model }, events);
      await run.close();
    }, /available|choose|removed/i);
  }
});

test("a bot cannot run on an ACP agent", async () => {
  const { previewBotModel } = await import("./src/harness/omp/models/connections");
  const { openBotChat } = await import("./src/harness/open-bot");
  const choice = { harness: "acp", provider: "custom-signing-agent", model: "" } as const;
  assert.equal(await previewBotModel(choice), undefined);
  await assert.rejects(openBotChat(choice, root, root, { instructions: "", builtins: "none" }), /Bots run on Ryoni/);
});

test("a model picked in Ryoni is the one the agent answers with, either way it lists them", async () => {
  const { acp, addAgent, readAgents } = await import("./src/harness/acp/acp");
  for (const [name, style] of [["Models Agent", undefined], ["Config Agent", "config"]] as const) {
    await addAgent({ agent: { name, command: process.execPath, args: [agent], env: { READ_ME: readMe, ...(style ? { MODEL_STYLE: style } : {}) } } });
    const id = readAgents().find(item => item.name === name)!.id;
    assert.deepEqual(readAgents().find(item => item.id === id)!.models, [{ id: "small", name: "Small" }, { id: "big", name: "Big" }]);
    const { events, seen, ended } = recorder();
    const run = await acp.start({ ...start, model: { provider: id, id: "big" } }, events);
    await run.send("Which model?", []);
    await ended;
    await run.close();
    assert.ok(seen.includes("text: Line two says two. Prompt had 1 parts on big."), `${name} switched to the picked model`);
  }
});

test("registry agents start from npx, uvx or a program already installed; others need a checked download", async () => {
  const { launchOf, removeAgent, readAgents } = await import("./src/harness/acp/acp");
  assert.deepEqual(launchOf({ id: "gemini", name: "Gemini CLI", distribution: { npx: { package: "@google/gemini-cli@0.74.0", args: ["--acp"] } } }).launch,
    { command: "npx", args: ["-y", "@google/gemini-cli@0.74.0", "--acp"], env: {} });
  assert.deepEqual(launchOf({ id: "f", name: "F", distribution: { uvx: { package: "fast-agent-acp==1", args: ["-x"] } } }).launch, { command: "uvx", args: ["fast-agent-acp==1", "-x"], env: {} });
  const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
  const got = launchOf({ id: "g", name: "G", distribution: { binary: { [`linux-${arch}`]: { archive: "https://example.org/g.tar.gz", sha256: "ab", cmd: "./not-installed-anywhere", args: ["acp"] } } } });
  assert.equal(got.launch, undefined);
  assert.deepEqual(got.download, { archive: "https://example.org/g.tar.gz", sha256: "ab", cmd: "./not-installed-anywhere", args: ["acp"], env: {} });
  assert.deepEqual(launchOf({ id: "z", name: "Z", distribution: { binary: { "windows-x86_64": { archive: "x.zip", cmd: "z.exe" } } } }), {});
  await removeAgent("custom-fake-agent");
  await removeAgent("custom-signing-agent");
  await removeAgent("custom-models-agent");
  await removeAgent("custom-config-agent");
  assert.deepEqual(readAgents(), []);
  assert.equal(JSON.parse(await readFile(join(root, "acp-agents.json"), "utf8")).length, 0);
});
