// Imported by harness.test.ts after it has isolated the engine state.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { ompEnvironment, shellEnvironment } from "./src/harness/omp/environment";
import { harnessEnvironment } from "./src/harness/process";
import { forgetEmptyProfile, openOmp } from "./src/harness/omp/client";
import { ompAuth } from "./src/harness/omp/models/auth";

test("only OMP receives the separate Ollama Cloud credential", async t => {
  await profile(t);
  const env = { OLLAMA_API_KEY: "local", OLLAMA_CLOUD_API_KEY: "cloud" };
  assert.equal(ompEnvironment(".", env).OLLAMA_CLOUD_API_KEY, "cloud");
  assert.equal(ompEnvironment(".", { OLLAMA_API_KEY: "local" }).OLLAMA_CLOUD_API_KEY, undefined);
  assert.equal(shellEnvironment(".", env).OLLAMA_CLOUD_API_KEY, undefined);
  Object.assign(process.env, env);
  assert.equal(harnessEnvironment(".").OLLAMA_CLOUD_API_KEY, undefined);
});

async function profile(t: import("node:test").TestContext, runtime?: string) {
  const home = await mkdtemp(join(tmpdir(), "ryoni-first-run-"));
  const saved = { ...process.env };
  for (const key in process.env) delete process.env[key];
  Object.assign(process.env, { HOME: home, OMP_PROFILE: "ryoni", PATH: (runtime ?? home) + ":" + dirname(process.execPath), OLLAMA_HOST: "http://127.0.0.1:1" });
  t.after(async () => {
    for (const key in process.env) delete process.env[key];
    Object.assign(process.env, saved);
    await rm(home, { recursive: true, force: true });
  });
  return home;
}

test("bot and project prompts are private to the OMP process and cleaned up when it exits", async t => {
  const home = await profile(t);
  const record = join(home, "capture");
  await writeFile(join(home, "omp"), `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
const path = args[args.findIndex(arg => ["--system-prompt", "--append-system-prompt"].includes(arg)) + 1];
const file = fs.existsSync(path);
fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({
  args, path, prompt: file && fs.readFileSync(path, "utf8"), mode: file && (fs.statSync(path).mode & 0o777),
}));
if (args.includes("--fail-start")) process.exit(1);
console.log(JSON.stringify({type:"ready"}));
process.stdin.resume();`, { mode: 0o700 });
  const note = "Instructions\nMy private menu preference";
  for (const flag of ["--system-prompt", "--append-system-prompt"]) {
    const client = await openOmp(home, [flag, note]);
    await client.close();
    const saved = JSON.parse(await readFile(record, "utf8"));
    assert.ok(!saved.args.join(" ").includes("private menu"));
    assert.equal(saved.prompt, note);
    assert.equal(saved.mode, 0o600);
    assert.equal(existsSync(saved.path), false);
  }
  await assert.rejects(openOmp(home, ["--fail-start", "--system-prompt", note]));
  assert.equal(existsSync(JSON.parse(await readFile(record, "utf8")).path), false);
});

const runtime = join(import.meta.dirname, "../../../out/runtime");
// A fake OMP that logs each start, waits `delay` ms before it is ready, and has no default model.
async function emptyOmp(home: string, delay = 0) {
  await writeFile(join(home, "omp"), `#!${process.execPath}
const fs = require("node:fs"), args = process.argv.slice(2);
fs.appendFileSync(__dirname + "/starts", args.includes("--model") ? "model\\n" : "plain\\n");
setTimeout(() => {
  if (!args.includes("--model")) { console.error("No default model selected. Use /login, set an API key environment variable, or select a local model with /model or --model."); process.exit(1); }
  console.log(JSON.stringify({ type: "ready" }));
  require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
    const { id, type } = JSON.parse(line);
    const data = { get_login_providers: { providers: [{ id: "ollama-cloud", name: "Ollama Cloud", available: true }] }, get_available_models: { models: [] } }[type];
    console.log(JSON.stringify({ type: "response", id, success: !!data, data }));
  });
}, ${delay});`, { mode: 0o755 });
}

test("an empty OMP profile starts OMP once per catalog open after the first", async t => {
  const home = await profile(t);
  t.after(forgetEmptyProfile);
  await emptyOmp(home);
  const { providerCatalog } = await import("./src/harness/omp/models/connections");
  await providerCatalog();
  await providerCatalog();
  await ompAuth(home, { op: "omp-auth-catalog" });
  // The first open learns the profile is empty; the next two go straight to a start that works.
  assert.deepEqual((await readFile(join(home, "starts"), "utf8")).trim().split("\n"), ["plain", "model", "model", "model"]);
});

test("a slow first OMP start still opens the provider list", async t => {
  const home = await profile(t);
  t.after(forgetEmptyProfile);
  forgetEmptyProfile();
  // A cold first-run start measured up to 10 s; 11 s per start must still list, not fail.
  await emptyOmp(home, 11_000);
  const { providerCatalog } = await import("./src/harness/omp/models/connections");
  assert.equal((await providerCatalog()).find(p => p.id === "ollama-cloud")?.connected, false);
});

test("bundled OMP lists Ollama Cloud on a fresh profile without storing a key", { skip: !existsSync(join(runtime, "omp")) }, async t => {
  const home = await profile(t, runtime);
  const { providerCatalog } = await import("./src/harness/omp/models/connections");
  const [providers, login] = await Promise.all([providerCatalog(), ompAuth(home, { op: "omp-auth-catalog" })]);
  assert.equal(providers.find(p => p.id === "ollama-cloud")?.connected, false);
  assert.equal(login.ompAuthMethods?.find(m => m.id === "ollama-cloud")?.kind, "key");
  const accounts = await ompAuth(home, { op: "omp-auth-accounts", providerId: "ollama-cloud" });
  assert.deepEqual(accounts.ompAuthAccounts, []);
});

test("an empty OMP profile can browse and save a first provider without selecting a model for chats", async t => {
  const home = await profile(t);
  const { providerCatalog, providerModels } = await import("./src/harness/omp/models/connections");
  const { ompChatRequest } = await import("./src/chat/session");
  await writeFile(join(home, "omp"), `#!/usr/bin/env node
const fs = require("node:fs"), log = __dirname + "/calls", record = __dirname + "/saved";
if (process.env.OMP_PROFILE !== "ryoni") process.exit(2);
const args = process.argv.slice(2);
fs.appendFileSync(log, args.join(" ")+"\\n");
if (args[0] === "auth") {
  const data = JSON.parse(fs.readFileSync(0, "utf8"));
  if (data.credentials[0].credential.key === "fixture-key") fs.writeFileSync(record, "yes");
  process.exit(0);
}
const ready = fs.existsSync(record);
if (!ready && !args.includes("--model")) {
  console.error("No default model selected. Use /login, set an API key environment variable, or select a local model with /model or --model.");
  process.exit(1);
}
if (!args.includes("--no-session")) process.exit(2);
const provider = "ollama-cloud";
const providers = [{ id: provider, name: "Ollama Cloud", available: true, authenticated: ready }];
const models = ready ? [{ id: "example", provider }] : [];
const accounts = ready ? [{ type: "api_key", credentialId: 1, active: true }] : [];
console.log(JSON.stringify({type:"ready"}));
require("node:readline").createInterface({input:process.stdin}).on("line", line => {
  const {id,type} = JSON.parse(line);
  const data = { get_login_providers: { providers }, get_available_models: { models }, get_model_picker: { rows: models }, get_logout_accounts: { accounts } }[type];
  console.log(JSON.stringify({ type: "response", id, success: !!data, data }));
});`, { mode: 0o755 });
  const [providers, login] = await Promise.all([providerCatalog(), ompAuth(home, { op: "omp-auth-catalog" })]);
  assert.deepEqual(providers.map(p => [p.id, p.connected]), [["ollama-cloud", false]]);
  assert.equal(login.ompAuthMethods?.find(m => m.id === "ollama-cloud")?.kind, "key");
  assert.deepEqual((await ompChatRequest({ op: "omp-model-picker", query: "" })).ompModelPicker?.rows, []);
  await assert.rejects(openOmp(home, [], "interactive"));
  const connect = (apiKey: string) => ompAuth(home, { op: "omp-auth-key", providerId: "ollama-cloud", apiKey });
  await assert.rejects(connect("silently-ignored-key"), /verify|confirm/);
  assert.ok((await connect("fixture-key")).ompAuthNotice);
  assert.equal((await providerCatalog())[0].modelCount, 1);
  assert.deepEqual(await providerModels("ollama-cloud"), [{ id: "example", name: "example" }]);
  const calls = await readFile(join(home, "calls"), "utf8");
  assert.doesNotMatch(calls, /fixture-key|silently-ignored-key/);
  assert.doesNotMatch(calls.trim().split("\n").at(-1)!, /--model/);
  await writeFile(join(home, "omp"), '#!/bin/sh\necho "unexpected error" >&2\nexit 1\n');
  await assert.rejects(providerCatalog(), /closed the connection/);
});

test("importing from terminal OMP adds what Ryoni lacks and never replaces a login it has", async t => {
  const home = await profile(t);
  const terminal = join(home, "terminal"), own = join(home, "own");
  await mkdir(terminal); await mkdir(own);
  await writeFile(join(home, "omp"), `#!${process.execPath}
const fs = require("node:fs");
const dir = __dirname + (process.env.OMP_PROFILE ? "/own" : "/terminal"), store = dir + "/logins";
const args = process.argv.slice(2).join(" ");
fs.appendFileSync(__dirname + "/calls", args + "\\n");
const read = () => fs.existsSync(store) ? JSON.parse(fs.readFileSync(store, "utf8")) : [];
if (args === "config path") console.log(dir);
else if (args === "auth export") console.log(JSON.stringify({ version: 1, credentials: read() }));
else if (args === "auth import -") fs.writeFileSync(store, JSON.stringify([...read(), ...JSON.parse(fs.readFileSync(0, "utf8")).credentials]));
else process.exit(2);`, { mode: 0o755 });
  const login = (provider: string, refresh: string) => ({ provider, credential: { type: "oauth", refresh } });
  await writeFile(join(terminal, "logins"), JSON.stringify([login("kimi-code", "fixture-kimi"), login("anthropic", "fixture-old")]));
  await writeFile(join(own, "logins"), JSON.stringify([login("anthropic", "fixture-new")]));
  await writeFile(join(terminal, "kimi-device-id"), "device");
  await writeFile(join(terminal, "models.yml"), "providers:\n  one: &g\n    baseUrl: http://one\n  twin: *g\n  mine:\n    baseUrl: http://terminal\n");
  await writeFile(join(own, "models.yml"), "# kept\nproviders:\n  mine:\n    baseUrl: http://ryoni\n");
  const before = await readFile(join(terminal, "logins"), "utf8");

  assert.match((await ompAuth(home, { op: "omp-auth-import" })).ompAuthNotice!, /Imported 3 providers/);
  const models = await readFile(join(own, "models.yml"), "utf8");
  assert.match(models, /# kept/);
  assert.match(models, /http:\/\/ryoni/);
  assert.doesNotMatch(models, /http:\/\/terminal/);
  assert.equal(models.match(/http:\/\/one/g)?.length, 2);
  assert.deepEqual(JSON.parse(await readFile(join(own, "logins"), "utf8")), [login("anthropic", "fixture-new"), login("kimi-code", "fixture-kimi")]);
  assert.equal(await readFile(join(own, "kimi-device-id"), "utf8"), "device");

  assert.match((await ompAuth(home, { op: "omp-auth-import" })).ompAuthNotice!, /already has everything/);
  assert.equal(await readFile(join(terminal, "logins"), "utf8"), before);
  assert.doesNotMatch(await readFile(join(home, "calls"), "utf8"), /fixture-/);
  delete process.env.OMP_PROFILE;
  await assert.rejects(ompAuth(home, { op: "omp-auth-import" }), /same OMP profile/);
});
