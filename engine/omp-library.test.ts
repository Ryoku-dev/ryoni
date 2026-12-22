import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("the library reports a missing omp binary as a state, and keeps other failures as errors", async () => {
  const empty = mkdtempSync(join(tmpdir(), "ryoni-nopath-"));
  const { ompLibrary } = await import("./src/harness/omp/library/library");
  const was = process.env.PATH;
  process.env.PATH = empty;
  try {
    assert.deepEqual(await ompLibrary({ op: "omp-library", kind: "skills" }), { ompMissing: true });
    await assert.rejects(ompLibrary({ op: "omp-library", kind: "skills", cwd: "relative" }), /existing OMP project/u, "other failures still throw");
  } finally { process.env.PATH = was; }
});
