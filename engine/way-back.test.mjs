// Going back to the stable Ryoni must not hand a private chat to somebody else's computer.
// Ryoni 0.5.25 answers for a pool model it does not know with Ember, so no choice newer than it may be saved as one.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const root = await mkdtemp(join(tmpdir(), "ryoni-way-back-")), home = join(root, "engine");
// An Ollama with one model and the account server with Ember, both here: who was asked to answer?
const asked = [];
// what a chat request carried, per path: did a picture of the screen go along?
const bodies = [];
// what happens while the first ask of a task is being answered; from then on that provider refuses
let midTask, refused;
let ollama = true;
const outside = createServer(async (request, response) => {
  let body = ""; for await (const part of request) body += part;
  const json = data => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(data)), path = request.url;
  if (path.startsWith("/api/") && !ollama) return response.writeHead(503).end();
  if (path === "/api/version") return json({ version: "0.99.0" });
  if (path === "/api/tags") return json({ models: [{ name: "tiny:1b", size: 1e8, digest: "ab" }] });
  if (path === "/api/show") return json({ capabilities: ["completion", "tools"], model_info: { "general.architecture": "tiny", "tiny.context_length": 65536, "tiny.block_count": 4, "tiny.embedding_length": 512, "tiny.attention.head_count": 4 } });
  if (path.startsWith("/api/") || request.method === "GET") return json({ active: true });
  bodies.push({ path, picture: /image_url|"type":"image"/.test(body) });
  asked.push(path.includes("ember") ? "Ember" : "this computer");
  if (refused && path.startsWith(refused)) return response.writeHead(402, { "content-type": "application/json" }).end(`{"error":{"message":"Insufficient credit"}}`);
  if (midTask) {
    const change = midTask; midTask = undefined;
    await change();
    const look = { index: 0, id: "one", type: "function", function: { name: "look", arguments: "{}" } };
    return response.writeHead(200, { "content-type": "text/event-stream" }).end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { role: "assistant", tool_calls: [look] }, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`);
  }
  response.writeHead(200, { "content-type": "text/event-stream" }).end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { role: "assistant", content: "Yes." }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
});
await new Promise(resolve => outside.listen(0, "127.0.0.1", resolve));
const there = `http://127.0.0.1:${outside.address().port}`;
await writeFile(join(root, "ryoku-hub"), `#!/bin/sh\necho '{"key":"emb_made_up"}'\n`, { mode: 0o700 });
const env = { PATH: `${root}:${process.env.PATH}`, RYONI_OLLAMA_OUTSIDE: there, RYOKU_ACCOUNTS_URL: there, HOME: root, RYONI_ENGINE_HOME: home, XDG_RUNTIME_DIR: root, XDG_STATE_HOME: root, SHELL: "/bin/bash", PI_OFFLINE: "1" };
const rpc = request => new Promise((resolve, reject) => {
  execFile(process.execPath, [join(root, "cli.mjs"), "rpc"], { env, timeout: 30_000 }, (error, stdout) => error ? reject(error) : resolve(JSON.parse(stdout || "{}"))).stdin.end(JSON.stringify(request));
});
after(async () => { await rpc({ op: "stop" }).catch(() => undefined); outside.close(); outside.closeAllConnections(); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
await symlink(join(import.meta.dirname, "node_modules"), join(root, "node_modules"));
const { buildSync } = createRequire(new URL("../desktop/package.json", import.meta.url))("esbuild");
buildSync({ entryPoints: ["cli.ts", "server.ts"].map(name => join(import.meta.dirname, "src", name)), outdir: root, outExtension: { ".js": ".mjs" }, bundle: true, platform: "node", format: "esm",
  loader: { ".svg": "text" }, nodePaths: [join(import.meta.dirname, "../desktop/node_modules")], banner: { js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);" } });

/** Which choices 0.5.25 passes to Ember when its own list has no such model: emberStandsIn in its harness-api.ts, with the ids it knew left out. */
const goesToEmber = ({ provider, id, model }) => provider === "pool" && !["auto", "paid", "free", "default"].includes(model ?? id);
const id = n => `0000000${n}-1111-4222-8333-444444444444`, old = { provider: "pool", id: "local" }, read = async name => JSON.parse(await readFile(join(home, name), "utf8"));

const wait = ms => new Promise(resolve => setTimeout(resolve, ms)), stop = async () => { await rpc({ op: "stop" }); await wait(1500); };
const findModels = async () => {
  await rpc({ op: "local", refresh: true });
  for (let n = 0; n < 40 && !(await rpc({ op: "local" })).local.models.length; n++) await wait(250);
  await rpc({ op: "harnesses", refresh: true });
};

test("the first start renames Ryoni Local in every chat, bot and deleted chat an earlier version saved", { timeout: 90_000 }, async () => {
  await findModels();
  // nothing is saved before the first change: only on a Ryoku desktop does the start add a bot of its own
  const { revision, workspace: fresh } = await rpc({ op: "get" });
  assert.equal((await rpc({ op: "update", revision, workspace: { ...fresh, theme: "light" } })).conflict, false);
  await stop();
  const saved = await read("workspace.json"), [first] = saved.workspace.bots;
  saved.workspace.bots.push({ ...first, id: "private", harness: "ryoni", provider: "pool", model: "local", thinkingLevel: "low" }, { ...first, id: "follows", harness: "ryoni", provider: "pool", model: "" }, { ...first, id: "auto", harness: "ryoni", provider: "pool", model: "auto" });
  saved.workspace.preferences.sharedModel = { harness: "ryoni", provider: "pool", model: "local" };
  const chat = (model, more) => ({ harness: "ryoni", model, origin: "ryoni", used: Date.now(), ...more });
  await writeFile(join(home, "workspace.json"), JSON.stringify(saved));
  await writeFile(join(home, "harnesses.json"), JSON.stringify({ chats: { [id(1)]: chat({ ...old, name: "Ryoni Local" }, { effort: "low" }), [id(2)]: chat({ provider: "pool", id: "auto" }), [id(3)]: chat({ provider: "this-computer", id: "tiny:Q4" }) } }));
  await mkdir(join(home, "chat-trash", id(4)), { recursive: true });
  await writeFile(join(home, "chat-trash", id(4), "manifest.json"), JSON.stringify({ id: id(4), title: "Deleted", cwd: root, own: true, deletedAt: Date.now(), phase: "deleted", record: chat(old), planned: [], moved: [] }));

  await writeFile(join(home, "computer-settings.json"), JSON.stringify({ model: "pool/local" }));
  await rpc({ op: "get" });
  // the start alone does it: nobody opened, answered or changed anything
  const { workspace } = await read("workspace.json"), { chats } = await read("harnesses.json"), trashed = await read(`chat-trash/${id(4)}/manifest.json`);
  const bots = workspace.bots.filter(bot => bot.provider !== "auto"), choices = [...bots, workspace.preferences.sharedModel, ...Object.values(chats).map(chat => chat.model), trashed.record.model];
  assert.deepEqual(choices.filter(goesToEmber).map(({ provider, model, id }) => `${provider}/${model ?? id}`), []);
  const today = { provider: "this-computer", id: "ryoni-local" }, bot = name => { const { provider, model, thinkingLevel } = bots.find(row => row.id === name); return [provider, model, thinkingLevel]; };
  assert.deepEqual([chats[id(1)].model, chats[id(1)].effort], [{ ...today, name: "Ryoni Local" }, "low"]);
  assert.deepEqual([chats[id(2)].model, chats[id(3)].model, trashed.record.model], [{ provider: "pool", id: "auto" }, { provider: "this-computer", id: "tiny:Q4" }, today], "every other choice stays as it was");
  assert.deepEqual([bot("private"), bot("follows"), bot("auto")], [["this-computer", "ryoni-local", "low"], ["this-computer", "ryoni-local", undefined], ["pool", "auto", undefined]]);
  assert.deepEqual([workspace.preferences.sharedModel.provider, workspace.preferences.sharedModel.model], ["this-computer", "ryoni-local"]);
  assert.equal((await read("computer-settings.json")).model, "ember/this-computer/ryoni-local", "for computer use it stands behind a provider that 0.5.25 has");
  await rpc({ op: "harness-connect", id: "ryoni", provider: "anthropic", apiKey: "made-up" });
  assert.equal((await read("computer-settings.json")).model, "anthropic/this-computer/ryoni-local", "and behind one that is connected, as soon as one is");
});

test("a bot on Ryoni's default is answered by whoever answered it before", { timeout: 120_000 }, async () => {
  await rpc({ op: "harness-disconnect", id: "ryoni", provider: "anthropic" });
  await rpc({ op: "harness-connect", id: "ryoni", provider: "ember" });
  await findModels();
  const { id: model } = (await rpc({ op: "local" })).local.models[0];
  const start = async up => {
    await stop();
    const saved = await read("workspace.json"), follows = saved.workspace.bots.find(bot => bot.id === "follows");
    Object.assign(follows, { provider: "pool", model: "" });
    await writeFile(join(home, "workspace.json"), JSON.stringify(saved));
    ollama = up;
    await rpc({ op: "get" });
    ollama = true;
    return (await read("workspace.json")).workspace.bots.find(bot => bot.id === "follows").provider;
  };
  const answers = async () => {
    asked.length = 0;
    const { error } = await rpc({ op: "send", botId: "follows", text: "Hello." });
    for (let n = 0; n < 60 && (await rpc({ op: "get" })).active.length; n++) await wait(250);
    return error ?? [...new Set(asked)].join();
  };
  assert.deepEqual([await start(true), await answers()], ["this-computer", "this computer"], "by name, so that an older Ryoni refuses it");
  // the one model is not ready yet when Ryoni starts, and is when the bot is asked
  const late = await start(false);
  await findModels();
  assert.deepEqual([late, await answers()], ["pool", "this computer"]);
  // the only one is turned off: Ember answered then, and nothing may point the bot at a model that cannot
  await rpc({ op: "local-model", id: model, action: "off" });
  assert.deepEqual([await start(true), await answers()], ["pool", "Ember"]);
  await rpc({ op: "local-model", id: model, action: "on" });
});

test("Ryoni starts when the choice for computer use cannot be written", { timeout: 90_000 }, async () => {
  const file = join(home, "computer-settings.json"), store = join(root, "store");
  await mkdir(store);
  for (const linked of [false, true]) {
    await stop();
    await rm(file, { force: true });
    await writeFile(linked ? join(store, "settings") : file, JSON.stringify({ model: "pool/local" }), { mode: 0o400 });
    if (linked) { await symlink(join(store, "settings"), file); await chmod(store, 0o500); }
    assert.equal((await rpc({ op: "computer-settings" })).computerSettings.model, "this-computer/ryoni-local", linked ? "a link" : "a file");
    assert.equal((await rpc({ op: "harness-connect", id: "ryoni", provider: "openai", apiKey: "made-up" })).error, undefined);
  }
  await chmod(store, 0o700);
  await rm(file);
  // a window an earlier version left open
  await rpc({ op: "computer-settings-set", model: "pool/local" });
  assert.match((await read("computer-settings.json")).model, /^(?:ember|openai)\/this-computer\/ryoni-local$/);
});

// Every id that is or was ever saved under "pool", and what Ryoni 0.5.25 does with it when its own pool is empty and
// Ember is connected. A name that promises one model or this computer may never stand here: give it a provider of its own.
const poolIds = {
  auto: "Ember answers. Allowed: Ryoni chooses.", paid: "Ember answers, as every version since does. The name says the person's own keys, so this one is a decision, not a model for new names.",
  default: "Ember answers. Allowed: it follows Ryoni's default, which is Ember.", free: "Refused.",
  local: "Ember answers. Not allowed: saved as this-computer/ryoni-local since 0.7.9. Only other programs still ask the gateway for it.",
};
test("a new name in Ryoni's pool is not saved before somebody wrote down what 0.5.25 does with it", async () => {
  buildSync({ entryPoints: [join(import.meta.dirname, "../desktop/src/harness/pool-api.ts")], outfile: join(root, "pool-api.mjs"), bundle: true, format: "esm" });
  const used = new Set(Object.keys((await import(join(root, "pool-api.mjs"))).poolModels));
  for (const folder of ["src", "../desktop/src"]) for (const name of await readdir(join(import.meta.dirname, folder), { recursive: true })) if (/\.tsx?$/.test(name))
    for (const [, found] of (await readFile(join(import.meta.dirname, folder, name), "utf8")).matchAll(/provider: "pool", (?:id|model): "([^"]+)"/g)) used.add(found);
  assert.deepEqual([...used].filter(name => !Object.hasOwn(poolIds, name)), []);
});

// A little time after a start the paid providers are not known yet, so neither the first computer task nor the first
// page read may say there is no paid provider: both wait for that one read. What the page is told is the same sentence
// the task answers with, because both read it from desktop/src/harness/pool-api.ts.
// Right after a start nobody has read which paid providers are on. The probe is such a start: its page is the first
// thing asked, and while `broken` its first read fails, as it does with a provider's entry that nobody can read.
test("just after a start, Ryoni Paid waits for the first read, and a read that failed hands nothing to Ember", { timeout: 60_000 }, async () => {
  await stop();
  const folder = join(home, "harness", "ryoni"), save = (name, value) => writeFile(join(home, name), JSON.stringify(value));
  await mkdir(folder, { recursive: true });
  await save("harness/ryoni/pool.json", { token: `ryoni-pool-${"0".repeat(40)}`, members: { openai: { on: false } }, order: ["openai"] });
  await save("computer-settings.json", { enabled: true, agreed: ["ember", "pool"], model: "pool/paid" });
  await save("harness/ryoni/providers.json", { ember: "account" });
  buildSync({ stdin: { resolveDir: import.meta.dirname, sourcefile: "paid-start-probe.ts", contents: `
    import { computerTask, visionState } from "./src/computer";
    import { paidEmptyNote } from "../desktop/src/harness/pool-api";
    import { readFileSync, writeFileSync } from "node:fs";
    const file = process.argv[2], broken = process.argv[3] === "broken", good = readFileSync(file, "utf8");
    if (broken) writeFileSync(file, JSON.stringify({ ember: "account", "custom.mine": {} }));
    const { off, readers } = (await visionState(["ember"])).models;
    if (process.argv[3] === "page") { process.stdout.write(JSON.stringify({ off, readers }), () => process.exit()); await new Promise(() => {}); }
    const look = async () => { writeFileSync(file, good); return { windows: [{ id: "a1", app: "files", title: "Files", focused: true }], window: "a1", controls: [], width: 100, height: 100 }; };
    const task = await computerTask("Tell me what is there", { wait: 20_000, quick: false, hands: { guide: async () => "", look, act: async () => "ok", tools: async () => [], status: async () => {} } });
    process.stdout.write(JSON.stringify({ off, state: task.state, note: task.reply === paidEmptyNote, reply: task.reply }), () => process.exit());
  ` }, outfile: join(root, "paid-start.mjs"), bundle: true, format: "esm", platform: "node", loader: { ".svg": "text" },
    nodePaths: [join(import.meta.dirname, "../desktop/node_modules")],
    banner: { js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);" } });
  const start = how => new Promise((resolve, reject) => execFile(process.execPath, [join(root, "paid-start.mjs"), join(folder, "providers.json"), how], { env, timeout: 30_000 },
    (error, stdout) => error ? reject(error) : resolve(JSON.parse(stdout))));
  asked.length = 0;
  const waited = await start("whole"), failed = await start("broken");
  assert.deepEqual([waited.off, waited.state, waited.note], ["paid", "failed", true], waited.reply);
  assert.deepEqual([failed.off, failed.state], [undefined, "failed"], failed.reply);
  assert.deepEqual(asked, [], "nobody was asked");
  // the first page already names the free provider that is on, and says it gets no picture
  await save("harness/ryoni/pool.json", { token: `ryoni-pool-${"0".repeat(40)}`, members: { groq: { on: true, key: "gsk_made_up" } }, order: ["groq"] });
  await save("computer-settings.json", { enabled: true, agreed: ["ember", "pool"], model: "pool/free" });
  assert.deepEqual(await start("page"), { readers: [{ key: "pool/free", name: "Groq", picture: false }] });
});

// The page and the sending must name the same readers: a provider is promised a picture only when the request a
// task really makes carries one. One stand-in server plays the member gateways and Ryoku Ember alike, and a
// little program in the temp folder answers for Oni Vision, so every task starts from a look with a picture.
test("the vision page and the picture a task sends agree, gateway, direct and subscription", { timeout: 150_000 }, async () => {
  const hands = join(root, "oni-vision");
  await writeFile(hands, `#!/usr/bin/env node
if (process.argv[2] !== "hands") process.exit(1);
let buf = ""; const send = m => process.stdout.write(JSON.stringify(m) + "\\n");
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
process.stdin.on("data", d => { buf += d; let i; while ((i = buf.indexOf("\\n")) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (!line.trim()) continue; const m = JSON.parse(line); if (m.id === undefined) continue;
  if (m.method === "initialize") send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "standin", version: "1" } } });
  else if (m.method === "tools/list") send({ jsonrpc: "2.0", id: m.id, result: { tools: [] } });
  else if (m.method === "tools/call") send({ jsonrpc: "2.0", id: m.id, result: { content: m.params.name === "look" ? [{ type: "text", text: JSON.stringify({ windows: [{ id: "a1", app: "files", title: "Files", focused: true }], window: "a1", controls: [], width: 100, height: 100 }) }, { type: "image", data: png, mimeType: "image/png" }] : [{ type: "text", text: "ok" }] } });
  else send({ jsonrpc: "2.0", id: m.id, result: {} }); } });
`, { mode: 0o700 });
  env.RYONI_VISION = hands;
  const save = (name, value) => writeFile(join(home, name), JSON.stringify(value));
  const hits = path => bodies.filter(row => row.path.startsWith(path));
  const one = async (name, key, path, asked = {}) => {
    const readers = (await rpc({ op: "vision-settings" })).vision.models.readers ?? [];
    bodies.length = 0;
    const { computerTask } = await rpc({ op: "computer-task", text: "What is on the screen?", wait: 25_000 });
    assert.equal(computerTask?.state, "done", `${name}: the task ended: ${computerTask?.state}`);
    assert.ok(hits(path).length, `${name}: the answer came to the stand-in server`);
    for (const reader of readers.filter(reader => reader.key === key)) {
      const way = reader.name ? asked[reader.name] : path;
      if (way === undefined || !hits(way).length) continue;
      const sent = hits(way).some(row => row.picture), told = reader.picture && !reader.asks;
      assert.equal(told, sent, `${name}: the page says ${reader.name ?? reader.key} ${told ? "gets a picture" : "gets none"}, the ${way} request ${sent ? "carried one" : "carried none"}`);
    }
    return readers;
  };
  const start = async settings => { await stop(); await save("computer-settings.json", settings); await rpc({ op: "get" }); };
  // a paid member that answers at its own gateway: the gateway request carries no picture, and the page says none
  await rpc({ op: "harness-connect", id: "ryoni", provider: "custom.mine", name: "Mine", baseUrl: `${there}/mine/v1`, models: ["sees"], contextWindow: 65536, apiKey: "sk_made_up" });
  await rpc({ op: "pool-set", provider: "custom.mine", on: true });
  await start({ enabled: true, agreed: ["pool"], model: "pool/paid" });
  assert.deepEqual((await one("gateway", "pool/paid", "/mine/v1", { Mine: "/mine/v1" })).filter(reader => reader.key === "pool/paid"), [{ key: "pool/paid", id: "pool.custom.mine", name: "Mine", picture: false }]);
  // the same lane with a provider called by its own client: a picture-reading model goes untouched to it, a gateway member behind it is asked after
  await stop();
  // a saved models.dev list whose newest model reads pictures: as OpenAI's or Anthropic's own rows, at this server's address.
  // It is written before the process reads the list the first time, or the connect would not find the provider.
  await save("harness/ryoni/models-dev.json", { version: 2, at: Date.now(), providers: [{ id: "neura", name: "Neura", api: `${there}/neura/v1`,
    models: [{ id: "one", name: "One", context: 65536, output: 8192, reasoning: false, image: true, cost: { input: 1, output: 1 }, released: "2026-06-01" }] }] });
  await rpc({ op: "harness-connect", id: "ryoni", provider: "custom.yours", name: "Yours", baseUrl: `${there}/yours/v1`, models: ["sees"], contextWindow: 65536, apiKey: "sk_made_up" });
  await rpc({ op: "harness-connect", id: "ryoni", provider: "neura", apiKey: "sk_made_up" });
  await rpc({ op: "pool-set", provider: "custom.mine", on: false });
  await rpc({ op: "pool-set", provider: "custom.yours", on: true });
  await rpc({ op: "pool-set", provider: "neura", on: true, direct: true });
  const order = JSON.parse(await readFile(join(home, "harness", "ryoni", "pool.json"), "utf8"));
  await writeFile(join(home, "harness", "ryoni", "pool.json"), JSON.stringify({ ...order, order: ["neura", "custom.yours"] }));
  await start({ enabled: true, agreed: ["pool"], model: "pool/paid" });
  assert.deepEqual((await one("direct", "pool/paid", "/neura/v1", { neura: "/neura/v1", Yours: "/yours/v1" })).filter(reader => reader.key === "pool/paid"),
    [{ key: "pool/paid", id: "pool.neura", name: "neura", picture: true, asks: true }, { key: "pool/paid", id: "pool.custom.yours", name: "Yours", picture: false }]);
  // the old yes was about text: only one for this provider brings it a picture, whichever way it is called
  const agree = agreed => rpc({ op: "vision-settings-set", patch: { agreed } }), pictures = () => hits("/neura/v1").map(row => row.picture);
  assert.deepEqual((await rpc({ op: "vision-settings" })).vision.newRecipients, ["pool.neura"]);
  for (const direct of [true, false]) {
    await rpc({ op: "pool-set", provider: "neura", direct });
    await agree(["pool"]);
    await one("no yes of its own", "pool/paid", "/neura/v1", { neura: "/neura/v1" });
    assert.deepEqual(pictures(), [false], "text alone");
    await agree(["pool", "pool.neura"]);
    await one("a yes of its own", "pool/paid", "/neura/v1", { neura: "/neura/v1" });
    assert.deepEqual(pictures(), [true]);
  }
  // given in the middle it waits for the next task, taken back it counts at once
  await agree(["pool"]);
  midTask = () => agree(["pool", "pool.neura"]);
  await one("yes in the middle", "pool/paid", "/neura/v1");
  assert.deepEqual(pictures(), [false, false]);
  midTask = () => agree(["pool"]);
  await one("no in the middle", "pool/paid", "/neura/v1");
  assert.deepEqual(pictures(), [true, false]);
  await rpc({ op: "pool-set", provider: "neura", direct: true });
  // One provider is turned on and one is asked directly from now on, both after the page spoke: a task that already
  // runs asks neither, also when the one it began with refuses.
  midTask = async () => {
    refused = "/neura/v1";
    await rpc({ op: "pool-set", provider: "custom.mine", on: true });
    await rpc({ op: "pool-set", provider: "custom.yours", direct: true });
  };
  bodies.length = 0;
  const { computerTask: late } = await rpc({ op: "computer-task", text: "What is on the screen?", wait: 25_000 });
  assert.deepEqual([late.state, bodies.filter(row => !row.path.startsWith("/neura/v1")).map(row => row.path)], ["failed", []], late.reply);
  assert.match(late.reply, /^Ryoni Paid did not finish this task\./);
  refused = undefined;
  // Ryoku Ember answers by its own client and sees pictures: the page says so, and the request carries the screen
  await rpc({ op: "harness-disconnect", id: "ryoni", provider: "custom.mine" });
  await rpc({ op: "harness-disconnect", id: "ryoni", provider: "custom.yours" });
  await save("harness/ryoni/pool.json", { token: `ryoni-pool-${"0".repeat(40)}`, members: {} });
  await save("harness/ryoni/providers.json", { ember: "account" });
  await start({ enabled: true, agreed: ["ember", "pool"], model: "ember/ember" });
  const ember = await one("ember", "ember/ember", "/v1/ember");
  assert.deepEqual(ember.filter(reader => reader.key === "ember/ember"), [{ key: "ember/ember", picture: true }]);
  delete env.RYONI_VISION;
});

// The answer about Ryoku Ember must land whole. The old save opened ember.json first and wrote after, so a disk
// that filled half way left an empty file behind, which every later read counts as a no for somebody who said yes.
// A size limit of zero blocks writes without touching the file server, which stands in for a full disk.
test("a save of the Ember answer that dies half way leaves no empty ember.json", async () => {
  const there = join(home, "harness", "ryoni", "ember.json");
  await rpc({ op: "harness-connect", id: "ryoni", provider: "ember" });
  assert.deepEqual(JSON.parse(await readFile(there, "utf8")), { off: false }, "connecting says yes");
  buildSync({ stdin: { resolveDir: import.meta.dirname, sourcefile: "ember-save-probe.ts", contents: `
    import { changeProvider } from "./src/harness/ryoni/providers";
    import { readFileSync } from "node:fs";
    let msg = "saved";
    try { changeProvider({ op: "harness-disconnect", id: "ryoni", provider: "ember" }); } catch (error) { msg = error.message; }
    let contents = null;
    try { contents = readFileSync(process.argv[2], "utf8"); } catch { /* the file was never left behind */ }
    process.stdout.write(JSON.stringify({ msg, contents }));
  ` }, outfile: join(root, "ember-save.mjs"), bundle: true, format: "esm", platform: "node",
    nodePaths: [join(import.meta.dirname, "../desktop/node_modules")],
    banner: { js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);" } });
  const out = await new Promise((resolve, reject) => execFile("sh", ["-c",
    `ulimit -f 0; exec ${JSON.stringify(process.execPath)} ${JSON.stringify(join(root, "ember-save.mjs"))} ${JSON.stringify(there)}`,
  ], { env, timeout: 30_000 }, (error, stdout) => error ? reject(error) : resolve(JSON.parse(stdout))));
  assert.equal(out.msg, "Could not save whether Ryoku Ember is on. Check file permissions and disk space.", "the person hears the save failed");
  assert.equal(out.contents, JSON.stringify({ off: false }), "the file still says what it said, not empty");
});
