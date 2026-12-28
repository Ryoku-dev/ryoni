import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// The desktop vendors this tree under apps/ryoni and its pre-push hook runs
// ShellCheck from the desktop root with these flags. A repo-relative source=
// path only resolves from this repo's root, so check both layouts.
const root = new URL("..", import.meta.url).pathname;
const scripts = ["bin/ryoku-ryoni", "bin/ryoku-ryoni-engine", "bin/runtime.sh"];
const flags = ["-x", "-s", "bash", "--severity=warning"];
const missing = spawnSync("shellcheck", ["--version"]).error !== undefined;

function shellcheck(cwd, prefix) {
  const run = spawnSync("shellcheck", [...flags, ...scripts.map((s) => prefix + s)], { cwd, encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
}

test("launchers pass ShellCheck from this repo's root", { skip: missing }, () => shellcheck(root, ""));

test("launchers pass ShellCheck inside the desktop at apps/ryoni", { skip: missing }, () => {
  const parent = mkdtempSync(join(tmpdir(), "ryoni-desktop-"));
  try {
    cpSync(join(root, "bin"), join(parent, "apps/ryoni/bin"), { recursive: true });
    shellcheck(parent, "apps/ryoni/");
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("the app launcher hands vision arguments straight to the app", () => {
  const bundle = mkdtempSync(join(tmpdir(), "ryoni-bundle-"));
  try {
    cpSync(join(root, "bin"), join(bundle, "bin"), { recursive: true });
    mkdirSync(join(bundle, "electron"));
    writeFileSync(join(bundle, "electron/electron"), '#!/bin/sh\nfor a in "$@"; do echo "ARG $a"; done\n', { mode: 0o755 });
    const sent = (arg) => {
      const run = spawnSync(join(bundle, "bin/ryoku-ryoni"), [arg], {
        encoding: "utf8",
        env: { HOME: bundle, OMP_PROFILE: "launcher-test", PATH: process.env.PATH },
      });
      assert.equal(run.status, 0, run.stderr);
      return run.stdout.trim().split("\n");
    };
    // a command or a link to the vision page must reach the app as it stands, never as a bot name
    for (const arg of ["--oni-vision", "--oni-vision-stop", "ryoni://vision"]) {
      assert.deepEqual(sent(arg), [`ARG ${join(bundle, "desktop")}`, `ARG ${arg}`], `${arg} reaches the app`);
    }
    // the talk key: a tap talks, a held key also says when it was let go, and its repeats do nothing
    mkdirSync(join(bundle, "runtime"));
    const talk = held => {
      writeFileSync(join(bundle, "runtime/oni-vision"), `#!/bin/sh\n${held}\n`, { mode: 0o755 });
      return sent("--oni-vision-talk").filter(line => line.startsWith("ARG --"));
    };
    assert.deepEqual(talk("sleep .3; exit 1"), ["ARG --oni-vision-talk"], "a tap");
    assert.deepEqual(talk(`sleep .3; for i in 1 2 3; do XDG_RUNTIME_DIR= "${join(bundle, "bin/ryoku-ryoni")}" --oni-vision-talk; done`),
      ["ARG --oni-vision-talk", "ARG --oni-vision-talked"], "held, with three repeats");
    writeFileSync(join(bundle, "runtime/oni-vision"), `#!/bin/sh\nXDG_RUNTIME_DIR= "${join(bundle, "bin/ryoku-ryoni")}" --oni-vision-live\n`, { mode: 0o755 });
    assert.deepEqual(sent("--oni-vision-live").filter(line => line.startsWith("ARG --")), ["ARG --oni-vision-live"], "a held Live key turns it on once");
    assert.deepEqual(sent("mybot"), [`ARG ${join(bundle, "desktop")}`, "ARG --bot=mybot", "ARG --thread="], "an ordinary bot keeps the old form");
  } finally {
    rmSync(bundle, { recursive: true, force: true });
  }
});
