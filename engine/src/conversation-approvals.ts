import { randomUUID } from "node:crypto";
import type { ConversationApproval } from "../../desktop/src/conversation-tools-api";
import { OmpError } from "./harness/omp/client";
import { DECLINED_CONVERSATION } from "./denial";
import { maskSecrets, secretLike } from "./secret-mask";

type Decision = { allow: boolean; note?: string };
const pending = new Map<string, { request: ConversationApproval; answer: (decision: Decision) => void | Promise<void> }>();

const listeners = new Set<() => void>();
export function onApprovalChange(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
function changed() { for (const listener of listeners) listener(); }

export function pendingConversationApprovals() {
  return [...pending.values()].map(value => value.request);
}

export function reviewedNote(value: unknown) {
  const note = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  if (!note || note.length > 600 || /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(note) || secretLike.test(note) || maskSecrets(note) !== note)
    throw new OmpError("Use one short, non-sensitive note of up to 600 characters.");
  return note;
}

export function answerConversationApproval(id: string, allow: boolean, note?: string) {
  if (typeof allow !== "boolean") throw new OmpError("Choose whether to allow this request.");
  const approval = pending.get(id);
  if (!approval) throw new OmpError("This conversation request has expired.");
  if (note !== undefined && (approval.request.action !== "remember" || !allow)) throw new OmpError("This request cannot accept a note.");
  return approval.answer({ allow, note: note === undefined ? undefined : reviewedNote(note) });
}

// A chat that may read another keeps that answer until Ryoni restarts, so paging back does not ask again.
// ponytail: the request names a chat by its title only, as its card does, so two of one title share the answer.
const readable = new Set<string>();

export async function approveConversationAction(request: Omit<ConversationApproval, "id">, signal: AbortSignal) {
  signal.throwIfAborted();
  // Only the engine can mark an owner-initiated turn as trusted. Separate
  // machine, desktop and connector grants still have their own consent flow.
  if (request.origin.kind === "project" && request.origin.fullAccess &&
      ["assign", "hire", "configure", "team", "read"].includes(request.action)) return;
  if (request.origin.kind === "bot" && request.origin.fullAccess &&
      !["answer", "remember", "vault", "ryoport", "ryoport-view", "ryoku-desktop", "connector-access"].includes(request.action)) return;
  const read = request.action === "read" ? JSON.stringify([request.origin.id, request.target]) : "";
  if (readable.has(read)) return;
  const allowed = await askOwner(request, signal);
  // Stop and the timeout also come back without a yes. Only a real no reads as "Denied by you".
  signal.throwIfAborted();
  if (allowed === undefined) throw new OmpError("Nobody answered this request in time.");
  if (!allowed) throw new OmpError(DECLINED_CONVERSATION);
  if (read) readable.add(read);
}

/** Undefined means nobody answered in time, or the turn ended first. */
export async function askOwner(request: Omit<ConversationApproval, "id">, signal: AbortSignal, id?: string) {
  return (await ownerDecision(request, signal, { id }))?.allow;
}

export async function ownerDecision(request: Omit<ConversationApproval, "id">, signal: AbortSignal,
  { id = randomUUID(), saveNote }: { id?: string; saveNote?: (text: string) => Promise<void> } = {}) {
  signal.throwIfAborted();
  // One reply often asks for several commands at once. They wait in line, and only a flood is refused.
  if (pending.size >= 32 || [...pending.values()].filter(value => value.request.origin.id === request.origin.id).length >= 8) {
    throw new OmpError("Too many actions are waiting for approval. Wait for the user’s answers.");
  }
  return new Promise<Decision | undefined>(resolve => {
    function finish(decision?: Decision) {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      pending.delete(id);
      changed();
      resolve(decision);
    }
    const abort = () => finish();
    // Long enough to come back to from a notification or the inbox.
    const timer = setTimeout(abort, 30 * 60_000).unref();
    let saving = false;
    pending.set(id, { request: { ...request, id }, answer(decision) {
      if (saving) throw new OmpError("This note is already saving.");
      if (!decision.allow || !saveNote) return finish(decision);
      // Keep the request and the owner's edit open while the write runs, including on conflicts.
      saving = true;
      return saveNote(decision.note ?? reviewedNote(request.detail))
        .then(() => finish(decision)).finally(() => { saving = false; });
    } });
    signal.addEventListener("abort", abort, { once: true });
    changed();
  });
}
