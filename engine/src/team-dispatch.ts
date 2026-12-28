import { controllerBotId, replaceById, type Task, type Workspace } from "../../desktop/src/model";
import { goalTasks, type TeamGoal, type TeamTurn, type WorkerTeam } from "../../desktop/src/team-api";
import { budgetStop, readPlan, readReview, remainingTurnMinimum, schedulePhases, setGoal } from "./team-goals";
import { teamPost } from "./worker-teams";
import { scheduleCleanup } from "./team-lifecycle";
import { OmpError } from "./harness/omp/client";

function withTeam(ws: Workspace, team: WorkerTeam) {
  return { ...ws, teams: replaceById(ws.teams ?? [], team) };
}

function candidate(ws: Workspace, goal: TeamGoal): TeamTurn | undefined {
  const task = goalTasks(ws, goal.id).find(t => t.status !== "done");
  if (task?.assignment?.startsAt && task.assignment.startsAt > Date.now() && !task.assignment.attempts) return;
  const kind = !task ? "plan" : task.status === "review" ? "review" : task.assignment?.research ? "research" : "work";
  return { id: crypto.randomUUID(), goalId: goal.id, taskId: task?.id, kind, startedAt: Date.now(),
    botId: kind === "plan" || kind === "review" ? controllerBotId : task!.botId };
}

export function claimTurn(ws: Workspace, teamId: string): { workspace?: Workspace; result: TeamTurn | undefined } {
  const team = ws.teams?.find(row => row.id === teamId);
  if (!team || team.current) return { result: undefined };
  const busy = (id: string) => ws.teams?.some(t => t.current?.botId === id);
  const paused = (id: string) => ws.bots.some(bot => bot.id === id && bot.paused);
  let next = ws;
  let current: TeamTurn | undefined;
  if (team.replies.length && !busy(team.replies[0])) {
    current = { id: crypto.randomUUID(), kind: "chat", startedAt: Date.now(), botId: team.replies[0] };
  } else if (!team.replies.length) {
    for (const goal of ws.goals ?? []) {
      if (goal.teamId !== teamId || goal.status !== "active") continue;
      const reason = budgetStop(goal);
      if (reason) { next = setGoal(next, { ...goal, status: "paused", reason }); continue; }
      const proposal = candidate(next, goal);
      if (!proposal || busy(proposal.botId) || paused(proposal.botId)) continue;
      current = proposal;
      if (current.kind === "research" || current.kind === "work") {
        const task = next.tasks.find(t => t.id === proposal.taskId)!;
        next = { ...next, tasks: replaceById(next.tasks, { ...task, status: "working" }) };
      }
      break;
    }
  }
  return { workspace: current ? withTeam(next, { ...team, current }) : next !== ws ? next : undefined, result: current };
}

export function finishTurn(ws: Workspace, turn: TeamTurn, answer: string, error: string, usage: TeamGoal["usage"], receipt?: string, workerIds?: string[]): Workspace {
  const group = ws.teams?.find(row => row.current?.id === turn.id);
  if (!group) return ws;
  const team: WorkerTeam = { ...group, current: undefined, posts: [...group.posts] };
  if (turn.kind === "chat") {
    team.replies = team.replies.slice(1);
    const post = teamPost(error ? "notice" : "chat", error || answer, turn.botId);
    if (!error && workerIds?.length) post.workerIds = workerIds;
    team.posts.push(post);
    return withTeam(ws, team);
  }
  const original = ws.goals?.find(row => row.id === turn.goalId);
  if (!original) return withTeam(ws, team);
  const goal: TeamGoal = { ...original, usage: { ...original.usage, ...usage } };
  let next = ws;
  const task = ws.tasks.find(t => t.id === turn.taskId);
  function put(updated: Task) { next = { ...next, tasks: replaceById(next.tasks, updated) }; }
  function pause(reason: string) {
    if (task?.status === "working") put({ ...task, status: "waiting" });
    goal.status = "paused";
    goal.reason = reason;
    team.posts.push(teamPost("notice", reason, undefined, goal.id, task?.id));
  }
  if (goal.status !== "active") return withTeam(setGoal(ws, goal), team);
  try {
    if (error) throw new OmpError(error);
    if (turn.kind === "plan") {
      const { summary, tasks } = readPlan(goal, answer, ws.bots);
      goal.plan = summary;
      team.posts.push(teamPost("plan", summary, controllerBotId, goal.id));
      next = schedulePhases({ ...ws, tasks: [...ws.tasks, ...tasks] }, goal);

    } else if (task?.assignment) {
      const assignment = { ...task.assignment };
      if (turn.kind === "review") {
        const { accepted, feedback, nextInstructions } = readReview(answer);
        assignment.feedback = feedback;
        assignment.reviewedAt = Date.now();
        put({ ...task, status: accepted ? "done" : "planned", assignment });
        team.posts.push(teamPost(accepted ? "accepted" : "revision", feedback, controllerBotId, goal.id, task.id));
        if (!accepted && assignment.attempts % 3 === 0) pause("Controller returned this assignment three times. Check the feedback before retrying.");
        if (accepted) {
          const nextTask = goalTasks(next, goal.id).find(row => row.status !== "done");
          if (nextTask && nextInstructions) put({ ...nextTask, detail: nextTask.detail + "\n\nController update • " + nextInstructions });
          if (!nextTask && goal.plan) {
            goal.status = "done";
            goal.completedAt = Date.now();
          }
        }
      } else {
        assignment.attempts++;
        assignment.report = answer;
        assignment.activity = receipt || undefined;
        put({ ...task, status: "review", assignment });
        const post = teamPost(assignment.research ? "report" : "work", answer, turn.botId, goal.id, task.id);
        team.posts.push(post);
        const routine = next.routines.find(r => r.goalId === goal.id && r.taskId === task.id && !r.completed);
        next = { ...next, runs: [{ id: post.id, threadId: team.id, at: post.at, botId: turn.botId, taskId: task.id, routineId: routine?.id }, ...next.runs] };
      }
    }
  } catch (cause) {
    pause(cause instanceof OmpError ? cause.message : "The team could not record a handoff. Review the assignment and resume.");
  }
  if (goal.status === "active") {
    const needed = goal.usage.turns + remainingTurnMinimum(next, goal);
    const reason = budgetStop(goal) ?? (goal.turns < needed ? `This plan needs at least ${needed} turns including reviews. Raise the limit to continue.` : undefined);
    if (reason) {
      goal.status = "paused";
      goal.reason = reason;
    }
  }
  return scheduleCleanup(withTeam(setGoal(next, goal), team), goal);
}
