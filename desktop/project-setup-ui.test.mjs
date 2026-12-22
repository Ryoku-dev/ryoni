// Run with node --test project-setup-ui.test.mjs. Reads the source: no display needed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const source = readFileSync(new URL("./src/components/projects/project-setup.tsx", import.meta.url), "utf8");

test("Create project with no parent folder says what is missing", () => {
  assert.match(source, /Choose a parent folder first\./);
  assert.doesNotMatch(source, /disabled=\{busy \|\| !folder/, "the button is not left silently dead");
});
