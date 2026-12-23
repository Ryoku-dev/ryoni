import type { Routine, Run, Thread } from "../model";

/** Where an automation's results go, in words that say what the person will find. */
export const resultChoices: { value: NonNullable<Routine["destination"]>; label: string }[] = [
  { value: "thread", label: "One chat for all runs" },
  { value: "new", label: "A new chat each run" },
  { value: "inbox", label: "Inbox, a new chat each run" },
];

/** The first line of what a run answered, without markdown marks; failures read from the event the run left.
 *  A run's id is the id of the message it left, so runs that share "One chat for all runs" each find their own. */
export function runResultLine(run: Pick<Run, "id" | "threadId">, threads: readonly Pick<Thread, "id" | "messages">[]) {
  const reply = threads.find(thread => thread.id === run.threadId)?.messages.find(message => message.id === run.id && message.role !== "user");
  const line = reply?.text.split("\n").map(part => part.replace(/^[\s#>*\-`]+|[*`]+/g, "").trim()).find(Boolean) ?? "";
  return line.length > 90 ? line.slice(0, 89).trimEnd() + "…" : line;
}
