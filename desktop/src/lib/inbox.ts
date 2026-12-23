import type { ConversationApproval } from "../conversation-tools-api";
import type { Run, Task, Workspace } from "../model";
import type { FlowTask } from "../task-flow-api";
import { flowFailed, isFlow } from "../task-flow-api";
import type { TeamGoal } from "../team-api";
import { taskAt } from "./task-view";
import type { WaitingChat } from "./use-waiting-chats";

export type InboxItem =
  | { kind: "approval"; id: string; at: number; approval: ConversationApproval }
  | { kind: "chat"; id: string; at: number; title: string }
  | { kind: "failed"; id: string; at: number; task: Task; run: Run }
  | { kind: "question"; id: string; at: number; task: FlowTask }
  | { kind: "interrupted"; id: string; at: number; task: FlowTask }
  | { kind: "review"; id: string; at: number; task: Task; run?: Run }
  | { kind: "result"; id: string; at: number; task: Task; run: Run }
  | { kind: "goal"; id: string; at: number; goal: TeamGoal };

/** Everything that waits for the owner, most urgent first. Team assignments are reviewed by Controller, so they stay out. */
export function inboxItems(workspace: Workspace, approvals: ConversationApproval[], chats: WaitingChat[] = []): InboxItem[] {
  const latest = new Map<string, Run>();
  for (const run of workspace.runs) if (run.at > (latest.get(run.taskId)?.at ?? -1)) latest.set(run.taskId, run);
  const work = workspace.tasks.flatMap((task): InboxItem[] => {
    if (isFlow(task)) {
      if (task.flow.stage === "ask") return [{ kind: flowFailed(task.flow) ? "interrupted" : "question", id: task.id, at: taskAt(task), task }];
      return task.flow.fresh ? [{ kind: "review", id: task.id, at: taskAt(task), task }] : [];
    }
    if (task.assignment || task.status === "done" || task.status === "canceled" || task.status === "working") return [];
    const run = latest.get(task.id);
    if (run?.failed && !run.seen) return [{ kind: "failed", id: run.id, at: run.at, task, run }];
    // An Inbox routine's good run is its own row; the task behind it is not a second "review" row.
    if (run?.inbox) return run.seen ? [] : [{ kind: "result", id: run.id, at: run.at, task, run }];
    return task.status === "review" ? [{ kind: "review", id: task.id, at: run?.at ?? 0, task, run }] : [];
  });
  const goals = (workspace.goals ?? []).flatMap((goal): InboxItem[] =>
    goal.status === "paused" && goal.reason && goal.reason !== "Paused by owner" ? [{ kind: "goal", id: goal.id, at: 0, goal }] : []);
  // A chat stopped on a shell approval has no conversation approval of its own; one that has is already a row.
  const stopped = chats.filter(chat => !approvals.some(approval => approval.origin.id === chat.id))
    .map((chat): InboxItem => ({ kind: "chat", id: chat.id, at: Date.now(), title: chat.title }));
  const newest = (items: InboxItem[]) => items.sort((a, b) => b.at - a.at);
  return [...approvals.map((approval): InboxItem => ({ kind: "approval", id: approval.id, at: Date.now(), approval })), ...stopped,
    ...newest(work.filter(item => item.kind === "question")), ...newest(work.filter(item => item.kind === "failed" || item.kind === "interrupted")),
    ...goals, ...newest(work.filter(item => item.kind === "result" || item.kind === "review"))];
}

export type FocusAfter = { id: string; index: number };

/** Remembers where focus goes when the row leaves, and forgets it if the answer did not land. */
export async function answerWithFocus(slot: { current?: FocusAfter }, next: FocusAfter, send: () => Promise<unknown>) {
  slot.current = next;
  const ok = !!(await send());
  if (!ok) slot.current = undefined;
  return ok;
}

/** "Iris · asked by Weekly digest". A bot's own request carries "Iris › " in its title, which would say the name twice. */
export const askedLine = (target: string, title: string, why?: string) =>
  why ? target : `${target} · asked by ${title.startsWith(`${target} ›`) ? title.slice(target.length + 2).trimStart() : title}`;

/** A chat stopped on an approval is already a row that asks for the owner, so it is not "Running now" too. */
export const runningWithoutApproval = <T extends { thread?: string }>(running: T[], approvals: readonly { origin: { id: string } }[]) =>
  running.filter(row => !row.thread || !approvals.some(approval => approval.origin.id === row.thread));

/**
 * One line of what the owner last typed to the bot, since the approval itself shows only the command it ran.
 * A handed task's prompt and a connector's message are user turns the owner never typed, so they are skipped;
 * a handed task passes what the owner did type as `ownerText`.
 */
export function ownerAsked(messages: readonly { role: string; text?: string; source?: string }[], ownerText?: string) {
  const text = (ownerText || [...messages].reverse().find(message => message.role === "user" && !message.source)?.text)?.replace(/\s+/g, " ").trim();
  return text ? `You asked: ${text}`.slice(0, 100) : undefined;
}
