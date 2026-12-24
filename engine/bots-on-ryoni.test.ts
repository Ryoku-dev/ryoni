import assert from "node:assert/strict";
import { once } from "node:events";
import { rmSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Bot, Thread, Workspace } from "../desktop/src/model";

// A real-looking OMP is on PATH and writes a marker if anything starts it. Bots must never do that.
const root = await mkdtemp(join(tmpdir(), "ryoni-bots-move-"));
const bin = join(root, "bin"), marker = join(root, "omp-started");
await mkdir(bin, { recursive: true });
await writeFile(join(bin, "omp"), `#!/bin/sh\necho "$@" >> ${JSON.stringify(marker)}\nexit 1\n`, { mode: 0o700 });
const env = { ...process.env };
function replaceEnv(values: NodeJS.ProcessEnv) {
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, values);
}
replaceEnv({ HOME: root, PATH: bin, RYONI_ENGINE_HOME: join(root, "engine"), XDG_RUNTIME_DIR: root, XDG_STATE_HOME: root, SHELL: "/bin/bash", RYONI_POOL_PORT: "9797", PI_OFFLINE: "1" });
assert.equal(homedir(), root);
process.on("exit", () => { replaceEnv(env); rmSync(root, { recursive: true, force: true }); });
const fetchLocal = globalThis.fetch;
globalThis.fetch = (input, init) => /^http:\/\/127\.0\.0\.1:\d+\//.test(String(input)) ? fetchLocal(input, init) : Promise.resolve(Response.json({}));

const { harnessIds } = await import("../desktop/src/harness/harness-api");
await mkdir(join(root, "engine"), { recursive: true });
await writeFile(join(root, "engine", "harness-status.json"), JSON.stringify(harnessIds.filter(id => id !== "ryoni").map(id => ({ id, installed: id === "omp", models: [], checkedAt: Date.now() }))));
const { newBot, ryoniDefault, botOnRyoni } = await import("../desktop/src/model");
const { initialWorkspace } = await import("../desktop/test-workspace");
const { normalizeWorkspace } = await import("../desktop/src/fixtures");
const { moveBotsToRyoni, moveBotsAtStart, requireRyoniBots, ryoniOnly } = await import("./src/bot-move");
const { harnessModels, harnessRequest } = await import("./src/harness/registry");
const { agentReply } = await import("./src/agent");
const { openStore } = await import("./src/store");
const omped = async () => stat(marker).then(() => true, () => false);

const bot = (id: string, own: Partial<Bot>): Bot => ({ ...newBot(), id, name: id, instructions: "Be kind.", memory: "Likes tea.", permission: "ask", ...own });
function legacy(): Workspace {
  const ws = initialWorkspace();
  const bots = [
    bot("on-omp", { provider: "openai", model: "gpt-x", thinkingLevel: "high" }),
    bot("on-claude", { harness: "claude", provider: "anthropic", model: "sonnet", thinkingLevel: "weird" }),
    bot("on-ryoni", { harness: "ryoni", provider: "local", model: "example", thinkingLevel: "low" }),
    bot("on-auto", { provider: "auto", model: "" }),
  ];
  const routines = [{ id: "r1", botId: "on-omp", taskId: "t1", cadence: "Daily", time: "08:00" }] as never;
  return { ...ws, bots: [...ws.bots, ...bots], routines, goals: [{ id: "g1", status: "active", teamId: "x" }] as never,
    preferences: { ...ws.preferences, sharedModel: { provider: "mock", model: "m", thinkingLevel: "medium" } } };
}
const find = (ws: Workspace, id: string) => ws.bots.find(item => item.id === id)!;

test("older bots move to Ryoni once, keep everything and remember the old choice", () => {
  const before = legacy(), after = moveBotsToRyoni(before, 1000);
  const omp = find(after, "on-omp");
  assert.deepEqual([omp.harness, omp.provider, omp.model, omp.thinkingLevel], [undefined, "auto", "", "high"], "it follows the default, with its level");
  assert.deepEqual(omp.movedFrom, { harness: "omp", provider: "openai", model: "gpt-x", thinkingLevel: "high", at: 1000 });
  assert.equal(find(after, "on-claude").movedFrom?.harness, "claude");
  assert.equal(find(after, "on-claude").thinkingLevel, undefined, "a level no model knows is dropped");
  for (const key of ["name", "instructions", "memory", "permission", "id"] as const) assert.equal(omp[key], find(before, "on-omp")[key], key);
  assert.equal(after.routines, before.routines, "schedules stay");
  assert.equal(after.goals, before.goals, "a running goal stays");
  assert.equal(after.threads, before.threads, "chats stay");
  assert.equal(find(after, "on-ryoni"), find(before, "on-ryoni"), "a bot already on Ryoni is not touched");
  assert.equal(find(after, "on-auto").movedFrom?.provider, "mock", "a bot that followed the old default is told too");
  assert.deepEqual(after.preferences.sharedModel, { ...ryoniDefault, thinkingLevel: "medium" });
  assert.equal(after.preferences.sharedModelMovedFrom?.provider, "mock");
  assert.ok(after.bots.every(botOnRyoni));
  assert.doesNotThrow(() => requireRyoniBots(after));
  assert.equal(moveBotsToRyoni(after, 2000), after, "a second run changes nothing, not even the object");
  assert.equal(find(moveBotsToRyoni(after, 2000), "on-omp").movedFrom?.at, 1000);
});

test("a workspace with nothing to move is returned as it is", () => {
  const ws = initialWorkspace();
  assert.equal(moveBotsToRyoni(ws), ws);
});

test("the moved file loads again, in this build and in an older one that spreads what it does not know", () => {
  const moved = moveBotsToRyoni(legacy(), 1000);
  const loaded = normalizeWorkspace(JSON.parse(JSON.stringify(moved)))!;
  assert.deepEqual(find(loaded, "on-omp").movedFrom, find(moved, "on-omp").movedFrom);
  assert.deepEqual(loaded.preferences.sharedModelMovedFrom, moved.preferences.sharedModelMovedFrom);
  assert.equal(moveBotsToRyoni(loaded), loaded, "the saved file needs no second move");
  // Older builds only read these fields of a bot; none of them is new or renamed.
  const raw = JSON.parse(JSON.stringify(find(moved, "on-omp")));
  assert.equal(raw.provider, "auto");
  assert.ok(!("harness" in raw));
  // An old file with a bot on another harness is read, not refused: the move happens after.
  const old = JSON.parse(JSON.stringify(legacy()));
  old.bots.find((item: Bot) => item.id === "on-claude").harness = "claude";
  const read = normalizeWorkspace(old)!;
  assert.equal(find(read, "on-claude").harness, "claude");
  assert.throws(() => requireRyoniBots(read), new RegExp(ryoniOnly));
});

test("the move survives a stop halfway and runs only once on disk", async () => {
  const store = await openStore();
  const half = legacy();
  // An earlier run saved two bots before it stopped; a torn temporary file lies beside the workspace.
  half.bots = half.bots.map(item => item.id === "on-omp" ? { ...item, harness: undefined, provider: "auto", model: "", movedFrom: { harness: "omp", provider: "openai", model: "gpt-x", at: 5 } } : item);
  await store.write(() => ({ workspace: half, result: undefined }));
  const file = join(root, "engine", "workspace.json");
  await writeFile(file + ".new", "{ torn");
  const original = await readFile(file, "utf8");
  await moveBotsAtStart(store);
  const first = store.read().revision;
  assert.equal(find(store.read().workspace, "on-omp").movedFrom?.at, 5, "what an earlier run recorded is kept");
  assert.equal(find(store.read().workspace, "on-claude").movedFrom?.harness, "claude");
  assert.ok(store.read().workspace.bots.every(botOnRyoni));
  assert.equal(await readFile(file + ".before-bots-on-ryoni", "utf8"), original, "the old file is kept");
  assert.deepEqual(find(JSON.parse(await readFile(file, "utf8")).workspace, "on-omp").provider, "auto");
  await moveBotsAtStart(store);
  assert.equal(store.read().revision, first, "the second start writes nothing");
  assert.equal(await readFile(file + ".before-bots-on-ryoni", "utf8"), original, "and the backup is not replaced");
  assert.ok(!(await omped()), "moving bots never starts OMP");
});

test("a request that names another harness is refused in plain words", async () => {
  const { workerSelection, modelOptions, workerModels } = await import("./src/worker-models");
  const { botAutomationTools } = await import("./src/bot-automation");
  const store = await openStore();
  const ws = moveBotsToRyoni(initialWorkspace());
  await store.write(() => ({ workspace: ws, result: undefined }));
  const catalog = await workerModels(ws.preferences.sharedModel);
  for (const harness of ["omp", "claude", "codex", "acp"]) {
    await assert.rejects(workerSelection(find(ws, "demo:disk"), { harness, provider: "anthropic", model: "x" }, catalog), new RegExp(ryoniOnly));
    assert.throws(() => modelOptions(catalog, { harness }), new RegExp(ryoniOnly));
    await assert.rejects(workerModels(ws.preferences.sharedModel, harness), new RegExp(ryoniOnly));
  }
  const origin = { id: "home", title: "Manager", kind: "bot" as const, botId: "controller", fullAccess: true };
  const [tool] = botAutomationTools(store, () => origin, () => {});
  const revision = store.read().revision;
  assert.ok(!JSON.stringify(tool.parameters).includes('"claude"'), "the tool no longer offers a harness list");
  for (const action of ["models", "create"] as const) {
    await assert.rejects(tool.run({ action, name: "Nope", harness: "claude" }, AbortSignal.timeout(3000)), new RegExp(ryoniOnly));
  }
  await assert.rejects(tool.run({ action: "update", botId: "demo:disk", harness: "omp", provider: "openai", model: "x" }, AbortSignal.timeout(3000)), new RegExp(ryoniOnly));
  assert.equal(store.read().revision, revision, "nothing was saved");
  // The same rule guards a workspace a window sends back.
  const sent = { ...ws, bots: ws.bots.map(item => item.id === "demo:disk" ? { ...item, harness: "claude" as const, provider: "anthropic", model: "x" } : item) };
  assert.throws(() => requireRyoniBots(sent), new RegExp(ryoniOnly));
  assert.throws(() => requireRyoniBots({ ...ws, preferences: { ...ws.preferences, sharedModel: { provider: "openai", model: "x" } } }), new RegExp(ryoniOnly));
});

const thread = (botId: string): Thread => ({ id: crypto.randomUUID(), botId, title: "Test", messages: [], draft: "", files: [] });
const turn = (b: Bot, shared: Workspace["preferences"]["sharedModel"], t: Thread, frames: object[] = []) => agentReply(b, shared, t, "Hello.", false, () => [], undefined,
  { signal: AbortSignal.timeout(20_000), phase() {}, frame: frame => { frames.push(frame); } }, false, true, undefined, { context: "", ownerChat: true, desktop: false, interactiveHost: true });

test("a moved bot with no Ryoni model asks for one and never runs on something else", { timeout: 30_000 }, async () => {
  const ws = moveBotsToRyoni(legacy());
  assert.equal(harnessModels("ryoni").length, 0);
  await assert.rejects(turn(find(ws, "on-omp"), ws.preferences.sharedModel, thread("on-omp")), /Choose an available model in Bot settings/);
  assert.ok(!(await omped()), "OMP on PATH was not started");
});

async function localModel(t: TestContext, replies: string[]) {
  const requests: { messages: { role: string; content: unknown }[] }[] = [];
  const server = createServer(async (req, res) => {
    if (req.url !== "/v1/chat/completions") { res.writeHead(404).end(); return; }
    let body = "";
    for await (const chunk of req) body += chunk;
    const n = requests.push(JSON.parse(body));
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (delta: object, finish_reason: string | null = null) => res.write(`data: ${JSON.stringify({
      choices: [{ index: 0, delta, finish_reason }], usage: { prompt_tokens: 40, completion_tokens: 10, total_tokens: 50 } })}\n\n`);
    send({ content: replies[n - 1] ?? "Turn complete." });
    send({}, "stop");
    res.end("data: [DONE]\n\n");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  await harnessRequest({ op: "harness-connect", id: "ryoni", provider: "local", baseUrl, model: "example" });
  const model = harnessModels("ryoni").find(row => row.id === "example")!;
  assert.ok(model);
  return { requests, model };
}

test("a bot whose history OMP wrote carries on with that conversation on Ryoni", { timeout: 30_000 }, async t => {
  const { openBotChat } = await import("./src/harness/open-bot");
  const { readChat } = await import("./src/harness/chat-file");
  const { requests, model } = await localModel(t, ["The purple giraffe, as you said."]);
  const directory = join(root, "bot-sessions");
  await mkdir(directory, { recursive: true });
  const id = "0194a1c2-0000-7000-8000-000000000001";
  const stamp = "2026-12-01T10:00:00.000Z";
  const lines = [
    { type: "session", version: 3, id, timestamp: stamp, cwd: root },
    { type: "model_change", id: "a1", parentId: null, timestamp: stamp, model: "openai/gpt-x" },
    { type: "message", id: "a2", parentId: "a1", timestamp: stamp, message: { role: "user", content: [{ type: "text", text: "My favourite animal is the purple giraffe." }], timestamp: 1 } },
    { type: "message", id: "a3", parentId: "a2", timestamp: stamp, message: { role: "assistant", content: [{ type: "text", text: "Noted: purple giraffe." }], api: "openai", provider: "openai", model: "gpt-x", timestamp: 2,
      stopReason: "stop", usage: { input: 5, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 10, cost: { total: 0 } } } },
  ];
  const file = join(directory, `2026-12-01T10-00-00-000Z_${id}.jsonl`);
  await writeFile(file, lines.map(line => JSON.stringify(line)).join("\n") + "\n");
  const bot = await openBotChat({ harness: "ryoni", provider: model.provider, model: model.id }, directory, root, { instructions: "Be brief.", builtins: "none" });
  try {
    assert.equal(bot.resumed, true);
    assert.equal(bot.chatId, id, "the same conversation, not a new one");
    assert.equal(await bot.client.prompt("What is my favourite animal?"), "The purple giraffe, as you said.");
  } finally { await bot.client.close(); }
  assert.match(JSON.stringify(requests[0].messages), /purple giraffe/, "the model was shown the earlier turns");
  const saved = await readChat(file);
  const texts = saved.branch.flatMap(entry => entry.message ? [JSON.stringify(entry.message.content)] : []);
  assert.equal(texts.length, 4, "the new turn is added to the same file");
  assert.match(texts[0], /purple giraffe/);
  assert.match(texts[3], /The purple giraffe/);
});

test("with OMP turned off, then missing, chats, bots and goal budgets still work", { timeout: 60_000 }, async t => {
  const { ompChatRequest, stopOmpChats } = await import("./src/chat/session");
  const { measure } = await import("./src/team-runtime");
  const { budgetStop } = await import("./src/team-goals");
  const { openOmp, ompOffMessage } = await import("./src/harness/omp/client");
  t.after(stopOmpChats);
  const { requests, model } = await localModel(t, []);
  const off = await harnessRequest({ op: "harness-enable", id: "omp", enabled: false });
  assert.equal(off.harnesses?.find(row => row.id === "omp")?.enabled, false, "OMP can be turned off");
  await assert.rejects(openOmp(root), new RegExp(ompOffMessage));
  const ws = moveBotsToRyoni(legacy());
  for (const phase of ["turned off", "missing"]) {
    if (phase === "missing") {
      await harnessRequest({ op: "harness-enable", id: "omp", enabled: true });
      await rm(join(bin, "omp"));
    }
    const before = requests.length;
    const { ompNewChat } = await ompChatRequest({ op: "omp-chat-new", cwd: root, harness: "ryoni", model: { ...model, harness: "ryoni" } });
    await ompChatRequest({ op: "omp-send", chatId: ompNewChat!.id, text: `Chat while OMP is ${phase}.` });
    for (let i = 0; i < 200 && (requests.length === before || (await ompChatRequest({ op: "omp-chat", chatId: ompNewChat!.id })).ompChat?.busy); i++) await new Promise(r => setTimeout(r, 50));
    assert.equal(requests.length, before + 1, `a chat answers with OMP ${phase}`);
    const usage = { turns: 0, tokens: 0, dollars: 0 } as never as Parameters<typeof measure>[1];
    const frames: { type: string }[] = [];
    const reply = await turn(find(ws, "on-omp"), { harness: "ryoni", provider: model.provider, model: model.id }, thread("on-omp"), frames);
    assert.equal(reply.text, "Turn complete.", `a bot answers with OMP ${phase}`);
    for (const frame of frames) measure(frame as never, usage);
    assert.ok(usage.tokens > 0 && !usage.missing, "the goal counts the tokens a Ryoni bot used");
    assert.match(budgetStop({ dueAt: Date.now() + 1e6, turns: 99, tokens: 10, usage } as never) ?? "", /Token budget reached/);
  }
  assert.ok(!(await omped()), "OMP was never started");
});
