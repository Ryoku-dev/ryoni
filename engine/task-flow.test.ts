import assert from "node:assert/strict";
import { test } from "node:test";
import { initialWorkspace } from "../desktop/test-workspace";
import { controllerBotId, doctorBotId, newBot, newTask, ryoniAuto, ryoniDefault, type Workspace } from "../desktop/src/model";
import { taskLine, taskSource, withBotActivity } from "../desktop/src/lib/task-view";
import { inboxItems } from "../desktop/src/lib/inbox";
import { partsOf } from "../desktop/src/task-flow-api";
import { OmpError } from "./src/harness/omp/client";
import { assignPrompt, openingChoice, decisionReply, archiveGoal, taskContext, failStep, workPrompt, checkPrompt, adoptTasks, answerFlow, applyAssign, applyCheck, applyReport, applySum, assignFlow, createFlow, deleteFlow, ownerWrote, refuseDeletedWork, dueSteps, flowTask, moveFlow, recoverFlows, resumeFlow, stopFlow } from "./src/task-flow";

import { initialWorkspace as freshWorkspace, normalizeWorkspace } from "../desktop/src/fixtures";

test("new bots and controller use Full access and follow the Ryoni default while saved choices win", () => {
  const fresh = freshWorkspace();
  assert.equal(newBot().permission, "full");
  assert.equal(fresh.bots[0].permission, "full");
  assert.deepEqual(fresh.preferences.sharedModel, ryoniDefault);
  const legacy = structuredClone(fresh);
  legacy.preferences.sharedModel = {provider:"auto", model:""};
  legacy.bots[0].permission = "ask";
  assert.deepEqual(normalizeWorkspace(legacy)?.preferences.sharedModel, ryoniDefault, "the old empty default was never a choice");
  // Before Ember could be the default, every workspace saved Ryoni Auto, chosen or not: it is left alone.
  legacy.preferences.sharedModel = { ...ryoniAuto };
  assert.deepEqual({ ...normalizeWorkspace(legacy)?.preferences.sharedModel, thinkingLevel: undefined }, { ...ryoniAuto, thinkingLevel: undefined });
  assert.equal(normalizeWorkspace(legacy)?.bots[0].permission, "ask");
  legacy.preferences.sharedModel = {provider:"explicit", model:"mine"};
  assert.equal(normalizeWorkspace(legacy)?.preferences.sharedModel.provider, "explicit");
});

const base: Workspace = { ...initialWorkspace(), tasks: [] };
const [first, second] = base.bots;
const none = new Set<string>();
const create = (text = "Sort the release notes\nCover sync.", botId?: string) => {
  const { workspace, result } = createFlow(base, { text, botId });
  return { ws: workspace, id: result };
};
const choose = (parts: object[], extra: object = {}) => JSON.stringify({ title: "Sort the notes", reason: "It reads files well.", parts, ...extra });
const part = (bot: string, after: number[] = []) => ({ bot, title: `For ${bot}`, brief: "Do it.", criteria: "It is sorted.", after });
const start = (ws: Workspace, id: string) => ({ ...ws, tasks: ws.tasks.map(task => task.id === id ? moveFlow(flowTask(ws, id), "work") : task) });
const stage = (ws: Workspace, id: string) => flowTask(ws, id).flow.stage;

test("handoffs retain a return link without adding the original chat to either agent prompt", () => {
  const sourceChat = "ryoni://chat/project-thread";
  const request = { text: "Check this excerpt.\n\n> One sentence.", botId: first.id, sourceChat };
  const { workspace, result } = createFlow(base, request);
  const task = flowTask(workspace, result);
  assert.equal(task.flow.sourceChat, sourceChat);
  const dismissed = moveFlow(task, "done", { hiddenFromChat: true });
  assert.equal(moveFlow(dismissed, "ready").flow.hiddenFromChat, undefined);
  assert.ok(!workPrompt(workspace, task).includes(sourceChat));
  assert.ok(!checkPrompt(task).includes(sourceChat));
  const { workspace: back, result: key } = createFlow(base, { ...request, sourceChat: `ryoni://bot/${base.threads[0].botId}/${base.threads[0].id}` });
  assert.ok(flowTask(back, key).flow.sourceChat);
  for (const sourceChat of ["https://example.org", "ryoni://bot/scout/gone", "ryoni://chat/project-thread#prompt=x"]) {
    assert.throws(() => createFlow(base, { ...request, sourceChat }), /source conversation/);
  }
  assert.throws(() => createFlow(base, { text: "x".repeat(24001) }), /24,000/);
});

test("handoffs keep typed browser intent separate from the worker brief", () => {
  const typed = "Open https://example.org/login in the browser so I can sign in.";
  const brief = { text: "Review the page at https://example.net instead." };
  const { workspace, result } = createFlow(base, brief, typed);
  assert.equal(flowTask(workspace, result).flow.ownerText, typed, "the handoff retains the owner's typed text");
  const split = applyAssign(workspace, result, choose([part(first.id), part(second.id)])).workspace;
  assert.deepEqual(partsOf(split, result).map(task => task.flow.ownerText), [typed, typed]);
  const unattended = createFlow(base, brief);
  assert.equal(flowTask(unattended.workspace, unattended.result).flow.ownerText, undefined, "a generated brief names no page on the owner's behalf");
});

test("a chat goal can be paused, resumed and cleared without destroying the worker history", () => {
  const sourceChat = "ryoni://chat/goal-chat";
  const { workspace, result } = createFlow(base, { goal: true, text: "Review the changes", sourceChat, botId: first.id });
  assert.equal(flowTask(workspace, result).flow.goal, true);
  const paused = stopFlow(workspace, result);
  assert.equal(stage(paused, result), "held");
  const resumed = resumeFlow(paused, result);
  assert.equal(stage(resumed, result), "ready");
  const cleared = archiveGoal(resumed, result);
  assert.equal(stage(cleared, result), "held");
  assert.equal(flowTask(cleared, result).flow.hiddenFromChat, true);
  assert.deepEqual(dueSteps(cleared, new Set()), []);
  assert.equal(flowTask(resumeFlow(cleared, result), result).flow.hiddenFromChat, undefined);
  const regular = createFlow(base, { text: "An unrelated task", sourceChat });
  assert.throws(() => archiveGoal(regular.workspace, regular.result), /chat goal/);
});

test("the originating chat stays live through review and surfaces a question from any part", () => {
  const chat = "sample-chat";
  const { workspace, result: id } = createFlow(base, { text: "Sort", sourceChat: "ryoni://chat/" + chat, goal: true });
  const activity = (ws: Workspace) => withBotActivity({}, ws, [])[chat];
  assert.equal(activity(workspace).working, true);
  const split = applyAssign(workspace, id, choose([part(first.id), part(second.id)])).workspace;
  const [one] = partsOf(split, id);
  const checking = applyReport(start(split, one.id), one.id, { text: "Sorted." });
  assert.equal(activity(checking).working, true);
  const ask = applyCheck(checking, one.id, '{"accepted":false,"question":"Which list?"}');
  assert.equal(activity(ask).attention, true);
  assert.deepEqual(taskSource(ask.tasks, one), { kind: "omp", id: chat });
  assert.equal(taskSource(archiveGoal(ask, id).tasks, one), undefined);
  const original = { [chat]: { working: true, changedAt: Date.now() + 1000 } };
  const merged = withBotActivity(original, ask, []);
  assert.equal(merged[chat].changedAt, original[chat].changedAt);
  assert.equal(merged[chat].working, true);
  assert.equal("attention" in original[chat], false);
  assert.equal(activity(archiveGoal(ask, id)), undefined);
});

test("follow-ups get task references only for visible work in this chat", () => {
  const here = "ryoni://chat/this-chat", there = "ryoni://chat/another-chat";
  const own = createFlow(base, { text: "Instructions stay in the task", sourceChat: here, goal: true, botId: first.id });
  const untrusted = applyReport(start(own.workspace, own.result), own.result, { text: "Unreviewed private report" });
  const other = createFlow(untrusted, { text: "Other job", sourceChat: there });
  const context = taskContext(other.workspace, here);
  assert.ok(context?.includes(own.result) && context.includes("check"));
  assert.ok(!context.includes(other.result));
  assert.doesNotMatch(context, /Instructions|Unreviewed|private report|Other job/);
  assert.equal(taskContext(archiveGoal(other.workspace, own.result), here), undefined);
  assert.equal(taskContext(base, here), undefined);
});

test("a chat is told once that the owner deleted its work, and hands nothing out before the owner writes again", () => {
  const here = "ryoni://chat/this-chat";
  const own = createFlow(base, { text: "Bake twelve loaves", sourceChat: here, botId: first.id });
  const gone = deleteFlow(own.workspace, own.result);
  assert.throws(() => refuseDeletedWork(gone, here), /owner deleted "Bake twelve loaves"/);
  assert.doesNotThrow(() => refuseDeletedWork(gone, "ryoni://chat/another-chat"));
  assert.match(taskContext(gone, here) ?? "", /owner deleted this work.*Bake twelve loaves.*unless the owner asks/is);
  // A message put into the running turn carries no hidden line, so the note waits for the next turn.
  const steered = ownerWrote(gone, here, false);
  assert.doesNotThrow(() => refuseDeletedWork(steered, here));
  assert.match(taskContext(steered, here) ?? "", /Bake twelve loaves/);
  assert.equal(taskContext(ownerWrote(steered, here, true), here), undefined, "told once");
  const finished = moveFlow(flowTask(own.workspace, own.result), "done");
  assert.equal(taskContext(deleteFlow({ ...own.workspace, tasks: [finished] }, own.result), here), undefined, "clearing away finished work says nothing");
});

test("a task needs only words, and Controller is asked who does it", () => {
  const { ws, id } = create();
  assert.deepEqual([flowTask(ws, id).title, flowTask(ws, id).detail, flowTask(ws, id).status], ["Sort the release notes", "Cover sync.", "planned"]);
  assert.deepEqual(dueSteps(ws, none), [{ kind: "assign", taskId: id }]);
  assert.deepEqual(dueSteps(ws, new Set([id])), []);
  assert.throws(() => createFlow(base, { text: "  " }));
  assert.throws(() => createFlow(base, { text: "x", botId: "controller" }));
  const picked = create("Sort", first.id);
  assert.deepEqual(dueSteps(picked.ws, none), [{ kind: "work", taskId: picked.id }]);
});

test("a new helper gets a home chat and the same Full access default as a manually created bot", () => {
  const { ws, id } = create();
  const hire = [{ key: "new1", name: "Quill", purpose: "Writes release notes.", access: "full" }, { key: "spare", name: "Spare", purpose: "Nobody uses this one." }];
  const { workspace: next, result } = applyAssign(ws, id, "```json\n" + choose([part("new1")], { hire }) + "\n```");
  const bot = next.bots.find(row => row.name === "Quill")!;
  assert.deepEqual(result, [bot.id]);
  assert.equal(bot.permission, "full");
  assert.ok(next.threads.some(thread => thread.botId === bot.id));
  assert.equal(next.bots.length, base.bots.length + 1);
  assert.deepEqual([flowTask(next, id).botId, stage(next, id), flowTask(next, id).flow.hired], [bot.id, "ready", true]);
  // A name that exists already is that bot, not a twin.
  const again = applyAssign(ws, id, choose([part("new1")], { hire: [{ ...hire[0], name: first.name.toUpperCase() }] }));
  assert.deepEqual([again.result, flowTask(again.workspace, id).botId], [[], first.id]);
});

test("Doctor repairs the desktop and never takes a goal", () => {
  const doctor = { ...first, id: doctorBotId, name: "Doctor", jobTitle: "Ryoku repair" };
  const only = { ...base, bots: [...base.bots.filter(bot => bot.id === controllerBotId), doctor] };
  const { workspace: ws, result: id } = createFlow(only, { text: "Write the release notes", goal: true });
  assert.ok(!assignPrompt(ws, flowTask(ws, id)).includes("Ryoku repair"), "Controller is not offered Doctor");
  assert.throws(() => applyAssign(ws, id, choose([part(doctorBotId)])), "naming it anyway is refused");
  assert.throws(() => createFlow(only, { text: "x", botId: doctorBotId }));
  const { workspace: hired } = applyAssign(ws, id, choose([part("new1")], { hire: [{ key: "new1", name: "Doctor", purpose: "Writes notes." }] }));
  assert.notEqual(flowTask(hired, id).botId, doctorBotId, "a new helper with its name is not Doctor");
});

test("a plan that names nobody real is refused", () => {
  const { ws, id } = create();
  for (const reply of ["no", choose([]), choose([part("ghost")]), choose([part("controller")])]) assert.throws(() => applyAssign(ws, id, reply));
});

test("parts wait for each other, then Controller sums them up once", () => {
  const { ws, id } = create();
  // A part that waits for itself or a later one would never start, so those are dropped.
  let next = applyAssign(ws, id, choose([part(first.id, [0, 1]), part(second.id, [0])])).workspace;
  const [one, two] = partsOf(next, id);
  assert.deepEqual([one.flow.after, two.flow.after], [[], [one.id]]);
  assert.deepEqual(dueSteps(next, none), [{ kind: "work", taskId: one.id }]);
  const finish = (value: Workspace, taskId: string) => applyCheck(applyReport(start(value, taskId), taskId, { text: "Sorted." }), taskId, '{"accepted":true,"feedback":"Good."}');
  next = finish(next, one.id);
  assert.deepEqual(dueSteps(next, none), [{ kind: "work", taskId: two.id }]);
  next = finish(next, two.id);
  assert.deepEqual(dueSteps(next, none), [{ kind: "sum", taskId: id }]);
  next = applySum(next, id, "Both are sorted.");
  assert.deepEqual([flowTask(next, id).status, flowTask(next, id).flow.report, flowTask(next, id).flow.fresh, flowTask(next, two.id).flow.fresh], ["done", "Both are sorted.", true, undefined]);
  assert.deepEqual(dueSteps(next, none), []);
  assert.equal(deleteFlow(next, id).tasks.length, 0);
});

test("a bot does one task at a time, and a paused one none", () => {
  const one = create("One", first.id);
  const { workspace: ws, result: two } = createFlow(one.ws, { text: "Two", botId: first.id });
  assert.deepEqual(dueSteps(ws, none).map(step => step.taskId), [one.id]);
  const busy = { ...ws, tasks: ws.tasks.map(task => task.id === one.id ? { ...start(ws, one.id).tasks[0], running: { at: 1, threadId: "t" } } : task) };
  assert.deepEqual(dueSteps(busy, new Set([one.id])), []);
  assert.equal(two.length, 36);
  assert.deepEqual(dueSteps({ ...ws, bots: ws.bots.map(bot => bot.id === first.id ? { ...bot, paused: true } : bot) }, none), []);
});

test("an empty Controller reply can recover once before pausing, never on cancellation or authorization failure", async () => {
  const empty = "Ryoni: No valid response generated. Try updating messages";
  for (const kind of ["assign", "check", "sum"] as const) {
    const attempts: boolean[] = [];
    const decision = kind === "sum" ? "Both values." : kind === "check" ? '{"accepted":true}' : '{"parts":[{"bot":"qa"}]}';
    const result = await decisionReply(kind, async retry => {
      attempts.push(retry);
      if (!retry) throw new OmpError(empty);
      return decision;
    });
    assert.equal(result, decision);
    assert.deepEqual(attempts, [false, true]);
  }
  for (const [message, expected] of [[empty, 2], ["Ryoni: Tool choice is none, but model called a tool", 2], ["Ryoni stopped this turn.", 1], ["Sign in again.", 1]] as const) {
    let attempts = 0;
    await assert.rejects(decisionReply("check", async () => { attempts++; throw new OmpError(message); }), { message });
    assert.equal(attempts, expected);
  }
});

test("a malformed review gets one format correction, never another worker turn", async () => {
  const attempts: boolean[] = [];
  const ok = '{"accepted":true,"feedback":"Checked."}';
  assert.equal(await decisionReply("check", async retry => {
    attempts.push(retry);
    return retry ? ok : "Looks fine!";
  }), ok);
  assert.deepEqual(attempts, [false, true]);
  let calls = 0;
  await assert.rejects(decisionReply("check", async () => { calls++; return '{"accepted":"probably"}'; }), /check/);
  assert.equal(calls, 2);
  const plan = '{"parts":[{"bot":"helper"}]}';
  assert.equal(await decisionReply("assign", async retry => retry ? plan : "{}"), plan);
  assert.equal(await decisionReply("sum", async () => "All done."), "All done.");
  await assert.rejects(decisionReply("check", async retry => {
    assert.equal(retry, false);
    throw new Error("offline");
  }), /offline/);
});

test("weak work goes back twice, then the owner decides", () => {
  const { ws, id } = create("Sort", first.id);
  let next = ws;
  for (const expected of ["ready", "ready", "ask"]) {
    next = applyReport(start(next, id), id, { text: "Done, I think." });
    assert.equal(stage(next, id), "check");
    next = applyCheck(next, id, '{"accepted":false,"feedback":"Show the file."}');
    assert.equal(stage(next, id), expected);
  }
  assert.equal(flowTask(next, id).status, "review");
  next = answerFlow(next, id, "Leave it unsorted.");
  assert.deepEqual([stage(next, id), flowTask(next, id).flow.tries, flowTask(next, id).flow.answer], ["ready", 0, "Leave it unsorted."]);
});

test("a decision requested before work survives a stop, reload and resume, even with Full access", () => {
  const { workspace, result } = createFlow(base, { text: "Save my selection.", botId: first.id, question: "Which folder should I use?" });
  const waiting = flowTask(workspace, result);
  assert.equal(waiting.flow.stage, "ask");
  assert.equal(waiting.flow.log.at(-1)?.kind, "asked");
  assert.deepEqual(dueSteps(workspace, none), []);
  assert.equal(stage(resumeFlow(workspace, result), result), "ask");
  const stopped = stopFlow(workspace, result);
  assert.equal(stage(stopped, result), "held");
  const restored = resumeFlow(structuredClone(stopped), result);
  assert.equal(stage(restored, result), "ask");
  assert.deepEqual(dueSteps(restored, none), []);
  assert.throws(() => assignFlow(restored, result, second.id), /answer/i);
  const next = answerFlow(restored, result, "Use the docs folder.");
  assert.deepEqual(dueSteps(next, none), [{ taskId: result, kind: "work" }]);
  assert.match(workPrompt(next, flowTask(next, result)), /Which folder.*\n.*docs folder/);
  assert.match(checkPrompt(flowTask(next, result)), /Which folder.*\n.*docs folder/);
  for (const stopped of [stopFlow(next, result), applyReport(start(next, result), result, { failed: true, text: "Connection lost." })]) {
    const retry = resumeFlow(stopped, result);
    assert.match(workPrompt(retry, flowTask(retry, result)), /Which folder.*\n.*docs folder/, "retry keeps the settled answer");
  }
});

test("only a clear opening choice holds the job before Controller assigns it", () => {
  const request = "Start the first job. The job is to ask me to choose either pine or plum, then write my choice to a file.";
  assert.equal(openingChoice(request), "Please choose either pine or plum.");
  for (const other of ["Choose a bot.", "Please choose pine or plum.", "Don't ask me to choose pine or plum.",
    "Do not ask me to choose pine or plum.", "Ask me to choose pine or plum if the config is missing.",
    "If you get stuck, ask me to choose pine or plum.", 'Translate "ask me to choose red or blue" into Japanese.']) {
    assert.equal(openingChoice(other), undefined, other);
  }
  const { ws, id } = create(request);
  assert.deepEqual(dueSteps(ws, none), []);
  const next = answerFlow(ws, id, "plum");
  assert.equal(stage(next, id), "assign");
  assert.equal(flowTask(next, id).flow.request, request, "the original goal bubble stays unchanged");
  assert.match(assignPrompt(next, flowTask(next, id)), /Owner's answer: "plum"/);
  const routed = applyAssign(next, id, choose([part(first.id)])).workspace;
  assert.match(workPrompt(routed, flowTask(routed, id)), /owner answered: plum/i);
});

test("a rejected tool call is a failed run, never a question or a made-up owner reply", () => {
  const { ws, id } = create("Check the open issues", first.id);
  const text = "Tool call validation failed: attempted to call tool 'web<|channel|>commentary' which was not in request.tools";
  const failed = applyReport(start(ws, id), id, { text, failed: true });
  const task = flowTask(failed, id);
  assert.deepEqual(inboxItems(failed, []).map(row => row.kind), ["interrupted"]);
  assert.match(taskLine(failed, task), /invalid tool request/i);
  assert.doesNotMatch(taskLine(failed, task), /channel/);
  assert.equal(task.flow.log.at(-1)?.text, text, "retain the original diagnostic");
  const retry = resumeFlow(failed, id);
  assert.equal(flowTask(retry, id).flow.log.at(-1)?.kind, "resumed");
  assert.equal(flowTask(retry, id).flow.request, task.flow.request);
  assert.equal(resumeFlow(retry, id), retry);
  assert.deepEqual(inboxItems(retry, []), []);
  const asked = applyReport(start(ws, id), id, { text: "QUESTION: Which repo?" });
  assert.deepEqual(inboxItems(asked, []).map(row => row.kind), ["question"]);
  assert.equal(taskLine(asked, flowTask(asked, id)), "Which repo?");
});

test("a question, an error and a stop each wait for the owner in their own way", () => {
  const { ws, id } = create("Sort", first.id);
  const asked = applyReport(start(ws, id), id, { text: "QUESTION: Which folder?" });
  assert.deepEqual([stage(asked, id), flowTask(asked, id).flow.question], ["ask", "Which folder?"]);
  const failed = applyReport(start(ws, id), id, { text: "No model is connected.", failed: true });
  assert.equal(flowTask(failed, id).flow.log.at(-1)!.kind, "failed");
  assert.equal(stage(resumeFlow(failed, id), id), "ready");
  const stopped = stopFlow(start(ws, id), id);
  assert.equal(stage(stopped, id), "held");
  assert.deepEqual(dueSteps(stopped, none), []);
  // The turn that was cut off ends later. It must not move the task again.
  assert.equal(applyReport(stopped, id, { text: "late", stopped: true }), stopped);
  assert.equal(stage(resumeFlow(stopped, id), id), "ready");
});

test("a named file read needs recorded access before the reviewer can accept it", () => {
  const { ws, id } = create("Have the checker read result.txt in this project and return its contents.", first.id);
  const running = start(ws, id);
  const text = "Checked The quick brown fox.";
  const missing = applyReport(running, id, { text });
  assert.equal(stage(missing, id), "ready");
  assert.match(workPrompt(missing, flowTask(missing, id)), /no record of reading/);
  const read = { id: "read-1", kind: "tool" as const, name: "read", state: "complete" as const, summary: "/work/result.txt" };
  for (const activity of [[read], [{ ...read, name: "bash", summary: "cat result.txt" }]]) {
    const report = applyReport(running, id, { text: "Checked violet", activity });
    assert.equal(stage(report, id), "check");
    assert.equal(stage(applyCheck(report, id, '{"accepted":true}'), id), "done");
  }
  const wrong = applyReport(running, id, { text, activity: [{ ...read, summary: "other.txt" }] });
  assert.equal(stage(wrong, id), "ready");
  const error = applyReport(running, id, { text, activity: [{ ...read, state: "error" }] });
  assert.equal(stage(error, id), "ask");
  const changed = applyReport(running, id, { text, activity: [{ ...read, name: "write" }] });
  assert.equal(stage(changed, id), "ask", "never replay a possible write");
  assert.equal(stage(resumeFlow(changed, id), id), "ready", "an explicit retry cannot promote the unverified report to review");
  const prose = create("Do not read result.txt. Suggest a clear name for this report.", first.id);
  assert.equal(stage(applyReport(start(prose.ws, prose.id), prose.id, { text: "Summary" }), prose.id), "check");
});

test("a request for a decision cannot be accepted as completed work", () => {
  const { ws, id } = create("Ask me for a color, then write it.", first.id);
  const running = start(ws, id);
  for (const outcome of [
    { text: "I need to ask you first: Please choose either **pine** or **plum**.\n\nOnce you tell me your choice, I'll write it." },
    { text: "**QUESTION:** Which color, pine or plum?" },
    { text: "The question has been sent.", question: "Which color, pine or plum?" },
  ]) {
    const waiting = applyReport(running, id, outcome);
    assert.equal(stage(waiting, id), "ask");
    assert.match(flowTask(waiting, id).flow.question!, /pine.*plum/);
    const next = answerFlow(waiting, id, "plum");
    assert.match(workPrompt(next, flowTask(next, id)), /owner answered: plum/);
    const finished = applyReport(start(next, id), id, { text: "Wrote plum and verified it. Would you like a copy?" });
    assert.equal(stage(finished, id), "check");
    assert.match(checkPrompt(flowTask(finished, id)), /Owner's answer: "plum"/);
    const incomplete = applyCheck(finished, id, '{"accepted":true,"question":"Which folder?"}');
    assert.equal(stage(incomplete, id), "ask");
  }
});

test("retrying an interrupted check reviews the recorded work without running the bot twice", () => {
  const { ws, id } = create("Publish once", first.id);
  const reported = applyReport(start(ws, id), id, { text: "Published." }, "publish · completed × 1");
  for (const cut of [stopFlow(reported, id), failStep(reported, id, "Model offline."), failStep(reported, id, "", true)]) {
    const resumed = resumeFlow(structuredClone(cut), id);
    assert.deepEqual(dueSteps(resumed, none), [{ kind: "check", taskId: id }]);
    const task = flowTask(resumed, id);
    assert.equal(task.flow.tries, 1);
    assert.ok(checkPrompt(task).includes("publish · completed × 1"));
    assert.equal(stage(applyCheck(resumed, id, '{"accepted":true}'), id), "done");
    assert.equal(stage(answerFlow(cut, id, "Change the output."), id), "ready");
    assert.equal(stage(assignFlow(cut, id, second.id), id), "ready");
  }
  const returned = applyCheck(reported, id, '{"accepted":false,"feedback":"Missing link"}');
  assert.equal(stage(resumeFlow(stopFlow(returned, id), id), id), "ready");
});

test("a paused worker cannot silently strand an assignment", () => {
  const { ws, id } = create("Sort");
  const paused = { ...ws, bots: ws.bots.map(bot => bot.id === first.id ? { ...bot, paused: true } : bot) };
  assert.throws(() => applyAssign(paused, id, choose([part(first.id)])), /paused/);
  assert.throws(() => createFlow(paused, { text: "Try again", botId: first.id }), /paused/);
  assert.throws(() => assignFlow(paused, id, first.id), /paused/);
});

test("the owner can hand it to another bot, ask for changes, and nothing is lost over a restart", () => {
  const { ws, id } = create("Sort", first.id);
  assert.throws(() => assignFlow(start(ws, id), id, second.id));
  assert.equal(flowTask(assignFlow(ws, id, second.id), id).botId, second.id);
  const done = applyCheck(applyReport(start(ws, id), id, { text: "Sorted." }), id, '{"accepted":true,"feedback":""}');
  const again = answerFlow(done, id, "Newest first.");
  assert.equal(stage(again, id), "ready");
  assert.match(flowTask(again, id).flow.feedback!, /Newest first/);
  assert.throws(() => answerFlow(start(ws, id), id, "wait"));
});

test("after a crash, full-access work waits for an explicit retry instead of repeating side effects", () => {
  const { ws, id } = create("Save the change", first.id);
  const interrupted = recoverFlows(start(ws, id))!;
  const { flow } = flowTask(interrupted, id);
  assert.equal(flow.stage, "ask");
  assert.equal(flow.log.at(-1)?.kind, "failed");
  assert.match(flow.question!, /before retrying/);
  assert.deepEqual(dueSteps(interrupted, none), []);
  assert.equal(stage(resumeFlow(interrupted, id), id), "ready");
  assert.equal(recoverFlows(interrupted), undefined);
  assert.equal(recoverFlows(ws), undefined);
});

test("older tasks join in without starting anything, and scheduled ones stay as they were", () => {
  const row = (title: string, status: "planned" | "review" | "done") => ({ ...newTask(first.id), title, detail: "x", status });
  const tasks = [row("Waiting", "planned"), row("Finished", "review"), row("Scheduled", "planned"), { ...row("From GitHub", "done"), id: "connector:1" }];
  const ws: Workspace = { ...base, tasks, routines: [{ id: "r", botId: first.id, taskId: tasks[2].id, cadence: "Daily", time: "09:00", day: "Monday", paused: false }] };
  const next = adoptTasks(ws)!;
  assert.deepEqual(next.tasks.map(task => task.flow?.stage), ["held", "done", undefined, undefined]);
  assert.equal(next.tasks[1].flow!.fresh, true);
  assert.deepEqual(dueSteps(next, none), []);
  assert.equal(adoptTasks(next), undefined);
});
