import type { AssistantMessageEvent, Context, SimpleStreamOptions } from "@earendil-works/pi-ai";

type Ask = (context: Context, options?: SimpleStreamOptions) => AsyncIterable<AssistantMessageEvent>;
/** About 4,000 tokens. A step that needs more is nearly always a small model going round in circles. */
export const enoughThinking = 14_000;
const now = "You have thought about this long enough, so stop here. Take the next step now with what you have: call the tool, or write the code and run it. A wrong first try is fine, its result will tell you more than thinking does. Your thoughts so far:\n\n";

/**
 * Answers from a model on this computer, with an end to the thinking: past the limit it is asked
 * again with its own thoughts and thinking off (`calm`), and both parts reach the chat as one reply.
 * A model that ran on once does it again on the next step, so it gets a quarter until the owner's next message.
 */
export function thinkingLimit() {
  let cutAt = 0;
  return async function* (ask: Ask, context: Context, options: SimpleStreamOptions | undefined, calm: SimpleStreamOptions["reasoning"]): AsyncGenerator<AssistantMessageEvent> {
    const owner = context.messages.filter(message => message.role === "user").length, limit = cutAt === owner ? enoughThinking / 4 : enoughThinking;
    const enough = new AbortController(), signal = options?.signal ? AbortSignal.any([options.signal, enough.signal]) : enough.signal;
    let thought = "", head: Extract<AssistantMessageEvent, { type: "thinking_delta" }>["partial"]["content"] | undefined;
    for await (const event of ask(context, { ...options, signal })) {
      if (!head) yield event;
      if (head || event.type !== "thinking_delta" || (thought += event.delta).length < limit) continue;
      head = structuredClone(event.partial.content);
      yield { type: "thinking_end", contentIndex: event.contentIndex, content: thought, partial: { ...event.partial, content: head } };
      cutAt = owner;
      enough.abort();
    }
    if (!head) return;
    // the first part ends without a count of its own, so its length stands in for it
    const whole = <T extends { content: typeof head; usage: { output: number } }>(message: T): T => ({ ...message, content: [...head!, ...message.content], usage: { ...message.usage, output: message.usage.output + Math.round(thought.length / 3.5) } });
    for await (const event of ask({ ...context, messages: [...context.messages, { role: "user", content: now + thought, timestamp: Date.now() }] }, { ...options, reasoning: calm })) {
      if (event.type === "start") continue;
      if (event.type === "done") yield { ...event, message: whole(event.message) };
      else if (event.type === "error") yield { ...event, error: whole(event.error) };
      else yield { ...event, contentIndex: event.contentIndex + head.length, partial: whole(event.partial) };
    }
  };
}
