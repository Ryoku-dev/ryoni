import { chatImageBlock, maxToolImageBytes } from "../../chat-images";
import { count, list, record, string, text, type HarnessEvents, type ToolContent } from "../adapter";
import { retrying } from "../process";

// The SDK and the external Pi RPC transport deliver the same session events.
export function sessionEvents(events: HarnessEvents, name: string) {
  let spoke = 0, block = "", failed: string | undefined, aborted = false;
  const output = (value: unknown): ToolContent[] => list(record(value).content).map(record).flatMap(part => {
    if (part.type === "text") return text(String(part.text));
    const image = chatImageBlock(part, maxToolImageBytes);
    return image ? [image] : [];
  });

  return (frame: Record<string, unknown>) => {
    const message = record(frame.message);
    switch (frame.type) {
      case "message_start": if (message.role === "assistant") { block = `m${++spoke}`; events.step(); } return;
      case "message_update": {
        const event = record(frame.assistantMessageEvent), key = `${block}:${event.contentIndex}`;
        if (event.type === "text_delta") events.delta("text", key, String(event.delta));
        if (event.type === "thinking_delta") events.delta("thinking", key, String(event.delta));
        return;
      }
      case "message_end": {
        if (message.role !== "assistant") return;
        list(message.content).map(record).forEach((part, index) => {
          if (part.type === "text") events.block("text", `${block}:${index}`, String(part.text));
          if (part.type === "thinking") events.block("thinking", `${block}:${index}`, String(part.thinking));
        });
        const used = record(message.usage);
        events.usage({ input: count(used.input), output: count(used.output), cacheRead: count(used.cacheRead), cacheWrite: count(used.cacheWrite), cost: count(record(used.cost).total), context: count(used.totalTokens),
          // the model pool names the provider and model that really answered
          routed: message.provider === "pool" || string(message.responseModel)?.startsWith("pool:") ? string(message.responseModel) : undefined });
        failed = message.stopReason === "error" ? string(message.errorMessage) ?? "" : undefined;
        aborted = message.stopReason === "aborted";
        return;
      }
      case "tool_execution_start": events.toolStart({ id: String(frame.toolCallId), name: String(frame.toolName), args: record(frame.args) }); return;
      case "tool_execution_update": events.toolUpdate(String(frame.toolCallId), output(frame.partialResult).flatMap(part => part.type === "text" ? [part.text] : []).join("\n")); return;
      case "tool_execution_end": events.toolEnd(String(frame.toolCallId), { content: output(frame.result), isError: frame.isError === true, details: record(record(frame.result).details) }); return;
      // The failed message is taken out of the model's context and written anew, so its words go from the answer too.
      case "auto_retry_start": events.retried?.(); events.status(retrying(name, string(frame.errorMessage))); return;
      case "compaction_end":
        if (frame.result) {
          events.compacted?.(frame.reason === "manual", frame.result);
          events.status(`${name} shortened its memory of this chat.`);
        }
        return;
      case "agent_settled": events.status(undefined); events.end(aborted || frame.aborted === true ? { aborted: true } : failed !== undefined ? { error: failed } : {}); failed = undefined; aborted = false;
    }
  };
}
