import type { OmpChatDetail, OmpDialog, OmpGoal, OmpLiveState, OmpQuestion, OmpQuestionTurn, OmpSubagent, OmpTodoPhase } from "./chat-api";
import type { LearnedItem } from "../learning-api";
import type { OmpActivity, OmpOutputPart, OmpTranscriptMessage } from "./transcript-api";

/**
 * Keep a message's visible content bounded. A single tool output or pasted file can be
 * many MB, and a retained chat can contain several of them; capping each one keeps the
 * renderer heap proportional to the number of messages rather than to the largest payload.
 */
const MAX_MESSAGE_TEXT = 4_000;
const MAX_SEQUENCE_TEXT = 4_000;
const MAX_STREAM_TEXT = 4_000;
const MAX_STREAM_THINKING = 2_000;
const MAX_ACTIVITY_OUTPUT = 2_000;
const MAX_ACTIVITY_TEXT = 1_000;

function flatten(value: string) {
  try { return new TextDecoder().decode(new TextEncoder().encode(value)); } catch { return value; }
}

function trimmed(value: string | undefined, limit: number): string | undefined {
  if (!value || value.length <= limit) return value;
  const cut = value.slice(0, limit);
  return `${flatten(cut)}\n\n[Output trimmed: kept ${limit.toLocaleString()} of ${value.length.toLocaleString()} characters]`;
}

function sameMessage(a: OmpTranscriptMessage | undefined, b: OmpTranscriptMessage) {
  return !!a && a.id === b.id && a.at === b.at && a.text === b.text && a.endedAt === b.endedAt && a.stopped === b.stopped &&
    (a.activity?.length ?? 0) === (b.activity?.length ?? 0) &&
    (a.activity ?? []).every((item, index) => {
      const other = b.activity![index];
      return item.state === other.state && (item.output?.length ?? 0) === (other.output?.length ?? 0) &&
        (item.summary?.length ?? 0) === (other.summary?.length ?? 0) && (item.error?.length ?? 0) === (other.error?.length ?? 0) &&
        (item.children?.length ?? 0) === (other.children?.length ?? 0);
    }) &&
    (a.sequence?.length ?? 0) === (b.sequence?.length ?? 0);
}

function compactActivity(activity: OmpActivity): OmpActivity {
  const next = { ...activity };
  if (activity.summary) next.summary = trimmed(activity.summary, MAX_ACTIVITY_TEXT);
  if (activity.error) next.error = trimmed(activity.error, MAX_ACTIVITY_TEXT);
  if (activity.output) next.output = trimmed(activity.output, MAX_ACTIVITY_OUTPUT);
  if (activity.children?.length) next.children = activity.children.map(compactActivity);
  return next;
}

function compactMessage(message: OmpTranscriptMessage, previous?: OmpTranscriptMessage, seen = new WeakSet<OmpTranscriptMessage>()): OmpTranscriptMessage {
  if (previous && sameMessage(previous, message)) return previous;
  if (seen.has(message)) return message;
  seen.add(message);

  const next: OmpTranscriptMessage = { ...message };
  next.text = trimmed(message.text, MAX_MESSAGE_TEXT) ?? "";
  if (message.activity?.length) next.activity = message.activity.map(compactActivity);
  if (message.sequence?.length) {
    next.sequence = message.sequence.map((entry): NonNullable<OmpTranscriptMessage["sequence"]>[number] => entry.kind === "text"
      ? { kind: "text", text: trimmed(entry.text, MAX_SEQUENCE_TEXT) ?? "" }
      : entry);
  }
  if (message.goalDone?.evidence) {
    next.goalDone = { ...message.goalDone, evidence: trimmed(message.goalDone.evidence, MAX_ACTIVITY_TEXT) ?? "" };
  }
  if (message.skill?.text) next.skill = { ...message.skill, text: trimmed(message.skill.text, MAX_ACTIVITY_TEXT) ?? "" };
  if (message.references?.length) {
    // Mentions carry small metadata, but keep them from pulling large payloads if a future
    // entry ever adds text. The list is still rebuilt in place for the same reason as above.
    next.references = message.references.map((reference): NonNullable<OmpTranscriptMessage["references"]>[number] => ({ ...reference }));
  }
  return next;
}

const MAX_DETAIL_TEXT = 4_000;

function compactDialog(dialog: OmpDialog): OmpDialog {
  return {
    ...dialog,
    title: trimmed(dialog.title, MAX_DETAIL_TEXT) ?? "",
    text: trimmed(dialog.text, MAX_DETAIL_TEXT),
    placeholder: trimmed(dialog.placeholder, MAX_DETAIL_TEXT),
    prefill: trimmed(dialog.prefill, MAX_DETAIL_TEXT),
    html: trimmed(dialog.html, MAX_DETAIL_TEXT),
    options: dialog.options?.map(option => trimmed(option, MAX_DETAIL_TEXT) ?? ""),
    descriptions: dialog.descriptions?.map(description => trimmed(description, MAX_DETAIL_TEXT)),
    questions: dialog.questions?.map(question => ({
      ...question,
      question: trimmed(question.question, MAX_DETAIL_TEXT) ?? "",
      options: question.options?.map(option => ({
        ...option,
        label: trimmed(option.label, MAX_DETAIL_TEXT) ?? "",
        description: trimmed(option.description, MAX_DETAIL_TEXT),
      })),
    })),
  };
}

function compactQuestionTurn(turn: OmpQuestionTurn): OmpQuestionTurn {
  return {
    ...turn,
    question: trimmed(turn.question, MAX_DETAIL_TEXT) ?? "",
    answer: trimmed(turn.answer, MAX_DETAIL_TEXT) ?? "",
  };
}

function compactQuestion(question: OmpQuestion): OmpQuestion {
  return {
    ...compactQuestionTurn(question),
    id: question.id,
    followUps: question.followUps?.map(compactQuestionTurn),
  };
}

export function compactLiveState<T extends OmpLiveState>(state: T): T {
  const next = { ...state } as T & OmpLiveState;
  if (state.stream) next.stream = trimmed(state.stream, MAX_STREAM_TEXT) ?? "";
  if (state.streamThinking) next.streamThinking = trimmed(state.streamThinking, MAX_STREAM_THINKING) ?? "";
  if (state.streamActivity?.length) next.streamActivity = state.streamActivity.map(compactActivity);
  if (state.streamParts?.length) {
    next.streamParts = state.streamParts.map((part): OmpOutputPart => {
      if (part.kind === "text" || part.kind === "thinking") {
        return { ...part, text: trimmed(part.text, MAX_STREAM_TEXT) ?? "" };
      }
      if (part.kind === "prompt") return { ...part, message: compactMessage(part.message) };
      if (part.kind === "activity") return { ...part, activity: compactActivity(part.activity) };
      return part as OmpOutputPart;
    });
  }
  return next as T;
}

function compactGoal(goal: OmpGoal): OmpGoal {
  return {
    ...goal,
    objective: trimmed(goal.objective, MAX_DETAIL_TEXT) ?? "",
    reason: trimmed(goal.reason, MAX_DETAIL_TEXT),
  };
}

function compactTodoPhase(phase: OmpTodoPhase): OmpTodoPhase {
  return {
    ...phase,
    name: trimmed(phase.name, MAX_DETAIL_TEXT) ?? "",
    tasks: (phase.tasks ?? []).map(task => ({
      ...task,
      content: trimmed(task.content, MAX_DETAIL_TEXT) ?? "",
      details: trimmed(task.details, MAX_DETAIL_TEXT),
    })),
  };
}

function compactAgent(agent: OmpSubagent): OmpSubagent {
  return {
    ...agent,
    name: trimmed(agent.name, MAX_DETAIL_TEXT) ?? "",
    assignment: trimmed(agent.assignment, MAX_DETAIL_TEXT),
    activity: trimmed(agent.activity, MAX_DETAIL_TEXT),
  };
}

function compactLearned(item: LearnedItem): LearnedItem {
  return {
    ...item,
    title: trimmed(item.title, MAX_DETAIL_TEXT) ?? "",
    before: trimmed(item.before, MAX_DETAIL_TEXT),
    after: trimmed(item.after, MAX_DETAIL_TEXT),
  };
}

export function compactDetail<T extends OmpChatDetail>(detail: T, previous?: OmpChatDetail): T {
  const next = compactLiveState(detail);
  const compacted: OmpChatDetail = {
    ...next,
    messages: compactMessages(detail.messages, previous?.messages),
    thinking: trimmed(detail.thinking, MAX_DETAIL_TEXT),
    queued: trimmed(detail.queued, MAX_DETAIL_TEXT),
    queuedMessages: detail.queuedMessages?.map(message => ({
      ...message,
      text: trimmed(message.text, MAX_DETAIL_TEXT) ?? "",
    })),
    dialogs: detail.dialogs?.map(compactDialog),
    questions: detail.questions?.map(compactQuestion),
    goal: detail.goal ? compactGoal(detail.goal) : detail.goal,
    todoPhases: detail.todoPhases?.map(compactTodoPhase),
    agents: detail.agents?.map(compactAgent),
    learned: detail.learned?.map(compactLearned),
    replacement: trimmed(detail.replacement, MAX_DETAIL_TEXT),
  };
  return compacted as T;
}

export function compactMessages(messages: readonly OmpTranscriptMessage[], previous?: readonly OmpTranscriptMessage[]): OmpTranscriptMessage[] {
  if (!previous?.length) return messages.map(message => compactMessage(message));
  const before = new Map(previous.map(message => [message.id, message]));
  return messages.map(message => compactMessage(message, before.get(message.id)));
}