// Ryoni's own chats walk the pool here. A member marked direct (every subscription) is called
// by its own client, so its request is exactly what that client sends; runs of the other
// members go to the local gateway together. Until real output arrives, a failure moves on
// to the next step and the chat never sees it.
import type { Api, AssistantMessage, AssistantMessageEvent, AssistantMessageEventStream, Context, Model, ModelsSimpleStreamOptions } from "@earendil-works/pi-ai";
import type { PoolAttempt, PoolModelId } from "../../../../desktop/src/harness/pool-api";
import { logDirect, noteDirect, type ChainStep } from "./pool";

type Stream = (model: Model<Api>, context: Context, options?: ModelsSimpleStreamOptions) => AssistantMessageEventStream;

/** Hold provisional reasoning until an answer or tool starts. Never replay a visible step. */
export const opens = (event: AssistantMessageEvent) =>
  event.type === "text_delta" && !!event.delta || event.type === "toolcall_start" || event.type === "done";

export function failover({ target, context, options, stream, steps, model, create, hint }: {
  target: Model<Api>; context: Context; options?: ModelsSimpleStreamOptions; stream: Stream; steps: ChainStep[];
  model: (provider: string, id: string) => Model<Api> | undefined; create: () => AssistantMessageEventStream;
  /** what else the person can do, added when every step failed */
  hint?: string;
}): AssistantMessageEventStream {
  const out = create();
  // the chat keeps its pool model; responseModel says who answered, as the gateway's first chunk does
  const label = (message: AssistantMessage, step: ChainStep): AssistantMessage => step.kind === "direct"
    ? { ...message, provider: "pool", api: target.api, model: target.id, responseModel: `pool:${step.provider}/${step.model}` } as AssistantMessage
    : { ...message, model: target.id };
  const relabel = (event: AssistantMessageEvent, step: ChainStep): AssistantMessageEvent =>
    event.type === "done" ? { ...event, message: label(event.message, step) } : event.type === "error" ? { ...event, error: label(event.error, step) }
      : { ...event, partial: label(event.partial, step) } as AssistantMessageEvent;

  void (async () => {
    const attempts: PoolAttempt[] = [];
    const failure = (errorMessage: string, stopReason: "error" | "aborted" = "error"): AssistantMessage => ({
      role: "assistant", content: [], api: target.api, provider: "pool", model: target.id, stopReason, timestamp: Date.now(),
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      errorMessage,
    });
    let last: { error: AssistantMessage; step: ChainStep } | undefined;
    for (const [index, step] of steps.entries()) {
      if (options?.signal?.aborted) break;
      const direct = step.kind === "direct";
      const physical = direct ? model(step.provider, step.model) : { ...target, id: step.only.length ? `${target.id}~${step.only.join(",")}` : target.id };
      if (!physical) continue;
      let status = "network" as PoolAttempt["status"], headers = undefined as Headers | undefined;
      const started = Date.now(), more = index < steps.length - 1;
      const held: AssistantMessageEvent[] = [];
      let live = false, failed: AssistantMessage | undefined, done: AssistantMessage | undefined;
      try {
        const inner = stream(physical, direct && step.picture === false ? withoutPictures(context) : context, {
          ...options,
          // the member's own key or sign-in, never the pool's
          ...(direct ? { apiKey: undefined } : {}),
          // a later step is the retry; the last one keeps the client's own
          ...(more ? { maxRetries: 0 } : {}),
          onResponse: (response, used) => { status = response.status; headers = new Headers(response.headers); return options?.onResponse?.(response, used); },
        });
        for await (const event of inner) {
          if (event.type === "error") {
            if (event.reason === "aborted") { out.push(relabel(event, step)); out.end(); return; }
            failed = event.error;
            break;
          }
          if (event.type === "done") done = event.message;
          if (live) { out.push(relabel(event, step)); continue; }
          held.push(event);
          if (opens(event)) { live = true; for (const item of held.splice(0)) out.push(relabel(item, step)); }
        }
        if (!done && !failed) failed = failure("The provider closed the connection without finishing.");
      } catch (error) { failed ??= failure(String((error as Error)?.message ?? error)); }
      if (options?.signal?.aborted && !done) break;
      const ms = Date.now() - started;
      if (direct) {
        const attempt = noteDirect(step.provider, step.model, failed ? status === 200 ? 502 : status : status, headers, ms, failed ? failed.errorMessage ?? "No reply." : undefined,
          done ? { input: done.usage?.input ?? 0, output: done.usage?.output ?? 0 } : undefined);
        if (attempt) attempts.push(attempt);
      }
      if (live || !failed) {
        if (failed) out.push({ type: "error", reason: "error", error: label(failed, step) });
        if (attempts.length && direct) logDirect(poolId(target.id), attempts, !failed, done?.usage?.input, done?.usage?.output);
        out.end();
        return;
      }
      last = { error: failed, step };
    }
    if (attempts.length) logDirect(poolId(target.id), attempts, false);
    const reason = options?.signal?.aborted ? "aborted" : "error";
    const error = reason === "aborted" ? failure("Cancelled.", reason) : last ? label(last.error, last.step)
      : failure("No provider is ready for Ryoni Auto. Add one in Settings › Models.");
    out.push({ type: "error", reason, error: hint && reason === "error" ? { ...error, errorMessage: `${error.errorMessage ?? "No reply."} ${hint}` } : error });
    out.end();
  })();
  return out;
}

// not every client looks at what a model reads before it sends: Radius does not
const withoutPictures = (context: Context): Context => ({ ...context, messages: context.messages.map(message => Array.isArray(message.content)
  ? { ...message, content: (message.content as { type: string }[]).map(part => part.type === "image" ? { type: "text", text: "(picture left out)" } : part) } as typeof message : message) });

const poolId = (id: string): PoolModelId => id === "auto" || id === "paid" ? id : "free";
