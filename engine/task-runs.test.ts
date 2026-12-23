import assert from "node:assert/strict";
import { test } from "node:test";
import { initialWorkspace } from "../desktop/test-workspace";
import { newRoutine, newTask, type Task, type Workspace } from "../desktop/src/model";
import { inboxItems } from "../desktop/src/lib/inbox";
import { claimTurn } from "./src/team-dispatch";
import { busySkip, runOrigin, runnableTask, unattended } from "./src/schedule";
import { beginRun, changeBotWork, releaseRuns, settleRun } from "./src/task-runs";

const base = initialWorkspace();
const worker = base.bots.find(bot => bot.id !== "controller")!;
const task: Task = { ...newTask(worker.id), title: "Check the links", detail: "Open each page." };
const ws: Workspace = { ...base, tasks: [task], routines: [], runs: [], goals: [], teams: [] };

test("a task typed by the owner can run, one for Controller cannot", () => {
  assert.equal(runnableTask(ws, task), true);
  assert.equal(runnableTask(ws, { ...task, detail: "" }), true);
  assert.equal(runnableTask(ws, { ...task, botId: "controller" }), false);
});

test("a run moves its task to review, and a stopped one back to planned", () => {
  const started = beginRun(task, "thread");
  assert.equal(started.status, "working");
  assert.equal(settleRun(ws, started, {}).status, "review");
  assert.equal(settleRun(ws, started, { failed: true }).status, "review");
  assert.equal(settleRun(ws, started, { failed: true, stopped: true }).status, "planned");
  assert.equal(settleRun(ws, started, {}).running, undefined);
  assert.equal(settleRun(ws, { ...started, status: "canceled" }, {}).status, "canceled");
  assert.equal(settleRun(ws, { ...task, status: "working" }, { inbound: true }).status, "done");
});

test("repeating work returns to planned, its last run does not", () => {
  const started = beginRun(task, "thread");
  const routine = { ...newRoutine(worker.id, task.id), nextAt: Date.now() + 1000 };
  assert.equal(settleRun({ ...ws, routines: [routine] }, started, {}).status, "planned");
  assert.equal(settleRun({ ...ws, routines: [{ ...routine, nextAt: undefined, completed: true }] }, started, {}).status, "review");
});

test("work cut off by a restart is released", () => {
  assert.equal(releaseRuns(ws), undefined);
  const next = releaseRuns({ ...ws, tasks: [beginRun(task, "thread")] })!;
  assert.deepEqual([next.tasks[0].status, next.tasks[0].running], ["planned", undefined]);
});

test("the inbox lists what needs the owner once, and drops what was seen", () => {
  const review: Task = { ...task, status: "review" };
  const run = { id: "run-1", botId: worker.id, taskId: task.id, threadId: "thread", at: 5 };
  assert.deepEqual(inboxItems({ ...ws, tasks: [review], runs: [run] }, []).map(item => item.kind), ["review"]);
  assert.deepEqual(inboxItems({ ...ws, tasks: [review], runs: [{ ...run, failed: true }] }, []).map(item => item.kind), ["failed"]);
  assert.deepEqual(inboxItems({ ...ws, runs: [{ ...run, failed: true, seen: true }] }, []), []);
  // A later success clears an earlier failure.
  assert.deepEqual(inboxItems({ ...ws, runs: [{ ...run, id: "run-2", at: 9 }, { ...run, failed: true }] }, []), []);
  assert.equal(inboxItems({ ...ws, tasks: [{ ...review, status: "done" }], runs: [{ ...run, failed: true }] }, []).length, 0);
});

test("a paused worker gets no team turn", () => {
  const goal = { id: "goal", teamId: "team", status: "active", turns: 20, reserve: 10, dueAt: Date.now() + 86400000, usage: { turns: 0, tokens: 0, dollars: 0 } };
  const assigned = { ...task, assignment: { goalId: "goal", phase: "Build", research: false, criteria: "Passes", attempts: 0 } };
  const state = (paused: boolean) => ({ ...ws, bots: ws.bots.map(bot => bot.id === worker.id ? { ...bot, paused } : bot), tasks: [assigned], goals: [goal],
    teams: [{ id: "team", name: "Team", members: [], posts: [], replies: [] }] }) as unknown as Workspace;
  assert.equal(claimTurn(state(false), "team").result?.botId, worker.id);
  assert.equal(claimTurn(state(true), "team").result, undefined);
});

test("work nobody watches is unattended, a hand-off is not", () => {
  const flow = { id: "f", stage: "run", project: "/tmp" };
  // A chat the owner is typing in, and a step they handed over, keep their full tools.
  assert.equal(unattended(undefined), false);
  assert.equal(unattended({ task: { ...task, flow } }), false);
  // A task run, a routine, a timer and connector input have nobody to answer an approval card.
  assert.equal(unattended({ task }), true);
  assert.equal(unattended({ task, routine: { id: "r", botId: worker.id, taskId: task.id, cadence: "daily" } }), true);
  assert.equal(unattended({ task, timed: true }), true);
  assert.equal(unattended({ task: { ...task, flow }, timed: true }), true);
  assert.equal(unattended({ task, inbound: true }), true);
});

test("Kit can add, finish and pause, and cannot touch Controller or team work", () => {
  const added = changeBotWork(ws, { op: "bot-work", action: "add", botId: worker.id, title: "  Sort the notes " });
  const row = added.workspace!.tasks.find(item => item.id === added.result)!;
  assert.equal(row.title, "Sort the notes");
  assert.equal(changeBotWork(added.workspace!, { op: "bot-work", action: "status", taskId: row.id, status: "done" }).workspace!.tasks.find(item => item.id === row.id)!.status, "done");
  assert.equal(changeBotWork(ws, { op: "bot-work", action: "pause", botId: worker.id, paused: true }).workspace!.bots.find(bot => bot.id === worker.id)!.paused, true);
  assert.throws(() => changeBotWork(ws, { op: "bot-work", action: "pause", botId: "controller", paused: true }));
  assert.throws(() => changeBotWork(ws, { op: "bot-work", action: "add", botId: worker.id, title: " " }));
  assert.throws(() => changeBotWork({ ...ws, tasks: [beginRun(task, "t")] }, { op: "bot-work", action: "status", taskId: task.id, status: "done" }));
});

test("a routine that found the bot mid-turn skips with a note", () => {
  const busy = "Wait for the bot's current turn to finish.";
  assert.equal(busySkip(true, busy), "Skipped: the bot was still working on another turn.");
  assert.equal(busySkip(false, busy), undefined, "an owner turn still reports the wait as it fails");
  assert.equal(busySkip(true, "The model refused the request."), undefined, "any other failure stays a failure");
  assert.equal(busySkip(true, undefined), undefined);
});

test("a routine's answer names the routine it came from", () => {
  const routine = { ...newRoutine(worker.id), taskId: task.id };
  assert.deepEqual(runOrigin({ task, routine, timed: true }), { run: "scheduled", routine: "Check the links" });
  assert.deepEqual(runOrigin({ task, routine }), { run: "manual", routine: "Check the links" }, "Run now still names its automation");
  assert.deepEqual(runOrigin({ task }), { run: "manual" }, "a run the owner started is not from the schedule");
  assert.deepEqual(runOrigin({ task, inbound: true }), { run: "connector" });
  assert.deepEqual(runOrigin(undefined), {});
});
