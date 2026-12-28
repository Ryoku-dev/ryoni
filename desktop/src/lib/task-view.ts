import { parseRyoniChatLink } from "../chat-links-api";
import type { OmpThreadActivity } from "../chat/thread-state";
import type { ConversationApproval } from "../conversation-tools-api";
import { controllerBotId, type Task, type Workspace } from "../model";
import { failureSummary, flowFailed, partsOf, stageLabels, type TaskLive } from "../task-flow-api";

export const taskGroups = [["ask", "Needs you"], ["work", "Working"], ["next", "Next"], ["done", "Done"]] as const;
export type TaskGroup = typeof taskGroups[number][0];

export const plain = (text = "") => text.replace(/```[\s\S]*?```/g, " ")
  // marks go, but my_file_name, __init__.py, src/**/*.ts, 2 * 3 and a > b stay as they were written.
  // A pair reaches 400 characters at most: without an end, a long line of lone marks took seconds.
  .replace(/`+/g, "").replace(/^[ \t]*(?:#+|>+|\*(?=[ \t]))[ \t]*/gm, "").replace(/(?<![\p{L}\p{N}/])((?<!\*)\*{1,3}(?!\*)|(?<!_)_{1,3}(?!_))(?=[^\s/])(.{1,400}?)(?<=[^\s/])\1(?!\.?[\p{L}\p{N}]|\/)/gu, "$2").replace(/(?<!\/)\*\*+(?!\/)/g, "").replace(/\s+/g, " ").trim();

/** The command or question itself, without the lines around it. */
export const askedFor = (approval: ConversationApproval) => {
  const said = (approval.detail ?? "").replace(/^Allow tool:.*\n?/i, ""), exact = /^(?:Command|Path):\s*/i;
  // what someone says yes to is shown as it will run
  return (exact.test(said) ? said.replace(exact, "").replace(/\s+/g, " ").trim() : plain(said)) || approval.target;
};

const waitingThread = (task: Task, approvals: ConversationApproval[]) => approvals.find(row => row.origin.kind === "bot" && row.origin.id === task.running?.threadId);

const pausedGoal = (ws: Workspace, task: Task) => !!task.assignment && ws.goals?.find(goal => goal.id === task.assignment!.goalId)?.status === "paused";

/** Where a task is listed. Nothing here is set by hand. */
export function taskGroup(ws: Workspace, task: Task, approvals: ConversationApproval[] = []): TaskGroup | undefined {
  if (task.running && waitingThread(task, approvals)) return "ask";
  if (task.flow) {
    const { stage } = task.flow;
    if (stage === "parts" && partsOf(ws, task.id).some(part => taskGroup(ws, part, approvals) === "ask")) return "ask";
    return stage === "ask" || stage === "done" ? stage : stage === "ready" || stage === "held" ? "next" : "work";
  }
  if (task.status === "done" || task.status === "canceled") return "done";
  if (pausedGoal(ws, task)) return "next";
  if (task.status === "working") return "work";
  if (task.status === "review") return task.assignment ? "work" : "ask";
  // Planned runs of an automation belong to the schedule.
  return ws.routines.some(row => row.taskId === task.id) ? undefined : "next";
}

/** Counts for the bot directory. No task titles, questions or transcripts leave the workspace. */
export function assignmentCounts(ws: Workspace, approvals: ConversationApproval[]) {
  const empty = () => ({ queued: 0, working: 0, paused: 0, needsYou: 0 });
  const counts = new Map<string, ReturnType<typeof empty>>();
  for (const task of ws.tasks) {
    const flow = task.flow;
    if (!flow || flow.hiddenFromChat || flow.stage === "done" || flow.stage === "parts" || task.status === "canceled") continue;
    const row = counts.get(task.botId) ?? empty();
    if (taskGroup(ws, task, approvals) === "ask") row.needsYou++;
    else if (flow.stage === "held") row.paused++;
    else if (flow.stage === "ready") row.queued++;
    else row.working++;
    counts.set(task.botId, row);
  }
  return (id: string) => counts.get(id) ?? empty();
}

/** Open a child decision where the assignment began, including when the worker has its own chat. */
export function taskSource(tasks: Task[], task: Task) {
  const parentId = task.flow?.parentId;
  const flow = parentId ? tasks.find(row => row.id === parentId)?.flow : task.flow;
  if (flow?.sourceChat && !flow.hiddenFromChat) return parseRyoniChatLink(flow.sourceChat);
}

/** Include delegated work even after the initiating assistant has stopped streaming. */
export function withBotActivity(activity: Record<string, OmpThreadActivity>, workspace: Workspace, approvals: ConversationApproval[]) {
  const merged = { ...activity };
  for (const task of workspace.tasks) {
    const flow = task.flow;
    if (!flow?.sourceChat || flow.hiddenFromChat || flow.stage === "held" || task.status === "canceled") continue;
    const chat = parseRyoniChatLink(flow.sourceChat);
    if (chat?.kind !== "omp") continue;
    const current = merged[chat.id];
    const group = taskGroup(workspace, task, approvals);
    merged[chat.id] = {
      working: !!current?.working || group === "work" || group === "next",
      attention: !!current?.attention || group === "ask",
      changedAt: Math.max(current?.changedAt ?? 0, taskAt(task)),
    };
  }
  return merged;
}

/** One line about where a task is right now. */
export function taskLine(ws: Workspace, task: Task, live?: TaskLive, approvals: ConversationApproval[] = []): string {
  const name = (id?: string) => ws.bots.find(bot => bot.id === id)?.name ?? "A former bot";
  const asked = waitingThread(task, approvals);
  if (asked) return asked.secret ? `Needs ${asked.target}` : `Wants your OK: ${askedFor(asked)}`;
  const { flow, assignment } = task;
  if (!flow) {
    if (pausedGoal(ws, task) && task.status !== "done" && task.status !== "canceled") return "Its goal is paused";
    if (task.status === "working") return assignment?.activity ?? `${name(task.botId)} is working`;
    if (task.status === "review") return assignment ? "Controller is checking it" : "Ready for you to look at";
    if (assignment?.feedback) return plain(assignment.feedback);
    return plain(assignment?.report) || plain(task.detail);
  }
  if (flowFailed(flow)) return failureSummary(flow.question);
  if (flow.stage === "ask") return plain(flow.question) || "Needs your answer";
  if (flow.stage === "assign") return live?.step ?? "Controller is finding a bot";
  if (flow.stage === "check") return "Controller is checking the result";
  if (flow.stage === "parts") {
    const parts = partsOf(ws, task.id), done = parts.filter(part => part.flow.stage === "done").length;
    const waiting = parts.filter(part => taskGroup(ws, part, approvals) === "ask").length;
    if (waiting) return waiting === 1 ? "One part needs you" : `${waiting} parts need you`;
    return done === parts.length ? "Controller is writing it up" : `${done} of ${parts.length} parts done`;
  }
  if (flow.stage === "work") return live?.step ?? `${name(task.botId)} is starting`;
  if (flow.stage === "done") return plain(flow.report?.trim().split(/\n\s*\n|\n[-*] /)[0]).slice(0, 220) || stageLabels.done;
  if (flow.stage === "held") return "Stopped";
  const owner = ws.bots.find(bot => bot.id === task.botId);
  if (owner?.paused) return `${owner.name} is paused`;
  const first = ws.tasks.find(row => flow.after?.includes(row.id) && row.status !== "done");
  if (first) return `After ${first.title}`;
  const other = ws.tasks.find(row => row.id !== task.id && row.botId === task.botId && row.running);
  return other ? `${name(task.botId)} finishes ${other.title} first` : flow.feedback ? "Going back for a fix" : `Next for ${name(task.botId)}`;
}

/** Who has it. Controller has everything that is being sorted out, checked or split up. */
export const taskHolder = (task: Task, live?: TaskLive) => live?.botId ?? (task.flow?.stage === "assign" || task.flow?.stage === "check" ? controllerBotId : task.botId);
export const taskAt = (task: Task) => task.flow?.log.at(-1)?.at ?? task.assignment?.reviewedAt ?? 0;

/** The list, newest first, with parts under the task they belong to. */
export function taskList(ws: Workspace, approvals: ConversationApproval[], goalId = "") {
  const rows = ws.tasks.filter(task => !task.flow?.parentId && (!goalId || task.assignment?.goalId === goalId))
    .flatMap(task => { const group = taskGroup(ws, task, approvals); return group ? [{ task, group }] : []; });
  return taskGroups.map(([id, label]) => ({ id, label,
    rows: rows.filter(row => row.group === id).map(row => row.task).sort((a, b) => id === "next" ? 0 : taskAt(b) - taskAt(a)) }));
}
