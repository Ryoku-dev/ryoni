// Round 13 polish in the app: plain words for a missing OMP, provider names, bot chips and run rows.
import { strict as assert } from "node:assert";
import test from "node:test";
import { harnessMissing } from "./src/harness/harness-api";

test("a missing OMP is told apart from a harness list that has not loaded yet", () => {
  assert.equal(harnessMissing([], "omp"), false, "unknown is not missing");
  assert.equal(harnessMissing([{ id: "omp", installed: false }], "omp"), true);
  assert.equal(harnessMissing([{ id: "omp", installed: true }, { id: "pi", installed: false }], "omp"), false);
});
