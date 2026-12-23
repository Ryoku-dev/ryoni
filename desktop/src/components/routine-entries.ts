import type { UserTimer } from "../bot-automation-api";
import { occursOn, routineTime } from "../lib/calendar";
import type { Bot, Routine, Run, Task } from "../model";
import { timerCalendarTime, timerHappensOn } from "./bot-timer";

export type ScheduleEntry = { bot: Bot; title: string; key: string } & (
  { routine: Routine; task: Task; timer?: never } | { timer: UserTimer; routine?: never; task?: never }
);

export function scheduleEntries(bots: readonly Bot[], tasks: readonly Task[], routines: readonly Routine[],
  timers: Readonly<Record<string, UserTimer | undefined>>) {
  const owners = new Map(bots.map(bot => [bot.id, bot]));
  const tasksById = new Map(tasks.map(task => [task.id, task]));
  const entries: ScheduleEntry[] = [];
  for (const routine of routines) {
    const task = tasksById.get(routine.taskId);
    const bot = owners.get(routine.botId);
    if (bot && task) entries.push({ key: routine.id, bot, title: task.title, task, routine });
  }
  for (const bot of bots) {
    const timer = timers[bot.id];
    if (timer) entries.push({ key: timer.unit, bot, title: timer.title, timer });
  }
  return entries;
}

export function scheduleState(entry: ScheduleEntry) {
  if (entry.routine?.completed) return "Complete";
  // The scheduler skips every routine of a paused bot, so it must not promise an upcoming run.
  if (entry.bot.paused) return "Paused";
  return (entry.routine ? entry.routine.paused : !entry.timer.active) ? "Paused" : "Enabled";
}

export const scheduleTime = (entry: ScheduleEntry, day: Date) =>
  entry.routine ? routineTime(entry.routine) : timerCalendarTime(entry.timer, day);

export function orderOn(entry: ScheduleEntry, date: Date) {
  if (entry.routine && ["Hourly", "Cron", "RRULE"].includes(entry.routine.cadence)) return Number.POSITIVE_INFINITY;
  const next = entry.timer?.nextAt;
  const actual = next ? new Date(next) : undefined;
  if (actual?.toDateString() === date.toDateString()) return actual.getHours() * 60 + actual.getMinutes();
  const clock = entry.routine?.time ?? entry.timer?.rule?.match(/\s(\d\d:\d\d):\d\d/)?.[1];
  const match = clock && /^(\d\d):(\d\d)$/.exec(clock);
  return match ? Number(match[1]) * 60 + Number(match[2]) : Number.POSITIVE_INFINITY;
}

export function scheduledOn(entries: readonly ScheduleEntry[], date: Date) {
  return entries.filter(entry => entry.routine ? occursOn(entry.routine, date) : timerHappensOn(entry.timer, date))
    .sort((a, b) => orderOn(a, date) - orderOn(b, date) || a.title.localeCompare(b.title));
}

export function nextScheduled(entries: readonly ScheduleEntry[]) {
  return entries.flatMap(entry => {
    const at = entry.routine?.nextAt ?? entry.timer?.nextAt;
    return at && scheduleState(entry) === "Enabled" ? [{ entry, at }] : [];
  }).sort((a, b) => a.at - b.at || a.entry.title.localeCompare(b.entry.title));
}

/**
 * A Retry starts the task without its routine, so its run carries no routineId. A run counts when it
 * has one or its task belongs to a routine, and only the newest run of each task is listed.
 */
/** A Retry carries no routine id, so a run of a routine's task counts as that routine's run too. */
export const fromRoutine = (run: Run, routines: readonly Routine[]) => !!run.routineId || routines.some(routine => routine.taskId === run.taskId);

export function recentRoutineRuns(runs: readonly Run[], routines: readonly Routine[], botFilter?: string) {
  const newest = new Map<string, Run>();
  for (const run of runs) {
    if (!fromRoutine(run, routines) || (botFilter && run.botId !== botFilter)) continue;
    if (run.at > (newest.get(run.taskId)?.at ?? -1)) newest.set(run.taskId, run);
  }
  return [...newest.values()].sort((a, b) => b.at - a.at);
}
