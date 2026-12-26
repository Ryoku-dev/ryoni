import { commandWords, stepPath, titleOnly, toolPhrase } from "../../desktop/src/lib/tool-phrase";
import type { OmpChatDetail, OmpLiveState } from "../../desktop/src/chat/chat-api";
import { applyOmpEvent, clearOmpLiveOutput } from "./chat/events";
import { OmpError, type OmpFrame } from "./harness/omp/client";
import { settleTranscriptActivity } from "./chat/transcript";

const turns = new Map<string, { abort: AbortController; detail: OmpChatDetail }>();
const watchers = new Map<string, Set<() => void>>();

const listeners = new Set<() => void>();

function notify(id: string) {
  for (const refresh of watchers.get(id) ?? []) refresh();
  for (const refresh of listeners) refresh();
}

/** Called on every change in any running turn. */
export function onBotLive(refresh: () => void) { listeners.add(refresh); }

/** One line about a running turn, for cards that show many at once. */
export function botLiveStep(id: string) {
  const detail = turns.get(id)?.detail;
  if (!detail) return;
  const tools = detail.streamActivity?.filter(row => row.kind !== "reasoning") ?? [];
  const last = tools.findLast(row => row.state === "running") ?? tools.at(-1);
  const step = last?.name === "bash" ? commandWords(last.summary)
    : last ? [toolPhrase(last.name, last.visual, true, last.summary), titleOnly.has(last.name) ? "" : stepPath(last.name, last.summary)].filter(Boolean).join(" · ") : detail.status;
  return { step, text: detail.stream?.trim().slice(-220) || undefined,
    startedAt: detail.startedAt, tools: tools.length };
}

export function startBotLive(id: string) {
  const abort = new AbortController();
  const detail: OmpChatDetail = { busy: true, connected: true, messages: [], status: "Opening bot workspace", startedAt: Date.now() };
  turns.set(id, { detail, abort });
  notify(id);
  return {
    signal: abort.signal,
    phase: (status: string) => {
      detail.status = status;
      detail.updatedAt = Date.now();
      notify(id);
    },
    frame: (frame: OmpFrame) => {
      if (frame.type === "agent_start") detail.status = undefined;
      applyOmpEvent(detail, frame, () => undefined);
      detail.busy = true;
      notify(id);
    },
    completedActivity: () => {
      const tools = detail.streamActivity?.filter(row => row.kind !== "reasoning");
      return tools?.length ? settleTranscriptActivity(tools) : undefined;
    },
    /** The words written so far, for a turn that is cut short. */
    written: () => detail.stream?.trim() || undefined,
    /** Empties what is shown: what follows a message the bot read is a reply of its own. */
    restart: () => { const { startedAt } = detail; clearOmpLiveOutput(detail); detail.startedAt = startedAt; notify(id); },
    finish: () => { turns.delete(id); notify(id); },
  };
}

export function cancelBotLive(id: string) {
  turns.get(id)?.abort.abort(new OmpError("Bot turn stopped."));
}

export function stopBotLive() { for (const id of turns.keys()) cancelBotLive(id); }

export function watchBotLive(id: string, send: (state: OmpLiveState) => void) {
  const own = watchers.get(id) ?? new Set<() => void>();
  watchers.set(id, own);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const refresh = () => {
    timer ??= setTimeout(() => {
      timer = undefined;
      const detail = turns.get(id)?.detail;
      send({ busy: !!detail, status: detail?.status, stream: detail?.stream,
        startedAt: detail?.startedAt, updatedAt: detail?.updatedAt, writing: detail?.writing,
        streamThinking: detail?.streamThinking, streamActivity: detail?.streamActivity, streamParts: detail?.streamParts });
    }, 32);
  };
  own.add(refresh);
  refresh();
  return () => {
    clearTimeout(timer);
    own.delete(refresh);
    if (!own.size) watchers.delete(id);
  };
}

/**
 * The queued messages a frame says the bot has now read, taken out of the list. One read between two
 * steps comes alone; what was still unread when the answer ended comes joined, as the next message.
 */
export function heardQueued<T extends { text: string }>(pending: T[], frame: OmpFrame): T[] | undefined {
  const message = frame.type === "message_end" && frame.message && typeof frame.message === "object" ? frame.message as { role?: unknown; content?: unknown } : undefined;
  if (!pending.length || message?.role !== "user") return;
  const text = (Array.isArray(message.content) ? message.content : []).map(part => part && typeof part === "object" && part.type === "text" ? String(part.text) : "").join("");
  const at = pending.findIndex(item => item.text === text);
  const read = at >= 0 ? pending.splice(at, 1) : pending.map(item => item.text).join("\n\n") === text ? pending.splice(0) : [];
  return read.length ? read : undefined;
}
