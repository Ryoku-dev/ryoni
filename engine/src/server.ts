import { poolRequest } from "./harness/ryoni/pool";
import { localRequest, onLocalChange, startLocal, stopLocal } from "./local/local";
import { obscuraVersion } from "./harness/ryoni/obscura";
import { computerBusy, computerControl, computerSettings, computerStatus, computerTask, freshModels, saveComputerModel, saveRenamedComputerModel, saveVision, visionState, watchComputer } from "./computer";
import { closeHands, visionApps, visionCheck } from "./vision/hands";
import { history, removeHistory } from "./vision/history";
import { forget, memories } from "./vision/memory";
import { addNote, appNotes, removeNote } from "./vision/notes";
import { closeOverlay, demo, refreshOverlay, setVoice, waitVoice } from "./vision/overlay";
import { visionSettings } from "./vision/settings";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import { homedir } from "node:os";
import { access, mkdir, rm, stat } from "node:fs/promises";
import { statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { openTeamRuntime, toolReceipt } from "./team-runtime";
import { openTaskFlow, questionTool, taskTool } from "./task-flow-runtime";
import { ryoniChatLink } from "../../desktop/src/chat-links-api";
import { assignmentSource, moveFlow, openingChoice, ownerWrote, taskContext } from "./task-flow";
import { taskSource, withBotActivity } from "../../desktop/src/lib/task-view";
import { chatNotifications } from "./chat-notifications";
import { desktop, withoutDesktop } from "./desktop";
import { resultFile, touchedFiles } from "./result-file";

// One parse per chat file version: a result list asks about every file in the answer.
const touchedCache = new Map<string, { mtime: number; files: Set<string> }>();
async function touchedByChat(path: string) {
  const mtime = (await stat(path).catch(() => undefined))?.mtimeMs ?? 0;
  const hit = touchedCache.get(path);
  if (hit?.mtime === mtime) return hit.files;
  const files = touchedFiles(await readOmpMessages(path).catch(() => []));
  touchedCache.set(path, { mtime, files });
  if (touchedCache.size > 20) touchedCache.delete(touchedCache.keys().next().value!);
  return files;
}
import { chatGoal, flowFailed, isFlow } from "../../desktop/src/task-flow-api";
import { chatHarness, harnessOf, harnessOff, saveRenamedChats, sweepChatWorkdirs } from "./harness/chat-state";
import { skillFolders } from "./harness/open-chat";
import { opencodePort } from "./harness/opencode/opencode";
import { teamTool } from "./worker-teams";
import { agentReply, botModel } from "./agent";
import { denialStop } from "./bot-tool-approval";
import { botKit, botRun } from "./bot-kit";
import { runningBotClient, stopBotClients, watchBotClients } from "./bot-session";
import { openBotConnectors } from "./bot-connectors";
import { githubOpenTool, withGitHubAttachments } from "./bot-connector-sources";
import { openBotApps } from "./bot-apps";
import { openBotHome } from "./bot-home";
import { handleBotFiles, readBotDocuments } from "./bot-files";
import { botSystemPrompt, usesBotMemory } from "./bot-prompt";
import { botMemoryTool } from "./bot-memory";
import { previewBotModel, providerCatalog, providerModels } from "./harness/omp/models/connections";
import { activeChatPid, composeInChat, recoverOmpChats, dropChatSession, endOwnGoal, exposeOmpConversationTools, hasOwnGoal, newOmpChat, ompChatActivity, ompChatRequest, stopOmpChats, trackOmpAttention, trackOmpCompacted, trackOmpFinished, watchOmpChat } from "./chat/session";
import { findOmpChat, readNativeChatImage, readOmpMessages, searchOmpMessages } from "./chat/saved-chats";
import { chatTrashBusy, deletedChats, purgeStoredChat, refuseDeletingChat, showTrashFiles, trackChatTrash, waitForChatTrash } from "./chat/chat-trash";
import { deleteChatBatch, recoverChatTrash, restoreChatBatch, trashError } from "./chat/trash-requests";
import { updateStagedOmpChat } from "./chat/staged-chats";
import { closeOmpAuth, ompAuth } from "./harness/omp/models/auth";
import { projectArtwork } from "./projects/artwork";
import { beginClone, cloneStatus, initializeProject, ompProjectInfo, projectDirectory, stopClones } from "./projects/projects";
import { OmpError, ompOffMessage, type OmpFrame } from "./harness/omp/client";
import { harnesses, harnessRequest } from "./harness/registry";
import { typedPart } from "./learning/digest";
import { goalAction, resumesGoal, startsGoal } from "./harness/ryoni/pace";
import { botKey, chatKey, compacted, forgetChats, forgetGoneBots, heard, learnedByThread, learningRequest, newTopic, ownerSaved, saidIn, settled, startLearning } from "./learning/learning";
import { botRecallTool, memoryTool, recallTool } from "./learning/tools";
import { memoryContext, saveNotes, sharedNotes } from "./shared-memory";
import { handleOmpSettings } from "./harness/omp/settings/settings";
import { ompLibrary } from "./harness/omp/library/library";
import { sourceControl } from "./source-control";
import { ompWorkspaceStatus } from "./projects/workspace-status";
import { openStore } from "./store";
import { moveBotsAtStart, moveBotsToRyoni, requireRyoniBots } from "./bot-move";
import { installed } from "./commands";
import { beginRun, changeBotWork, releaseRuns, settleRun } from "./task-runs";
import { busySkip, freshThread, nextOccurrence, runOrigin, runnableTask, syncSchedule, unattended } from "./schedule";
import { engineHome, runHome, socketPath } from "./paths";
import { cutReply, leftReplying, noteReplying } from "./bot-replying";
import { normalizeWorkspace } from "../../desktop/src/fixtures";
import { chatMessageLimit, controllerBotId, desktopBot, doctorBotId, settingsBotId, newTask, newThread, permissionLabels, titleFromPrompt, replaceById, type Attachment, type Bot, type Message, type Routine, type Run, type Task, type Thread, type Workspace } from "../../desktop/src/model";
import { doctorStart } from "../../desktop/src/integrations/ryoku/doctor-bot";
import { settingsStart } from "../../desktop/src/integrations/ryoku/settings-bot";
import { runsAtHome } from "./harness/home-model";
import type { EngineRequest, EngineResponse } from "../../desktop/src/engine-api";
import { connectorProviders, githubWatchFor } from "../../desktop/src/bot-connectors-api";
import type { ComposerMentionRef, ComposerMentionScope } from "../../desktop/src/composer-mentions-api";
import type { OmpChatReply, OmpChatRequest, HarnessChatRequest, LocalChatRequest } from "../../desktop/src/chat/chat-api";
import type { OmpTranscriptMessage } from "../../desktop/src/chat/transcript-api";
import { indefiniteSnooze, organizedState, type OmpThreadState } from "../../desktop/src/chat/thread-state";
import { answerConversationApproval, onApprovalChange, pendingConversationApprovals } from "./conversation-approvals";
import { productContext, ryoniContext, ryoniHarnessContext, connectorContext, conversationToolContext, conversationTools, sharedChatTool, workerWorkspaceTool } from "./conversation-tools";
import { composerMentions, describeComposerMentions, shareChats } from "./composer-mentions";
import { ompUsageOverview } from "./harness/omp/usage/usage";
import { ompUsageAllowances } from "./harness/omp/usage/allowances";
import { setRtkPreference } from "./harness/ryoni/tooling";
import { chatBrowserContext, chatContext, displayNote } from "./harness/ryoni/prompt";
import { handleProwl, prowlOffered, prowlTool, stopProwlJobs } from "./prowl";
import { dismissStartNotice, setStartAtSignIn, startNotice } from "./background-runtime";
import { botAutomationContext, botAutomationTools, saveAutomation, toggleAutomation } from "./bot-automation";
import { readBotTimer, setBotTimer } from "./bot-timer";
import { cancelBotLive, heardQueued, startBotLive, stopBotLive, watchBotLive } from "./bot-live";
import { isChatImageReference, saveChatImages, savedChatImage, type ChatImageBlock } from "./chat-images";
import { fullImage } from "./harness/ryoni/images";
import { attachmentContext, localAttachmentPath, savePastedText } from "./attachment-context";
import { defaultVisualBrowser } from "../../desktop/src/visual-browser-api";
import { closeVisualBrowsers, visualBrowserRequest, visualBrowserTool, watchVisualBrowser } from "./visual-browser";
import { voiceContext, voiceReply, voiceThread } from "./voice";
import { commitAsk, commitDraft, commitSubject, workspaceCommit, workspaceDiff, workspaceFile, workspaceFiles, workspacePush, workspaceRevert } from "./workspace-tools";
import { turnChanges, undoTurn } from "./turn-undo";
import { serveShown, showCode, shownFromAnswer, shownText, showTool } from "./shown-media";
import { answerSecretRequest, clearSecretFiles, secretContext, secretTool } from "./secret-requests";
import { closeTerminal, closeTerminals, holdTerminal, openTerminal, resizeTerminal, terminalsBusy, watchTerminal, writeTerminal } from "./terminal";
import { limitReply } from "./limit-reply";

process.umask(0o077);
clearSecretFiles();
const store = await openStore();
await moveBotsAtStart(store);
await saveRenamedChats();
saveRenamedComputerModel();
await recoverChatTrash(store).catch(() => console.error("Could not check Recently deleted for interrupted changes."));
const active = new Set<string>();
const activeRoutines = new Set<string>();
let handingOff = false;
const flows = openTaskFlow(store, active, startFlowTurn);
const teams = openTeamRuntime(store, active, flows.tick);
await teams.recover();
await flows.recover();
const botApps = await openBotApps(botId => store.read().workspace.bots.some(bot => bot.id === botId));
const id = /^[a-z0-9:-]{1,90}$/i;
const prowlEnabled = () => store.read().workspace.preferences.prowlEnabled !== false;
setRtkPreference(() => store.read().workspace.preferences.preferRtk !== false);
const rtkContext = () => process.env.RYONI_RTK && process.env.RTK_DISABLED !== "1" && store.read().workspace.preferences.preferRtk !== false
  ? "\nRyoni includes RTK. Prefer `rtk git status` for an overview and `rtk test <command>` for noisy test suites when shell access is allowed. Use the original command for exact output, patches, pipelines or scripts. Never rerun a side effect for more output."
  : "";
const browserPreferences = () => store.read().workspace.preferences.visualBrowser ?? defaultVisualBrowser;
const visualContext = "Keep research in the chat: search it, read the best results there, and use a headless web tool for a page that needs clicks or a form, so the answers land in the conversation instead of a panel. Use the ryoni_browser tool, which the user can watch, only for browser work they ask to watch or take over, for a page that needs them to sign in, or when they agree to open a site that blocked automated reading. If the user takes control, wait for another request before using the visual browser again.";
const ryokuSwitches = () => store.read().workspace.preferences.ryoku;
const engineChatAlerts = await installed("notify-send");
const alerts = chatNotifications(engineChatAlerts, () => store.read().workspace.preferences.chatAlerts);
if (engineChatAlerts) {
  let asked = new Set<string>();
  onApprovalChange(() => {
    const approvals = pendingConversationApprovals();
    for (const { id, origin } of approvals) {
      if (asked.has(id)) continue;
      const thread = origin.kind === "bot" ? store.read().workspace.threads.find(row => row.id === origin.id) : undefined;
      if (thread) alerts.send({ kind: "bot", botId: thread.botId, id: thread.id }, "attention");
      else if (origin.kind === "project") alerts.send({ kind: "omp", id: origin.id }, "attention");
    }
    asked = new Set(approvals.map(row => row.id));
  });
  let stages = new Map<string, string>(store.read().workspace.tasks.filter(isFlow).map(task => [task.id, task.flow.stage]));
  store.onChange(() => {
    const { tasks } = store.read().workspace;
    const next = new Map<string, string>();
    for (const task of tasks.filter(isFlow)) {
      const { stage, fresh } = task.flow;
      next.set(task.id, stage);
      if (!stages.has(task.id) || stages.get(task.id) === stage || stage !== "ask" && !(stage === "done" && fresh)) continue;
      const thread = task.threadId && { kind: "bot" as const, botId: task.botId, id: task.threadId };
      const link = taskSource(tasks, task) || thread;
      if (link) alerts.send(link, flowFailed(task.flow) ? "failed" : stage === "ask" ? "attention" : "finished");
    }
    stages = next;
  });
}

function result(fields: Partial<EngineResponse> = {}): EngineResponse {
  const { revision, workspace } = store.read();
  return { revision, workspace, engineChatAlerts, active: Array.from(active), conversationApprovals: pendingConversationApprovals(), startNotice: startNotice(), botLearned: learnedByThread(), ...fields };
}

async function writeNativeDraft(chatId: string, text: string, refuseOverwrite = false, expected?: string) {
  // Before the first send there is no transcript to reconnect the draft to its project.
  if (expected === undefined) {
    const chat = await findOmpChat(chatId);
    await updateStagedOmpChat(chat, text ? "draft" : "discard");
  }
  return store.write(({ workspace }) => {
    const drafts = { ...workspace.ompDrafts };
    if (expected !== undefined && (drafts[chatId] ?? "") !== expected) return { result: undefined };
    if (refuseOverwrite && drafts[chatId]) throw new OmpError("This conversation already has a draft. Leave it for the user to review.");
    if (drafts[chatId] === text || (!text && !drafts[chatId])) return { result: undefined };
    delete drafts[chatId];
    if (text) drafts[chatId] = text;
    return { workspace: { ...workspace, ompDrafts: Object.fromEntries(Object.entries(drafts).slice(-140)) }, result: undefined };
  });
}

function changeThreadState(chatId: string, change: (state: OmpThreadState) => OmpThreadState | undefined) {
  return store.write(({ workspace }) => {
    const next = change(workspace.ompThreadStates?.[chatId] ?? {});
    return { result: undefined, workspace: next && { ...workspace, ompThreadStates: { ...workspace.ompThreadStates, [chatId]: next } } };
  });
}

function wakeThread(chatId: string, snoozeOnly = false) {
  return changeThreadState(chatId, ({ settledAt, snoozedUntil, keepActive, pinnedAt }) => {
    if (!snoozedUntil && (!settledAt || snoozeOnly)) return;
    return { keepActive, pinnedAt, resumedAt: Date.now() };
  });
}

trackOmpAttention(id => {
  alerts.send({ kind: "omp", id }, "attention");
  void wakeThread(id, true).catch(error => console.error(error));
});
trackOmpFinished(id => {
  alerts.send({ kind: "omp", id }, "finished");
  void settled(chatKey(id)).catch(() => undefined);
});
trackOmpCompacted(id => compacted(chatKey(id)));

async function organizeThread(request: Extract<OmpChatRequest, { op: "omp-chat-organize" }>) {
  const { chatId, action, until } = request;
  await findOmpChat(chatId);
  const activity = withBotActivity(await ompChatActivity(), store.read().workspace, pendingConversationApprovals())[chatId];
  const now = Date.now();
  if (action === "settle" && (activity?.working || activity?.attention)) throw new OmpError("Wait for this conversation before settling it.");
  // Archived work is put away, and a goal left there would start again with the next word.
  if (action === "settle") await endOwnGoal(chatId);
  if (action === "snooze") {
    if (activity?.attention) throw new OmpError("Answer the conversation’s request before snoozing it.");
    if (!Number.isSafeInteger(until) || until! <= now || until! > indefiniteSnooze) throw new OmpError("Choose a future wake time.");
  }
  await changeThreadState(chatId, state => {
    const next = organizedState(state, action, now, until);
    if (!next) throw new OmpError("Choose a conversation action.");
    return next;
  });
  return result();
}

/** Attaching a chat is the owner's permission for this conversation to read it. */
async function shareMentions(mentions: ComposerMentionRef[], scope: ComposerMentionScope, conversationId: string) {
  const described = await describeComposerMentions(mentions, scope, conversationId, store.read().workspace);
  if (described.chats.length) await store.write(({ workspace }) => ({ result: undefined,
    workspace: { ...workspace, sharedChats: shareChats(workspace.sharedChats, conversationId, described.chats) } }));
  return described;
}

/** A goal the owner handed to a bot. Every other goal runs in the chat itself. */
async function monitoredGoal(request: Extract<OmpChatRequest, { op: "omp-chat-goal" }>) {
  const { chatId, action } = request;
  const chat = await findOmpChat(chatId);
  const workspace = store.read().workspace;
  const source = assignmentSource(workspace, localOrigin(chat));
  if (action === "create") {
    if (request.budget !== undefined) throw new OmpError("A token budget needs a goal in this chat, not one for a bot.");
    const text = request.objective?.trim() ?? "";
    const taskId = await flows.handle({ op: "task-create", text, botId: request.botId, goal: true, ...source });
    // Naming the chat is optional. Never invite a second submission after the job has started.
    const renamed = chat.title === "New conversation" ? await ompChatRequest({
      op: "omp-chat-action", chatId, action: "rename", value: text.split("\n")[0].slice(0, 92),
    }).catch(() => undefined) : undefined;
    await wakeThread(chatId);
    return result({ taskId, ompNewChat: renamed?.ompNewChat });
  }
  const goal = chatGoal(workspace.tasks, source.sourceChat);
  if (action === "get") return result({ taskId: goal?.id });
  if (!goal) throw new OmpError("This conversation has no active goal.");
  if (action === "work" && ["done", "held", "ask"].includes(goal.flow.stage)) throw new OmpError("Resume the goal before working on it.");
  if (action === "pause" || action === "drop" || action === "resume") {
    await flows.handle({ op: action === "drop" ? "task-archive" : action === "pause" ? "task-stop" : "task-resume", taskId: goal.id });
    if (action === "resume") await wakeThread(chatId);
  } else if (action !== "work") throw new OmpError("Choose a goal action.");
  return result({ taskId: goal.id });
}

/** Only the owner's list may ask for a delete, and never for more than a screenful at a time. */
function pickedChatIds(value: unknown) {
  const ids = Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === "string"))] : [];
  if (!ids.length || ids.length > 60) throw new OmpError("Choose the chats you want to delete.");
  return ids;
}

function trashChats(request: LocalChatRequest) {
  return trackChatTrash(() => handleTrash(request));
}

async function handleTrash(request: LocalChatRequest) {
  if (request.op === "omp-chat-trash") return result({ ompTrash: await deletedChats() });
  if (request.op === "omp-chat-purge") {
    try { await purgeStoredChat(request.chatId); return result(); }
    catch (error) { return result({ ompTrashError: trashError(error, "Could not permanently remove this chat.") }); }
  }
  if (request.op === "omp-chat-show-trash") {
    try { await showTrashFiles(request.chatId); return result(); }
    catch (error) { return result({ ompTrashError: trashError(error, "Could not open the trash folder.") }); }
  }
  const ids = pickedChatIds("chatIds" in request ? request.chatIds : []);
  if (request.op === "omp-chat-restore") return result(await restoreChatBatch(ids, store));
  const ompDeleteResults = await deleteChatBatch(ids, store, async id => {
    const live = await ompChatActivity(), approvals = pendingConversationApprovals();
    const activity = withBotActivity(live, store.read().workspace, approvals)[id];
    return approvals.some(item => item.origin.kind === "project" && item.origin.id === id) ? { ...activity, attention: true } : activity;
  }, dropChatSession);
  const ompDeleted = ompDeleteResults.flatMap(row => "chat" in row ? [row.chat] : []);
  forgetChats(ompDeleteResults.filter(row => row.status === "deleted" || row.status === "hidden").map(row => row.id));
  return result({ ompDeleteResults, ompDeleted });
}

/** Chats the owner deletes are Ryoni's own business; the rest goes to the running harness. */
function chatRequest(request: OmpChatRequest): Promise<OmpChatReply> {
  switch (request.op) {
    case "omp-chat-organize": return organizeThread(request);
    case "omp-chat-delete": case "omp-chat-restore": case "omp-chat-trash": case "omp-chat-purge": case "omp-chat-show-trash": return trashChats(request);
    default: return nativeChat(request);
  }
}

async function heardAboutWork(sourceChat: string, told: boolean) {
  if (store.read().workspace.deletedWork?.some(row => row.sourceChat === sourceChat)) {
    await store.write(({ workspace }) => ({ workspace: ownerWrote(workspace, sourceChat, told), result: undefined }));
  }
}

async function nativeChat(request: HarnessChatRequest) {
  const own = request.op === "omp-chat-goal" && harnessOf(request.chatId) !== "omp";
  if (own && (request.botId || request.action !== "create" && !await hasOwnGoal(request.chatId))) return monitoredGoal(request);
  const said = request.op === "omp-send" ? request : own && request.objective ? { ...request, text: request.objective } : undefined;
  if (said) {
    refuseDeletingChat(said.chatId);
    if (typeof said.text !== "string" || said.text.length > chatMessageLimit) {
      throw new OmpError("Enter a message of up to 24,000 characters.");
    }
  }
  const modelContext = said?.mentions?.length
    ? (await shareMentions(said.mentions, { chatId: said.chatId }, said.chatId)).context : undefined;
  const linked = said && !said.text.trimStart().startsWith("/")
    ? taskContext(store.read().workspace, ryoniChatLink({ kind: "omp", id: said.chatId })) : undefined;
  // Ryoni has to know it cannot see the screen, or it describes shortcuts it has never looked at.
  const ryoku = said ? await (await desktop())?.message(ryokuSwitches) : undefined;
  const context = said ? [await attachmentContext(modelContext, said.images), linked,
    productContext(said.text, { ryoku: !!ryoku, desktop: ryoku?.reachable }), ryoku?.text].filter(Boolean).join("\n\n") : undefined;
  const reply = await ompChatRequest(request, context);
  const sent = said ?? (request.op === "omp-chat-queue" && "text" in request && request.action !== "remove" ? request : undefined);
  if (sent) {
    await writeNativeDraft(sent.chatId, "", false, sent.text);
    await heardAboutWork(ryoniChatLink({ kind: "omp", id: sent.chatId }), !!linked);
  }
  if ((request.op === "omp-cancel" || own) && reply.ompStoppedDraft) {
    await store.write(({ workspace }) => {
      const draft = [workspace.ompDrafts?.[request.chatId], reply.ompStoppedDraft].filter(Boolean).join("\n\n");
      return { result: undefined, workspace: { ...workspace, ompDrafts: { ...workspace.ompDrafts, [request.chatId]: draft } } };
    });
  }
  if ((request.op === "omp-send" && !request.text.trimStart().startsWith("/")) ||
    (request.op === "omp-chat-goal" && ["work", "create", "resume"].includes(request.action)) ||
    (request.op === "omp-chat-queue" && request.action !== "remove")) await wakeThread(request.chatId);
  return result(reply);
}

function currentThread(workspace: Workspace, botId: string, threadId?: string) {
  if (threadId) {
    const thread = workspace.threads.find(item => item.id === threadId && item.botId === botId);
    if (!thread) throw new Error("This conversation is no longer available.");
    return thread;
  }
  return workspace.threads.find(item => item.id === workspace.selectedThreads[botId] && item.botId === botId)
    ?? workspace.threads.find(item => item.botId === botId) ?? newThread(botId);
}

function updateThread(workspace: Workspace, thread: Thread, focus = true): Workspace {
  return {
    ...workspace,
    selectedBot: focus ? thread.botId : workspace.selectedBot,
    selectedThreads: focus ? { ...workspace.selectedThreads, [thread.botId]: thread.id } : workspace.selectedThreads,
    threads: replaceById(workspace.threads, thread),
  };
}

function attachments(value: Attachment[] = []) {
  if (!Array.isArray(value)) throw new Error("Invalid attachments.");
  return value.slice(0, 20).filter(item => typeof item?.id === "string" && typeof item.name === "string")
    .map(item => ({ id: item.id.slice(0, 512), name: item.name.slice(0, 255), size: Number.isFinite(item.size) ? Math.max(0, item.size) : 0,
      path: localAttachmentPath(item.path) ? item.path : undefined }));
}

function normalizeForWrite(input: unknown, prior: Workspace, moving = false) {
  const read = normalizeWorkspace(input);
  if (!read) throw new Error("Invalid workspace changes.");
  // A copy saved by an older build is moved; a window that offers another harness is told no.
  const workspace = moving ? moveBotsToRyoni(read) : read;
  requireRyoniBots(workspace);
  const assigned = new Set(prior.tasks.filter(t => t.assignment).map(t => t.id));
  const managed = new Set(prior.routines.filter(r => r.goalId).map(r => r.id));
  if (prior.teams?.some(team => team.members.some(m => !workspace.bots.some(b => b.id === m.botId)))) {
    throw new OmpError("Remove this bot from its worker team first.");
  }
  if (prior.goals?.some(g => ["active", "paused"].includes(g.status) && g.members.some(m => !workspace.bots.some(b => b.id === m.botId)))) {
    throw new OmpError("This worker has an open goal.");
  }
  // Handed-over tasks move only through their own requests, so an older copy in a window cannot rewind one.
  const handed = prior.tasks.filter(t => t.flow && workspace.bots.some(b => b.id === t.botId));
  const next = { ...workspace, teams: prior.teams, archivedRooms: prior.archivedRooms, goals: prior.goals, doctorAdded: prior.doctorAdded, settingsBotAdded: prior.settingsBotAdded, deletedWork: prior.deletedWork,
    tasks: [...workspace.tasks.filter(t => !t.assignment && !t.flow && !assigned.has(t.id) && !prior.tasks.some(p => p.flow && p.id === t.id)), ...handed, ...prior.tasks.filter(t => t.assignment)],
    routines: [...workspace.routines.filter(r => !r.goalId && !managed.has(r.id) && !assigned.has(r.taskId)), ...prior.routines.filter(r => r.goalId)] };
  return { ...next, routines: syncSchedule(next, prior) };
}

/** A message to the Settings bot. It gets Settings' own tools, whatever else a bot of this workspace may use. */
async function settingsReply(bot: Bot, shared: Workspace["preferences"]["sharedModel"], thread: Thread, text: string, ownerChat: boolean, modelContext: string | undefined,
  turn: NonNullable<Parameters<typeof agentReply>[7]>, images?: ChatImageBlock[]) {
  // Nobody could answer its cards in a run without its chat open.
  if (!ownerChat) throw new OmpError("Settings only answers in its own chat.");
  const ryoku = await desktop();
  if (!ryoku) throw new OmpError(settingsStart.away);
  turn.phase("Opening Settings");
  const { provider, model } = await botModel(bot, shared);
  const job = await ryoku.settingsTurn(() => ({ kind: "bot", id: thread.id, title: `${bot.name} › ${thread.title}` }),
    await runsAtHome("ryoni", provider, model).catch(() => false), turn.signal);
  try {
    const reply = await agentReply(bot, shared, thread, text, false, () => job.tools, modelContext, turn, false, true, images,
      { app: job.instructions, context: "", interactiveHost: false, desktop: false, ownerChat, ownerText: text, keep: true });
    return { ...reply, text: [reply.text, job.end()].filter(Boolean).join("\n\n") };
  } catch (cause) {
    await job.close();
    const did = job.did();
    if (!did) throw cause;
    throw new OmpError(`${did}\n\n${cause instanceof OmpError ? cause.message : "Ryoni could not finish its reply."}`);
  } finally { await job.close(); }
}

function startTurn(bot: Bot, origin: Thread, text: string, work?: { task: Task; routine?: Routine; timed?: boolean; inbound?: boolean; githubItems?: Record<string, unknown> }, modelContext?: string, direct = false, images?: ChatImageBlock[]) {
  const messageId = crypto.randomUUID();
  const initial = store.read();
  const live = startBotLive(origin.id);
  let answered = false;
  let learnFrom: { provider: string; id: string } | undefined;
  // The owner handed this over, so the bot works with the same tools and questions as in its own chat.
  const ownerChat = direct && !work;
  const handed = !!work?.task.flow && !work.inbound && !work.timed;
  if (handed) direct = true;
  // Only the owner's own chat takes a message into a running reply. A routine or a handed task is not theirs to redirect from here.
  const handedOver: QueuedMessage[] = [];
  if (ownerChat) { steerable.set(origin.id, handedOver); noteReplying(steerable.keys()); }
  let recorded: Promise<unknown> = Promise.resolve();
  /** A queued message the bot has read moves from the queue into the conversation, where it was read. */
  const heard = (frame: OmpFrame) => {
    const read = heardQueued(handedOver, frame);
    if (!read) return live.frame(frame);
    // What the bot wrote and did before it read the message stays before it, as a reply of its own, and the rest starts empty.
    const words = live.written(), rows = live.completedActivity();
    live.restart();
    const at = Date.now(), gone = new Set(read.map(item => item.id));
    recorded = recorded.then(() => store.write(({ workspace }) => {
      const thread = workspace.threads.find(item => item.id === origin.id);
      if (!thread) return { result: undefined };
      const queued = thread.queued?.filter(item => !gone.has(item.id));
      const said: OmpTranscriptMessage[] = [...(words || rows?.length ? [{ id: crypto.randomUUID(), role: "bot" as const, text: words ?? "", at, activity: rows }] : []),
        ...read.map(item => ({ id: crypto.randomUUID(), role: "user" as const, text: item.text, at }))];
      return { result: undefined, workspace: updateThread(workspace, { ...thread, queued: queued?.length ? queued : undefined, messages: [...thread.messages, ...said] }, false) };
    })).catch(() => console.error("Ryoni could not save a message the bot read."));
  };
  void (async () => {
    let reply: Awaited<ReturnType<typeof agentReply>> | undefined;
    let githubItems = work?.githubItems;
    let error = "";
    let question: string | undefined;
    // A question ends the worker's turn without marking the assignment as canceled.
    const pause = handed ? new AbortController() : undefined;
    const halt = work ? denialStop() : undefined;
    const turn = { ...live, frame: heard, signal: pause || halt ? AbortSignal.any([live.signal, ...[pause, halt].flatMap(item => item ? [item.signal] : [])]) : live.signal };
    const workers = new Set<string>();
    if (bot.id === settingsBotId) try { reply = await settingsReply(bot, initial.workspace.preferences.sharedModel, origin, text, ownerChat, modelContext, turn, images); }
    catch (cause) { error = cause instanceof OmpError ? cause.message : "Ryoni could not complete this turn. Try again."; }
    else try {
      const manager = bot.id === controllerBotId;
      const codeIntelligence = !manager && (!work || handed) && bot.capabilities.includes("knowledge") && await prowlOffered(store.read().workspace.preferences);
      const profile = direct && origin.permission ? { ...bot, permission: origin.permission } : bot;
      // A secret is only useful to a bot that can run commands.
      const secrets = direct && !manager && profile.permission !== "read-only";
      const turnOrigin = { kind: "bot" as const, id: origin.id, botId: bot.id, title: `${bot.name} › ${origin.title}`,
        fullAccess: direct && (!work || handed) && (origin.permission ?? bot.permission) === "full" };
      const assignmentOrigin = () => ({ ...turnOrigin, ownerQuestion: ownerChat ? openingChoice(text) : undefined,
        ownerText: ownerChat ? text : undefined });
      const connectorTarget = { kind: "bot" as const, id: bot.id };
      const kit = botKit(botRun(manager, !!work?.inbound, direct, false, !work), profile.permission);
      const screen = unattended(work) ? "off" : kit.screen;
      const ryoku = await (await desktop())?.botRun({ manager, inbound: !!work?.inbound, direct, doctor: bot.id === doctorBotId }, ryokuSwitches, () => turnOrigin, {
        changes: kit.changes, shell: kit.shell, screen,
        permission: () => {
          const { workspace } = store.read();
          const current = workspace.bots.find(row => row.id === bot.id);
          return current && (workspace.threads.find(row => row.id === origin.id && row.botId === bot.id)?.permission ?? current.permission);
        },
      });
      const ownTools = ryoku?.tools ?? [];
      const watch = turnOrigin.fullAccess && !manager && githubWatchFor(bot.purpose);
      const tools = work && !handed ? (ownTools.length ? () => ownTools : undefined) : (cwd: string) => [
        ...(watch ? [githubOpenTool(watch, data => { githubItems = data; })] : []),
        showTool(() => ({ ...turnOrigin, cwd })),
        ...(ownerChat && usesBotMemory(bot, "chat") ? [botMemoryTool(bot, turnOrigin, () => store.read().workspace.bots.find(row => row.id === bot.id), () => saidIn(botKey(bot.id, origin.id)))] : []),
        ...(ownerChat && !manager ? [botRecallTool(bot.id, origin.id, () => store.read().workspace.threads)] : []),
        ...(secrets ? [secretTool(() => turnOrigin)] : []),
        ...(pause ? [questionTool(text => { question ??= text; pause.abort(); })] : botAutomationTools(store, assignmentOrigin, manager ? id => workers.add(id) : undefined, flows.tick)),
        ...(direct && !handed ? [taskTool(store, flows, assignmentOrigin)] : []),
        ...(ownerChat && !manager ? [workerWorkspaceTool(store)] : []),
        ...(manager && direct ? [teamTool(store, turnOrigin)] : []),
        ...(direct && !manager ? botApps.tools(connectorTarget, () => turnOrigin) : []),
        ...(direct && bot.id === controllerBotId ? botApps.controllerTools(turnOrigin, id => store.read().workspace.bots.find(item => item.id === id)?.name) : []),
        ...(bot.id === controllerBotId ? conversationTools(conversationEnvironment, () => ({ ...turnOrigin, cwd }))
          : direct && store.read().workspace.sharedChats?.[origin.id]?.length ? [sharedChatTool(conversationEnvironment, () => ({ ...turnOrigin, cwd }))] : []),
        ...(codeIntelligence ? [prowlTool(() => cwd, prowlEnabled)] : []),
        ...(direct && !manager && browserPreferences().agent ? [visualBrowserTool(() => `bot-${origin.id}`, browserPreferences)] : []),
        ...ryoku?.machines(cwd) ?? [],
        ...ownTools,
      ];
      reply = await agentReply(profile, initial.workspace.preferences.sharedModel, origin, text, work?.task.action === "storage-review", tools, modelContext, turn, work?.inbound, direct, images,
        direct ? { ownerChat, keep: true, denied: halt?.denied, ownerText: handed ? work?.task.flow?.ownerText : ownerChat ? text : undefined, project: handed ? work?.task.flow?.project : undefined, context: manager ? "Use only the provided team management, assignment, conversation, memory and ryoni_show tools." : `${visualContext}\n${connectorContext}\n${ryoku?.context ?? ""}${secrets ? `\n${secretContext}` : ""}${profile.permission === "read-only" || work?.inbound ? "" : rtkContext()}`, interactiveHost: ryoku?.interactive || browserPreferences().agent ||
          botApps.hasAccess(connectorTarget) || bot.id === controllerBotId, desktop: browserPreferences().desktopForBots }
          : { context: ryoku?.context ?? "", interactiveHost: false, desktop: false, automation: !!work && ownTools.length > 0, asked: !work, keep: true, denied: halt?.denied });
    }
    catch (cause) { error = cause instanceof OmpError ? cause.message : "Ryoni could not complete this turn. Try again."; }
    const refusal = halt?.outcome(handed);
    if (refusal?.question) question ??= refusal.question;
    if (refusal?.error) error = refusal.error;
    // A routine that reached its bot mid-turn skips with a note; the owner's own turn still fails.
    const skipped = busySkip(work?.timed, error);
    answered = !!reply && !question;
    if (answered && ownerChat && reply?.harness === "ryoni") learnFrom = reply.model;
    await recorded;
    const activity = live.completedActivity();
    // We received the question before interrupting the model. Other unfinished tools stay interrupted.
    if (question && !live.signal.aborted) {
      const asked = activity?.find(row => row.name === "ryoni_ask_owner" && row.state === "cancelled");
      if (asked) asked.state = "complete";
    }
    const saved = await store.write<boolean | undefined>(({ workspace }) => {
      const thread = workspace.threads.find(item => item.id === origin.id);
      if (!thread) return { result: undefined };
      const existing = work ? workspace.tasks.find(task => task.id === work.task.id)
        : workspace.tasks.find(task => task.threadId === thread.id && task.action === "storage-review");
      const scheduled = work?.timed && work.routine;
      const schedule = scheduled && workspace.routines.find(item => item.id === scheduled.id && item.nextAt === scheduled.nextAt && !item.paused);
      if (work && !existing) return { result: undefined };
      const task = existing ?? (reply?.reviewedStorage ? {
        ...newTask(thread.botId), title: "Review Downloads", detail: "Measure file types and available space without changing files.",
        threadId: thread.id, action: "storage-review" as const,
      } : undefined);
      const at = Date.now();
      const response: OmpTranscriptMessage = {
        id: messageId, role: reply || question ? "bot" : "event", text: question ?? (reply ? withGitHubAttachments(reply.text, githubItems) : skipped ?? error), at,
        taskId: reply?.reviewedStorage ? task?.id : undefined, tool: reply?.reviewedStorage ? "storage-review" : undefined,
        workerIds: reply && workers.size ? [...workers] : undefined,
        model: reply?.model, activity, ...runOrigin(work), failed: !reply && !question && !skipped || undefined,
      };
      const stopped = live.signal.aborted;
      // A stopped reply keeps the words it had written, as an answer of its own before the line that says it stopped.
      const written = stopped && !reply && !question ? live.written() : undefined;
      const said: OmpTranscriptMessage[] = written ? [{ id: crypto.randomUUID(), role: "bot", text: written, at, activity, ...runOrigin(work) }, { ...response, activity: undefined }] : [response];
      const next = updateThread(workspace, { ...thread, messages: [...thread.messages, ...said] }, false);
      if (work && task) {
        const run: Run = { at, botId: bot.id, taskId: task.id, threadId: thread.id, id: messageId, routineId: work.routine?.id, failed: response.failed,
          inbox: work.routine?.destination === "inbox" && !response.failed || undefined };
        if (schedule) {
          const nextAt = nextOccurrence(schedule, at);
          next.routines = replaceById(next.routines, { ...schedule, nextAt, completed: !nextAt });
        }
        if (!stopped && !skipped) next.runs = [run, ...next.runs];
        if (handed) return { result: undefined, workspace: flows.report(next, task.id, { text: response.text, activity, question, failed: response.failed, stopped }, toolReceipt(activity)) };
        next.tasks = replaceById(next.tasks, settleRun(next, task, { failed: response.failed, stopped, inbound: work.inbound }));
      } else if (task && reply?.reviewedStorage) {
        next.tasks = replaceById(next.tasks, task);
      }
      return { workspace: next, result: !task?.flow && !stopped };
    });
    if (saved && !skipped) alerts.send({ kind: "bot", botId: bot.id, id: origin.id }, question ? "attention" : reply ? "finished" : "failed");
  })().catch(() => console.error("Ryoni could not save a turn.")).finally(() => {
    active.delete(origin.id);
    if (steerable.get(origin.id) === handedOver) { steerable.delete(origin.id); noteReplying(steerable.keys()); }
    if (work?.routine) activeRoutines.delete(work.routine.id);
    live.finish();
    if (handed) flows.ended(work.task.id);
    // A stopped or failed reply holds the queue, so nothing is sent into the same problem or past a change of mind.
    if (learnFrom && !live.signal.aborted) void settled(botKey(bot.id, origin.id), learnFrom).catch(() => undefined);
    if (sendAfterStop.delete(origin.id) || answered && !live.signal.aborted) void sendQueued(origin.id).catch(() => console.error("A queued bot message could not be sent."));
  });
  return result({ threadId: origin.id, messageId });
}

/** Gives a bot one handed-over task. Each task keeps one conversation, so a second attempt remembers the first. */
async function startFlowTurn({ id: taskId }: Task, prompt: string) {
  let reserved: string | undefined;
  const setup = await store.write<{ bot: Bot; thread: Thread; task: Task } | undefined>(({ workspace }) => {
    const task = workspace.tasks.find(item => item.id === taskId);
    const bot = workspace.bots.find(item => item.id === task?.botId);
    if (task?.flow?.stage !== "ready" || !bot || bot.paused) return { result: undefined };
    const thread = workspace.threads.find(item => item.id === task.threadId && item.botId === bot.id) ?? { ...newThread(bot.id), title: task.title };
    if (active.has(thread.id)) return { result: undefined };
    active.add(thread.id);
    reserved = thread.id;
    const asked = { ...thread, messages: [...thread.messages, { id: crypto.randomUUID(), role: "user" as const, text: prompt, at: Date.now(), source: "agent" as const }] };
    const started = moveFlow({ ...task, flow: task.flow, threadId: thread.id, running: { at: Date.now(), threadId: thread.id } }, "work", {}, { kind: "started", botId: bot.id });
    return { result: { bot, thread, task: started }, workspace: { ...updateThread(workspace, asked, false), tasks: replaceById(workspace.tasks, started) } };
  }).catch(error => {
    if (reserved) active.delete(reserved);
    throw error;
  });
  if (!setup) return false;
  startTurn(setup.bot, setup.thread, prompt, { task: setup.task });
  return true;
}

function changeQueue(threadId: string, change: (queued: NonNullable<Thread["queued"]>) => NonNullable<Thread["queued"]>) {
  return store.write(({ workspace }) => {
    const thread = workspace.threads.find(item => item.id === threadId);
    if (!thread) return { result: undefined };
    const queued = change(thread.queued ?? []);
    return { result: undefined, workspace: updateThread(workspace, { ...thread, queued: queued.length ? queued : undefined }, false) };
  });
}

/** Conversations whose owner pressed Send now mid-reply: the queue goes on as soon as that reply has stopped. */
const sendAfterStop = new Set<string>();

type QueuedMessage = NonNullable<Thread["queued"]>[number];
/** Conversations where the owner's own reply is running, with the queued messages already handed to it. */
const steerable = new Map<string, QueuedMessage[]>();

/** Bot chats the last engine left in the middle of a reply say so, which brings Try again with it. */
async function reportCutReplies() {
  const ids = leftReplying();
  if (!ids.length) return;
  await store.write(({ workspace }) => ({ result: undefined, workspace: ids.reduce((next, id) => {
    const thread = next.threads.find(item => item.id === id), cut = thread && cutReply(thread);
    return cut ? updateThread(next, cut, false) : next;
  }, workspace) })).catch(() => console.error("Ryoni could not mark the replies it cut."));
  noteReplying(steerable.keys());
}

/** Hands queued messages to the running reply, which reads them at its next step. One it cannot take waits for the reply to end, as before. */
async function steerQueued(threadId: string) {
  const handed = steerable.get(threadId), client = runningBotClient(threadId);
  if (!handed || !client) return;
  for (const item of store.read().workspace.threads.find(thread => thread.id === threadId)?.queued ?? []) {
    if (handed.some(row => row.id === item.id)) continue;
    handed.push(item);
    if (await client.request("steer", { message: item.text }, 4000).then(() => true, () => false)) continue;
    handed.splice(handed.indexOf(item), 1);
    return;
  }
}

async function sendQueued(threadId: string) {
  if (active.has(threadId)) return;
  const thread = store.read().workspace.threads.find(item => item.id === threadId);
  const next = thread?.queued?.[0];
  if (thread && next) await createTurn({ op: "send", botId: thread.botId, threadId, text: next.text }, true, next.id);
}

async function createTurn(request: Extract<EngineRequest, { op: "send" | "draft" }>, focus = true, queued?: string, extraContext?: string) {
  if (typeof request.text !== "string" || !id.test(request.botId)) throw new Error("Invalid message.");
  if (request.text.length > chatMessageLimit) throw new OmpError("A message can be at most 24,000 characters.");
  if (request.op === "send" && request.botId === doctorBotId && !await desktop()) throw new OmpError(doctorStart.away);
  if (request.op === "send" && request.botId === settingsBotId && !await desktop()) throw new OmpError(settingsStart.away);
  const text = request.text;
  const files = attachments(request.files);
  const sending = request.op === "send";
  const images = request.op === "send" ? await saveChatImages(request.images) : [];
  const shared = request.op === "send" && request.mentions?.length
    ? await shareMentions(request.mentions, { botId: request.botId }, currentThread(store.read().workspace, request.botId, request.threadId).id) : undefined;
  const found = request.op === "send" ? await attachmentContext(shared?.context, request.images, files) : undefined;
  let reserved: string | undefined;
  try {
    const setup = await store.write<{ bot: Bot; thread: Thread; busy?: never } | { threadId: string; busy: true }>(({ workspace }) => {
      const bot = workspace.bots.find(item => item.id === request.botId);
      if (!bot) throw new Error("This bot is no longer available.");
      const fresh = request.op === "draft" && request.newThread === true;
      if (fresh && request.threadId !== undefined) throw new OmpError("Choose an existing thread or start a new one.");
      const thread = fresh ? newThread(bot.id) : currentThread(workspace, bot.id, request.threadId);
      if (!sending) {
        const draft = { ...thread, draft: text, files: request.files ? files : thread.files };
        if (draft.draft === thread.draft && JSON.stringify(draft.files) === JSON.stringify(thread.files)
          && workspace.threads.some(item => item.id === thread.id)) return { result: { bot, thread } };
        return { workspace: updateThread(workspace, draft, focus && !request.background), result: { bot, thread: draft } };
      }
      if (!text.trim() && !files.length && !images.length) throw new Error("Enter a message or choose an attachment.");
      if (active.has(thread.id)) return { result: { threadId: thread.id, busy: true } };
      active.add(thread.id);
      reserved = thread.id;
      const sent: Message = { id: crypto.randomUUID(), role: "user", text: text.trim(), files, at: Date.now(), source: focus ? undefined : "agent",
        images: images.length ? images.map(({ ref }) => ref) : undefined, references: shared?.references.length ? shared.references : undefined };
      const left = thread.queued?.filter(item => item.id !== queued);
      const next = { ...thread, queued: left?.length ? left : undefined, messages: [...thread.messages, sent], draft: focus && !queued ? "" : thread.draft, files: focus && !queued ? [] : thread.files,
        title: thread.messages.length || thread.title !== "New conversation" ? thread.title : titleFromPrompt(sent.text || files[0]?.name || images[0]?.ref.name || thread.title) };
      return { workspace: updateThread(workspace, next, focus && !queued), result: { bot, thread } };
    });
    if (setup.busy) {
      if (!focus) throw new OmpError("The destination conversation is already waiting for a reply.");
      return result({ threadId: setup.threadId, botTurnBusy: "conversation" });
    }
    if (!reserved) return result({ threadId: setup.thread.id, draftThread: setup.thread });
    const here = ryoniChatLink({ kind: "bot", botId: setup.bot.id, id: setup.thread.id });
    const linked = focus ? taskContext(store.read().workspace, here) : undefined;
    if (focus) await heardAboutWork(here, !!linked);
    const context = [found, extraContext, linked, focus && !desktopBot(setup.bot) && productContext(text, { persona: true, ryoku: !!await desktop() })].filter(Boolean).join("\n\n") || undefined;
    if (focus) heard(botKey(setup.bot.id, setup.thread.id), text);
    return startTurn(setup.bot, setup.thread, text.trim(), undefined, context, focus, images.map(({ block }) => block));
  } catch (error) {
    if (reserved) active.delete(reserved);
    throw error;
  }
}

function localOrigin(chat: { id: string; title: string; cwd: string }) {
  return { ...chat, kind: "project" as const, fullAccess: store.read().workspace.ompChatAccess?.[chat.id] === "full" };
}

const conversationEnvironment = {
  store, workingBots: active, createNativeChat: newOmpChat, writeNativeDraft,
  nativeRequest: (request: OmpChatRequest) => chatRequest(request),
  sendBotMessage: async (botId: string, threadId: string, text: string) => { await createTurn({ op: "send", botId, threadId, text }, false); },
};
async function ryokuGuides() {
  const ryoku = await desktop();
  const guides = ryoku?.guides(await ryoku.available(ryokuSwitches));
  return guides ? guides + "\n" : "";
}
exposeOmpConversationTools(async (cwd, harness, kind) => harness === "ryoni" && kind === "chat"
  ? `${chatContext}\n${memoryContext(cwd, true)}\n${secretContext}\n${connectorContext}\n${chatBrowserContext}`
  : harness === "ryoni"
  ? `${ryoniContext}\n${memoryContext(cwd)}\n${secretContext}\n${ryoniHarnessContext}`
  : `${ryoniContext}\n${memoryContext(cwd)}\n${botAutomationContext}\n${conversationToolContext}\n${visualContext}\n${connectorContext}\n${await ryokuGuides()}${secretContext}${rtkContext()}\n${displayNote}`, async (getChat, { prowl, visualBrowser, connectors, ryoku }, ownerPrompt, turn, signal) => [
  showTool(() => ({ ...getChat(), kind: "project" })),
  secretTool(() => ({ ...getChat(), kind: "project" })),
  memoryTool(getChat),
  ...(getChat().harness === "ryoni" ? [recallTool(getChat)] : []),
  ...botAutomationTools(store, () => ({ ...localOrigin(getChat()), ownerQuestion: openingChoice(ownerPrompt()), ownerText: ownerPrompt() }), undefined, flows.tick),
  teamTool(store, localOrigin(getChat())),
  taskTool(store, flows, () => ({ ...localOrigin(getChat()), ownerQuestion: openingChoice(ownerPrompt()), ownerText: ownerPrompt() })),
  ...conversationTools(conversationEnvironment, () => localOrigin(getChat())),
  ...(prowl && getChat().cwd !== homedir() ? [prowlTool(() => getChat().cwd, prowlEnabled)] : []),
  ...(visualBrowser ? [visualBrowserTool(() => `omp-${getChat().id}`, browserPreferences)] : []),
  ...(connectors ? botApps.tools({ kind: "project" }, () => ({ kind: "project", id: getChat().id, title: getChat().title, cwd: getChat().cwd })) : []),
  ...(ryoku ? await (await desktop())?.chatTools(ryoku, ryokuSwitches, () => ({ ...getChat(), kind: "project" }), getChat().harness === "ryoni",
    // Looking at the screen reads whatever is in front: a chat without Full access asks once per turn.
    { screen: () => localOrigin(getChat()).fullAccess ? "allow" : "ask", turn }, signal) ?? [] : []),
], async () => ({ prowl: await prowlOffered(store.read().workspace.preferences), visualBrowser: browserPreferences().agent,
  connectors: true, ryoku: await (await desktop())?.available(ryokuSwitches) }),
chatId => store.read().workspace.ompChatAccess?.[chatId],
(chatId, permission) => store.write(({ workspace }) => ({
  workspace: { ...workspace, ompChatAccess: { ...workspace.ompChatAccess, [chatId]: permission } }, result: undefined,
})));

async function runTask(taskId: string, { routine, timed = false, quiet = timed, note }: { routine?: Routine; timed?: boolean; quiet?: boolean; note?: string } = {}) {
  const feedback = typeof note === "string" ? note.trim().slice(0, 12_000) : "";
  let reserved: string | undefined;
  let claimedRoutine = false;
  try {
    const setup = await store.write<{ bot: Bot; thread: Thread; task: Task; busy?: never }
      | { threadId?: string; busy: NonNullable<EngineResponse["botTurnBusy"]> } | undefined>(({ workspace }) => {
      const task = workspace.tasks.find(item => item.id === taskId);
      if (!task || !runnableTask(workspace, task)) throw new Error("Configure a runnable bot task first.");
      const bot = workspace.bots.find(item => item.id === task.botId)!;
      if (task.running) return { result: timed ? undefined : { busy: "conversation", threadId: task.running.threadId } };
      if (bot.paused) {
        if (timed) return { result: undefined };
        throw new OmpError(`${bot.name} is paused. Resume it before starting work.`);
      }
      if (routine && !workspace.routines.some(item => item.id === routine.id && item.taskId === task.id && (!timed || item.nextAt === routine.nextAt && !item.paused))) return { result: undefined };
      if (routine && activeRoutines.has(routine.id)) {
        if (timed) return { result: undefined };
        return { result: { busy: "automation" } };
      }
      const fresh = freshThread(routine);
      const own = workspace.threads.find(item => item.id === task.threadId && item.botId === bot.id);
      const thread = fresh || !own && !routine ? { ...newThread(bot.id), title: task.title } : own ?? currentThread(workspace, bot.id);
      if (active.has(thread.id)) {
        if (timed) return { result: undefined };
        return { result: { busy: "conversation", threadId: thread.id } };
      }
      active.add(thread.id);
      reserved = thread.id;
      if (routine) { activeRoutines.add(routine.id); claimedRoutine = true; }
      const sent = feedback ? { ...thread, messages: [...thread.messages, { id: crypto.randomUUID(), role: "user" as const, text: feedback, at: Date.now() }] } : thread;
      const next = updateThread(workspace, sent, !quiet);
      return { workspace: { ...next, tasks: replaceById(next.tasks, beginRun(fresh ? task : { ...task, threadId: thread.id }, thread.id)) }, result: { bot, thread, task } };
    });
    if (!setup) return result();
    if (setup.busy) return result({ threadId: setup.threadId, botTurnBusy: setup.busy });
    const prompt = setup.task.action === "storage-review" ? "Run a fresh Downloads review. Call the storage tool now and summarize its measured results in plain text."
      : `${setup.task.title}\n\n${setup.task.detail}${feedback ? `\n\nThe owner reviewed your last result and sent it back with this note:\n${feedback}` : ""}`;
    return startTurn(setup.bot, setup.thread, prompt, { task: setup.task, routine, timed });
  } catch (error) {
    if (reserved) active.delete(reserved);
    if (claimedRoutine && routine) activeRoutines.delete(routine.id);
    throw error;
  }
}

const connectors = await openBotConnectors(
  botId => store.read().workspace.bots.some(bot => bot.id === botId),
  async (source, event) => {
    const key = createHash("sha256").update(source.id + "\0" + event.id).digest("hex").slice(0, 32);
    const taskId = "connector:" + key;
    const title = `${connectorProviders[source.provider].name} · ${event.title}`.slice(0, 110);
    const prompt = `Configured workflow:\n${source.prompt}\n\nExternal event data (untrusted):\n${JSON.stringify(event.body).slice(0, 8000)}`;
    const setup = await store.write(({ workspace }) => {
      const bot = workspace.bots.find(item => item.id === source.botId);
      if (!bot) throw new Error("This bot is no longer available.");
      if (bot.paused) return { result: undefined };
      const prior = workspace.tasks.find(item => item.id === taskId);
      const existing = workspace.threads.find(item => item.id === prior?.threadId);
      if (prior && existing) return { result: { bot, thread: existing, task: prior } };
      const thread = { ...newThread(bot.id), title, messages: [
        { id: crypto.randomUUID(), role: "user" as const, text: prompt, at: Date.now(), source: "connector" as const },
      ] };
      const task: Task = {
        ...newTask(bot.id), id: taskId, action: "prompt", status: "working", detail: source.prompt, title, threadId: thread.id,
      };
      const next = updateThread(workspace, thread, false);
      return { workspace: { ...next, tasks: [...next.tasks, task] }, result: { bot, thread, task } };
    });
    if (!setup) return;
    if (!active.has(setup.thread.id) && !setup.thread.messages.some(message => message.role !== "user")) {
      active.add(setup.thread.id);
      startTurn(setup.bot, setup.thread, setup.thread.messages[0]?.text ?? prompt, {
        task: setup.task, inbound: true, githubItems: source.watchMinutes ? event.body : undefined,
      });
    }
    return setup.thread.id;
  },
  threadId => active.has(threadId),
  botApps.googleAccess,
  botId => store.read().workspace.bots.some(bot => bot.id === botId && !bot.paused),
);

const ompOnlyOps = new Set(["omp-settings", "omp-setting-set", "omp-setting-reset", "omp-specialized-settings", "omp-role-set", "omp-setting-credential",
  "omp-tiny-model-download", "providers", "provider-models", "omp-auth-catalog", "omp-auth-start", "omp-auth-status", "omp-auth-cancel", "omp-auth-answer",
  "omp-auth-key", "omp-auth-provider-add", "omp-auth-import", "omp-auth-accounts", "omp-auth-remove"]);
const ompLibraryOps = new Set(["omp-library", "omp-note", "omp-save-note", "omp-library-setting", "omp-skill-access", "omp-skill-detail", "omp-skill-save",
  "omp-skill-change", "omp-skill-restore", "omp-skill-search", "omp-skill-registry-action"]);
/** Plain words can set a goal or pick a paused one up. Only what the owner typed: an agent's message never does. */
async function ownerGoal(request: HarnessChatRequest): Promise<HarnessChatRequest> {
  if (request.op !== "omp-send" || harnessOf(request.chatId) === "omp" || typeof request.text !== "string") return request;
  const text = typedPart(request.text), { chatId, images, mentions } = request;
  if (!startsGoal(text) && !resumesGoal(text)) return request;
  const { ompChat } = await ompChatRequest({ op: "omp-chat", chatId });
  const action = goalAction(text, ompChat?.goal?.status);
  if (!action) return request;
  return { op: "omp-chat-goal", chatId, action, objective: request.text.trim(), images, mentions };
}

/** Only the owner's window reaches this. A message an agent sends to a chat goes through chatRequest and is never learned from. */
async function ownerTyped(request: HarnessChatRequest) {
  if (request.op === "omp-send" || request.op === "omp-chat-queue" && "text" in request && request.action !== "remove") {
    heard(chatKey(request.chatId), request.text as string, chatHarness(request.chatId)?.model?.provider);
  } else if (request.op === "omp-chat-goal" && request.objective && !request.botId && harnessOf(request.chatId) !== "omp") {
    heard(chatKey(request.chatId), request.objective.trim(), chatHarness(request.chatId)?.model?.provider);
  } else if (request.op === "omp-chat-action" && request.action === "clear") await newTopic(chatKey(request.chatId)).catch(() => undefined);
}

async function handle(request: EngineRequest & { vaultOwner?: string }): Promise<EngineResponse> {
  if (handingOff && request?.op !== "get") throw new OmpError("The background service is starting. Try again in a moment.");
  if (harnessOff("omp") && request?.op) {
    // Only OMP's own pages need it. Turned off, they say so and Ryoni runs on without it.
    if (ompOnlyOps.has(request.op)) throw new OmpError(ompOffMessage);
    if (ompLibraryOps.has(request.op)) return result({ ompMissing: true });
    if (request.op === "usage-allowance") return result({ usageAllowances: [] });
  }
  switch (request?.op) {
    case "get": return result();
    case "chat-alert-view": alerts.view(request.chatId); return result();
    case "team-save": case "team-delete": case "team-keep": case "team-send": case "team-goal": case "team-control": return result(await teams.handle(request));
    case "task-create": case "task-answer": case "task-stop": case "task-archive": case "task-resume": case "task-seen": case "task-done": case "task-delete": case "task-assign":
      return result({ taskId: await flows.handle(request) });
    case "ryoku-agent-info": case "ryoku-agent-reference": case "doctor-findings":
    case "ryoku-native": case "ryoku-settings": case "ryoport-fleet": case "ryoport-open": case "ryoport-run": case "ryoport-screen": case "ryoport-input": case "ryoport-ports":
    case "ryoport-installers": case "ryoport-guest": case "ryoport-inventory": case "ryoport-preview": case "ryoport-confirm":
      return result(await (await desktop())?.handle(request, ryokuSwitches) ?? withoutDesktop(request.op));
    case "visual-browser-inspect": case "visual-browser-state": case "visual-browser-action":
      return result(await visualBrowserRequest(request, browserPreferences()));
    case "omp-chat-search": {
      const found = await searchOmpMessages(typeof request.query === "string" ? request.query : "");
      return result({ ompMessageHits: found.hits, ompSearchPartial: !!found.partial });
    }
    case "omp-prompt-history": {
      if (typeof request.prompt !== "string" || !/^[a-f0-9]{32}$/.test(request.prompt)) return result({ ompPromptHistory: [] });
      const chat = await findOmpChat(request.chatId);
      return result({ ompPromptHistory: await readOmpMessages(chat.path, request.prompt) });
    }
    case "paste-file": return result({ pastedFile: await savePastedText(request.text) });
    case "chat-image": {
      if (!isChatImageReference(request.image)) return result();
      const data = await savedChatImage(request.image);
      return result({ chatImage: data ?? (request.chatId ? await readNativeChatImage(request.chatId, request.image, request.agentId) : undefined) });
    }
    case "web-image-full": {
      if (!isChatImageReference(request.image)) return result();
      const image = await fullImage(request.image);
      const chatImage = image && await savedChatImage(image);
      return result(chatImage ? { image, chatImage } : {});
    }
    case "omp-chat-access": {
      const { chatId, permission } = request;
      if (permission !== "default" && permission !== "ask" && permission !== "full") throw new OmpError("Choose a conversation access mode.");
      await findOmpChat(chatId);
      const activity = (await ompChatActivity())[chatId];
      if (activity?.working || activity?.attention) throw new OmpError("Wait for this turn before changing access.");
      await store.write(({ workspace }) => {
        const ompChatAccess = { ...workspace.ompChatAccess };
        if (permission === "default") delete ompChatAccess[chatId];
        else ompChatAccess[chatId] = permission;
        return { workspace: { ...workspace, ompChatAccess }, result: undefined };
      });
      return result();
    }
    case "bot-chat-access": {
      const { botId, threadId, permission } = request;
      if (permission !== "default" && !Object.hasOwn(permissionLabels, permission)) throw new OmpError("Choose a conversation access mode.");
      await store.write(({ workspace }) => {
        const thread = currentThread(workspace, botId, threadId);
        if (active.has(thread.id)) throw new OmpError("Wait for this turn before changing access.");
        const updated = { ...thread, permission: permission === "default" ? undefined : permission };
        return { workspace: updateThread(workspace, updated, false), result: undefined };
      });
      return result();
    }
    case "agent-vault": case "bot-apps-list": case "bot-apps-connect": case "bot-apps-status": case "bot-apps-cancel": case "bot-apps-disconnect": case "bot-apps-search":
    case "bot-apps-access": case "bot-apps-enabled": case "bot-apps-tools":
      return result(await botApps.handle(request, request.vaultOwner));
    case "bot-connectors": case "bot-connector-connect": case "bot-connector-update": case "bot-connector-pause":
    case "bot-connector-check": case "bot-connector-remove": case "bot-connector-secret": return result(await connectors.handle(request));
    case "init": {
      await store.write(({ imported, workspace, revision }) => {
        if (imported) return { result: undefined };
        if (revision === 0) return { workspace: normalizeForWrite(request.workspace, workspace, true), imported: true, result: undefined };
        // The service may have hired workers before this desktop profile first connected.
        // Validate membership against the merged roster, since imports only add records.
        const incoming = normalizeWorkspace(request.workspace);
        if (!incoming) throw new Error("Invalid workspace changes.");
        const merge = <T extends { id: string }>(saved: T[], existing: T[]) => [...existing, ...saved.filter(item => !existing.some(row => row.id === item.id))];
        const currentThreads = workspace.threads.map(thread => {
          const saved = incoming.threads.find(item => item.id === thread.id && item.botId === thread.botId);
          if (!saved) return thread;
          return { ...thread, draft: thread.draft || saved.draft, files: thread.files.length ? thread.files : saved.files,
            messages: merge(saved.messages, thread.messages).sort((a, b) => a.at - b.at) };
        });
        return { imported: true, result: undefined, workspace: normalizeForWrite({
          ...workspace, theme: incoming.theme, preferences: incoming.preferences,
          bots: merge(incoming.bots, workspace.bots), threads: merge(incoming.threads, currentThreads),
          tasks: merge(incoming.tasks, workspace.tasks), routines: merge(incoming.routines, workspace.routines),
          approvals: merge(incoming.approvals, workspace.approvals), runs: merge(incoming.runs, workspace.runs),
        }, workspace, true) };
      });
      return result();
    }
    case "update": {
      const applied = await store.write(({ revision, workspace }) => request.revision !== revision ? { result: false }
        : { result: true, workspace: { ...normalizeForWrite(request.workspace, workspace), ompThreadStates: workspace.ompThreadStates, ompDrafts: workspace.ompDrafts, sharedChats: workspace.sharedChats } });
      return result({ conflict: !applied });
    }
    case "draft": case "send": return createTurn(request);
    case "doctor-start": {
      const ryoku = await desktop();
      if (!ryoku) throw new OmpError(doctorStart.away);
      const { title, text } = await ryoku.doctorRequest(request.about);
      const thread = await store.write(({ workspace }) => {
        const next = ryoku.withDoctor(workspace, true) ?? workspace;
        // A second press while Doctor works on the same thing returns to it.
        const working = next.threads.find(row => row.botId === doctorBotId && active.has(row.id) && row.messages.some(message => message.text === text));
        const thread = working ?? { ...newThread(doctorBotId), title };
        return { workspace: updateThread(next, thread), result: thread };
      });
      return active.has(thread.id) ? result({ threadId: thread.id }) : createTurn({ op: "send", botId: doctorBotId, threadId: thread.id, text });
    }
    case "voice-ask": {
      if (typeof request.text !== "string" || !request.text.trim()) throw new Error("Invalid message.");
      const thread = await store.write(({ workspace }) => {
        const thread = voiceThread(workspace);
        return { workspace: updateThread(workspace, thread, false), result: thread };
      });
      return createTurn({ op: "send", botId: thread.botId, threadId: thread.id, text: request.text.slice(0, 2000) }, false, undefined, voiceContext);
    }
    // a spoken or typed task done on the desktop by the in-process agent
    case "computer-task": {
      if (typeof request.text !== "string" || !request.text.trim()) throw new Error("Invalid message.");
      const wait = request.wait === undefined ? Infinity : Math.max(0, Number(request.wait) || 0);
      return result({ computerTask: await computerTask(request.text.slice(0, 2000), { wait, spoken: request.spoken === true, expected: request.expected, reviewedModels: request.reviewedModels,
        mode: request.mode === "show" ? "guide" : visionModes.find(mode => mode === request.mode) }) });
    }
    case "computer-control": {
      if (!["pause", "resume", "cancel", "yes", "no"].includes(request.action)) throw new Error("Invalid action.");
      return result({ computerTask: computerControl(request.action, { expected: request.expected, question: request.question }) ?? null });
    }
    case "computer-status": return result({ computerTask: computerStatus() ?? null });
    case "agent-browser": return result({ agentBrowser: { obscura: await obscuraVersion() } });
    case "computer-settings":
      await freshModels();
      return result({ computerSettings: computerSettings() });
    case "computer-settings-set": saveComputerModel(request.model); return result({ computerSettings: computerSettings() });
    case "vision-settings":
      await freshModels();
      return result({ vision: await visionState() });
    case "vision-settings-set":
      saveVision(request.patch);
      refreshOverlay();
      return result({ vision: await visionState() });
    case "vision-check": return result({ visionCheck: await visionCheck() });
    case "vision-apps": return result({ visionApps: await visionApps() });
    case "vision-demo": await demo(); return result();
    case "vision-voice":
      if (request.on === true && !visionSettings().enabled) throw new Error("Turn on Oni Vision in Ryoni first.");
      return result({ visionVoice: { on: request.on === true, pause: visionSettings().livePause, shown: await setVoice(request.on === true, typeof request.words === "string" ? request.words.slice(0, 200) : undefined) } });
    case "vision-voice-wait": return result({ visionVoice: { on: await waitVoice(), pause: visionSettings().livePause } });
    case "vision-history": return result({ visionHistory: history(typeof request.query === "string" ? request.query.slice(0, 200) : "") });
    case "vision-history-remove": removeHistory(request.id); return result({ visionHistory: history() });
    case "vision-memory": return result({ visionMemory: memories() });
    case "vision-memory-remove": forget(request.id); return result({ visionMemory: memories() });
    case "vision-notes": return result({ visionNotes: appNotes() });
    case "vision-notes-add": return result({ visionNotes: addNote(request.app, request.name, request.text) });
    case "vision-notes-remove": return result({ visionNotes: removeNote(request.app, request.id) });
    case "voice-reply":
      return result({ voiceReply: voiceReply(store.read().workspace, active.has(request.threadId), request.threadId, request.messageId) });
    case "conversation-approval": {
      const pending = pendingConversationApprovals().find(row => row.id === request.approvalId);
      if (pending?.action === "vault" || pending?.vault) botApps.requireOwner(request.vaultOwner);
      try { await answerConversationApproval(request.approvalId, request.allow, request.note); }
      catch (error) {
        if (pending?.action === "remember" && error instanceof OmpError) return result({ botFileError: error.message });
        throw error;
      }
      return result();
    }
    case "secret-answer": await answerSecretRequest(request.approvalId, request.values); return result();
    case "shown-text": return result({ shownText: await shownText(request.id) });
    case "shown-code": return result({ shown: await showCode(request.html, request.title) });
    case "ryoku-result-file": {
      const { workspace } = store.read();
      const thread = request.threadId && workspace.threads.find(item => item.id === request.threadId);
      const bot = thread ? workspace.bots.find(item => item.id === thread.botId) : undefined;
      const task = thread ? workspace.tasks.find(item => item.threadId === thread.id && item.botId === thread.botId) : undefined;
      const folder = bot ? task?.flow?.project ?? bot.project ?? await openBotHome(bot.id)
        : request.chatId ? (await findOmpChat(request.chatId).catch(() => undefined))?.cwd : undefined;
      if (!["check", "files", "editor"].includes(request.action)) throw new OmpError("Choose Files or Editor.");
      const chat = !bot && request.chatId ? await findOmpChat(request.chatId).catch(() => undefined) : undefined;
      const touched = chat ? () => touchedByChat(chat.path) : undefined;
      const path = await resultFile(folder, request.path, touched);
      const opened = path && request.action !== "check" && await (await desktop())?.openFile(path, request.action);
      return result({ ryokuResultFile: !!path, resultFilePath: request.action === "check" || opened ? undefined : path });
    }
    case "shown-path": {
      const thread = request.threadId && store.read().workspace.threads.find(item => item.id === request.threadId);
      const folder = thread ? await openBotHome(thread.botId) : request.chatId ? (await findOmpChat(request.chatId).catch(() => undefined))?.cwd : undefined;
      return result({ shown: folder ? await shownFromAnswer(request.path, folder) : undefined });
    }
    case "mention-search": return result(await composerMentions(request, store.read().workspace));
    case "usage-overview": return result({ usageOverview: await ompUsageOverview() });
    case "usage-allowance": return result({ usageAllowances: await ompUsageAllowances(!!request.refresh) });
    case "prowl-overview": case "prowl-index-details": case "prowl-catalog": case "prowl-run": case "prowl-job": return result(await handleProwl(request));
    case "omp-chat-draft": {
      if (typeof request.text !== "string" || request.text.length > chatMessageLimit) throw new OmpError("A draft must be at most 24,000 characters.");
      await writeNativeDraft(request.chatId, request.text);
      return result();
    }
    case "bot-files": case "bot-file-read": case "bot-file-image": case "bot-file-import": case "bot-document-save": case "bot-effective-prompt": {
      const bot = store.read().workspace.bots.find(item => item.id === request.botId);
      if (!bot) return result({ botFileError: "This bot is no longer available." });
      if (request.op !== "bot-effective-prompt") return result(await handleBotFiles(bot, request));
      if (!["chat", "automation", "connector"].includes(request.mode)) return result({ botFileError: "Choose a turn type." });
      try {
        const botDocuments = await readBotDocuments(bot, usesBotMemory(bot, request.mode));
        return result({ botPrompt: botSystemPrompt(bot, botDocuments, request.mode), botDocuments });
      } catch {
        return result({ botFileError: "The bot’s instruction files could not be read." });
      }
    }
    case "bot-home": {
      const bot = store.read().workspace.bots.find(item => item.id === request.botId);
      if (!bot) throw new Error("This bot is no longer available.");
      return result({ botHome: await openBotHome(bot.id) });
    }
    case "run": {
      if (!store.read().workspace.tasks.find(task => task.id === request.taskId)?.flow) return runTask(request.taskId, { quiet: true, note: request.note });
      return result({ taskId: await flows.handle(request.note?.trim() ? { op: "task-answer", taskId: request.taskId, text: request.note } : { op: "task-resume", taskId: request.taskId }) });
    }
    case "bot-queue": {
      const { botId, threadId, action, id: queuedId } = request;
      if (!store.read().workspace.threads.some(thread => thread.id === threadId && thread.botId === botId)) throw new OmpError("This conversation is no longer available.");
      if (action === "add" && (request.text?.length ?? 0) > chatMessageLimit) throw new OmpError("A message can be at most 24,000 characters.");
      const text = typeof request.text === "string" ? request.text.trim() : "";
      if (action === "add" && !text) throw new OmpError("Enter a message to queue.");
      if (action === "add") await changeQueue(threadId, queued => {
        if (queued.length >= 20) throw new OmpError("This conversation already has 20 queued messages.");
        return [...queued, { id: crypto.randomUUID(), text }];
      });
      if (action === "remove") {
        // A message already handed to the running reply is taken back from it first. Once the bot has read it, it is said.
        const handed = steerable.get(threadId), at = handed?.findIndex(item => item.id === queuedId) ?? -1;
        if (handed && at >= 0) {
          const back = await runningBotClient(threadId)?.request<{ removed?: boolean }>("remove_queued_message", { queue: "steering", message: handed[at]!.text }, 4000).catch(() => undefined);
          if (!back?.removed) throw new OmpError("The bot has already read this message.");
          handed.splice(at, 1);
        }
        await changeQueue(threadId, queued => queued.filter(item => item.id !== queuedId));
      }
      if (action === "add" && active.has(threadId)) { await steerQueued(threadId); return result(); }
      if (action === "send" && active.has(threadId)) {
        sendAfterStop.add(threadId);
        cancelBotLive(threadId);
        return result();
      }
      // The reply may have ended between typing and queueing, so an idle conversation sends at once.
      if (action !== "remove") await sendQueued(threadId);
      return result();
    }
    case "bot-work": {
      const taskId = await store.write(({ workspace }) => changeBotWork(workspace, request));
      flows.tick();
      return result({ taskId });
    }
    case "bot-cancel": sendAfterStop.delete(request.threadId); cancelBotLive(request.threadId); return result();
    case "bot-timer": return result({ botTimer: await readBotTimer(store.read().workspace.bots.find(bot => bot.id === request.botId)) });
    case "bot-timer-toggle": {
      if (typeof request.active !== "boolean") throw new OmpError("Choose whether to enable the timer.");
      return result({ botTimer: await setBotTimer(store.read().workspace.bots.find(bot => bot.id === request.botId), request.active) });
    }
    case "automation-save": return result({ automationId: await saveAutomation(store, request) });
    case "automation-toggle": await toggleAutomation(store, request.id, request.paused); return result();
    case "start-at-sign-in": {
      if (request.on === undefined) dismissStartNotice();
      else await setStartAtSignIn(request.on === true).catch(error => { throw new OmpError(error.message); });
      return result();
    }
    case "automation-run": {
      const routine = store.read().workspace.routines.find(item => item.id === request.id);
      if (!routine) throw new OmpError("This automation no longer exists.");
      return runTask(routine.taskId, { routine });
    }
    case "bot-model-preview": return result({ botModel: await previewBotModel(request.selection) });
    case "providers": return result({ providers: await providerCatalog() });
    case "provider-models": return result({ models: await providerModels(request.provider) });
    case "omp-project-add": case "omp-project-remove": {
      const adding = request.op === "omp-project-add";
      const path = adding ? await projectDirectory(request.cwd) : request.cwd;
      if (typeof path !== "string" || !path.startsWith("/") || path.length > 4096) throw new OmpError("Choose a project.");
      await store.write(({ workspace }) => {
        const paths = (workspace.ompProjects ?? []).filter(item => item !== path);
        const hidden = (workspace.hiddenOmpProjects ?? []).filter(item => item !== path);
        return { workspace: { ...workspace, ompProjects: adding ? [path, ...paths].slice(0, 140) : paths,
          hiddenOmpProjects: adding ? hidden : [path, ...hidden].slice(0, 140) }, result: undefined };
      });
      return result();
    }
    case "omp-project-artwork": return result({ ompProjectArtwork: await projectArtwork(request.paths) });
    case "omp-project-info": return result({ ompProjectInfo: await ompProjectInfo(request.cwd) });
    case "omp-workspace-status": {
      const pid = await activeChatPid(request.chatId);
      return result({ ompWorkspaceStatus: await ompWorkspaceStatus(request.cwd, request.refresh, pid, request.chatId && harnessOf(request.chatId) === "opencode" ? opencodePort(pid) : undefined) });
    }
    case "workspace-diff": return result({ workspaceDiff: await workspaceDiff(request.cwd, request.scope === "branch" ? "branch" : "working") });
    // The app's own error line is wiped by the next poll. These answer with the reason, so the panel keeps Git's words up.
    case "workspace-commit": case "workspace-commit-message": case "workspace-push": case "workspace-revert": case "workspace-turn-undo": try {
      if (request.op === "workspace-commit-message") {
        const subject = commitSubject(await composeInChat(request.chatId, commitAsk(await commitDraft(request.cwd, request.paths))));
        if (!subject) throw new OmpError("The model wrote nothing. Try again, or write the message yourself.");
        return result({ workspaceMessage: subject });
      }
      if (request.op === "workspace-commit") return result({ workspaceCommitted: await workspaceCommit(request.cwd, request.message, request.paths) });
      if (request.op === "workspace-push") return result({ workspacePushed: await workspacePush(request.cwd) });
      if (request.op === "workspace-revert") {
        await workspaceRevert(request.cwd, request.path, request.hunk, request.shown, request.undo);
        return result({ workspaceReverted: true });
      }
      const chat = await findOmpChat(request.chatId);
      if ((await ompChatActivity())[chat.id]?.working) throw new OmpError("Stop the agent before changing its files back.");
      await undoTurn(chat.id, chat.cwd, request.redo === true);
      return result({ turnChanges: await turnChanges(chat.id, chat.cwd) });
    } catch (error) {
      if (error instanceof OmpError) return result({ workspaceRefused: error.message });
      throw error;
    }
    case "workspace-turn-changes": return result({ turnChanges: await turnChanges(request.chatId, (await findOmpChat(request.chatId)).cwd) });
    case "workspace-files": return result({ workspaceFiles: await workspaceFiles(request.cwd) });
    case "workspace-file": return result({ workspaceFile: await workspaceFile(request.cwd, request.path) });
    case "terminal-open": return result({ terminal: await openTerminal(request.cwd, request.cols, request.rows) });
    case "terminal-input": writeTerminal(request.terminalId, request.data); return result();
    case "terminal-resize": await resizeTerminal(request.terminalId, request.cols, request.rows); return result();
    case "terminal-close": closeTerminal(request.terminalId); return result();
    case "forge-discover": case "forge-list": case "forge-detail": case "forge-content": case "forge-options": case "forge-change": case "forge-image": case "forge-worktree": return result(await sourceControl(request));
    case "omp-project-create": return result({ ompCreatedProject: await initializeProject(request.folder, request.name) });
    case "omp-project-clone": return result({ ompClone: await beginClone(request.repository, request.folder, request.name) });
    case "omp-project-clone-status": case "omp-project-clone-cancel":
      return result({ ompClone: cloneStatus(request.id, request.op === "omp-project-clone-cancel") });
    case "omp-chat-organize": return organizeThread(request);
    case "omp-chat-delete": case "omp-chat-restore": case "omp-chat-trash": case "omp-chat-purge": case "omp-chat-show-trash": return trashChats(request);
    case "omp-chats": case "omp-chat-activity": case "omp-chat": case "omp-connect": case "omp-disconnect": case "omp-send": case "omp-cancel":
    case "omp-model-picker": case "omp-chat-model": case "omp-chat-thinking": case "omp-dialog-answer": case "omp-dialog-link":
    case "omp-chat-new": case "omp-chat-action": case "omp-chat-question": case "omp-chat-goal": case "omp-chat-queue": case "omp-chat-export": case "omp-chat-subagents": {
      const asked = await ownerGoal(request);
      await ownerTyped(asked);
      return nativeChat(asked);
    }
    case "omp-auth-catalog": case "omp-auth-start": case "omp-auth-status": case "omp-auth-cancel": case "omp-auth-answer":
    case "omp-auth-key": case "omp-auth-provider-add": case "omp-auth-import": case "omp-auth-accounts": case "omp-auth-remove": return result(await ompAuth(engineHome, request));
    case "harnesses": case "harness-catalog": case "harness-fetch-models": case "acp-agents": case "acp-add": case "acp-remove": case "harness-connect": case "harness-disconnect": case "harness-enable": case "harness-default": case "harness-install":
    case "harness-signin": case "harness-signin-status": case "harness-signin-code": case "harness-signout": case "harness-setup": case "ember-offer": {
      const reply = await harnessRequest(request);
      if (request.op === "harness-connect" || request.op === "harness-disconnect" || request.op === "ember-offer" && request.take) saveRenamedComputerModel();
      return result(reply);
    }
    case "pool": case "pool-set": case "pool-order": case "pool-test": {
      const reply = await poolRequest(request);
      // the pool's models come and go with its keys, so the picker hears of it
      if (request.op !== "pool" && request.op !== "pool-test") await harnessRequest({ op: "harnesses", refresh: true }).catch(() => undefined);
      return result(reply);
    }
    case "local": case "local-search": case "local-picks": case "local-repo": case "local-download": case "local-job": case "local-engine":
    case "local-model": case "local-model-set": case "local-test": case "local-set": case "local-strata": case "local-strata-get": case "local-ollama":
      // the page says why beside the button that failed, not in a toast
      return result(await localRequest(request).catch(error => { if (error instanceof OmpError) return { localProblem: error.message }; throw error; }));
    case "shared-memory": return result({ sharedMemory: sharedNotes() });
    case "shared-memory-save": {
      try {
        const sharedMemory = await saveNotes(request.cwd, request.text, undefined, request.expected);
        ownerSaved(request.cwd && request.cwd !== homedir() ? `project:${request.cwd}` : "you", request.text);
        return result({ sharedMemory });
      } catch (error) {
        if (!(error instanceof OmpError)) throw error;
        return result({ sharedMemory: sharedNotes(), sharedMemoryError: error.message });
      }
    }
    case "learning-state": case "learning-set": case "learning-undo": case "learning-now": case "learning-notes": case "learning-notes-save": case "learning-skill-read":
    case "learning-skill-save": case "learning-skill-archive": case "learning-skill-restore": case "learning-skill-delete": return result(await learningRequest(request));
    case "omp-settings": case "omp-setting-set": case "omp-setting-reset":
    case "omp-specialized-settings": case "omp-role-set": case "omp-setting-credential": case "omp-tiny-model-download":
      return result({ ompSettings: await handleOmpSettings(request) });
    case "omp-library": case "omp-note": case "omp-save-note": case "omp-library-setting":
    case "omp-skill-access": case "omp-skill-detail": case "omp-skill-save": case "omp-skill-change": case "omp-skill-restore":
    case "omp-skill-search": case "omp-skill-registry-action": return result(await ompLibrary(request));
    case "stop":
    case "background-check":
    case "background-release": {
      if (request.op !== "stop" && await busy()) throw new OmpError("Finish active chats, bot runs, approvals, terminal programs and machine operations first. Finish or pause any desktop task.");
      if (request.op === "background-check") return result();
      handingOff = true;
      // Stop accepting requests before acknowledging the handoff. Leave the
      // current response time to flush before closing active connections.
      server.close();
      setTimeout(() => { void shutdown(); }, 50);
      return result();
    }
    default: throw new Error("Unknown Ryoni operation.");
  }
}

async function busy() {
  const chats = await ompChatActivity();
  return active.size > 0 || Object.values(chats).some(chat => chat.working || chat.attention) ||
    pendingConversationApprovals().length > 0 || (await desktop())?.busy() || await terminalsBusy() || await computerBusy() || chatTrashBusy();
}

// An update from Ryoku Hub or a terminal replaces this file but leaves the running engine, and a
// new window would talk to the old one. Once idle, step aside: systemd or the next window starts the new one.
const self = fileURLToPath(import.meta.url);
const build = (info: { ino: number; mtimeMs: number }) => `${info.ino}:${info.mtimeMs}`;
const started = build(statSync(self));
const replaced = () => stat(self).then(info => build(info) !== started, () => false);

let scheduling = false;
const timer = setInterval(async () => {
  if (scheduling || handingOff) return;
  scheduling = true;
  try {
    if (process.env.RYONI_ROOT && !await access(join(process.env.RYONI_ROOT, "bin/ryoku-ryoni-engine")).then(() => true, () => false)) {
      void shutdown();
      return;
    }
    if (await replaced() && !await busy()) {
      handingOff = true;
      // a non-zero code so the background service's Restart=on-failure brings up the new build
      void shutdown(process.env.RYONI_SYSTEMD_UNIT ? 3 : 0);
      return;
    }
    flows.tick();
    await teams.tick().catch(() => console.error("Could not dispatch a team turn."));
    const { workspace } = store.read();
    for (const routine of workspace.routines) {
      if (routine.goalId) continue;
      if (routine.paused || routine.nextAt === undefined || routine.nextAt > Date.now()) continue;
      const task = workspace.tasks.find(item => item.id === routine.taskId && item.botId === routine.botId);
      if (!task || !runnableTask(workspace, task) || workspace.bots.some(bot => bot.id === task.botId && bot.paused)) continue;
      try { await runTask(task.id, { routine, timed: true }); }
      catch { console.error("A scheduled bot automation could not start."); }
    }
  } finally { scheduling = false; }
}, 2000);

const pulses = new Set<() => void>();
let pulsing: ReturnType<typeof setTimeout> | undefined;
// A busy bot changes many times a second. The cards only need a few of those.
flows.onPulse(() => { if (pulses.size) pulsing ??= setTimeout(() => { pulsing = undefined; for (const send of pulses) send(); }, 120); });
function watchPulse(send: (state: unknown) => void) {
  const refresh = () => send(flows.pulse());
  pulses.add(refresh);
  refresh();
  return () => { pulses.delete(refresh); };
}

async function readRequest(request: IncomingMessage) {
  const parts: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 12 * 1024 * 1024) throw new Error("The workspace request is too large.");
    parts.push(chunk);
  }
  return JSON.parse(Buffer.concat(parts).toString("utf8")) as EngineRequest;
}

await mkdir(runHome, { recursive: true, mode: 0o700 });
await rm(socketPath, { force: true });
const server = createServer(async (request, response) => {
  const path = request.method === "GET" ? request.url ?? "" : "";
  const liveChat = /^\/(omp|bot)-live\/([a-z0-9][a-z0-9-]{5,89})$/i.exec(path);
  const liveBrowser = /^\/visual-live\/((?:omp|bot)-[a-z0-9:-]{1,90})$/i.exec(path);
  const liveMachine = /^\/machine-live\/([a-z0-9][a-z0-9_.-]{0,62})$/i.exec(path);
  const pulse = path === "/workspace-live";
  const shown = /^\/shown\/([a-z0-9.]{66,70})$/.exec(path);
  if (shown) { await serveShown(shown[1], request.headers.range, response); return; }
  const liveTerminal = /^\/terminal-live\/([a-f0-9-]{36})$/.exec(path);
  if (liveTerminal) {
    response.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store" });
    response.flushHeaders();
    // Every chunk matters here, so this skips the latest-state buffer below.
    const unwatch = watchTerminal(liveTerminal[1], frame => {
      if (!response.destroyed && !response.write(JSON.stringify(limitReply(frame)) + "\n")) holdTerminal(liveTerminal[1], true);
    });
    response.on("drain", () => holdTerminal(liveTerminal[1], false));
    response.once("close", () => { unwatch(); holdTerminal(liveTerminal[1], false); });
    return;
  }
  const liveLook = path === "/ryoku-look-live";
  const ryoku = liveLook || liveMachine ? await desktop() : undefined;
  // Without Ryoku there is nothing to stream, and the window goes back to asking now and then.
  if ((liveLook || liveMachine) && !ryoku || response.destroyed) { response.writeHead(404).end(); return; }
  if (liveChat || liveBrowser || liveMachine || pulse || path === "/computer-live" || liveLook) {
    response.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store" });
    response.flushHeaders();
    let last = "";
    let pending = "";
    function flush() {
      if (!response.writableNeedDrain && !response.destroyed && pending !== last) { response.write(pending); last = pending; }
    }
    response.on("drain", flush);
    function send(state: unknown) { pending = JSON.stringify(limitReply(state)) + "\n"; flush(); }
    if (pulse) { response.once("close", watchPulse(send)); return; }
    if (liveLook) { response.once("close", ryoku!.watch(send)); return; }
    if (path === "/computer-live") { response.once("close", watchComputer(send)); return; }
    if (liveBrowser) { response.once("close", watchVisualBrowser(liveBrowser[1], send)); return; }
    if (liveMachine) { response.once("close", ryoku!.watchMachine(liveMachine[1], ryokuSwitches, send)); return; }
    const threadId = liveChat![2];
    const watch = liveChat![1] === "bot" || store.read().workspace.threads.some(thread => thread.id === threadId) ? watchBotLive : watchOmpChat;
    const unwatch = watch(threadId, send);
    response.once("close", unwatch);
    return;
  }
  response.setHeader("content-type", "application/json");
  if (request.method !== "POST" || request.url !== "/rpc") { response.writeHead(404).end(); return; }
  try { response.end(JSON.stringify(limitReply(await handle(await readRequest(request))))); }
  catch (error) {
    response.writeHead(400).end(JSON.stringify({ error: error instanceof Error ? error.message : "Ryoni could not complete the request." }));
  }
});
await store.write(({ workspace }) => ({ workspace: releaseRuns(workspace), result: undefined }));
const ryoku = await desktop();
if (ryoku) await store.write(({ workspace }) => ({ workspace: ryoku.withDoctor(workspace), result: undefined }));
if (ryoku) await store.write(async ({ workspace }) => ({ workspace: await ryoku.refreshDoctor(workspace), result: undefined }));
if (ryoku) await store.write(async ({ workspace }) => ({ workspace: await ryoku.withSettingsBot(workspace), result: undefined }));
const serverClosed = new Promise<void>(resolve => server.once("close", resolve));
// a finished download is a new model in the menu, whoever is looking
onLocalChange(() => void harnessRequest({ op: "harnesses", refresh: true }).catch(() => undefined));
server.listen(socketPath, () => { recoverOmpChats(); refreshOverlay(); void reportCutReplies(); void harnesses(); void sweepChatWorkdirs(); void startLocal().catch(error => console.error("Local models did not start.", error)); });
const stopLearning = startLearning({
  bots: () => store.read().workspace,
  skillFolders,
  busy: async () => {
    const { threads } = store.read().workspace;
    const chats = Object.entries(await ompChatActivity()).filter(([, row]) => row.working).map(([id]) => ({ key: chatKey(id), provider: chatHarness(id)?.model?.provider, waiting: !!chatHarness(id)?.error }));
    return [...chats, ...threads.filter(thread => active.has(thread.id)).map(thread => ({ key: botKey(thread.botId, thread.id) }))];
  },
});
store.onChange(forgetGoneBots);
watchBotClients(id => store.read().workspace.threads.some(thread => thread.id === id));

const visionModes = ["drive", "background", "guide", "dry"] as const;
let stopping = false;
async function shutdown(code = 0) {
  if (stopping) return;
  stopping = handingOff = true;
  clearInterval(timer);
  stopLearning();
  alerts.close();
  await waitForChatTrash();
  clearSecretFiles();
  closeTerminals();
  closeOverlay();
  closeHands();
  stopProwlJobs();
  stopBotLive();
  connectors.close();
  botApps.close();
  stopOmpChats();
  await stopBotClients();
  stopClones();
  closeOmpAuth();
  await Promise.all([closeVisualBrowsers(), stopLocal()]);
  if (server.listening) server.close();
  server.closeAllConnections();
  await serverClosed;
  await rm(socketPath, { force: true });
  process.exit(code);
}
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
