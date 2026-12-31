/**
 * Engine replies can carry whole transcripts, tool outputs and task reports. A renderer that
 * holds them grows with the largest payload, not the conversation; every string that crosses
 * the RPC or live-stream boundary is bounded here, before it can become renderer state.
 */
const MAX_REPLY_TEXT = 4_000;
const KEEP = new Set([
  "id", "chatId", "botId", "threadId", "parentId", "promptId", "taskId", "approvalId", "messageId", "routineId", "goalId", "agentId",
  "cwd", "path", "url", "href", "src", "data", "model", "provider", "harness", "role", "kind", "type", "status",
  "at", "startedAt", "endedAt", "updatedAt", "createdAt", "retryAt", "waited", "tokensUsed", "tokenBudget", "round",
]);

export function limitReplyText(value: string, limit = MAX_REPLY_TEXT) {
  if (value.length <= limit) return value;
  const cut = value.slice(0, limit);
  let flat = cut;
  try { flat = new TextDecoder().decode(new TextEncoder().encode(cut)); } catch { /* Keep the slice if the runtime cannot flatten it. */ }
  return `${flat}\n\n[Output trimmed: kept ${limit.toLocaleString()} of ${value.length.toLocaleString()} characters]`;
}

export function limitReply<T>(value: T, key = "", depth = 0, seen = new WeakMap<object, unknown>()): T {
  if (typeof value === "string") return (KEEP.has(key) ? value : limitReplyText(value)) as T;
  if (!value || typeof value !== "object" || depth > 12) return value;
  // Dates, Maps, typed arrays and class instances must survive as themselves: the renderer
  // compares them and reads their methods. Only plain objects and arrays are copied.
  const proto = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && proto !== Object.prototype && proto !== null) return value;
  const held = seen.get(value as object);
  if (held !== undefined) return held as T;
  if (Array.isArray(value)) {
    const next = value.map(item => limitReply(item, key, depth + 1, seen));
    seen.set(value, next);
    return next as T;
  }
  const next: Record<string, unknown> = {};
  seen.set(value as object, next);
  for (const [name, item] of Object.entries(value)) next[name] = limitReply(item, name, depth + 1, seen);
  return next as T;
}
