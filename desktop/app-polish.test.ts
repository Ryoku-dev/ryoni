// Round 13 polish in the app: plain words for a missing OMP, provider names, bot chips and run rows.
import { strict as assert } from "node:assert";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RoutineAgenda } from "./src/components/routine-agenda";
import { resultChoices, runResultLine } from "./src/lib/routine-results";
import type { Run, Thread } from "./src/model";
import { providerName } from "./src/model";
import { poolMemberLine } from "./src/lib/pool-line";
import { harnessMissing, modelHarness } from "./src/harness/harness-api";
import { connectionNames } from "./src/harness/connection-names";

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
  assert.equal(poolMemberLine("Kilo", { state: "cooling", reason: "Free request limit reached. Sign up for more, no credit card required." }), "Kilo rests: rate limit reached");
  assert.equal(poolMemberLine("Kilo", { state: "cooling", reason: "Sign up to go on. No credit card required." }), "Kilo rests: busy");
  assert.equal(poolMemberLine("Groq", { state: "cooling", reason: "Your credit balance is too low" }), "Groq rests: out of credit");
  assert.equal(poolMemberLine("Groq", { state: "rejected", reason: "Invalid API key. Please check the dashboard for a new one." }), "Groq refused its key");
});

test("Ryoni Auto saved without a harness still wears Ryoni's mark, not OMP's", () => {
  assert.equal(modelHarness({ provider: "pool", id: "auto" }), "ryoni");
  assert.equal(modelHarness({ harness: "omp", provider: "pool" }), "omp", "a named harness wins");
  assert.equal(modelHarness({ provider: "anthropic" }), "omp");
  assert.equal(modelHarness(undefined), "omp");
});

test("the Results choices say what each does, in plain words", () => {
  assert.deepEqual(resultChoices.map(choice => choice.label), ["One chat for all runs", "A new chat each run", "Inbox, a new chat each run"]);
  assert.deepEqual(resultChoices.map(choice => choice.value), ["thread", "new", "inbox"]);
});

test("a recent run shows Done or Failed and the first line of what came back", () => {
  const threads = [{ id: "t1", messages: [
    { id: "u1", role: "user", text: "Check the build" },
    { id: "a", role: "bot", text: "## Build is green\n\nAll 42 checks passed." },
  ] }, { id: "t2", messages: [{ id: "u2", role: "user", text: "Backup" }, { id: "b", role: "event", failed: true, text: "The backup folder is full.\nFree some space." }] },
  { id: "t3", messages: [{ role: "user", text: "Nothing yet" }] }] as unknown as Thread[];
  const run = (id: string, threadId: string, failed?: boolean) => ({ id, botId: "b", taskId: "k", threadId, at: Date.now(), failed }) as Run;
  assert.equal(runResultLine(run("a", "t1"), threads), "Build is green");
  assert.equal(runResultLine(run("b", "t2", true), threads), "The backup folder is full.");
  assert.equal(runResultLine(run("c", "t3"), threads), "");
  assert.equal(runResultLine(run("d", "missing"), threads), "");
  // "One chat for all runs": each run reads its own reply, and a failure never borrows an earlier success.
  const shared = [{ id: "t4", messages: [
    { id: "u4", role: "user", text: "Check the build" }, { id: "r1", role: "bot", text: "Monday is green" },
    { id: "r2", role: "event", failed: true, text: "Tuesday failed to start" }, { id: "r3", role: "bot", text: "Wednesday is green" },
  ] }] as unknown as Thread[];
  assert.equal(runResultLine(run("r1", "t4"), shared), "Monday is green");
  assert.equal(runResultLine(run("r2", "t4", true), shared), "Tuesday failed to start");
  assert.equal(runResultLine(run("r3", "t4"), shared), "Wednesday is green");
  assert.equal(runResultLine(run("r9", "t4"), shared), "");
  const html = renderToStaticMarkup(createElement(RoutineAgenda, { entries: [], dayEntries: [], selected: new Date(), today: new Date(), view: "Upcoming",
    changeView() {}, chooseDay() {}, timerPending: false, actions: {} as never,
    recent: [{ run: run("a", "t1"), botName: "Scout", title: "Nightly build", result: "Build is green" }, { run: run("b", "t2", true), botName: "Scout", title: "Backup", result: "The backup folder is full." }] }));
  assert.match(html, /Scout · Build is green/);
  assert.match(html, />Done</);
  assert.match(html, /Scout · The backup folder is full\./);
  assert.match(html, />Failed</);
});

test("a preview drops the marks and keeps what was written, and a command is shown as it will run", async () => {
  const { askedFor, plain } = await import("./src/lib/task-view");
  assert.equal(plain("## Done\n**Moved** _it_ to my_file_name.py, 2 * 3 > 5"), "Done Moved it to my_file_name.py, 2 * 3 > 5");
  assert.equal(plain("Changed __init__.py, **/*.ts and **src/**/*.tsx**. **Done.** _Now_ rest"), "Changed __init__.py, **/*.ts and src/**/*.tsx. Done. Now rest");
  const began = performance.now();
  plain("a *b _c ".repeat(8_000));
  assert.ok(performance.now() - began < 2_000, "a long line of lone marks is read at once");
  assert.equal(plain("> quoted\n* one\n* `ryoni_ask_owner` *.tmp"), "quoted one ryoni_ask_owner *.tmp");
  assert.equal(askedFor({ detail: "Allow tool: bash\nCommand: rm -rf build/*_old > /dev/null", target: "x" } as never), "rm -rf build/*_old > /dev/null");
});
