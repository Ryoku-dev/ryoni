import type { Assignment, TeamGoal, WorkerTeam } from "./team-api";
import type { BotCharacter } from "./bot-characters";
import type { OmpThreadState } from "./chat/thread-state";
import type { OmpTranscriptMessage } from "./chat/transcript-api";
import type { ChatImageRef } from "./chat-images-api";
import type { ComposerMentionOption, SharedChat } from "./composer-mentions-api";
import type { VisualBrowserPreferences } from "./visual-browser-api";
import type { HarnessId } from "./harness/harness-api";
import type { TaskFlow } from "./task-flow-api";
import type { RyokuPreferences } from "./integrations/ryoku/ryoku-native-api";
import { defaultRyokuPreferences } from "./integrations/ryoku/ryoku-native-api";
import { typedText } from "./pasted-text";

export const chatMessageLimit = 24_000;

export const icons = ["bot", "disk", "memory", "radar", "focus", "shield", "terminal", "wrench", "network", "book", "flame", "compass"] as const;
export type IconName = typeof icons[number];
/** Without a harness it is OMP's. Provider "auto" follows the default, whichever harness that uses. */
export interface ModelSelection { harness?: HarnessId; provider: string; model: string; thinkingLevel?: string }
/** What a bot ran on before it moved to Ryoni. Kept so nothing is lost; `dismissed` hides the notice. */
export interface MovedFrom extends ModelSelection { at: number; dismissed?: boolean }
export const botLevels = ["off", "minimal", "low", "medium", "high", "xhigh"];
/** A bot runs on Ryoni: it follows the shared default, or names a Ryoni model. */
export const botOnRyoni = (bot: ModelSelection) => bot.provider === "auto" || bot.harness === "ryoni";
/** A bot may follow the shared choice. The shared choice itself must name a real harness. */
export const sharedModel: ModelSelection = { provider: "auto", model: "" };
export const ryoniAuto: ModelSelection = { harness: "ryoni", provider: "pool", model: "auto" };
/** What a new workspace starts on; see isRyoniDefault. */
export const ryoniDefault: ModelSelection = { harness: "ryoni", provider: "pool", model: "default" };
const commonProviderNames = new Map([["auto", "Default for bots"], ["ollama", "Ollama"], ["openai", "OpenAI"],
  ["openai-codex", "OpenAI Codex"], ["anthropic", "Anthropic"], ["google", "Google"], ["github-copilot", "GitHub Copilot"],
  ["openrouter", "OpenRouter"], ["deepseek", "DeepSeek"], ["pool", "Ryoni"], ["opencode", "OpenCode"]]);

export function providerName(id: string) {
  // A custom server's id is "custom." and its name, so the name is what to show.
  if (id.startsWith("custom.")) return id.slice(7);
  return commonProviderNames.get(id) ?? id.split("-").map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
}
export const knowledgeSources = {
  prowl: ["Prowl", "Code discovery and source references"],
  vault: ["Ryoku vault", "Machine context and Ryoku guidance"],
  commands: ["Command help", "Documentation from installed commands"],
} as const;
export const capabilityLabels = {
  system: "System status",
  storage: "Storage summaries",
  packages: "Package information",
  knowledge: "Ryoku documentation",
} as const;
export type Capability = keyof typeof capabilityLabels;
export const permissionLabels = { "read-only": "Read-only tools", ask: "Ask for approval", full: "Full access" } as const;
export type Permission = keyof typeof permissionLabels;
export type ProjectChatAccess = Exclude<Permission, "read-only">;
export interface ChatReading {
  size?: "compact" | "standard" | "large";
  activity?: "summary" | "expanded" | "quiet";
  wrapCode?: boolean;
}
export type AlertMode = "off" | "notifications" | "sound" | "both";
export const isAlertMode = (value: unknown): value is AlertMode => value === "off" || value === "notifications" || value === "sound" || value === "both";

export interface Preferences {
  chatAlerts?: AlertMode;
  reading?: ChatReading;
  sharedModel: ModelSelection;
  /** The default for bots before it moved to Ryoni. */
  sharedModelMovedFrom?: MovedFrom;
  knowledge: Record<keyof typeof knowledgeSources, boolean>;
  ompAutoSettleDays?: number | null;
  prowlEnabled?: boolean;
  preferRtk?: boolean;
  visualBrowser?: VisualBrowserPreferences;
  ryoku?: RyokuPreferences;
  /** Light or dark as the system is. `theme` keeps the last pick for when it is off. */
  systemTheme?: boolean;
}

export const defaultPreferences: Preferences = {
  sharedModel: ryoniDefault,
  knowledge: { prowl: false, vault: false, commands: false },
  prowlEnabled: true,
  preferRtk: true,
  // The engine reads these with `=== true` and Settings with `!== false`, so a new workspace
  // has to name them or the two disagree until something writes.
  ryoku: defaultRyokuPreferences,
};

export const controllerBotId = "controller";
export const doctorBotId = "doctor";
export const settingsBotId = "settings";
/** Bots that look after the desktop, not after the owner's work: no memory of the owner, no voice, no tasks. */
export const desktopBot = (bot: { id: string }) => bot.id === doctorBotId || bot.id === settingsBotId;
/** Controller hands work out and the desktop's own bots only answer, so none of them is given a goal or a task. */
export const takesTasks = (bot: { id: string }) => bot.id !== controllerBotId && !desktopBot(bot);

// Earlier versions stored read-only on Controller but prompted for every management action.
export const botAccess = (bot: Bot) => bot.id === controllerBotId && bot.permission === "read-only" ? "ask" : bot.permission;

export interface SpeechProfile {
  speakerLanguage: string;
  speakerSpeed: number;
  speakerVoice: "standard" | "f3" | "m3";
}

export interface Bot extends ModelSelection {
  /** Optional project for local work. Bot documents and sessions stay in its private folder. */
  project?: string;
  voice?: SpeechProfile;
  id: string;
  name: string;
  jobTitle?: string;
  purpose: string;
  icon: IconName;
  character?: BotCharacter;
  instructions: string;
  systemPrompt: string;
  memory: string;
  memoryUse?: "all" | "chat" | "off";
  permission: Permission;
  capabilities: Capability[];
  /** Holds scheduled, manual and team work. Its chats still answer. */
  paused?: boolean;
  /** Set once, when the bot moved to Ryoni from another harness. */
  movedFrom?: MovedFrom;
}

export interface Attachment {
  id: string;
  name: string;
  size: number;
  path?: string;
}

export interface Message {
  id: string;
  role: "user" | "bot" | "event";
  text: string;
  at: number;
  files?: Attachment[];
  images?: ChatImageRef[];
  taskId?: string;
  approvalId?: string;
  workerIds?: string[];
  preview?: boolean;
  /** A link in this bot's library. Never used as prompt context. */
  bookmarked?: boolean;
  source?: "agent" | "connector";
  model?: { provider: string; id: string };
  tool?: "storage-review";
  run?: "manual" | "scheduled" | "connector";
  /** The routine that posted this, by the name the owner gave it. Only with run "scheduled". */
  routine?: string;
  failed?: boolean;
  /** What the owner attached to this message. */
  references?: ComposerMentionOption[];
  skill?: { name: string; text: string };
}

export interface Thread {
  id: string;
  botId: string;
  title: string;
  messages: OmpTranscriptMessage[];
  draft: string;
  files: Attachment[];
  permission?: Permission;
  /** Messages to send when the current reply ends. */
  queued?: { id: string; text: string }[];
}

export const taskStatusLabels = {
  planned: "Planned", working: "In progress", waiting: "Waiting",
  review: "Needs review", done: "Done", canceled: "Canceled",
} as const;
export type TaskStatus = keyof typeof taskStatusLabels;
export interface Task {
  assignment?: Assignment;
  id: string;
  botId: string;
  title: string;
  detail: string;
  status: TaskStatus;
  threadId?: string;
  messageId?: string;
  action?: "storage-review" | "prompt";
  /** Set while the engine is running this task. */
  running?: { at: number; threadId: string };
  /** Set when the owner handed the task over, so Controller finds the bot and checks the result. */
  flow?: TaskFlow;
}

export const cadences = ["Hourly", "Daily", "Weekdays", "Weekly", "Once", "Cron", "RRULE"] as const;
export type Cadence = typeof cadences[number];
export const weekdays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;
export interface Routine {
  sourceChatId?: string;
  goalId?: string;
  id: string;
  botId: string;
  taskId: string;
  cadence: Cadence;
  time: string;
  day: string;
  paused: boolean;
  startsOn?: string;
  expression?: string;
  /** "inbox" runs in its own conversation like "new" and leaves a result row in the Inbox. */
  destination?: "thread" | "new" | "inbox";
  nextAt?: number;
  completed?: boolean;
}

export const routineDestination = (value: unknown): NonNullable<Routine["destination"]> => value === "new" || value === "inbox" ? value : "thread";

export interface Run {
  id: string;
  botId: string;
  taskId: string;
  threadId: string;
  at: number;
  routineId?: string;
  failed?: boolean;
  /** A good run of an Inbox routine: its result waits in the Inbox until the owner dismisses it. */
  inbox?: boolean;
  /** The owner dismissed this result from the inbox. */
  seen?: boolean;
}

export interface Approval {
  id: string;
  botId: string;
  title: string;
  detail: string;
  status: "pending" | "allowed" | "denied";
}

export interface Workspace {
  teams?: WorkerTeam[];
  archivedRooms?: Pick<WorkerTeam, "id" | "name" | "members" | "posts">[];
  goals?: TeamGoal[];
  version: 2;
  bots: Bot[];
  threads: Thread[];
  tasks: Task[];
  routines: Routine[];
  runs: Run[];
  approvals: Approval[];
  selectedBot: string;
  selectedThreads: Record<string, string>;
  theme: "dark" | "light";
  preferences: Preferences;
  ompProjects?: string[];
  hiddenOmpProjects?: string[];
  ompThreadStates?: Record<string, OmpThreadState>;
  ompChatAccess?: Record<string, ProjectChatAccess>;
  ompDrafts?: Record<string, string>;
  /** Chats the owner shared, by the conversation that may read them. Only the engine changes this. */
  sharedChats?: Record<string, SharedChat[]>;
  /** Work the owner deleted before it was finished, until the chat that asked for it is told. Only the engine changes this. */
  deletedWork?: { taskId: string; title: string; sourceChat: string; lifted?: boolean }[];
  /** Ryoni gave this Ryoku desktop its Doctor. Only the engine changes this. */
  doctorAdded?: boolean;
  /** The same for its Settings bot, once Settings can be asked. */
  settingsBotAdded?: boolean;
  /** Ryoni moved this workspace to the companion look default. Top level: an older build keeps it. */
  ryokuDefaults?: number;
  /** The owner answered the one-time Ryoku integration card either way. It is never shown again. */
  ryokuInvite?: number;
}

export function newBot(): Bot {
  return {
    id: crypto.randomUUID(), name: "", purpose: "", icon: "bot",
    instructions: "", systemPrompt: "", memory: "", capabilities: ["system", "knowledge"],
    ...sharedModel, permission: "full", memoryUse: "chat",
  };
}

// A title that was cut may not stop on one of these: "for our shop door with the" says nothing more than without them.
const danglers = /^(?:the|an?|and|or|but|then|so|with|without|of|to|for|from|in|into|on|at|by|as|that|which|when|if|my|your|our|their|its|his|her|this|these|is|are|be)$/i;
const joins = /^(?:and|or|but|then)$/i;

/** A chat's list title from its first prompt: the first sentence, at most 40 characters, cut where a phrase can end. */
export function titleFromPrompt(text: string) {
  // A link is one long word. Its host says where it goes and leaves room for the rest.
  const line = (typedText(text) || (text.trim() && "Pasted text")).split("\n")[0].trim().replace(/\[([^\]]+)\]\([^)\s]+\)/g, "$1").replace(/\bhttps?:\/\/(?:www\.)?([^\s/?#]+)[^\s]*?([.,!?)]*)(?=\s|$)/gi, "$1$2");
  const sentence = line.match(/^.*?[.!?](?=\s|$)/)?.[0].replace(/[.!?]+$/, "") || line;
  if (sentence.length <= 40) return sentence;
  const cut = sentence.slice(0, 40);
  const space = cut.lastIndexOf(" ");
  const whole = (sentence[40] === " " || space < 1 ? cut : cut.slice(0, space)).trim();
  const words = whole.split(/\s+/);
  while (words.length > 2 && danglers.test(words.at(-1)!)) words.pop();
  // "… and add" lost its object with the cut, so the half that is whole stands alone.
  if (words.length > 4 && joins.test(words.at(-2)!)) words.splice(-2);
  return words.join(" ").replace(/[,;:]+$/, "");
}

export function newThread(botId: string): Thread {
  return { id: crypto.randomUUID(), botId, title: "New conversation", messages: [], draft: "", files: [] };
}

export function newTask(botId: string): Task {
  return { id: crypto.randomUUID(), botId, title: "", detail: "", status: "planned" };
}

export function newRoutine(botId: string, taskId = ""): Routine {
  return { id: crypto.randomUUID(), botId, taskId, cadence: "Daily", time: "09:00", day: "Monday", paused: false };
}

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

export function formatTime(at: number) {
  return timeFormat.format(at);
}

export function routineLabel(routine: Routine) {
  if (routine.cadence === "Hourly") return "Every hour";
  if (routine.cadence === "Cron" || routine.cadence === "RRULE") return routine.cadence;
  if (routine.cadence === "Once") return `${routine.startsOn ?? "Once"} at ${routine.time}`;
  const at = new Date(`2000-01-01T${routine.time}`).getTime();
  const schedule = routine.cadence === "Weekly" ? routine.day : routine.cadence;
  return Number.isFinite(at) ? `${schedule} at ${formatTime(at)}` : schedule;
}

export function replaceById<T extends { id: string }>(items: T[], item: T): T[] {
  return items.some(existing => existing.id === item.id)
    ? items.map(existing => existing.id === item.id ? item : existing)
    : [...items, item];
}
