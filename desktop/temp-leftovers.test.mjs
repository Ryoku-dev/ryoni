// The pool and sign-in suites write fake keys under tmpdir(); they used to leave them in TMPDIR
// after every run. Run both against an empty TMPDIR and require it to stay free of their folders.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("the pool and sign-in suites leave no key files in TMPDIR", () => {
  const outer = mkdtempSync(join(tmpdir(), "rt-"));
  try {
    for (const suite of ["test:pool", "test:signin"])
      execFileSync("npm", ["run", "--silent", suite], { cwd: fileURLToPath(new URL(".", import.meta.url)), env: { ...process.env, TMPDIR: outer }, stdio: "ignore" });
    assert.deepEqual(readdirSync(outer).filter(name => /^ryoni-(pool|signin)-/.test(name)), []);
  } finally { rmSync(outer, { recursive: true, force: true }); }
});

// The engine copies the sign-ins in ~/.pi into its own home, so a suite once ran with the developer's real accounts.
test("a suite sees nothing in the home of whoever runs it", () => {
  const seen = execFileSync("sh", ["./test-home.sh", process.execPath, "-p", "const h = os.homedir(); [h, fs.readdirSync(h).length].join()"],
    { cwd: fileURLToPath(new URL(".", import.meta.url)), encoding: "utf8" }).trim().split(",");
  assert.notEqual(seen[0], homedir());
  assert.equal(seen[1], "0");
});
