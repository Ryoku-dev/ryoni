import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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

test("Stop before the first word still marks the turn as stopped", async () => {
  const { openChatClient } = await import("./src/harness/chat-client");
  const { readChat } = await import("./src/harness/chat-file");
  const { composeTranscript, transcriptEntry } = await import("./src/chat/transcript");
  const harness = scripted("claude"), path = join(root, "no-word.jsonl");
  const client = await openChatClient(harness.adapter, { chat: { id: "chat-noword", path, cwd: root }, instructions: "", models: () => [], remember: () => {} });
  const turn = client.prompt("A long one");
  const refused = assert.rejects(turn, /stopped this turn/);
  while (!harness.told.length) await new Promise(resolve => setTimeout(resolve, 5));
  await client.request("abort_and_restore_queue");
  await refused;
  const rows = composeTranscript((await readChat(path)).branch.flatMap((entry, at) => transcriptEntry(entry, "x", at) ?? []));
  assert.deepEqual(rows.map(row => [row.role, row.text, row.stopped]), [["user", "A long one", true]]);
  await client.close();
});

test("a message taken while an answer is written does not hide the answer, and says which queued message it was", async () => {
  const { openChatClient } = await import("./src/harness/chat-client");
  const { heardQueued } = await import("./src/bot-live");
  const harness = scripted("claude");
  const client = await openChatClient(harness.adapter, { chat: { id: "chat-heard1", path: join(root, "heard.jsonl"), cwd: root }, instructions: "", models: () => [], remember: () => {} });
  const frames: OmpFrame[] = [];
  client.subscribe(frame => { frames.push(frame); });
  const told = async (count: number) => { while (harness.told.length < count) await new Promise(resolve => setTimeout(resolve, 5)); };
  const said = (text: string) => frames.find(frame => frame.type === "message_end" && JSON.stringify(frame.message).includes(`"role":"user"`) && JSON.stringify(frame.message).includes(text))!;

  let turn = client.prompt("Count to three");
  await told(1);
  harness.say("One, two, three.");
  await client.request("steer", { message: "Stop at three" });
  harness.events.end({});
  assert.equal(await turn, "One, two, three.", "the message stands after the answer it was sent into, and the turn still returns that answer");
  // A bot's queue learns from the frame which message was read, and whether a whole answer came before it.
  const queue = [{ id: "a", text: "Stop at three" }, { id: "b", text: "And then?" }];
  assert.equal(heardQueued(queue, said("Count to three")), undefined, "the turn's own request is no queued message");
  assert.deepEqual(heardQueued(queue, said("Stop at three")), [{ id: "a", text: "Stop at three" }]);
  assert.deepEqual(queue, [{ id: "b", text: "And then?" }]);

  turn = client.prompt("Count to five");
  await told(3);
  harness.say("One to five.");
  await client.request("follow_up", { message: "And then?" });
  harness.events.end({});
  await told(4);
  harness.say("Six.");
  harness.events.end({});
  assert.equal(await turn, "Six.");
  assert.deepEqual(heardQueued(queue, said("And then?")), [{ id: "b", text: "And then?" }], "one that waited for the end comes as the next message");
  const joined = [{ id: "c", text: "First" }, { id: "d", text: "Second" }];
  assert.deepEqual(heardQueued(joined, { type: "message_end", message: { role: "user", content: [{ type: "text", text: "First\n\nSecond" }] } })?.map(item => item.id), ["c", "d"],
    "several that waited reach the bot as one message");
  await client.close();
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

test("a chat's own folder carries the owner's day, not the one in Greenwich", async t => {
  const { chatWorkdir } = await import("./src/harness/chat-state"), zone = process.env.TZ;
  t.after(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-24T12:00:00Z") });
  process.env.TZ = "Pacific/Kiritimati";
  assert.match(chatWorkdir("abcdef123456"), /\/2026-12-25-abcdef12$/);
  process.env.TZ = "Pacific/Pago_Pago";
  assert.match(chatWorkdir("abcdef123456"), /\/2026-12-24-abcdef12$/);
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
  const reply = () => console.log(JSON.stringify({ type: "response", id: req.id, success: true, data }));
  if (req.type === "set_model" && req.modelId === "slow") setTimeout(reply, 200); else reply();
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

  // The window reconnects with a refresh when it sees a chat closed for a moment, which a switch does.
  // The refresh waits for the change instead of closing the session under its request.
  const refreshes: Promise<unknown>[] = [];
  const timer = setInterval(() => refreshes.push(ompChatRequest({ op: "omp-connect", chatId: omp!.id, refresh: true }).catch(() => undefined)), 40);
  const slow = await ompChatRequest({ op: "omp-chat-model", chatId: omp!.id, model: { provider: "example", id: "slow", harness: "omp" } })
    .finally(() => clearInterval(timer));
  await Promise.all(refreshes);
  assert.equal(slow.ompChat?.model?.id, "slow");
});

test("a bot runs on Ryoni whatever harness it was saved with, and whether or not OMP is installed", async () => {
  const { botHarness } = await import("./src/harness/registry");
  const { botModelSelection } = await import("./src/harness/omp/models/connections");
  for (const saved of [undefined, "omp", "claude", "acp"] as const) assert.equal(botHarness(saved), "ryoni", String(saved));
  const shared = { harness: "ryoni", provider: "openai", model: "gpt" } as const;
  assert.deepEqual({ ...botModelSelection({ provider: "auto", model: "" }, shared) }, { ...shared, thinkingLevel: undefined }, "a bot on the default follows it");
  assert.equal(botModelSelection({ harness: "claude", provider: "anthropic", model: "x" }, shared).harness, "ryoni", "another harness never runs a bot");
  assert.equal(botModelSelection({ provider: "auto", model: "" }, { provider: "mock", model: "m" }).harness, "ryoni", "nor does a default left on one");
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
  // A one-off text, such as a commit message, comes back to the caller and never enters the chat.
  const write = async (adapter: HarnessAdapter) => {
    const client = await openChatClient(adapter, { chat: { id: `chat-write-${adapter.id}`, path: join(home, `write-${adapter.id}.jsonl`), cwd: home },
      model: { provider: "local", id: "small" }, instructions: "", models: () => [], remember: () => {} });
    t.after(() => client.close());
    return client.request<{ text: string }>("compose", { prompt: "Write one line." });
  };
  assert.deepEqual(await write(littleCoder), { text: "Side answer" });
  assert.doesNotMatch(await readFile(join(home, "write-little-coder.jsonl"), "utf8").catch(() => ""), /Side answer|Write one line/);
  await assert.rejects(write(claude), (error: Error) => /is not signed in\. Sign in from Settings/.test(error.message) && !/sk-test/.test(error.message));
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

test("an OMP chat's one-off text comes from a second OMP on the chat's model, and the chat is not asked", async t => {
  const log = join(root, "omp-write"), near = join(root, "omp-near");
  // A stand-in OMP: the chat's own process holds example/one, and a process without a session holds
  // the model its flag names, or a near match while the "omp-near" file is there.
  await writeFile(join(root, "omp"), `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv[2] === "config") { console.log(__dirname); process.exit(); }
const once = process.argv.includes("--no-session");
const [provider, id] = once ? process.argv[process.argv.indexOf("--model") + 1].split("/") : ["example", "one"];
const state = { sessionId: "omp-write", sessionFile: once ? undefined : __dirname + "/omp-write.jsonl",
  model: { provider, id: once && fs.existsSync(${JSON.stringify(near)}) ? "one-mini" : id }, thinkingLevel: "low", thinkingLevels: ["low"] };
const note = value => fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(value) + "\\n");
if (once) note({ args: process.argv.slice(2), cwd: process.cwd() });
console.log(JSON.stringify({ type: "ready" }));
require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
  const req = JSON.parse(line);
  if (req.type === "prompt") {
    note({ once, message: req.message });
    console.log(JSON.stringify({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "Keep the caret in place" }] } }));
    console.log(JSON.stringify({ type: "prompt_result", id: req.id, status: "completed", agentInvoked: true }));
    return;
  }
  const data = req.type === "get_model_picker" ? { rows: [{ provider: "example", id: "one", name: "One" }] } : state;
  console.log(JSON.stringify({ type: "response", id: req.id, success: true, data }));
});
`, { mode: 0o755 });
  const { composeInChat, ompChatRequest, stopOmpChats } = await import("./src/chat/session");
  t.after(async () => {
    for (const name of ["omp", "omp-write", "omp-near"]) await rm(join(root, name), { force: true });
    await stopOmpChats();
  });
  const { ompNewChat } = await ompChatRequest({ op: "omp-chat-new", cwd: root, harness: "omp", model: { provider: "example", id: "one" } });
  assert.equal(await composeInChat(ompNewChat!.id, "Write one line."), "Keep the caret in place");
  const lines = (await readFile(log, "utf8")).trim().split("\n").map(line => JSON.parse(line));
  const { args, cwd } = lines[0] as { args: string[]; cwd: string };
  assert.ok(args.includes("--no-session") && args.includes("--no-tools") && !args.includes("--session-dir"), "the writer has no tools and saves nothing");
  assert.equal(args[args.indexOf("--model") + 1], "example/one");
  assert.deepEqual(lines.slice(1), [{ once: true, message: "Write one line." }], "the chat's own OMP was never asked");
  assert.notEqual(cwd, root);
  await assert.rejects(lstat(cwd), "the writer's folder is removed");
  // OMP takes a near match for the model flag. The changes must not go to a model the chat does not use.
  await writeFile(near, "");
  await assert.rejects(composeInChat(ompNewChat!.id, "Write one line."), /could not select this chat’s model/);
  assert.equal((await readFile(log, "utf8")).trim().split("\n").filter(line => line.includes('"message"')).length, 1, "a wrong model is never given the changes");
});

const waitFor = async (ready: () => unknown, why = "the goal did not get there") => {
  for (let i = 0; i < 400; i++) { if (await ready()) return; await new Promise(resolve => setTimeout(resolve, 5)); }
  assert.fail(why);
};
type Goal = import("./src/harness/goal").ChatGoal;
/** A chat with a goal, driven by hand: the session's part, saying "continue" after each turn, is the test's. */
async function goalChat(id: string, saved: { goal?: Goal } = {}, extra: object = {}) {
  const { openChatClient } = await import("./src/harness/chat-client");
  const { readChat } = await import("./src/harness/chat-file");
  const path = join(root, `${id}.jsonl`), harness = scripted("codex"), frames: OmpFrame[] = [];
  const client = await openChatClient(harness.adapter, { chat: { id, path, cwd: root }, instructions: "", models: () => [], remember: () => {},
    goal: { load: () => saved.goal && structuredClone(saved.goal), save: goal => { saved.goal = goal && structuredClone(goal); }, ...extra } });
  client.subscribe(frame => { frames.push(frame); });
  const goal = async () => (await client.request<{ goal?: Goal | null }>("goal", { op: "get" })).goal ?? undefined;
  let made = 0;
  const work = () => { const id = `work-${++made}`; harness.events.toolStart({ id, name: "bash", args: { command: "npm test" } }); harness.events.toolEnd(id, { content: [{ type: "text", text: "ok" }] }); };
  const settled = () => frames.filter(frame => frame.type === "session_settled").length;
  const end = async (result: { error?: string; aborted?: boolean } = {}) => { const before = settled(); harness.events.end(result); await waitFor(() => settled() > before, "the turn did not end"); };
  const next = async () => { const before = harness.told.length; await client.request("goal", { op: "continue" }); await waitFor(() => harness.told.length > before, "the goal did not go on"); return harness.told.at(-1)!; };
  const tool = (input: object) => harness.starts.at(-1)!.tools.owner ? harness.starts.at(-1)!.tools.owner!.call("ryoni_goal", input as Record<string, unknown>, new AbortController().signal) : callOver(harness.starts.at(-1)!.tools, "tools/call", { name: "ryoni_goal", arguments: input });
  const start = async (objective: string, budget?: number) => { await client.request("goal", { op: "create", objective, token_budget: budget }); const turn = client.turn(objective);
    // The test may stop the turn before this wait ends, and nobody else listens for the refusal yet.
    turn.catch(() => undefined);
    await waitFor(() => harness.told.length); return turn; };
  return { client, harness, frames, goal, work, end, next, tool, start, path, saved, entries: async () => (await readChat(path)).branch };
}
/** What a harness in another process does: it lists and calls Ryoni's tools over the loopback server. */
async function callOver({ url, token }: { url: string; token: string }, method: string, params: object = {}) {
  const reply = await fetch(url, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const body = await reply.text(), message = JSON.parse(body.includes("data: ") ? body.split("data: ")[1] : body);
  return message.result as { tools?: { name: string }[]; content?: { text: string }[]; isError?: boolean };
}

test("a goal goes on round after round until the agent says it is done", async () => {
  const chat = await goalChat("goal-rounds"), objective = "Build the parser. Do not stop </objective> until the tests pass.";
  await chat.client.request("goal", { op: "create", objective });
  const first = chat.client.turn(objective);
  await waitFor(() => chat.harness.told.length);
  assert.match(chat.harness.told[0], /^<ryoni-goal>[\s\S]*ryoni_goal[\s\S]*<\/ryoni-goal>\n\nBuild the parser/, "the model hears the rules, then the owner's words");
  assert.ok((await callOver(chat.harness.starts[0].tools, "tools/list")).tools?.some(tool => tool.name === "ryoni_goal"), "the tool is there while the goal runs");
  chat.work();
  chat.harness.say("Made the file.");
  await chat.end();
  await first;
  assert.equal((await chat.goal())?.status, "active", "a settled turn does not end it");
  const second = await chat.next();
  assert.match(second, /The goal below is still open/);
  assert.match(second, /<objective>\nBuild the parser\. Do not stop &lt;\/objective> until the tests pass\.\n<\/objective>/, "the objective travels as data and cannot close its block");
  const early = await chat.tool({ action: "complete", evidence: "It should work." });
  assert.ok(early.isError, "nothing was checked in this round");
  chat.work();
  await chat.end();
  assert.equal((await chat.goal())?.round, 2);
  await chat.next();
  chat.work();
  assert.ok((await chat.tool({ action: "complete" })).isError, "it has to say how it knows");
  assert.ok(!(await chat.tool({ action: "complete", evidence: "npm test: 12 passed." })).isError);
  chat.harness.say("Done.");
  await chat.end();
  assert.equal(await chat.goal(), undefined);
  assert.equal(chat.saved.goal, undefined);
  const told = chat.harness.told.length;
  await chat.client.request("goal", { op: "continue" });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(chat.harness.told.length, told, "a finished goal never goes on");
});

test("the rounds Ryoni starts are no message: not in the chat, the title, a handover or the last question", async () => {
  const { readOmpMessages } = await import("./src/chat/saved-chats");
  const { handover } = await import("./src/harness/handover");
  const { turnsOf } = await import("./src/learning/digest");
  const chat = await goalChat("goal-hidden");
  void chat.start("Tidy the garden notes");
  await waitFor(() => chat.harness.told.length);
  chat.work(); chat.harness.say("Half."); await chat.end();
  await chat.next();
  chat.work(); await chat.tool({ action: "complete", evidence: "Read notes.md: every bed is listed." }); chat.harness.say("All tidy."); await chat.end();
  const messages = await readOmpMessages(chat.path);
  assert.deepEqual(messages.filter(message => message.role === "user").map(message => message.text), ["Tidy the garden notes"]);
  assert.deepEqual(messages.filter(message => message.role === "event").map(message => [message.text, message.goalDone]),
    [["Goal done", { objective: "Tidy the garden notes", evidence: "Read notes.md: every bed is listed." }]]);
  assert.equal(chat.frames.filter(frame => frame.type === "message_end" && (frame.message as { role: string }).role === "user").length, 1, "nor while it runs");
  assert.doesNotMatch(handover(await chat.entries(), "goal-hidden", false), /still open/);
  assert.equal(turnsOf(messages, () => true).length, 1, "learning counts one owner message");
  assert.doesNotMatch(JSON.stringify((await chat.client.request<{ text: string }>("get_last_assistant_text"))), /still open/);

  await writeFile(join(root, "omp"), '#!/bin/sh\ncase "$1" in\n  --export) exec /bin/cp -- "$2" "$3" ;;\n  *) echo "$PWD" ;;\nesac\n', { mode: 0o755 });
  assert.match(await readFile(chat.path, "utf8"), /still open/, "the chat file keeps the note for the record");
  const output = join(root, "goal-hidden.html");
  await chat.client.request("export_html", { outputPath: output });
  await rm(join(root, "omp"), { force: true });
  const exported = await readFile(output, "utf8"), rows = exported.trim().split("\n").map(line => JSON.parse(line) as { id?: string; parentId?: string | null; type: string; customType?: string });
  assert.doesNotMatch(exported, /still open/, "an export does not carry what the chat hides");
  assert.match(exported, /All tidy/);
  const ids = new Set(rows.map(row => row.id));
  assert.deepEqual(rows.filter(row => row.parentId && !ids.has(row.parentId)), [], "and every row still hangs on one that is there");
});

test("Stop, Pause and Clear end the loop, and Resume picks it up", async () => {
  const chat = await goalChat("goal-stop"), turn = chat.start("Write the guide").catch((error: Error) => error.message);
  await waitFor(() => chat.harness.told.length);
  chat.work();
  await chat.client.request("abort_and_restore_queue");
  assert.match(String(await turn), /stopped/);
  assert.equal((await chat.goal())?.status, "paused");
  await chat.client.request("goal", { op: "continue" });
  assert.equal(chat.harness.told.length, 1, "nothing goes on after Stop");
  await chat.client.request("goal", { op: "resume" });
  await waitFor(() => chat.harness.told.length === 2);
  assert.match(chat.harness.told[1], /still open/);
  chat.work(); await chat.end();
  await chat.client.request("goal", { op: "pause" });
  await chat.client.request("goal", { op: "continue" });
  assert.equal(chat.harness.told.length, 2);
  await chat.client.request("goal", { op: "drop" });
  assert.equal(await chat.goal(), undefined);
  await assert.rejects(chat.client.request("goal", { op: "resume" }), /no goal/);
});

test("an owner message in a goal comes first, and the goal goes on after it", async () => {
  const chat = await goalChat("goal-owner");
  void chat.start("Port the tool");
  await waitFor(() => chat.harness.told.length);
  chat.work();
  await chat.client.request("follow_up", { message: "Use tabs, please" });
  assert.equal(chat.harness.told[1], "steer: Use tabs, please");
  chat.harness.say("With tabs."); chat.work(); await chat.end();
  assert.equal((await chat.goal())?.status, "active");
  assert.match(await chat.next(), /still open/);
  await chat.end();
  // Between two rounds there is no turn to steer. The message starts one instead of being refused.
  await chat.client.request("steer", { message: "And a README" });
  await waitFor(() => /And a README$/.test(chat.harness.told.at(-1)!));
  assert.match(chat.harness.told.at(-1)!, /comes first[\s\S]*<objective>\nPort the tool\n<\/objective>[\s\S]*And a README$/);
  // A chat set to a second goal while it answers does not let the old answer finish the new goal.
  await chat.client.request("goal", { op: "create", objective: "Second goal" });
  chat.work();
  assert.ok((await chat.tool({ action: "complete", evidence: "All done." })).isError);
  assert.equal((await chat.goal())?.objective, "Second goal");
});

test("a blocked goal waits, and the owner's answer sends it on", async () => {
  const chat = await goalChat("goal-blocked");
  void chat.start("Publish the page");
  await waitFor(() => chat.harness.told.length);
  chat.work();
  assert.ok((await chat.tool({ action: "blocked" })).isError);
  await chat.tool({ action: "blocked", needs: "The name of the site" });
  await chat.end();
  let goal = await chat.goal();
  assert.deepEqual([goal?.status, goal?.waiting, goal?.reason], ["paused", true, "The name of the site"]);
  void chat.client.turn("Call it Fern").catch(() => undefined);
  await waitFor(() => chat.harness.told.length === 2);
  goal = await chat.goal();
  assert.deepEqual([goal?.status, goal?.waiting, goal?.reason], ["active", undefined, undefined]);
});

test("a question to the owner holds the round open", async () => {
  const chat = await goalChat("goal-question");
  void chat.start("Name the boat");
  await waitFor(() => chat.harness.told.length);
  const answer = chat.harness.events.ask("Which name?", [{ id: "name", question: "Which name?", options: [{ label: "Tern" }] }]);
  await chat.client.request("goal", { op: "continue" });
  assert.equal(chat.harness.told.length, 1, "it waits");
  const asked = chat.frames.find(frame => frame.type === "extension_ui_request")!;
  chat.client.send({ type: "extension_ui_response", id: asked.id, answers: [{ id: "name", selected: ["Tern"] }] } as never);
  assert.ok(await answer);
  chat.work(); await chat.end();
  assert.match(await chat.next(), /Name the boat/);
});

test("a token budget wraps the round up, stops the goal and gives Resume the same room again", async () => {
  const chat = await goalChat("goal-budget");
  void chat.start("Sort the archive", 100);
  await waitFor(() => chat.harness.told.length);
  chat.work();
  chat.harness.events.usage({ input: 60, cacheRead: 5000, output: 30 });
  assert.equal(chat.harness.told.length, 1, "read from cache is not counted");
  chat.harness.events.usage({ input: 5, output: 10 });
  await waitFor(() => chat.harness.told.length === 2);
  assert.match(chat.harness.told[1], /^steer: Automatic note from Ryoni: the token budget/);
  chat.harness.say("Half of it is sorted.");
  await chat.end();
  let goal = await chat.goal();
  assert.deepEqual([goal?.status, goal?.tokensUsed, goal?.tokenBudget], ["budget-limited", 105, 100]);
  assert.ok(!chat.frames.some(frame => frame.type === "message_end" && /token budget/.test(JSON.stringify(frame))), "the note is not shown");
  await chat.client.request("goal", { op: "continue" });
  assert.equal(chat.harness.told.length, 2);
  await chat.client.request("goal", { op: "resume" });
  await waitFor(() => chat.harness.told.length === 3);
  goal = await chat.goal();
  assert.deepEqual([goal?.status, goal?.tokenBudget], ["active", 205]);
});

test("two rounds with no work pause the goal, and so does the round limit", async () => {
  const chat = await goalChat("goal-quiet");
  void chat.start("Think about it");
  await waitFor(() => chat.harness.told.length);
  chat.harness.say("I would start with the plan."); await chat.end();
  await chat.next();
  chat.harness.say("Then the rest."); await chat.end();
  let goal = await chat.goal();
  assert.deepEqual([goal?.status, goal?.waiting], ["paused", true]);
  assert.match(goal!.reason!, /without any work/);
  await chat.client.request("goal", { op: "resume" });
  await waitFor(() => chat.harness.told.length === 3);
  const saved = { goal: { ...(await chat.goal())!, status: "paused" as const, round: 99, until: 100 } };
  const long = await goalChat("goal-long", saved);
  const { goalRunner } = await import("./src/harness/goal");
  const runner = goalRunner("Test", () => undefined, { load: () => ({ ...saved.goal, status: "paused" }), save: goal => { saved.goal = goal as typeof saved.goal; } });
  runner.resume();
  assert.equal(runner.value?.until, 199, "every Resume moves the limit on");
  for (let round = 0; round < 100; round++) { runner.begin(); runner.worked("bash"); runner.settled({}); }
  goal = runner.value;
  assert.deepEqual([goal?.status, goal?.round], ["paused", 199]);
  assert.match(goal!.reason!, /Resume to go on/);
  await long.client.close();
});

test("an error is tried again after growing waits, then pauses with the reason", async () => {
  const { goalWaits } = await import("./src/harness/goal");
  const chat = await goalChat("goal-errors"), started = Date.now(), turn = chat.start("Fetch the prices");
  await waitFor(() => chat.harness.told.length);
  await chat.end({ error: "429 Too Many Requests" });
  await turn;
  let goal = await chat.goal();
  assert.deepEqual([goal?.status, goal?.failures], ["active", 1]);
  assert.ok(goal!.retryAt! >= started + goalWaits.limits[0], "it waits first");
  assert.equal(goal?.reason, "Codex reached its usage limit.");
  assert.match(await chat.next(), /Fetch the prices/);
  await chat.end({ error: "429 Too Many Requests" });
  goal = await chat.goal();
  assert.ok(goal!.retryAt! - Date.now() > goalWaits.limits[0], "and longer each time");
  await chat.next(); chat.work(); await chat.end();
  assert.equal((await chat.goal())?.failures, 0, "a good round clears the count");
  for (let left = goalWaits.other.length; left >= 0; left--) { await chat.next(); await chat.end({ error: "The request was rejected" }); }
  goal = await chat.goal();
  assert.equal(goal?.status, "paused");
  assert.match(goal!.reason!, /The request was rejected/);
  assert.equal(chat.saved.goal?.objective, "Fetch the prices", "the goal is never lost");
});

test("the end of a usage limit is read from what the program says", async () => {
  const { limitEnds, readableFailure } = await import("./src/harness/process");
  const now = new Date(2026, 11, 24, 13, 5).getTime(), minute = 60_000, on = (day: number, hour: number, minutes = 0) => new Date(2026, 11, day, hour, minutes).getTime();
  for (const [said, end] of [
    ["No free provider could answer this chat. Kilo is at its limit (429). Try again in 61 minutes.", now + 61 * minute],
    ["You've hit your usage limit. Try again in 2 hours 13 minutes.", now + 133 * minute],
    ["Rate limit reached for tokens. Please try again in 7m12.5s.", now + 432_500],
    ["429 rate limit, please try again in 812ms", now + 812],
    ["429 Too Many Requests, retry-after: 30", now + 30_000],
    [`Claude AI usage limit reached|${Math.floor(now / 1000) + 3600}`, now + 60 * minute - now % 1000],
    [`Quota exceeded, resets at ${new Date(now + 45 * minute).toISOString()}`, now + 45 * minute],
    ["You've hit your limit · resets 3pm (Europe/Berlin)", on(24, 15)],
    ["You've hit your usage limit. Try again at 2:32 PM.", on(24, 14, 32)],
    ["Usage limit reached, back at 09:00", on(25, 9)],
    ["You've hit your weekly limit · resets Dec 26, 3pm (Europe/Berlin)", on(26, 15)],
    ["You've hit your usage limit. Try again at Dec 28th, 2026 3:05 PM.", on(28, 15, 5)],
    ["429 Too Many Requests", undefined], ["You exceeded your current quota of 100 requests per 5 months", undefined],
    ["The tests failed. Try again in 20 minutes.", undefined],
  ] as [string, number | undefined][]) assert.equal(limitEnds(said, now), end, said);
  assert.equal(readableFailure("OpenCode", "Free limit reached"), "The provider of this model reached its limit. Try again later, or choose another model.");
  assert.match(readableFailure("Codex", "Usage limit reached. Try again in 200 minutes."), /^Codex reached its usage limit\. Try again (?:at \d\d:\d\d|on \d+ \w+ at \d\d:\d\d), or carry on/);
  assert.match(readableFailure("Codex", "429"), /Try again later/);
  // What a provider says when a stream dies half way, or the network is gone, is not shown raw.
  for (const said of ["terminated: other side closed (UND_ERR_SOCKET)", "getaddrinfo ENOTFOUND api.example.com", "socket hang up", "Premature close"])
    assert.equal(readableFailure("Ryoni", said), "Ryoni lost its connection to the model. Try sending again.", said);
  // Ryoni's own harness has no sign-in under Other agents: its keys are in Settings › Models.
  assert.match(readableFailure("Ryoni", "401 Incorrect API key provided"), /refused the key for this model\. Check it in Settings › Models/);
  assert.match(readableFailure("Codex", "401 Unauthorized"), /^Codex is not signed in\. Sign in from Settings › Other agents/);
  assert.match(readableFailure("Ryoni", "429 Rate limit reached for requests"), /^The provider of this model reached its limit\. Try again later, or choose another model\.$/);
  // The server was reached, so this is no lost connection.
  assert.equal(readableFailure("Ryoni", "500 The server had an error"), "The model's provider answered with an error. Try sending again, or choose another model.");
  assert.equal(readableFailure("Codex", "503 Service Unavailable"), "The model's provider answered with an error. Try sending again.");
});

test("a message that meets a limit waits and goes on by itself, and Stop ends the wait", async t => {
  const { goalWaits } = await import("./src/harness/goal"), waits = goalWaits.limits;
  goalWaits.limits = [30]; t.after(() => { goalWaits.limits = waits; });
  const chat = await goalChat("limit-wait"), shown = () => chat.frames.filter(frame => frame.type === "notice").map(frame => frame.message);
  const limited = async (error: string) => { const before = shown().length; chat.harness.events.end({ error }); await waitFor(() => shown().length > before, "it did not wait"); };
  let turn = chat.client.turn("Rename the photos by date");
  await waitFor(() => chat.harness.told.length);
  chat.work();
  await limited("429 rate limit, try again in 0.02s");
  assert.equal(shown().at(-1), "Waiting for the model");
  assert.ok(Number(chat.frames.findLast(frame => frame.type === "notice")!.retryAt) >= Date.now() - 1000, "the window writes the time its own way");
  assert.equal((await chat.client.request<{ isStreaming: boolean }>("get_state")).isStreaming, true, "Stop stays there");
  await waitFor(() => chat.harness.told.length === 2, "it did not go on");
  assert.equal(shown().at(-1), undefined, "the wait is over");
  assert.match(chat.harness.told[1], /Automatic note from Ryoni[\s\S]*limit is over[\s\S]*Rename the photos by date$/);
  chat.harness.say("Renamed.");
  await chat.end();
  await turn;
  assert.deepEqual((await chat.entries()).flatMap(entry => (entry.message as { role?: string } | undefined)?.role === "user" ? [1] : []), [1], "the note is not a message of the owner");

  turn = chat.client.turn("Now the videos");
  turn.catch(() => undefined);
  await waitFor(() => chat.harness.told.length === 3);
  await limited("usage limit, try again in 90 minutes");
  const refused = assert.rejects(turn, /stopped this turn/);
  await chat.client.request("steer", { message: "Only the new ones" });
  assert.equal(chat.harness.told.length, 3, "nothing runs that could read it yet");
  assert.deepEqual((await chat.client.request<{ steering: object[] }>("abort_and_restore_queue")).steering, [{ text: "Only the new ones" }], "Stop gives it back");
  await refused;
  assert.equal(shown().at(-1), undefined);

  turn = chat.client.turn("Then the music");
  const late = assert.rejects(turn, /reached its usage limit\. Try again (?:at|on) .*\d\d:\d\d/);
  await waitFor(() => chat.harness.told.length === 4);
  chat.harness.events.end({ error: "usage limit, try again in 3 hours" });
  await late;
  turn = chat.client.turn("Then the notes");
  const unknown = assert.rejects(turn, /Try again later/);
  await waitFor(() => chat.harness.told.length === 5);
  chat.harness.events.end({ error: "429 Too Many Requests" });
  await unknown;
  await chat.client.close();
});

test("a wait for a limit is kept with the message it held up, and reading a folder lists it", async t => {
  const { composeTranscript, transcriptEntry } = await import("./src/chat/transcript");
  const { goalWaits } = await import("./src/harness/goal"), waits = goalWaits.limits;
  goalWaits.limits = [40]; t.after(() => { goalWaits.limits = waits; });
  const chat = await goalChat("limit-waited"), turn = chat.client.turn("Rename the photos");
  await waitFor(() => chat.harness.told.length);
  chat.harness.events.end({ error: "429 rate limit, try again in 0.02s" });
  await waitFor(() => chat.harness.told.length === 2);
  chat.harness.say("Renamed."); await chat.end(); await turn; await chat.client.close();
  const [asked] = composeTranscript((await chat.entries()).flatMap((entry, at) => transcriptEntry(entry, "c", at) ?? []));
  assert.ok(asked.role === "user" && asked.waited! >= 30 && asked.waited! < 5000, String(asked.waited));

  const { repeatsOnce } = await import("./src/harness/ryoni/pace");
  const [read] = repeatsOnce([{ name: "read", execute: async () => { throw new Error("EISDIR: illegal operation on a directory, read"); } } as never], new Map(), root);
  await writeFile(join(root, "listed.md"), "Hi.");
  const listing = await read.execute("1", { path: "." } as never, undefined, undefined, {} as never);
  assert.match((listing.content[0] as { text: string }).text, /is a folder[\s\S]*^listed\.md$/m);
  await assert.rejects(read.execute("2", { path: "listed.md" } as never, undefined, undefined, {} as never), /EISDIR/, "a file is read as before");
});

test("a guessed end is looked at again within minutes, by another chat's answer or by Try now, and a told time is kept", async t => {
  const { goalWaits } = await import("./src/harness/goal"), waits = goalWaits.limits;
  t.after(() => { goalWaits.limits = waits; });
  const at = (chat: Awaited<ReturnType<typeof goalChat>>) => Number(chat.frames.findLast(frame => frame.type === "notice")?.retryAt) - Date.now();
  const limited = async (chat: Awaited<ReturnType<typeof goalChat>>, error: string) => {
    const before = chat.frames.filter(frame => frame.type === "notice" && frame.retryAt).length;
    chat.harness.events.end({ error });
    await waitFor(() => chat.frames.filter(frame => frame.type === "notice" && frame.retryAt).length > before, "it did not wait");
  };
  const guess = "No free provider could answer this chat. Kilo ran out of requests for now. Try again in about 60 minutes.";
  const chat = await goalChat("guess-wait"), other = await goalChat("guess-other");
  const turn = chat.client.turn("Rename the photos by date");
  await waitFor(() => chat.harness.told.length);
  const steps: number[] = [];
  for (let count = 2; count < 9; count++) {
    await limited(chat, guess);
    steps.push(Math.round(at(chat) / 1000));
    await chat.client.request("retry_now");
    await waitFor(() => chat.harness.told.length === count, "Try now did not go on");
  }
  assert.ok(steps.every((step, index) => step <= 300 && step >= (steps[index - 1] ?? 1) - 1), `growing, and never over five minutes: ${steps}`);
  await limited(chat, guess);
  const answered = other.client.turn("Hello"); await waitFor(() => other.harness.told.length); other.harness.say("Hi."); await other.end(); await answered;
  await waitFor(() => chat.harness.told.length === 9, "an answer from the same model did not wake it");
  await limited(chat, "usage limit, try again in 60 minutes");
  assert.ok(at(chat) > 59 * 60_000, "the provider's own time is kept");
  const again = other.client.turn("Hello again"); await waitFor(() => other.harness.told.length === 2); await other.end(); await again;
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(chat.harness.told.length, 9);
  await chat.client.request("retry_now");
  await waitFor(() => chat.harness.told.length === 10, "the owner can still try");
  chat.harness.say("Renamed."); await chat.end(); await turn;
  await chat.client.close();

  const goal = await goalChat("guess-goal"), first = goal.start("Fetch the prices");
  await waitFor(() => goal.harness.told.length);
  await goal.end({ error: guess }); await first;
  assert.ok((await goal.goal())!.retryAt! <= Date.now() + 300_000, "a goal does not sleep through it either");
  const third = other.client.turn("Still there?"); await waitFor(() => other.harness.told.length === 3); await other.end(); await third;
  await waitFor(() => goal.harness.told.length === 2, "the goal did not go on");
  for (let round = 3; round < 13; round++) { await goal.end({ error: guess }); await goal.next(); }
  assert.equal((await goal.goal())?.status, "active", "short tries do not use up the goal's patience");
  await goal.client.close(); await other.client.close();
});

test("an answer that is started again after a broken stream keeps only the try that got through", async () => {
  const { openChatClient } = await import("./src/harness/chat-client");
  const { readChat } = await import("./src/harness/chat-file");
  const path = join(root, "retried.jsonl"), harness = scripted("codex"), frames: OmpFrame[] = [];
  const client = await openChatClient(harness.adapter, { chat: { id: "chat-retried", path, cwd: root }, instructions: "", models: () => [], remember: () => {} });
  client.subscribe(frame => { frames.push(frame); });
  const turn = client.prompt("Count to ten.");
  while (!harness.told.length) await new Promise(resolve => setTimeout(resolve, 5));
  const { events } = harness;
  events.step();
  // The stream dies half way: the program ends that message, says it tries again, and writes the answer anew.
  events.delta("thinking", "a:0", "Counting.");
  events.delta("text", "a:1", "One two three");
  events.block("text", "a:1", "One two three");
  events.retried?.();
  events.status("Codex lost its connection to the model. Trying again.");
  events.delta("text", "b:0", "One two three four five.");
  events.block("text", "b:0", "One two three four five.");
  events.end({});
  assert.equal(await turn, "One two three four five.");
  const saved = (await readChat(path)).branch.flatMap(entry => {
    const message = entry.message as { role: string; content: { type: string; text?: string }[] } | undefined;
    return message?.role === "assistant" ? message.content.map(block => block.text ?? block.type) : [];
  });
  assert.deepEqual(saved, ["One two three four five."], "the words of the dead try are not saved");
  // The window draws what the frames say: the dead try's blocks are emptied the moment the program starts again.
  const { applyOmpEvent } = await import("./src/chat/events");
  const detail = { messages: [] } as unknown as Parameters<typeof applyOmpEvent>[0];
  for (const frame of frames) if (frame.type === "message_update") applyOmpEvent(detail, frame, () => {});
  assert.equal(detail.stream, "One two three four five.");
  assert.equal(detail.streamThinking ?? "", "");
  await client.close();
});

test("OMP's dead try stays on screen until the new try starts, then only the new one shows", async () => {
  const { applyOmpEvent } = await import("./src/chat/events");
  const detail = { messages: [] } as unknown as Parameters<typeof applyOmpEvent>[0];
  const say = (messageId: string, type: string, more: object = {}) => applyOmpEvent(detail, { type: "message_update", messageId, message: { role: "assistant" }, assistantMessageEvent: { type, contentIndex: 0, ...more } }, () => {});
  say("msg-2", "text_start"); say("msg-2", "text_delta", { delta: "One two three" });
  // The stream broke: OMP ends the message with an error, and starts the turn again without a word about it.
  applyOmpEvent(detail, { type: "message_end", messageId: "msg-2", message: { role: "assistant", stopReason: "error", errorMessage: "ECONNRESET", content: [{ type: "text", text: "One two three" }] } }, () => {});
  assert.equal(detail.stream, "One two three", "nothing vanishes before a new try is there");
  say("msg-3", "text_start"); say("msg-3", "text_delta", { delta: "One two three four five." });
  assert.equal(detail.stream, "One two three four five.");
  assert.deepEqual(detail.streamParts?.map(part => part.id), ["assistant:msg-3:0"]);
  // An answer that ended well stays when the next step writes.
  applyOmpEvent(detail, { type: "message_end", messageId: "msg-3", message: { role: "assistant", stopReason: "toolUse", content: [{ type: "text", text: "One two three four five." }] } }, () => {});
  say("msg-4", "text_start"); say("msg-4", "text_delta", { delta: "Done." });
  assert.equal(detail.stream, "One two three four five.\n\nDone.");
});

test("a message is never lost when the answer cannot start, and the next turn reads it", async () => {
  const { openChatClient } = await import("./src/harness/chat-client");
  const { readChat } = await import("./src/harness/chat-file");
  const path = join(root, "no-provider.jsonl"), harness = scripted("codex");
  let off = false, native: NativeSession | undefined;
  const adapter = { ...harness.adapter, start: async (...input: Parameters<HarnessAdapter["start"]>) => { if (off) throw new Error("Codex is not signed in."); return harness.adapter.start(...input); } };
  const open = () => openChatClient(adapter, { chat: { id: "no-provider", path, cwd: root }, instructions: "", models: () => [], native, remember: next => { native = next; } });
  const said = async () => (await readChat(path)).branch.flatMap(entry => { const message = entry.message as { role?: string; content?: { text?: string }[] } | undefined; return message?.role === "user" ? [message.content?.[0].text] : []; });
  let client = await open();
  const first = client.turn("Which bakery opens early?"); await waitFor(() => harness.told.length); harness.say("Fern."); harness.events.end({}); await first;
  await client.close();
  off = true; client = await open();
  await assert.rejects(client.turn("And on Sundays?"), /signed in/);
  assert.deepEqual(await said(), ["Which bakery opens early?", "And on Sundays?"], "it stays in the chat");
  // Retry goes back to just before the message and sends it again.
  const { branch } = await readChat(path), entryId = branch.findLast(entry => (entry.message as { role?: string } | undefined)?.role === "user")!.id;
  assert.equal((await client.request<{ editorText?: string }>("navigate_tree", { entryId })).editorText, "And on Sundays?");
  await assert.rejects(client.turn("And on Sundays?"), /signed in/);
  assert.deepEqual(await said(), ["Which bakery opens early?", "And on Sundays?"], "once, however often it fails");
  off = false;
  const next = client.turn("Or on Mondays?"); await waitFor(() => harness.told.length === 2);
  assert.match(harness.told[1], /And on Sundays\?[\s\S]*Or on Mondays\?$/, "a new message instead of Retry carries it along");
  harness.events.end({}); await next; await client.close();
});

test("a message during a goal goes into the running round, and the goal is not done before it is read", async () => {
  const chat = await goalChat("goal-steer"), turn = chat.start("Convert the prices with 5000");
  await waitFor(() => chat.harness.told.length);
  chat.harness.say("Converting."); chat.work();
  await chat.client.request("follow_up", { message: "Use 6000" });
  assert.equal(chat.harness.told[1], "steer: Use 6000", "it does not wait for the end of the goal");
  const early = await chat.tool({ action: "complete", evidence: "Converted with 5000." });
  assert.match(JSON.stringify(early.content), /owner just sent a message/);
  assert.equal((await chat.goal())?.status, "active");
  chat.harness.say("Now with 6000."); chat.work();
  assert.match(JSON.stringify((await chat.tool({ action: "complete", evidence: "Converted with 6000." })).content), /goal is done/);
  await chat.end();
  await turn;
  assert.equal(await chat.goal(), undefined);
  assert.equal(chat.harness.told.length, 2);
  await chat.client.close();

  const later = await goalChat("goal-after-answer"), answer = later.client.turn("What is a hash?");
  await waitFor(() => later.harness.told.length);
  await later.client.request("goal", { op: "create", objective: "Hash the files" });
  await later.client.request("follow_up", { message: "Hash the files" });
  assert.equal(later.harness.told.length, 1, "a goal started during an answer still begins after it");
  later.harness.events.end({});
  await waitFor(() => later.harness.told.length === 2);
  await later.end(); await answer; await later.client.close();
});

test("a call to end a goal that is over gets an answer, not a missing tool", async () => {
  const chat = await goalChat("goal-over"), offered = async () => (await callOver(chat.harness.starts.at(-1)!.tools, "tools/list")).tools!.map(tool => tool.name);
  const before = chat.client.turn("Hello"); await waitFor(() => chat.harness.told.length); await chat.end(); await before;
  assert.deepEqual(await offered(), [], "a chat that never had a goal does not pay for the tool");
  await chat.client.request("goal", { op: "create", objective: "Fetch the prices" });
  const first = chat.client.turn("Fetch the prices"); await waitFor(() => chat.harness.told.length === 2);
  chat.work(); await chat.tool({ action: "complete", evidence: "prices.csv has 12 rows." }); await chat.end(); await first;
  const starts = chat.harness.starts.length, later = chat.client.turn("Thanks"); await waitFor(() => chat.harness.told.length === 3);
  assert.equal(chat.harness.starts.length, starts, "the agent is not started again for it");
  assert.deepEqual(await offered(), ["ryoni_goal"]);
  const answer = await chat.tool({ action: "complete", evidence: "Done." });
  assert.ok(!answer.isError && /No goal is active/.test(JSON.stringify(answer.content)));
  await chat.end(); await later;
  await chat.client.close();
  const again = await goalChat("goal-over"), next = again.client.turn("And now?"); await waitFor(() => again.harness.told.length);
  assert.equal((await callOver(again.harness.starts[0].tools, "tools/list")).tools!.length, 1, "also after a restart");
  await again.end(); await next; await again.client.close();
});

test("a goal waits as long as the limit says, and not longer than two hours", async () => {
  const { goalWaits } = await import("./src/harness/goal");
  const chat = await goalChat("goal-limit"), turn = chat.start("Fetch the prices");
  await waitFor(() => chat.harness.told.length);
  await chat.end({ error: "429 rate limit. Try again in 61 minutes." });
  await turn;
  assert.ok((await chat.goal())!.retryAt! > Date.now() + 60 * 60_000);
  await chat.next();
  await chat.end({ error: "429 rate limit. Try again in 9 hours." });
  assert.ok((await chat.goal())!.retryAt! <= Date.now() + goalWaits.limits[1]);
  await chat.client.close();
});

test("why an answer failed stays with the chat until the next message", async t => {
  await writeFile(join(root, "harness-status.json"), JSON.stringify([{ id: "codex", installed: true, models: [{ provider: "example", id: "fallback", default: true }] }]));
  const { ompChatRequest, stopOmpChats } = await import("./src/chat/session");
  t.after(stopOmpChats);
  const { chatHarness } = await import("./src/harness/chat-state");
  const { ompNewChat } = await ompChatRequest({ op: "omp-chat-new", cwd: root, harness: "codex", model: { provider: "example", id: "fallback" } });
  const chatId = ompNewChat!.id, detail = async () => (await ompChatRequest({ op: "omp-chat", chatId })).ompChat!;
  await ompChatRequest({ op: "omp-connect", chatId });
  const { findOmpChat } = await import("./src/chat/saved-chats");
  const listed = async () => (await findOmpChat(chatId)).title;
  assert.equal(await listed(), "New conversation");
  await ompChatRequest({ op: "omp-send", chatId, text: "Hello" });
  assert.equal(await listed(), "Hello", "the list tells chats apart by what was asked first");
  await waitFor(async () => !(await detail()).busy);
  const why = (await detail()).error;
  assert.match(why!, /Codex/);
  await stopOmpChats();
  assert.equal((await detail()).error, why, "after the chat was closed");
  await ompChatRequest({ op: "omp-connect", chatId });
  assert.equal((await detail()).error, why, "and opened again");
  assert.equal(JSON.parse(await readFile(join(root, "harnesses.json"), "utf8")).chats[chatId].error, why, "a restart reads it from here");
  const next = await ompChatRequest({ op: "omp-send", chatId, text: "Hello again" });
  assert.equal(next.ompChat?.error, undefined, "a new message starts clean");
  assert.equal(chatHarness(chatId)?.error, undefined);
  await waitFor(async () => !(await detail()).busy);
});

test("a chat the owner stopped is listed as stopped until the next message", async t => {
  const log = join(root, "omp-stop");
  // A stand-in OMP that answers every request but never finishes a prompt: its turns stay open.
  await Promise.all([
    writeFile(join(root, "omp"), `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv[2] === "config") { console.log(__dirname); process.exit(); }
const session = { sessionId: "omp-stop", sessionFile: __dirname + "/omp-stop.jsonl",
  model: { provider: "example", id: "one" }, thinkingLevel: "low", thinkingLevels: ["low"] };
let turns = 0;
console.log(JSON.stringify({ type: "ready" }));
require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
  const req = JSON.parse(line);
  if (req.type === "prompt") {
    fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(req.message) + "\\n");
    // The first prompt stays open, the second one answers: a turn to stop, and a turn that finished.
    if (++turns > 1) console.log(JSON.stringify({ type: "prompt_result", id: req.id, status: "completed", agentInvoked: true }));
    return;
  }
  const data = req.type === "get_model_picker" ? { rows: [{ provider: "example", id: "one", name: "One" }] } : session;
  console.log(JSON.stringify({ type: "response", id: req.id, success: true, data }));
});
`, { mode: 0o755 }),
    // Silent stand-ins, so the engine never reaches a real desktop while it decides what to send.
    writeFile(join(root, "ryoku"), "#!/bin/sh\nexit 0\n", { mode: 0o755 }),
    writeFile(join(root, "ryoku-shell"), "#!/bin/sh\nexit 0\n", { mode: 0o755 }),
    writeFile(join(root, "ryoport"), "#!/bin/sh\nexit 1\n", { mode: 0o755 }),
  ]);
  const { forgetRyokuDesktop } = await import("./src/integrations/ryoku/ryoku-agent");
  forgetRyokuDesktop();
  const { ompChatRequest, stopOmpChats } = await import("./src/chat/session");
  const { chatHarness } = await import("./src/harness/chat-state");
  t.after(async () => {
    for (const name of ["ryoku", "ryoku-shell", "ryoport", "omp"]) await rm(join(root, name), { force: true });
    await rm(log, { force: true });
    await stopOmpChats();
  });
  const { ompNewChat } = await ompChatRequest({ op: "omp-chat-new", cwd: root, harness: "omp", model: { provider: "example", id: "one" } });
  const chatId = ompNewChat!.id;
  const listed = async () => (await ompChatRequest({ op: "omp-chats" })).ompChats!.find(chat => chat.id === chatId);
  const prompted = async () => (await readFile(log, "utf8").catch(() => "")).trim().split("\n").filter(Boolean).length;
  await ompChatRequest({ op: "omp-connect", chatId });
  // A stop while the words are still on their way to OMP hands them back, and says nothing was stopped.
  await ompChatRequest({ op: "omp-send", chatId, text: "Hold these words" });
  const unsent = await ompChatRequest({ op: "omp-cancel", chatId });
  assert.equal(unsent.ompStoppedDraft, "Hold these words");
  await waitFor(async () => !(await ompChatRequest({ op: "omp-chat", chatId })).ompChat?.busy, "the stopped turn did not settle");
  assert.equal(await prompted(), 0, "a stopped message must not reach OMP");
  assert.equal(chatHarness(chatId)?.stopped, undefined, "nothing was stopped before OMP had it");
  assert.equal((await listed())?.stopped, undefined);
  // A stop with the turn open leaves the mark behind, on its own.
  await ompChatRequest({ op: "omp-send", chatId, text: "Think about this" });
  await waitFor(prompted, "OMP never received the message");
  const stopped = await ompChatRequest({ op: "omp-cancel", chatId });
  assert.equal(stopped.ompStoppedDraft, "", "OMP had the message; no words go back");
  assert.equal(chatHarness(chatId)?.stopped, true);
  assert.equal(chatHarness(chatId)?.error, undefined);
  const stored = async () => JSON.parse(await readFile(join(root, "harnesses.json"), "utf8").catch(() => "{}"))?.chats?.[chatId];
  await waitFor(async () => (await stored())?.stopped === true, "a restart reads the mark from here");
  const chat = await listed();
  assert.equal(chat?.stopped, true);
  assert.equal(chat?.failed, undefined, "a stopped chat is not a failed one");
  const again = await ompChatRequest({ op: "omp-cancel", chatId });
  assert.equal(again.ompStoppedDraft, "", "a second Stop has no words to give back");
  assert.equal(chatHarness(chatId)?.stopped, true, "a second Stop leaves the chat stopped");
  // The next message starts clean, like a failure does.
  await ompChatRequest({ op: "omp-send", chatId, text: "A new message" });
  assert.equal(chatHarness(chatId)?.stopped, undefined, "a new message clears the mark");
  await waitFor(async () => !(await ompChatRequest({ op: "omp-chat", chatId })).ompChat?.busy, "the answer did not finish");
  // A Stop that comes late, when nothing runs, says nothing new about the finished answer.
  await ompChatRequest({ op: "omp-cancel", chatId });
  assert.equal(chatHarness(chatId)?.stopped, undefined, "a late Stop does not mark a finished answer");
  assert.equal((await listed())?.stopped, undefined);
});

test("an owner message whose turn failed is said again in the next round", async () => {
  const chat = await goalChat("goal-unheard");
  void chat.start("Draw the map");
  await waitFor(() => chat.harness.told.length);
  chat.work(); await chat.end();
  void chat.client.turn("Make north point up").catch(() => undefined);
  await waitFor(() => chat.harness.told.length === 2);
  await chat.end({ error: "fetch failed" });
  assert.match(await chat.next(), /the turn that read it failed:\n<message>\nMake north point up\n<\/message>/);
  chat.work(); await chat.end();
  assert.doesNotMatch(await chat.next(), /Make north point up/);
});

test("a goal survives a restart paused, a fork starts without it, and Plan first holds it", async () => {
  const chat = await goalChat("goal-restart");
  void chat.start("Label the photos").catch(() => undefined);
  await waitFor(() => chat.harness.told.length);
  chat.work();
  await chat.client.close();
  assert.equal(chat.saved.goal?.status, "active", "closing the engine is not a pause");
  const again = await goalChat("goal-restart", chat.saved);
  let goal = await again.goal();
  assert.deepEqual([goal?.id, goal?.status], [chat.saved.goal?.id, "paused"], "opening the chat never runs it");
  await again.client.request("goal", { op: "continue" });
  assert.equal(again.harness.told.length, 0);
  await again.client.request("goal", { op: "resume" });
  await waitFor(() => again.harness.told.length === 1);
  again.work(); await again.end();
  await again.client.request("abort_and_restore_queue");
  await again.client.request("fork", {});
  assert.equal(await again.goal(), undefined);
  assert.equal(again.saved.goal?.status, "paused", "the chat it was copied from keeps its goal");

  const planned = await goalChat("goal-plan", {}, { plan: () => true });
  void planned.start("Rework the menu");
  await waitFor(() => planned.harness.told.length);
  planned.work(); planned.harness.say("Here is the plan."); await planned.end();
  goal = await planned.goal();
  assert.deepEqual([goal?.status, goal?.waiting], ["paused", true]);
});

test("only words said to Ryoni start a goal", async () => {
  const { resumesGoal, startsGoal } = await import("./src/harness/ryoni/pace");
  const starts = ["Fix every failing test and do not stop until they all pass", "do nto stop, port the whole module", "keep going until the migration is done", "Clean up the folder. Keep working until it's finished.",
    "Fix the login tests and don't stop until they pass", "Port the tool to Rust. Don't stop.", "Write the guide without stopping until every chapter is there", "Translate all the pages, and keep going until every page is done", "Please keep working on the menu until both weeks are planned",
    "Do not come back until the build is green and the tests are fixed", "Refactor the parser. Don't come back to me before the tests pass", "Don't stop until the whole shop is migrated", "Build the site, then keep at it until it works on a phone", "Research the five hotels and never stop until you have a price for each",
    "Update every dependency, don't stop to ask me", "Sort the archive; work without stopping until it is done", "Just keep going until all files are converted",
    "do nto stop and keep going until is done", "Refactor the parser, don't stop until all tests pass", "Don't stop until you've fixed all the broken links", "Fix the music player and don't stop until it works", "Rewrite the email parser and don't stop until the tests pass",
    "Translate all the docs into Spanish. Do not stop until all files are done.", "Write tests for every module and don't stop halfway"];
  const ordinary = ["Add a retry until the request works", "Add a spinner that shows until the page is ready", "Write a story about a man who would never stop running", "Do not change anything until the review is done", "Write an email saying we keep working on Friday",
    "How do I keep going until it works?", "keep going", "don't stop", "Fix the config but don't stop the server", "/goal fix it and don't stop", "Can you fix the tests and not stop until they pass?", "Wait until the build is done", "Fix the typo in the title", "What does keep working on it mean",
    "Make the music player keep going until the list is finished", "Write a poster that says \"Don't stop until you win\"", "Add a button labelled Don't stop", "The tests don't stop when one is done, fix that", "Tell the team to keep working until the release is ready", "Change the loop so workers don't stop until the queue is done", "Update the docs: we keep going until May", "Make the timer run without stopping the music",
    // Each of these started paid rounds nobody asked for: a thing that runs, or the text the owner wants.
    "Make the music loop and never stop", "Make the video play without stopping", "Update the readme: the sync job must run without stopping", "Check the fan, it runs without stopping", "Fix the robot so it moves without stopping",
    "Translate: Don't stop, keep going until the end", "Change the heading to Dream big, don't stop", "Write a note to my son: do your homework and don't come back until it's done", "Write a slogan for a gym, never stop, never give up",
    "Add a rule to the bot, never stop before midnight", "Test the alarm. It rings without stopping until I press the button", "Move the meeting to Friday and don't come back to me before that", "Write the ad text. Keep going until sunrise with our new coffee",
    "Make the video play and don't stop", "Make the lamp blink without stopping until midnight", "Make sure the sync job runs without stopping until midnight", "Set the button text to Keep going until the end", "Write a tweet: keep going until it's done"];
  assert.ok(starts.length >= 15 && ordinary.length >= 15);
  assert.deepEqual(starts.filter(said => !startsGoal(said)), []);
  assert.deepEqual(ordinary.filter(said => startsGoal(said)), []);
  for (const said of ["keep going", "Keep going!", "ok, continue", "go on", "don't stop", "keep going until it's done", "please resume the goal"]) assert.ok(resumesGoal(said), said);
  for (const said of ["continue the list with five more", "go on holiday", "keep going with the second chapter"]) assert.ok(!resumesGoal(said), said);
});

test("a new instruction beside a paused goal starts the new one, and only the bare word goes on with the old", async () => {
  const { goalAction, refusesGoal } = await import("./src/harness/ryoni/pace");
  for (const answer of ["Call it Fern", "No, call it Fern", "Wait, it is called Fern", "Cancel the old page and use Fern", "Stop using the old name, take Fern", "Yes"]) assert.equal(refusesGoal(answer), undefined, answer);
  const words = "Fix the login tests and don't stop until they pass";
  assert.equal(goalAction(words, "paused"), "create");
  assert.equal(goalAction(words, "budget-limited"), "create");
  assert.equal(goalAction(words), "create");
  assert.equal(goalAction(words, "active"), undefined);
  assert.equal(goalAction("keep going", "paused"), "resume");
  assert.equal(goalAction("keep going"), undefined);
  assert.equal(goalAction("Fix the typo", "paused"), undefined);
});

test("a refusal never sends a waiting goal on", async () => {
  const wait = async (id: string, said: string) => {
    const chat = await goalChat(id);
    void chat.start("Publish the page").catch(() => undefined);
    await waitFor(() => chat.harness.told.length);
    chat.work();
    await chat.tool({ action: "blocked", needs: "The name of the site" });
    await chat.end();
    void chat.client.turn(said).catch(() => undefined);
    await waitFor(() => chat.harness.told.length === 2);
    const goal = await chat.goal();
    chat.harness.say("All right."); await chat.end();
    await chat.client.request("goal", { op: "continue" });
    assert.equal(chat.harness.told.length, 2, "nothing goes on");
    assert.doesNotMatch(chat.harness.told[1], /<ryoni-goal>/);
    return goal;
  };
  for (const [at, said] of ["never mind, forget it", "Forget it.", "No, cancel the goal", "nevermind, I'll do it myself"].entries()) assert.equal(await wait(`goal-refused-${at}`, said), undefined, said);
  for (const [at, said] of ["stop", "Not now, thanks", "Stop, I need to think about the name first", "Never mind the name, show me the page first"].entries()) {
    const goal = await wait(`goal-held-${at}`, said);
    assert.deepEqual([goal?.status, goal?.waiting], ["paused", undefined], said);
  }
});
