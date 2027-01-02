import type { OmpActivity, OmpOutputPart, OmpTranscriptMessage } from "./transcript-api";
import type { ChatImageRef, OmpImage } from "../chat-images-api";
import type { OmpThreadAction, OmpThreadActivity } from "./thread-state";
import type { ComposerMentionRef } from "../composer-mentions-api";
import type { ChatUsage } from "../usage-api";
import type { HarnessId } from "../harness/harness-api";
import type { LearnedItem } from "../learning-api";
import { plain } from "../lib/task-view";
import { typedText } from "../pasted-text";

export interface OmpChat {
  id: string;
  title: string;
  cwd: string;
  updated: number;
  local?: boolean;
  model?: OmpChatModel;
  harness?: HarnessId;
  /** Ryoni wrote this chat file, so deleting it may move the file. Without it a chat is only hidden. */
  own?: boolean;
  /** Where a chat with no project puts its files, when it has one. */
  workdir?: string;
  forkedFrom?: { id: string; title: string; createdAt?: number };
  /** The last turn ended in an error and nothing ran since. Left out when Ryoni does not know. */
  failed?: true;
  /** The owner stopped the last turn and nothing ran since. A chat that failed is never also stopped. */
  stopped?: true;
}

export function displayOmpTitle(title: string, draft?: string) {
  // Terminal icon fonts put decorative glyphs in the Unicode private-use areas.
  const shown = title.replace(/^[\s\p{Co}]+/u, "");
  if (shown === "New conversation" && draft?.trim()) return plain((typedText(draft) || "Pasted text").slice(0, 160)).replace(/^[\s\p{Co}]+/u, "") || "Code snippet";
  return shown || "Conversation";
}

export interface OmpChatModel {
  provider: string;
  id: string;
  name?: string;
  /** Left out, it is the harness the chat already uses. */
  harness?: HarnessId;
}

export interface OmpModelRow extends OmpChatModel {
  current?: boolean;
  role?: string;
  roles?: string[];
  thinking?: string[];
  thinkingLevel?: string;
  overContext?: boolean;
}

export interface OmpCommand {
  name: string;
  source?: string;
  description?: string;
  aliases?: string[];
  input?: { hint?: string };
  subcommands?: { name: string; description?: string; usage?: string }[];
}

export type OmpAnswer = {
  value?: string | boolean | number;
  cancelled?: boolean;
  data?: Record<string, string | number | boolean | string[]>;
  answers?: { id: string; selectedOptions: string[]; customInput?: string }[];
};

export interface OmpDialog {
  id: string;
  kind: "select" | "confirm" | "input" | "editor" | "ask" | "form" | "open_url";
  title: string;
  text?: string;
  placeholder?: string;
  prefill?: string;
  secret?: boolean;
  options?: string[];
  descriptions?: (string | undefined)[];
  questions?: { id: string; question: string; options?: { label: string; description?: string }[]; multi?: boolean; recommended?: number }[];
  url?: string;
  approval?: boolean;
  checkedIndices?: number[];
  markableCount?: number;
  selectionMarker?: "radio" | "checkbox";
  initialIndex?: number;
  html?: string;
}

export interface OmpQuestionTurn {
  question: string;
  answer: string;
  status: "running" | "complete" | "cancelled" | "error" | "interrupted";
}

export interface OmpQuestion extends OmpQuestionTurn {
  id: string;
  followUps?: OmpQuestionTurn[];
}

export interface OmpGoal {
  id?: string;
  objective: string;
  status: "active" | "paused" | "budget-limited";
  tokensUsed: number;
  tokenBudget?: number;
  /** The rest is Ryoni's own goal loop. OMP keeps its goals to itself. */
  round?: number;
  /** Why it is paused, or what it waits for. */
  reason?: string;
  /** It needs the owner: an answer, or a word on what to do next. */
  waiting?: boolean;
  /** When it tries again after an error. */
  retryAt?: number;
}

export type OmpTodoStatus = "pending" | "in_progress" | "completed" | "abandoned";

export interface OmpTodoPhase {
  name: string;
  tasks: { content: string; status: OmpTodoStatus; details?: string }[];
}

export interface OmpLiveState {
  status?: string;
  /** It waits for a limit and tries again then. */
  retryAt?: number;
  busy: boolean;
  startedAt?: number;
  updatedAt?: number;
  writing?: boolean;
  stream?: string;
  streamThinking?: string;
  streamActivity?: OmpActivity[];
  streamParts?: OmpOutputPart[];
}

export interface OmpChatDetail extends OmpLiveState {
  harness?: HarnessId;
  /** Plan first is on: the chat reads and plans, and cannot edit until the owner starts building. */
  plan?: boolean;
  messages: OmpTranscriptMessage[];
  usage?: ChatUsage;
  connected?: boolean;
  model?: OmpChatModel;
  thinking?: string;
  levels?: string[];
  commands?: OmpCommand[];
  dialogs?: OmpDialog[];
  goal?: OmpGoal;
  agents?: OmpSubagent[];
  todoPhases?: OmpTodoPhase[];
  queued?: string;
  queuedImages?: ChatImageRef[];
  queuedMessages?: { text: string; type: "steering" | "followUp" }[];
  status?: string;
  questions?: OmpQuestion[];
  replacement?: string;
  replacementVersion?: number;
  nextChat?: OmpChat;
  error?: string;
  /** What this chat taught Ryoni: the last 20, oldest first, without the undone ones. */
  learned?: LearnedItem[];
}

/** One chat where searched words were said. `prompt` is the message the window opens at. */
export interface OmpMessageHit { chatId: string; title: string; cwd: string; local?: boolean; text: string; prompt?: string }

export interface OmpSubagent { id: string; name: string; status: string; assignment?: string; model?: OmpChatModel;
  startedAt?: number; endedAt?: number; parentId?: string; activity?: string; toolCount?: number; tokens?: number;
}

export type OmpChatRequest =
  | { op: "omp-chats"; refresh?: boolean }
  | { op: "omp-chat-activity" }
  | { op: "omp-chat-organize"; chatId: string; action: OmpThreadAction; until?: number }
  | { op: "omp-chat-delete"; chatIds: string[] }
  | { op: "omp-chat-restore"; chatIds: string[] }
  | { op: "omp-chat-trash" }
  | { op: "omp-chat-purge"; chatId: string }
  | { op: "omp-chat-show-trash"; chatId: string }
  | { op: "omp-chat" | "omp-cancel" | "omp-disconnect"; chatId: string; limit?: number }
  | { op: "omp-connect"; chatId: string; refresh?: boolean; limit?: number }
  | { op: "omp-send"; chatId: string; text: string; images?: OmpImage[]; mentions?: ComposerMentionRef[] }
  | { op: "omp-model-picker"; chatId?: string; query: string; limit?: number; harness?: HarnessId }
  | { op: "omp-chat-model"; chatId: string; model: OmpChatModel; role?: string; thinkingLevel?: string }
  | { op: "omp-chat-thinking"; chatId: string; level: string }
  | { op: "omp-dialog-answer"; chatId: string; dialogId: string; answer: OmpAnswer }
  | { op: "omp-dialog-link"; chatId: string; dialogId: string }
  | { op: "omp-chat-new"; cwd?: string; permission?: "ask" | "full" | "default"; harness?: HarnessId; model?: OmpChatModel; thinkingLevel?: string; plan?: boolean }
  | { op: "omp-chat-question"; chatId: string; action: "ask" | "history" | "stop"; question?: string; recordId?: string }
  | { op: "omp-chat-goal"; chatId: string; action: "get" | "create" | "pause" | "resume" | "drop" | "work"; objective?: string; budget?: number; botId?: string; images?: OmpImage[]; mentions?: ComposerMentionRef[] }
  | { op: "omp-chat-subagents"; chatId: string; agentId?: string; action?: "steer" | "cancel"; text?: string; before?: string }
  | { op: "omp-chat-export"; chatId: string; outputPath: string }
  | { op: "omp-chat-action"; chatId: string; action: "fork" | "rename" | "history" | "navigate" | "clear" | "resume" | "compact" | "plan" | "retry"; value?: string }
  | { op: "omp-chat-queue"; chatId: string; action: "steer" | "follow_up" | "force_steer" | "remove"; text: string; queue?: "steering" | "followUp" }
  | { op: "omp-chat-queue"; chatId: string; action: "force_queue" };

/** Ryoni answers these itself; they never reach a harness client. */
export type LocalChatRequest = Extract<OmpChatRequest, { op: "omp-chat-organize" | "omp-chat-delete" | "omp-chat-restore" | "omp-chat-trash" | "omp-chat-purge" | "omp-chat-show-trash" }>;
export type HarnessChatRequest = Exclude<OmpChatRequest, LocalChatRequest>;

export interface OmpHistoryEntry { id: string; label: string; depth: number; current: boolean; }

/** A chat the owner deleted. `own` says whether Ryoni moved the data or only dropped the row. */
export interface DeletedChat {
  id: string; title: string; cwd: string; deletedAt: number; own: boolean;
  attention?: true; attentionReason?: string; canPurge?: true; draftPreview?: string;
}
export interface ChatTrashFailure { id: string; reason: string }
export type ChatDeleteResult = { id: string; status: "deleted" | "hidden"; chat: DeletedChat } |
  (ChatTrashFailure & { status: "blocked" | "failed"; waiting?: boolean });

export interface OmpChatReply {
  ompChats?: OmpChat[];
  ompDeleted?: DeletedChat[];
  ompRestored?: DeletedChat[];
  ompDeleteResults?: ChatDeleteResult[];
  ompRestoreFailures?: ChatTrashFailure[];
  ompTrashError?: string;
  ompTrash?: DeletedChat[];
  ompLocalHost?: string;
  ompChatActivity?: Record<string, OmpThreadActivity>;
  ompChat?: OmpChatDetail;
  ompStoppedDraft?: string;
  ompStoppedImages?: ChatImageRef[];
  ompStoppedMentions?: ComposerMentionRef[];
  ompModelPicker?: { rows: OmpModelRow[]; recent: number; total: number };
  ompBrowserUrl?: string;
  ompNewChat?: OmpChat;
  ompHistory?: OmpHistoryEntry[];
  ompSubagentsPending?: true;
  ompSubagentEarlier?: boolean;
  ompSubagentLive?: OmpLiveState;
  ompSubagents?: OmpSubagent[];
  ompSubagentMessages?: OmpTranscriptMessage[];
}
