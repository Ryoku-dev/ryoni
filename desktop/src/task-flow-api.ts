import type { Task, Workspace } from "./model";

/** Where a handed-over task is. The owner never sets this by hand, the bots move it. */
export const stageLabels = {
  assign: "Finding a bot", ready: "Up next", work: "Working", check: "Checking", parts: "In parts",
  ask: "Needs you", held: "Stopped", done: "Done",
} as const;
export type TaskStage = keyof typeof stageLabels;

export interface TaskNote {
  at: number;
  kind: "created" | "assigned" | "hired" | "split" | "started" | "reported" | "returned" | "accepted" | "asked" | "answered" | "resumed" | "stopped" | "failed";
  botId?: string;
  text?: string;
}

export interface TaskFlow {
  stage: TaskStage;
  /** The request given to Controller, which may be written by a bot at handoff. */
  request: string;
  /** Only text typed by the owner can name a page or request the browser panel. */
  ownerText?: string;
  /** Why Controller chose this bot. */
  reason?: string;
  criteria?: string;
  /** Folder the work happens in. */
  project?: string;
  /** Return link for Ryoni only. Kept out of the worker and Controller prompts. */
  sourceChat?: string;
  /** Set from the chat’s goal composer. Other assignments can coexist. */
  goal?: boolean;
  hiddenFromChat?: boolean;
  parentId?: string;
  /** Parts that must finish first. */
  after?: string[];
  tries: number;
  report?: string;
  /** Tool names and outcomes for the pending review. No arguments or output. */
  reviewReceipt?: string;
  feedback?: string;
  question?: string;
  answer?: string;
  /** The bot was created for this task. */
  hired?: boolean;
  /** Finished, and the owner has not opened the result. */
  fresh?: boolean;
  log: TaskNote[];
}

export type TaskFlowRequest =
  | { op: "task-create"; text: string; question?: string; botId?: string; project?: string; sourceChat?: string; goal?: boolean }
  | { op: "task-answer"; taskId: string; text: string }
  | { op: "task-seen"; taskId: string; hideFromChat?: boolean }
  | { op: "task-stop" | "task-archive" | "task-resume" | "task-done" | "task-delete"; taskId: string }
  | { op: "task-assign"; taskId: string; botId: string };

/** What a bot is doing right now, pushed while it works. */
export interface TaskLive { botId: string; step?: string; text?: string; startedAt?: number; tools: number }
export interface WorkspacePulse { revision: number; active: string[]; approvals: number; live: Record<string, TaskLive> }

export type FlowTask = Task & { flow: TaskFlow };
export const isFlow = (task: Task): task is FlowTask => !!task.flow;

// Older workspaces also store failures in the question field. The last event
// tells us whether the owner actually owes the bot an answer.
export const flowFailed = (flow: TaskFlow) => flow.stage === "ask" && flow.log.at(-1)?.kind === "failed";
export const flowStatus = (flow: TaskFlow) => flowFailed(flow) ? "Run failed" : stageLabels[flow.stage];

export function failureSummary(text = "") {
  if (/tool call validation failed|tool_use_failed|which was not in request\.tools/i.test(text))
    return "The model sent an invalid tool request. Try again or choose another model.";
  return text.trim() || "The bot couldn’t finish this step. Try again.";
}

/** A finished result stays available until the owner dismisses it. */
export function chatGoal(tasks: Task[], sourceChat?: string) {
  if (!sourceChat) return;
  const goals = tasks.filter(isFlow).filter(task => task.flow.goal && !task.flow.hiddenFromChat && task.flow.sourceChat === sourceChat);
  return goals.filter(task => task.flow.stage !== "done").at(-1) ?? goals.at(-1);
}
/** Reports that go with a task and its parts when it is deleted, in words. Empty when there are none. */
export function lostReports(rows: readonly Task[]) {
  const count = rows.filter(row => row.flow?.report?.trim()).length;
  return count ? `${count} ${count === 1 ? "report" : "reports"}` : "";
}

export const partsOf = (ws: Workspace, id: string) => ws.tasks.filter((task): task is FlowTask => task.flow?.parentId === id);
