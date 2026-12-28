import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { rewriteShell, rtkEnabled, setRtkPreference } from "./src/harness/ryoni/tooling";
import { rememberSecret } from "./src/secret-mask";
import { prowlTool } from "./src/prowl";

const runtime = join(import.meta.dirname, "../../out/runtime");

async function project(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "ryoni-tools-"));
  const cwd = join(home, "project");
  const saved = { ...process.env };
  t.after(async () => {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    await rm(home, { recursive: true, force: true });
  });
  Object.assign(process.env, { HOME: home, PATH: [home, runtime, "/usr/bin", "/bin"].join(":"),
    PROWL_BRAIN_HOME: join(home, "brain"), RTK_DB_PATH: join(home, "history.db"),
    RTK_TELEMETRY_DISABLED: "1", RTK_RECALL: "0", RTK_TEE: "0", RYONI_RTK: join(runtime, "rtk") });
  await mkdir(cwd);
  return { home, cwd };
}

test("agent Prowl queries stay read-only, bounded and free of engine credentials", async t => {
  const { home, cwd } = await project(t);
  process.env.OPENAI_API_KEY = "fixture-only";
  process.env.RYONI_TOOLS_TOKEN = "fixture-engine";
  await writeFile(join(home, "prowl"), `#!/bin/sh
printf '%s\\n' "$OPENAI_API_KEY" "$RYONI_TOOLS_TOKEN" "$PROWL_BRAIN_HOME" "$@"
printf '%09000d' 0
`, { mode: 0o700 });
  let enabled = true;
  const tool = prowlTool(() => cwd, () => enabled);
  const run = (action: string) => tool.run({ action, query: "--root /; touch injected" }, t.signal);
  await assert.rejects(run("init"), /read-only/);
  await assert.rejects(run("overview"), /read-only/);
  const output = String(await run("search"));
  assert.doesNotMatch(output, /fixture-/);
  assert.ok(output.startsWith(process.env.PROWL_BRAIN_HOME!));
  assert.ok(output.includes("--\n--root /; touch injected\n"));
  assert.ok(output.length < 8300 && output.endsWith("[Output shortened. Narrow the query.]"));
  assert.ok(!existsSync(join(cwd, "injected")));
  enabled = false;
  await assert.rejects(run("search"), /disabled/);
});

test("bundled Prowl searches the project without adding an index to it", { skip: !existsSync(join(runtime, "prowl")) }, async t => {
  const { cwd } = await project(t);
  execFileSync("git", ["init", "-q"], { cwd });
  await writeFile(join(cwd, "go.mod"), "module example.org/fixture\n");
  await writeFile(join(cwd, "main.go"), "package main\nfunc Greeting() string { return \"Hello\" }\nfunc main() { Greeting() }\n");
  const tool = prowlTool(() => cwd, () => true);
  for (const action of ["search", "def", "references", "impact"]) {
    const output = await tool.run({ action, query: action === "impact" ? "main.go" : "Greeting" }, t.signal);
    assert.match(String(output), /main\.go/);
  }
  assert.ok(!existsSync(join(cwd, ".prowl")));
});

function rewrite(command: string) {
  const args = { command };
  rewriteShell(args);
  return args.command;
}

test("RTK leaves exact formats, scripts and opted-out or missing installations alone", async t => {
  const { home } = await project(t);
  const path = process.env.RYONI_RTK = join(home, "user's rtk");
  await writeFile(path, "#!/bin/sh\nprintf '%s ' \"$@\"\n", { mode: 0o700 });
  assert.ok(rtkEnabled());
  assert.equal(execFileSync("/bin/bash", ["-c", rewrite("git status")], { encoding: "utf8" }), "git status ");
  assert.match(rewrite("npm run test:unit --prefix desktop"), / test -- npm run test:unit --prefix desktop$/);
  rememberSecret("fixture-private-value");
  for (const raw of ["git status --porcelain", "git diff", "git diff --check", "git commit", "rtk git status", "command git status",
    "git status | head", "git status && npm test", "node --test > log", "npm test; x", "npm test $(x)", "npm test\nx", "npm test --reporter=json",
    "cargo test -- --format json", "node --test --test-reporter tap", "npm test fixture-private-value"]) {
    assert.equal(rewrite(raw), raw);
  }
  setRtkPreference(() => false);
  t.after(() => setRtkPreference(() => true));
  assert.equal(rewrite("git status"), "git status");
  setRtkPreference(() => true);
  process.env.RTK_DISABLED = "1";
  assert.equal(rewrite("git status"), "git status");
  delete process.env.RTK_DISABLED;
  await rm(path);
  assert.equal(rewrite("git status"), "git status");
});

test("bundled RTK compacts Git and preserves a failed test's exit status", { skip: !existsSync(join(runtime, "rtk")) }, async t => {
  const { cwd } = await project(t);
  execFileSync("git", ["init", "-q"], { cwd });
  await writeFile(join(cwd, "sample.txt"), "sample\n");
  await writeFile(join(cwd, "sample.test.cjs"), "process.exit(1)\n");
  const run = (command: string) => execFileSync("/bin/bash", ["-c", rewrite(command)], { cwd, encoding: "utf8", env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
  assert.match(run("git status"), /sample\.txt/);
  assert.throws(() => run("node --test sample.test.cjs"), { status: 1 });
  const gain = execFileSync(join(runtime, "rtk"), ["gain", "--format", "json"], { cwd, encoding: "utf8" });
  assert.equal(JSON.parse(gain).summary.total_commands, 2);
});
