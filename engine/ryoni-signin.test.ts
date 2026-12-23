import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { fileCredentials } from "./src/harness/ryoni/signin-store";
import { deviceId, importPiSignIns, signInCode, signInStatus, startSignIn } from "./src/harness/ryoni/signin";

// The folders hold fake sign-ins; remove them all when the file ends.
const made: string[] = [];
const temp = async () => { const dir = await mkdtemp(join(tmpdir(), "ryoni-signin-")); made.push(dir); return dir; };
after(() => Promise.all(made.map(dir => rm(dir, { recursive: true, force: true }))));

test("Ryoni keeps its sign-ins in its own private file", async () => {
  const file = join(await temp(), "credentials.json");
  const store = fileCredentials(file);
  await Promise.all([
    store.modify("anthropic", async () => ({ type: "oauth", access: "a", refresh: "r", expires: 1 }) as any),
    store.modify("openai", async () => ({ type: "oauth", access: "b", refresh: "s", expires: 2 }) as any),
  ]);
  assert.deepEqual((await store.list()).map(c => c.providerId).sort(), ["anthropic", "openai"]);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  await store.delete("openai");
  assert.deepEqual(Object.keys(JSON.parse(await readFile(file, "utf8"))), ["anthropic"]);
});

test("signing in opens the browser and takes a pasted code when it cannot call back", async () => {
  const opened: string[] = [];
  const saved: string[] = [];
  const models = {
    login: async (provider: string, _type: string, interaction: any, options: any) => {
      const method = await interaction.prompt({ type: "select", options: [{ id: "browser", label: "Browser login" }, { id: "copy", label: "Copy code" }] });
      assert.equal(method, "browser");
      assert.equal(options.agentName, "Ryoni");
      interaction.notify({ type: "auth_url", url: "https://claude.ai/oauth/authorize?x=1" });
      const code = await interaction.prompt({ type: "manual_code", message: "Paste the code", signal: interaction.signal });
      assert.equal(code, "abc#state");
      saved.push(provider);
      return { type: "oauth" };
    },
  };
  const started = await startSignIn("anthropic", async () => models as any, url => { opened.push(url); }, { agentName: "Ryoni" });
  assert.deepEqual(started, { provider: "anthropic", state: "waiting", url: "https://claude.ai/oauth/authorize?x=1", needsCode: true });
  assert.deepEqual(opened, ["https://claude.ai/oauth/authorize?x=1"]);
  signInCode("anthropic", "abc#state");
  for (let i = 0; i < 50 && signInStatus("anthropic").state === "waiting"; i++) await new Promise(r => setTimeout(r, 5));
  assert.equal(signInStatus("anthropic").state, "done");
  assert.deepEqual(saved, ["anthropic"]);
  assert.throws(() => signInCode("openai", "x"), /No sign-in/);
});

test("GitHub Copilot signs in with a device code and no enterprise question", async () => {
  const opened: string[] = [];
  let finish = () => {};
  const models = {
    login: async (_provider: string, _type: string, interaction: any) => {
      assert.equal(await interaction.prompt({ type: "text", message: "GitHub Enterprise URL/domain (blank for github.com)" }), "");
      interaction.notify({ type: "device_code", userCode: "ABCD-1234", verificationUri: "https://github.com/login/device" });
      await new Promise<void>(resolve => { finish = resolve; });
      return { type: "oauth" };
    },
  };
  const started = await startSignIn("github-copilot", async () => models as any, url => { opened.push(url); });
  assert.deepEqual(started, { provider: "github-copilot", state: "waiting", url: "https://github.com/login/device", userCode: "ABCD-1234" });
  assert.deepEqual(opened, ["https://github.com/login/device"]);
  finish();
  for (let i = 0; i < 50 && signInStatus("github-copilot").state === "waiting"; i++) await new Promise(r => setTimeout(r, 5));
  assert.equal(signInStatus("github-copilot").state, "done");
});

test("ChatGPT sign-in keeps one device ID for this install", async () => {
  const file = join(await temp(), "device-id");
  const id = deviceId(file);
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.equal(deviceId(file), id);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
});

test("the pi TUI's keys and sign-ins move into Ryoni once", async () => {
  const dir = await temp();
  const pi = join(dir, "pi-auth.json");
  await writeFile(pi, JSON.stringify({
    anthropic: { type: "api_key", key: "sk-ant-test-123" },
    "openai-codex": { type: "oauth", access: "t", refresh: "r", expires: 9, accountId: "acc" },
    "made-up": { type: "api_key", key: "zzzzzzzz" },
  }));
  const keys: Record<string, string> = {};
  const store = fileCredentials(join(dir, "credentials.json"));
  const marker = join(dir, ".pi-imported");
  const first = await importPiSignIns({ from: pi, marker, store, saveKey: (provider, key) => { keys[provider] = key; } });
  assert.deepEqual(first.sort(), ["anthropic", "openai-codex"]);
  assert.deepEqual(keys, { anthropic: "sk-ant-test-123" });
  assert.equal(((await store.read("openai-codex")) as any).accountId, "acc");
  assert.ok(existsSync(marker));
  assert.deepEqual(await importPiSignIns({ from: pi, marker, store, saveKey: () => assert.fail("imported twice") }), []);
});
