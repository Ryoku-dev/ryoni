import assert from "node:assert/strict";
import { test } from "node:test";
import { initialWorkspace } from "../desktop/test-workspace";
import { newBot, type Workspace } from "../desktop/src/model";
import { deleteTeam, expireTeams, keepTeam } from "./src/team-lifecycle";
import { controllerCards } from "../desktop/src/lib/controller-cards";
import { goalTasks, type TeamBrief, type TeamGoal } from "../desktop/src/team-api";
import { claimTurn, finishTurn } from "./src/team-dispatch";
import { budgetStop, controlGoal, createGoal, readPlan, readReview } from "./src/team-goals";
import { teamPrompt } from "./src/team-prompts";
import { measure } from "./src/team-runtime";
import { queueTeamChat, saveTeam, teamTool, type TeamStore } from "./src/worker-teams";
import { answerConversationApproval, pendingConversationApprovals } from "./src/conversation-approvals";
import { runnableTask } from "./src/schedule";

function setup(terms: Partial<TeamBrief> = {}) {
  const state = initialWorkspace();
  const members = state.bots.slice(0, 3).map((b, index) => ({ botId: b.id, research: index === 2 }));
  const saved = saveTeam(state, { op: "team-save", name: "Navigation", members });
  const teamId = saved.result.teamId;
  const [first, second, researcher] = saved.workspace.teams[0].members.map(m => m.botId);
  const brief: TeamBrief = { title: "Build navigation", brief: "Check focus", dueAt: Date.now() + 86400000, pace: "now",
    teamId, turns: 15, web: false, ...terms };
  let ws: Workspace = createGoal(saved.workspace, brief).workspace;
  const goal = () => ws.goals![0];
  const tasks = () => goalTasks(ws, goal().id);
  const turn = (kind: string, botId: string, text: string) => {
    const { workspace, result } = claimTurn(ws, teamId);
    assert.ok(result && workspace);
    assert.equal(result.kind, kind);
    assert.equal(result.botId, botId);
    assert.equal(claimTurn(workspace, teamId).result, undefined);
    const prompt = teamPrompt(workspace, workspace.teams![0], result);
    ws = finishTurn(workspace, result, text, "", { ...goal().usage, turns: goal().usage.turns + 1, tokens: goal().usage.tokens + 5 });
    return prompt;
  };
  const accept = JSON.stringify({ accepted: true, feedback: "Verified" });
  const reject = JSON.stringify({ accepted: false, feedback: "Show the check results" });
  const review = (passed = true) => turn("review", "controller", passed ? accept : reject);
  const plan = { summary: "Ordered steps", phases: [first, second].map((botId, i) => ({ name: "Phase " + i,
    tasks: [{ title: "Step " + i, instructions: "Verify the outcome", criteria: "Tests pass", botId, effort: i + 1 }] })) };
  const start = () => {
    turn("research", researcher, "Source A");
    assert.match(review(), /Source A/);
    assert.match(turn("plan", "controller", JSON.stringify(plan)), /Source A/);
  };
  const control = (action: "pause" | "resume" | "limits" | "cancel", update: Partial<TeamBrief> = {}) => {
    ws = controlGoal(ws, { op: "team-control", id: goal().id, action, limits: { ...brief, ...update } }).workspace;
  };
  return { first, second, researcher, teamId, brief, state: () => ws, start, control, plan, goal, tasks, review, turn };
}

test("research gates planning, a failed check returns to its worker, only acceptance releases the next dependency", () => {
  const f = setup();
  f.start();
  assert.equal(f.tasks().length, 3);
  f.turn("work", f.first, "Initial work");
  f.review(false);
  assert.equal(f.tasks()[1].status, "planned");
  assert.match(f.turn("work", f.first, "Test output"), /Show the check results/);
  f.review();
  assert.match(f.turn("work", f.second, "Verified"), /Test output/);
  assert.equal(f.goal().status, "active");
  f.review();
  assert.equal(f.goal().status, "done");
  assert.equal(f.goal().usage.turns, 9);
  assert.equal(f.tasks()[1].assignment?.attempts, 2);
  assert.equal(claimTurn(f.state(), f.teamId).result, undefined);
});

test("paced assignments appear in the calendar, stay gated, pause, resume and cancel", () => {
  const f = setup({ pace: "spread" });
  f.start();
  const schedule = f.state().routines;
  assert.equal(schedule.length, 2);
  assert.ok(schedule[1].nextAt! > schedule[0].nextAt! && schedule[0].nextAt! > Date.now());
  assert.equal(claimTurn(f.state(), f.teamId).result, undefined);
  f.control("pause");
  assert.ok(f.state().routines.every(r => r.paused && !r.nextAt));
  f.control("resume");
  assert.equal(f.state().routines[0].nextAt, schedule[0].nextAt);
  f.control("cancel");
  assert.ok(f.state().routines.every(r => r.completed && !r.nextAt));
  assert.deepEqual(f.tasks().map(t => t.status), ["done", "canceled", "canceled"]);
  assert.throws(() => f.control("resume"));
});

test("a plan may name a worker by its name, never a researcher or one of two with the same name", () => {
  const f = setup(), bots = f.state().bots, bot = (id: string) => bots.find(row => row.id === id)!;
  const planned = (who: string) => {
    f.plan.phases[0].tasks[0].botId = who;
    return readPlan(f.goal(), JSON.stringify(f.plan), bots).tasks[0].botId;
  };
  assert.equal(planned(bot(f.first).name), f.first);
  assert.equal(planned(` ${bot(f.first).name.toUpperCase()} `), f.first);
  assert.throws(() => planned(bot(f.researcher).name), /available worker/);
  assert.throws(() => planned("nobody"), /available worker/);
  bot(f.second).name = bot(f.first).name;
  assert.throws(() => planned(bot(f.first).name), /available worker/);
  assert.equal(planned(f.first), f.first);

  const team = setup();
  team.plan.phases[1].tasks[0].botId = team.state().bots.find(row => row.id === team.second)!.name;
  team.start();
  assert.equal(team.goal().status, "active");
  assert.equal(team.tasks()[2].botId, team.second);
});

test("a missing verdict, a researcher assigned implementation and a self-assignment cannot pass review", () => {
  const f = setup();
  assert.throws(() => readReview('{"accepted":"false"}'));
  assert.throws(() => readReview("Looks good"));
  for (const id of ["controller", f.researcher, "missing"]) {
    f.plan.phases[0].tasks[0].botId = id;
    assert.throws(() => readPlan(f.goal(), JSON.stringify(f.plan), f.state().bots));
  }
  f.turn("research", f.researcher, "Report");
  f.turn("review", "controller", "Maybe");
  assert.equal(f.goal().status, "paused");
  assert.equal(f.tasks()[0].status, "review");
});

test("three unsuccessful attempts stop the loop and keep the correction", () => {
  const f = setup();
  f.start();
  for (let i = 0; i < 3; i++) { f.turn("work", f.first, "Missing evidence"); f.review(false); }
  assert.equal(f.goal().status, "paused");
  assert.equal(f.tasks()[1].assignment?.feedback, "Show the check results");
  assert.equal(claimTurn(f.state(), f.teamId).result, undefined);
});

test("a goal saved with the old reserve still loads, and nothing asks for one", async () => {
  const { normalizeWorkspace } = await import("../desktop/src/fixtures");
  const f = setup(), saved = f.state();
  const old = normalizeWorkspace(JSON.parse(JSON.stringify({ ...saved, goals: [{ ...saved.goals![0], reserve: 20 }] })))!;
  assert.equal(old.goals!.length, 1);
  const { workspace, result } = claimTurn(old, f.teamId);
  assert.doesNotMatch(teamPrompt(workspace!, workspace!.teams![0], result!), /reserve\b|keepPercent|reportedAllowance/i);
  const { dueAt, pace, turns } = old.goals![0];
  assert.equal(controlGoal(old, { op: "team-control", id: old.goals![0].id, action: "limits", limits: { dueAt, pace, turns: turns + 5 } }).workspace.goals![0].turns, turns + 5);
});

test("metering, incomplete accounting, deadlines and remaining turns", () => {
  const usage: TeamGoal["usage"] = { turns: 1, tokens: 0, dollars: 0 };
  measure({ type: "message_end", message: { role: "assistant", usage: { input: 7, output: 2, cacheRead: 1, cost: { total: .25 } } } }, usage);
  assert.equal(usage.tokens, 10);
  const f = setup({ turns: 5 });
  assert.match(budgetStop({ ...f.goal(), usage, dollars: .1 })!, /Cost/);
  assert.match(budgetStop({ ...f.goal(), usage, tokens: 10 })!, /Token/);
  assert.match(budgetStop({ ...f.goal(), dueAt: Date.now() - 1 })!, /deadline/);
  measure({ type: "message_end", message: { role: "assistant" } }, usage);
  assert.match(budgetStop({ ...f.goal(), usage, tokens: 100 })!, /did not report/);
  f.start();
  assert.equal(f.goal().status, "paused");
  assert.throws(() => f.control("resume"));
  f.control("limits", { turns: 12 });
  f.control("resume");
  assert.equal(f.goal().status, "active");
});

test("pause wins over late results, and interrupted work never silently retries", () => {
  const f = setup();
  const { workspace, result } = claimTurn(f.state(), f.teamId);
  const stopped = controlGoal(workspace!, { op: "team-control", id: f.goal().id, action: "pause" }).workspace;
  const late = finishTurn(stopped, result!, "Already done", "", f.goal().usage);
  assert.equal(late.goals![0].status, "paused");
  assert.equal(late.tasks.at(-1)?.status, "waiting");
  const interrupted = finishTurn(workspace!, result!, "", "Interrupted", f.goal().usage);
  assert.equal(interrupted.goals![0].status, "paused");
  assert.equal(claimTurn(interrupted, f.teamId).result, undefined);
});

test("three team replies share prior messages while excluding outsiders and retaining private bot threads", () => {
  const f = setup();
  assert.throws(() => queueTeamChat(f.state(), { op: "team-send", teamId: f.teamId, text: "Hello", to: "outsider" }));
  let ws: Workspace = queueTeamChat(f.state(), { op: "team-send", teamId: f.teamId, text: "Team question" }).workspace;
  for (const id of [f.first, f.second, f.researcher]) {
    const { workspace, result } = claimTurn(ws, f.teamId);
    assert.equal(result?.botId, id);
    const prompt = teamPrompt(workspace!, workspace!.teams![0], result!);
    assert.match(prompt, /Team question/);
    if (id !== f.first) assert.match(prompt, /Shared observation/);
    ws = finishTurn(workspace!, result!, "Shared observation", "", f.goal().usage);
  }
  assert.equal(ws.teams![0].replies.length, 0);
  assert.deepEqual(ws.threads, f.state().threads);
});

test("dedicated research team reports before execution, with a snapshot of membership", () => {
  const f = setup();
  const researchers = Array.from({ length: 3 }, () => newBot());
  const saved = saveTeam({ ...f.state(), bots: [...f.state().bots, ...researchers] },
    { op: "team-save", members: researchers.map(b => ({ botId: b.id, research: true })), name: "Evidence" });
  const result = createGoal(saved.workspace, { ...f.brief, researchTeamId: saved.result.teamId });
  const reports = goalTasks(result.workspace, result.result.goalId);
  assert.equal(reports.length, 3);
  assert.ok(reports.every(t => t.assignment?.research && saved.workspace.teams[1].members.some(m => m.botId === t.botId)));
  const finished = { ...result.workspace, goals: result.workspace.goals.map(g => ({ ...g, status: "done" as const })) };
  assert.throws(() => deleteTeam(result.workspace, saved.result.teamId), /open goals/);
  const closed = deleteTeam(finished, saved.result.teamId).workspace;
  assert.ok(closed.archivedRooms?.some(r => r.id === saved.result.teamId));
});

test("standalone execution cannot bypass goal review or give a worker job to Controller", () => {
  const f = setup();
  const task = { ...f.tasks()[0], action: "prompt" as const };
  assert.equal(runnableTask(f.state(), task), false);
  assert.equal(runnableTask(f.state(), { ...task, assignment: undefined, botId: "controller" }), false);
  assert.equal(runnableTask(f.state(), { ...task, assignment: undefined, botId: f.first }), true);
});

test("a worker shared by two teams cannot be dispatched twice", () => {
  const f = setup();
  const same = saveTeam(f.state(), { op: "team-save", name: "Other", members: f.state().teams![0].members });
  const queued = queueTeamChat(same.workspace, { op: "team-send", teamId: same.result.teamId, text: "Report", to: f.researcher });
  const busy = claimTurn(queued.workspace, f.teamId);
  assert.equal(busy.result?.botId, f.researcher);
  assert.equal(claimTurn(busy.workspace!, same.result.teamId).result, undefined);
  const released = finishTurn(busy.workspace!, busy.result!, "Findings", "", f.goal().usage);
  assert.equal(claimTurn(released, same.result.teamId).result?.botId, f.researcher);
});

function completed() {
  const f = setup();
  f.start();
  f.turn("work", f.first, "Verified");
  f.review();
  f.turn("work", f.second, "Verified");
  f.review();
  return f;
}

test("cleanup starts on final acceptance, respects the clock, and leaves a readable goal and all workers", () => {
  const f = completed();
  const state = f.state();
  const deadline = state.teams![0].deleteAt!;
  assert.equal(deadline, f.goal().completedAt! + 15 * 60000);
  assert.equal(expireTeams(state, deadline - 1), state);
  const recovered: Workspace = JSON.parse(JSON.stringify(state));
  const finished = expireTeams(recovered, deadline);
  assert.equal(finished.teams!.length, 0);
  assert.deepEqual(finished.archivedRooms![0].posts, recovered.teams![0].posts);
  for (const key of ["goals", "bots", "threads", "tasks", "routines"] as const) assert.deepEqual(finished[key], recovered[key]);
  assert.equal(expireTeams(finished, deadline + 1), finished);
});

test("keep, new goals, paused work and queued replies protect the team", () => {
  const f = completed();
  const ws = f.state();
  const kept = keepTeam(ws, f.teamId).workspace;
  assert.equal(expireTeams(kept, Infinity), kept);
  const reuse = createGoal(ws, f.brief).workspace;
  assert.equal(reuse.teams![0].deleteAt, undefined);
  assert.throws(() => deleteTeam(reuse, f.teamId), /open goals/);
  const paused = controlGoal(reuse, { op: "team-control", id: reuse.goals[0].id, action: "pause" }).workspace;
  assert.throws(() => deleteTeam(paused, f.teamId), /open goals/);
  const chat = queueTeamChat(ws, { op: "team-send", teamId: f.teamId, text: "Check progress" }).workspace;
  assert.throws(() => deleteTeam(chat, f.teamId), /replies/);
  assert.equal(expireTeams(chat, Infinity), chat);
  assert.throws(() => saveTeam(ws, { op: "team-save", name: "Next", members: ws.teams![0].members, cleanupMinutes: -1 }));
});

test("no preset teams or extra hires, Controller can create, edit, keep and delete under the selected access policy", async () => {
  let workspace = initialWorkspace();
  assert.equal(workspace.teams?.length ?? 0, 0);
  const original = workspace.bots;
  const store = { read: () => ({ workspace }), write: async (update: Function) => {
    const next = update({ workspace });
    workspace = next.workspace;
    return next.result;
  } } as unknown as TeamStore;
  const owner = { kind: "bot" as const, id: "chat", title: "Controller" };
  const signal = AbortSignal.timeout(1500);
  const create = { action: "create", name: "Release", workerIds: original.slice(0, 2).map(b => b.id), researchIds: [original[0].id] };
  const request = teamTool(store, owner).run(create, signal);
  assert.equal(pendingConversationApprovals().length, 1);
  answerConversationApproval(pendingConversationApprovals()[0].id, false);
  await assert.rejects(request, /did not approve/);
  const full = teamTool(store, { ...owner, fullAccess: true });
  await full.run(create, signal);
  const { id: teamId, members } = workspace.teams![0];
  await full.run({ action: "edit", teamId, name: "Testing", cleanupMinutes: 5 }, signal);
  assert.deepEqual(workspace.teams![0].members, members);
  assert.equal(workspace.teams![0].name, "Testing");
  await full.run({ action: "keep", teamId }, signal);
  assert.equal(workspace.teams![0].cleanupMinutes, 0);
  await full.run({ action: "delete", teamId }, signal);
  assert.equal(workspace.teams!.length, 0);
  assert.deepEqual(workspace.bots, original);
  assert.equal(pendingConversationApprovals().length, 0);
});

test("Controller cards resolve real links and strong labels, never create bots from arbitrary text or code", () => {
  const { bots } = initialWorkspace();
  const text = "**Review**\n- [Disk steward](ryoni://bot/demo:disk/storage-review) — Reviews storage.\n- **Memory watch** — Reports pressure.\n\nDone.";
  const parts = controllerCards(text, bots, ["demo:disk", "demo:focus", "unknown"]);
  assert.equal(parts.length, 4);
  assert.ok("cards" in parts[1] && parts[1].cards[0].description === "Reviews storage.");
  assert.deepEqual(parts.flatMap(part => "cards" in part ? part.cards.map(c => c.bot.id) : []), ["demo:disk", "demo:memory", "demo:focus"]);
  const fenced = "~~~md\n- **Disk steward** — example\n~~~\n- [Deleted](ryoni://bot/gone/thread)";
  assert.deepEqual(controllerCards(fenced, bots), [{ text: fenced }]);
  const old = controllerCards("Created Disk steward. Ready for review.", bots);
  assert.ok("cards" in old[1] && old[1].cards[0].bot.id === "demo:disk");
  const duplicate = { ...bots[0], id: "duplicate", name: "Disk steward" };
  assert.deepEqual(controllerCards("Created Disk steward.", [...bots, duplicate]), [{ text: "Created Disk steward." }]);
});
