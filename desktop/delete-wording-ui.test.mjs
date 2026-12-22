// Run with node --test delete-wording-ui.test.mjs. Reads the source: no display needed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = file => readFileSync(new URL("./src/" + file, import.meta.url), "utf8");
// Things the owner made are deleted. "Remove" stays for taking an entry out of a list.
const deleted = {
  "harness/omp/library.tsx": [">Delete</Button>", "Delete skill"],
  "components/provider-connections.tsx": [">Delete</Button>"],
  "components/cloud-voice-settings.tsx": [">Delete</Button>"],
  "harness/ryoni-connections.tsx": [">Delete</Button>"],
  "harness/custom-providers.tsx": [">Delete</Button>"],
  "components/model-pool.tsx": ["Delete key", '"Delete"'],
  "components/browser-native-settings.tsx": [">Delete</Button>"],
  "components/agent-vault.tsx": ['"Delete " + source.name', "Delete credential"],
  "integrations/ryoku/machine-management.tsx": ["Delete machine", "Delete ${machine.name}?"],
};

for (const [file, labels] of Object.entries(deleted)) test(`${file} says Delete for the owner's own things`, () => {
  const source = read(file);
  for (const label of labels) assert.ok(source.includes(label), label);
  assert.ok(!/>Remove<\/Button>|Remove skill|Remove key|Remove credential|Remove machine/.test(source), "no Remove button left");
});
