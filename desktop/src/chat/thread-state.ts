// Settlement and snooze rules adapted from T3 Code (MIT), see licenses/t3code-MIT.txt.

export const defaultAutoSettleDays = 1;
const day = 86_400_000;
export const indefiniteSnooze = Date.UTC(9999, 11, 31, 23, 59, 59);
/** How long a deleted chat stays in Settings > Chat > Recently deleted. */
export const chatTrashDays = 30;

export interface OmpThreadState {
  settledAt?: number;
  snoozedAt?: number;
  snoozedUntil?: number;
  resumedAt?: number;
  keepActive?: true;
  /** Pinned chats lead the active list and never settle by themselves. Settling one unpins it. */
  pinnedAt?: number;
}

export interface OmpThreadActivity {
  working?: boolean;
  attention?: boolean;
  changedAt?: number;
}

export type OmpThreadAction = "settle" | "reopen" | "snooze" | "wake" | "keep-active" | "auto-settle" | "pin" | "unpin";
export type OmpThreadSection = "active" | "snoozed" | "settled";

export function threadActivityTime(updated: number, state?: OmpThreadState, activity?: OmpThreadActivity, now = Date.now()) {
  const timedWake = state?.snoozedUntil && state.snoozedUntil <= now ? state.snoozedUntil : 0;
  // The engine stamps changedAt when a run starts; counting it then would lift a running chat to the top.
  const changed = activity?.working ? 0 : activity?.changedAt ?? 0;
  return Math.max(updated, state?.resumedAt ?? 0, timedWake, changed);
}

export function threadSection(updated: number, state: OmpThreadState | undefined, activity: OmpThreadActivity | undefined,
  autoSettleDays: number | null, now: number): OmpThreadSection {
  if (activity?.attention) return "active";
  if (state?.snoozedUntil && state.snoozedUntil > now) return "snoozed";
  // A running chat stays in its place: its row shows a dot, and no new shelf pushes the list around.
  if (activity?.working) return "active";
  if (state?.settledAt) return "settled";
  if (!state?.keepActive && !state?.pinnedAt && autoSettleDays !== null && threadActivityTime(updated, state, activity, now) < now - autoSettleDays * day) return "settled";
  return "active";
}

export function snoozeChoices(now: number) {
  const today = new Date(now);
  function at(days: number, hours: number) {
    return new Date(today.getFullYear(), today.getMonth(), today.getDate() + days, hours).getTime();
  }
  return [
    { label: "In 1 hour", until: now + 3_600_000 },
    { label: "In 3 hours", until: now + 10_800_000 },
    { label: "This evening", until: at(0, 18) },
    { label: "Tomorrow morning", until: at(1, 9) },
    { label: "Next Monday", until: at((8 - today.getDay()) % 7 || 7, 9) },
    { label: "Indefinitely", until: indefiniteSnooze },
  ].filter(item => item.until > now).sort((left, right) => left.until - right.until);
}

export function normalizeOmpThreadStates(value: unknown): Record<string, OmpThreadState> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const states: Record<string, OmpThreadState> = {};
  for (const [id, raw] of Object.entries(value)) {
    if (!/^[a-z0-9][a-z0-9-]{5,89}$/i.test(id) || !raw || typeof raw !== "object") continue;
    const state: OmpThreadState = {};
    for (const key of ["settledAt", "snoozedAt", "snoozedUntil", "resumedAt", "pinnedAt"] as const) {
      if (Number.isSafeInteger(raw[key]) && raw[key] > 0 && raw[key] <= indefiniteSnooze) state[key] = raw[key];
    }
    if (raw.keepActive === true) state.keepActive = true;
    if (Object.keys(state).length) states[id] = state;
  }
  return states;
}

/** A new topic puts these away. One that works, waits for its model or asks the owner goes on in the list. */
export const topicsToPutAway = (ids: (string | undefined)[], activity: Record<string, { working?: boolean; attention?: boolean } | undefined>) =>
  [...new Set(ids)].filter((id): id is string => !!id && !activity[id]?.working && !activity[id]?.attention);

/**
 * The chats picked in the list after a click. Ctrl+click adds or drops one. Shift+click takes every chat
 * from the last picked one, or the open one, to this one, in the order shown.
 */
export function pickedChats(picked: string[], order: string[], id: string, range: boolean, open?: string) {
  if (!range) return picked.includes(id) ? picked.filter(item => item !== id) : [...picked, id];
  const from = order.indexOf(picked.at(-1) ?? open ?? id), to = order.indexOf(id);
  const between = from < 0 || to < 0 ? [] : order.slice(Math.min(from, to), Math.max(from, to) + 1);
  // The clicked chat goes last, so the next Shift+click starts from it.
  return [...new Set([...picked, ...between])].filter(item => item !== id).concat(id);
}

/** Chats whose turn ended while another chat was open: the list marks them until they are opened. */
export function unreadChats(unread: string[], before: Record<string, OmpThreadActivity>, after: Record<string, OmpThreadActivity>, open?: string) {
  const ended = Object.keys(before).filter(id => before[id]?.working && !after[id]?.working);
  const next = [...new Set([...unread, ...ended])].filter(id => id !== open);
  return next.length === unread.length && next.every((id, at) => id === unread[at]) ? unread : next;
}

/** What an action leaves of a chat's list state. A pin survives a snooze and a wake, and settling the chat drops it. */
export function organizedState(state: OmpThreadState, action: OmpThreadAction, now: number, until?: number): OmpThreadState | undefined {
  const { keepActive, pinnedAt } = state;
  switch (action) {
    case "settle": return { keepActive, settledAt: now };
    case "snooze": return { keepActive, pinnedAt, snoozedAt: now, snoozedUntil: until };
    case "reopen": case "wake": return { keepActive, pinnedAt, resumedAt: now };
    case "keep-active": return { ...state, keepActive: true };
    case "auto-settle": return { ...state, keepActive: undefined };
    case "pin": return { ...state, pinnedAt: now };
    case "unpin": return { ...state, pinnedAt: undefined };
  }
}

/** A bot conversation as Markdown for the clipboard: what was said, without steps and events. */
export function threadMarkdown(title: string, bot: string, messages: { role: string; text: string; at: number }[]) {
  const said = messages.filter(message => message.role !== "event" && message.text.trim());
  return [`# ${title || "Conversation"}`, ...said.map(message =>
    `**${message.role === "user" ? "You" : bot}** · ${new Date(message.at).toLocaleString()}\n\n${message.text.trim()}`)].join("\n\n") + "\n";
}
