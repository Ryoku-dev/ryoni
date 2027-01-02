import type { Thread, Workspace } from "./model";
import type { OmpTranscriptMessage } from "./chat/transcript-api";

// The engine sends the whole workspace on every fetch, and the window keeps a few of those copies
// alive at a time through props and closures. Each copy used to carry its own strings for every bot
// message, so memory grew with the number of copies ever taken. Reusing the messages that did not
// change makes the copies share one copy of the text, and the growth stops.

function sameMessage(left: OmpTranscriptMessage, right: OmpTranscriptMessage) {
  return left === right
    || (left.id === right.id
      && left.at === right.at
      && left.endedAt === right.endedAt
      && left.text.length === right.text.length
      && left.activity?.length === right.activity?.length);
}

function sameMessages(left: OmpTranscriptMessage[], right: OmpTranscriptMessage[]) {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index++) if (!sameMessage(left[index], right[index])) return false;
  return true;
}

function reuseMessages(previous: OmpTranscriptMessage[], next: OmpTranscriptMessage[]) {
  if (sameMessages(previous, next)) return previous;
  // A thread that only grew keeps every message it already had. The one still streaming is new.
  if (next.length < previous.length) return next;
  const out = next.slice();
  let reused = false;
  for (let index = 0; index < previous.length; index++) {
    if (!sameMessage(previous[index], next[index])) continue;
    out[index] = previous[index];
    reused = true;
  }
  return reused ? out : next;
}

function reuseThread(previous: Thread | undefined, next: Thread): Thread {
  if (!previous) return next;
  const messages = reuseMessages(previous.messages, next.messages);
  return messages === next.messages ? next : { ...next, messages };
}

/** The new workspace, with every unchanged bot thread sharing the previous copy's messages. */
export function reuseWorkspace(previous: Workspace | undefined, next: Workspace): Workspace {
  if (!previous || previous === next) return next;
  const before = new Map(previous.threads.map(thread => [thread.id, thread]));
  let reused = false;
  const threads = next.threads.map(thread => {
    const kept = reuseThread(before.get(thread.id), thread);
    if (kept !== thread) reused = true;
    return kept;
  });
  return reused ? { ...next, threads } : next;
}
