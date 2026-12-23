// A routine is one row on the bot's home: its task is not listed a second time.
import "./sidebar-dom-stub";
import { strict as assert } from "node:assert";
import test from "node:test";
import { fromRoutine, nextScheduled, recentRoutineRuns, scheduleEntries, scheduleState } from "./src/components/routine-entries";
import { routineRowWords, routineState, unsavedRoutine, workTasks } from "./src/lib/bot-routines";
import type { Bot, Routine, Run, Task } from "./src/model";

const task = (id: string, title: string) => ({ id, title }) as Task;
const routine = { id: "r1", botId: "b", taskId: "t1", cadence: "Weekly", time: "09:00", day: "Monday", paused: true } as Routine;
const run = (id: string, at: number, extra: Partial<Run> = {}) => ({ id, botId: "b", taskId: "t1", threadId: "th", at, routineId: "r1", ...extra }) as Run;

test("the task behind a routine is not listed under Tasks", () => {
  const tasks = [task("t1", "Monday research digest"), task("t2", "Plain task")];
  assert.deepEqual(workTasks(tasks, [routine]).map(item => item.id), ["t2"]);
  assert.deepEqual(workTasks(tasks, []).map(item => item.id), ["t1", "t2"]);
});

test("the routine row carries its schedule and its newest run", () => {
  assert.match(routineRowWords(routine, []), /^Monday at /);
  assert.doesNotMatch(routineRowWords(routine, []), /last run/);
  const words = routineRowWords(routine, [run("a", 1_000), run("b", 5_000_000, { failed: true }), run("c", 2_000, { routineId: "other" })]);
  assert.match(words, / · last run failed /);
});

test("the editor form counts as unsaved once any field differs from the saved routine", () => {
  assert.equal(unsavedRoutine(routine, { ...routine }), false);
  assert.equal(unsavedRoutine(routine, { ...routine, botId: "other" }), true, "a changed bot");
  assert.equal(unsavedRoutine(routine, { ...routine, time: "10:00" }), true, "a changed time");
  assert.equal(unsavedRoutine(routine, { ...routine, startsOn: "2026-12-30" }), true, "a field the saved routine did not have");
});

test("the routine row still says when its task needs the owner", () => {
  const live = { ...routine, paused: false } as Routine;
  assert.equal(routineState(live, { ...task("t1", "x"), status: "review" } as Task), "Needs you");
  assert.equal(routineState(live, { ...task("t1", "x"), status: "done" } as Task), "");
  assert.equal(routineState(routine, { ...task("t1", "x"), status: "review" } as Task), "Paused");
  assert.equal(routineState({ ...live, completed: true } as Routine, { ...task("t1", "x"), status: "review" } as Task), "Complete");
});

test("a paused bot's routines read Paused and leave the upcoming list", () => {
  const live = { ...routine, paused: false, nextAt: 9_000 } as Routine;
  const entries = (paused: boolean) => scheduleEntries([{ id: "b", paused } as Bot], [task("t1", "Digest")], [live], {});
  assert.equal(scheduleState(entries(false)[0]), "Enabled");
  assert.equal(nextScheduled(entries(false)).length, 1);
  assert.equal(scheduleState(entries(true)[0]), "Paused");
  assert.equal(nextScheduled(entries(true)).length, 0);
});

test("a routine row of a paused bot says Paused, and a live one names its next run", () => {
  const live = { ...routine, paused: false, nextAt: Date.now() + 3_600_000 } as Routine, t = task("t1", "x");
  assert.equal(routineState(live, t, true), "Paused");
  assert.equal(routineState(live, t), "");
  assert.match(routineRowWords(live, []), / · next /);
  assert.doesNotMatch(routineRowWords(live, [], true), /next/, "a paused bot has no next run to promise");
  assert.doesNotMatch(routineRowWords(routine, []), /next/);
});

test("Recent runs shows the newest run of a routine's task, so a good Retry replaces the failure", () => {
  const failed = run("old", 1_000, { failed: true }), retried = run("new", 2_000, { routineId: undefined });
  const other = run("o", 1_500, { taskId: "t9", routineId: undefined });
  assert.deepEqual(recentRoutineRuns([failed, retried, other], [routine]).map(item => item.id), ["new"]);
  assert.deepEqual(recentRoutineRuns([failed, retried], [routine], "nobody"), []);
});

test("a good Retry of a routine's task gets the routine's result line on the bot's home", () => {
  const retried = run("new", 2_000, { routineId: undefined }), other = run("o", 1_500, { taskId: "t9", routineId: undefined });
  assert.equal(fromRoutine(retried, [routine]), true, "a Retry has no routine id but is still that routine's run");
  assert.equal(fromRoutine(run("old", 1_000), []), true);
  assert.equal(fromRoutine(other, [routine]), false);
});

test("an Inbox routine's good run is one result row, and Done removes it", async () => {
  const { inboxItems } = await import("./src/lib/inbox");
  const base = { bots: [], threads: [], teams: [], goals: [], routines: [], tasks: [{ id: "t1", botId: "b", title: "Digest", detail: "", status: "review" }] };
  const rows = (runs: Run[]) => inboxItems({ ...base, runs } as never, []).map(item => item.kind);
  assert.deepEqual(rows([run("a", 5, { inbox: true })]), ["result"], "no second review row for the same task");
  assert.deepEqual(rows([run("a", 5, { inbox: true, seen: true })]), [], "Done leaves nothing behind");
  assert.deepEqual(rows([run("a", 5, { inbox: true, failed: true })]), ["failed"], "a failed run keeps the Retry row");
  assert.deepEqual(rows([run("a", 5)]), ["review"], "Home chat routines are unchanged");
});
