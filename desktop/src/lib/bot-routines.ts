import { nextWords } from "./bot-runs";
import { formatTime, routineLabel, type Routine, type Run, type Task } from "../model";

/** A routine's task is the routine's own words, so it is listed once, as the routine. */
export function workTasks(tasks: Task[], routines: Routine[]) {
  return tasks.filter(task => !routines.some(routine => routine.taskId === task.id));
}

export function routineRowWords(routine: Routine, runs: Run[], botPaused = false) {
  const last = runs.filter(run => run.routineId === routine.id).reduce<Run | undefined>((a, b) => !a || b.at > a.at ? b : a, undefined);
  return [routineLabel(routine), !botPaused && !routine.paused && !routine.completed && routine.nextAt ? nextWords(routine.nextAt) : "", last && `${last.failed ? "last run failed" : "last run"} ${formatTime(last.at)}`].filter(Boolean).join(" · ");
}

/** The word on the right of a routine row. A task waiting on the owner is not hidden by the merge. */
export function routineState(routine: Routine, task: Task, botPaused = false) {
  return routine.completed ? "Complete" : routine.paused || botPaused ? "Paused" : task.status === "review" ? "Needs you" : "";
}

/** The editor's form against the routine the engine holds: Run now starts the held one. */
export function unsavedRoutine(saved: Routine, draft: Routine) {
  return (Object.keys({ ...saved, ...draft }) as (keyof Routine)[]).some(key => saved[key] !== draft[key]);
}
