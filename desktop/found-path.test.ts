// A code block with one file path in it gets Show in Files and Open; other code does not.
import { strict as assert } from "node:assert";
import test from "node:test";
import { codeFileName, foundPath } from "./src/lib/found-path";

test("one file path is a found path", () => {
  assert.equal(foundPath("/var/tmp/p/scratch-scripts/scripts/inside.sh\n"), "/var/tmp/p/scratch-scripts/scripts/inside.sh");
  assert.equal(foundPath("src/lib/notes.md"), "src/lib/notes.md");
  assert.equal(foundPath("./scripts/digest-check.sh"), "./scripts/digest-check.sh");
  assert.equal(foundPath("README.md"), "README.md");
  assert.equal(foundPath("weekly-menu.html"), "weekly-menu.html");
});

test("code, commands, URLs and folders are not", () => {
  for (const text of ["npm run test", "const a = b / c;", "https://example.com/a.html", "/var/tmp/folder", "two/lines.sh\nand more", "a b/c.txt", "Math.floor", "console.log(x)", "process.env.HOME", "array.map", ""]) {
    assert.equal(foundPath(text), undefined, text);
  }
});

test("a saved code block is named after its language", () => {
  for (const [language, name] of [["python", "code.py"], ["TypeScript", "code.ts"], ["html", "code.html"], ["bash", "code.sh"], ["c++", "code.cpp"], ["dockerfile", "Dockerfile"],
    ["qml", "code.qml"], [undefined, "code.txt"], ["", "code.txt"], ["../../etc", "code.txt"], ["a very long language name", "code.txt"]] as const) {
    assert.equal(codeFileName(language), name, String(language));
  }
});
