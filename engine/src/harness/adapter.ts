import type { OmpAnswer, OmpCommand, OmpTodoPhase } from "../../../desktop/src/chat/chat-api";
import type { HarnessId, HarnessModel, RyoniProvider } from "../../../desktop/src/harness/harness-api";
import type { ProjectChatAccess } from "../../../desktop/src/model";
import type { ToolOwner } from "./tool-server";
import type { ChatImageBlock } from "../chat-images";

export type ToolContent = { type: "text"; text: string } | ChatImageBlock;
export interface ToolResult { content: ToolContent[]; isError?: boolean; details?: Record<string, unknown> }
export type Choice = { provider: string; id: string };

export const exactly = (held: string[], only: string[]) => held.length === only.length && only.every(name => held.includes(name));

export interface HarnessStart {
  cwd: string;
  /** The program's own session to continue. */
  resume?: string;
  /** What that session had cost so far. Claude Code counts on from there. */
  spent?: number;
  model?: Choice;
  effort?: string;
  /** undefined follows the program's own settings. */
  access?: ProjectChatAccess;
  instructions: string;
  /** "none" leaves only Ryoni's tools, for bots and side questions. "web" adds a web search, where the program has one. */
  builtins: "all" | "web" | "none";
  /** The session must hold exactly these tools, or it does not start. Ryoni and Pi check it. */
  only?: string[];
  /** Replaces the program's own system prompt. Bots have one of their own. */
  persona?: boolean;
  /** Chat is the general assistant with no project; Code keeps the coding rules. Only Ryoni's own harness reads it. */
  kind?: "chat" | "code";
  /** True while the owner asked to plan first: no edits, and a question before any shell command. Read on every call. */
  plan?: () => boolean;
  /** True while the chat works on a goal, so no turn of it is asked to wind up and answer. */
  goal?: () => boolean;
  /** A bot on assigned work nobody watches: Ryoni gives it a wider step budget before it asks to answer. */
  assigned?: boolean;
  tools: { url: string; token: string; owner?: ToolOwner };
  ephemeral?: boolean;
  /** Oni Helper's one-off turn: refuse to start rather than save it or load the user's own setup,
   *  and keep the program's error for Oni Helper's fixed messages. Side questions are only ephemeral. */
  strict?: boolean;
  signal?: AbortSignal;
  skills: string[];
}

export interface Approval { title: string; detail?: string; lasting?: boolean }
export interface Question { id: string; question: string; options?: { label: string; description?: string }[]; multi?: boolean }

/** What a running program tells Ryoni. Tool names follow OMP's, so the transcript reads the same in every harness. */
export interface HarnessEvents {
  native(id: string, file?: string): void;
  /** The model starts a new answer, so anything sent during the last one has been read. */
  step(): void;
  delta(kind: "text" | "thinking", block: string, text: string): void;
  block(kind: "text" | "thinking", block: string, text: string): void;
  toolStart(tool: { id: string; name: string; args: Record<string, unknown> }): void;
  toolUpdate(id: string, text: string): void;
  toolEnd(id: string, result: ToolResult): void;
  usage(usage: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; cost?: number; context?: number; window?: number; routed?: string }): void;
  subagent(type: "subagent_lifecycle" | "subagent_progress" | "subagent_event", payload: Record<string, unknown>): void;
  commands(commands: OmpCommand[]): void;
  todos(phases: OmpTodoPhase[]): void;
  status(text?: string): void;
  /** The program starts its answer again after a failed try: what that try wrote is no part of the answer. */
  retried?(): void;
  compacted?(manual: boolean, result: unknown): void;
  approve(request: Approval): Promise<"once" | "always" | "deny">;
  ask(title: string, questions: Question[]): Promise<NonNullable<OmpAnswer["answers"]> | undefined>;
  end(result: { error?: string; aborted?: boolean }): void;
  closed(reason?: string): void;
}

export interface HarnessRun {
  pid?: number;
  historyBytes?: number;
  subagents?: {
    list(): unknown[];
    messages(id: string): unknown[];
    steer(id: string, message: string): Promise<void>;
    cancel(id: string): Promise<void>;
  };
  stale?(): boolean;
  send(text: string, images: ChatImageBlock[], ownerText?: string): Promise<void>;
  /** Shortens what the model remembers of this chat, with the program's own summary. */
  compact?(): Promise<void>;
  /** Adds to the turn that is already running. Without it, Ryoni waits for the turn to end. */
  steer?(text: string): Promise<void>;
  /** Pending steering still owned by the harness, available to restore on Stop. */
  pendingSteering?(clear?: boolean): readonly string[];
  interrupt(): Promise<void>;
  close(): Promise<void>;
}

export interface HarnessProbe {
  installed: boolean;
  version?: string;
  signedIn?: boolean;
  account?: string;
  connections?: RyoniProvider[];
  emberNote?: string;
  models: HarnessModel[];
  problem?: string;
}

export interface HarnessAdapter {
  id: Exclude<HarnessId, "omp">;
  command?: string;
  install: string[];
  signIn?: string;
  probe(signal?: AbortSignal): Promise<HarnessProbe>;
  start(options: HarnessStart, events: HarnessEvents): Promise<HarnessRun>;
}

export const text = (value: string): ToolContent[] => value ? [{ type: "text", text: value.slice(0, 60_000) }] : [];
export const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
export const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
export const string = (value: unknown) => typeof value === "string" ? value : undefined;
export const count = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
