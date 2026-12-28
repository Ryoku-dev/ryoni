import { dayKey, weekday } from "../../desktop/src/lib/calendar";
import { newRoutine, newTask, replaceById, takesTasks, type Bot, type Routine, type Task, type Workspace } from "../../desktop/src/model";
import { activeGoal, goalTasks, teamBot, type TeamBrief, type TeamGoal, type TeamGoalLimits, type TeamRequest } from "../../desktop/src/team-api";
import { OmpError } from "./harness/omp/client";
import { clean, teamPost } from "./worker-teams";
import { cleanupDelay } from "./team-lifecycle";

function limits(input: TeamGoalLimits): TeamGoalLimits {
  const { dueAt, turns, pace, tokens, dollars } = input;
  if (!Number.isSafeInteger(dueAt) || dueAt <= Date.now() || dueAt > Date.now() + 10 * 366 * 86400_000) throw new OmpError("Choose a future deadline within ten years.");
  if (!["now", "spread"].includes(pace) || !Number.isSafeInteger(turns) || turns < 1 || turns > 500 ||
      (tokens !== undefined && (!Number.isSafeInteger(tokens) || tokens < 1)) ||
      (dollars !== undefined && (!Number.isFinite(dollars) || dollars <= 0))) throw new OmpError("Check the goal budget and usage limits.");
  return { dueAt, turns, pace, tokens, dollars };
}

export function createGoal(ws: Workspace, brief: TeamBrief) {
  const team = ws.teams?.find(t => t.id === brief?.teamId);
  const research = brief?.researchTeamId ? ws.teams?.find(t => t.id === brief.researchTeamId) : team;
  if (!team || !research) throw new OmpError("Choose a team.");
  const title = clean(brief.title, 120), detail = clean(brief.brief, 8000);
  if (!title) throw new OmpError("Describe the goal.");
  const reporters = research.members.filter(m => m.research || research.id !== team.id).map(m => ({ ...m, research: true }));
  const workers = team.members.filter(m => !m.research && !reporters.some(r => r.botId === m.botId));
  const members = [...reporters, ...workers];
  if (!reporters.length || !workers.length || members.some(m => !takesTasks({ id: m.botId }) || !ws.bots.some(b => b.id === m.botId)))
    throw new OmpError("Choose a researcher and at least one different worker. Controller, Doctor and Settings take no goals.");
  const terms = limits(brief);
  if (terms.turns < reporters.length * 2 + 3) throw new OmpError(`Allow at least ${reporters.length * 2 + 3} turns for research, planning, work and review.`);
  const goal: TeamGoal = { ...terms, id: crypto.randomUUID(), createdAt: Date.now(), teamId: team.id, members, title, brief: detail,
    researchTeamId: research.id !== team.id ? research.id : undefined, web: brief.web === true, status: "active", usage: { turns: 0, tokens: 0, dollars: 0 } };
  const tasks: Task[] = reporters.map(({ botId }, i) => ({
    ...newTask(botId), title: reporters.length === 1 ? "Gather evidence and constraints" : `Research report ${i + 1} · ${ws.bots.find(bot => bot.id === botId)?.name}`,
    detail: detail || title, assignment: { goalId: goal.id, phase: "Research", attempts: 0, research: true,
      criteria: "Report evidence, constraints, unresolved risks and recommendations for the plan." },
  }));
  const post = teamPost("owner", [title, detail].filter(Boolean).join("\n\n"), undefined, goal.id);
  const cleanupMinutes = cleanupDelay(brief.cleanupMinutes ?? team.cleanupMinutes ?? 0);
  const teams = ws.teams!.map(t => t.id === team.id ? { ...team, cleanupMinutes, deleteAt: undefined, posts: [...team.posts, post] }
    : t.id === research.id ? { ...t, deleteAt: undefined } : t);
  return { workspace: { ...ws, goals: [goal, ...ws.goals ?? []], teams,
    tasks: [...ws.tasks, ...tasks] }, result: { goalId: goal.id, teamId: team.id } };
}

export function budgetStop(g: TeamGoal) {
  if (g.dueAt <= Date.now()) return "The deadline has passed. Choose a new deadline to continue.";
  if (g.usage.turns >= g.turns) return "Turn limit reached. Increase the limit to continue.";
  if (g.tokens && g.usage.tokens >= g.tokens) return "Token budget reached.";
  if (g.dollars && g.usage.dollars >= g.dollars) return "Cost budget reached.";
  if (g.tokens && g.usage.missing) return "The provider did not report tokens. Remove the token budget to continue.";
  if (g.dollars && (g.usage.unpriced || g.usage.missing)) return "Pricing is unavailable. Use a turn or token budget instead.";
}

export function remainingTurnMinimum(ws: Workspace, goal: TeamGoal) {
  return goalTasks(ws, goal.id).reduce((sum, task) => sum + (task.status === "done" ? 0 : task.status === "review" ? 1 : 2), goal.plan ? 0 : 3);
}

export function setGoal(ws: Workspace, goal: TeamGoal): Workspace {
  return { ...ws, goals: replaceById(ws.goals ?? [], goal), routines: ws.routines.map(r => {
    if (r.goalId !== goal.id || r.completed) return r;
    const task = ws.tasks.find(t => t.id === r.taskId);
    if (!activeGoal(goal) || !task || task.status === "done" || task.assignment?.attempts) return { ...r, completed: true, nextAt: undefined };
    return { ...r, paused: goal.status === "paused", nextAt: goal.status === "active" ? task.assignment?.startsAt : undefined };
  }) };
}

export function schedulePhases(ws: Workspace, goal: TeamGoal) {
  const remaining = goalTasks(ws, goal.id).filter(t => !t.assignment?.research && !t.assignment?.attempts && t.status === "planned");
  const ids = new Set(remaining.map(t => t.id));
  const routines = ws.routines.filter(r => !ids.has(r.taskId));
  const now = Date.now(), span = goal.dueAt - now;
  const total = remaining.reduce((sum, t) => sum + (t.assignment?.effort ?? 1), 0);
  let completed = 0;
  const planned = remaining.map(task => {
    // Leave the last quarter for verification, feedback and any necessary rework.
    const startsAt = goal.pace === "spread" && span >= 3600_000
      ? Math.floor((now + span * (0.08 + 0.67 * completed / total)) / 60000) * 60000 : undefined;
    completed += task.assignment?.effort ?? 1;
    if (startsAt) {
      const d = new Date(startsAt);
      const slot: Routine = { ...newRoutine(task.botId, task.id), cadence: "Once", startsOn: dayKey(d), day: weekday(d),
        time: d.toTimeString().slice(0, 5), nextAt: startsAt, goalId: goal.id };
      routines.push(slot);
    }
    return { ...task, assignment: { ...task.assignment!, startsAt } };
  });
  return setGoal({ ...ws, tasks: ws.tasks.map(t => planned.find(p => p.id === t.id) ?? t), routines }, goal);
}

export function controlGoal(ws: Workspace, action: Extract<TeamRequest, { op: "team-control" }>) {
  const current = ws.goals?.find(g => g.id === action.id);
  if (!current || !activeGoal(current)) throw new OmpError("Choose an open goal.");
  const goal = { ...current };
  switch (action.action) {
    case "pause": goal.status = "paused"; goal.reason = "Paused by owner"; break;
    case "cancel": goal.status = "canceled"; goal.reason = undefined; break;
    case "resume": {
      const reason = budgetStop(goal);
      if (reason) throw new OmpError(reason);
      const needed = goal.usage.turns + remainingTurnMinimum(ws, goal);
      if (goal.turns < needed) throw new OmpError(`Set a limit of at least ${needed} turns to complete the remaining work and reviews.`);
      goal.status = "active"; goal.reason = undefined;
      break;
    }
    case "limits":
      if (!action.limits) throw new OmpError("Choose new limits.");
      Object.assign(goal, limits(action.limits));
      break;
    default: throw new OmpError("Choose a goal action.");
  }
  const updated: Workspace = { ...ws, tasks: ws.tasks.map(task => {
    if (task.assignment?.goalId !== goal.id || task.status === "done") return task;
    if (goal.status === "canceled") return { ...task, status: "canceled" };
    if (task.status === "working" && goal.status === "paused") return { ...task, status: "waiting" };
    return task;
  }) };
  const retime = goal.dueAt !== current.dueAt || goal.pace !== current.pace;
  return { workspace: retime ? schedulePhases(updated, goal) : setGoal(updated, goal), result: { goalId: goal.id } };
}

export function structured(text: string) {
  try {
    const data = JSON.parse(text.trim().replace(/^\x60{3}(?:json)?\s*/i, "").replace(/\s*\x60{3}$/, ""));
    if (data && typeof data === "object" && !Array.isArray(data)) return data;
  } catch { /* The caller pauses dispatch if a decision cannot be read. */ }
  throw new OmpError("Controller returned an unreadable decision. Resume to request it again.");
}

export function readPlan(goal: TeamGoal, reply: string, bots: Bot[]) {
  const named = (text: unknown) => clean(text, 200).toLowerCase();
  // planners like to write the name, two workers with one name stay an error
  const byName = (who: unknown) => {
    const found = named(who) ? goal.members.filter(m => named(teamBot(bots, m.botId)?.name) === named(who)) : [];
    return found.length === 1 ? found[0] : undefined;
  };
  const plan = structured(reply);
  const summary = clean(plan.summary, 2600);
  const tasks: Task[] = [];
  if (!summary || !Array.isArray(plan.phases) || !plan.phases.length || plan.phases.length > 16) throw new OmpError("Controller did not provide a usable plan.");
  for (const row of plan.phases) {
    const phase = clean(row?.name, 80);
    if (!phase || !Array.isArray(row.tasks) || !row.tasks.length) throw new OmpError("A phase has no assignments. Resume to replan.");
    for (const data of row.tasks) {
      const member = goal.members.find(m => m.botId === data?.botId) ?? byName(data?.botId);
      const title = clean(data?.title, 110), detail = clean(data?.instructions, 5000), criteria = clean(data?.criteria, 1800);
      if (!member || member.research || !title || !detail || !criteria || tasks.length >= 48) throw new OmpError("Controller must assign each step to an available worker with review criteria.");
      const effort = Number.isInteger(data.effort) && data.effort >= 1 && data.effort <= 5 ? data.effort : 1;
      tasks.push({ ...newTask(member.botId), title, detail, assignment: { goalId: goal.id, phase, criteria, effort, research: false, attempts: 0 } });
    }
  }
  return { summary, tasks };
}

export function readReview(reply: string) {
  const data = structured(reply);
  const feedback = clean(data.feedback, 4000);
  if (typeof data.accepted !== "boolean" || !feedback) throw new OmpError("Controller must provide a verdict and specific feedback. Resume to retry review.");
  return { accepted: data.accepted as boolean, feedback, nextInstructions: clean(data.nextInstructions, 2400) };
}
