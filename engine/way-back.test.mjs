// Going back to the stable Ryoni must not hand a private chat to somebody else's computer.
// Ryoni 0.5.25 answers for a pool model it does not know with Ember, so no choice newer than it may be saved as one.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const root = await mkdtemp(join(tmpdir(), "ryoni-way-back-")), home = join(root, "engine");
const env = { PATH: process.env.PATH, HOME: root, RYONI_ENGINE_HOME: home, XDG_RUNTIME_DIR: root, XDG_STATE_HOME: root, SHELL: "/bin/bash", PI_OFFLINE: "1" };
const rpc = request => new Promise((resolve, reject) => {
  execFile(process.execPath, [join(root, "cli.mjs"), "rpc"], { env, timeout: 30_000 }, (error, stdout) => error ? reject(error) : resolve(JSON.parse(stdout || "{}"))).stdin.end(JSON.stringify(request));
});
after(async () => { await rpc({ op: "stop" }).catch(() => undefined); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
await symlink(join(import.meta.dirname, "node_modules"), join(root, "node_modules"));
const { buildSync } = createRequire(new URL("../desktop/package.json", import.meta.url))("esbuild");
buildSync({ entryPoints: ["cli.ts", "server.ts"].map(name => join(import.meta.dirname, "src", name)), outdir: root, outExtension: { ".js": ".mjs" }, bundle: true, platform: "node", format: "esm",
  loader: { ".svg": "text" }, nodePaths: [join(import.meta.dirname, "../desktop/node_modules")], banner: { js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);" } });

/** Which choices 0.5.25 passes to Ember when its own list has no such model: emberStandsIn in its harness-api.ts, with the ids it knew left out. */
const goesToEmber = ({ provider, id, model }) => provider === "pool" && !["auto", "paid", "free", "default"].includes(model ?? id);
const id = n => `0000000${n}-1111-4222-8333-444444444444`, old = { provider: "pool", id: "local" }, read = async name => JSON.parse(await readFile(join(home, name), "utf8"));

test("the first start renames Ryoni Local in every chat, bot and deleted chat an earlier version saved", { timeout: 90_000 }, async () => {
  await rpc({ op: "get" });
  await rpc({ op: "stop" });
  await new Promise(resolve => setTimeout(resolve, 1500));
  const saved = await read("workspace.json"), [first] = saved.workspace.bots;
  saved.workspace.bots.push({ ...first, id: "private", harness: "ryoni", provider: "pool", model: "local", thinkingLevel: "low" }, { ...first, id: "follows", harness: "ryoni", provider: "pool", model: "" }, { ...first, id: "auto", harness: "ryoni", provider: "pool", model: "auto" });
  saved.workspace.preferences.sharedModel = { harness: "ryoni", provider: "pool", model: "local" };
  const chat = (model, more) => ({ harness: "ryoni", model, origin: "ryoni", used: Date.now(), ...more });
  await writeFile(join(home, "workspace.json"), JSON.stringify(saved));
  await writeFile(join(home, "harnesses.json"), JSON.stringify({ chats: { [id(1)]: chat({ ...old, name: "Ryoni Local" }, { effort: "low" }), [id(2)]: chat({ provider: "pool", id: "auto" }), [id(3)]: chat({ provider: "this-computer", id: "tiny:Q4" }) } }));
  await mkdir(join(home, "chat-trash", id(4)), { recursive: true });
  await writeFile(join(home, "chat-trash", id(4), "manifest.json"), JSON.stringify({ id: id(4), title: "Deleted", cwd: root, own: true, deletedAt: Date.now(), phase: "deleted", record: chat(old), planned: [], moved: [] }));

  await writeFile(join(home, "computer-settings.json"), JSON.stringify({ model: "pool/local" }));
  // "Use Ryoni default" while Ryoni Local was all that Ryoni offered
  await mkdir(join(home, "harness", "ryoni"), { recursive: true });
  await writeFile(join(home, "harness", "ryoni", "local.json"), JSON.stringify({ found: true }));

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
