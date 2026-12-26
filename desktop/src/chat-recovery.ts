import { useCallback, useEffect, useState } from "react";
import { chatMessageLimit } from "./model";
import { environmentStorageKey } from "./ssh-environment-api";
import type { Activity } from "./components/sidebar";

const activities: readonly Activity[] = ["chat", "code", "chats", "inbox", "bots", "dashboard", "goals", "tasks", "routines", "vision"];
const viewKey = "view";
const cache = new Map<string, string | null>();

export function readRecovery(key: string) {
  if (cache.has(key)) return cache.get(key) ?? null;
  let value: string | null = null;
  try {
    const saved = window.ryoni?.desktopRecovery(key);
    value = typeof saved === "string" ? saved : localStorage.getItem(environmentStorageKey(`ryoni.recovery.${key}`));
  } catch { /* Drafts can still sync to the runtime when desktop storage is unavailable. */ }
  if (!key.startsWith("media.")) cache.set(key, value);
  return value;
}

export function writeRecovery(key: string, value: string | null) {
  if (!key.startsWith("media.")) cache.set(key, value);
  if (key.startsWith("draft.")) kept.set(key, Date.now());
  try {
    if (window.ryoni?.desktopRecovery(key, value) === true) return;
    const fallback = environmentStorageKey(`ryoni.recovery.${key}`);
    if (value === null) localStorage.removeItem(fallback);
    else localStorage.setItem(fallback, value);
  } catch { /* Keep the in-memory draft available to the current window. */ }
}

export interface LastView { activity: Activity; chat: string; code: string; legacy?: string }

/** Each tab keeps its own chat. Older versions saved one "omp" view with one chat: it opens in Code, and the app moves it to Chat when that chat is one. */
export function parseLastView(raw: string | null): LastView {
  try {
    const saved = JSON.parse(raw ?? "null");
    const text = (value: unknown) => typeof value === "string" ? value : "";
    if (saved?.activity === "omp") return text(saved.chat) ? { activity: "code", chat: "", code: "", legacy: text(saved.chat) } : { activity: "chat", chat: "", code: "" };
    if (saved && activities.includes(saved.activity)) return { activity: saved.activity, chat: text(saved.chat), code: text(saved.code) };
  } catch { /* Open the default view if the saved preference is invalid. */ }
  return { activity: "chat", chat: "", code: "" };
}

export const readLastView = () => parseLastView(readRecovery(viewKey));

export function saveLastView(activity: Activity, chat: string, code: string) {
  writeRecovery(viewKey, JSON.stringify({ activity, chat, code }));
}

export type GoalDraft = { kind: "goal"; text: string; botId?: string; hidden?: boolean };

export function readSideDraft(chat: string): GoalDraft | undefined {
  if (!chat) return;
  try {
    const saved = JSON.parse(readRecovery(`side.omp-${chat}`) ?? "null");
    if (saved?.kind === "goal" && typeof saved.text === "string") return saved;
  } catch { /* Open the usual composer if the saved draft is invalid. */ }
}

export function saveSideDraft(chat: string, draft?: GoalDraft) {
  if (chat) writeRecovery(`side.omp-${chat}`, draft ? JSON.stringify(draft) : null);
}

function draftKey(identity: string) { return `draft.${identity}`; }

const kept = new Map<string, number>();
// One keystroke is not a draft the owner kept, so a row does not rename itself as you type.
const keepAfter = 1200;

/** Include edits awaiting sync without doing a synchronous disk read for every chat in a list. */
export function draftForPreview(identity: string, saved = "") {
  // Text still being typed is not yet a draft the owner kept, so the row holds its name.
  if (Date.now() - (kept.get(draftKey(identity)) ?? 0) < keepAfter) return "";
  return (cache.get(draftKey(identity)) ?? saved).trim();
}

export function useRecoverableDraft(identity: string, saved: string, persist?: (value: string) => Promise<boolean>) {
  const [pending, setPending] = useState<Record<string, string>>({});
  const key = draftKey(identity);
  const local = identity ? pending[key] ?? readRecovery(key) : null;
  const value = local ?? saved;
  const edit = useCallback((next: string) => {
    if (!identity) return;
    writeRecovery(key, next);
    setPending(current => ({ ...current, [key]: next }));
  }, [identity, key]);

  // Leaving the chat settles what it holds, so the row may call it a draft at once.
  useEffect(() => () => { if (identity) kept.set(key, 0); }, [identity, key]);

  useEffect(() => {
    if (!identity || local === null || local.length > chatMessageLimit || !persist) return;
    function acknowledge() {
      if (readRecovery(key) === local) writeRecovery(key, null);
      setPending(current => {
        if (current[key] !== local) return current;
        const next = { ...current };
        delete next[key];
        return next;
      });
    }
    let current = true;
    let timer: number | undefined = window.setTimeout(save, 350);
    async function save() {
      timer = undefined;
      if (local === null || !persist) return;
      const saved = await persist(local);
      if (!current) return;
      if (saved) acknowledge();
      else timer = window.setTimeout(save, 2400);
    }
    function flush() {
      window.clearTimeout(timer);
      // Switching conversations can unmount the composer before its first autosave.
      // A newer keystroke already replaced this value in desktop recovery.
      if (timer !== undefined && readRecovery(key) === local) void save();
    }
    window.addEventListener("pagehide", flush);
    return () => {
      current = false;
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [identity, key, local, persist]);

  function clear(sent: string) {
    if ((readRecovery(key) ?? value) === sent) edit("");
  }

  return { value, edit, clear };
}
