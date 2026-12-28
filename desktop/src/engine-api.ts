import type { BotFilesReply, BotFilesRequest } from "./bot-files-api";
import type { BotAppsReply, BotAppsRequest } from "./connector-app-api";
import type { ChatImageRef, OmpImage } from "./chat-images-api";
import type { BotConnectorReply, BotConnectorRequest } from "./bot-connectors-api";
import type { OmpProjectReply, OmpProjectRequest } from "./projects/project-api";
import type { OmpAuthReply, OmpAuthRequest } from "./harness/omp/auth-api";
import type { Attachment, ModelSelection, Workspace } from "./model";
import type { OmpChatModel, OmpChatReply, OmpChatRequest, OmpMessageHit } from "./chat/chat-api";
import type { OmpLibraryReply, OmpLibraryRequest } from "./harness/omp/library-api";
import type { OmpSettingsCatalog, OmpSettingsRequest } from "./harness/omp/settings-api";
import type { ForgeRequest, ForgeReply } from "./source-control-api";
import type { OmpWorkspaceStatusRequest, OmpWorkspaceStatusReply } from "./projects/workspace-api";
import type { WorkspaceToolsReply, WorkspaceToolsRequest } from "./workspace-tools-api";
import type { ShownMediaReply, ShownMediaRequest } from "./shown-media-api";
import type { ConversationToolsReply, ConversationToolsRequest } from "./conversation-tools-api";
import type { ComposerMentionRef, ComposerMentionReply, ComposerMentionRequest } from "./composer-mentions-api";
import type { UsageReply, UsageRequest } from "./usage-api";
import type { ProwlReply, ProwlRequest } from "./prowl-api";
import type { BotAutomationReply, BotAutomationRequest } from "./bot-automation-api";
import type { VisualBrowserReply, VisualBrowserRequest } from "./visual-browser-api";
import type { VisionMode, VisionReply, VisionRequest } from "./vision-api";
import type { RyoportReply, RyoportRequest } from "./integrations/ryoku/ryoku-native-api";
import type { RyokuAgentReply, RyokuAgentRequest } from "./integrations/ryoku/ryoku-agent-api";
import type { HarnessReply, HarnessRequest } from "./harness/harness-api";
import type { PoolReply, PoolRequest } from "./harness/pool-api";
import type { LocalReply, LocalRequest } from "./harness/local-api";
import type { LearningReply, LearningRequest } from "./learning-api";
import type { SharedMemoryReply, SharedMemoryRequest } from "./shared-memory-api";
import type { OmpTranscriptMessage } from "./chat/transcript-api";

export interface AgentProvider {
  id: string;
  name: string;
  connected: boolean;
  modelCount: number;
}

export interface Snapshot {
  revision: number;
  workspace: Workspace;
  active: string[];
}

export type EngineRequest =
  | import("./team-api").TeamRequest
  | import("./task-flow-api").TaskFlowRequest
  | OmpSettingsRequest | OmpLibraryRequest | OmpChatRequest | OmpAuthRequest | OmpProjectRequest | ForgeRequest | OmpWorkspaceStatusRequest | ConversationToolsRequest | ShownMediaRequest
  | ComposerMentionRequest | UsageRequest | ProwlRequest | BotAutomationRequest | BotConnectorRequest | BotFilesRequest | BotAppsRequest
  | VisualBrowserRequest | RyoportRequest | RyokuAgentRequest | WorkspaceToolsRequest
  | HarnessRequest | PoolRequest | LocalRequest | SharedMemoryRequest | LearningRequest
  | { op: "get" }
  | { op: "chat-alert-view"; chatId?: string }
  | { op: "ryoku-result-file"; action: "check" | "files" | "editor"; path: string; chatId?: string; threadId?: string }
  | { op: "init"; workspace: Workspace }
  | { op: "update"; revision: number; workspace: Workspace }
  | ({ op: "draft"; botId: string; text: string; files?: Attachment[]; background?: boolean } & ({ threadId?: string; newThread?: false } | { newThread: true; threadId?: never }))
  | { op: "send"; botId: string; threadId?: string; text: string; files?: Attachment[]; images?: OmpImage[]; mentions?: ComposerMentionRef[] }
  // Ryoku starts this when the owner presses Ask Doctor.
  | { op: "doctor-start"; about?: "checks" | "update" }
  // The last system check Ryoku saved, so Doctor's first screen can state it without running one.
  | { op: "doctor-findings" }
  // Ryoku sends what the owner said when its own voice commands do not cover it.
  | { op: "voice-ask"; text: string }
  // wait: ms to wait for the job to end before answering with its state
  | { op: "computer-task"; text: string; wait?: number | string; expected?: ComputerTarget | null; reviewedModels?: string[]; mode?: VisionMode | "show"; spoken?: boolean }
  | { op: "computer-control"; action: "pause" | "resume" | "cancel" | "yes" | "no"; expected?: ComputerTarget; question?: string }
  | { op: "computer-status" }
  | VisionRequest
  // What agents use to read a page. Obscura's version when it is installed, else nothing.
  | { op: "agent-browser" }
  // model: "provider/id", or "" to take the first connected provider
  | { op: "computer-settings" }
  | { op: "computer-settings-set"; model: string }
  | { op: "voice-reply"; threadId: string; messageId: string }
  | { op: "chat-image"; image: ChatImageRef; chatId?: string; agentId?: string }
  | { op: "web-image-full"; image: ChatImageRef }
  | { op: "paste-file"; text: string }
  | { op: "omp-prompt-history"; chatId: string; prompt: string }
  | { op: "omp-chat-search"; query: string }
  | { op: "omp-chat-access"; chatId: string; permission: "default" | "ask" | "full" }
  | { op: "bot-chat-access"; botId: string; threadId: string; permission: "default" | "read-only" | "ask" | "full" }
  | { op: "bot-home"; botId: string }
  | { op: "bot-cancel"; threadId: string }
  | { op: "run"; taskId: string; note?: string }
  | { op: "bot-queue"; botId: string; threadId: string; action: "add" | "remove" | "send"; id?: string; text?: string }
  // Small changes for clients that do not hold the workspace, such as Ryoku Kit.
  | { op: "bot-work"; action: "status"; taskId: string; status: "planned" | "done" }
  | { op: "bot-work"; action: "seen"; runId: string }
  | { op: "bot-work"; action: "pause"; botId: string; paused: boolean }
  | { op: "bot-work"; action: "add"; botId?: string; title: string; detail?: string; start?: boolean }
  | { op: "providers" }
  | { op: "bot-model-preview"; selection: ModelSelection; botId?: string }
  | { op: "provider-models"; provider: string }
  | { op: "background-release" | "background-check" }
  | { op: "stop" };

export interface EngineResponse extends Snapshot, HarnessReply, PoolReply, LocalReply, SharedMemoryReply, LearningReply, OmpLibraryReply, OmpChatReply, OmpAuthReply, OmpProjectReply, ForgeReply, OmpWorkspaceStatusReply, WorkspaceToolsReply, ConversationToolsReply, ShownMediaReply, UsageReply, ProwlReply, BotAutomationReply, BotConnectorReply, BotFilesReply, BotAppsReply, RyoportReply, RyokuAgentReply, VisualBrowserReply, VisionReply, Partial<ComposerMentionReply> {
  engineChatAlerts?: boolean;
  ryokuResultFile?: boolean;
  /** The checked file, for Electron to open when no Ryoku app did. It never reaches the renderer. */
  resultFilePath?: string;
  ompPromptHistory?: OmpTranscriptMessage[];
  ompMessageHits?: OmpMessageHit[];
  /** The search ran out of time, so older chats were not read. */
  ompSearchPartial?: boolean;
  chatImage?: string;
  image?: ChatImageRef;
  pastedFile?: string;
  teamId?: string;
  goalId?: string;
  teamError?: string;
  conflict?: boolean;
  threadId?: string;
  draftThread?: import("./model").Thread;
  taskId?: string;
  messageId?: string;
  voiceReply?: { done: boolean; text?: string; failed?: boolean };
  computerTask?: ComputerResult | null;
  agentBrowser?: { obscura?: string };
  computerSettings?: { enabled?: boolean; route?: string[]; model: string; automatic: { provider: string; id: string } | null };
  doctorFindings?: { at: number; checks: number; open: number };
  botTurnBusy?: "conversation" | "automation";
  botHome?: string;
  providers?: AgentProvider[];
  botModel?: OmpChatModel;
  models?: { id: string; name: string }[];
  ompSettings?: OmpSettingsCatalog;
}

export type EngineCall = (request: EngineRequest) => Promise<EngineResponse | undefined>;

export type ComputerState = "working" | "paused" | "done" | "failed" | "cancelled";

/** A desktop action must still address the job and question the owner reviewed. */
export type ComputerTarget = { id: string; state: ComputerState; question?: string };

/** A desktop task the engine's computer-use agent runs, and what it cost. */
export interface ComputerResult {
  id?: string;
  state?: ComputerState;
  goal?: string;
  title?: string;
  plan?: { text: string; done: boolean }[];
  question?: string;
  // the question is whether one step may run: yes or no answers it
  approve?: boolean;
  // the last press is the owner's own: they make it, then the task goes on
  hand?: boolean;
  // showing the owner how, leaving the mouse alone, or only pointing at what it would do
  mode?: "show" | "background" | "dry";
  // when the question turns into a no, in ms since 1970
  until?: number;
  // the last steps in plain words, newest last
  trail?: string[];
  detail?: string;
  // the owner's words went to a job already under way
  steered?: boolean;
  reply: string;
  model: string;
  ms: number;
  steps: number;
  usage: { turns: number; input: number; output: number; cacheRead: number; cacheWrite: number; cost: number };
  jev: { calls: number; inputTokens: number };
}
