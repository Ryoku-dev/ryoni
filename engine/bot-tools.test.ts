import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { rmSync } from "node:fs";
import { mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Bot, ModelSelection, Thread } from "../desktop/src/model";
import type { HostTool } from "./src/chat/host-tools";

const root = await mkdtemp(join(tmpdir(), "ryoni-bots-"));
function replaceEnv(values: NodeJS.ProcessEnv) {
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, values);
}
const env = { ...process.env };
replaceEnv({ HOME: root, PATH: root, RYONI_ENGINE_HOME: root, XDG_RUNTIME_DIR: root, SHELL: "/bin/bash" });
assert.equal(homedir(), root);
process.on("exit", () => { replaceEnv(env); rmSync(root, { recursive: true, force: true }); });
const fetchLocal = globalThis.fetch;
globalThis.fetch = (input, init) => /^http:\/\/127\.0\.0\.1:\d+\//.test(String(input))
  ? fetchLocal(input, init) : Promise.resolve(Response.json({}));

const ops = ["audio.volume", "music.open", "app.launch", "system.status", "manager.storage", "screen.capture", "pointer.click", "ui.locate", "ui.snapshot", "keyboard.type", "terminal.type",
  ...Array.from({ length: 114 }, (_, i) => `fixture.operation-${i}`)].map(id => ({ id, access: /^(audio|music|app|pointer|keyboard|terminal)\./.test(id) ? "change" : "read", label: `Fixture: ${id}. `.repeat(7) }));
const ryokuLog = join(root, "ryoku.log");
await writeFile(ryokuLog, "");
await symlink("/bin/bash", join(root, "bash"));
await symlink("/usr/bin/df", join(root, "df"));
await writeFile(join(root, "ryoku"), `#!${process.execPath}
const fs = require('node:fs');
const [, action, id] = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(ryokuLog)}, [action, id].filter(Boolean).join(' ') + '\\n');
const manifest = ${JSON.stringify({ version: 1, live: true, operations: ops })};
const op = manifest.operations.find(op => op.id === id);
if (action === 'manifest') console.log(JSON.stringify(manifest));
else if (action === 'preview' && op) console.log(JSON.stringify({ ...op, operation: id, target: id, session: '0'.repeat(24) }));
else if (action === 'run') console.log('Done');
else if (action === 'search') console.log(JSON.stringify({ operations: manifest.operations.map(({ id, access, label }) => ({ id, access, label, arguments: [], source: 'desktop', hint: label })), apps: [], reference: [] }));
else if (action === 'state') console.log('{}');
else if (action === 'prompt') console.log('Fixture guide\\n1. Look first. When neither names it, ui.locate "<what it looks like>" sends a screenshot, or says it is not there. Use screen.capture to check.\\n2. Act.');
else if (action === 'mcp') fs.writeFileSync(${JSON.stringify(join(root, "mcp.pid"))}, String(process.pid)), require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line), schema = { type: 'object', properties: {} };
  const result = method === 'initialize' ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } }
    : method === 'tools/list' ? { tools: ['search', 'run', 'screenshot'].map(name => ({ name, inputSchema: schema })) }
    : { content: [{ type: 'text', text: JSON.stringify({ operations: manifest.operations }) }] };
  if (id !== undefined) console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
});
else process.exitCode = 1;
`, { mode: 0o700 });
assert.equal(execFileSync("/bin/sh", ["-c", "command -v ryoku"], { encoding: "utf8" }).trim(), join(root, "ryoku"));
// Ryoku is here, so a bot with its tool hears how to use it.
await writeFile(join(root, "ryoku-shell"), "", { mode: 0o700 });
const { agentReply } = await import("./src/agent");
const { botKit, botRun } = await import("./src/bot-kit");
const { botClientStats, stopBotClients } = await import("./src/bot-session");
const { newBot } = await import("../desktop/src/model");
const { ryokuAgentTool } = await import("./src/integrations/ryoku/ryoku-agent");
const { answerConversationApproval, onApprovalChange, pendingConversationApprovals } = await import("./src/conversation-approvals");
const { harnessIds } = await import("../desktop/src/harness/harness-api");
await writeFile(join(root, "harness-status.json"), JSON.stringify(harnessIds.filter(id => id !== "ryoni")
  .map(id => ({ id, installed: false, models: [], checkedAt: Date.now() }))));
const { harnessModels, harnessRequest } = await import("./src/harness/registry");
const timeout = { timeout: 15_000 };

async function localModel(t: TestContext, replies: ("answer" | { name: string; args: object })[]) {
  const requests: { messages: { role: string; content: unknown }[]; tools: { function: { name: string } }[] }[] = [];
  const server = createServer(async (req, res) => {
    if (req.url !== "/v1/chat/completions") { res.writeHead(404).end(); return; }
    let body = "";
    for await (const chunk of req) body += chunk;
    const n = requests.push(JSON.parse(body));
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (delta: object, finish_reason: string | null = null) => res.write(`data: ${JSON.stringify({
      choices: [{ index: 0, delta, finish_reason }], usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 },
    })}\n\n`);
    const reply = replies[n - 1];
    if (reply && reply !== "answer") {
      send({ tool_calls: [{ index: 0, id: `call_${n}`, type: "function", function: { name: reply.name, arguments: JSON.stringify(reply.args) } }] });
      send({}, "tool_calls");
    } else {
      send({ content: "Turn " });
      send({ content: "complete." });
      send({}, "stop");
    }
    res.end("data: [DONE]\n\n");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  await harnessRequest({ op: "harness-connect", id: "ryoni", provider: "local", baseUrl, model: "example" });
  const model = harnessModels("ryoni").find(row => row.id === "example");
  assert.ok(model);
  return { requests, selection: { harness: "ryoni", provider: model.provider, model: model.id } as const };
}

const newThread = (botId: string): Thread => ({ id: crypto.randomUUID(), botId, title: "Test", messages: [], draft: "", files: [] });
type Kind = "chat" | "asked" | "unattended" | "connector" | "team";
/** The kit a turn gets, built the way server.ts builds it for the same run. */
const kitFor = (kind: Kind, permission: Bot["permission"], interactiveHost = kind === "chat") =>
  botKit(botRun(false, kind === "connector", kind === "chat", kind === "team", kind === "asked"), permission,
    { direct: kind === "chat", interactiveHost });
const botFor = (permission: Bot["permission"]) => ({ ...newBot(), provider: "auto", model: "", permission });
const input = "Check the system.";
const passiveTool: HostTool = { name: "test_tool", label: "Test", description: "Test", parameters: { type: "object" }, async run() { return "Done"; } };

function turn(bot: Bot, selection: ModelSelection, { thread = newThread(bot.id), kind = "chat", tools, keep = false, phase = () => {}, frame = () => {}, signal = AbortSignal.timeout(10_000), context = "", host }: {
  thread?: Thread; kind?: Kind; tools?: () => HostTool[]; keep?: boolean; phase?: (status: string) => void; frame?: (item: object) => void; signal?: AbortSignal; context?: string; host?: boolean;
} = {}) {
  const direct = kind === "chat";
  const visual = { context, ownerChat: direct, desktop: direct, interactiveHost: host ?? direct, keep, asked: kind === "asked",
    team: kind === "team" ? { web: true, async beforePrompt() {} } : undefined };
  return agentReply(bot, selection, thread, input, false, tools ?? (direct ? () => [] : undefined), undefined,
    { signal, phase, frame }, kind === "connector", direct, undefined, visual);
}

const cases = [
  ["chat", "full"], ["chat", "ask"], ["chat", "read-only"], ["unattended", "full"], ["unattended", "ask"], ["unattended", "read-only"],
] as const;

function desktop(thread: Thread, kit: { screen: "ask" | "off"; changes: boolean }) {
  const options = { screen: () => kit.screen, shell: true };
  // The same predicate server.ts builds: a run nobody watches, and a read-only chat, may not change the desktop.
  return () => [ryokuAgentTool(() => ({ kind: "bot", id: thread.id, title: thread.title }), () => true, () => !kit.changes || kit.screen === "off", options)];
}

test("the Settings bot never runs as a bot with the usual tools, whoever asks", timeout, async t => {
  const { requests, selection } = await localModel(t, ["answer"]);
  for (const kind of ["chat", "asked", "unattended", "connector", "team"] as const)
    await assert.rejects(turn({ ...botFor("full"), id: "settings" }, selection, { kind }), /only answers in its own chat/);
  assert.equal(requests.length, 0);
});

for (const [kind, permission] of cases) {
  test(`Ryoni ${kind}/${permission} sends only the available tools and guidance`, timeout, async t => {
    const { requests, selection } = await localModel(t, ["answer"]);
    const bot = botFor(permission), thread = newThread(bot.id);
    // Leave space for the server's browser, connector and secret guidance.
    const context = kind === "chat" ? "x".repeat(720) : "";
    await turn(bot, selection, { thread, kind, context, tools: desktop(thread, kitFor(kind, permission)) });
    const [first] = requests;
    const tools = first.tools.map(tool => tool.function.name);
    assert.equal(tools.includes("bash"), permission === "full" || kind === "chat" && permission === "ask");
    assert.ok(tools.includes("web_search"));
    const system = String(first.messages.find(row => row.role === "system")?.content);
    assert.match(system, /Pick the most direct way/);
    if (tools.includes("bash")) assert.match(system, /When search finds no operation/);
    if (kind === "unattended") assert.match(system, /off in runs nobody is watching/);
    assert.doesNotMatch(system, /Use ryoni_ryoku first|without retrying through the shell|ryoni_ryoport/);
    // The budget is for our words: the bot's folder path depends on the machine, so a fixed
    // 100-byte stand-in (about a real install's path) takes its place.
    const sized = Buffer.byteLength(system.replace(/(<cwd>\n)[^\n]*(\n<\/cwd>)/, `$1${"x".repeat(100)}$2`));
    assert.ok(sized <= 3600, `${sized} B system prompt`);
    if (kind === "chat" && permission === "full") t.diagnostic(`Full bot system prompt: ${sized} B`);
  });
}

const screenCall = (operation: string, reason?: string) => ({ name: "ryoni_ryoku", args: { action: "run", operation, reason } });
const bash = { name: "bash", args: { command: "df -h /" } };
const reason = "Only the screen shows the rendered result.";
for (const [name, kind, first, refusal] of [
  ["reason is required", "chat", screenCall("screen.capture"), /reason/],
  ["a click from a chat is the owner's", "chat", screenCall("pointer.click", reason), /the owner makes it/],
  ["unattended screen is blocked", "unattended", screenCall("pointer.click", reason), /nobody is watching/],
  ["reference IDs are not operations", "chat", screenCall("ryoku.ryoku-volume.down"), /Super\+K/],
  ["looking by how it looks is refused", "chat", screenCall("ui.locate", reason), /another model/],
] as const) {
  test(name, timeout, async t => {
    await writeFile(ryokuLog, "");
    const { requests, selection } = await localModel(t, [first, bash, "answer"]);
    const bot = botFor("full"), thread = newThread(bot.id);
    const reply = await turn(bot, selection, { thread, kind, tools: desktop(thread, kitFor(kind, "full")) });
    const output = (index: number) => JSON.stringify(requests[index]?.messages.filter(row => row.role === "tool"));
    assert.match(output(1), refusal);
    assert.doesNotMatch(await readFile(ryokuLog, "utf8"), /^(preview|run)\b/m);
    assert.match(output(2), /Filesystem/);
    assert.equal(reply.text, "Turn complete.");
  });
}

for (const allow of [false, true]) {
  test(`screen reads ${allow ? "share a grant" : "stop on denial"}`, timeout, async t => {
    await writeFile(ryokuLog, "");
    const { selection } = await localModel(t, [screenCall("screen.capture", reason), ...(allow ? [screenCall("ui.snapshot", reason)] : []), "answer"]);
    const bot = botFor("full"), thread = newThread(bot.id);
    const cards: { target: string; detail: string }[] = [];
    const off = onApprovalChange(() => {
      const [card] = pendingConversationApprovals();
      if (card) { cards.push({ target: card.target, detail: card.detail }); answerConversationApproval(card.id, allow); }
    });
    t.after(off);
    await turn(bot, selection, { thread, tools: desktop(thread, kitFor("chat", "full")) });
    assert.deepEqual(cards, [{ target: "Screen control", detail: reason }]);
    assert.equal((await readFile(ryokuLog, "utf8")).match(/^run /gm)?.length ?? 0, allow ? 2 : 0);
  });
}

test("a screen card that died with its call asks the owner again", timeout, async t => {
  const kit = kitFor("chat", "full"), thread = newThread(botFor("full").id);
  const tool = ryokuAgentTool(() => ({ kind: "bot" as const, id: thread.id, title: thread.title }), () => true, () => false,
    { screen: () => kit.screen, shell: true, turn: () => "one turn" });
  const asked: string[] = [];
  let drop: (() => void) | undefined;
  const off = onApprovalChange(() => {
    for (const card of pendingConversationApprovals()) {
      asked.push(card.target);
      // The harness cancels just this tool call: nobody answered the card.
      if (asked.length === 1) drop?.();
      else answerConversationApproval(card.id, true);
    }
  });
  t.after(off);
  const first = new AbortController();
  drop = () => first.abort(new Error("the call was cancelled"));
  await assert.rejects(Promise.resolve(tool.run({ action: "run", operation: "screen.capture", reason }, first.signal)));
  const second = new AbortController();
  assert.equal(await Promise.resolve(tool.run({ action: "run", operation: "screen.capture", reason }, second.signal)), "Done");
  assert.deepEqual(asked, ["Screen control", "Screen control"], "a cancelled card is not the owner's answer");
  assert.match(await readFile(ryokuLog, "utf8"), /^run screen.capture/m, "the second call runs once approved");
});

test("a read-only chat with nobody to answer shows no card of its own", timeout, async t => {
  // The same kit server.ts builds for a chat whose host cannot answer an approval card.
  const kit = kitFor("chat", "read-only", false);
  assert.equal(kit.approvalUi, false, "the run shows no card of its own");
  const { selection, requests } = await localModel(t, ["answer"]);
  await turn(botFor("read-only"), selection, { kind: "chat", host: false, tools: () => [] });
  assert.ok(!requests[0].tools.some(tool => tool.function.name === "bash"), "only reads are open to it");
});

test("only a run that can show a card asks the harness", () => {
  const runs: Kind[] = ["chat", "asked", "unattended", "connector", "team"];
  for (const kind of runs) for (const permission of ["full", "ask", "read-only"] as Bot["permission"][]) {
    const kit = kitFor(kind, permission);
    if (!kit.approvalUi) assert.equal(kit.access, "full", `${kind}/${permission} has no card to wait on`);
    if (kind !== "chat") assert.equal(kit.changes, false, `${kind}/${permission} may not change the desktop`);
    if (kind === "unattended") assert.equal(kit.screen, "off", `${permission} runs nobody watch cannot look at the screen`);
    if (kind === "asked") assert.equal(kit.screen, "ask", "a voice turn may look once the owner allows it");
  }
});

test("a voice ask on an Ask bot reads the desktop with no harness card", timeout, async t => {
  await writeFile(ryokuLog, "");
  const { selection, requests } = await localModel(t, [
    { name: "ryoni_ryoku", args: { action: "state" } },
    { name: "ryoni_ryoku", args: { action: "run", operation: "audio.volume" } },
    "answer",
  ]);
  const bot = botFor("ask"), thread = newThread(bot.id), kit = kitFor("asked", "ask");
  const cards: string[] = [], harness: string[] = [];
  const off = onApprovalChange(() => { for (const card of pendingConversationApprovals()) { cards.push(card.target); answerConversationApproval(card.id, true); } });
  t.after(off);
  const reply = await turn(bot, selection, { thread, kind: "asked", tools: desktop(thread, kit),
    frame: item => { if ((item as { approval?: boolean }).approval) harness.push(String((item as { title?: string }).title)); } });
  assert.equal(reply.text, "Turn complete.");
  assert.deepEqual(harness, [], "a voice turn has nobody to answer a harness approval");
  assert.match(await readFile(ryokuLog, "utf8"), /^state/m, "the voice question still reads the desktop");
  const output = (index: number) => JSON.stringify(requests[index]?.messages.filter(row => row.role === "tool"));
  assert.ok(cards.length <= 1, `one change asks at most once, got ${cards.length}`);
  assert.doesNotMatch(await readFile(ryokuLog, "utf8"), /^run /m, "a voice question never changes the desktop");
  assert.match(output(2), /read-only desktop access|did not approve/, "the change is refused or denied");
});

test("a chat that must ask looks once per turn", timeout, async t => {
  await writeFile(ryokuLog, "");
  const cards: string[] = [];
  const off = onApprovalChange(() => { for (const card of pendingConversationApprovals()) { cards.push(card.target); answerConversationApproval(card.id, true); } });
  t.after(off);
  const origin = { kind: "project" as const, id: "gate-chat", title: "Gate", cwd: root };
  const tool = ryokuAgentTool(() => origin, () => true, () => false, { screen: () => "ask", shell: true, turn: () => turn });
  const look = () => tool.run({ action: "run", operation: "ui.snapshot", reason }, AbortSignal.timeout(5000));
  let turn = 1;
  await Promise.all([look(), look()]);
  assert.deepEqual(cards, ["Screen control"], "two looks in one turn ask once");
  turn = 2;
  await look();
  assert.equal(cards.length, 2, "the next turn has to ask again");
  // A chat with Full access runs the same read without a card, which is what the consent says.
  const free = ryokuAgentTool(() => ({ ...origin, fullAccess: true }), () => true, () => false, { screen: () => "allow", shell: true, turn: () => turn });
  await free.run({ action: "run", operation: "screen.capture", reason }, AbortSignal.timeout(5000));
  assert.equal(cards.length, 2, "full access does not ask");
  // Four looks ran: the two in the first turn share one grant, then one per turn after it.
  assert.equal((await readFile(ryokuLog, "utf8")).match(/^run /gm)?.length, 4);
});

test("desktop manifest and schema fit the turn budget", timeout, async t => {
  const [tool] = desktop(newThread("fixture"), kitFor("chat", "full"))();
  const { run, ...schema } = tool;
  const manifest = String(await run({ action: "manifest" }, AbortSignal.timeout(5000)));
  assert.ok(Buffer.byteLength(manifest) <= 8192, `${Buffer.byteLength(manifest)} B manifest`);
  assert.match(manifest, /audio\.volume \(change\):/);
  const schemaBytes = Buffer.byteLength(JSON.stringify(schema));
  assert.ok(schemaBytes <= 1200, "desktop schema exceeds 1200 B");
  t.diagnostic(`Desktop manifest: ${Buffer.byteLength(manifest)} B; schema: ${schemaBytes} B`);
});

test("a model is never offered the operation that sends a picture", timeout, async t => {
  const [tool] = desktop(newThread("fixture"), kitFor("chat", "full"))();
  const read = async (input: object) => String(await tool.run(input, AbortSignal.timeout(5000)));
  const found = await read({ action: "search", query: "find the send button" });
  assert.match(found, /pointer\.click/, "the search still answers");
  assert.doesNotMatch(found, /ui\.locate/, "not in a search");
  assert.doesNotMatch(await read({ action: "manifest" }), /ui\.locate/, "not in the manifest");
  assert.match(await read({ action: "guide" }), /^Fixture guide\n1\. Look first\. Use screen\.capture to check\.\n2\. Act\.\n/, "and the guide says nothing of it");
});

test("Oni Vision is never offered it either", timeout, async t => {
  t.after(async () => process.kill(Number(await readFile(join(root, "mcp.pid"), "utf8"))));
  const { ryokuComputer } = await import("./src/integrations/ryoku/computer");
  const tools = await ryokuComputer.tools();
  assert.deepEqual(tools.map(tool => tool.name), ["search", "run"]);
  const answer = async (name: string) => JSON.stringify((await tools.find(tool => tool.name === name)!.execute("1", {}, AbortSignal.timeout(5000))).content);
  assert.match(await answer("search"), /pointer\.click/, "the search still answers");
  assert.doesNotMatch(await answer("search"), /ui\.locate/, "not in a search");
  assert.match(await answer("run"), /ui\.locate/, "what an operation prints is left as it is");
});

test("a second bot turn reuses its client until permissions change", timeout, async t => {
  t.after(stopBotClients);
  const { selection } = await localModel(t, ["answer", "answer", "answer", "answer"]);
  const bot = botFor("full"), thread = newThread(bot.id), before = botClientStats().opens;
  const options = { keep: true, thread, tools: () => [passiveTool] };
  await turn(bot, selection, options);
  thread.messages.push({ id: "first", role: "bot", text: "Turn complete.", at: 1 });
  await turn(bot, selection, { ...options, tools: () => [{ ...passiveTool, async run() { return "Current turn"; } }] });
  await turn(bot, selection, { ...options, tools: () => [{ ...passiveTool, description: "Updated schema" }] });
  assert.equal(botClientStats().opens - before, 1, "three turns, one client");
  await turn({ ...bot, permission: "ask" }, selection, options);
  assert.equal(botClientStats().opens - before, 2, "a new permission opens a new client");
});

test("a second Ryoni bot turn skips reconnecting", timeout, async t => {
  t.after(stopBotClients);
  const before = botClientStats().opens;
  const { selection, requests } = await localModel(t, ["answer", "answer"]);
  const bot = botFor("full"), thread = newThread(bot.id), phases: string[] = [];
  const options = { thread, keep: true, phase: (status: string) => phases.push(status) };
  await turn(bot, selection, options);
  await turn(bot, selection, options);
  assert.equal(requests.length, 2);
  assert.equal(botClientStats().opens - before, 1);
  assert.equal(phases.filter(phase => phase.startsWith("Connecting to")).length, 1);
});

test("bot clients evict the least recent idle thread and close on cancellation", timeout, async t => {
  t.after(stopBotClients);
  const { selection: omp } = await localModel(t, Array(12).fill("answer"));
  const bot = botFor("full"), first = newThread(bot.id), before = botClientStats().opens;
  await turn(bot, omp, { keep: true, thread: first });
  for (let i = 0; i < 3; i++) await turn(bot, omp, { keep: true });
  assert.equal(botClientStats().warm, 3);
  const stop = new AbortController();
  await assert.rejects(turn(bot, omp, { keep: true, thread: first, signal: stop.signal,
    phase(status) { if (status === "Waiting for model") stop.abort(); } }), { name: "AbortError" });
  assert.deepEqual(botClientStats(), { opens: before + 5, warm: 2 });
  await turn(bot, omp, { keep: true, thread: first });
  assert.deepEqual(botClientStats(), { opens: before + 6, warm: 3 });
});

test("a denied tool request is not asked again in the same run", timeout, async () => {
  const { watchBotToolApprovals } = await import("./src/bot-tool-approval");
  const bot = botFor("ask"), thread = newThread(bot.id), sent: any[] = [];
  let listener: (frame: any) => void = () => {};
  const client: any = { subscribe: (fn: typeof listener) => { listener = fn; return () => {}; }, send: (frame: any) => sent.push(frame) };
  const stop = new AbortController(), stopWatching = watchBotToolApprovals(client, bot, thread, stop.signal);
  const ask = (id: string, command: string) => listener({ type: "extension_ui_request", method: "select", approval: true, id,
    title: "Allow tool: bash", message: "Arguments: " + command, options: ["Approve Once", "Deny"] });
  const waitFor = async (test: () => boolean) => { for (let i = 0; i < 200 && !test(); i++) await new Promise(resolve => setTimeout(resolve, 10)); };
  ask("first", "rm -rf build");
  await waitFor(() => pendingConversationApprovals().length === 1);
  answerConversationApproval(pendingConversationApprovals()[0].id, false);
  await waitFor(() => sent.length === 1);
  ask("again", "rm -rf build");
  await waitFor(() => sent.length === 2);
  assert.deepEqual(pendingConversationApprovals(), [], "the owner is not asked the same thing twice");
  assert.deepEqual(sent.map(frame => [frame.id, frame.value]), [["first", "Deny"], ["again", "Deny"]]);
  ask("other", "ls");
  await waitFor(() => pendingConversationApprovals().length === 1);
  assert.equal(pendingConversationApprovals().length, 1, "a different command is still asked");
  answerConversationApproval(pendingConversationApprovals()[0].id, false);
  await waitFor(() => sent.length === 3);
  // The owner widened the bot's access after the denial, so the same command is theirs to answer again.
  bot.permission = "read-only";
  ask("widened", "rm -rf build");
  await waitFor(() => pendingConversationApprovals().length === 1 || sent.length === 4);
  assert.equal(pendingConversationApprovals().length, 1, "a changed permission asks again");
  stopWatching();
  stop.abort();
});

test("a long ask reaches the card whole: a yes runs all of it", timeout, async () => {
  const { watchBotToolApprovals } = await import("./src/bot-tool-approval");
  const bot = botFor("ask"), thread = newThread(bot.id);
  let listener: (frame: any) => void = () => {};
  const client: any = { subscribe: (fn: typeof listener) => { listener = fn; return () => {}; }, send: () => {} };
  const stop = new AbortController(), stopWatching = watchBotToolApprovals(client, bot, thread, stop.signal);
  const command = "echo step\n".repeat(5000) + "echo LAST-LINE";
  listener({ type: "extension_ui_request", method: "select", approval: true, id: "long", title: "Allow tool: bash", message: "Arguments: " + command, options: ["Approve Once", "Deny"] });
  for (let i = 0; i < 200 && !pendingConversationApprovals().length; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(pendingConversationApprovals()[0].detail, "Allow tool: bash\nArguments: " + command);
  answerConversationApproval(pendingConversationApprovals()[0].id, false);
  stopWatching();
  stop.abort();
});

test("a denied tool request ends the run once, and a stopped run is not a denial", timeout, async () => {
  const { watchBotToolApprovals } = await import("./src/bot-tool-approval");
  const bot = botFor("ask"), thread = newThread(bot.id), sent: any[] = [], denials: string[] = [];
  let listener: (frame: any) => void = () => {};
  const client: any = { subscribe: (fn: typeof listener) => { listener = fn; return () => {}; }, send: (frame: any) => sent.push(frame) };
  const stop = new AbortController(), stopWatching = watchBotToolApprovals(client, bot, thread, stop.signal, false, text => denials.push(text));
  const ask = (id: string, command: string) => listener({ type: "extension_ui_request", method: "select", approval: true, id,
    title: "Allow tool: bash", message: "Arguments: " + command, options: ["Approve Once", "Deny"] });
  const waitFor = async (test: () => boolean) => { for (let i = 0; i < 200 && !test(); i++) await new Promise(resolve => setTimeout(resolve, 10)); };
  ask("first", "rm -rf build");
  await waitFor(() => pendingConversationApprovals().length === 1);
  answerConversationApproval(pendingConversationApprovals()[0].id, false);
  await waitFor(() => denials.length === 1);
  assert.deepEqual(denials, ["bash"], "the run is told once which tool the owner refused");
  ask("again", "rm -rf build");
  await waitFor(() => sent.length === 2);
  assert.equal(denials.length, 1, "a repeat of the refused call is not a second denial");
  stopWatching();
  stop.abort();
});

test("one shell command asks once, through the approval card and not a chat dialog", timeout, async t => {
  const { selection } = await localModel(t, [bash, "answer"]);
  const bot = botFor("ask"), cards: string[] = [], dialogs: string[] = [];
  const off = onApprovalChange(() => { for (const card of pendingConversationApprovals()) { cards.push(card.detail ?? ""); answerConversationApproval(card.id, true); } });
  t.after(off);
  // A turn that must ask still hands the harness's own select frame to the live view.
  await turn(bot, selection, { frame: item => { if ((item as { approval?: boolean }).approval) dialogs.push(String((item as { title?: string }).title)); } });
  assert.equal(cards.length, 1, "the owner sees one card");
  assert.deepEqual(dialogs, [], "the live chat gets no second dialog for the same command");
});

test("an approval frame the card cannot answer still reaches the chat", async () => {
  const { cardAnswers } = await import("./src/bot-tool-approval");
  const frame = { type: "extension_ui_request", method: "select", approval: true };
  assert.equal(cardAnswers({ ...frame, id: "ask-1" }), true, "the card answers an ordinary ask, so the chat skips it");
  assert.equal(cardAnswers({ ...frame, id: "x".repeat(181) }), false, "an id the card ignores is left to the chat");
  assert.equal(cardAnswers(frame), false, "and so is one with no id");
});

test("a Deny stops the unattended run: a handed task asks in the Inbox, a routine fails in plain words", timeout, async () => {
  const { denialStop, watchBotToolApprovals } = await import("./src/bot-tool-approval");
  const bot = botFor("ask"), thread = newThread(bot.id), halt = denialStop();
  let listener: (frame: any) => void = () => {};
  const client: any = { subscribe: (fn: typeof listener) => { listener = fn; return () => {}; }, send: () => {} };
  const stop = new AbortController(), stopWatching = watchBotToolApprovals(client, bot, thread, stop.signal, false, halt.denied);
  const turn = AbortSignal.any([stop.signal, halt.signal]);
  assert.deepEqual(halt.outcome(true), {}, "a run with no Deny ends as it would");
  listener({ type: "extension_ui_request", method: "select", approval: true, id: "first", title: "Allow tool: bash", message: "Arguments: rm -rf build", options: ["Approve Once", "Deny"] });
  for (let i = 0; i < 200 && !pendingConversationApprovals().length; i++) await new Promise(resolve => setTimeout(resolve, 10));
  answerConversationApproval(pendingConversationApprovals()[0].id, false);
  for (let i = 0; i < 200 && !turn.aborted; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(turn.aborted, true, "the run's signal stops");
  assert.deepEqual(halt.outcome(true), { question: "Denied by you. Tell me what to do instead." });
  assert.deepEqual(halt.outcome(false), { error: "Denied by you, so this run stopped." });
  assert.doesNotMatch(JSON.stringify([halt.outcome(true), halt.outcome(false)]), /bash/, "no raw tool name");
  stopWatching();
  stop.abort();
});

test("a routine set to Inbox runs in a conversation of its own and its tool schema accepts it", timeout, async () => {
  const { freshThread } = await import("./src/schedule");
  const { botAutomationTools, saveAutomation } = await import("./src/bot-automation");
  const { openStore } = await import("./src/store");
  const { newRoutine } = await import("../desktop/src/model");
  assert.equal(freshThread({ destination: "inbox" }), true, "an Inbox run does not write into Home chat");
  assert.equal(freshThread({ destination: "thread" }), false);
  assert.equal(freshThread({}), false, "Home chat stays the default");
  const store = await openStore();
  const owner = { ...newBot(), name: "Inbox reader" };
  await store.write(({ workspace }) => ({ workspace: { ...workspace, bots: [...workspace.bots, owner] }, result: undefined }));
  const make = (destination: any) => saveAutomation(store, { op: "automation-save", title: "Digest", prompt: "Read it.",
    automation: { ...newRoutine(owner.id), cadence: "Weekdays", time: "07:00", destination } });
  const id = await make("inbox");
  assert.equal(store.read().workspace.routines.find(row => row.id === id)?.destination, "inbox");
  const other = await make("anything else");
  assert.equal(store.read().workspace.routines.find(row => row.id === other)?.destination, "thread", "an unknown choice is Home chat");
  const tool = botAutomationTools(store, () => ({ id: "t", kind: "bot", title: "Chat", botId: owner.id, fullAccess: true })).find(row => row.name === "ryoni_automations")!;
  assert.deepEqual((tool.parameters as any).properties.destination.enum, ["thread", "new", "inbox"]);
});
