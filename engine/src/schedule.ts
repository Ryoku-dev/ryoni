import { nextRoutineOccurrence } from "../../desktop/src/lib/automation-timing";
import { controllerBotId, type Routine, type Task, type Workspace } from "../../desktop/src/model";

export const nextOccurrence = nextRoutineOccurrence;

/** A routine that is not set to Home chat starts each run in a conversation of its own. */
export const freshThread = (routine?: Pick<Routine, "destination">) => routine?.destination === "new" || routine?.destination === "inbox";

/**
 * Work nobody watches: a task run, a routine or a timer. A step the owner handed over keeps the
 * tools of its own chat. Unattended work has nobody to answer a card, so it may look and not touch.
 */
export const unattended = (work?: { task: { flow?: unknown }; routine?: unknown; inbound?: boolean; timed?: boolean }) =>
  !!work && (!work.task.flow || !!work.inbound || !!work.timed);

/**
 * A timed routine that reached its bot while another turn was still running had nowhere to run.
 * That is a skip the owner can read in the chat, not a run that failed. The warm-thread message is
 * the one in bot-session.ts; a turn the owner started themselves still reports the wait as a failure.
 */
export const busySkip = (timed: boolean | undefined, error: string | undefined) =>
  !!timed && !!error && /current turn to finish/i.test(error) ? "Skipped: the bot was still working on another turn." : undefined;

/**
 * Which run a bot's answer came from, and what the owner should see it called. A timer's answer
 * lands in the same thread as the owner's own messages, so it has to say it came from a routine.
 */
export function runOrigin(work?: { task: Task; routine?: unknown; timed?: boolean; inbound?: boolean }) {
  if (!work) return {};
  if (work.inbound) return { run: "connector" as const };
  if (!work.routine) return { run: "manual" as const };
  // Run now is the owner's own start, but its answer still belongs to the automation and says so.
  return { run: work.timed ? "scheduled" as const : "manual" as const, routine: work.task.title };
}

export function runnableTask(workspace: Workspace, task: Task) {
  if (task.assignment || task.botId === controllerBotId) return false;
  const bot = workspace.bots.find(item => item.id === task.botId);
  return !!bot && ((task.action === "storage-review" && bot.capabilities.includes("storage"))
    || (task.action !== "storage-review" && !!(task.detail || task.title).trim()));
}

export function syncSchedule(workspace: Workspace, previous: Workspace) {
  return workspace.routines.map(routine => {
    if (routine.goalId) return routine;
    const task = workspace.tasks.find(task => task.id === routine.taskId && task.botId === routine.botId);
    if (!task || !runnableTask(workspace, task)) return { ...routine, paused: true, nextAt: undefined };
    if (routine.paused || routine.completed) return { ...routine, nextAt: undefined };
    const old = previous.routines.find(item => item.id === routine.id);
    const changed = !old || old.paused || old.taskId !== routine.taskId || old.cadence !== routine.cadence
      || old.time !== routine.time || old.day !== routine.day || old.startsOn !== routine.startsOn || old.expression !== routine.expression;
    try { return { ...routine, nextAt: changed ? nextOccurrence(routine, Date.now()) : old.nextAt ?? nextOccurrence(routine, Date.now()) }; }
    catch { return { ...routine, paused: true, nextAt: undefined }; }
  });
}
