import { MessageTimeline } from "../message-timeline";
import { isChatMedia, SentChatImages, useChatImages } from "../chat-images";
import { PromptActions, PromptText, ReplyActions } from "../prompt-actions";
import { useLearnedLines } from "./learned-lines";
import { ryoniChatLink, type RyoniLaunchTarget } from "../../chat-links-api";
import { useExit } from "../../lib/use-exit";
import { withBotActivity } from "../../lib/task-view";
import { useChatTasks } from "../chat-tasks";
import { GoalRow } from "./goal";
import { ChatComposerInput, type ComposerInputHandle } from "../chat-composer-input";
import { ChatAccessMenu, type ChatAccessChoice } from "../chat-access-menu";
import type { OmpImage } from "../../chat-images-api";
import type { ComposerMentionRef } from "../../composer-mentions-api";
import { compactDetail, compactLiveState, compactMessages } from "../../chat/compact-detail";
import {
  ArrowRightIcon, BrowserIcon, BookOpenIcon, ArrowDownIcon as ArrowDown, ArrowLeftIcon as ArrowLeft, ArrowUpIcon as ArrowUp,
  CaretDownIcon as ChevronDown, WarningCircleIcon as CircleAlert, InfoIcon, FolderIcon as Folder, FolderOpenIcon as FolderOpen,
  FolderPlusIcon as FolderPlus,
  GitForkIcon as GitFork, PaperclipIcon as Paperclip, GitDiffIcon, ListChecksIcon, TerminalWindowIcon,
  NotePencilIcon as SquarePen, SidebarSimpleIcon as PanelLeft, SidebarSimpleIcon as PanelRight, SquareIcon as Square,
  CrosshairIcon as Target, XIcon as X, ArrowCounterClockwiseIcon,
  PencilSimpleIcon,
} from "@phosphor-icons/react";
import { DropdownMenu as Menu } from "radix-ui";
import { lazy, Suspense, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { EngineCall } from "../../engine-api";
import { ChoiceSelect } from "../../ui/choice-select";
import { chatGoal } from "../../task-flow-api";
import { chatMessageLimit, formatTime, providerName, takesTasks, titleFromPrompt } from "../../model";
import { displayOmpTitle, type ChatDeleteResult, type DeletedChat, type OmpChat, type OmpChatDetail, type OmpCommand, type OmpHistoryEntry, type OmpLiveState, type OmpModelRow } from "../../chat/chat-api";
import { Button } from "../../ui/button";
import { InputGroup, InputGroupAddon } from "../../ui/input-group";
import { Overlay } from "../../ui/overlay";
import { composerShortcuts, ShortcutList } from "../shortcut-list";
import { emberFirstModel, emberFirstWords, useEmberFirst } from "./use-ember-first";
import { emberPlanPage, freeAsksAnswer, harnessNames, isHarness } from "../../harness/harness-api";
import { HarnessMark } from "../../ui/harness-mark";
import type { BotSidebarActions } from "../bot-sidebar-group";
import { ActiveBotSidebar } from "../active-bot-sidebar";
import { VoiceComposerControl, type VoiceSubmitHandle } from "../voice-composer-control";
import { environmentStorageKey } from "../../ssh-environment-api";
import { OmpProjectSetup } from "../projects/project-setup";
import { chatMatchesProject, OmpProjectSidebar, visibleProjects } from "../projects/project-sidebar";
import { OmpProjectMenu, type ProjectScope } from "../projects/project-menu";
import { defaultAutoSettleDays, threadActivityTime, threadSection, type OmpThreadAction, type OmpThreadActivity, type OmpThreadState, topicsToPutAway } from "../../chat/thread-state";
import { Tooltip } from "../../ui/tooltip";
import { ompTimeline, OmpActivityGroup, OmpLiveResponse, OmpAnswerBody, OmpSavedResponse, WorkedFor, OutsideFold, StoppedTurn } from "./transcript";
import { folderReplies, foldTurns, retryTurn } from "../../lib/turn-fold";
import { cardChanges, changesBy } from "../../lib/turn-changes";
import type { TurnChanges } from "../../workspace-tools-api";
import { AnswerSelection, FindInChat, withQuote } from "../chat-reading";
import { DraftWarning, useComposerComfort } from "../composer-comfort";
import { useRecentChat } from "../recent-chats";
import { OmpForkOrigin } from "./fork-origin";
import { desktopCommands, draftCommands, matchCommands, OmpCommands } from "./commands";
import { copyableMessages, OmpCopyPanel } from "./command-panels";
import { OmpDialogView } from "./dialog";
import { ConversationApprovalNotice } from "../conversation-approval";
import { ShownContext } from "../shown-media";
import { AgentContext, agentLabel } from "./agent-context";
import { useRyokuHost } from "../../integrations/ryoku/use-ryoku-native";
import { openTodos, settledTodos } from "../../lib/conversation-details";
import { toggleSidebar } from "../../lib/sidebar-frame";
import { panelTab, type PanelKind, type PanelTab } from "../../lib/panel-state";
import { RightPanel, useRightPanel, type PanelChoice } from "../right-panel";
import { DiffPanel } from "../diff-panel";
import { FilesPanel } from "../files-panel";
import { SideChat } from "../side-chat";
import { ChatHeaderMenu } from "../chat-header-menu";
import { ChatToast, type ChatNotice } from "./chat-toast";
import { chatIsRyoniOwn, DeleteChats } from "./delete-chats";
import { AgentTranscript } from "./agent-transcript";
import type { OmpWorkspacePort } from "../../projects/workspace-api";
import { AgentRow, OmpConversationDetails } from "./conversation-details";
import { ChatWelcome, HarnessMenu, markWelcomed, NewChatArt, useNewChat, welcomed } from "./new-chat";
import { chatFolder, isChatChat, type ChatKind } from "../../chat/chat-kind";
import { AddProject, CodeStart, projectFacts, useProjectFacts } from "./code-start";
import { AgentLabel, PlanBanner, PlanToggle } from "./agent-label";
import { ModelPicker } from "./model-picker";
import { DiffNumbers, OmpWorkspaceStatusStrip } from "../projects/workspace-status";
import type { OmpWorkspaceStatus } from "../../projects/workspace-api";
import { SourceControlNavigation, SourceControlView } from "../source-control-view";
import type { ForgeKind } from "../../source-control-api";
import { SentReferences, SentSkill, useComposerMentions } from "../composer-mentions";
import { addContext, fileDrop, pastedFiles } from "../../lib/context-drag";
import { ChatUsageBadge } from "../chat-usage";
import { draftForPreview, readRecovery, writeRecovery, readSideDraft, saveSideDraft, useRecoverableDraft, type GoalDraft } from "../../chat-recovery";
import { OmpQueueList, OmpQueueSend, type OmpQueueMode } from "./composer-queue";
import type { OmpTranscriptMessage } from "../../chat/transcript-api";
import { LiveTurnStatus } from "../live-turn-status";
import { agentBrowserTab, useVisualAutoOpen, VisualSurface } from "../visual-workspace";
import type { ConversationApproval } from "../../conversation-tools-api";
import { RouteLabel } from "../../ui/route-label";
import { poolReadiness } from "../model-pool";
import type { PoolReply } from "../../harness/pool-api";
import "./chats.css";

type Dialog = "rename" | "history" | "shortcuts" | "clear" | "copy";
const TerminalPanel = lazy(() => import("../terminal-panel"));
type GoalAction = "get" | "create" | "pause" | "resume" | "drop" | "work";
const projectScopeKey = "ryoni.omp.project-scope";
const lastProjectKey = "ryoni.code.last-project";
const queueModeKey = "ryoni.send-while-busy";
// Each tab keeps its own search while the other is open.
const searches: Record<ChatKind, string> = { chat: "", code: "" };
function lastCodeProject() {
  try { return localStorage.getItem(environmentStorageKey(lastProjectKey)) || undefined; } catch { return undefined; }
}
function rememberCodeProject(path: string) {
  try { localStorage.setItem(environmentStorageKey(lastProjectKey), path); } catch { /* The project is still chosen for this window. */ }
}
const detailsTriggerId = "omp-conversation-details-trigger";
const defaultDetailsLayout = "(min-width: 1590px)";

function savedProjectScope(): ProjectScope | false {
  try {
    const value = JSON.parse(localStorage.getItem(environmentStorageKey(projectScopeKey)) ?? "false");
    if (value === "all") return undefined;
    if (value === null || (typeof value === "string" && value.startsWith("/"))) return value;
  } catch { /* An unavailable desktop store uses the default project. */ }
  return false;
}

function isOpenThread(chat: OmpChat, states: Record<string, OmpThreadState> | undefined, activity: Record<string, OmpThreadActivity>, days: number | null) {
  const section = threadSection(chat.updated, states?.[chat.id], activity[chat.id], days, Date.now());
  return section === "active";
}

/** Chats opened before show at once and refresh in place. Anything that can be answered or sent waits for the live reply. */
const recentChats = new Map<string, OmpChatDetail>();
function remember(id: string, { messages, usage, model, thinking, levels, commands }: OmpChatDetail) {
  recentChats.delete(id);
  // The caller hands us messages that went through compactDetail already, so slicing is enough:
  // compacting them again on every poll was rebuilding the whole transcript for nothing.
  if (messages.length) recentChats.set(id, { busy: false, messages: messages.slice(-120), usage, model, thinking, levels, commands });
  if (recentChats.size > 6) recentChats.delete(recentChats.keys().next().value!);
}

function limitDetail<T extends OmpChatDetail>(detail: T, limit: number): T {
  return { ...detail, messages: detail.messages.slice(-limit) };
}

export function OmpChatsView({ kind, call, selected, select, newChat, newChatStarted, linkedChat, clearLinkedChat, onProject, onSettings, schedule, bots, waitingForApproval, asked, onApproved, approvedGuestView, companionCard, ryoku }: {
  kind: ChatKind; call: EngineCall; selected: string; select: (id: string) => void; newChat: boolean; newChatStarted: () => void; linkedChat?: Extract<RyoniLaunchTarget, { kind: "omp" }>; clearLinkedChat: (id: undefined) => void;
  schedule: () => void; onProject: (path?: string) => void; onSettings: (section: string) => void; bots: BotSidebarActions; waitingForApproval: boolean; asked: ConversationApproval[]; onApproved: (approval: ConversationApproval) => void;
  approvedGuestView?: ConversationApproval;
  companionCard?: ReactNode;
  ryoku?: boolean;
}) {
  const chatTab = kind === "chat";
  // Chat and Code each have their own empty draft, so one never fills the other's composer.
  const newName = chatTab ? "chat-new" : "new";
  // One list of chats serves both tabs. Each tab shows only its own.
  const [everyChat, setChats] = useState<OmpChat[]>();
  const chats = useMemo(() => everyChat?.filter(chat => isChatChat(chat) === chatTab), [everyChat, chatTab]);
  const [forgeView, setForgeView] = useState<ForgeKind | "projects">();
  const [linkedPrompt, setLinkedPrompt] = useState<{ chatId: string; id: string }>();
  const [promptHistory, setPromptHistory] = useState<{ chatId: string; rows: NonNullable<Awaited<ReturnType<EngineCall>>>["ompPromptHistory"] }>();
  const [workspaceSnapshot, setWorkspaceSnapshot] = useState<{ path: string; chatId?: string; status?: OmpWorkspaceStatus }>();
  const [activity, setThreadActivity] = useState<Record<string, OmpThreadActivity>>({});
  const threadActivity = useMemo(() => withBotActivity(activity, bots.workspace, bots.approvals), [activity, bots.workspace, bots.approvals]);
  const [chatDetail, setChatDetail] = useState<{ chatId: string; value: OmpChatDetail }>();
  const [wire, setWire] = useState<OmpLiveState>();
  const [query, setSearch] = useState(searches[kind]);
  const setQuery = useCallback((value: string) => { searches[kind] = value; setSearch(value); }, [kind]);
  const catalogRequest = useRef(0);
  const [chosenScope, setChosenScope] = useState<ProjectScope | false>(chatTab ? null : savedProjectScope);
  const [projectSetup, setProjectSetup] = useState<"clone" | "create" | "github">();
  const [creating, setCreating] = useState(false);
  // The first turn goes on screen as soon as Send is pressed, not when the engine answers.
  const [opening, setOpening] = useState<string>();
  const [firstChat, setFirstChat] = useState(() => !welcomed());
  const [pool, setPool] = useState<ReturnType<typeof poolReadiness>>();
  const failedFirstSend = useRef<string>(undefined);
  const creatingChat = useRef(false);
  // A message sent while a reply runs steers it, as in T3 Code: the model reads it after its next step.
  const [queueMode, setQueueMode] = useState<OmpQueueMode>(() => { try { return localStorage.getItem(queueModeKey) === "follow_up" ? "follow_up" : "steer"; } catch { return "steer"; } });
  // What cannot go mid-reply waits here and goes by itself when the reply ends: a message with pictures or
  // mentions, and a model or harness picked meanwhile. ponytail: kept by this window, so closing it drops them.
  const [afterReply, setAfterReply] = useState<{ chat: string; send?: boolean; model?: OmpModelRow }>();
  const [queuePending, setQueuePending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const stopLock = useRef(false);
  const queueLock = useRef(false);
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const sendLock = useRef(false);
  const [error, setError] = useState("");
  const [navOpen, setNavOpen] = useState(false);
  const [harnessOpen, setHarnessOpen] = useState(false);
  const [modelOpen, setModelOpen] = useState(false);
  const [focusEffort, setFocusEffort] = useState(false);
  const [commandsOpen, setCommandsOpen] = useState(false);
  const [cursor, setCursor] = useState(0);
  const [dialog, setDialog] = useState<Dialog>();
  const [wideDetails, setWideDetails] = useState(() => matchMedia(defaultDetailsLayout).matches);
  const [detailsChoice, setDetailsChoice] = useState<boolean>();
  const [name, setName] = useState("");
  const [notice, setNotice] = useState("");
  // The chat whose last turn the owner stopped; the transcript marks it until something else is sent.
  // A chat opened later goes by the saved reply instead. A failed turn offers Retry alone, and a goal its own Resume.
  const [stopped, setStopped] = useState<string>();
  const [deleting, setDeleting] = useState<OmpChat[]>();
  const [removing, setRemoving] = useState(false);
  const [toast, setToast] = useState<ChatNotice>();
  const [focusAfterUndo, setFocusAfterUndo] = useState<string>();
  const closeToast = useCallback(() => setToast(undefined), []);
  const removalFocus = useRef<{ next?: () => HTMLElement | undefined; removed: boolean }>(undefined);
  const pendingRemoval = useRef(new Set<string>());
  const [sideDraft, setSideDraft] = useState<{ chat: string; value?: GoalDraft }>();
  const draftId = selected || newName;
  const goalDraft = sideDraft?.chat === selected ? sideDraft.value : readSideDraft(draftId);
  const intent = goalDraft?.hidden ? undefined : goalDraft;
  const setIntent = useCallback((value?: GoalDraft) => {
    saveSideDraft(draftId, value);
    setSideDraft({ chat: selected, value });
  }, [selected]);
  const returnToChat = useCallback(() => {
    setIntent(intent?.text.trim() ? { ...intent, hidden: true } : undefined);
    requestAnimationFrame(() => input.current?.focus());
  }, [intent, setIntent]);
  const [commandPending, setCommandPending] = useState(false);
  const commandLock = useRef(false);
  const goalAnchor = useRef<HTMLElement>(null);
  const agentsAnchor = useRef<HTMLElement>(null);
  const [history, setHistory] = useState<OmpHistoryEntry[]>();
  // A question being written again. The chat stays whole until it is sent; `before` is what the box held.
  const [rewrite, setRewrite] = useState<{ chat: string; id: string; before: string }>();
  const scroll = useRef<HTMLDivElement>(null);
  const readingThread = useRef<HTMLDivElement>(null);
  const [atBottom, setAtBottom] = useState(true);
  // Scrolled-away text leaves through a fade at the top edge instead of being cut by the row above.
  const [belowTop, setBelowTop] = useState(false);
  const [changingAccess, setChangingAccess] = useState(false);
  const input = useRef<ComposerInputHandle>(null);
  const composerForm = useRef<HTMLFormElement>(null);
  const voice = useRef<VoiceSubmitHandle>(null);
  const resumeQueueMode = useRef<OmpQueueMode | "force_steer" | undefined>(undefined);
  const [dictating, setDictating] = useState(false);
  const files = useRef<HTMLInputElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const latest = useRef("");
  const selectedId = useRef(selected);
  const follow = useRef(true);
  selectedId.current = selected;
  const historyLimitRef = useRef(800);
  const detailRef = useRef<{ chatId: string; value: OmpChatDetail } | undefined>(undefined);
  const detail = chatDetail?.chatId === selected ? chatDetail.value : undefined;
  const setDetail = useCallback((value?: OmpChatDetail, compacted = false) => {
    if (selectedId.current !== selected) return;
    const previous = detailRef.current?.chatId === selected ? detailRef.current.value : undefined;
    // A caller that already compacted the value (the poll does) passes compacted so the transcript is
    // not rebuilt a second time on every update; reuse of unchanged messages stays in compactDetail.
    const next = value ? (compacted ? value : compactDetail(limitDetail(value, historyLimitRef.current), previous)) : undefined;
    detailRef.current = next ? { chatId: selected, value: next } : undefined;
    setChatDetail(next ? { chatId: selected, value: next } : undefined);
  }, [selected, historyLimitRef]);
  const current = chats?.find(chat => chat.id === selected);
  const handoffChat = current && ryoniChatLink({ kind: "omp", id: current.id });
  const discuss = current && handoffChat ? (text: string) => bots.discuss(text, handoffChat, current.local ? undefined : current.cwd) : undefined;
  const panel = useRightPanel(selected ? `omp-${selected}` : "");
  const sidePanel = useExit(!!current && panel.state.open && !forgeView, selected);
  const { machines } = useRyokuHost();
  const [fileTarget, setFileTarget] = useState<{ chat: string; path?: string; line?: number; at: number }>();
  const [asking, setAsking] = useState<{ chat: string; id: string; text: string; known: string[] }>();
  const todoPhases = useMemo(() => settledTodos(detail, stopped === selected), [detail, stopped, selected]);
  const todosOpen = openTodos(todoPhases);
  const detailsOpen = detailsChoice ?? (wideDetails || todosOpen);
  useEffect(() => { setDetailsChoice(undefined); }, [selected]);
  useEffect(() => { if (todosOpen) setDetailsChoice(choice => choice === false ? undefined : choice); }, [todosOpen]);
  const defaultChat = current ?? chats?.find(chat => !bots.workspace.hiddenOmpProjects?.includes(chat.cwd));
  // Code opens on the project it was last used in, even after its last chat is deleted. Chat has no project at all.
  const rememberedProject = chatTab ? undefined : [lastCodeProject()].find(path => path && !bots.workspace.hiddenOmpProjects?.includes(path));
  // Viewing a project's chat makes it the project Code opens on next time.
  const viewedProject = !chatTab && current && !current.local ? current.cwd : undefined;
  useEffect(() => { if (viewedProject) rememberCodeProject(viewedProject); }, [viewedProject]);
  // A project taken out of the list is no longer the one Code opens on.
  const removedScope = typeof chosenScope === "string" && !!bots.workspace.hiddenOmpProjects?.includes(chosenScope);
  const scope = chatTab ? null : chosenScope === false || removedScope ? rememberedProject ?? (defaultChat?.local ? null : defaultChat?.cwd ?? bots.workspace.ompProjects?.[0]) : chosenScope;
  // A new Code session needs a project: the one in view, else the last one used, else the first one added.
  const draftProject = chatTab || selected ? undefined : typeof scope === "string" ? scope
    : rememberedProject ?? visibleProjects(chats, bots.workspace.ompProjects, bots.workspace.hiddenOmpProjects)[0];
  const activeProject = chatTab ? undefined : draftProject ?? (typeof scope === "string" ? scope : scope === null ? undefined : current?.cwd ?? bots.workspace.ompProjects?.[0]);
  // A no-project chat works in its own folder, so the status strip and its reveal follow that folder.
  const statusPath = chatTab ? undefined : forgeView ? activeProject : chatFolder(current) ?? activeProject;
  const statusChat = forgeView ? undefined : current?.id;
  const workspaceStatus = workspaceSnapshot?.path === statusPath && workspaceSnapshot?.chatId === statusChat
    ? workspaceSnapshot?.status : undefined;
  // A Chat conversation goes on until the owner starts a new topic, so it never settles by itself.
  const autoSettleDays = chatTab ? null : bots.workspace.preferences.ompAutoSettleDays === undefined ? defaultAutoSettleDays : bots.workspace.preferences.ompAutoSettleDays;
  const threadStates = bots.workspace.ompThreadStates;
  const sidebarState = useRef({ chosenScope, threadStates, threadActivity, autoSettleDays, hidden: bots.workspace.hiddenOmpProjects });
  sidebarState.current = { chosenScope, threadStates, threadActivity, autoSettleDays, hidden: bots.workspace.hiddenOmpProjects };
  const projectInfo = useCallback((cwd: string) => call({ op: "omp-project-info", cwd }).then(result => result?.ompProjectInfo), [call]);
  const composing = !selected;
  const nextChat = useNewChat(call, composing, { kind, project: chatTab ? undefined : draftProject });
  const starting = composing && creating;
  const ember = useEmberFirst(call, composing && nextChat.noChoice);
  // what the first message to Ember took with it, until its answer comes or fails
  const emberSent = useRef<{ chat: string; text: string; media: typeof attachments; references: typeof mentions.selected }>(undefined);
  async function takeEmber() {
    const said = await ember.take();
    if (said.problem) setError(said.problem);
    return said.on ? emberFirstModel : undefined;
  }
  const needsProject = composing && !chatTab && !!chats && !activeProject;
  const projectDetails = useProjectFacts(call, composing && !chatTab ? activeProject : undefined);
  // The draft must keep its target even if another folder becomes most recent.
  useEffect(() => {
    if (composing && chats && chosenScope === false) setChosenScope(activeProject ?? null);
  }, [activeProject, chats, chosenScope, composing]);
  const harness = composing ? nextChat.harness : detail?.harness ?? current?.harness ?? "omp";
  const harnessName = harnessNames[harness];
  const model = composing ? nextChat.model : detail?.model && { ...detail.model, harness };
  const busy = sending || !!wire?.busy || !!detail?.busy;
  const lastLivePrompt = wire?.streamParts?.filter(part => part.kind === "prompt").at(-1);
  const archivedWire = !detail?.streamParts?.length && lastLivePrompt?.kind === "prompt" &&
    !!lastLivePrompt.message.promptId && detail?.messages.some(message => message.promptId === lastLivePrompt.message.promptId);
  const liveOutput = archivedWire ? detail : wire ?? detail;
  useVisualAutoOpen(panel, selected ? `omp-${selected}` : "", busy ? liveOutput?.streamActivity : undefined,
    bots.workspace.preferences.visualBrowser?.openPanel !== false, approvedGuestView);
  const persistDraft = useCallback(async (text: string) => !!await call({ op: "omp-chat-draft", chatId: selected, text }), [call, selected]);
  const identity = selected || newName;
  const freshDraft = useRecoverableDraft(`omp-${newName}`, "");
  const savedDraft = useRecoverableDraft(selected ? `omp-${selected}` : "", bots.workspace.ompDrafts?.[selected] ?? "", persistDraft);
  const chatDraft = composing ? freshDraft : savedDraft;
  const replaceDraft = chatDraft.edit;
  const draft = intent?.text ?? chatDraft.value;
  const mentions = useComposerMentions({ value: draft, change: updateDraft, input, identity: selected || environmentStorageKey(`omp-${newName}`),
    scope: composing ? { cwd: activeProject ?? null } : { chatId: selected }, call, enabled: !intent && !starting });
  const comfort = useComposerComfort({ identity: `omp-${identity}`, value: draft, change: updateDraft, messages: detail?.messages, input, call, enabled: !intent && !starting && !forgeView });
  useRecentChat("omp", current?.id, current && displayOmpTitle(current.title), current && (current.local ? "No project" : current.cwd.split("/").at(-1)));
  const [sideSeed, setSideSeed] = useState<{ chat: string; text: string }>();
  // What changed in the project folder since the last message went out, for Undo changes. `ask` opens the confirmation.
  const [turnUndo, setTurnUndo] = useState<{ chat: string; changes: TurnChanges; ask?: boolean }>();
  const auxiliaryComposer = !!intent;
  const rewriting = rewrite && rewrite.chat === selected && !composing ? rewrite : undefined;
  const questions = detail?.questions ?? [];
  const inlineCommand = /^\s*\/(?:btw|goal)(?:\s|$)/i.test(draft);
  const imageDraft = useChatImages(identity, input);
  const attachments = imageDraft.images;
  // A send clears the composer at once, so hold what it took until the harness has the turn: a Stop in the
  // desktop or host-tool wait gives the words back, and these go with them.
  const heldSend = useRef<{ chat: string; media: typeof attachments; references: typeof mentions.selected } | undefined>(undefined);
  const tooLong = draft.length > chatMessageLimit;
  const queueReady = !tooLong && busy && !intent && detail?.connected && !attachments.length && !imageDraft.busy &&
    !mentions.selected.length && !draft.trimStart().startsWith("/");
  const hasMessage = !!draft.trim() || !!attachments.length;
  // A lone "/" only opens the command menu, so the send button stays off until there is more.
  const canSend = hasMessage && (draft.trim() !== "/" || !!attachments.length);
  // The first answer from Ember failed: what was typed goes back into the box, with what was attached.
  useEffect(() => {
    const sent = emberSent.current;
    if (!sent || busy || !detail || selected !== sent.chat) return;
    if (!detail.error && !detail.messages.some(message => message.role === "bot" && message.text)) return;
    emberSent.current = undefined;
    if (!detail.error || savedDraft.value) return;
    savedDraft.edit(sent.text);
    if (sent.references.length) mentions.restore(sent.references);
    if (sent.media.length) requestAnimationFrame(() => input.current?.captureImages()(sent.media));
  }, [busy, detail]);
  const canQueue = queueReady && !!draft.trim();
  // Pictures and mentions cannot go mid-reply. Such a message is held and goes when the reply ends.
  const holdable = busy && !queueReady && hasMessage && !tooLong && !intent && !imageDraft.busy && !draft.trimStart().startsWith("/");
  const commands = commandsOpen ? matchCommands(detail?.commands ?? [], draft.startsWith("/") ? draft : "/", composing, harness === "ryoni") : [];

  const refresh = useCallback(async (force = false, quiet = false) => {
    const request = ++catalogRequest.current;
    if (!quiet) setLoading(true);
    const response = await call({ op: "omp-chats", refresh: force });
    if (!quiet) setLoading(false);
    if (request !== catalogRequest.current) return;
    const entries = response?.ompChats;
    if (entries) {
      setChats(entries);
      const { chosenScope, threadStates, threadActivity, autoSettleDays, hidden } = sidebarState.current;
      const visible = entries.filter(item => isChatChat(item) === chatTab && !hidden?.includes(item.cwd) && chatMatchesProject(item, chosenScope === false ? undefined : chosenScope));
      // An empty selection is a real draft. Catalog refreshes must not open a different chat over it.
      if (selectedId.current && !visible.some(item => item.id === selectedId.current)) {
        // OMP may assign a scratch directory when the new chat starts in the home folder.
        const moved = quiet && entries.find(item => item.id === selectedId.current && !hidden?.includes(item.cwd));
        if (moved) { setChosenScope(moved.local ? null : moved.cwd); return; }
        const next = visible.find(item => isOpenThread(item, threadStates, threadActivity, autoSettleDays));
        select(next?.id ?? "");
      }
    } else if (!quiet) setError("Could not load your chats.");
  }, [call, chatTab, select]);

  function show(entry: OmpChat) {
    setChats(list => [entry, ...(list ?? []).filter(chat => chat.id !== entry.id)]);
    setChosenScope(previous => previous === undefined ? previous : entry.local ? null : entry.cwd);
    select(entry.id);
    setForgeView(undefined);
    setNavOpen(false);
  }

  function updateDraft(value: string) {
    if (intent) setIntent({ ...intent, text: value });
    else chatDraft.edit(value);
  }

  useEffect(() => {
    if (!linkedChat) return;
    let active = true;
    void call({ op: "omp-chats", refresh: true }).then(reply => {
      if (!active) return;
      const entry = reply?.ompChats?.find(chat => chat.id === linkedChat.id);
      if (entry) {
        setChats(reply?.ompChats);
        setChosenScope(entry.local ? null : entry.cwd);
        select(entry.id);
        setLinkedPrompt(linkedChat.prompt ? { chatId: entry.id, id: linkedChat.prompt } : undefined);
        setPromptHistory(undefined);
        setForgeView(undefined);
        setNavOpen(false);
      } else setError("This linked conversation is unavailable on this machine.");
      clearLinkedChat(undefined);
    });
    return () => { active = false; };
  }, [call, clearLinkedChat, linkedChat, select]);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    const layout = matchMedia(defaultDetailsLayout);
    const resize = () => setWideDetails(layout.matches);
    layout.addEventListener("change", resize);
    return () => layout.removeEventListener("change", resize);
  }, []);
  useEffect(() => {
    let live = true;
    let polling = false;
    async function readActivity() {
      if (polling || document.hidden) return;
      polling = true;
      try {
        const response = await call({ op: "omp-chat-activity" });
        if (live && response?.ompChatActivity) setThreadActivity(response.ompChatActivity);
      } finally { polling = false; }
    }
    void readActivity();
    const lifecycle = window.setInterval(readActivity, 1000);
    const catalog = window.setInterval(() => { if (!document.hidden) void refresh(false, true); }, 10_000);
    return () => { live = false; window.clearInterval(lifecycle); window.clearInterval(catalog); };
  }, [call, refresh]);
  useEffect(() => { onProject(activeProject); }, [activeProject, onProject]);
  useEffect(() => {
    if (!statusPath) return;
    let live = true, refreshing = false;
    async function inspect() {
      if (!statusPath || refreshing || document.hidden) return;
      refreshing = true;
      try {
        const reply = await call({ op: "omp-workspace-status", cwd: statusPath, chatId: statusChat });
        if (live) setWorkspaceSnapshot({ path: statusPath, chatId: statusChat, status: reply?.ompWorkspaceStatus });
      } finally { refreshing = false; }
    }
    void inspect();
    const timer = window.setInterval(inspect, busy || detailsOpen ? 1800 : 6000);
    document.addEventListener("visibilitychange", inspect);
    return () => { live = false; window.clearInterval(timer); document.removeEventListener("visibilitychange", inspect); };
  }, [call, statusPath, statusChat, busy, detailsOpen]);
  useEffect(() => {
    if (chosenScope === false || chatTab) return;
    try { localStorage.setItem(environmentStorageKey(projectScopeKey), JSON.stringify(chosenScope === undefined ? "all" : chosenScope)); }
    catch { /* Project selection remains available for this window. */ }
  }, [chosenScope]);
  const { replace: replaceTab } = panel;
  useEffect(() => {
    if (!asking || asking.id !== "new" || asking.chat !== selected) return;
    const created = questions.find(question => !asking.known.includes(question.id));
    if (!created) return;
    replaceTab("side:new", panelTab("side", created.id, created.question.replace(/\s+/g, " ").trim().slice(0, 60)));
    setAsking(undefined);
  }, [asking, questions, replaceTab, selected]);
  const panelShortcut = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (!(event.ctrlKey || event.metaKey) || event.shiftKey || !current || forgeView || document.querySelector('[data-app-modal], [role="dialog"][aria-modal="true"]')) return;
    const key = event.key.toLowerCase();
    const typing = !!(event.target as HTMLElement | null)?.closest?.(".terminal-panel");
    const run = event.altKey ? { b: () => panel.toggle(), e: () => { if (panel.state.open) panel.maximize(); } }[key]
      : key === "j" ? () => togglePanel("terminal") : typing ? undefined : {
        d: chatTab ? undefined : () => togglePanel("diff"), p: () => openFile(),
        t: panel.state.open ? () => panel.activate() : undefined,
        w: panel.state.open && panel.tab ? () => {
          const tab = panel.tab!;
          panel.close(tab.id);
          if (tab.kind === "terminal" && tab.ref) void call({ op: "terminal-close", terminalId: tab.ref });
        } : undefined,
      }[key];
    if (!run) return;
    event.preventDefault();
    run();
  });
  useEffect(() => {
    const receive = (event: globalThis.KeyboardEvent) => panelShortcut(event);
    window.addEventListener("keydown", receive);
    return () => window.removeEventListener("keydown", receive);
  }, []);
  useEffect(() => {
    function shortcut(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape") {
        setNavOpen(false);
        if (auxiliaryComposer && !modelOpen && !event.isComposing && !event.defaultPrevented &&
          !document.querySelector('[data-app-modal], [role="dialog"][aria-modal="true"]')) {
          event.preventDefault();
          returnToChat();
        }
        return;
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [auxiliaryComposer, modelOpen, returnToChat]);

  useEffect(() => {
    setDetail(recentChats.get(selected));
    setPromptHistory(undefined);
    setWire(undefined);
    setError(failedFirstSend.current === selected ? "The first message didn’t send. Your draft is ready to retry." : "");
    failedFirstSend.current = undefined;
    setNotice("");
    setStopped(undefined);
    setCommandPending(false);
    setCommandsOpen(false);
    setModelOpen(false);
    setHarnessOpen(false);
    follow.current = true;
    if (!selected) return;
    let live = true;
    let pending = false;
    let timer = 0;
    let wireVersion = 0;
    let wasStreaming = false;
    let wasConnected = false;
    let reconnectTimer = 0;
    let streamRetry = 0;
    let unwatch: (() => void) | undefined;
    const canReadChat = () => live && !pendingRemoval.current.has(selected) && selectedId.current === selected;
    const update = (value?: OmpChatDetail) => {
      if (!canReadChat() || !value) return;
      // Compact against the value already on screen so unchanged messages are reused rather than
      // rebuilt: a poll that rebuilds every message leaves the previous copy behind in the renderer.
      const previous = detailRef.current?.chatId === selected ? detailRef.current.value : undefined;
      const ready = compactDetail(limitDetail(value, historyLimitRef.current), previous);
      setDetail(ready, true);
      remember(selected, ready);
      if (value.connected) wasConnected = true;
      else if (wasConnected && !value.busy && !value.nextChat && !reconnectTimer) {
        wasConnected = false;
        reconnectTimer = window.setTimeout(() => {
          reconnectTimer = 0;
          if (canReadChat()) void call({ op: "omp-connect", chatId: selected, refresh: true, limit: historyLimitRef.current }).then(reply => update(reply?.ompChat));
        }, 400);
      }
      if (value.replacement !== undefined && value.replacementVersion != null) {
        const stamp = `${selected}/${value.replacementVersion}`;
        if (latest.current !== stamp) {
          latest.current = stamp;
          const replacement = value.replacement;
          replaceDraft(replacement);
        }
      }
      if (value.nextChat && value.nextChat.id !== selected) {
        const entry = value.nextChat;
        setChats(list => [entry, ...(list ?? []).filter(chat => chat.id !== entry.id)]);
        select(entry.id);
      }
    };
    void call({ op: "omp-connect", chatId: selected, limit: historyLimitRef.current }).then(data => update(data?.ompChat));
    const receiveStream = (state?: OmpLiveState) => {
      if (!canReadChat()) return;
      const version = ++wireVersion;
      if (!state) {
        unwatch?.();
        streamRetry = window.setTimeout(attachStream, 800);
      }
      if (!state || state.busy || state.stream || state.streamThinking || state.streamActivity?.length || state.streamParts?.length) {
        wasStreaming = !!state;
        setWire(state ? compactLiveState(state) : undefined);
      } else if (wasStreaming) {
        void call({ op: "omp-chat", chatId: selected, limit: historyLimitRef.current }).then(response => {
          if (!live || wireVersion !== version) return;
          wasStreaming = false;
          update(response?.ompChat);
          setWire(undefined);
        });
      }
    };
    function attachStream() {
      if (live) unwatch = window.ryoni?.watchOmpChat?.(selected, receiveStream);
    }
    attachStream();
    let lastIdlePoll = 0;
    async function poll() {
      if (pending || !canReadChat() || document.hidden) return;
      // The stream carries a live turn; the poll is the safety net for a missed push. While nothing is
      // streaming, one check every half minute is enough — a full refresh every 4s rebuilt the whole
      // transcript and left the previous copy of it behind in the renderer.
      if (!wasStreaming && Date.now() - lastIdlePoll < 30_000) return;
      lastIdlePoll = Date.now();
      pending = true;
      try { update((await call({ op: "omp-chat", chatId: selected, limit: historyLimitRef.current }))?.ompChat); }
      finally { pending = false; }
    }
    timer = window.setInterval(() => void poll(), 4000);
    return () => {
      live = false;
      unwatch?.();
      window.clearTimeout(streamRetry);
      window.clearTimeout(reconnectTimer);
      window.clearInterval(timer);
      void call({ op: "omp-disconnect", chatId: selected });
    };
  }, [call, replaceDraft, select, selected]);

  const lastTop = useRef(0);
  const jumpToLatest = useCallback(() => {
    follow.current = true;
    if (scroll.current) {
      scroll.current.scrollTop = scroll.current.scrollHeight;
      // The next chat starts empty, so its top is above the last one's. Its scroll event is not the owner scrolling up.
      lastTop.current = scroll.current.scrollTop;
    }
    setAtBottom(true);
    setBelowTop(false);
  }, []);
  const focusedPrompt = linkedPrompt?.chatId === selected ? linkedPrompt.id : undefined;
  const historyRows = promptHistory?.chatId === selected ? promptHistory.rows : undefined;
  const promptVisible = detail?.messages.some(message => message.promptId === focusedPrompt);
  useEffect(() => {
    if (!focusedPrompt || !detail?.connected || promptVisible || historyRows) return;
    let active = true;
    void call({ op: "omp-prompt-history", chatId: selected, prompt: focusedPrompt }).then(reply => {
      if (!active) return;
      if (reply?.ompPromptHistory?.length) setPromptHistory({ chatId: selected, rows: compactMessages(reply.ompPromptHistory) });
      else { setError("This linked prompt is no longer available."); setLinkedPrompt(undefined); }
    });
    return () => { active = false; };
  }, [call, detail?.connected, focusedPrompt, historyRows, promptVisible, selected]);
  useLayoutEffect(() => {
    if (!focusedPrompt) return;
    const item = document.getElementById(`prompt-${focusedPrompt}`);
    if (!item) return;
    follow.current = false;
    item.scrollIntoView({ block: "center", behavior: "instant" });
  }, [focusedPrompt, linkedPrompt, promptVisible, historyRows, selected]);
  useLayoutEffect(() => { jumpToLatest(); }, [selected, jumpToLatest]);
  // The observer below sees no change when the next chat is as tall as the last one.
  const loaded = !!detail?.messages.length;
  useLayoutEffect(() => { if (loaded && follow.current) jumpToLatest(); }, [loaded, selected, jumpToLatest]);
  useLayoutEffect(() => {
    const pane = scroll.current;
    const thread = readingThread.current;
    if (!pane || !thread || forgeView) return;
    const resize = new ResizeObserver(() => { if (follow.current) jumpToLatest(); });
    resize.observe(thread);
    resize.observe(pane);
    return () => resize.disconnect();
  }, [forgeView, jumpToLatest]);

  // A new topic settles the conversation in view and starts a clean one. Nothing is made until a message is sent.
  const freshTopic = useRef(false), settlingTopic = useRef(false);
  useEffect(() => { if (selected) freshTopic.current = false; }, [selected]);
  const newestTopic = useCallback(() => (chats ?? []).filter(chat => !pendingRemoval.current.has(chat.id) &&
    threadSection(chat.updated, threadStates?.[chat.id], threadActivity[chat.id], null, Date.now()) === "active")
    .sort((a, b) => threadActivityTime(b.updated, threadStates?.[b.id], threadActivity[b.id]) - threadActivityTime(a.updated, threadStates?.[a.id], threadActivity[a.id]))[0],
  [chats, threadStates, threadActivity]);
  const openDraft = useCallback(async (seed?: string, project?: string) => {
    if (creatingChat.current) return false;
    if (chatTab) {
      if (settlingTopic.current) return false;
      settlingTopic.current = true;
      freshTopic.current = true;
      // Reading an earlier topic leaves the ongoing one at the top of the list, so both go: the start screen says they did.
      const seen = selectedId.current;
      const topics = topicsToPutAway([chats?.find(chat => chat.id === seen)?.id, newestTopic()?.id], busy ? { ...threadActivity, [seen]: { working: true } } : threadActivity);
      let settled = true;
      for (const chatId of topics) settled &&= !!(await call({ op: "omp-chat-organize", chatId, action: "settle" }));
      settlingTopic.current = false;
      if (!settled) {
        freshTopic.current = false;
        setError("Could not start a new topic.");
        return false;
      }
    }
    setForgeView(undefined);
    setNavOpen(false);
    setError("");
    setCommandsOpen(false);
    setModelOpen(false);
    if (!chatTab && (project || selected)) setChosenScope(project ?? activeProject ?? null);
    if (seed) freshDraft.edit([freshDraft.value, seed].filter(Boolean).join("\n\n"));
    select("");
    requestAnimationFrame(() => input.current?.focus());
    return true;
  }, [activeProject, busy, call, chatTab, chats, freshDraft.edit, freshDraft.value, newestTopic, select, selected, threadActivity]);

  // Chat opens on the conversation that is still going, so it continues across restarts.
  useEffect(() => {
    if (!chatTab || !chats || selected || freshTopic.current || creating || linkedChat || newChat) return;
    const topic = newestTopic();
    if (topic) select(topic.id);
  }, [chatTab, chats, creating, linkedChat, newChat, newestTopic, select, selected]);

  // Create only on Start chat or first send. The initial turn goes straight to
  // the selected harness; a catalog refresh cannot move it to a different chat.
  async function startChat() {
    if (creatingChat.current || imageDraft.busy || !chats || !(nextChat.ready || ember.offered && hasMessage) || (!chatTab && !activeProject)) return;
    creatingChat.current = true;
    setCreating(true);
    setOpening(draft.trim() || undefined);
    setError("");
    setCommandsOpen(false);
    setModelOpen(false);
    try {
      const standIn = ember.offered ? await takeEmber() : undefined;
      if (ember.offered && !standIn) return;
      const chat = (await nextChat.start(activeProject, standIn))?.ompNewChat;
      if (activeProject && chat) rememberCodeProject(activeProject);
      if (!chat) {
        if (!selectedId.current) setError(`Could not start ${harnessName}. Check the project and harness settings, then try again.`);
        return;
      }
      heldSend.current = { chat: chat.id, media: attachments, references: mentions.selected };
      const sent = hasMessage && (await call({ op: "omp-send", chatId: chat.id, text: draft, images: attachments, mentions: mentions.selected }))?.ompChat;
      if (sent) { markWelcomed(); setFirstChat(false); }
      if (sent && standIn) emberSent.current = { chat: chat.id, text: draft, media: attachments, references: mentions.selected };
      // A failed first turn belongs to the newly opened session. Keep the
      // prompt, its attachment positions and its references available to retry.
      if (!sent && hasMessage) {
        failedFirstSend.current = chat.id;
        writeRecovery(`draft.omp-${chat.id}`, draft);
        if (attachments.length) {
          writeRecovery(`media.omp-${chat.id}`, JSON.stringify(attachments));
          writeRecovery(`positions.omp-${chat.id}`, readRecovery(`positions.omp-${newName}`));
        }
      }
      mentions.clear(sent ? undefined : chat.id);
      if (attachments.length) imageDraft.remove(attachments.map(image => image.id));
      freshDraft.clear(draft);
      nextChat.reset();
      if (!selectedId.current) {
        show(chat);
        requestAnimationFrame(() => input.current?.focus());
      } else setChats(list => [chat, ...(list ?? []).filter(item => item.id !== chat.id)]);
    } finally {
      creatingChat.current = false;
      setCreating(false);
      setOpening(undefined);
    }
  }

  const ready = !!chats;
  useLayoutEffect(() => {
    if (!newChat || !ready || creating) return;
    void openDraft().then(opened => { if (opened) newChatStarted(); });
  }, [newChat, newChatStarted, ready, openDraft, creating]);

  useEffect(() => {
    function newConversation(event: globalThis.KeyboardEvent) {
      const key = event.key.toLowerCase();
      if ((!event.ctrlKey && !event.metaKey) || event.shiftKey || event.altKey || key !== "n" && key !== "b" && key !== "/"
        || document.querySelector('[data-app-modal], [role="dialog"][aria-modal="true"]') || (event.target as HTMLElement | null)?.closest?.(".terminal-panel")) return;
      event.preventDefault();
      if (key === "n") void openDraft();
      else if (key === "/") setDialog("shortcuts");
      else toggleSidebar(open => setNavOpen(!!open));
    }
    window.addEventListener("keydown", newConversation);
    return () => window.removeEventListener("keydown", newConversation);
  }, [openDraft]);

  async function addFolder(cwd?: string) {
    const folder = cwd ?? await window.ryoni?.selectOmpDirectory();
    if (!folder) return false;
    const response = await call({ op: "omp-project-add", cwd: folder });
    if (!response) return false;
    chooseScope(response.workspace.ompProjects?.[0] ?? folder);
    setQuery("");
    return true;
  }

  async function hideProject(cwd: string) {
    if (!await call({ op: "omp-project-remove", cwd })) return;
    if (cwd === activeProject) {
      const next = chats?.find(chat => chat.cwd !== cwd && !bots.workspace.hiddenOmpProjects?.includes(chat.cwd));
      chooseScope(next?.local ? null : next?.cwd, cwd);
    }
  }

  function chooseScope(next: ProjectScope, exclude?: string) {
    setChosenScope(next);
    if (typeof next === "string" && !chatTab) rememberCodeProject(next);
    setQuery("");
    if (!selected) return;
    if (current && current.cwd !== exclude && chatMatchesProject(current, next)) return;
    const first = chats?.find(chat => chat.cwd !== exclude && !bots.workspace.hiddenOmpProjects?.includes(chat.cwd) &&
      chatMatchesProject(chat, next) && isOpenThread(chat, threadStates, threadActivity, autoSettleDays));
    select(first?.id ?? "");
  }

  async function organize(chat: OmpChat, action: OmpThreadAction, until?: number) {
    const response = await call({ op: "omp-chat-organize", chatId: chat.id, action, until });
    if (!response) { setError("Could not organize this conversation."); return false; }
    const words: Partial<Record<OmpThreadAction, string>> = { settle: "settled", reopen: "reopened", wake: "woken" };
    const word = words[action];
    if (word) setToast({ text: `Chat ${word}`, action: action === "settle" ? "Undo" : undefined,
      run: action === "settle" ? () => { void undoSettle(chat); } : undefined });
    if ((action === "settle" || action === "snooze") && selectedId.current === chat.id) {
      if (chosenScope === false) setChosenScope(scope);
      const next = chats?.find(item => item.id !== chat.id && !bots.workspace.hiddenOmpProjects?.includes(item.cwd) &&
        chatMatchesProject(item, scope) && isOpenThread(item, response.workspace.ompThreadStates, threadActivity, autoSettleDays));
      select(next?.id ?? "");
    }
    return true;
  }

  const chatFocus = useCallback((id = selectedId.current) => {
    const row = id ? document.querySelector<HTMLElement>(`.omp-project-chat[data-chat-id="${CSS.escape(id)}"]`) : undefined;
    if (row?.getClientRects().length && getComputedStyle(row).visibility === "visible") return row;
    return composerForm.current?.querySelector<HTMLElement>('[contenteditable="true"]') ?? search.current ?? undefined;
  }, []);

  useLayoutEffect(() => {
    if (!focusAfterUndo || !chats?.some(chat => chat.id === focusAfterUndo)) return;
    chatFocus(focusAfterUndo)?.focus();
    setFocusAfterUndo(undefined);
  }, [chatFocus, chats, focusAfterUndo]);

  async function undoSettle(chat: OmpChat) {
    if (!await call({ op: "omp-chat-organize", chatId: chat.id, action: "reopen" })) { setError("Could not reopen this conversation."); return; }
    setToast({ text: "Chat reopened" });
    setFocusAfterUndo(chat.id);
  }

  function askRemove(chats: OmpChat[], focus?: () => HTMLElement | undefined) {
    if (!chats.length || removing) return;
    setError("");
    removalFocus.current = { next: focus, removed: false };
    setDeleting(chats.map(chat => ({ ...chat,
      title: displayOmpTitle(chat.title, draftForPreview(`omp-${chat.id}`, bots.workspace.ompDrafts?.[chat.id])),
    })));
  }

  async function confirmRemove() {
    if (removing || !deleting) return;
    const ids = deleting.map(chat => chat.id), kept = new Set<string>();
    const results: ChatDeleteResult[] = [];
    let returnTo: string | undefined;
    pendingRemoval.current = new Set(ids);
    setRemoving(true);
    for (let offset = 0; offset < ids.length; offset += 60) {
      const chunk = ids.slice(offset, offset + 60);
      const reply = await call({ op: "omp-chat-delete", chatIds: chunk });
      const rows = reply?.ompDeleteResults ?? reply?.ompDeleted?.map((chat): ChatDeleteResult => ({ id: chat.id, status: chat.own ? "deleted" : "hidden", chat })) ?? [];
      for (const id of chunk) results.push(rows.find(row => row.id === id) ?? { id, status: "failed", reason: "Could not remove this conversation." });
      for (const row of rows) if ("chat" in row) kept.add(row.id);
      const { workspace } = reply ?? {};
      if (kept.has(selectedId.current)) {
        returnTo ??= selectedId.current;
        if (chosenScope === false) setChosenScope(scope);
        const next = chats?.find(chat => !kept.has(chat.id) && !workspace?.hiddenOmpProjects?.includes(chat.cwd) &&
          chatMatchesProject(chat, scope) && isOpenThread(chat, workspace?.ompThreadStates, threadActivity, autoSettleDays));
        setWire(undefined);
        select(selectedId.current = next?.id ?? "");
      }
      if (rows.some(row => "chat" in row)) {
        catalogRequest.current++;
        setChats(list => (list ?? []).filter(chat => !kept.has(chat.id)));
      }
    }
    if (removalFocus.current) removalFocus.current.removed = kept.size > 0;
    pendingRemoval.current.clear();
    setRemoving(false);
    setDeleting(undefined);
    const failures = results.flatMap(row => "reason" in row ? [row] : []);
    if (!kept.size) {
      setError(failures[0]?.reason ?? "Could not remove this conversation.");
      return;
    }
    const title = deleting.find(chat => kept.has(chat.id))?.title;
    const removed = (status: "deleted" | "hidden") => {
      const count = results.filter(row => row.status === status).length;
      const verb = status === "deleted" ? "Deleted" : "Removed";
      return count ? `${verb} ${kept.size === 1 && title ? `“${title}”` : `${count} ${count === 1 ? "chat" : "chats"}`}${status === "hidden" ? " from Ryoni" : ""}.` : "";
    };
    const running = failures.filter(row => row.status === "blocked" && row.waiting === false).length;
    const waiting = failures.filter(row => row.status === "blocked" && row.waiting).length;
    const other = failures.length - running - waiting;
    const reason = failures.find(row => row.status === "blocked" && row.waiting === undefined)?.reason;
    const note = [removed("deleted"), removed("hidden"), running ? `${running} ${running === 1 ? "chat is" : "chats are"} still running.` : "",
      waiting ? `${waiting} ${waiting === 1 ? "chat needs" : "chats need"} an answer.` : "",
      other ? `${other} could not be removed.${reason ? ` ${reason}` : ""}` : ""].filter(Boolean).join(" ");
    void refresh(true, true);
    setToast({ text: note, action: "Undo", run: () => { void restoreChats([...kept], returnTo); } });
  }

  async function restoreChats(ids: string[], returnTo?: string) {
    const restored: DeletedChat[] = [];
    let error: string | undefined;
    for (let offset = 0; offset < ids.length; offset += 60) {
      const reply = await call({ op: "omp-chat-restore", chatIds: ids.slice(offset, offset + 60) });
      if (!reply) { error ??= "Could not bring every conversation back."; continue; }
      error ??= reply.ompRestoreFailures?.[0]?.reason;
      restored.push(...reply.ompRestored ?? []);
    }
    if (error || !restored.length) setError(error ?? "Could not bring this conversation back.");
    if (!restored.length) return;
    await refresh(true, true);
    const hidden = restored.filter(chat => bots.workspace.hiddenOmpProjects?.includes(chat.cwd));
    if (returnTo && restored.some(chat => chat.id === returnTo && !hidden.includes(chat))) select(returnTo);
    const text = restored.length === 1 ? `Restored “${displayOmpTitle(restored[0].title, restored[0].draftPreview)}”.` : `Restored ${restored.length} chats.`;
    setToast({ text: text + (hidden.length ? hidden.length === 1 ? " One chat is in a hidden project." : ` ${hidden.length} chats are in hidden projects.` : "") });
    setFocusAfterUndo(restored.find(chat => !hidden.includes(chat))?.id);
  }

  async function action(name: "fork" | "rename" | "navigate" | "clear", value?: string) {
    const response = await call({ op: "omp-chat-action", chatId: selected, action: name, value });
    if (!response?.ompNewChat) { setError("Could not change this conversation."); return undefined; }
    // A chat the engine opened untitled is still "New conversation" in its session, while the list
    // titled it from the first message. Keep that title, or Try again shows the placeholder all run.
    // Only for navigate: a rename to "New conversation" is the owner's own name.
    const entry = response.ompNewChat;
    show(name === "navigate" && entry.title === "New conversation" && current?.id === entry.id ? { ...entry, title: current.title } : entry);
    if (response.ompChat) setDetail(response.ompChat);
    setDialog(undefined);
    return response;
  }

  async function showHistory() {
    setHistory(undefined);
    setDialog("history");
    const response = await call({ op: "omp-chat-action", chatId: selected, action: "history" });
    setHistory(response?.ompHistory ?? []);
  }

  async function copyReply(text: string) {
    if (text && await window.ryoni?.copyText(text)) {
      setNotice("Copied to clipboard.");
      setDialog(undefined);
    } else setNotice("There is nothing to copy yet.");
  }

  async function copyThread(value: string, label: string) {
    setNotice(await window.ryoni?.copyText(value) ? `${label} copied.` : "Could not copy this thread reference.");
  }

  function mention(text: string) {
    draftRequest("`" + text + "` ");
  }

  function appendToDraft(text: string) {
    setCommandsOpen(false);
    updateDraft(withQuote(draft, text));
    requestAnimationFrame(() => { input.current?.focus(); input.current?.setSelectionRange(Infinity, Infinity); });
  }

  function draftRequest(text: string) {
    setCommandsOpen(false);
    input.current?.captureText()(text);
    input.current?.focus();
  }

  const draftGoal = useCallback(() => {
    setIntent({ kind: "goal", text: goalDraft?.text ?? "", botId: goalDraft?.botId });
    setCommandsOpen(false);
    requestAnimationFrame(() => input.current?.focus());
  }, [setIntent, goalDraft?.text, goalDraft?.botId]);

  useEffect(() => {
    window.addEventListener("ryoni:new-goal", draftGoal);
    return () => window.removeEventListener("ryoni:new-goal", draftGoal);
  }, [draftGoal]);

  async function submitCommand(action: Parameters<EngineCall>[0], message: string) {
    if (commandLock.current) return false;
    commandLock.current = true;
    setCommandPending(true);
    setError("");
    try {
      const response = await call(action);
      if (selectedId.current !== selected) return false;
      if (!response?.ompChat) { setError(message); return false; }
      setDetail(response.ompChat);
      return true;
    } finally {
      commandLock.current = false;
      setCommandPending(false);
    }
  }

  const currentGoal = chatGoal(bots.workspace.tasks, handoffChat);
  const goalPrompt = detail?.goal?.objective ?? currentGoal?.flow.request;
  async function startGoal(objective: string, budget?: number) {
    if (commandLock.current || composing && (!(nextChat.ready || ember.offered) || !chats || creatingChat.current)) return false;
    commandLock.current = true;
    setCommandPending(true);
    setError("");
    // /goal goes out as a message, so what is attached to the box goes with it. OMP takes the words alone.
    const attached = harness !== "omp" && !intent && (attachments.length || mentions.selected.length) ? { images: attachments, mentions: mentions.selected } : undefined;
    try {
      const standIn = composing && ember.offered ? await takeEmber() : undefined;
      if (composing && ember.offered && !standIn) return false;
      const chat = composing ? (await nextChat.start(activeProject, standIn))?.ompNewChat : current;
      if (!chat) { setError("Could not open the goal’s conversation. Your draft is still here."); return false; }
      const response = await call({ op: "omp-chat-goal", chatId: chat.id, action: "create", objective, budget, botId: intent?.botId || undefined, ...attached });
      const started = !!(response?.taskId || response?.ompChat);
      if (!started) {
        setError("Could not start the goal. Check the selected bot and project, then try again.");
        return false;
      }
      const title = titleFromPrompt(objective);
      const entry = response?.ompNewChat ?? (chat.title === "New conversation" ? { ...chat, title } : chat);
      if (composing) {
        nextChat.reset();
        if (!selectedId.current) show(entry);
        else setChats(list => [entry, ...(list ?? []).filter(item => item.id !== entry.id)]);
      } else if (selectedId.current === selected) {
        if (response?.ompChat) setDetail(response.ompChat);
        setChats(list => list?.map(item => item.id === entry.id ? entry : item));
      }
      if (attached) { mentions.clear(); imageDraft.remove(attached.images.map(image => image.id)); }
      setStopped(undefined);
      follow.current = true;
      return true;
    } finally {
      commandLock.current = false;
      setCommandPending(false);
    }
  }

  async function setGoal(action: GoalAction, objective?: string, budget?: number) {
    if (action === "create") return !!objective && startGoal(objective, budget);
    if (harness !== "omp" && detail?.goal) {
      if (action === "get") return true;
      // The work stops with the goal, and what was queued comes back into the box.
      if (detail.goal.status === "active" && (action === "pause" || action === "drop")) { await stopCurrentTurn(action === "drop"); return true; }
      setStopped(undefined);
      return submitCommand({ op: "omp-chat-goal", chatId: selected, action }, "Could not update the goal. Try again.");
    }
    if (harness !== "omp") {
      if (!currentGoal) { setNotice("This conversation has no active goal."); return true; }
      if (action === "get") { bots.openTask(currentGoal); return true; }
      return !!await call({ op: action === "drop" ? "task-archive" : action === "pause" ? "task-stop" : "task-resume", taskId: currentGoal.id });
    }
    return submitCommand({ op: "omp-chat-goal", chatId: selected, action, objective, budget }, "OMP could not update the goal. Check the message in the app status.");
  }

  const browse = (port: OmpWorkspacePort) => browseUrl("http://" + (port.ipv6 ? "[::1]" : "127.0.0.1") + ":" + port.port + "/");
  const browseUrl = useCallback(async (url: string) => {
    const scope = "omp-" + selected;
    const session = await call({ op: "visual-browser-state", scope });
    const reply = await call({ op: "visual-browser-action", scope, action: session?.visualBrowser?.active ? "new" : "navigate", url });
    if (selectedId.current !== selected) return;
    if (reply?.visualBrowser) panel.show("browser");
    else setError("Could not open this page.");
  }, [call, selected, panel.show]);

  async function openTerminal(replace?: string) {
    if (!current) return;
    const response = await call({ op: "terminal-open", cwd: current.cwd, cols: 80, rows: 24 });
    if (!response?.terminal) return;
    const names = panel.state.tabs.filter(tab => tab.kind === "terminal" && tab.id !== replace).map(tab => tab.title);
    let count = 1;
    const name = () => count === 1 ? "Terminal" : `Terminal ${count}`;
    while (names.includes(name())) count++;
    if (replace) {
      void call({ op: "terminal-close", terminalId: replace.slice("terminal:".length) });
      panel.replace(replace, panelTab("terminal", response.terminal.id, name()));
    } else panel.show("terminal", { ref: response.terminal.id, title: name() });
  }

  function launchPanel(kind: PanelKind) {
    if (kind === "terminal") void openTerminal();
    else if (kind === "side") openSide();
    else panel.show(kind);
  }

  const openFile = useCallback((path?: string, line?: number) => {
    setFileTarget({ chat: selected, path, line, at: Date.now() });
    panel.show("files");
  }, [selected, panel.show]);

  const sideTitle = (text: string) => (text.replace(/^(>.*\n?)+/, "").trim() || text).replace(/\s+/g, " ").trim().slice(0, 60);
  function openSide(id = "new", text = "New side chat") { panel.show("side", { ref: id, title: sideTitle(text) }); }

  async function askSide(text: string, follow?: string) {
    setAsking({ chat: selected, id: follow ?? "new", text, known: questions.map(question => question.id) });
    const ok = await submitQuestion("ask", text, follow);
    if (!ok || follow) setAsking(undefined);
    return ok;
  }

  function closeDetails() {
    setDetailsChoice(false);
    document.getElementById(detailsTriggerId)?.focus();
  }

  function submitQuestion(action: "ask" | "history" | "stop", question?: string, recordId?: string) {
    return submitCommand({ op: "omp-chat-question", chatId: selected, action, question, recordId }, "Could not answer the side question.");
  }

  async function goalCommand(argument: string, value: string) {
    const keyword = argument.toLowerCase() === "clear" ? "drop" : argument.toLowerCase();
    if (!argument || keyword === "show" || keyword === "status") {
      if (!argument && !detail?.goal && !currentGoal) draftGoal();
      else if (harness !== "omp" && !detail?.goal) await setGoal("get");
      else {
        await setGoal("get");
        setDetailsChoice(true);
        requestAnimationFrame(() => goalAnchor.current?.focus());
      }
      if (harness === "omp" && !detail?.goal && argument) setNotice("This conversation has no active goal.");
    } else if (keyword === "pause" || keyword === "resume" || keyword === "drop") {
      if (!await setGoal(keyword)) return;
    } else {
      const objectiveInput = argument.replace(/^set(?:\s+|$)/i, "");
      if (!objectiveInput) draftGoal();
      else {
        const budgetFlag = /^--budget(?:[=\s]+)(\S+)\s+([\s\S]+)$/i.exec(objectiveInput);
        const budget = budgetFlag ? Number(budgetFlag[1]) : undefined;
        if (objectiveInput.startsWith("--budget") && (!budgetFlag || !Number.isSafeInteger(budget) || !budget || budget < 1)) {
          setError("Use /goal set --budget followed by a positive token count and an objective.");
          return;
        }
        if (!await setGoal("create", budgetFlag ? budgetFlag[2] : objectiveInput, budget)) return;
        setIntent(undefined);
      }
    }
    chatDraft.clear(value);
  }

  const planOn = composing ? nextChat.plan : !!detail?.plan;
  async function changePlan(on: boolean) {
    if (composing) { nextChat.setPlan(on); return true; }
    const reply = await call({ op: "omp-chat-action", chatId: selected, action: "plan", value: on ? "on" : "off" });
    if (!reply?.ompChat) { setError("Could not change Plan first."); return false; }
    if (selectedId.current === selected) setDetail(reply.ompChat);
    return true;
  }
  // The owner pressed Start building: the engine lifts the limit, and the chat is told to go ahead.
  async function startBuilding() {
    if (await changePlan(false)) await sendPlain("The plan is approved. Start building it.");
  }

  async function localCommand(value: string) {
    const [, token, tail] = /^\s*\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(value) ?? [];
    const key = token?.toLowerCase();
    const entry = desktopCommands.find(item => item.name === key || item.aliases?.includes(key));
    if (!entry) return false;
    if (composing && !draftCommands.has(entry.name)) {
      setCommandsOpen(false);
      setError(`/${entry.name} needs an open conversation. Start an empty chat to use it.`);
      return true;
    }
    const argument = tail?.trim() ?? "";
    const command = `/${entry.name}`;
    if (command === "/btw" || command === "/goal") {
      setCommandsOpen(false);
      if (command === "/goal") await goalCommand(argument, value);
      else if (!argument) {
        chatDraft.clear(value);
        openSide();
      } else {
        openSide();
        if (await (argument === "history" ? submitQuestion("history") : askSide(argument))) chatDraft.clear(value);
      }
      return true;
    }
    if (argument && !["/copy", "/queue", "/resume", "/rename"].includes(command)) return false;
    setCommandsOpen(false);
    // The header menu runs these too, and a message being written there has to stay.
    if (command !== "/queue" && (!draft.trim() || draft.trimStart().startsWith("/"))) updateDraft(command === "/help" ? "/" : "");
    switch (command) {
      case "/help": setCommandsOpen(true); setCursor(0); break;
      case "/hotkeys": setDialog("shortcuts"); break;
      case "/new": void openDraft(); break;
      case "/resume": {
        const historyItem = argument && chats?.find(chat => chat.id === argument || chat.title.toLowerCase() === argument.toLowerCase());
        if (historyItem) show(historyItem);
        else {
          setQuery(argument);
          toggleSidebar(open => setNavOpen(!!open), true);
          requestAnimationFrame(() => search.current?.focus());
        }
        break;
      }
      case "/harness": case "/model":
        if (composing && command === "/harness") setHarnessOpen(true);
        else { setFocusEffort(false); setModelOpen(true); }
        break;
      case "/effort": setFocusEffort(true); setModelOpen(true); break;
      case "/clear": setDialog("clear"); break;
      case "/compact": {
        if (harness !== "ryoni") { setError("Only Ryoni’s own agent can shorten a chat."); break; }
        if (busy) { setNotice("Wait for the answer to finish, then shorten this chat."); break; }
        setNotice("Shortening this chat…");
        const reply = await call({ op: "omp-chat-action", chatId: selected, action: "compact" });
        if (reply?.ompChat) { if (selectedId.current === selected) { setDetail(reply.ompChat); setNotice(""); } }
        // The engine already said why.
        else setNotice("");
        break;
      }
      case "/export": {
        try {
          if (await window.ryoni?.exportOmpChat(selected)) setNotice("Conversation exported.");
        } catch { setError("Could not export this conversation."); }
        break;
      }
      case "/login": case "/logout": onSettings(harness === "omp" ? "credentials" : harness === "ryoni" ? "providers" : "harnesses"); break;
      case "/settings": onSettings(harness === "omp" ? "omp" : "harnesses"); break;
      case "/skills": onSettings("skills"); break;
      case "/fork": await action("fork"); break;
      case "/tree": case "/branch": await showHistory(); break;
      case "/hub":
        setDetailsChoice(true);
        requestAnimationFrame(() => (agentsAnchor.current ?? document.getElementById(detailsTriggerId))?.focus());
        break;
      case "/restart": await reconnect(); break;
      case "/queue": {
        if (argument) {
          if (await queue("follow_up", argument)) chatDraft.clear(value);
        } else { updateDraft("/queue "); input.current?.focus(); return true; }
        break;
      }
      case "/copy": {
        if (!argument) setDialog("copy");
        else if (["code", "cmd", "link"].includes(argument.toLowerCase())) await copyReply(copyableMessages(detail?.messages ?? [], argument.toLowerCase())[0]?.text ?? "");
        else { updateDraft(value); setError("Use /copy, /copy code, /copy cmd, or /copy link."); return true; }
        break;
      }
      case "/rename": {
        if (argument) await action("rename", argument);
        else { setName(current?.title ?? ""); setDialog("rename"); }
        break;
      }
    }
    return true;
  }

  async function send(event?: { preventDefault: () => void }, queueAction = resumeQueueMode.current) {
    event?.preventDefault();
    if (replyBox) return;
    resumeQueueMode.current = undefined;
    if (tooLong || (composing && creatingChat.current) || commandPending || changingAccess || stopping || (!intent && imageDraft.busy)) return;
    if (voice.current?.finalize(() => {
      resumeQueueMode.current = queueAction;
      composerForm.current?.requestSubmit();
    })) return;
    if (!hasMessage) return;
    if (queueAction && canQueue && !rewriting) { dropHeldSend(); await queue(queueAction); return; }
    if (intent && draft.trim()) {
      follow.current = true;
      const success = await setGoal("create", draft.trim());
      if (success) setIntent(undefined);
      return;
    }
    if ((!busy || /^\s*\/(?:btw|goal|queue|hub|subagents)(?:\s|$)/i.test(draft)) && await localCommand(draft)) return;
    if (composing) return startChat();
    if (busy) {
      if (holdable) setAfterReply(held => ({ ...(held?.chat === selected ? held : undefined), chat: selected, send: true }));
      return;
    }
    if (sendLock.current) return;
    sendLock.current = true;
    emberSent.current = undefined; // the first question ended without a word, this is the next one
    setSending(true);
    setError("");
    // "Stopped" describes the last turn; once the next one starts it is stale.
    setNotice("");
    setStopped(undefined);
    setCommandsOpen(false);
    follow.current = true;
    try {
      if (rewriting) {
        const back = await action("navigate", rewriting.id);
        if (!back) return;
        claimReplacement(back);
        setRewrite(undefined);
      }
      heldSend.current = { chat: selected, media: attachments, references: mentions.selected };
      const response = await call({ op: "omp-send", chatId: selected, text: draft, images: attachments, mentions: mentions.selected });
      if (response?.ompChat) {
        markWelcomed();
        setFirstChat(false);
        chatDraft.clear(draft);
        mentions.clear();
        if (attachments.length) imageDraft.remove(attachments.map(image => image.id));
        if (selectedId.current === selected) setDetail(response.ompChat);
      } else if (selectedId.current === selected) {
        const latest = await call({ op: "omp-chat", chatId: selected });
        if (selectedId.current === selected) setError(latest?.ompChat?.error || `${harnessName} did not start this turn. Try sending again.`);
      }
    } finally {
      sendLock.current = false;
      setSending(false);
    }
  }

  function selectCommand(command: OmpCommand) {
    const value = `/${command.name}`;
    if (desktopCommands.some(item => item.name === command.name)) { void localCommand(value); return; }
    updateDraft(`${value} ${draft.startsWith("/") ? "" : draft}`);
    setCommandsOpen(false);
    input.current?.focus();
  }

  async function changeAccess(permission: ChatAccessChoice) {
    if (changingAccess || permission === "read-only") return;
    if (composing) { nextChat.setPermission(permission); return; }
    setChangingAccess(true);
    try { await call({ op: "omp-chat-access", chatId: selected, permission }); }
    finally { setChangingAccess(false); }
  }

  async function queue(action: OmpQueueMode | "force_steer" | "force_queue" | "remove", text = draft, type?: "steering" | "followUp") {
    if (queueLock.current || stopLock.current) return false;
    queueLock.current = true;
    setQueuePending(true);
    setError("");
    try {
      const response = action === "force_queue" ? await call({ op: "omp-chat-queue", chatId: selected, action })
        : await call({ op: "omp-chat-queue", chatId: selected, action, text, queue: type });
      if (!response?.ompChat) return false;
      setDetail(response.ompChat);
      if (action !== "remove" && action !== "force_queue" && text === draft) chatDraft.clear(text);
      return true;
    } finally {
      queueLock.current = false;
      setQueuePending(false);
      if (selectedId.current === selected) requestAnimationFrame(() => {
        if (action === "force_steer" || action === "force_queue") jumpToLatest();
        input.current?.focus();
      });
    }
  }

  async function sendPlain(text: string, attached?: { images: OmpImage[]; mentions?: ComposerMentionRef[] }) {
    if (busy || sendLock.current || composing) return;
    sendLock.current = true;
    emberSent.current = undefined;
    setSending(true);
    setError("");
    setStopped(undefined);
    follow.current = true;
    setNotice("");
    try {
      const response = await call({ op: "omp-send", chatId: selected, text, ...attached });
      if (response?.ompChat) { if (selectedId.current === selected) setDetail(response.ompChat); }
      else if (selectedId.current === selected) {
        const current = await call({ op: "omp-chat", chatId: selected });
        if (selectedId.current === selected) setError(current?.ompChat?.error || `${harnessName} did not start this turn. Try again.`);
      }
    } finally {
      sendLock.current = false;
      setSending(false);
    }
  }

  // Both move the chat back to just before the message, so the old turn is replaced and not stacked.
  // The engine also hands the question back as a draft replacement; claim its version here so the
  // poll does not overwrite the merged draft or put a resent question back in the composer.
  function claimReplacement(response: Awaited<ReturnType<typeof action>>) {
    const version = response?.ompChat?.replacementVersion;
    if (version != null) latest.current = `${selected}/${version}`;
    return response?.ompChat?.replacement;
  }

  function editAndResend(message: OmpTranscriptMessage) {
    // What was already typed stays below the question, also after a reload.
    const typed = rewriting?.before ?? chatDraft.value;
    setRewrite({ chat: selected, id: message.id, before: typed });
    chatDraft.edit(typed.trim() ? `${message.text}\n\n${typed}` : message.text);
    requestAnimationFrame(() => input.current?.focus());
  }

  function keepAsItWas() {
    if (!rewriting) return;
    chatDraft.edit(rewriting.before);
    setRewrite(undefined);
    requestAnimationFrame(() => input.current?.focus());
  }

  async function tryAgain(message: OmpTranscriptMessage) {
    // Its pictures are read before the chat goes back, so one that is gone leaves everything as it was.
    const images: OmpImage[] = [];
    for (const image of message.images ?? []) {
      const data = (await call({ op: "chat-image", image, chatId: selected }))?.chatImage;
      if (!data) { setError("A picture of this message is no longer there. Attach it again."); return; }
      images.push({ name: image.name, mimeType: image.mimeType, videoPath: image.videoPath, data });
    }
    const response = await action("navigate", message.id);
    if (!response) return;
    claimReplacement(response);
    await sendPlain(message.text, { images, mentions: message.references });
  }

  async function stopCurrentTurn(clearGoal = false) {
    if (stopLock.current || queueLock.current) return;
    stopLock.current = true;
    dropHeldSend();
    setStopping(true);
    setError("");
    try {
      const response = await call(clearGoal ? { op: "omp-chat-goal", chatId: selected, action: "drop" } : { op: "omp-cancel", chatId: selected });
      if (response?.ompChat && selectedId.current === selected) {
        setWire(undefined);
        setDetail(response.ompChat);
        if (response.ompStoppedDraft) {
          const text = readRecovery(`draft.omp-${selected}`) ?? chatDraft.value;
          chatDraft.edit([text, response.ompStoppedDraft].filter(Boolean).join("\n\n"));
          setNotice("Pending messages returned to the composer.");
        }
        setStopped(selected);
        // The engine only names the media of a turn that never reached the harness. The composer still
        // holds the original files, so it is the one that can put them back.
        const held = heldSend.current;
        heldSend.current = undefined;
        if (!held || held.chat !== selected) return;
        if (response.ompStoppedImages?.length && held.media.length) {
          const media = held.media;
          requestAnimationFrame(() => input.current?.captureImages()(media));
        }
        if (response.ompStoppedMentions?.length) mentions.restore(held.references);
      }
    } finally {
      stopLock.current = false;
      setStopping(false);
      if (selectedId.current === selected) requestAnimationFrame(() => {
        jumpToLatest();
        input.current?.focus();
      });
    }
  }

  function composerKeys(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (mentions.keys(event) || (!commandsOpen && comfort.keys(event))) return;
    if (commandsOpen && event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setCommandsOpen(false); return; }
    if (commandsOpen && commands.length && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      event.preventDefault(); setCursor(value => Math.max(0, Math.min(commands.length - 1, value + (event.key === "ArrowDown" ? 1 : -1)))); return;
    }
    if (commandsOpen && (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) && commands[cursor] && `/${commands[cursor].name}` !== draft) {
      event.preventDefault(); selectCommand(commands[cursor]); return;
    }
    // Escape stops the reply, as in a terminal agent. An open menu takes the key first, and Continue brings a stopped turn back.
    if (event.key === "Escape" && rewriting && !busy && !dictating) { event.preventDefault(); keepAsItWas(); return; }
    if (event.key === "Escape" && busy && detail?.connected && !stopping && !queuePending && !intent && !dictating) { event.preventDefault(); void stopCurrentTurn(); return; }
    if (event.key === "Enter" && !event.shiftKey) {
      const mode = event.altKey ? (queueMode === "steer" ? "follow_up" : "steer") : queueMode;
      void send(event, canQueue || queueReady && dictating ? mode : undefined);
    }
  }

  async function pickModel(row: OmpModelRow) {
    if (composing) { nextChat.pick(row); setError(""); return true; }
    if (busy && detail?.connected) {
      setAfterReply(held => ({ ...(held?.chat === selected ? held : undefined), chat: selected, model: row }));
      return true;
    }
    const response = await call({ op: "omp-chat-model", chatId: selected, model: row, role: row.role, thinkingLevel: row.thinkingLevel });
    if (response?.ompChat) {
      nextChat.keep({ harness: row.harness ?? harness, model: row, effort: row.thinkingLevel }, current?.cwd);
      if (selectedId.current === selected) { setDetail(response.ompChat); setError(""); }
      return true;
    }
    setError("Could not switch to that model. Check that you are signed in.");
    return false;
  }

  // Stop, or the same words sent another way, takes the held message back. A held model stays.
  function dropHeldSend() {
    setAfterReply(held => held?.model ? { chat: held.chat, model: held.model } : undefined);
  }

  // The reply ended: what waited for it goes now, the model first so the message is answered by it.
  const releaseHeld = useEffectEvent(async () => {
    const held = afterReply;
    if (!held) return;
    setAfterReply(undefined);
    if (held.chat !== selected) return;
    if (held.model) await pickModel(held.model);
    if (held.send) void send();
  });
  useEffect(() => {
    if (afterReply && (afterReply.chat !== selected || (!busy && detail?.connected))) void releaseHeld();
  }, [afterReply, busy, selected, detail?.connected]);

  async function reconnect() {
    setError("");
    const response = await call({ op: "omp-connect", chatId: selected, refresh: true, limit: historyLimitRef.current });
    if (response?.ompChat) setDetail(response.ompChat);
    else setError(`Could not connect to ${harnessName}.`);
  }

  const activeDialog = detail?.dialogs?.[0];
  const [environment] = useState(() => window.ryoni?.currentEnvironment());
  const waiting = asked.some(item => item.secret) ? "input" : waitingForApproval || activeDialog?.approval ? "approval" : activeDialog ? "input" : undefined;
  const origin = current?.forkedFrom;
  const sourceChat = origin && chats?.find(chat => chat.id === origin.id);
  const folder = chatFolder(current);
  const shownIn = useMemo(() => ({ call, chatId: selected, browse: browseUrl, showPanel: panel.show,
    project: folder ? { cwd: folder, open: openFile } : undefined, approval: waiting === "approval",
  }), [call, selected, browseUrl, panel.show, folder, openFile, waiting]);
  const forkDivider = origin ? <OmpForkOrigin key="fork-origin" origin={origin} open={sourceChat ? () => show(sourceChat) : undefined} /> : null;
  const messages = useMemo(
    () => (historyRows ? compactMessages(historyRows) : detail?.messages ?? []),
    [historyRows, detail]
  );
  const [historyLimit, setHistoryLimit] = useState(800);
  historyLimitRef.current = historyLimit;
  const windowMessages = useMemo(
    () => (historyRows ? messages : messages.slice(-historyLimit)),
    [historyRows, messages, historyLimit]
  );
  // A saved entry carries the harness's own id. A live or rebuilt row has a colon in it and cannot be rewound to.
  const resendable = (message: OmpTranscriptMessage) => !busy && !waiting && !historyRows && message.role === "user" && !message.id.includes(":");
  const rewindable = (message: OmpTranscriptMessage) => resendable(message) && !!message.text && !message.images?.length;
  const lastReply = [...messages].reverse().find(message => message.role === "bot" && message.text);
  const askedFirst = lastReply ? messages.slice(0, messages.indexOf(lastReply)).reverse().find(message => message.role === "user") : undefined;
  // Only a turn that broke can go again; "Could not export" and the like are not one.
  const problem = error || detail?.error || "", freeAsks = freeAsksAnswer(problem);
  const failedTurn = detail?.error && !freeAsks && detail.connected && !busy && !waiting && !historyRows && (!error || error === detail.error) && detail.goal?.status !== "active"
    ? retryTurn(messages, resendable) : undefined;
  const retryFrom = askedFirst && rewindable(askedFirst) ? askedFirst : undefined;
  const queuedUser = !!(detail?.queued || detail?.queuedImages?.length) && !liveOutput?.streamParts?.some(part => part.kind === "prompt");
  const turns = useMemo(() => {
    const forkIndex = origin?.createdAt === undefined ? -1 : windowMessages.findIndex(message => message.at >= origin.createdAt!);
    return foldTurns(ompTimeline(windowMessages, forkIndex, !!origin));
  }, [windowMessages, origin]);
  const hasEarlier = !historyRows && messages.length >= historyLimit;
  // The model and the time belong to a reply, not to each step of a turn that never got its answer.
  const replies = useMemo(() => {
    const last = new Set<string>();
    let open = true;
    for (const message of [...messages].reverse()) {
      if (message.role === "user") open = true;
      else if (open && message.role === "bot" && message.text) { last.add(message.id); open = false; }
    }
    return last;
  }, [messages]);
  const learned = useLearnedLines({ items: detail?.learned, messages, call });
  const workdir = current?.workdir;
  // Only the reply that ends a turn which wrote inside this chat's folder offers the folder.
  const wroteHere = useMemo(() => folderReplies(turns, workdir ?? ""), [turns, workdir]);
  const revealFolder = workdir ? () => { void window.ryoni?.revealWorkspace(workdir); } : undefined;
  const showLive = !!liveOutput && ((liveOutput.busy && !activeDialog) || !!liveOutput.stream ||
    !!liveOutput.streamThinking || !!liveOutput.streamActivity?.length || !!liveOutput.streamParts?.length);
  // The welcome only claims free models when the pool has one answering, as Settings > Models says.
  const askPool = composing && chatTab && firstChat;
  useEffect(() => {
    if (!askPool) return;
    let live = true;
    void call({ op: "pool" }).then(reply => {
      const members = (reply as PoolReply | undefined)?.pool?.members;
      if (live && members) setPool(poolReadiness(members));
    }).catch(() => undefined);
    return () => { live = false; };
  }, [askPool, call]);
  const welcome = (composing && !opening) || (!!detail?.connected && !messages.length && !goalPrompt && !queuedUser && !showLive && !busy && !waiting && !historyRows && !origin);
  const showAssignment = !!currentGoal && !detail?.goal && !messages.length && !historyRows && !showLive && !queuedUser && !busy;
  const { assignments, replyBox } = useChatTasks({
    call, sourceChat: composing || intent ? undefined : handoffChat, tasks: bots.workspace.tasks, threads: bots.workspace.threads, inline: showAssignment,
    roster: bots.workspace.bots, live: bots.live, approvals: bots.approvals, open: bots.openTask, draft, quote: appendToDraft,
    autoReply: !hasMessage && !waiting && !dictating && !imageDraft.busy && !commandsOpen && !busy,
    returnToChat: () => input.current?.focus(),
  });
  const tracked = workspaceStatus?.git?.changes;
  const changes = tracked?.count ? tracked : undefined;
  // The card after a turn that wrote files and the header both count every file this chat wrote.
  // The rest of the project's diff is the owner's and stays out of both.
  // Read again when the chat changes and when a turn ends: that is when the folder may differ from the saved state.
  useEffect(() => { if (selected && !busy) void readTurnUndo(); }, [selected, busy]);
  async function readTurnUndo(ask = false) {
    const chat = selected;
    const reply = chat ? await call({ op: "workspace-turn-changes", chatId: chat }) : undefined;
    if (reply?.turnChanges) setTurnUndo({ chat, changes: reply.turnChanges, ask: ask && (!!reply.turnChanges.redo || !!reply.turnChanges.files.length || !!reply.turnChanges.kept) });
  }
  async function applyTurnUndo(redo: boolean) {
    const chat = selected;
    const reply = await call({ op: "workspace-turn-undo", chatId: chat, redo });
    if (reply?.turnChanges) setTurnUndo({ chat, changes: reply.turnChanges });
    else if (reply?.workspaceRefused) {
      // The reason shows in the chat, under the dialog, so the dialog steps aside.
      setTurnUndo(current => current && { ...current, ask: false });
      setError(reply.workspaceRefused);
    }
  }
  const turnChanges = changes && workspaceStatus ? cardChanges(changes, messages, workspaceStatus.cwd) : undefined;
  const chatChanges = changes && workspaceStatus ? changesBy(changes, messages, workspaceStatus.cwd, "all") : undefined;
  // An opened but empty chat offers a way in instead of a blank page.
  const emptyStarters = [
    activeProject ? "Explain how this project is organized, where it starts, and how to run its tests." : "",
    changes ? "Review the current Git diff. Flag regressions, missed edge cases and missing tests with file references." : "",
    "What can you help me with in this chat?",
  ].filter(Boolean).slice(0, 3);
  const cwd = chatFolder(current) ?? "";
  const panelChoices: PanelChoice[] = [
    { kind: "browser" }, { kind: "terminal" }, { kind: "files" },
    ...(chatTab ? [] : [{ kind: "diff", unavailable: workspaceStatus && !workspaceStatus.git ? "Not a Git repository" : undefined } as const]),
    { kind: "side", unavailable: detail?.messages.length || questions.length ? undefined : "After the first message" },
    { kind: "agents", unavailable: detail?.agents?.length ? undefined : "None in this chat" },
    { kind: "computer" }, ...(machines ? [{ kind: "machine" } as const] : []),
  ];

  function renderPanel(tab: PanelTab, { mini, resizing, active }: { mini: boolean; resizing: boolean; active: boolean }) {
    switch (tab.kind) {
      case "browser": case "computer": case "machine":
        return <VisualSurface scope={`omp-${selected}`} chatId={selected} surface={tab.kind}
          browserLock={bots.workspace.preferences.visualBrowser?.agent === false ? "Agent access off" : undefined}
          addResult={intent || !current ? undefined : appendToDraft} attach={intent ? undefined : imageDraft.attach} initialMachine={tab.ref}
          openBrowser={() => panel.show("browser")} close={() => panel.close(tab.id)} userOpened={tab.ref !== agentBrowserTab}
          messages={messages} live={liveOutput?.streamActivity} stopAgent={() => void stopCurrentTurn()} mini={mini} resizing={resizing} />;
      case "terminal": return <Suspense fallback={null}><TerminalPanel key={tab.ref} call={call} id={tab.ref ?? ""} restart={() => void openTerminal(tab.id)} openLink={url => void browseUrl(url)} /></Suspense>;
      case "files": return <FilesPanel key={cwd} call={call} cwd={cwd} active={active} target={fileTarget?.chat === selected ? fileTarget : undefined} mention={mention} />;
      case "diff": return <DiffPanel key={cwd} call={call} cwd={cwd} active={active} busy={busy} open={openFile} mention={mention} writer={!composing && selected ? selected : undefined}
        review={() => draftRequest("Review the current Git diff. Flag regressions, missed edge cases and missing tests with file references.")} ask={draftRequest} />;
      case "side": return <SideChat chatId={selected} question={questions.find(question => question.id === tab.ref)} questions={questions} connected={!!detail?.connected} active={active}
        seed={sideSeed?.chat === selected && tab.ref === "new" ? sideSeed.text : undefined} seeded={() => setSideSeed(undefined)}
        pending={asking?.chat === selected && asking.id === tab.ref ? asking.text : undefined} ask={askSide}
        stop={id => void submitQuestion("stop", undefined, id)} open={question => panel.replace(tab.id, panelTab("side", question.id, sideTitle(question.question)))} />;
      case "agents": return <div className="panel-agents">{[...(detail?.agents ?? [])].sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0)).map(agent => <AgentRow key={agent.id} agent={agent} />)}</div>;
      case "agent": return <AgentTranscript chatId={selected} call={call}
        agent={detail?.agents?.find(agent => agent.id === tab.ref) ?? { id: tab.ref!, name: tab.title ?? tab.ref!, status: busy ? "running" : "archived" }}
        review={() => draftRequest(`Review the work in history://${tab.ref}. Check the assignment against the result, verify the evidence and flag unfinished work.`)} />;
    }
  }

  function togglePanel(kind: PanelKind) {
    if (panel.state.open && panel.tab?.kind === kind) { panel.toggle(false); return; }
    const existing = panel.state.tabs.filter(tab => tab.kind === kind).at(-1);
    if (existing && kind !== "browser") panel.activate(existing.id);
    else launchPanel(kind);
  }

  return <>
    <OmpProjectSidebar kind={kind} chats={chats} drafts={bots.workspace.ompDrafts} registered={bots.workspace.ompProjects} hidden={bots.workspace.hiddenOmpProjects}
      query={query} setQuery={setQuery} search={search} selected={selected} scope={scope} states={threadStates}
      activeModel={model}
      projectInfo={projectInfo} chooseScope={chooseScope} activity={threadActivity} autoSettleDays={autoSettleDays} organize={organize}
      copyThread={copyThread} removeChats={askRemove}
      chooseChat={chat => show(chat)} footer={chatTab ? undefined : <SourceControlNavigation selected={forgeView} open={view => {
        setForgeView(view);
        setNavOpen(false);
      }} />}
      refresh={() => void refresh(true)} loading={loading} creating={creating} create={() => void openDraft()}
      addFolder={() => void addFolder()} clone={source => setProjectSetup(source ?? "clone")} createProject={() => setProjectSetup("create")} hide={cwd => void hideProject(cwd)} open={navOpen} close={() => toggleSidebar(open => setNavOpen(!!open), false)}>
      <ActiveBotSidebar actions={bots} />
    </OmpProjectSidebar>
    {projectSetup && <OmpProjectSetup mode={projectSetup} call={call} complete={addFolder} close={() => setProjectSetup(undefined)} />}
    <div className="workspace">
      {forgeView && <main className="workspace-content forge-workspace-content"><SourceControlView key={activeProject}
        cwd={activeProject} kind={forgeView} call={call} startChat={openDraft} selectKind={setForgeView} toolbarStart={<>
          <Button className="open-nav" size="icon-sm" variant="ghost-muted" aria-label="Open chat list" title="Open sidebar" aria-keyshortcuts="Control+B" aria-expanded={navOpen} onClick={() => toggleSidebar(open => setNavOpen(!!open), true)}><PanelLeft /></Button>
          <Button size="icon-sm" variant="ghost-muted" aria-label="Back to conversation" onClick={() => setForgeView(undefined)}><ArrowLeft /></Button>
        </>} /></main>}
      <main className="workspace-content omp-conversation-layout" hidden={!!forgeView}>
        <ShownContext value={shownIn}><AgentContext.Provider value={{ agents: detail?.agents ?? [], busy, provider: detail?.model?.provider, open: id => {
          panel.show("agent", { ref: id, title: agentLabel(detail?.agents?.find(agent => agent.id === id)?.name ?? id) });
        } }}>
        <div className="conversation omp-conversation"
          data-welcome={welcome || undefined}
          data-context-drop={!intent && !starting ? identity : undefined}
          {...fileDrop({ enabled: !starting && !intent, references: file => !isChatMedia(file), take: (files, data) => { if (!imageDraft.attachUri(data)) void imageDraft.add(files); } })}>
          <header className="workspace-bar">
            <div className="workspace-path">
              <Button className="open-nav" size="icon" variant="ghost-muted" aria-label="Open chat list" title="Open sidebar" aria-keyshortcuts="Control+B" aria-expanded={navOpen} onClick={() => toggleSidebar(open => setNavOpen(!!open), true)}><PanelLeft /></Button>
              <div className="omp-session-title">{current ? <ChatHeaderMenu title={displayOmpTitle(current.title)} chatId={current.id} copy={copyThread}
                ready={!busy && !!detail?.connected} started={!!detail?.messages.length} run={action => void localCommand(action)} shorten={harness === "ryoni"}
                settled={threadSection(current.updated, threadStates?.[current.id], threadActivity[current.id], autoSettleDays, Date.now()) === "settled"}
                busy={busy || !!waiting || !!threadActivity[current.id]?.attention} own={chatIsRyoniOwn(current)}
                removeBlocker={busy || threadActivity[current.id]?.working ? "Stop it first" : waiting || threadActivity[current.id]?.attention ? "Answer it first"
                  : detail?.status === "Opening conversation…" ? "Opening…" : undefined} remove={() => askRemove([current])}
                settle={() => { void organize(current, "settle").then(changed => { if (changed) requestAnimationFrame(() => chatFocus()?.focus()); }); }} /> : <h1>{chatTab ? composing && chats?.length ? "New topic" : "Chat" : composing ? "New conversation" : "Sessions"}</h1>}
                {current && <AgentLabel harness={harness} />}
                {current && !chatTab && (workdir
                  ? <Menu.Root modal={false}><Menu.Trigger asChild>
                    <Button type="button" size="xs" variant="ghost-muted" className="chat-folder-trigger" aria-label="No project, chat folder">
                      <Folder size={11} /><span>No project</span><ChevronDown className="chat-access-caret" size={9} />
                    </Button></Menu.Trigger>
                    <Menu.Portal><Menu.Content align="start" side="top" sideOffset={7} collisionPadding={8} className="omp-thread-menu" aria-label="Chat folder">
                      <Menu.Item onSelect={revealFolder}><FolderOpen size={14} /> Open folder</Menu.Item>
                      <Menu.Item onSelect={() => void addFolder(workdir)}><FolderPlus size={14} /> Save as project</Menu.Item>
                    </Menu.Content></Menu.Portal></Menu.Root>
                  : !workspaceStatus && (current.local ? <small><Folder size={11} />No project</small>
                    : <Tooltip label={current.cwd} side="bottom" target={<small><Folder size={11} />{current.cwd.split("/").filter(Boolean).at(-1) ?? current.cwd}</small>} />))}
              </div>
              {environment && <Button size="compact" variant="outline" className="omp-ssh-chip" title={environment.target}
                onClick={() => onSettings("environments")}><span aria-hidden="true" />{environment.name}</Button>}
              {current && <ChatUsageBadge usage={detail?.usage} />}
            </div>
            {current && <div className="omp-session-actions">
              {chatTab && <Button size="sm" variant="ghost-muted" className="chat-new-topic" aria-keyshortcuts="Control+N" disabled={creating} onClick={() => void openDraft()}><SquarePen />New topic</Button>}
              {!chatTab && !!chatChanges && <Button size="sm" variant="ghost-muted" className="chat-changes" aria-pressed={panel.state.open && panel.tab?.kind === "diff"}
                aria-label={`Show changes in ${chatChanges.count} ${chatChanges.count === 1 ? "file" : "files"}`} title="Show changes" aria-keyshortcuts="Control+D" onClick={() => togglePanel("diff")}><GitDiffIcon /><DiffNumbers {...chatChanges} /></Button>}
              <Button id={detailsTriggerId} size="icon-sm" variant={detailsOpen && !panel.state.open ? "secondary" : "ghost-muted"} aria-label="Conversation details" title="Conversation details"
                aria-controls="omp-conversation-details" aria-expanded={detailsOpen && !panel.state.open} onClick={() => {
                  if (panel.state.open) { panel.toggle(false); setDetailsChoice(true); }
                  else if (detailsOpen) closeDetails();
                  else setDetailsChoice(true);
                }}><ListChecksIcon /></Button>
              <Button size="icon-sm" variant={panel.state.open && panel.tab?.kind === "browser" ? "secondary" : "ghost-muted"} aria-label="Chat browser" title="Chat browser"
                aria-pressed={panel.state.open && panel.tab?.kind === "browser"} onClick={() => togglePanel("browser")}><BrowserIcon /></Button>
              <Button size="icon-sm" variant={panel.state.open && panel.tab?.kind === "terminal" ? "secondary" : "ghost-muted"} aria-label="Terminal" title="Terminal" aria-keyshortcuts="Control+J"
                aria-pressed={panel.state.open && panel.tab?.kind === "terminal"} onClick={() => togglePanel("terminal")}><TerminalWindowIcon /></Button>
              <Button size="icon-sm" variant={panel.state.open ? "secondary" : "ghost-muted"} aria-label="Side panel" title="Side panel" aria-keyshortcuts="Control+Alt+B"
                aria-expanded={panel.state.open} aria-controls="visual-workspace" onClick={() => panel.toggle()}><PanelRight className="-scale-x-100" /></Button>
            </div>}
          </header>
          {companionCard}
          {hasEarlier && <div className="omp-load-earlier"><Button size="compact" variant="ghost-muted" onClick={() => setHistoryLimit(value => Math.min(messages.length, value + 500))}>Load earlier turns</Button></div>}
          <div className="omp-transcript-viewport" data-fade={[belowTop && "top", !atBottom && "bottom"].filter(Boolean).join(" ") || undefined}>
          <div className="conversation-scroll" ref={scroll} aria-label="Conversation" onScroll={event => {
            const node = event.currentTarget;
            // A shown page can grow before the last jump's scroll event arrives. Only scrolling up stops following.
            follow.current = follow.current && node.scrollTop >= lastTop.current || node.scrollHeight - node.scrollTop - node.clientHeight < 44;
            lastTop.current = node.scrollTop;
            setAtBottom(follow.current);
            setBelowTop(node.scrollTop > 1);
          }}>
            <div className="reading-thread" ref={readingThread}>
              {/* Only OMP keeps its goal out of the messages. Elsewhere the owner's own message shows it. */}
              {showAssignment ? assignments : goalPrompt && (harness === "omp" || !detail?.goal) && !historyRows && !messages.some(message => message.role === "user") &&
                <div className="user-message"><div className="user-bubble omp-goal-prompt">
                  <span><Target size={13} /> Goal</span><PromptText text={goalPrompt} />
                </div></div>}
              {opening && !messages.length && <div className="user-message" aria-live="polite"><div className="user-bubble"><PromptText text={opening} /></div></div>}
              {turns.map(function renderRow(row): React.ReactNode {
                if ("worked" in row) return <WorkedFor key={row.key} ms={row.ms} failed={row.failed}
                   items={[...row.worked.flatMap(step => "activity" in step ? step.activity : "message" in step ? step.message.activity ?? [] : []),
                     ...row.browserRows]}>{row.worked.length ? row.worked.map(renderRow) : null}</WorkedFor>;
                if ("activity" in row) return <div className="omp-activity-between" key={row.key}><OmpActivityGroup items={row.activity} chatId={selected} /></div>;
                if (!("message" in row)) return forkDivider;
                const { message } = row;
                if (message.role === "user") return <div className="user-message" data-prompt-target={!!focusedPrompt && focusedPrompt === message.promptId || undefined} id={`message-${message.id}`} key={row.key}><div className="user-bubble" id={message.promptId ? `prompt-${message.promptId}` : undefined}>
                  {message.skill && <SentSkill {...message.skill} />}<SentReferences references={message.references} /><SentChatImages images={message.images} chatId={selected} />{message.text && <PromptText text={message.text} />}
                </div><PromptActions at={message.at} text={message.text} reuse={appendToDraft} edit={rewindable(message) ? () => editAndResend(message) : undefined}
                  reference={message.promptId ? { kind: "omp", id: selected, prompt: message.promptId } : undefined} /></div>;
                if (message.goalDone) return <details className="omp-goal-done" key={row.key}>
                    <summary><Target size={13} aria-hidden="true" /><span>{message.text}</span><ChevronDown size={12} className="omp-result-chevron" /></summary>
                    <p>{message.goalDone.objective}</p><OmpAnswerBody text={message.goalDone.evidence} />
                  </details>;
                if (message.role === "event") return <details className="omp-command-result" key={row.key} open={message.text.length < 300 || undefined}>
                    <summary><HarnessMark harness={harness} size={12} /><span>{message.text.split("\n")[0].slice(0, 110)}</span>
                      {message.text.includes("\n") && <ChevronDown size={12} className="omp-result-chevron" />}
                    </summary>
                    {message.text.includes("\n") && <pre>{message.text.slice(message.text.indexOf("\n") + 1)}</pre>}
                  </details>;
                return <article className="bot-message omp-saved-response" key={row.key} aria-label="Reply">
                  <div className="message-body"><OmpSavedResponse message={message} chatId={selected} />
                    {replies.has(message.id) && <ReplyActions id={message.id} text={message.text} quote={appendToDraft} discuss={discuss}
                      retry={message.id === lastReply?.id && retryFrom ? () => void tryAgain(retryFrom) : undefined}>
                      {message.at > 0 && <time dateTime={new Date(message.at).toISOString()}>{formatTime(message.at)}</time>}
                      {revealFolder && wroteHere.has(row.key) && <Button type="button" size="icon-xs" variant="ghost-muted" title="Open the chat folder"
                        aria-label="Open the chat folder" onClick={revealFolder}><FolderOpen /></Button>}
                      {message.model && <OutsideFold><span className="reply-model" title={isHarness(message.model.provider) ? harnessNames[message.model.provider] : providerName(message.model.provider)}>
                        {isHarness(message.model.provider) && <HarnessMark harness={message.model.provider} size={11} />}<RouteLabel provider={message.model.provider} id={message.model.id} /></span></OutsideFold>}
                    </ReplyActions>}{learned.lines(message.id)}</div>
                </article>;
              })}
              {queuedUser && <div className="user-message" aria-live="polite"><div className="user-bubble">
                <SentChatImages images={detail?.queuedImages} chatId={selected} />{detail?.queued && <PromptText text={detail.queued} />}
              </div></div>}
              {!historyRows && !busy && !waiting && (stopped === selected || messages.at(-1)?.stopped && !detail?.error && !detail?.goal) && !(harness !== "omp" && detail?.goal) && <StoppedTurn onContinue={() => void sendPlain("Continue")} />}
              {!historyRows && showLive && <OmpLiveResponse output={liveOutput} name={harnessName} chatId={selected} />}
              {!historyRows && (busy || waiting) && <div className="omp-live-footer">{(busy || waiting) && <LiveTurnStatus key={selected} waiting={waiting} retryAt={stopping || sending ? undefined : detail?.goal?.retryAt ?? liveOutput?.retryAt}
              tryNow={() => void submitCommand({ op: "omp-chat-action", chatId: selected, action: "retry" }, "Could not try again. Send the message once more.")}
              output={stopping ? { busy: true, status: `Stopping ${harnessName}` } : liveOutput ?? { busy: true, status: sending ? "Sending message" : "Waiting for model output" }} />}</div>}
              {opening && !messages.length && !busy && !waiting && <div className="omp-live-footer">
                <LiveTurnStatus key="opening" output={{ busy: true, status: "Sending message" }} /></div>}
              {!historyRows && !busy && !!turnChanges && <button type="button" className="changes-card" onClick={() => panel.show("diff")}>
                <GitDiffIcon size={15} /><strong>{turnChanges.count} {turnChanges.count === 1 ? "file" : "files"} changed</strong><DiffNumbers {...turnChanges} /><span>View diff</span></button>}
              {!historyRows && !busy && turnUndo?.chat === selected && (turnUndo.changes.redo || !!turnUndo.changes.files.length) &&
                <Button size="sm" variant="ghost-muted" className="turn-undo" onClick={() => void readTurnUndo(true)}>
                  <ArrowCounterClockwiseIcon />{turnUndo.changes.redo ? "Redo changes" : "Undo changes"}</Button>}
              {!welcome && !opening && !messages.length && !goalPrompt && !queuedUser && !showLive && !busy && !waiting && <div className="empty-chat">
                {/* An engine starting another chat can take seconds to answer, and this one may be full. */}
                {!detail ? <p role="status">Opening this chat…</p> : detail.error ? <h2>Connection unavailable</h2> : <>
                  <h2>What should this chat do?</h2>
                  <p>Ask a question, or start from one of these.</p>
                  <div className="empty-chat-starters">
                    {emptyStarters.map(text => <Button key={text} size="sm" variant="outline" onClick={() => draftRequest(text)}>{text}</Button>)}
                  </div>
                </>}
              </div>}
            </div>
          </div>
          <FindInChat key={`find-${selected}`} content={readingThread} onJump={() => { follow.current = false; }} />
          {current && <AnswerSelection key={selected} helperSettings={() => onSettings("oni-helper")} scroll={scroll} quote={appendToDraft} discuss={discuss} ask={text => { setSideSeed({ chat: selected, text }); openSide(); }} />}
          <MessageTimeline key={selected} content={readingThread} messages={messages.filter(message => message.role === "user")} viewport={scroll} jump={() => { follow.current = false; }} />
          {(!atBottom || historyRows) && <Button className="omp-jump-latest" variant="outline" size="compact" data-labelled={historyRows || undefined}
            title={historyRows ? undefined : "Jump to latest"} onClick={() => {
            setPromptHistory(undefined); setLinkedPrompt(undefined); jumpToLatest();
          }}><ArrowDown /><span>{historyRows ? "Back to live chat" : "Jump to latest"}</span></Button>}
          </div>
          {welcome && (chatTab ? composing && firstChat && !chats?.length ? <NewChatArt draft={draftRequest} ryoku={ryoku}
              pool={pool} access={nextChat.permission} /> : <ChatWelcome draft={draftRequest} again={!!chats?.length} earlier={!!chats?.some(chat => threadStates?.[chat.id]?.settledAt)} ryoku={ryoku} />
            : needsProject ? <AddProject folder={() => void addFolder()} create={() => setProjectSetup("create")} clone={() => setProjectSetup("clone")} github={() => setProjectSetup("github")} />
            : activeProject ? <CodeStart project={activeProject} facts={projectFacts(projectDetails.info, workspaceStatus, projectDetails.notes)}
              recent={(chats ?? []).filter(chat => chat.cwd === activeProject).sort((a, b) => b.updated - a.updated).slice(0, 3)} open={show} /> : null)}
          {ember.offered ? <div className="omp-status" role="status" data-note><InfoIcon size={14} /><span>{emberFirstWords}</span></div>
            : composing && !!nextChat.harnesses.length && !nextChat.ready && <div className="omp-status" role="alert">
            <CircleAlert size={14} />{nextChat.missingModel
              ? "Choose an available model or add a provider under Ryoni."
              : `${harnessName} is unavailable. Choose another harness or check Settings.`}
            {nextChat.missingModel ? <Button size="compact" variant="outline" onClick={() => onSettings("providers")}>Add provider</Button>
              : <Button size="compact" variant="outline" onClick={() => onSettings("harnesses")}>Manage agents</Button>}
          </div>}
          {problem && <div className="omp-status" role={freeAsks ? "status" : "alert"} data-note={!!freeAsks || undefined}>
            {freeAsks ? <InfoIcon size={14} /> : <CircleAlert size={14} />}<span>{freeAsks ?? problem}</span>
            {(freeAsks || /comes with Ryoku Ember/.test(problem)) && <Button variant="outline" size="compact"
              onClick={() => void window.ryoni?.openDocumentLink(emberPlanPage)}>Get Ryoku Ember</Button>}
            {current && !detail?.connected && <Button variant="outline" size="compact" disabled={busy} onClick={async () => {
              setError("");
              const response = await call({ op: "omp-connect", chatId: selected, refresh: true, limit: historyLimitRef.current });
              if (selectedId.current === selected && response?.ompChat) setDetail(response.ompChat);
            }}>Retry</Button>}
            {failedTurn && <Button variant="outline" size="compact" disabled={sending}
              onClick={() => void (failedTurn === "Continue" ? sendPlain(failedTurn) : tryAgain(failedTurn))}>Retry</Button>}
          </div>}
          {rewriting && <div className="omp-status" role="status" data-note>
            <PencilSimpleIcon size={14} /><span>You are changing an earlier question. When you send it, it takes the place of that question and everything after it.</span>
            <Button variant="outline" size="compact" disabled={sending} onClick={keepAsItWas}>Cancel</Button>
          </div>}
          {activeDialog && <div className="omp-active-dialog"><OmpDialogView key={activeDialog.id} dialog={activeDialog} ryoni={harness === "ryoni"}
            answer={async answer => {
              const response = await call({ op: "omp-dialog-answer", chatId: selected, dialogId: activeDialog.id, answer });
              if (response?.ompChat) setDetail(response.ompChat);
              return !!response;
            }} openLink={async () => !!(await window.ryoni?.openOmpLink(selected, activeDialog.id))} /></div>}
          {asked[0] && <div className="omp-active-dialog"><ConversationApprovalNotice key={asked[0].id} approval={asked[0]} count={asked.length} inline call={call} onApproved={onApproved} /></div>}
          <ChatToast notice={toast} close={closeToast} returnFocus={() => chatFocus()?.focus()} />
          {(current || composing) && !needsProject && <form className="composer composer-footer omp-composer" ref={composerForm} onSubmit={send}>

            {!composing && detail?.plan && <PlanBanner busy={busy || sending} start={() => void startBuilding()} />}
            {!showAssignment && !intent && assignments}
            {commandsOpen && <OmpCommands commands={commands} pick={selectCommand} cursor={cursor} setCursor={setCursor} />}
            {replyBox}
            {!composing && harness !== "omp" && detail?.goal && <GoalRow goal={detail.goal} said={messages.at(-1)?.role === "bot" ? messages.at(-1)?.text : undefined} asking={!!waiting} disabled={stopping || commandPending} action={action => void setGoal(action)} />}
            <InputGroup className="composer-group" hidden={!!replyBox} aria-label="Message composer">
              {!!detail?.queuedMessages?.length && <OmpQueueList messages={detail.queuedMessages} pending={queuePending || stopping}
                force={busy && detail.connected ? () => void queue("force_queue") : undefined}
                remove={(text, type) => void queue("remove", text, type)}
                edit={(text, type) => void queue("remove", text, type).then(removed => { if (removed) updateDraft(draft.trim() ? `${draft}\n${text}` : text); })} />}
              {afterReply?.chat === selected && <p className="omp-after-reply" role="status">
                <span>{[afterReply.model && `Switches to ${afterReply.model.name || afterReply.model.id}`, afterReply.send && (afterReply.model ? "sends this message" : "Sends this message")]
                  .filter(Boolean).join(" and ")} when this reply ends.</span>
                <Button size="xs" type="button" variant="ghost-muted" onClick={() => setAfterReply(undefined)}>Cancel</Button></p>}
              {mentions.popup}
              {comfort.stashed}
              <DraftWarning text={draft} />
              {mentions.chips}
              {intent && <div className="omp-composer-intent">
                <Target size={14} /><span>New goal</span>
                {harness !== "omp" && <ChoiceSelect compact aria-label="Bot for this goal" value={intent.botId ?? ""}
                  onValueChange={botId => setIntent({ ...intent, botId })}>
                  <option value="">This chat</option>
                  {bots.workspace.bots.filter(takesTasks).map(bot =>
                    <option key={bot.id} value={bot.id} disabled={bot.paused}>{bot.name}{bot.paused ? " · Paused" : ""}</option>)}
                </ChoiceSelect>}
                <Button size="icon-xs" type="button" variant="ghost-muted" aria-label="Return to chat" title="Return to chat" onClick={returnToChat}><X /></Button>
              </div>}
              {!intent && imageDraft.busy && <small className="chat-image-preparing" role="status">Preparing attachment…</small>}
              {imageDraft.error && <p className="chat-image-error" role="alert">{imageDraft.error}</p>}
              {/* A goal must have its own contenteditable and native undo stack. */}
              <ChatComposerInput key={intent ? "goal" : "message"} ref={input} readOnly={starting || !!intent && commandPending} identity={intent ? `${selected}:${intent.kind}` : identity} recoveryKey={intent ? undefined : `omp-${identity}`} value={draft} aria={mentions.inputAria}
                onImages={intent ? undefined : imageDraft.update} label={intent ? "Goal objective" : `Message ${harnessName}`}
                placeholder={intent ? "What should the finished result look like?" : busy && detail?.connected && !composing
                  ? queueMode === "steer" ? "Steer this reply, or Alt+Enter to queue for the next turn" : "Queue for the next turn, or Alt+Enter to steer this reply" : composing ? chatTab ? "Ask anything, @ for context, / for commands" : "Describe a task, @ for context, / for commands" : chatTab ? "Reply, or type / for commands" : "Ask for changes, or type / for commands"}
                onFocus={mentions.openFocus} onBlur={mentions.closeFocus} onCaret={mentions.updateCaret}
                onChange={value => {
                  updateDraft(value); setCommandsOpen(!intent && /^\/[^\s]*(?: [^\s]*)?$/.test(value) && (value.trim() === "/" || matchCommands(detail?.commands ?? [], value, composing, harness === "ryoni").length > 0)); setCursor(0); setModelOpen(false);
                }} onKeyDown={composerKeys} onPaste={(event, selection) => {
                  // A copied file that is no picture goes in as a file to read, as a drop of it does. Pictures are left to the image paste.
                  const rest = intent ? undefined : pastedFiles(event, file => !isChatMedia(file));
                  if (rest && !rest.length) { event.preventDefault(); return true; }
                  return (!intent && imageDraft.paste(event)) || mentions.paste(event, selection) || comfort.paste(event);
                }} />
              <InputGroupAddon align="block-end" className="composer-tools">
                <input type="file" hidden ref={files} multiple onChange={event => {
                  // As a drop does: media goes in as a picture, any other file on this machine as a file to read.
                  const chosen = Array.from(event.target.files ?? []), local = !window.ryoni?.currentEnvironment();
                  const media = chosen.filter(file => !local || isChatMedia(file));
                  for (const file of chosen) if (!media.includes(file)) {
                    const path = window.ryoni?.filePath(file);
                    if (path) addContext({ kind: "file", id: path, label: file.name, detail: path });
                  }
                  if (media.length) void imageDraft.add(media);
                  event.target.value = "";
                }} />
                <Button size="icon-sm" type="button" variant="ghost-muted" aria-label="Attach files" title="Attach files, images or video" disabled={starting || !!intent} onClick={() => files.current?.click()}><Paperclip /></Button>
                <Button size="icon-sm" type="button" variant="ghost-muted" disabled={starting || !!intent} aria-label="Browse commands" title="Browse commands" aria-expanded={commandsOpen}
                  onClick={() => { setCommandsOpen(!commandsOpen); setModelOpen(false); setCursor(0); input.current?.focus(); }}><span aria-hidden="true" className="omp-command-symbol">/</span></Button>
                {!intent && <Button size="icon-sm" type="button" variant="ghost-muted" disabled={starting}
                  aria-label="New goal" title="New goal" onClick={draftGoal}><Target /></Button>}
                <span className="omp-composer-divider" />
                {composing && <HarnessMenu open={harnessOpen} setOpen={open => { if (open) setCommandsOpen(false); setHarnessOpen(open); }} harness={harness} harnesses={nextChat.harnesses} disabled={creating}
                  choose={id => { nextChat.choose(id); setError(""); }} manage={() => onSettings("harnesses")} />}
                <ModelPicker call={call} chatId={selected || undefined} started={!!detail?.messages.length} model={ember.offered ? { ...emberFirstModel, harness } : model} manage={() => onSettings("harnesses")} modelSettings={() => onSettings("providers")} onPick={pickModel}
                  forHarness={composing ? harness : undefined} modelLocked={starting} afterReply={busy && !!detail?.connected}
                  defaultLabel="Default model" defaultAction="Use default model" useDefault={composing && nextChat.custom ? () => nextChat.choose(harness) : undefined}
                  credentials={() => onSettings("credentials")} open={modelOpen} focusEffort={focusEffort}
                  setOpen={value => { if (value) setCommandsOpen(false); else setFocusEffort(false); setModelOpen(value); }}
                  effort={composing && nextChat.effort ? { ...nextChat.effort, disabled: creating } : detail?.levels?.length ? { levels: detail.levels, value: detail.thinking, disabled: false,
                    change: async level => {
                      const response = await call({ op: "omp-chat-thinking", chatId: selected, level });
                      if (response?.ompChat && detail.model) nextChat.keep({ harness, effort: level, model: { ...detail.model, thinking: detail.levels } }, current?.cwd);
                      if (response?.ompChat && selectedId.current === selected) { setDetail(response.ompChat); setError(""); }
                      return !!response;
                    } } : undefined} />
                {(composing || current) && <ChatAccessMenu value={composing
                  ? nextChat.permission === "default" ? undefined : nextChat.permission
                  : bots.workspace.ompChatAccess?.[selected]} disabled={creating || busy || !!waiting || changingAccess || commandPending}
                  privacy={() => onSettings("general#privacy-access")}
                  change={permission => void changeAccess(permission)} />}
                <div className="omp-composer-end">
                  <VoiceComposerControl key={`${selected}:${intent?.kind ?? "chat"}`} ref={voice} composer={input}
                    project={current ? current.local ? undefined : current.cwd : activeProject} disabled={starting || !!waiting || stopping || sending}
                    onActiveChange={setDictating} openSettings={() => onSettings("voice")} />
                  {!intent && (composing ? nextChat.canPlan : harness === "ryoni" && !chatTab) && <PlanToggle on={planOn} disabled={creating || commandPending || busy} change={on => void changePlan(on)} />}
                  {composing ? <Button type={canSend || dictating ? "submit" : "button"} size="sm" aria-label={canSend || dictating ? "Send" : undefined}
                    disabled={tooLong || creating || imageDraft.busy || !ready || !(nextChat.ready || ember.offered && (canSend || dictating))} onClick={() => { if (!canSend && !dictating) void startChat(); }}>
                    {creating ? "Starting…" : canSend || dictating ? <>Send <ArrowUp /></> : <>Start chat <ArrowRightIcon /></>}
                  </Button> : intent || inlineCommand ? <Button type="submit" size="icon-sm" aria-label={intent ? "Set goal" : "Send"} title={intent ? undefined : `Send to ${harnessName}`}
                    disabled={tooLong || !detail?.connected || (!draft.trim() && !dictating) || commandPending}><ArrowUp /></Button>
                    : busy || stopping ? <>{detail?.connected && <OmpQueueSend mode={queueMode} change={mode => { setQueueMode(mode); try { localStorage.setItem(queueModeKey, mode); } catch { /* This session only. */ } }}
                      pending={queuePending || stopping} later={holdable}
                      canSend={!!(canQueue || queueReady && dictating || holdable)} send={() => void send(undefined, queueMode)} force={() => void send(undefined, "force_steer")} />}
                    <Button size="icon-sm" type="button" variant="outline" aria-label={`Stop ${harnessName}`} title="Stop and restore queued messages"
                      disabled={stopping || queuePending || !detail?.connected}
                      onClick={() => void stopCurrentTurn()}><Square /></Button></>
                    : <Button type="submit" size="icon-sm" aria-label="Send" title={`Send to ${harnessName}`} disabled={tooLong || imageDraft.busy || changingAccess || (!canSend && !dictating)}><ArrowUp /></Button>}
                </div>
              </InputGroupAddon>
            </InputGroup>
            {composing && !chatTab && <div className="new-chat-context">
              <OmpProjectMenu draft disabled={creating} scope={activeProject ?? null} projects={visibleProjects(chats, bots.workspace.ompProjects, bots.workspace.hiddenOmpProjects)}
                choose={chooseScope} folder={() => void addFolder()} clone={source => setProjectSetup(source ?? "clone")}
                create={() => setProjectSetup("create")} refresh={() => void refresh(true)} />
              {harness !== "ryoni" && <AgentLabel harness={harness} />}
              {activeProject && !draft && !attachments.length && !creating && <div className="new-chat-starters">
                <Button size="xs" variant="ghost-muted" onClick={() => draftRequest("Explain how this project is organized, where it starts, and how to run its tests.")}><BookOpenIcon />Explore project</Button>
                {changes && <Button size="xs" variant="ghost-muted" onClick={() => draftRequest("Review the current Git diff. Flag regressions, missed edge cases and missing tests with file references.")}><GitDiffIcon />Review changes</Button>}
              </div>}
            </div>}
            {!busy && !activeDialog && (notice || detail?.status) && <p className="omp-status-note" role="status">{notice || detail?.status}</p>}
          </form>}
          {/* The Code start already names the path, the branch and the changes. */}
          {!chatTab && !(welcome && activeProject) && <OmpWorkspaceStatusStrip status={workspaceStatus}
            home={current?.local && workdir ? current.cwd : undefined}
            onReveal={path => { void window.ryoni?.revealWorkspace(path); }} onOpenPort={port => { if (current) void browse(workspaceStatus?.ports.find(item => item.port === port) ?? { port }); else void window.ryoni?.openWorkspacePort(port); }}
            lineage={origin ? origin.title : undefined} onLineage={sourceChat ? () => show(sourceChat) : undefined} />}
        </div>
        {sidePanel.mounted && <RightPanel key={selected} leaving={sidePanel.leaving} still={sidePanel.still} panel={panel} waiting={!!waiting} choices={panelChoices} launch={launchPanel} render={renderPanel}
          title={tab => tab.kind === "agent" ? agentLabel(detail?.agents?.find(agent => agent.id === tab.ref)?.name ?? tab.title ?? "") : undefined}
          closed={tab => { if (tab.kind === "terminal" && tab.ref) void call({ op: "terminal-close", terminalId: tab.ref }); }} />}
        {!!current && detailsOpen && !panel.state.open && <OmpConversationDetails key={selected} call={call} detail={detail && { ...detail, todoPhases }}
          status={workspaceStatus} browse={port => void browse(port)}
          draft={draftRequest} pulls={() => setForgeView("pulls")} schedule={schedule} routines={bots.workspace.routines.filter(row => row.sourceChatId === selected && !row.completed).length}
          follow={id => openSide(id, questions.find(question => question.id === id)?.question)}
          parent={sourceChat} forks={chats?.filter(chat => chat.forkedFrom?.id === selected) ?? []} show={show}
          busy={busy || commandPending} close={closeDetails} goalAnchor={goalAnchor} agentsAnchor={agentsAnchor}
          setGoal={action => { void setGoal(action); }} newGoal={draftGoal} />}
        </AgentContext.Provider></ShownContext>
      </main>
    </div>
    {learned.dialog}
    {dialog && <Overlay open close={() => setDialog(undefined)} title={dialog === "history" ? "Conversation history" : dialog === "rename" ? "Rename conversation" : dialog === "clear" ? "Clear conversation context" : dialog === "copy" ? "Copy from chat" : "Chat shortcuts"}>
      {dialog === "rename" && <form className="omp-rename" onSubmit={event => { event.preventDefault(); void action("rename", name); }}>
        <input aria-label="Conversation name" value={name} onChange={event => setName(event.target.value)} maxLength={120} required
          data-initial-focus="" onFocus={event => event.target.select()} />
        <Button type="submit" size="sm" disabled={!name.trim()}>Save name</Button>
      </form>}
      {dialog === "history" && <div className="omp-history">
        {history?.length ? history.map(entry => <div key={entry.id} style={{ paddingInlineStart: `${Math.min(8, entry.depth) * 9}px` }}>
          <Button size="sm" variant={entry.current ? "secondary" : "ghost-muted"} onClick={() => void action("navigate", entry.id)} title={entry.label}>{entry.label}</Button>
          <Button size="icon-xs" variant="ghost-muted" aria-label="Fork from this point" title="Fork from this point" onClick={() => void action("fork", entry.id)}><GitFork /></Button>
        </div>) : <p>{history ? "No conversation history yet." : "Reading the history…"}</p>}
      </div>}
      {dialog === "copy" && <OmpCopyPanel messages={detail?.messages ?? []} copy={copyReply} />}
      {dialog === "clear" && <div className="omp-clear"><p>{harnessName} starts again without what was said so far. The conversation stays saved.</p>
        <Button size="sm" variant="destructive-outline" onClick={() => void action("clear")}>Clear context</Button></div>}
      {dialog === "shortcuts" && <ShortcutList rows={[["Search chats, messages, bots and actions", "Ctrl K"], ["New chat", "Ctrl N"], ["Show or hide the sidebar", "Ctrl B"],
        ["Show or hide the side panel", "Ctrl Alt B"], ["Expand the side panel", "Ctrl Alt E"], ["Changes", "Ctrl D"], ["Files", "Ctrl P"], ["Terminal", "Ctrl J"],
        ["Add a panel tab", "Ctrl T"], ["Close the panel tab", "Ctrl W"], ["Find in this chat", "Ctrl F"], ["Recent chats", "Ctrl Tab"],
        ["Show session commands", "/"], ["While a reply runs, queue instead of steer, or the reverse", "Alt Enter"], ...composerShortcuts,
        ["Settle the focused chat in the list", "E"], ["Delete or remove the focused chat in the list", "Delete Backspace"]]} />}
    </Overlay>}
    {turnUndo?.ask && turnUndo.chat === selected && <Overlay open close={() => setTurnUndo({ ...turnUndo, ask: false })}
      title={turnUndo.changes.redo ? "Bring the changes back" : "Undo this turn’s file changes"}>
      <div className="omp-clear turn-undo-form">
        <p>{turnUndo.changes.redo ? "The files go back to how they were before you chose Undo changes."
          : "The files listed here go back to how they were when you sent your last message. Redo changes brings them again."}</p>
        <ul>{turnUndo.changes.files.slice(0, 60).map(file => <li key={file.path}>
          <small>{file.status === "added" ? "Remove" : file.status === "deleted" ? "Bring back" : "Put back"}</small><code>{file.path}</code></li>)}</ul>
        {turnUndo.changes.files.length + (turnUndo.changes.more ?? 0) > 60 && <p>And {(turnUndo.changes.files.length + (turnUndo.changes.more ?? 0) - 60).toLocaleString()} more files.</p>}
        {!!turnUndo.changes.kept && <p>{turnUndo.changes.kept === 1 ? "1 file was changed again since and stays as it is."
          : `${turnUndo.changes.kept.toLocaleString()} files were changed again since and stay as they are.`}</p>}
        <div className="turn-undo-actions"><Button size="sm" variant="ghost-muted" onClick={() => setTurnUndo({ ...turnUndo, ask: false })}>Cancel</Button>
          {(turnUndo.changes.redo || !!turnUndo.changes.files.length) && <Button size="sm" variant={turnUndo.changes.redo ? "default" : "destructive-outline"} onClick={() => void applyTurnUndo(!!turnUndo.changes.redo)}>
            {turnUndo.changes.redo ? "Redo changes" : "Undo changes"}</Button>}</div>
      </div>
    </Overlay>}
    {!!deleting?.length && <DeleteChats chats={deleting} busy={removing} close={() => { if (!removing) setDeleting(undefined); }}
      returnFocus={() => removalFocus.current?.removed ? removalFocus.current.next?.() ?? chatFocus() : undefined} confirm={() => void confirmRemove()} />}
  </>;
}
