// Round 13 polish in the app: plain words for a missing OMP, provider names, bot chips and run rows.
import { strict as assert } from "node:assert";
import test from "node:test";
import { providerName } from "./src/model";
import { poolMemberLine } from "./src/lib/pool-line";
import { connectionNames, harnessMissing, modelHarness } from "./src/harness/harness-api";

test("a missing OMP is told apart from a harness list that has not loaded yet", () => {
  assert.equal(harnessMissing([], "omp"), false, "unknown is not missing");
  assert.equal(harnessMissing([{ id: "omp", installed: false }], "omp"), true);
  assert.equal(harnessMissing([{ id: "omp", installed: true }, { id: "pi", installed: false }], "omp"), false);
});

test("a connected custom server reads as its name, and a long list says how many more", () => {
  assert.equal(providerName("custom.free.ai"), "free.ai");
  assert.equal(providerName("openai-codex"), "OpenAI Codex");
  assert.equal(connectionNames(["custom.free.ai"]), "free.ai");
  assert.equal(connectionNames(["pool", "ember"]), "Ryoni, Ryoku Ember");
  assert.equal(connectionNames(["pool", "custom.free.ai", "cohere", "groq", "openai"]), "Ryoni, free.ai +3");
});

test("a resting provider gets one plain line, and the 300 character error stays for the details", () => {
  const cohere = "trial key rate limit exceeded, 1000 API calls / month. You can continue to use the Trial key for free or upgrade to a Production key with higher rate limits at https://dashboard.cohere.com/api-keys. Contact us if you have any questions at support@cohere.com or on Discord";
  const line = poolMemberLine("Cohere", { state: "cooling", until: Date.now() + 12 * 60_000, reason: cohere });
  assert.equal(line, "Cohere rests: trial key limit reached · back in 12m");
  assert.ok(line.length < 70);
  assert.equal(poolMemberLine("Groq", { state: "cooling", reason: "Rate limit reached for model llama" }), "Groq rests: rate limit reached");
  assert.equal(poolMemberLine("Groq", { state: "cooling" }), "Groq rests: busy");
  assert.equal(poolMemberLine("Groq", { state: "rejected", reason: "Invalid API key. Please check the dashboard for a new one." }), "Groq refused its key");
});

test("Ryoni Auto saved without a harness still wears Ryoni's mark, not OMP's", () => {
  assert.equal(modelHarness({ provider: "pool", id: "auto" }), "ryoni");
  assert.equal(modelHarness({ harness: "omp", provider: "pool" }), "omp", "a named harness wins");
  assert.equal(modelHarness({ provider: "anthropic" }), "omp");
  assert.equal(modelHarness(undefined), "omp");
});
