import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { promisify } from "node:util";

const root = await mkdtemp(join(tmpdir(), "ryoni-start-test-"));
after(() => rm(root, { recursive: true, force: true }));
createRequire(new URL("../desktop/package.json", import.meta.url))("esbuild").buildSync({
  entryPoints: [join(import.meta.dirname, "src/cli.ts")], outfile: join(root, "cli.mjs"), bundle: true, platform: "node", format: "esm",
  loader: { ".svg": "text" }, nodePaths: [join(import.meta.dirname, "../desktop/node_modules")],
  banner: { js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);" },
});
// a stand-in engine: answers on the socket the CLI looks for
await writeFile(join(root, "server.mjs"), `
  import { readFileSync, writeFileSync } from "node:fs";
  import { createServer } from "node:http";
  if (process.env.TEST_CGROUP) writeFileSync(process.env.TEST_CGROUP, readFileSync("/proc/self/cgroup"));
  createServer((req, res) => { req.resume(); req.on("end", () => res.end("{}")); }).listen(process.env.TEST_SOCKET);
  setTimeout(() => process.exit(0), 10_000);`);

test("a request right after the engine steps aside still starts the new one", async () => {
  const home = join(root, "home");
  const run = join(home, "ryoni-" + createHash("sha256").update(home).digest("hex").slice(0, 14));
  await mkdir(run, { recursive: true });
  // the old engine still holds the start lock for a moment after its socket is gone
  const old = spawn("flock", [join(run, "start.lock"), "sleep", "1.5"], { stdio: "ignore" });
  await new Promise(resolve => setTimeout(resolve, 200));
  const env = { PATH: process.env.PATH, HOME: home, RYONI_ENGINE_HOME: home, TEST_SOCKET: join(run, "engine.sock") };
  const output = await new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [join(root, "cli.mjs"), "rpc"], { env, timeout: 15_000 }, (error, stdout) => error ? reject(error) : resolve(stdout));
    child.stdin.end(JSON.stringify({ op: "get" }));
  });
  old.kill();
  assert.equal(output, "{}");
});

// the test home hides the session bus, so ask for the account's own
const userManager = { ...process.env, XDG_RUNTIME_DIR: `/run/user/${process.getuid()}` };
const managed = await promisify(execFile)("systemctl", ["--user", "show-environment"], { env: userManager }).then(() => true, () => false);

test("an engine started from a user service runs outside that service", { skip: !managed && "no systemd user manager" }, async () => {
  const home = join(root, "service-home");
  const run = join(home, "ryoni-" + createHash("sha256").update(home).digest("hex").slice(0, 14));
  const cgroup = join(root, "cgroup");
  const unit = `ryoni-start-test-${process.pid}.service`;
  await mkdir(run, { recursive: true });
  const env = { PATH: process.env.PATH, HOME: home, RYONI_ENGINE_HOME: home, TEST_SOCKET: join(run, "engine.sock"), TEST_CGROUP: cgroup };
  await promisify(execFile)("systemd-run", ["--user", "--wait", "--collect", "--quiet", `--unit=${unit}`,
    ...Object.entries(env).map(([name, value]) => `--setenv=${name}=${value}`), process.execPath, join(root, "cli.mjs"), "ensure"], { env: userManager, timeout: 15_000 });
  const placed = await readFile(cgroup, "utf8");
  assert.ok(!placed.includes(unit), placed);
  assert.match(placed, /\.scope\s*$/);
});
