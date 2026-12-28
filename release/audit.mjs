import { readFileSync, readdirSync, lstatSync, readlinkSync } from "node:fs";
import { join, relative } from "node:path";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
const root = process.argv[2];
const skills = [];
function scan(dir) {
  for (const item of readdirSync(dir)) {
    const file = join(dir, item);
    const path = relative(root, file);
    const stat = lstatSync(file);
    // The SDKs contain source modules called sessions. Keep auditing every file inside.
    if (/^node_modules$/i.test(item)) assert(/^engine\/node_modules(\/|$)/.test(path) && stat.isDirectory(), path);
    if (/^sessions$/i.test(item)) assert(/^engine\/node_modules\/(openai\/resources\/beta\/agents|@anthropic-ai\/sdk\/(lib|resources\/beta))\/sessions$/.test(path) && stat.isDirectory(), path);
    assert(!/^(\.omp|\.env.*|\.git|memories|workspace\.json|auth\.json|providers\.json|.*\.(pem|key|sqlite|db|log|jsonl|map))$/i.test(item), path);
    if (stat.isDirectory()) scan(file);
    else if (stat.isSymbolicLink()) {
      assert.equal(path, "runtime/prowl-agent");
      assert.equal(readlinkSync(file), "prowl");
    } else {
      assert(stat.isFile(), path);
      if (item === "SKILL.md") skills.push(path);
      if (!/^(desktop\/(dist|dist-electron)|engine\/(dist|node_modules|skills-native)|skills)\//.test(path) || !/\.(m?js|cjs|md|json|html|css)$/.test(item)) continue;
      const source = readFileSync(file, "utf8");
      assert(!/\/home\/[A-Za-z0-9_.-]+\/(?:Work|\.omp|\.config|\.local)\/|-----BEGIN [A-Z ]*PRIVATE KEY-----|gh[pousr]_[A-Za-z0-9]{32,}|sk-(?:proj-)?[A-Za-z0-9_-]{40,}/.test(source), path);
    }
  }
}
scan(root);
const starters = readFileSync(join(root, "skills/preset"), "utf8").trim().split("\n").flatMap(line => line.split(" ").slice(1));
const native = readFileSync(join(root, "engine/skills-native/preset"), "utf8").trim().split("\n");
assert.deepEqual(skills.sort(), [
  ...starters.map(name => `skills/${name}/SKILL.md`),
  ...native.map(name => `engine/skills-native/${name}/SKILL.md`),
].sort());
assert.deepEqual(readFileSync(join(root, "engine/skills-native/ponytail/SKILL.md")), readFileSync(join(root, "skills/ponytail/SKILL.md")));
for (const name of ["ponytail.txt", "superpowers-MIT.txt", "wayfinder-MIT.txt"]) {
  const notice = readFileSync(join(root, "engine", name), "utf8");
  assert.match(notice, /MIT License/);
  assert.equal(notice, readFileSync(join(root, "desktop/licenses", name), "utf8"));
}
assert.equal(createHash("sha256").update(readFileSync(join(root, "skills/ponytail/SKILL.md"))).digest("hex"),
  "9badd22a32e19cb884e46dfa8d3aae82bb81dfa5484105b8b4f0262df823a509");
for (const file of ["runtime/rtk", "runtime/oni-vision", "desktop/licenses/oni-vision-LICENSES.txt", "oni-helper/bin/oni-helper", "oni-helper/packaging/setup.py", "release/install.sh", "desktop/licenses/rtk.txt", "desktop/licenses/ponytail.txt",
  "engine/dist/ssh-runtime.gz", "engine/node_modules/@earendil-works/pi-coding-agent/dist/index.js", "desktop/licenses/pi-MIT.txt"]) {
  assert(lstatSync(join(root, file)).size > 0, file);
}
// Older Hub updaters handle every file by itself (release/smoke-arch.sh). The Hub package is this bundle
// without engine/node_modules, plus one checksum: count here, before the Arch container.
const files = readdirSync(root, { recursive: true, withFileTypes: true })
  .filter(entry => !entry.isDirectory() && !join(entry.parentPath, entry.name).startsWith(join(root, "engine/node_modules") + "/")).length + 1;
assert(files < 600, `The Hub package would hold ${files} files, and older Ryoku Hub updaters take under 600.`);
console.log("Release data audit passed.");
