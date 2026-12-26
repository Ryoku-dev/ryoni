import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { OmpTranscriptMessage } from "../../desktop/src/chat/transcript-api";
import { engineHome } from "./paths";

const file = join(engineHome, "bots-replying.json");

/** Which bot chats are answering the owner. Kept on disk, so a restart can tell each one that its reply was cut. */
export function noteReplying(ids: Iterable<string>) {
  try { writeFileSync(file, JSON.stringify([...ids]), { mode: 0o600 }); } catch { /* the chat works without the note */ }
}

/** The chats the last engine left answering. */
export function leftReplying(): string[] {
  try {
    const ids: unknown = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(ids) ? ids.filter(id => typeof id === "string") : [];
  } catch { return []; }
}

/**
 * The chat with a line under the message nothing answered. The reply is not started again by itself:
 * a command could run twice. A chat that ends in anything else already says how its turn ended.
 */
export function cutReply<T extends { messages: OmpTranscriptMessage[] }>(thread: T, at = Date.now()): T | undefined {
  if (thread.messages.at(-1)?.role !== "user") return;
  return { ...thread, messages: [...thread.messages, { id: randomUUID(), role: "event", failed: true, text: "Ryoni restarted before this was answered.", at }] };
}
