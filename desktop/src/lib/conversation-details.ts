import type { OmpChatDetail, OmpTodoPhase } from "../chat/chat-api";

export const detailNames = {
  goal: "Goal", tasks: "Tasks", agents: "Subagents", servers: "Servers", lineage: "Lineage",
  questions: "Side chats", project: "Project and Git", usage: "Usage and context", limits: "Provider limits", schedule: "Automations", load: "Machine load",
};
export type DetailBlock = keyof typeof detailNames;

// The current goal, tasks and running agents stay available even when they need to scroll.
const collapseOrder: DetailBlock[] = ["load", "limits", "usage", "schedule", "lineage", "questions", "project", "servers"];

export function fitDetails(heights: Partial<Record<DetailBlock, number>>, room: number) {
  const hidden: DetailBlock[] = [];
  let needed = Object.values(heights).reduce((total, height) => total + height, 0);
  for (const key of collapseOrder) {
    if (needed <= room) break;
    const height = heights[key];
    if (!height || height === needed) continue;
    hidden.push(key);
    needed -= height;
  }
  return hidden;
}

const open = (status: string) => status === "pending" || status === "in_progress";
export const openTodos = (phases: OmpTodoPhase[]) => phases.some(phase => phase.tasks.some(task => open(task.status)));

/**
 * Models often finish without a last tick on their own list. A finished goal closes the list; a turn
 * that ended with an answer closes the step it was on. A step nobody began stays open: it may be a
 * question to the owner, and a stopped or failed turn is not finished at all.
 */
export function settledTodos(detail?: Pick<OmpChatDetail, "messages" | "todoPhases" | "busy" | "error" | "goal" | "dialogs">, stopped = false): OmpTodoPhase[] {
  const phases = detail?.todoPhases ?? [];
  if (!detail || !openTodos(phases)) return phases;
  const back = [...detail.messages].reverse(), last = back[0];
  const finishedGoal = !!back.find(message => message.goalDone || message.activity?.some(row => row.name === "todo"))?.goalDone;
  const turn = back.slice(0, Math.max(0, back.findIndex(message => message.role === "user")));
  const answered = !detail.busy && !detail.error && !detail.goal && !detail.dialogs?.length && !stopped
    && last?.role === "bot" && !!last.text && !turn.some(message => message.activity?.some(row => row.state === "cancelled"))
    && !phases.some(phase => phase.tasks.some(task => task.status === "pending"));
  if (!finishedGoal && !answered) return phases;
  return phases.map(phase => ({ ...phase, tasks: phase.tasks.map(task => open(task.status) ? { ...task, status: "completed" } : task) }));
}
