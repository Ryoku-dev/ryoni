import type { OmpAnswer, OmpChatDetail, OmpCommand, OmpDialog, OmpQuestion, OmpQuestionTurn } from "../../../desktop/src/chat/chat-api";
import { OmpError, type OmpFrame } from "../harness/omp/client";
import { renamedLocal } from "../../../desktop/src/harness/local-api";
import type { OmpOutputPart } from "../../../desktop/src/chat/transcript-api";
import { maskSecrets } from "../secret-mask";
import { applyTranscriptEvent, nativeTranscript, transcriptEntry } from "./transcript";

export const copy = (value: unknown, max = 2000) => typeof value === "string" ? value.slice(0, max) : undefined;
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" ? value as Record<string, unknown> : {};
const items = (value: unknown) => Array.isArray(value) ? value as unknown[] : [];

type LiveBlock = { kind: "text" | "thinking"; content: string };
const liveBlocks = new WeakMap<OmpChatDetail, Map<string, Map<number, LiveBlock>>>();
/** The message whose stream broke, until the answer is written anew. */
const broken = new WeakMap<OmpChatDetail, string>();

export function clearOmpLiveOutput(detail: OmpChatDetail) {
  liveBlocks.delete(detail);
  broken.delete(detail);
  detail.stream = undefined;
  detail.streamThinking = undefined;
  detail.streamActivity = undefined;
  detail.streamParts = undefined;
  detail.startedAt = undefined;
  detail.updatedAt = undefined;
  detail.writing = undefined;
}

function recordParts(detail: OmpChatDetail, changes: OmpOutputPart[]) {
  if (!changes.length) return;
  const rows = new Map(detail.streamParts?.map(part => [part.id, part]));
  for (const part of changes) rows.set(part.id, part);
  detail.streamParts = [...rows.values()].slice(-120);
}

function streamPrompt(detail: OmpChatDetail, frame: OmpFrame) {
  const entry = transcriptEntry(frame.message, "live", 0);
  if (entry?.type !== "message" || entry.value.role !== "user") return;
  const message = entry.value;
  const id = `prompt:${message.promptId ?? frame.messageId ?? message.at}`;
  if (detail.streamParts?.some(part => part.kind === "prompt")) detail.startedAt = Date.now();
  recordParts(detail, [{ id, kind: "prompt", message }]);
  detail.queued = undefined;
  detail.queuedImages = undefined;
  detail.updatedAt = Date.now();
}

function streamMessage(detail: OmpChatDetail, frame: OmpFrame) {
  const message = record(frame.message);
  if ((message.role === "user" || message.role === "custom") && frame.type === "message_end") streamPrompt(detail, frame);
  if (message.role !== "assistant") return;
  const event = record(frame.assistantMessageEvent);
  const kind = typeof event.type === "string" && event.type.startsWith("thinking_") ? "thinking" : "text";
  const boundary = typeof event.type === "string" ? /^(text|thinking)_(start|delta|end)$/.exec(event.type) : null;
  if (frame.type !== "message_end" && !boundary) return;
  detail.updatedAt = Date.now();
  detail.writing = boundary?.[1] === "text" && boundary[2] !== "end";
  const id = copy(frame.messageId, 180) ?? "assistant";
  const messages = liveBlocks.get(detail) ?? new Map<string, Map<number, LiveBlock>>();
  liveBlocks.set(detail, messages);
  const blocks = messages.get(id) ?? new Map<number, LiveBlock>();
  messages.set(id, blocks);
  if (messages.size > 24) messages.delete(messages.keys().next().value!);
  // OMP writes an answer anew after its stream broke, without a word about it. The dead try's
  // words stay until the new try starts, so a turn that fails for good still shows them.
  const dead = broken.get(detail);
  if (dead && dead !== id) {
    broken.delete(detail);
    messages.delete(dead);
    detail.streamParts = detail.streamParts?.filter(part => !part.id.startsWith(`assistant:${dead}:`));
  }
  if (frame.type === "message_end" && message.stopReason === "error") broken.set(detail, id);
  if (frame.type === "message_end") {
    if (!Array.isArray(message.content)) return;
    blocks.clear();
    for (const [index, value] of message.content.entries()) {
      const block = record(value);
      if (block.type === "text" || block.type === "thinking") {
        const content = copy(block[block.type], 30_000);
        if (content) blocks.set(index, { kind: block.type, content });
      }
    }
  } else if (boundary) {
    const index = typeof event.contentIndex === "number" ? event.contentIndex : 0;
    const previous = blocks.get(index)?.content ?? "";
    // A secret can be split over several deltas, so the joined text is checked too.
    const content = boundary[2] === "start" ? "" : boundary[2] === "end" ? copy(event.content, 30_000) ?? previous
      : maskSecrets(previous + (copy(event.delta, 30_000) ?? "")).slice(-30_000);
    blocks.set(index, { kind, content });
  }
  recordParts(detail, [...blocks].map(([index, block]) => ({
    id: `assistant:${id}:${index}`, kind: block.kind, text: block.content,
  })));
  const output = [...messages.values()].flatMap(group => [...group].sort(([a], [b]) => a - b).map(([, block]) => block));
  detail.stream = output.filter(block => block.kind === "text" && block.content).map(block => block.content).join("\n\n").slice(-30_000);
  detail.streamThinking = output.filter(block => block.kind === "thinking" && block.content).map(block => block.content).join("\n\n").slice(-22_000);
}

export function nativeModel(value: unknown) {
  const row = record(value);
  const provider = copy(row.provider, 100), id = copy(row.id, 250);
  if (provider && id) return { ...renamedLocal({ provider, id }), name: copy(row.name) };
}

export function nativeCommands(value: unknown): OmpCommand[] {
  return items(value).flatMap(item => {
    const row = record(item), name = copy(row.name, 180);
    if (!name || !/^[^\s\x00-\x1f\x7f]+$/.test(name)) return [];
    return [{ name, description: copy(row.description, 250), source: copy(row.source, 50),
      aliases: items(row.aliases).flatMap(alias => typeof alias === "string" ? [alias] : []),
      subcommands: items(row.subcommands).slice(0, 100).flatMap(item => {
        const entry = record(item), name = copy(entry.name ?? item, 100);
        return name && /^[^\s\x00-\x1f\x7f]+$/.test(name) ? [{ name, description: copy(entry.description, 250), usage: copy(entry.usage, 180) }] : [];
      }), input: { hint: copy(record(row.input).hint, 180) } }];
  });
}

export const nativeMessages = nativeTranscript;

function dialogFrom(frame: OmpFrame): OmpDialog | undefined {
  const id = frame.id;
  if (!id || id.length > 180) return;
  const method = frame.method;
  if (method !== "select" && method !== "confirm" && method !== "input" && method !== "editor"
    && method !== "ask" && method !== "form" && method !== "open_url") return;
  return {
    id, kind: method, title: copy(frame.title, frame.approval === true ? Infinity : undefined) ?? (method === "open_url" ? "Open sign-in link" : method === "ask" || method === "form" ? "Your input is needed" : "Request"),
    text: copy(frame.message ?? frame.instructions, frame.approval === true ? Infinity : 20000), prefill: copy(frame.prefill, 20000), placeholder: copy(frame.placeholder), secret: frame.secret === true,
    options: items(frame.options).filter((option): option is string => typeof option === "string").slice(0, 1000),
    descriptions: items(frame.optionDetails).map(item => copy(record(item).description)).slice(0, 1000),
    html: copy(frame.html, 125000), url: copy(frame.url, 8192), approval: frame.approval === true,
    checkedIndices: items(frame.checkedIndices).filter((index): index is number => Number.isSafeInteger(index)),
    initialIndex: typeof frame.initialIndex === "number" ? frame.initialIndex : undefined,
    markableCount: typeof frame.markableCount === "number" ? frame.markableCount : undefined,
    selectionMarker: frame.selectionMarker === "checkbox" || frame.selectionMarker === "radio" ? frame.selectionMarker : undefined,
    questions: items(frame.questions).slice(0, 40).flatMap(item => {
      const row = record(item), id = copy(row.id, 180), question = copy(row.question);
      return id && question ? [{ id, question, multi: row.multi === true, recommended: typeof row.recommended === "number" ? row.recommended : undefined, options: items(row.options).slice(0, 100).flatMap(option => {
        const label = copy(record(option).label); return label ? [{ label, description: copy(record(option).description) }] : [];
      }) }] : [];
    }),
  };
}

export function queuedMessages(steering: unknown, followUp: unknown) {
  const list = (value: unknown, type: "steering" | "followUp") => items(value).slice(0, 50)
    .flatMap(item => typeof item === "string" ? [{ text: item.slice(0, 24000), type }] : []);
  return [...list(steering, "steering"), ...list(followUp, "followUp")];
}

function questionTurn(value: unknown): OmpQuestionTurn | undefined {
  const row = record(value), question = copy(row.question, 12000);
  if (!question) return;
  const status = row.status;
  if (status !== "running" && status !== "complete" && status !== "cancelled" && status !== "error" && status !== "interrupted") return;
  return { question, answer: copy(row.answer, 24000) ?? "", status };
}

export function nativeQuestions(value: unknown): OmpQuestion[] {
  return items(value).slice(0, 45).flatMap(item => {
    const row = record(item), id = copy(row.id, 180), turn = questionTurn(item);
    return id && turn ? [{ id, ...turn, followUps: items(row.followUps).slice(-20).flatMap(item => questionTurn(item) ?? []) }] : [];
  });
}

export function applyOmpEvent(detail: OmpChatDetail, frame: OmpFrame, commandOutput: (text: string) => void) {
  const previous = detail.streamActivity;
  applyTranscriptEvent(detail, frame);
  if (detail.streamActivity !== previous) recordParts(detail, (detail.streamActivity ?? [])
    .filter(row => row.kind !== "reasoning" && !previous?.includes(row))
    .map(activity => ({ id: `activity:${activity.id}`, kind: "activity", activity })));
  if (/^(tool_execution_(start|update|end)|tool_stream_update|subagent_(event|lifecycle|progress))$/.test(frame.type)) {
    detail.updatedAt = Date.now();
    detail.writing = false;
  }
  switch (frame.type) {
    case "available_commands_update": detail.commands = nativeCommands(frame.commands); return;
    case "model_changed": detail.model = nativeModel(frame.model) ?? detail.model; return;
    case "thinking_level_changed": detail.thinking = copy(frame.configuredThinkingLevel ?? frame.thinkingLevel, 30) ?? detail.thinking; return;
    case "command_output": {
      const body = copy(frame.text, 60000);
      if (body?.trim()) commandOutput(body);
      return;
    }
    case "notice": detail.retryAt = typeof frame.retryAt === "number" ? frame.retryAt : undefined; detail.status = copy(frame.message); return;
    case "extension_error": detail.status = copy(frame.message ?? frame.error); return;
    case "btw_record": {
      const question = nativeQuestions([frame.record])[0];
      if (question) detail.questions = [question, ...(detail.questions ?? []).filter(item => item.id !== question.id)].slice(0, 45);
      return;
    }
    case "btw_delta": {
      const question = detail.questions?.find(item => item.id === frame.recordId);
      const turn = question?.followUps?.at(-1) ?? question;
      if (turn) turn.answer = (turn.answer + (copy(frame.delta, 24000) ?? "")).slice(-24000);
      return;
    }
    case "queue_update": detail.queuedMessages = queuedMessages(frame.steering, frame.followUp); return;
    case "agent_start":
      detail.busy = true;
      // A goal goes on by itself, so no send clears what the turn before it ended with.
      detail.error = undefined;
      detail.updatedAt = Date.now();
      detail.startedAt ??= detail.updatedAt;
      return;
    case "session_settled": detail.busy = false; detail.writing = false; return;
    case "message_update": case "message_end": streamMessage(detail, frame); return;
    case "extension_ui_request": {
      if (frame.method === "cancel") detail.dialogs = detail.dialogs?.filter(dialog => dialog.id !== frame.targetId);
      else if (frame.method === "set_editor_text") {
        detail.replacement = copy(frame.text, 24000);
        detail.replacementVersion = (detail.replacementVersion ?? 0) + 1;
      } else if (frame.method === "notify" || frame.method === "setStatus" || frame.method === "setWidget") {
        detail.status = copy(frame.message ?? frame.statusText ?? frame.text ?? items(frame.lines).filter(value => typeof value === "string").join("\n"));
      } else {
        const dialog = dialogFrom(frame);
        if (dialog) detail.dialogs = [...(detail.dialogs ?? []), dialog];
      }
    }
  }
}

export function dialogResponse(dialog: OmpDialog, answer: OmpAnswer): Record<string, unknown> {
  if (answer.cancelled === true) return { cancelled: true };
  switch (dialog.kind) {
    case "confirm": if (typeof answer.value === "boolean") return { confirmed: answer.value }; break;
    case "select": if (typeof answer.value === "string" && dialog.options?.includes(answer.value)) return { value: answer.value }; break;
    case "input":
    case "editor": if (typeof answer.value === "string" && answer.value.length <= 24000) return { value: answer.value }; break;
    case "form": if (answer.data && JSON.stringify(answer.data).length <= 100000) return { data: answer.data }; break;
    case "ask": if (Array.isArray(answer.answers) && JSON.stringify(answer.answers).length <= 100000) return { answers: answer.answers }; break;
  }
  throw new OmpError("Answer this request or cancel it.");
}
