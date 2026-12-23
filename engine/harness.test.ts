import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import type { HarnessAdapter, HarnessEvents, HarnessStart } from "./src/harness/adapter";
import type { NativeSession } from "./src/harness/chat-state";
import type { OmpFrame } from "./src/harness/omp/client";

// Harness settings are loaded once when the engine modules are first imported.
const root = await mkdtemp(join(tmpdir(), "ryoni-harness-"));
process.env.RYONI_ENGINE_HOME = root;
process.env.PATH = root + delimiter + process.env.PATH;
process.on("exit", () => rmSync(root, { recursive: true, force: true }));

/** A harness that is only a script: it records what it is told and answers when the test says so. */
function scripted(id: "claude" | "codex") {
  const told: string[] = [], starts: HarnessStart[] = [];
  let events!: HarnessEvents, sessions = 0, spoken = 0;
  const adapter: HarnessAdapter = {
    id, command: id, install: [id], probe: async () => ({ installed: true, models: [] }),
    async start(options, handlers) {
      starts.push(options); events = handlers;
      events.native(options.resume ?? `${id}-${++sessions}`);
      return { send: async text => { told.push(text); }, steer: async text => { told.push(`steer: ${text}`); }, interrupt: async () => events.end({ aborted: true }), close: async () => undefined };
    },
  };
  const say = (text: string) => { events.step(); events.delta("text", `t${++spoken}`, text); };
  const go = (text: string) => events.delta("text", `t${spoken}`, text);
  return { adapter, told, starts, say, go, get events() { return events; } };
}

test("one chat file goes from harness to harness and each reads only what it missed", async () => {
  const { openChatClient } = await import("./src/harness/chat-client");
  const { readChat, renameChat } = await import("./src/harness/chat-file");
  const path = join(root, "chat.jsonl"), native: Record<string, NativeSession | undefined> = {};
  const open = async (harness: ReturnType<typeof scripted>) => {
    const { id } = harness.adapter;
    const client = await openChatClient(harness.adapter, { chat: { id: "chat-000001", path, cwd: root }, instructions: "Be brief.", models: () => [], native: native[id],
      remember: (session, chat) => { if (chat === "chat-000001") native[id] = session; } });
    const frames: OmpFrame[] = [];
    client.subscribe(frame => { frames.push(frame); });
    return { client, frames };
  };
  const heard = async (harness: ReturnType<typeof scripted>, count: number) => { while (harness.told.length < count) await new Promise(resolve => setTimeout(resolve, 5)); };
  const spoken = async () => (await readChat(path)).branch.flatMap(entry => {
    const message = entry.message as { role: string; content: { type: string; text?: string; name?: string }[] } | undefined;
    return message ? [`${message.role}: ${message.content.map(block => block.text ?? block.name).join("")}`] : [];
  });

  const claude = scripted("claude"), codex = scripted("codex");
  let { client } = await open(claude);
  let turn = client.prompt("The word is walrus");
  await heard(claude, 1);
  assert.equal(claude.told[0], "The word is walrus", "a new chat has nothing to catch up on");
  claude.say("Noted.");
  claude.events.toolStart({ id: "1", name: "bash", args: { command: "ls" } });
  claude.events.toolEnd("1", { content: [{ type: "text", text: "a.txt" }] });
  claude.say("One file.");
  claude.events.usage({ input: 10, output: 5, cost: 0.5 });
  claude.events.end({});
  assert.equal(await turn, "One file.");
  await client.close();
  assert.deepEqual(await spoken(), ["user: The word is walrus", "assistant: Noted.bash", "toolResult: a.txt", "assistant: One file."]);

  ({ client } = await open(codex));
  turn = client.prompt("What was it?");
  await heard(codex, 1);
  assert.match(codex.told[0], /The word is walrus[\s\S]*What was it\?$/, "the next harness is told what was said before");
  codex.say("Walrus.");
  codex.events.end({});
  await turn;
  await client.close();

  const back = await open(claude);
  client = back.client;
  turn = client.prompt("Go on");
  await heard(claude, 2);
  assert.equal(claude.starts[1].resume, "claude-1", "a harness that comes back goes on in its own session");
  assert.equal(claude.starts[1].spent, 0.5);
  assert.match(claude.told[1], /Walrus\.[\s\S]*Go on$/);
  assert.doesNotMatch(claude.told[1], /The word is walrus/, "and is only told what it missed");

  claude.say("First half,");
  await client.request("steer", { message: "Shorter" });
  claude.go(" second half.");
  await client.request("follow_up", { message: "And then?" });
  claude.say("Short.");
  claude.events.end({});
  await heard(claude, 4);
  claude.say("Done.");
  claude.events.end({});
  await turn;
  assert.deepEqual((await spoken()).slice(-6), ["user: Go on", "assistant: First half, second half.", "user: Shorter", "assistant: Short.", "user: And then?", "assistant: Done."],
    "a message sent during an answer comes after it");
  await client.request("follow_up", { message: "One more" });
  await heard(claude, 5);
  await client.request("abort_and_restore_queue");
  assert.ok(back.frames.some(frame => frame.type === "session_settled"));

  const { tree } = await client.request<{ tree: { entry: { id: string } }[] }>("get_tree");
  const { editorText } = await client.request<{ editorText: string }>("fork", { entryId: (await readChat(path)).branch.find(entry => (entry.message as { role?: string })?.role === "user" && JSON.stringify(entry).includes("What was it?"))!.id });
  assert.equal(tree.length, 1);
  assert.equal(editorText, "What was it?");
  const forked = await client.request<{ sessionId: string; sessionFile: string }>("get_state");
  assert.notEqual(forked.sessionFile, path);
  assert.equal((await readChat(forked.sessionFile)).branch.filter(entry => entry.type === "message").length, 4, "a fork keeps what came before that message");
  turn = client.prompt("Another way");
  await heard(claude, 6);
  assert.equal(claude.starts.at(-1)!.resume, undefined);
  assert.match(claude.told[5], /The word is walrus/);
  claude.events.end({ error: "" });
  await assert.rejects(turn);
  await client.close();

  // OMP writes over this first line in place, so a new title may not change how long it is.
  const slot = { type: "title", v: 1, title: "", updatedAt: "2026-01-01T00:00:00.000Z", pad: " ".repeat(150) };
  await writeFile(path, `${JSON.stringify(slot)}\n${await readFile(path, "utf8")}`);
  await renameChat(path, "Größe des Walrosses");
  const first = (await readFile(path, "utf8")).split("\n")[0];
  assert.equal(JSON.parse(first).title, "Größe des Walrosses");
  assert.equal(Buffer.byteLength(first), Buffer.byteLength(JSON.stringify(slot)));
});

test("a goal-only chat survives reopening without OMP or a fabricated user message", async t => {
  const { openChatClient } = await import("./src/harness/chat-client");
  const { ompChats, ompSessionRoots, readOmpMessages } = await import("./src/chat/saved-chats");
  const original = { ...process.env };
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, { HOME: root, RYONI_ENGINE_HOME: root, PATH: root, OMP_PROFILE: "ryoni" });
  t.after(() => {
    delete process.env.OMP_PROFILE;
    Object.assign(process.env, original);
  });
  const folder = join(root, ".omp/profiles/ryoni/agent/sessions");
  assert.deepEqual(await ompSessionRoots(), [folder, join(root, ".local/share/omp/profiles/ryoni/sessions")]);
  const chat = { id: "chat-monitor-001", path: join(folder, "garden", "monitor.jsonl"), cwd: root };
  const harness = scripted("codex");
  const client = await openChatClient(harness.adapter, { chat, instructions: "", models: () => [], remember: () => {} });
  await client.request("set_session_name", { name: "Review the menu" });
  await client.close();
  assert.deepEqual(harness.told, []);
  assert.equal((await ompChats(true)).find(row => row.id === chat.id)?.title, "Review the menu");
  assert.deepEqual(await readOmpMessages(chat.path), []);
  process.env.OMP_PROFILE = "work";
  assert.ok(!(await ompChats(true)).some(row => row.id === chat.id), "profiles stay separate");
});

test("a model picked in the middle of a chat is the one it opens with next time", async () => {
  const { chatHarness, rememberNative, updateChatHarness } = await import("./src/harness/chat-state");
  const first = { provider: "a", id: "first" }, picked = { provider: "a", id: "picked" };
  await updateChatHarness("chat", { harness: "pi", model: first });
  await rememberNative("chat", "chat", "pi", { id: "native", upTo: null });
  await updateChatHarness("chat", { model: picked, effort: "high" });
  await rememberNative("chat", "chat", "pi", { id: "native", upTo: "line" });
  await rememberNative("chat", "fork", "pi", { id: "other", upTo: "line" });
  for (const id of ["chat", "fork"]) assert.deepEqual([chatHarness(id)?.model, chatHarness(id)?.effort], [picked, "high"]);
});

test("a draft can pick a harness, model and effort before a chat exists, without changing defaults", async t => {
  const preferred = { provider: "example", id: "preferred", name: "Preferred" };
  const fallback = { provider: "example", id: "fallback", default: true };
  await writeFile(join(root, "harness-status.json"), JSON.stringify([{ id: "codex", installed: true,
    models: [fallback, { ...preferred, efforts: ["low", "high"], effort: "low" }] }]));
  // This OMP stand-in only lists models without a session. A new session starts with a different model.
  await writeFile(join(root, "omp"), `#!/usr/bin/env node
if (process.argv[2] === "config") { console.log(__dirname); process.exit(); }
const state = { sessionId: "test-omp", sessionFile: __dirname + "/test-omp.jsonl",
  model: ${JSON.stringify(fallback)}, thinkingLevel: "low", thinkingLevels: ["low", "high"] };
console.log(JSON.stringify({ type: "ready" }));
require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
  const req = JSON.parse(line);
  let data = {};
  if (req.type === "get_model_picker" && process.argv.includes("--no-session")) data.rows = [${JSON.stringify(preferred)}];
  if (req.type === "set_model") { state.model = { provider: req.provider, id: req.modelId }; state.thinkingLevel = req.thinkingLevel; }
  if (req.type === "set_thinking_level") state.thinkingLevel = req.level;
  if (req.type === "get_state") data = state;
  console.log(JSON.stringify({ type: "response", id: req.id, success: true, data }));
});
`, { mode: 0o755 });
  const { ompChatRequest, stopOmpChats } = await import("./src/chat/session");
  t.after(stopOmpChats);
  const { defaultHarness, setDefaultHarness } = await import("./src/harness/chat-state");
  await assert.rejects(ompChatRequest({ op: "omp-chat-new", cwd: root, model: { provider: "example", id: "" } }), /provider and model/);
  const { ompModelPicker } = await ompChatRequest({ op: "omp-model-picker", harness: "codex", query: "preferred" });
  const row = ompModelPicker!.rows[0];
  assert.equal(row.harness, "codex");
  const { ompNewChat: codex } = await ompChatRequest({ op: "omp-chat-new", cwd: root, model: row, thinkingLevel: "high" });
  assert.equal(codex?.harness, "codex");
  assert.deepEqual(codex?.model, preferred);
  const { ompChat: opened } = await ompChatRequest({ op: "omp-connect", chatId: codex!.id });
  assert.equal(opened?.thinking, "high");
  assert.equal(defaultHarness(), "ryoni");

  await setDefaultHarness("codex");
  t.after(() => setDefaultHarness("ryoni"));
  const { ompNewChat: plain } = await ompChatRequest({ op: "omp-chat-new", cwd: root });
  assert.equal(plain?.harness, "codex");
  assert.equal(plain?.model?.id, "fallback");
  const { ompModelPicker: picker } = await ompChatRequest({ op: "omp-model-picker", harness: "omp", query: "" });
  const { ompNewChat: omp } = await ompChatRequest({ op: "omp-chat-new", cwd: root, harness: "omp",
    model: { ...picker!.rows[0], harness: "codex" }, thinkingLevel: "high" });
  assert.equal(omp?.model?.id, "preferred");
  const { ompChat } = await ompChatRequest({ op: "omp-connect", chatId: omp!.id });
  assert.equal(ompChat?.harness, "omp");
  assert.equal(ompChat?.thinking, "high");
  await ompChatRequest({ op: "omp-disconnect", chatId: omp!.id });
  const { ompChat: reopened } = await ompChatRequest({ op: "omp-chat-thinking", chatId: omp!.id, level: "low" });
  assert.equal(reopened?.model?.id, "preferred", "an empty chat keeps its selection when reconnected before the first turn");
  assert.equal(reopened?.thinking, "low");
  assert.equal(defaultHarness(), "codex");
});

test("a bot with no harness of its own keeps OMP where it is installed, and answers on the default where it is not", async () => {
  const { botHarness, harnesses, runBotHarness } = await import("./src/harness/registry");
  const { defaultHarness, setDefaultHarness } = await import("./src/harness/chat-state");
  const was = defaultHarness(), path = process.env.PATH, home = process.env.HOME;
  const bin = await mkdtemp(join(tmpdir(), "ryoni-omp-bin-"));
  try {
    await setDefaultHarness("ryoni");
    // The harness PATH also adds ~/.local/bin, so the home has to be empty too.
    process.env.PATH = bin;
    process.env.HOME = bin;
    await harnesses(true);
    assert.equal(await runBotHarness(undefined), "ryoni", "a seeded bot with no harness answers instead of failing on OMP");
    assert.equal(botHarness("omp"), "omp", "a bot set to OMP still runs OMP");
    await writeFile(join(bin, "omp"), "#!/bin/sh\necho omp 1.0.0\n", { mode: 0o755 });
    await harnesses(true);
    assert.equal(await runBotHarness(undefined), "omp", "a bot that has always run on OMP keeps it, with its own provider and model");
  } finally {
    process.env.PATH = path;
    process.env.HOME = home;
    await setDefaultHarness(was);
    await harnesses(true).catch(() => undefined);
    await rm(bin, { recursive: true, force: true });
  }
});

test("a turn whose agent cannot start says it in one plain sentence", async () => {
  const { openOmp } = await import("./src/harness/omp/client");
  const empty = await mkdtemp(join(tmpdir(), "ryoni-noomp-"));
  const previousPath = process.env.PATH;
  process.env.PATH = empty;
  try {
    const cause = await openOmp(root).then(() => undefined, error => error as Error);
    assert.ok(cause, "a missing agent program fails the open instead of hanging it");
    assert.doesNotMatch(cause!.message, /\bPATH\b/, "the owner is not sent a shell path");
    assert.equal(cause!.message, "OMP could not start.", "it names the agent that failed, not Ryoni's own");
  } finally { process.env.PATH = previousPath; await rm(empty, { recursive: true, force: true }); }
});

test("pending chats retain their identity without blocking drafts in saved chats", async t => {
  const { stagedOmpChats, updateStagedOmpChat, retireStagedOmpChats } = await import("./src/chat/staged-chats");
  const { publicEntry } = await import("./src/chat/saved-chats");
  const entry = (i: number) => ({ id: `draft-${i}`, path: join(root, `draft-${i}.jsonl`), cwd: root, title: "New conversation", updated: i });
  const rows = Array.from({ length: 140 }, (_, i) => entry(i));
  t.after(() => retireStagedOmpChats(rows));
  const [created, draft] = rows;
  await updateStagedOmpChat(created, "create");
  await updateStagedOmpChat(created, "draft");
  await updateStagedOmpChat(created, "discard");
  assert.ok((await stagedOmpChats()).has(created.id), "clearing a draft must keep an explicitly created chat");
  for (const row of rows.slice(1)) await updateStagedOmpChat(row, "draft");
  await updateStagedOmpChat(draft, "draft");
  await updateStagedOmpChat({ ...draft, updated: 200 });
  const pending = (await stagedOmpChats()).get(draft.id)!;
  assert.equal(pending.updated, 200);
  assert.deepEqual(Object.keys(publicEntry(pending)).sort(), ["cwd", "id", "title", "updated"]);
  const other = entry(140);
  await assert.rejects(updateStagedOmpChat(other, "draft"), /too many unsent conversations/);
  await writeFile(other.path, "existing transcript");
  await updateStagedOmpChat(other, "draft");
  assert.ok(!(await stagedOmpChats()).has(other.id));
  await updateStagedOmpChat(draft, "discard");
  assert.ok(!(await stagedOmpChats()).has(draft.id));
  await writeFile(created.path, "first turn");
  await updateStagedOmpChat(created);
  assert.ok(!(await stagedOmpChats()).has(created.id));
});

test("a side question starts with the flags its harness knows and keeps a readable failure", async t => {
  const { openChatClient } = await import("./src/harness/chat-client");
  const { claude } = await import("./src/harness/claude/claude");
  const { codex } = await import("./src/harness/codex/codex");
  const { littleCoder } = await import("./src/harness/pi/pi");
  const home = await mkdtemp(join(root, "side-"));
  const original = { ...process.env };
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, { HOME: home, TMPDIR: home, RYONI_ENGINE_HOME: root, PATH: root });
  t.after(() => { for (const key of Object.keys(process.env)) delete process.env[key]; Object.assign(process.env, original); });
  const program = (name: string, body: string) => writeFile(join(root, name), `#!${process.execPath}\n${body}`, { mode: 0o700 });
  // little-coder 1.20 carries Pi 0.83, which stops at a flag it does not know.
  await program("little-coder", `
const args = process.argv.slice(2), send = value => console.log(JSON.stringify(value));
require("node:fs").writeFileSync(process.env.HOME + "/little-coder-args", JSON.stringify(args));
if (args.includes("--no-mcp")) { console.error("Error: Unknown option: --no-mcp"); process.exit(1); }
require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
  const { id, type } = JSON.parse(line);
  send({ type: "response", id, success: true, data: type === "get_state" ? { model: { provider: "local", id: "small" } } : type === "get_commands" ? { commands: [] } : {} });
  if (type !== "prompt") return;
  send({ type: "message_start", message: { role: "assistant" } });
  send({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Side answer" } });
  send({ type: "message_end", message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Side answer" }] } });
  send({ type: "agent_settled" });
});`);
  await program("codex", `
require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
  const { id, method } = JSON.parse(line);
  if (id === undefined) return;
  console.log(JSON.stringify(method === "thread/start" ? { id, error: { code: -32000, message: "unauthorized: refresh failed for api_key=sk-test-123456" } }
    : { id, result: method === "config/read" ? { config: {} } : {} }));
});`);
  await program("claude", `console.error("Error: Invalid API key · Please run /login sk-test-123456"); process.exit(1);`);
  const ask = async (adapter: HarnessAdapter) => {
    const client = await openChatClient(adapter, { chat: { id: `chat-side-${adapter.id}`, path: join(home, `${adapter.id}.jsonl`), cwd: home },
      model: { provider: "local", id: "small" }, instructions: "", models: () => [], remember: () => {} });
    t.after(() => client.close());
    await client.request("btw", { question: "What was decided?" });
    for (let i = 0; i < 250; i++) {
      const { records } = await client.request<{ records: { answer: string; status: string }[] }>("get_btw_history");
      if (records[0]?.status !== "running") return records[0]!.answer;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.fail(`${adapter.id} never answered`);
  };
  assert.equal(await ask(littleCoder), "Side answer");
  const args: string[] = JSON.parse(await readFile(join(home, "little-coder-args"), "utf8"));
  assert.ok(args.includes("--no-session") && !args.includes("--session-dir"), "nothing is saved for a side question");
  for (const adapter of [codex, claude]) {
    const answer = await ask(adapter);
    assert.match(answer, /is not signed in\. Sign in from Settings/);
    assert.doesNotMatch(answer, /sk-test|api_key|Invalid API key/);
  }
});

await import("./omp-providers.test");

test("an OMP project chat sends the desktop line with its turn", async t => {
  const log = join(root, "omp-turns");
  const state = { focusedOutput: "eDP-1", outputs: [{ name: "eDP-1", width: 1920, height: 1200, scale: 1, activeWorkspace: "2" }],
    workspaces: [{ id: "2", index: 2, output: "eDP-1", active: true }], windows: [{ id: "4", appId: "kitty", workspace: "2", focusOrder: 0 }] };
  // A stand-in OMP that keeps its own session model and records every prompt it is given. PATH puts
  // this folder first, so the fake commands answer instead of the ones on this machine.
  await Promise.all([
    writeFile(join(root, "ryoku"), `#!/bin/sh\ncase "$2" in state) printf '%s\\n' '${JSON.stringify(state)}' ;; esac\n`, { mode: 0o755 }),
    writeFile(join(root, "ryoku-shell"), "#!/bin/sh\nexit 0\n", { mode: 0o755 }),
    writeFile(join(root, "ryoport"), "#!/bin/sh\nexit 1\n", { mode: 0o755 }),
    writeFile(join(root, "omp"), `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv[2] === "config") { console.log(__dirname); process.exit(); }
const session = { sessionId: "omp-desktop", sessionFile: __dirname + "/omp-desktop.jsonl",
  model: { provider: "example", id: "one" }, thinkingLevel: "low", thinkingLevels: ["low"] };
let turns = 0;
console.log(JSON.stringify({ type: "ready" }));
require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
  const req = JSON.parse(line);
  if (req.type === "prompt") {
    fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(req.message) + "\\n");
    turns++;
    if (turns === 2 || turns === 3) console.log(JSON.stringify({ type: turns === 2 ? "auto_compaction_end" : "manual_compaction_end", result: { tokensBefore: 500 } }));
    console.log(JSON.stringify({ type: "prompt_result", id: req.id, status: "completed", agentInvoked: true }));
    return;
  }
  const data = req.type === "get_model_picker" ? { rows: [{ provider: "example", id: "one", name: "One" }] } : session;
  console.log(JSON.stringify({ type: "response", id: req.id, success: true, data }));
});
`, { mode: 0o755 }),
  ]);
  const { forgetRyokuDesktop } = await import("./src/integrations/ryoku/ryoku-agent");
  const { ompChatRequest, stopOmpChats, exposeOmpConversationTools } = await import("./src/chat/session");
  t.after(async () => {
    for (const name of ["ryoku", "ryoku-shell", "ryoport", "omp"]) await rm(join(root, name), { force: true });
    await rm(log, { force: true });
    forgetRyokuDesktop();
    await stopOmpChats();
  });
  assert.equal(execFileSync("/bin/sh", ["-c", "command -v ryoku"], { encoding: "utf8" }).trim(), join(root, "ryoku"));
  forgetRyokuDesktop();
  // The engine exposes this seam at startup; a test has to stand in for it.
  exposeOmpConversationTools(() => "Fixture instructions.", async () => [
    { name: "ryoni_ryoku", label: "Ryoku desktop", description: "Fixture desktop tool.", parameters: {}, run: async () => "ok" },
  ], async () => ({ prowl: false, visualBrowser: false, connectors: false, ryoport: false, ryokuDesktop: true, studio: "" }), () => "full", async () => {});
  const { ompNewChat } = await ompChatRequest({ op: "omp-chat-new", cwd: root, harness: "omp", model: { provider: "example", id: "one" } });
  const chatId = ompNewChat!.id;
  let turns: string[] = [];
  for (const text of ["What is in front of me?", "And the wallpaper?", "After automatic compaction?", "After manual compaction?"]) {
    const before = turns.length;
    await ompChatRequest({ op: "omp-send", chatId, text });
    for (let attempt = 0; attempt < 100; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 50));
      turns = (await readFile(log, "utf8").catch(() => "")).trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
      if (turns.length > before && !(await ompChatRequest({ op: "omp-chat", chatId })).ompChat?.busy) break;
    }
  }
  assert.equal(turns.length, 4, "OMP never received the turns");
  assert.match(turns[0], /^What is in front of me\?\n\n<ryoku-desktop>\nRyoku desktop right now: .*in front: kitty\.\n<\/ryoku-desktop>$/s);
  assert.equal(turns[1], "And the wallpaper?");
  assert.match(turns[2], /<ryoku-desktop>/, "automatic compaction forgets desktop facts");
  assert.match(turns[3], /<ryoku-desktop>/, "manual compaction forgets desktop facts");
});
