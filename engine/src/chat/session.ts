import { randomUUID } from "node:crypto";
import { lstat, mkdtemp, rm } from "node:fs/promises";
import { homedir, hostname, tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { OmpChat, OmpChatDetail, OmpChatModel, OmpChatReply, OmpChatRequest, HarnessChatRequest, OmpGoal, OmpHistoryEntry, OmpLiveState, OmpModelRow, OmpSubagent, OmpTodoPhase } from "../../../desktop/src/chat/chat-api";
import type { OmpTranscriptMessage } from "../../../desktop/src/chat/transcript-api";
import type { ComposerMentionRef } from "../../../desktop/src/composer-mentions-api";
import { chatMessageLimit, type Message, type ProjectChatAccess } from "../../../desktop/src/model";
import type { OmpThreadActivity } from "../../../desktop/src/chat/thread-state";
import { checkpoint, continuationConfig, interruptedChats, onlyTurn, recoveryAction, revivalContext, stopCheckpoints, type InterruptedChat } from "../harness/omp/recovery";
import { childSessions, findOmpChat, loadOmpForkOrigin, ompChats, publicEntry, readOmpMessages, rememberOmpChat, shortTitle, type Entry } from "./saved-chats";
import { deletingChats, refuseDeletingChat, trashedChatIds } from "./chat-trash";
import { harnessNames, type HarnessId } from "../../../desktop/src/harness/harness-api";
import { ChatWriter } from "../harness/chat-file";
import { chatHarness, defaultHarness, harnessOf, nativeFiles, saveChatError, saveChatGoal, updateChatHarness } from "../harness/chat-state";
import { firstModel, newHarnessEntry, openHarnessChat } from "../harness/open-chat";
import { harnessModels, readyModels, usableHarness } from "../harness/registry";
import { applyOmpEvent, clearOmpLiveOutput, copy, dialogResponse, nativeCommands, nativeMessages, nativeModel, nativeQuestions, queuedMessages } from "./events";
import { modelKey, openOmp, openOmpCatalog, OmpDisconnected, OmpError, OmpModelUnavailable, type OmpClient } from "../harness/omp/client";
import { projectDirectory } from "../projects/projects";
import { endTurn, rememberTurn } from "../turn-undo";
import { engineHome } from "../paths";
import { learnedIn } from "../learning/learning";
import { learnedSkills } from "../learning/skills";
import { readNotes } from "../shared-memory";
import { markGone, type LearnedItem } from "../../../desktop/src/learning-api";
import { approveOwnTool, installHostTools, type HostTool } from "./host-tools";
import { mentionBlock, turnContext } from "../attachment-context";
import { desktop, forgetDesktop } from "../desktop";
import type { RyokuFeatures } from "../integrations/ryoku";
import { pendingConversationApprovals } from "../conversation-approvals";
import { updateStagedOmpChat } from "./staged-chats";
import { nativeChatUsage, savedChatUsage } from "../harness/omp/usage/usage";
import { saveChatImages } from "../chat-images";
import { endSecretTurn } from "../secret-requests";
import { displayUserText, keepStopMark } from "./transcript";
import { exportChat } from "./export";

type State = { sessionId?: string; sessionFile?: string; sessionName?: string; model?: unknown;
  goal?: { goal?: unknown } | null; todoPhases?: unknown; configuredThinkingLevel?: string; thinkingLevel?: string; thinkingLevels?: string[]; isStreaming?: boolean; isSettled?: boolean; queuedMessages?: { steering?: string[]; followUp?: string[] } };
type NativeSubagent = { id?: string; description?: string; parentToolCallId?: string; status?: string; assignment?: string; task?: string;
  progress?: { id?: string; assignment?: string; task?: string; toolCount?: number; tokens?: number; durationMs?: number; stage?: string; currentTool?: string; status?: string; resolvedModel?: string; resolvedModelIdentity?: string } };
type Session = { entry: Entry; harness: HarnessId; client: OmpClient; detail: OmpChatDetail; events: Message[]; controller?: AbortController;
  commandOutput?: Message; ownerPrompt?: string; unsentDraft?: string; opening?: Promise<void>; bound: boolean; loaded: boolean; pending: boolean; touched: number; detached: boolean;
  childPaths: Map<string, string>; childLive: Map<string, OmpChatDetail>; owners: Map<string, string>;
  goalStarting?: boolean; goalTimer?: ReturnType<typeof setTimeout>; goalHalted?: boolean; recovering?: boolean; stopped?: boolean;
  subagents: Set<string>; roster: Map<string, OmpSubagent>; changedAt?: number; usageChecked?: number; usagePending?: Promise<void>; usageAgain?: boolean; beforeCompaction?: number;
  interrupting?: "stop" | "force"; interruptions?: number; hostRevision?: string; disposeHost?: () => void; access?: ProjectChatAccess;
  hostDesktop?: boolean; unsentMentions?: ComposerMentionRef[] };
const sessions = new Map<string, Promise<Session>>();
const closing = new Map<string, Promise<void>>();
// A chat whose harness or model is being changed. Opening it meanwhile would start the old harness again,
// and a refresh would close the session the change just opened, under its request.
const switching = new Map<string, Promise<unknown>>();
const errors = new Map<string, string>();
const redirects = new Map<string, OmpChat>();
const storedEvents = new Map<string, Message[]>();
const liveListeners = new Map<string, Set<() => void>>();
let onAttention: (id: string) => void = () => undefined;
type HostFeatures = { prowl: boolean; visualBrowser: boolean; connectors: boolean; ryoku?: RyokuFeatures };
type ChatTools = (getChat: () => OmpChat, features: HostFeatures, ownerPrompt: () => string | undefined, turn: () => number | undefined, signal: AbortSignal) => Promise<HostTool[]>;
let conversationHost: { preamble: (cwd: string, harness?: HarnessId, kind?: "chat" | "code") => string | Promise<string>; features: () => Promise<HostFeatures>; tools: ChatTools } | undefined;
let chatAccess: (chatId: string) => ProjectChatAccess | undefined = () => undefined;
let saveInitialAccess: (chatId: string, access: ProjectChatAccess) => Promise<void> = async () => {};
const errorText = (error: unknown) => error instanceof OmpError ? error.message : "Ryoni could not complete this request.";

/** Ryoni runs the goals of every harness but OMP, which has its own loop. */
const ownGoal = (session: Session) => session.harness === "omp" ? undefined : session.detail.goal;

function isWorking(session: Session) {
  // A goal is at work between its rounds too, so Stop stays there and nothing closes the chat under it.
  return !!(session.detail.busy || session.goalStarting || ownGoal(session)?.status === "active" || session.subagents.size || session.detail.queuedMessages?.length ||
    session.detail.questions?.some(question => (question.followUps?.at(-1) ?? question).status === "running") ||
    session.interrupting || (session.pending && session.detail.status !== "Opening conversation…"));
}

function canClose(session: Session) {
  return !session.pending && !isWorking(session) && !session.detail.dialogs?.length;
}

function closeSession(session: Session) {
  const id = session.entry.id;
  const previous = closing.get(id);
  if (previous) return previous;
  const done = session.client.close().finally(() => { closing.delete(id); });
  closing.set(id, done);
  sessions.delete(id);
  return done;
}

export function trackOmpAttention(callback: (id: string) => void) { onAttention = callback; }
let onFinished = (_id: string) => {};
export function trackOmpFinished(callback: (id: string) => void) { onFinished = callback; }
let onCompacted = (_id: string) => {};
export function trackOmpCompacted(callback: (id: string) => void) { onCompacted = callback; }

/** Delete closes the harness client first: a live run still holds its own chat file. */
export async function dropChatSession(chatId: string) {
  await closing.get(chatId);
  const handle = sessions.get(chatId);
  if (!handle) return;
  const session = await handle.catch(() => undefined);
  if (!session) { sessions.delete(chatId); return; }
  if (session.pending && session.detail.status === "Opening conversation…") throw new OmpError("Wait for this conversation to open, then try again.");
  if (!canClose(session)) throw new OmpError("Stop this conversation before deleting it.");
  await closeSession(session);
  storedEvents.delete(chatId);
  redirects.delete(chatId);
  errors.delete(chatId);
}

export function exposeOmpConversationTools(preamble: (cwd: string, harness?: HarnessId, kind?: "chat" | "code") => string | Promise<string>, tools: ChatTools, features: () => Promise<HostFeatures>,
  access: (chatId: string) => ProjectChatAccess | undefined, initialize: typeof saveInitialAccess) {
  conversationHost = { preamble, tools, features };
  chatAccess = access;
  saveInitialAccess = initialize;
}

async function syncHostTools(session: Session) {
  if (!conversationHost) return;
  const features = await conversationHost.features();
  const revision = JSON.stringify(features);
  if (session.hostRevision === revision) return;
  const lifetime = new AbortController();
  try {
    const tools = await conversationHost.tools(() => publicEntry(session.entry), features, () => session.ownerPrompt ?? (ownGoal(session)?.status === "active" ? ownGoal(session)!.objective : undefined), () => session.detail.startedAt, lifetime.signal);
    const dispose = await installHostTools(session.client, tools);
    session.disposeHost?.();
    session.disposeHost = () => { lifetime.abort(); dispose(); };
    session.hostRevision = revision;
    session.hostDesktop = tools.some(tool => tool.name === "ryoni_ryoku");
  } catch (error) {
    lifetime.abort();
    throw error;
  }
}

async function openNativeChat(cwd: string, access?: ProjectChatAccess, resume?: string, recovery?: InterruptedChat) {
  const flags = conversationHost ? ["--append-system-prompt", await conversationHost.preamble(cwd)] : [];
  flags.push(continuationConfig());
  if (resume) flags.push(`--resume=${resume}`);
  if (recovery?.goalId && recovery.agents.length && conversationHost) flags[1] += `\n${revivalContext(recovery.agents)}`;
  if (access) flags.push("--approval-mode", access === "full" ? "yolo" : "always-ask");
  return openOmp(cwd, flags, "interactive");
}

function notifyLive(id: string) {
  for (const listener of liveListeners.get(id) ?? []) listener();
}

export function watchOmpChat(id: string, send: (state: OmpLiveState) => void) {
  const listeners = liveListeners.get(id) ?? new Set<() => void>();
  liveListeners.set(id, listeners);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  function change() {
    timer ??= setTimeout(async () => {
      timer = undefined;
      const session = await sessions.get(id)?.catch(() => undefined);
      if (closed) return;
      const detail = session?.detail;
      send({ busy: !!(session && isWorking(session)), status: detail?.status, stream: detail?.stream,
        startedAt: detail?.startedAt, updatedAt: detail?.updatedAt, writing: detail?.writing, retryAt: detail?.retryAt,
        streamThinking: detail?.streamThinking, streamActivity: detail?.streamActivity, streamParts: detail?.streamParts });
    }, 32);
  }
  listeners.add(change);
  change();
  return () => {
    closed = true;
    clearTimeout(timer);
    listeners.delete(change);
    if (!listeners.size) liveListeners.delete(id);
  };
}

export async function ompChatActivity(): Promise<Record<string, OmpThreadActivity>> {
  const results = await Promise.allSettled(sessions.values());
  const awaitingApproval = new Set(pendingConversationApprovals().filter(item => item.origin.kind === "project").map(item => item.origin.id));
  return Object.fromEntries(results.flatMap(result => {
    if (result.status !== "fulfilled") return [];
    const session = result.value;
    const working = isWorking(session);
    const attention = !!session.detail.dialogs?.length || awaitingApproval.has(session.entry.id);
    return working || attention || session.changedAt ? [[session.entry.id, { working, attention, changedAt: session.changedAt }]] : [];
  }));
}

function commandOutput(session: Session, text: string) {
  if (session.commandOutput) {
    session.commandOutput.text = `${session.commandOutput.text}\n${text}`.slice(0, 60000);
    return;
  }
  session.events.push({ id: randomUUID(), role: "event", text, at: Date.now() });
  if (session.events.length > 24) session.events.shift();
}

function nativeGoal(value: unknown): OmpGoal | undefined {
  if (!value || typeof value !== "object") return;
  const row = value as Partial<OmpGoal>;
  const objective = copy(row.objective, chatMessageLimit);
  if (!objective || (row.status !== "active" && row.status !== "paused" && row.status !== "budget-limited")) return;
  return { id: copy(row.id, 120), objective, status: row.status, tokensUsed: Number.isFinite(row.tokensUsed) ? row.tokensUsed! : 0,
    tokenBudget: Number.isFinite(row.tokenBudget) ? row.tokenBudget : undefined,
    round: Number.isFinite(row.round) ? row.round : undefined, reason: copy(row.reason, 1000), waiting: row.waiting === true || undefined,
    retryAt: Number.isFinite(row.retryAt) ? row.retryAt : undefined };
}

function nativeTodos(value: unknown): OmpTodoPhase[] | undefined {
  if (!Array.isArray(value)) return;
  return value.slice(0, 24).flatMap(phase => {
    if (!phase || !Array.isArray(phase.tasks)) return [];
    const name = copy(phase.name, 150) ?? "";
    const tasks = phase.tasks.slice(0, 40).flatMap((task: Partial<OmpTodoPhase["tasks"][number]> | null) => {
      if (!task) return [];
      const { status } = task;
      const content = copy(task.content, 1000);
      if (!content || (status !== "pending" && status !== "in_progress" && status !== "completed" && status !== "abandoned")) return [];
      return [{ content, status, details: copy(task.details, 1500) }];
    });
    return tasks.length > 0 ? [{ name, tasks }] : [];
  });
}

function recordSubagent(session: Session, agent: NativeSubagent) {
  const id = copy(agent.id ?? agent.progress?.id, 180);
  const status = copy(agent.status ?? agent.progress?.status, 60);
  if (!id || !status) return;
  const previous = session.roster.get(id);
  const active = status === "queued" || status === "started" || status === "running" || status === "pending";
  if (active && status !== "started" && previous && !session.subagents.has(id)) return;
  const identity = copy(agent.progress?.resolvedModelIdentity ?? agent.progress?.resolvedModel, 260);
  const route = /^(?<provider>[\w.-]+)\/(?<model>.+)$/.exec(identity ?? "")?.groups;
  const model = route ? nativeModel({ provider: route.provider, id: route.model }) : previous?.model;
  const progress = agent.progress;
  const task = session.detail.streamActivity?.find(row => row.id === agent.parentToolCallId)
    ?.children?.find(child => child.kind === "subagent" && child.id.endsWith(`:subagent:${id}`));
  const parentId = agent.parentToolCallId ? session.owners.get(agent.parentToolCallId) : undefined;
  const startedAt = (status === "started" ? undefined : previous?.startedAt) ?? Date.now() - (progress?.durationMs ?? 0);
  session.roster.set(id, { ...previous, id, name: id, status, model, startedAt, parentId: parentId ?? previous?.parentId,
    endedAt: active ? undefined : Date.now(),
    assignment: copy(agent.assignment ?? progress?.assignment ?? agent.description ?? agent.task ?? progress?.task, 800) ?? previous?.assignment ?? task?.summary,
    activity: active ? copy(progress?.stage, 150) ?? previous?.activity ?? copy(progress?.currentTool, 60) : undefined,
    toolCount: progress?.toolCount ?? previous?.toolCount, tokens: progress?.tokens ?? previous?.tokens });
  if (!active) session.childLive.delete(id);
  if (session.roster.size > 150) session.roster.delete(session.roster.keys().next().value!);
  if (active) session.subagents.add(id);
  else session.subagents.delete(id);
}

function rememberWork(session: Session) {
  if (session.recovering || !session.bound) return;
  const goal = session.detail.goal;
  const stopped = session.interrupting || session.stopped;
  checkpoint(session.entry.id, !stopped && goal?.status === "active" && isWorking(session) ? goal.id : undefined,
    stopped ? [] : session.subagents, !stopped && !!session.detail.busy);
}

async function loadLineage(session: Session) {
  const entry = session.entry;
  const children = await childSessions(entry.path);
  if (entry.id !== session.entry.id) return;
  for (const [id, { path, agent }] of children) {
    session.childPaths.set(id, path);
    if (!session.roster.has(id)) session.roster.set(id, agent);
  }
}

function childEvent(session: Session, payload: { id?: string; event?: import("../harness/omp/client").OmpFrame }) {
  const { id, event } = payload;
  if (!id || !event || !session.subagents.has(id)) return;
  const agent = session.roster.get(id);
  if (!agent) return;
  const live = session.childLive.get(id) ?? { messages: [], busy: true };
  session.childLive.set(id, live);
  applyOmpEvent(live, event, () => undefined);
  if (event.type === "tool_execution_start") {
    const tool = live.streamActivity?.at(-1);
    if (typeof event.toolCallId === "string") session.owners.set(event.toolCallId, id);
    if (tool) agent.activity = [tool.name, tool.summary].filter(Boolean).join(" · ");
  } else if (event.type === "message_start") {
    const message = event.message as { provider?: string; model?: string; role?: string } | undefined;
    if (message?.role === "assistant") {
      agent.model = nativeModel({ provider: message.provider, id: message.model }) ?? agent.model;
      agent.activity = "Thinking";
    }
  } else if (event.type === "message_update" && live.writing) {
    agent.activity = live.stream?.trim().split("\n").at(-1)?.slice(0, 150) || "Writing";
  } else if (event.type === "message_end") clearOmpLiveOutput(live);
}

async function syncQuestions(session: Session) {
  if (!session.bound) return;
  const { records } = await session.client.request<{ records?: unknown }>("get_btw_history", {}, 3000);
  session.detail.questions = nativeQuestions(records);
}

function refreshUsage(session: Session, force = false) {
  if (!session.bound || (!force && Date.now() - (session.usageChecked ?? 0) < 1_200)) return;
  if (session.usagePending) { if (force) session.usageAgain = true; return; }
  const entry = session.entry;
  session.usageChecked = Date.now();
  session.usagePending = Promise.all([
    session.client.request<unknown>("get_session_stats", {}, 3_000).catch(() => undefined),
    savedChatUsage(entry.path).catch(() => undefined),
  ]).then(([stats, saved]) => {
    if (session.entry.id !== entry.id) return;
    const usage = nativeChatUsage(stats, saved, session.detail.usage);
    if (usage) session.detail.usage = { ...usage, beforeCompaction: session.beforeCompaction ?? usage.beforeCompaction };
  }).finally(() => {
    session.usagePending = undefined;
    if (session.usageAgain) { session.usageAgain = false; refreshUsage(session, true); }
  });
}

async function syncState(session: Session) {
  const state = await session.client.request<State>("get_state", {}, 3000);
  session.detail.goal = nativeGoal(state.goal?.goal);
  session.detail.todoPhases = nativeTodos(state.todoPhases);
  session.detail.model = nativeModel(state.model);
  session.detail.thinking = state.configuredThinkingLevel ?? state.thinkingLevel;
  session.detail.levels = state.thinkingLevels;
  if (state.isSettled) { session.detail.busy = false; session.goalStarting = false; }
  else if (state.isStreaming) session.detail.busy = true;
  if (state.queuedMessages) session.detail.queuedMessages = queuedMessages(state.queuedMessages.steering, state.queuedMessages.followUp);
  if (!session.bound || !state.sessionId || !state.sessionFile || !isAbsolute(state.sessionFile)) return;
  const prior = session.entry;
  const title = state.sessionName?.trim() || prior.title;
  if (state.sessionId === prior.id && title === prior.title && state.sessionFile === prior.path) { refreshUsage(session, true); return; }
  const forkedFrom = state.sessionId === prior.id ? prior.forkedFrom : await loadOmpForkOrigin(state.sessionFile, state.sessionId, prior);
  const entry = { ...prior, id: state.sessionId, path: state.sessionFile, title, forkedFrom, updated: Date.now() };
  session.entry = entry;
  rememberOmpChat(entry);
  await updateStagedOmpChat(entry);
  if (entry.id !== prior.id) {
    session.detail.usage = undefined;
    session.beforeCompaction = undefined;
    session.roster.clear();
    session.subagents.clear();
    session.childPaths.clear();
    session.owners.clear();
    session.childLive.clear();
    void loadLineage(session).catch(() => undefined);
    const handle = sessions.get(prior.id);
    sessions.delete(prior.id);
    if (handle) sessions.set(entry.id, handle);
    redirects.set(prior.id, publicEntry(entry));
    if (redirects.size > 40) redirects.delete(redirects.keys().next().value!);
    session.detail.questions = undefined;
    void syncQuestions(session).catch(() => undefined);
    notifyLive(prior.id);
    notifyLive(entry.id);
  }
  refreshUsage(session, true);
}

async function syncMessages(session: Session) {
  if (!session.bound) return;
  if (session.harness === "omp") {
    const output = await session.client.request<{ messages?: unknown }>("get_messages", {}, 6000);
    session.detail.messages = keepStopMark(nativeMessages(output.messages, session.entry.id), await readOmpMessages(session.entry.path).catch(() => []));
  } else session.detail.messages = await readOmpMessages(session.entry.path);
  session.loaded = true;
}

async function archiveSettledTurn(session: Session) {
  await syncState(session).catch(() => undefined);
  if (session.pending || session.detail.busy || session.interrupting) return;
  // The turn is over unless a goal, a subagent or a queued message still writes for it. Nobody waits for this.
  if (session.detail.goal?.status !== "active" && !session.subagents.size && !session.detail.queuedMessages?.length) void endTurn(session.entry.id, session.entry.cwd);
  const live = session.detail.streamParts;
  const archived = await syncMessages(session).then(() => true, () => false);
  if (archived && !session.pending && !session.detail.busy && session.detail.streamParts === live) clearOmpLiveOutput(session.detail);
  driveGoal(session);
  notifyLive(session.entry.id);
}

/** The turn is saved and nothing else waits, so an open goal goes on: at once, or after the wait an error asked for. */
function driveGoal(session: Session) {
  clearTimeout(session.goalTimer);
  const goal = ownGoal(session);
  if (goal?.status !== "active" || session.pending || session.detail.busy || session.interrupting) return;
  const go = () => { if (!session.pending && !session.interrupting) void session.client.request("goal", { op: "continue" }).catch(() => undefined); };
  const wait = (goal.retryAt ?? 0) - Date.now();
  if (wait > 0) session.goalTimer = setTimeout(go, wait); else go();
}

async function stopTurn(session: Session) {
  if (session.interrupting) throw new OmpError("Wait for the current interrupt to finish.");
  // Read this before anything below changes it: only a Stop over a running turn has something to say.
  const busy = session.detail.busy || session.pending;
  session.interrupting = "stop";
  session.stopped = true;
  rememberWork(session);
  session.interruptions = (session.interruptions ?? 0) + 1;
  const unsent = session.unsentDraft;
  // A stop inside the desktop or host-tool wait happens before the harness has the message, so the whole
  // turn comes back: its words, the pictures saved for it, and the references the owner chose.
  const stopped = unsent === undefined ? undefined : { images: session.detail.queuedImages, mentions: session.unsentMentions };
  session.controller?.abort();
  session.detail.status = "Stopping";
  notifyLive(session.entry.id);
  type Restored = { steering?: { text: string }[]; followUp?: { text: string }[] };
  try {
    const restored = await session.client.request<Restored>("abort_and_restore_queue", {}, 20_000);
    session.detail.busy = false;
    session.detail.queuedMessages = [];
    session.detail.status = undefined;
    session.detail.error = undefined;
    // A stop on a message that never left only gave its words back; with nothing running, only an earlier stop stays marked.
    saveChatError(session.entry.id, undefined, busy && unsent === undefined ? true : chatHarness(session.entry.id)?.stopped);
    session.detail.dialogs = [];
    return {
      text: [unsent, ...[...(restored.steering ?? []), ...(restored.followUp ?? [])]
        .map(item => copy(item.text, chatMessageLimit))].filter(Boolean).join("\n\n"),
      images: stopped?.images, mentions: stopped?.mentions,
    };
  } finally {
    session.interrupting = undefined;
    if (session.detail.status === "Stopping") session.detail.status = undefined;
    await archiveSettledTurn(session);
    notifyLive(session.entry.id);
  }
}

async function deliverQueueNow(session: Session, text?: string) {
  if (session.interrupting) throw new OmpError("Wait for the current interrupt to finish.");
  session.interrupting = "force";
  session.interruptions = (session.interruptions ?? 0) + 1;
  session.detail.error = undefined;
  session.detail.status = "Delivering steering";
  notifyLive(session.entry.id);
  try {
    if (text) await session.client.request("steer", { message: text });
    const { aborted } = await session.client.request<{ aborted?: boolean }>("abort_and_deliver_queue", {}, 20_000);
    if (!aborted && !text && session.detail.queuedMessages?.length) throw new OmpError(`${harnessNames[session.harness]} is between turns. The queued messages are still pending.`);
  } finally {
    session.interrupting = undefined;
    if (session.detail.status === "Delivering steering") session.detail.status = undefined;
    await archiveSettledTurn(session);
    notifyLive(session.entry.id);
  }
}

async function applyStartingModel(client: OmpClient, model?: OmpChatModel, thinkingLevel?: string) {
  if (model) await client.request("set_model", { ...modelKey(model), thinkingLevel });
  else if (thinkingLevel) await client.request("set_thinking_level", { level: thinkingLevel });
}

async function useSavedSession(session: Session, model?: { provider: string; id: string }) {
  const file = await lstat(session.entry.path).catch(() => undefined);
  if (file && !file.isFile()) throw new OmpError("This chat file is unavailable.");
  if (file) {
    const open = (choice?: { provider: string; id: string }) => session.client.request<{ cancelled?: boolean }>(
      "switch_session", { sessionPath: session.entry.path, ...(choice && modelKey(choice)) }, 45_000);
    const opened = await open(model).catch(async error => {
      if (model || !(error instanceof OmpModelUnavailable)) throw error;
      const fallback = nativeModel((await session.client.request<State>("get_state")).model);
      if (!fallback) throw error;
      const result = await open(fallback);
      if (!result.cancelled) session.detail.status = `Saved model unavailable. Using ${fallback.id}.`;
      return result;
    });
    if (opened.cancelled) throw new OmpError("OMP canceled opening this conversation.");
  } else {
    const created = await session.client.request<{ cancelled?: boolean }>("new_session", { sessionId: session.entry.id });
    if (created.cancelled) throw new OmpError("OMP canceled opening this conversation.");
    // Until the first turn OMP has no file to restore when an empty chat reconnects.
    const saved = chatHarness(session.entry.id);
    if (!model && saved?.harness === "omp") await applyStartingModel(session.client, saved.model, saved.effort);
    if (session.entry.title !== "New conversation") await session.client.request("set_session_name", { name: session.entry.title });
  }
  session.bound = true;
  session.detail.error = undefined;
}

async function makeSession(entry: Entry, fresh?: OmpClient, recovery?: InterruptedChat): Promise<Session> {
  const cwd = await projectDirectory(entry.cwd).catch(() => { throw new OmpError("This conversation’s original workspace folder is unavailable."); });
  const access = chatAccess(entry.id);
  const harness = harnessOf(entry.id);
  const exists = !fresh && (await lstat(entry.path).catch(() => undefined))?.isFile();
  if (!exists && recovery) throw new OmpError("The interrupted conversation is no longer available.");
  // A startup resume pauses any journaled goal. Merely inspecting an imported chat must never run it.
  let resumed = !!exists;
  // A chat that OMP wrote needs OMP; say so plainly when it is missing or off.
  if (harness === "omp" && !fresh) usableHarness("omp");
  const client = fresh ?? (harness === "omp" ? undefined : await openHarnessChat(entry, access, async kind => await conversationHost?.preamble(entry.cwd, harness, kind) ?? "")) ?? await openNativeChat(cwd, access, exists ? entry.path : undefined, recovery).catch(async error => {
    if (!exists || recovery) throw error;
    resumed = false;
    return openOmp(cwd, [...(conversationHost ? ["--append-system-prompt", await conversationHost.preamble(cwd)] : []),
      ...(access ? ["--approval-mode", access === "full" ? "yolo" : "always-ask"] : [])], "interactive");
  });
  const session: Session = {
    entry, harness, client, events: storedEvents.get(entry.id) ?? [], touched: Date.now(), detached: false, bound: !!fresh || resumed || harness !== "omp", recovering: !!recovery, childPaths: new Map(), childLive: new Map(), owners: new Map(), loaded: false, pending: false,
    detail: { messages: [], busy: false, connected: true, dialogs: [] }, subagents: new Set(), roster: new Map(), access,
  };
  if (harness === "omp" && !resumed) forgetDesktop(`omp:${entry.id}`);
  storedEvents.delete(entry.id);
  storedEvents.set(entry.id, session.events);
  if (storedEvents.size > 20) storedEvents.delete(storedEvents.keys().next().value!);
  const forgetSecrets = () => void endSecretTurn(session.entry.id, [session.entry.path, ...nativeFiles(session.entry.id)]);
  client.subscribe(frame => {
    if (approveOwnTool(client, frame)) return;
    if (frame.type === "goal_updated") {
      const before = ownGoal(session);
      session.detail.goal = nativeGoal(frame.goal);
      const now = ownGoal(session);
      // It stopped by itself and needs a word from the owner. The turn that ends now is not a finished one.
      if (before?.status === "active" && now && now.status !== "active" && !session.interrupting && !session.stopped) { session.goalHalted = true; onAttention(session.entry.id); }
      if (session.detail.goal?.status !== "active") session.goalStarting = false;
    }
    if (frame.type === "agent_start" || frame.type === "session_settled") session.goalStarting = false;
    if (frame.type === "agent_start" && !session.interrupting) session.stopped = false;
    // A goal can start a round by itself; an old saved error must not come back after it.
    if (frame.type === "agent_start") saveChatError(session.entry.id);
    if (frame.type === "subagent_event" && frame.payload) childEvent(session, frame.payload as Parameters<typeof childEvent>[1]);
    if (frame.type === "auto_compaction_end" || frame.type === "manual_compaction_end") {
      onCompacted(session.entry.id);
      forgetDesktop(`omp:${session.entry.id}`);
      const tokens = (frame.result as { tokensBefore?: unknown } | undefined)?.tokensBefore;
      if (typeof tokens === "number" && Number.isFinite(tokens) && tokens >= 0) session.beforeCompaction = tokens;
      refreshUsage(session, true);
    }
    if (frame.type === "tool_execution_end" && frame.toolName === "todo" && !frame.isError) {
      const result = frame.result as { details?: { phases?: unknown; uncommitted?: unknown; storage?: string } } | undefined;
      const details = result?.details;
      if (Array.isArray(details?.phases) && !details.uncommitted) session.detail.todoPhases = nativeTodos(details.phases);
    }
    // A chat that waits for a limit shows the wait. Closing Ryoni ends it, and then the reason is what is left.
    if (frame.type === "notice" && typeof frame.limit === "string") saveChatError(session.entry.id, frame.limit);
    const approvals = session.detail.dialogs?.length ?? 0;
    const wasBusy = session.detail.busy;
    applyOmpEvent(session.detail, frame, output => commandOutput(session, output));
    if (frame.type === "message_end" && (frame.message as { role?: string } | undefined)?.role === "assistant") refreshUsage(session);
    if ((session.detail.dialogs?.length ?? 0) > approvals) onAttention(session.entry.id);
    if (frame.type === "agent_start" || frame.type === "session_settled") session.changedAt = Date.now();
    if ((frame.type === "subagent_lifecycle" || frame.type === "subagent_progress") && frame.payload && typeof frame.payload === "object") {
      recordSubagent(session, frame.payload as NativeSubagent);
    }
    if (["goal_updated", "agent_start", "session_settled", "subagent_lifecycle"].includes(frame.type)) rememberWork(session);
    if (frame.type === "session_settled") {
      forgetSecrets();
      if (wasBusy && !session.interrupting && !session.stopped && !session.goalHalted && ownGoal(session)?.status !== "active") onFinished(session.entry.id);
      session.goalHalted = false;
    }
    if (frame.type === "session_settled" && !session.pending && !session.interrupting) void archiveSettledTurn(session);
    notifyLive(session.entry.id);
    if ((frame.type === "session_settled" || frame.type === "btw_record" || frame.type === "subagent_lifecycle") && session.detached && canClose(session)) void closeSession(session);
  });
  void client.closed.then(() => {
    clearTimeout(session.goalTimer);
    session.disposeHost?.();
    forgetSecrets();
    const key = session.entry.id;
    void sessions.get(key)?.then(other => { if (other === session) { sessions.delete(key); notifyLive(key); } }).catch(() => undefined);
  });
  try {
    await client.request("set_ask_dialog", { enabled: true }).catch(() => undefined);
    await syncHostTools(session).catch(() => undefined);
    void client.request("set_subagent_subscription", { level: "events" }).catch(() => undefined);
    void client.request("set_event_filter", { events: null, messageUpdates: "delta" }).catch(() => undefined);
    // Session hooks can request frontend input while the native switch is waiting.
    session.pending = true;
    session.detail.status = "Opening conversation…";
    session.opening = (async () => {
      try {
        if (!session.bound) await useSavedSession(session);
        await Promise.allSettled([syncState(session), syncMessages(session)]);
        void syncQuestions(session).catch(() => undefined);
        void loadLineage(session).catch(() => undefined);
        if (recovery && session.entry.id === entry.id) {
          const action = recoveryAction(recovery, session.detail.goal, !!session.detail.busy);
          if (action === "resume") {
            session.goalStarting = true;
            await client.request("goal", { op: "resume" });
          } else if (action === "revive") {
            session.goalStarting = true;
            await client.request("prompt", { message: revivalContext(recovery.agents) });
          }
        }
      } catch (error) { session.goalStarting = false; session.detail.error = errorText(error); }
      finally {
        if (session.detail.status === "Opening conversation…") session.detail.status = undefined;
        session.pending = false;
        session.recovering = false;
        rememberWork(session);
        driveGoal(session);
        notifyLive(session.entry.id);
        if (session.detached && canClose(session)) void closeSession(session);
      }
    })();
    const result = await client.request<{ commands?: unknown }>("get_available_commands", {}, 1000).catch(() => undefined);
    if (result) session.detail.commands = nativeCommands(result.commands);
    return session;
  } catch (error) { await client.close(); throw error; }
}

async function connect(chatId: string, refresh = false, recovery?: InterruptedChat, changing = false) {
  refuseDeletingChat(chatId);
  while (!changing && switching.has(chatId)) await switching.get(chatId)!.catch(() => undefined);
  const pendingClose = closing.get(chatId);
  if (pendingClose) await pendingClose;
  let handle = sessions.get(chatId);
  if (handle) {
    const previous = await handle;
    if ((refresh || previous.access !== chatAccess(chatId)) && canClose(previous)) {
      await closeSession(previous);
      handle = sessions.get(chatId);
    }
  }
  refuseDeletingChat(chatId);
  if (!handle) {
    redirects.delete(chatId);
    const opening = findOmpChat(chatId).then(entry => {
      refuseDeletingChat(chatId);
      return makeSession(entry, undefined, recovery);
    }).catch(error => {
      if (sessions.get(chatId) === opening) sessions.delete(chatId);
      errors.set(chatId, errorText(error));
      throw error;
    });
    errors.delete(chatId);
    sessions.set(chatId, opening);
    handle = opening;
  }
  const session = await handle;
  refuseDeletingChat(chatId);
  session.detached = false;
  session.touched = Date.now();
  return session;
}

/** Hands a chat to another harness. The chat file stays the same, and the next one reads what it has not seen. */
async function changeHarness(chatId: string, harness: HarnessId, model?: OmpChatModel) {
  usableHarness(harness);
  const session = await sessions.get(chatId)?.catch(() => undefined);
  if (session?.opening && session.pending) await session.opening;
  if (session && (session.pending || isWorking(session) || session.detail.dialogs?.length)) throw new OmpError("Wait for the current reply, or stop it, before you switch harness.");
  const entry = await findOmpChat(chatId);
  if (session) await closeSession(session);
  // OMP takes the last model in the file when it opens a chat, and it does not have the other harness's.
  if (harness === "omp" && model && (await lstat(entry.path).catch(() => undefined))?.isFile()) {
    await new ChatWriter(entry.path, entry).append("model_change", { model: `${model.provider}/${model.id}` });
  }
  await updateChatHarness(chatId, { harness, model: model ?? (harness === "omp" ? undefined : await firstModel(harness)), effort: undefined });
  forgetDesktop(`omp:${chatId}`);
  errors.delete(chatId);
}

type ModelChange = Extract<OmpChatRequest, { op: "omp-chat-model" | "omp-chat-thinking" }>;

async function checkRyoniModel(model?: OmpChatModel) {
  const models = await readyModels("ryoni");
  if (!models.length || (model && !models.some(row => row.provider === model.provider && row.id === model.id))) {
    throw new OmpError("Choose an available model or connect a provider in Settings › Models.");
  }
}

async function changeModel(request: ModelChange) {
  const { chatId } = request;
  while (switching.has(chatId)) await switching.get(chatId)!.catch(() => undefined);
  const done = changeModelNow(request);
  switching.set(chatId, done);
  try { return await done; }
  finally { if (switching.get(chatId) === done) switching.delete(chatId); }
}

async function changeModelNow(request: ModelChange) {
  const { chatId } = request;
  const model = request.op === "omp-chat-model" ? nativeModel(request.model) : undefined;
  if (request.op === "omp-chat-model" && !model) throw new OmpError("Choose a provider and model.");
  const harness = request.op === "omp-chat-model" ? request.model.harness ?? harnessOf(chatId) : harnessOf(chatId);
  if (harness === "ryoni" && model) await checkRyoniModel(model);
  if (harness !== harnessOf(chatId)) await changeHarness(chatId, harness, model);
  async function apply(refresh = false) {
    const session = await connect(chatId, refresh, undefined, true);
    if (session.pending && session.detail.status === "Opening conversation…") await session.opening;
    if (!session.bound) await useSavedSession(session, model);
    if (request.op === "omp-chat-model" && model) {
      if (isWorking(session) && (session.detail.model?.id !== model.id || session.detail.model.provider !== model.provider)) {
        throw new OmpError("Wait for the current reply before switching models.");
      }
      const chosen = await session.client.request<unknown>("set_model", { ...modelKey(model), role: copy(request.role, 100),
        thinkingLevel: request.role || session.harness === "ryoni" ? copy(request.thinkingLevel, 40) : undefined });
      session.detail.model = nativeModel(chosen) ?? session.detail.model ?? model;
    } else if (request.op === "omp-chat-thinking") {
      if (!session.detail.levels?.includes(request.level)) {
        await syncState(session);
        if (!session.detail.levels?.includes(request.level)) throw new OmpError("This effort level is unavailable for the current model.");
      }
      await session.client.request("set_thinking_level", { level: request.level });
      session.detail.thinking = request.level;
    }
    session.detail.error = undefined;
    await syncState(session).catch(error => { if (error instanceof OmpDisconnected) throw error; });
    if (session.harness !== "omp" || !session.detail.messages.length) {
      await updateChatHarness(chatId, { model: session.detail.model, effort: session.detail.thinking });
    }
    return { ompChat: await getDetail(session.entry.id) };
  }
  try { return await apply(); }
  catch (error) {
    if (error instanceof OmpDisconnected) return apply(true);
    throw error;
  }
}

/** The goal of a chat nobody has open. Only a restart leaves one marked as running, and nothing runs it until it is resumed. */
function savedGoal(chatId: string) {
  const goal = harnessOf(chatId) === "omp" ? undefined : nativeGoal(chatHarness(chatId)?.goal);
  return goal?.status === "active" ? { ...goal, status: "paused" as const } : goal;
}
/** Whether /goal and the goal row belong to the chat itself. An older chat may still have a bot on its goal. */
export async function hasOwnGoal(chatId: string) {
  const session = await sessions.get(chatId)?.catch(() => undefined);
  return !!(session ? ownGoal(session) : savedGoal(chatId));
}
/** An archived chat stops working on its goal. */
export async function endOwnGoal(chatId: string) {
  if (sessions.has(chatId)) { if (await hasOwnGoal(chatId)) await ompChatRequest({ op: "omp-chat-goal", chatId, action: "drop" }); }
  else if (savedGoal(chatId)) saveChatGoal(chatId, undefined);
}

function stillSaved(items?: LearnedItem[]) {
  if (!items) return;
  const skills = items.some(item => item.kind === "skill") ? learnedSkills() : [], notes = new Map<string, string>();
  return markGone(items, name => skills.some(skill => skill.name === name), ({ store, cwd }) => {
    if (store === "bot" || store === "skill") return;
    const key = `${store}:${cwd ?? ""}`;
    if (!notes.has(key)) notes.set(key, readNotes(store, store === "project" || store === "journal" ? cwd : undefined));
    return notes.get(key);
  });
}

const MAX_ENGINE_MESSAGE_TEXT = 4_000;
const MAX_ENGINE_SEQUENCE_TEXT = 4_000;
const MAX_ENGINE_ACTIVITY_TEXT = 2_000;
const MAX_ENGINE_ACTIVITY_OUTPUT = 2_000;

function capEngineText(value: string | undefined, limit: number): string | undefined {
  if (!value || value.length <= limit) return value;
  const cut = value.slice(0, limit);
  let flat = cut;
  try { flat = new TextDecoder().decode(new TextEncoder().encode(cut)); } catch { /* Keep the slice if the runtime cannot flatten it. */ }
  return `${flat}\n\n[Output trimmed: kept ${limit.toLocaleString()} of ${value.length.toLocaleString()} characters]`;
}

function capEngineActivity(activity: NonNullable<OmpTranscriptMessage["activity"]>[number]) {
  const next = { ...activity };
  if (activity.summary) next.summary = capEngineText(activity.summary, MAX_ENGINE_ACTIVITY_TEXT);
  if (activity.error) next.error = capEngineText(activity.error, MAX_ENGINE_ACTIVITY_TEXT);
  if (activity.output) next.output = capEngineText(activity.output, MAX_ENGINE_ACTIVITY_OUTPUT);
  if (activity.children?.length) next.children = activity.children.map(capEngineActivity);
  return next;
}

function capEngineMessage(message: OmpTranscriptMessage): OmpTranscriptMessage {
  const next: OmpTranscriptMessage = { ...message };
  next.text = capEngineText(message.text, MAX_ENGINE_MESSAGE_TEXT) ?? "";
  if (message.activity?.length) next.activity = message.activity.map(capEngineActivity);
  if (message.sequence?.length) {
    next.sequence = message.sequence.map((entry): NonNullable<OmpTranscriptMessage["sequence"]>[number] => entry.kind === "text"
      ? { kind: "text", text: capEngineText(entry.text, MAX_ENGINE_SEQUENCE_TEXT) ?? "" }
      : entry);
  }
  return next;
}

function capEngineMessages(messages: readonly OmpTranscriptMessage[]): OmpTranscriptMessage[] {
  return messages.map(capEngineMessage);
}

const MAX_ENGINE_DETAIL_TEXT = 4_000;
const ENGINE_KEEP_KEYS = new Set([
  "id", "chatId", "botId", "threadId", "parentId", "promptId", "taskId", "approvalId", "messageId", "routineId", "goalId", "agentId",
  "cwd", "path", "url", "href", "src", "data", "model", "provider", "harness", "role", "kind", "type", "status",
  "at", "startedAt", "endedAt", "updatedAt", "createdAt", "retryAt", "waited", "tokensUsed", "tokenBudget", "round",
]);

function capEngineDeep<T>(value: T, key = "", depth = 0, seen = new WeakMap<object, unknown>()): T {
  if (typeof value === "string") {
    return (ENGINE_KEEP_KEYS.has(key) ? value : capEngineText(value, MAX_ENGINE_DETAIL_TEXT)) as T;
  }
  if (!value || typeof value !== "object" || depth > 10) return value;
  const held = seen.get(value as object);
  if (held !== undefined) return held as T;
  if (Array.isArray(value)) {
    const next = value.map(item => capEngineDeep(item, key, depth + 1, seen));
    seen.set(value, next);
    return next as T;
  }
  const next: Record<string, unknown> = {};
  seen.set(value as object, next);
  for (const [name, item] of Object.entries(value)) next[name] = capEngineDeep(item, name, depth + 1, seen);
  return next as T;
}

async function getDetail(chatId: string, limit?: number): Promise<OmpChatDetail> {
  const entry = await findOmpChat(chatId);
  const session = await sessions.get(chatId)?.catch(() => undefined);
  if (session) session.touched = Date.now();
  if (session?.bound && (!session.detail.usage || isWorking(session))) refreshUsage(session);
  const saved = session?.loaded ? session.detail.messages : await readOmpMessages(entry.path);
  const usage = session?.detail.usage ?? await savedChatUsage(entry.path).catch(() => undefined);
  const messages = [...saved];
  for (const event of session?.events ?? storedEvents.get(chatId) ?? []) {
    const index = messages.findLastIndex(message => message.at <= event.at);
    messages.splice(index + 1, 0, event);
  }
  const detail: OmpChatDetail = {
    ...session?.detail, goal: session ? session.detail.goal : savedGoal(chatId), harness: harnessOf(chatId), plan: chatHarness(chatId)?.plan, model: session?.detail.model ?? chatHarness(chatId)?.model, agents: session && [...session.roster.values()],
    messages: capEngineMessages(limit && messages.length > limit ? messages.slice(-limit) : messages), usage, busy: !!(session && isWorking(session)),
    connected: session?.bound, nextChat: redirects.get(chatId), error: session?.detail.error ?? errors.get(chatId) ?? (session && isWorking(session) ? undefined : chatHarness(chatId)?.error), learned: stillSaved(learnedIn(chatId)),
  };
  return capEngineDeep(detail);
}

async function sendToChat(request: Extract<OmpChatRequest, { op: "omp-send" }>, modelContext = "") {
  const { chatId, images, text } = request;
  refuseDeletingChat(chatId);
  const attachments = await saveChatImages(images);
  const blocks = attachments.map(({ block }) => block);
  if (typeof text !== "string" || text.length > chatMessageLimit || (!text.trim() && !blocks.length)) throw new OmpError("Enter a message of up to 24,000 characters.");
  const session = await connect(chatId);
  // Direct callers can send before the frontend has attached the conversation.
  if (session.pending && !session.detail.dialogs?.length) {
    await Promise.race([session.opening, new Promise(resolve => setTimeout(resolve, 8000))]);
  }
  refuseDeletingChat(chatId);
  if (!session.bound) throw new OmpError(session.detail.error || "Finish opening the conversation before sending.");
  if (session.pending || session.detail.busy) throw new OmpError(`${harnessNames[session.harness]} is already working in this conversation.`);
  if (session.access !== chatAccess(chatId)) throw new OmpError("The access setting changed. Send again to use it.");
  const name = /^\s*\/([^\s\p{Cc}]+)/u.exec(text)?.[1];
  const own = session.harness === "omp";
  if (name && own && !session.detail.commands?.some(command => command.name === name || command.aliases?.includes(name))) {
    throw new OmpError("This command is unavailable in this chat. Use the command picker to see its commands.");
  }
  const command = own && !!name && !name.startsWith("skill:");
  // OMP names its own chats. Any other is listed by its first message, from the moment that goes out.
  const title = !own && session.entry.title === "New conversation" && shortTitle(text);
  if (title) {
    session.entry = { ...session.entry, title };
    rememberOmpChat(session.entry);
  }
  const controller = new AbortController();
  const interruptions = session.interruptions;
  session.controller = controller;
  session.pending = true;
  session.ownerPrompt = session.unsentDraft = command ? undefined : text;
  session.unsentMentions = command ? undefined : request.mentions?.length ? request.mentions : undefined;
  clearOmpLiveOutput(session.detail);
  Object.assign(session.detail, { error: undefined, status: undefined, startedAt: Date.now(),
    queued: command ? undefined : text, queuedImages: !name && attachments.length ? attachments.map(({ ref }) => ref) : undefined });
  notifyLive(session.entry.id);
  if (command) {
    commandOutput(session, `/${name}`);
    session.commandOutput = session.events.at(-1);
  }
  saveChatError(chatId);
  void (async () => {
    try {
      // The folder as it is now, so the owner can undo what this message leads to.
      await rememberTurn(chatId, session.entry.cwd);
      const synced = await syncHostTools(session).then(() => true, () => false);
      // The message goes out without the desktop line when that fails; it is not worth the owner's words.
      const seen = synced && !command ? await desktop().then(host => host?.turn(`omp:${chatId}`, !!session.hostDesktop)).catch(() => undefined) : undefined;
      controller.signal.throwIfAborted();
      session.unsentDraft = undefined;
      await session.client.turn(turnContext(text, [seen?.block, mentionBlock(modelContext)]),
        controller.signal, blocks.length ? blocks : undefined);
      seen?.accepted();
      // A stop racing this line decides the mark itself; a late clear here would wipe it.
      if (session.interruptions === interruptions) saveChatError(chatId);
    }
    catch (error) {
      if (!controller.signal.aborted && session.interruptions === interruptions) {
        session.detail.error = errorText(error);
        saveChatError(chatId, session.detail.error);
        onAttention(session.entry.id);
      }
    }
    finally {
      session.commandOutput = undefined;
      session.ownerPrompt = session.unsentDraft = undefined;
      session.unsentMentions = undefined;
      session.controller = undefined;
      session.pending = false;
      session.detail.queued = undefined;
      session.detail.queuedImages = undefined;
      await archiveSettledTurn(session);
      // A turn that broke may never say it settled.
      rememberWork(session);
      session.changedAt = Date.now();
      notifyLive(session.entry.id);
      if (session.detached && canClose(session)) void closeSession(session);
    }
  })();
  return getDetail(chatId);
}

/** A goal in a chat of any harness but OMP. The objective goes in as the owner's own message, and the chat works on it from there. */
async function changeOwnGoal(session: Session, { action, objective, budget, images, mentions }: Extract<OmpChatRequest, { op: "omp-chat-goal" }>, modelContext: string): Promise<OmpChatReply> {
  const { client } = session, chatId = session.entry.id;
  let stopped: Awaited<ReturnType<typeof stopTurn>> | undefined;
  if (action === "create") {
    if (session.interrupting) throw new OmpError("Wait for the current interrupt to finish.");
    const busy = session.detail.busy || session.pending;
    if (busy && (images?.length || mentions?.length)) throw new OmpError("Wait for the current reply before starting a goal with attachments.");
    session.stopped = false;
    await client.request("goal", { op: "create", objective, token_budget: budget });
    try {
      // While the chat answers something else, the goal starts right after that answer.
      if (busy) await client.request("follow_up", { message: objective });
      else await sendToChat({ op: "omp-send", chatId, text: objective!, images, mentions }, modelContext);
    } catch (error) { await client.request("goal", { op: "drop" }); throw error; }
    if (session.entry.title === "New conversation") {
      const title = shortTitle(objective!);
      session.entry = { ...session.entry, title };
      rememberOmpChat(session.entry);
      await client.request("set_session_name", { name: title }).catch(() => undefined);
    }
  } else if (action === "resume") {
    session.stopped = false;
    session.detail.error = undefined;
    saveChatError(chatId);
    // With words from the owner, those come first and the goal goes on after them.
    if (objective && (session.detail.busy || session.pending)) await client.request("steer", { message: objective });
    await client.request("goal", { op: "resume", arm: !!objective });
    if (objective && !session.detail.busy && !session.pending) {
      try { await sendToChat({ op: "omp-send", chatId, text: objective, images, mentions }, modelContext); }
      catch (error) { await client.request("goal", { op: "pause" }); throw error; }
    }
  } else if (action === "pause" || action === "drop") {
    const running = ownGoal(session)?.status === "active";
    if (action === "drop") await client.request("goal", { op: "drop" });
    // The turn that works on it stops too. What was queued goes back into the message box, as with Stop.
    if (running) stopped = await stopTurn(session);
  }
  rememberWork(session);
  return { ompChat: await getDetail(session.entry.id), ompStoppedDraft: stopped?.text, ompStoppedImages: stopped?.images, ompStoppedMentions: stopped?.mentions };
}

export async function newOmpChat(cwd = homedir(), title?: string, harness = defaultHarness(), model?: OmpChatModel, effort?: string,
  permission: ProjectChatAccess | "default" = "full", plan = false) {
  if (permission !== "ask" && permission !== "full" && permission !== "default") throw new OmpError("Choose a chat access level.");
  const access = permission === "default" ? undefined : permission;
  const path = await projectDirectory(cwd);
  if (harness !== "omp") {
    if (harness === "ryoni") await checkRyoniModel(model);
    const entry = await newHarnessEntry(path, title, usableHarness(harness) as Exclude<HarnessId, "omp">, model, effort, plan);
    if (access) await saveInitialAccess(entry.id, access);
    rememberOmpChat(entry);
    return publicEntry(entry);
  }
  const client = await openNativeChat(path, access);
  try {
    await applyStartingModel(client, model, effort);
    if (title) await client.request("set_session_name", { name: title });
    const state = await client.request<State>("get_state");
    if (!state.sessionId || !state.sessionFile || !isAbsolute(state.sessionFile)) throw new OmpError("OMP did not return a session for this folder.");
    const entry = { id: state.sessionId, path: state.sessionFile, title: state.sessionName || "New conversation", cwd: path, local: path === homedir(),
      updated: Date.now(), model: nativeModel(state.model) };
    if (model || effort) await updateChatHarness(entry.id, { harness, model: entry.model, effort });
    if (access) await saveInitialAccess(entry.id, access);
    rememberOmpChat(entry);
    sessions.set(entry.id, makeSession(entry, client));
    return publicEntry(entry);
  } catch (error) { await client.close(); throw error; }
}

async function history(client: OmpClient) {
  type Node = { entry: { id: string; type: string; label?: string; name?: string; message?: { role?: string; content?: unknown } }; children?: Node[]; label?: string };
  const output = await client.request<{ tree?: Node[]; leafId?: string }>("get_tree");
  const result: OmpHistoryEntry[] = [];
  const stack = (Array.isArray(output.tree) ? output.tree : []).slice().reverse().map(node => ({ node, depth: 0 }));
  while (stack.length && result.length < 1000) {
    const { node, depth } = stack.pop()!;
    const entry = node.entry;
    if (entry?.id && (entry.message?.role === "user" || entry.message?.role === "assistant" || entry.id === output.leafId || node.label)) {
      const content = entry.message?.content;
      const text = copy(content, 200) ?? (Array.isArray(content) ? copy(content.find(block => block?.type === "text")?.text, 200) : undefined);
      result.push({ id: entry.id, label: node.label || text?.split("\n")[0] || entry.name || entry.type, depth, current: entry.id === output.leafId });
    }
    const children = node.children ?? [];
    for (const child of children.slice().reverse()) stack.push({ node: child, depth: depth + (children.length > 1 ? 1 : 0) });
  }
  return result;
}

async function harnessPicker(harness: HarnessId, query: unknown, chatId?: string) {
  const words = (copy(query, 250) ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const own = chatId ? chatHarness(chatId) : undefined;
  const all = harnessModels(harness).length ? harnessModels(harness) : await readyModels(harness);
  const provider = harness === "ryoni" && words[0]?.endsWith("/") ? words.shift()!.slice(0, -1) : undefined;
  const rows = all.filter(row => (!provider || row.provider === provider) && words.every(word => `${row.provider}/${row.id} ${row.name ?? ""}`.toLowerCase().includes(word)))
    .map(({ provider, id, name, efforts, effort }): OmpModelRow => {
      const current = own?.model?.id === id && own.model.provider === provider;
      return { provider, id, name, harness, thinking: efforts, thinkingLevel: current ? own?.effort ?? effort : effort, current };
    });
  return { rows: rows.slice(0, 100), recent: 0, total: rows.length };
}

/** One hidden answer from this chat's model: never shown, never saved. OMP has no request for it. */
export async function composeInChat(chatId: string, prompt: string) {
  const session = await connect(chatId);
  if (harnessOf(chatId) !== "omp") return (await session.client.request<{ text: string }>("compose", { prompt })).text;
  // OMP has no hidden request, and a side question stays in the chat. A second OMP on the
  // chat's model, with no session and no tools, answers once and leaves.
  const model = session.detail.model;
  if (!model) throw new OmpError("Choose a model for this chat first.");
  const cwd = await mkdtemp(join(tmpdir(), "ryoni-write-")), stop = AbortSignal.timeout(90_000);
  let writer: OmpClient | undefined;
  try {
    writer = await openOmp(cwd, ["--no-session", "--model", `${model.provider}/${model.id}`, "--system-prompt",
      "You write short texts for a developer's tools. Answer with the text asked for and nothing else."], "restricted", false, stop);
    // The model flag also takes near matches. The changes go to the chat's own model or to none.
    const held = (await writer.request<{ model?: { provider?: string; id?: string } }>("get_state")).model;
    if (held?.provider !== model.provider || held.id !== model.id) throw new OmpModelUnavailable("OMP could not select this chat’s model. Check its connection in Settings › OMP › Accounts.");
    return await writer.prompt(prompt, stop);
  } catch (error) {
    if (error instanceof OmpError) throw error;
    throw new OmpError(stop.aborted ? "OMP took too long to write this. Try again." : "OMP could not write this. Try again.");
  } finally {
    await writer?.close().catch(() => undefined);
    await rm(cwd, { recursive: true, force: true });
  }
}

export async function ompChatRequest(request: HarnessChatRequest, modelContext = ""): Promise<OmpChatReply> {
  if (request.op === "omp-chats") return { ompChats: await ompChats(!!request.refresh), ompLocalHost: hostname() };
  if (request.op === "omp-chat-activity") return { ompChatActivity: await ompChatActivity() };
  if (request.op === "omp-chat-model" || request.op === "omp-chat-thinking") return changeModel(request);
  if (request.op === "omp-chat-new") {
    const model = nativeModel(request.model);
    if (request.model && !model) throw new OmpError("Choose a provider and model.");
    const harness = request.harness ?? request.model?.harness;
    return { ompNewChat: await newOmpChat(request.cwd, undefined, harness, model, copy(request.thinkingLevel, 40), request.permission, request.plan === true) };
  }
  if (request.op === "omp-model-picker") {
    const current = request.chatId ? harnessOf(request.chatId) : "omp", harness = request.harness ?? current;
    if (harness !== "omp") return { ompModelPicker: await harnessPicker(harness, request.query, request.chatId && current === harness ? request.chatId : undefined) };
    const session = request.chatId && current === "omp" ? await connect(request.chatId).catch(() => undefined) : undefined;
    const client = session?.client ?? await openOmpCatalog(engineHome);
    try {
      const limit = Math.max(1, Math.min(100, Math.floor(request.limit || 75)));
      const picker = await client.request<{ rows?: OmpModelRow[]; total?: number; recent?: number }>("get_model_picker", { query: copy(request.query, 250) ?? "", limit });
      return { ompModelPicker: { rows: (picker.rows ?? []).slice(0, limit), total: picker.total ?? 0, recent: picker.recent ?? 0 } };
    } finally { if (!session) await client.close(); }
  }

  const { chatId } = request;
  if (request.op === "omp-chat-subagents") {
    // Details polling may overlap with opening, changing, or disconnecting a chat.
    const session = await sessions.get(chatId)?.catch(() => undefined);
    if (!session?.bound || session.detached) return { ompSubagentsPending: true };
    try {
      if (request.agentId) {
        const subagentId = copy(request.agentId, 180);
        if (!subagentId) throw new OmpError("Choose a subagent.");
        if (request.action) {
          if (!session.subagents.has(subagentId)) throw new OmpError("This subagent has already stopped.");
          const message = copy(request.text, 12000)?.trim();
          if (request.action === "cancel") await session.client.request("cancel_subagent", { subagentId });
          else if (request.action === "steer" && message) await session.client.request("steer_subagent", { subagentId, message });
          else throw new OmpError("Enter a message for the subagent.");
          return { ompSubagents: [...session.roster.values()] };
        }
        if (!session.childPaths.has(subagentId)) await loadLineage(session);
        const path = session.childPaths.get(subagentId);
        const messages = path ? await readOmpMessages(path, undefined, request.before) :
          nativeMessages((await session.client.request<{ messages?: unknown }>("get_subagent_messages", { subagentId })).messages, subagentId);
        return { ompSubagentMessages: messages, ompSubagentEarlier: !!path && messages.length >= 120,
          ompSubagentLive: session.childLive.get(subagentId) };
      }
      const reply = await session.client.request<{ subagents?: NativeSubagent[] }>("get_subagents");
      for (const agent of (reply.subagents ?? []).slice(0, 150)) recordSubagent(session, agent);
      return { ompSubagents: [...session.roster.values()] };
    } catch (error) {
      if (error instanceof OmpDisconnected) return { ompSubagentsPending: true };
      throw error;
    }
  }
  switch (request.op) {
    case "omp-chat": {
      if (deletingChats.has(chatId)) return {};
      const ompChat = await getDetail(chatId, request.limit).catch(async error => {
        if (deletingChats.has(chatId) || await trashedChatIds().then(ids => ids.has(chatId), () => false)) return undefined;
        throw error;
      });
      return { ompChat };
    }
    case "omp-connect": await connect(chatId, request.refresh); return { ompChat: await getDetail(chatId, request.limit) };
    case "omp-send": return { ompChat: await sendToChat(request, modelContext) };
    case "omp-disconnect": {
      const session = await sessions.get(chatId)?.catch(() => undefined);
      if (session) {
        session.detached = true;
        if (canClose(session)) await closeSession(session);
      }
      return {};
    }
    case "omp-cancel": {
      const session = await sessions.get(chatId);
      const stopped = session && await stopTurn(session);
      return { ompChat: await getDetail(chatId), ompStoppedDraft: stopped?.text, ompStoppedImages: stopped?.images, ompStoppedMentions: stopped?.mentions };
    }
  }

  const session = await connect(chatId);
  const { client } = session;
  switch (request.op) {
    case "omp-dialog-answer": {
      const dialog = session.detail.dialogs?.find(item => item.id === request.dialogId);
      if (!dialog) throw new OmpError("This request is no longer open.");
      if (dialog.kind !== "open_url") client.send({ id: dialog.id, type: "extension_ui_response", ...dialogResponse(dialog, request.answer) });
      session.detail.dialogs = session.detail.dialogs?.filter(item => item !== dialog);
      break;
    }
    case "omp-dialog-link": {
      const link = session.detail.dialogs?.find(item => item.id === request.dialogId && item.kind === "open_url");
      if (!link?.url) throw new OmpError("This link is no longer available.");
      return { ompBrowserUrl: link.url };
    }
    case "omp-chat-queue": {
      if (request.action === "force_queue") {
        await deliverQueueNow(session);
        break;
      }
      if (request.text?.length > chatMessageLimit) throw new OmpError("A message can be at most 24,000 characters.");
      const text = copy(request.text, chatMessageLimit)?.trim();
      if (!text || text.startsWith("/")) throw new OmpError("Enter a message to queue.");
      if (request.action === "remove") {
        if (request.queue !== "steering" && request.queue !== "followUp") throw new OmpError("Choose a queued message.");
        const result = await client.request<{ removed?: boolean }>("remove_queued_message", { message: text, queue: request.queue });
        if (!result.removed) throw new OmpError(`${harnessNames[session.harness]} has already started on this message.`);
      } else if (request.action === "force_steer") {
        await deliverQueueNow(session, text);
      } else if (request.action === "steer" || request.action === "follow_up") {
        if (session.interrupting) throw new OmpError("Wait for the current interrupt to finish.");
        await client.request(request.action, { message: text });
      }
      break;
    }
    case "omp-chat-question": {
      if (!session.bound) throw new OmpError("Open a conversation to ask a side question.");
      const recordId = copy(request.recordId, 180);
      if (request.action === "history") {
        await syncQuestions(session);
      } else if (request.action === "stop") {
        await client.request("btw_cancel", { recordId });
      } else if (request.action === "ask") {
        const question = copy(request.question, 12000)?.trim();
        if (!question) throw new OmpError("Enter a question.");
        await client.request("btw", { question, recordId });
      }
      break;
    }
    case "omp-chat-goal": {
      await session.opening;
      if (!session.bound) throw new OmpError("Open a conversation before using a goal.");
      const { action, budget } = request;
      if (action === "work") {
        if (session.detail.goal?.status !== "active") throw new OmpError("Resume the goal before working on it.");
        return { ompChat: await sendToChat({ op: "omp-send", chatId, text: "Work on the current goal." }) };
      }
      if (action === "create" && (request.objective?.length ?? 0) > chatMessageLimit) throw new OmpError("A goal can be at most 24,000 characters.");
      const objective = copy(request.objective, chatMessageLimit)?.trim();
      if (action === "create" && !objective) throw new OmpError("Enter a goal for this conversation.");
      if (budget !== undefined && (!Number.isSafeInteger(budget) || budget <= 0)) throw new OmpError("Enter a positive token budget.");
      if (session.harness !== "omp") return { ...await changeOwnGoal(session, { ...request, objective }, modelContext) };
      const starts = action === "create" || action === "resume";
      if (starts) { session.goalStarting = true; session.stopped = false; }
      try {
        const result = await client.request<{ goal?: unknown }>("goal", { op: action, objective, token_budget: budget });
        session.detail.goal = nativeGoal(result.goal);
        if (starts && !session.detail.busy) await syncState(session);
        if (action === "create" && objective && session.entry.title === "New conversation") {
          const title = shortTitle(objective);
          session.entry = { ...session.entry, title };
          rememberOmpChat(session.entry);
          await client.request("set_session_name", { name: title }).catch(() => undefined);
        }
        rememberWork(session);
      } catch (error) { if (starts) session.goalStarting = false; throw error; }
      break;
    }
    case "omp-chat-export": {
      if (!session.bound) throw new OmpError("Open a conversation to export it.");
      if (typeof request.outputPath !== "string" || !isAbsolute(request.outputPath)
        || request.outputPath.length > 4096 || !/\.(html|md)$/i.test(request.outputPath)) {
        throw new OmpError("Choose an HTML or Markdown file for the conversation export.");
      }
      const { outputPath } = request;
      const html = () => client.request("export_html", { outputPath });
      if (session.harness !== "omp") await html();
      else {
        // OMP keeps a navigated leaf in memory only, so the file alone would export the abandoned branch.
        const tree = await client.request<{ leafId?: string }>("get_tree").catch(() => undefined);
        await exportChat(session.entry.path, session.entry.cwd, outputPath, html, tree?.leafId);
      }
      return {};
    }
    case "omp-chat-action": {
      // Plan first only changes the next tool call, so it needs no ready session.
      if (request.action === "plan") {
        if (harnessOf(chatId) !== "ryoni") throw new OmpError("Plan first is only available in Ryoni's own harness.");
        await updateChatHarness(chatId, { plan: request.value === "on" });
        return { ompChat: await getDetail(chatId) };
      }
      if (request.action === "retry") {
        await client.request("retry_now");
        return { ompChat: await getDetail(chatId) };
      }
      if (request.action === "rename" && session.pending && session.detail.status === "Opening conversation…") await session.opening;
      if (!session.bound || session.pending || session.detail.busy) throw new OmpError("Wait for the conversation to be ready.");
      if (request.action === "history") return { ompHistory: await history(client) };
      if (request.action === "rename") {
        const name = copy(request.value, 120)?.trim();
        if (!name) throw new OmpError("Enter a conversation name.");
        await client.request("set_session_name", { name });
      } else if (request.action === "clear") {
        await client.request("clear_context");
        forgetDesktop(`omp:${chatId}`);
        session.events.length = 0;
        session.roster.clear();
        session.subagents.clear();
      } else if (request.action === "compact") {
        await client.request("compact");
        forgetDesktop(`omp:${chatId}`);
      } else if (request.action === "resume") {
        await client.request("resume");
      } else if (request.action === "fork" || request.action === "navigate") {
        const entryId = copy(request.value, 150);
        if (request.action === "navigate" && !entryId) throw new OmpError("Select a point in the conversation.");
        const result = await client.request<{ cancelled?: boolean; editorText?: string }>(request.action === "fork" ? "fork" : "navigate_tree", { entryId });
        if (result.cancelled) throw new OmpError(`${harnessNames[session.harness]} canceled this change.`);
        forgetDesktop(`omp:${chatId}`);
        if (typeof result.editorText === "string") {
          session.detail.replacement = displayUserText(result.editorText).trim();
          session.detail.replacementVersion = (session.detail.replacementVersion ?? 0) + 1;
        }
      }
      await Promise.all([syncState(session), syncMessages(session)]);
      return { ompChat: { ...session.detail }, ompNewChat: publicEntry(session.entry) };
    }
  }
  return { ompChat: await getDetail(session.entry.id) };
}

const reap = setInterval(() => {
  for (const [id, handle] of sessions) void handle.then(session => {
    if (Date.now() - session.touched < 10 * 60_000 || !canClose(session)) return;
    if (sessions.get(id) === handle) void closeSession(session);
  }).catch(() => undefined);
}, 30_000).unref();

export function recoverOmpChats() {
  for (const [id, recovery] of interruptedChats()) {
    if (onlyTurn(recovery)) {
      checkpoint(id, undefined, []);
      // A failure that was already written there says more than this does. A chat that is gone gets no record.
      if (!chatHarness(id)?.error) void findOmpChat(id).then(() => updateChatHarness(id, { error: "Ryoni restarted before this turn was finished." })).catch(() => undefined);
      continue;
    }
    void connect(id, false, recovery).catch(() => onAttention(id));
  }
}

export async function activeChatPid(id?: string) {
  return id ? (await sessions.get(id)?.catch(() => undefined))?.client.pid : undefined;
}

export function stopOmpChats() {
  stopCheckpoints();
  clearInterval(reap);
  for (const handle of sessions.values()) void handle.then(session => {
    session.controller?.abort();
    return session.client.close();
  }).catch(() => undefined);
  sessions.clear();
}
