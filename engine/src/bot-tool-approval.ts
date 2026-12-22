import type { Bot, Thread } from "../../desktop/src/model";
import { approveConversationAction } from "./conversation-approvals";
import type { OmpClient, OmpFrame } from "./harness/omp/client";
import { approveOwnTool } from "./chat/host-tools";

/** The approval frames the card answers. The live chat skips exactly these, so none goes unasked. */
export const cardAnswers = (frame: { type?: unknown; id?: unknown; method?: unknown; approval?: unknown }) =>
  frame.type === "extension_ui_request" && typeof frame.id === "string" && !!frame.id && frame.id.length <= 180
  && frame.method === "select" && frame.approval === true;

export function watchBotToolApprovals(client: OmpClient, bot: Bot, thread: Thread, signal: AbortSignal, memory = false, onDenied?: (tool: string) => void) {
  const pending = new Map<string, AbortController>();
  // A denied call comes back denied while the bot keeps the same access, so a retry does not ask the owner again.
  const denied = new Set<string>();
  const stop = client.subscribe((frame: OmpFrame) => {
    if (frame.type !== "extension_ui_request" || approveOwnTool(client, frame, memory)) return;
    if (frame.method === "cancel" && typeof frame.targetId === "string") {
      pending.get(frame.targetId)?.abort();
      return;
    }
    if (!cardAnswers(frame)) return;
    const id = frame.id as string;
    if (pending.has(id)) return;
    const options = Array.isArray(frame.options) ? frame.options : [];
    const allow = options.includes("Approve Once") ? "Approve Once" : options.includes("Approve") ? "Approve" : undefined;
    if (!allow) { client.send({ id, type: "extension_ui_response", cancelled: true }); return; }
    const abort = new AbortController();
    pending.set(id, abort);
    const decision = AbortSignal.any([signal, abort.signal]);
    const detail = [frame.title, frame.message].filter((value): value is string => typeof value === "string").join("\n").slice(0, 8000);
    const remembered = `${bot.permission}\n${detail}`;
    if (denied.has(remembered) && options.includes("Deny")) { pending.delete(id); client.send({ id, type: "extension_ui_response", value: "Deny" }); return; }
    void (async () => {
      let approved = false;
      try {
        await approveConversationAction({ action: "tool", target: bot.name, detail,
          origin: { id: thread.id, kind: "bot", fullAccess: bot.permission === "full", title: `${bot.name} › ${thread.title}` } }, decision);
        approved = true;
      } catch {
        // Denying or dismissing the request cancels this tool call. A real no also ends an unattended run.
        if (!decision.aborted) { denied.add(remembered); onDenied?.(typeof frame.title === "string" ? frame.title.replace(/^Allow tool:\s*/, "") : "a command"); }
      }
      finally { pending.delete(id); }
      if (!decision.aborted) client.send({ id, type: "extension_ui_response",
        ...(approved ? { value: allow } : options.includes("Deny") ? { value: "Deny" } : { cancelled: true }) });
    })().catch(() => undefined);
  });
  return () => {
    stop();
    for (const request of pending.values()) request.abort();
  };
}

/**
 * A Deny in a run nobody watches ends it, so the bot cannot keep asking for the same thing.
 * A handed task turns the denial into its Inbox question; any other run ends as a failed row.
 */
export function denialStop() {
  const halt = new AbortController();
  return {
    signal: halt.signal,
    denied: () => halt.abort(),
    outcome: (handed: boolean): { question?: string; error?: string } => !halt.signal.aborted ? {}
      : handed ? { question: "Denied by you. Tell me what to do instead." } : { error: "Denied by you, so this run stopped." },
  };
}
