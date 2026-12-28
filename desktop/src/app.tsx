import {
  ArrowLeftIcon, CaretRightIcon as ChevronRight, SidebarSimpleIcon as PanelLeft, SidebarSimpleIcon as PanelRight,
  PlusIcon as Plus, XIcon as X, MagnifyingGlassIcon as Search, NotePencilIcon as SquarePen,
} from "@phosphor-icons/react";
import { lazy, Suspense, useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { RemoteFolderPicker } from "./components/remote-folder-picker";
import { rememberWelcome, showWelcome, Welcome } from "./components/release-settings";
import { AppSettings } from "./components/app-settings";
import { RyokuCompanionCard } from "./integrations/ryoku/ryoku-companion-card";
import { BotCanvas } from "./components/bot-canvas";
import { BotHome } from "./components/bot-home";
import { dismissedMove } from "./components/bot-moved-notice";
import { BotSettingsPanel } from "./components/bot-settings";
import { BotFileViewer } from "./components/bot-file-viewer";
import { NewBotDialog } from "./components/new-bot-dialog";
import { ChooseChatBot } from "./components/choose-chat-bot";
import { Conversation } from "./components/conversation";
import { PendingNotes } from "./components/conversation-approval";
import { ThreadCopyMenu } from "./components/thread-copy-menu";
import { threadMarkdown } from "./chat/thread-state";
import type { ComposerMentionRef } from "./composer-mentions-api";
import type { OmpImage } from "./chat-images-api";
import type { EngineRequest } from "./engine-api";
import { ryoniChatLink, type RyoniLaunchTarget } from "./chat-links-api";
import { startNoticeText, type UserTimer } from "./bot-automation-api";
import type { ConversationApproval } from "./conversation-tools-api";

import { Inbox } from "./components/inbox";
import { lostReports, partsOf } from "./task-flow-api";
import { TaskDetail } from "./components/task-detail";
import { inboxItems } from "./lib/inbox";
import { useWaitingChats } from "./lib/use-waiting-chats";
import { runNote } from "./lib/bot-runs";
import { useNotifications } from "./use-notifications";
import { RoutineEditor } from "./components/edit-work";
import { SearchWorkspace } from "./components/search";
import { RoutineCalendar } from "./components/routine-calendar";
import { ActivityRail, Sidebar, type Activity } from "./components/sidebar";
import { toggleSidebar } from "./lib/sidebar-frame";
import { ContextDragGhost } from "./lib/context-drag";
import { RecentChats } from "./components/recent-chats";
import { Goals, type GoalView } from "./components/goals";
import { TaskBoard } from "./components/task-board";
import { TaskComposer } from "./components/task-composer";
import { defaultReading, ReadingContext } from "./components/chat-reading";
import { DesktopTasks } from "./components/computer-task";
import { SpeechProvider } from "./components/read-aloud";
import { readLastView, saveLastView, writeRecovery } from "./chat-recovery";
import { chatKindOf, type ChatKind } from "./chat/chat-kind";
import { useWorkspace } from "./use-workspace";
import { RyokuHost, useRyokuNative } from "./integrations/ryoku/use-ryoku-native";
import { dayKey, weekday } from "./lib/calendar";
import {
  controllerBotId, doctorBotId, newBot, newRoutine, newThread, replaceById,
  type Bot, type Message, type Routine, type Run, type Task, type Thread,
} from "./model";
import { nextCharacters } from "./bot-characters";
import { BotPortrait, characterOf } from "./ui/bot-portrait";
import { Button } from "./ui/button";
import { Overlay } from "./ui/overlay";

const OmpChatsView = lazy(() => import("./components/chat/chats").then(module => ({ default: module.OmpChatsView })));
const UsageDashboard = lazy(() => import("./components/usage-dashboard").then(module => ({ default: module.UsageDashboard })));
const VisionPage = lazy(() => import("./vision/page").then(module => ({ default: module.VisionPage })));

type BotEditor = { type: "bot"; bot: Bot; initialTab?: string; firstDraft?: string; schedule?: { routine: Routine; back?: BotEditor } };
type Editor = BotEditor
  | { type: "prompt-task"; botId: string; source: { chat: string; id: string; text: string; goal?: boolean; project?: string } }
  | { type: "task"; task: Task }
  | { type: "routine"; routine: Routine; back?: BotEditor; chooseBot?: boolean; prompt?: string }
  | { type: "settings"; section?: string; visit?: number }
  | { type: "search" }
  | { type: "choose-chat"; reply?: string; exclude?: string; sourceChat?: string; project?: string };

export function App() {
  const { workspace, live, setWorkspace, active, error, engineChatAlerts, conversationApprovals, startNotice, botLearned, call } = useWorkspace();
  const [approvedGuestView, setApprovedGuestView] = useState<ConversationApproval>();
  const host = useRyokuNative(workspace.preferences.ryoku, workspace.preferences.systemTheme ? "system" : workspace.theme);
  const [welcome, showIntro] = useState<"first" | "replay" | null>(() => showWelcome() ? "first" : null);
  const [environment] = useState(() => window.ryoni?.currentEnvironment());
  const [goalView, setGoalView] = useState<GoalView>();
  const [boardGoal, setBoardGoal] = useState("");
  const [boardTask, setBoardTask] = useState("");
  const [lastView] = useState(readLastView);
  const [activity, setActivity] = useState<Activity>(lastView.activity);
  const [previousActivity, setPreviousActivity] = useState<Activity>("chat");
  // Chat and Code each keep their own chat, so switching tabs never moves a chat from one to the other.
  const [selection, setSelection] = useState<Record<ChatKind, string>>({ chat: lastView.chat, code: lastView.code });
  const showingOmp = activity === "chat" || activity === "code";
  const ompKind: ChatKind = activity === "chat" ? "chat" : "code";
  const ompChat = selection[ompKind];
  useLayoutEffect(() => { saveLastView(activity, selection.chat, selection.code); }, [activity, selection]);
  const [chatWanted, setChatWanted] = useState<ChatKind | false>(false);
  const selectOmpChat = useCallback((id: string) => setSelection(current => ({ ...current, [ompKind]: id })), [ompKind]);
  const chatCreated = useCallback(() => setChatWanted(false), []);
  // A view saved by an older version holds one chat: it opens in the tab that chat belongs to.
  useEffect(() => {
    if (!lastView.legacy) return;
    void call({ op: "omp-chats" }).then(reply => {
      const entry = reply?.ompChats?.find(chat => chat.id === lastView.legacy);
      if (!entry) return;
      const kind = chatKindOf(entry);
      setSelection(current => ({ ...current, [kind]: entry.id }));
      setActivity(current => current === "code" || current === "chat" ? kind : current);
    });
  }, [call, lastView.legacy]);
  const [linkedChat, setLinkedChat] = useState<Extract<RyoniLaunchTarget, { kind: "omp" }>>();
  const [ompProject, setOmpProject] = useState<string>();
  const [credentialsChanged, setCredentialsChanged] = useState(false);
  const [editor, setEditor] = useState<Editor>();
  const [file, setFile] = useState<{ botId: string; path: string }>();
  const switchFile = useCallback((path: string) => setFile(current => current && { ...current, path }), []);
  const [confirm, setConfirm] = useState<{ title: string; description: string; accept: () => void }>();
  const [navOpen, setNavOpen] = useState(false);
  const [wide, setWide] = useState(() => matchMedia("(min-width: 1080px)").matches);
  const [panelDocked, setPanelDocked] = useState(false);
  const [desktopHome, setDesktopHome] = useState(true);
  const [botDetailsOpen, setBotDetailsOpen] = useState(false);
  const [workHome, setWorkHome] = useState(false);
  const [compactHome, setCompactHome] = useState(false);
  const [target, setTarget] = useState<string>();
  useEffect(() => {
    if (!target) return;
    const timer = window.setTimeout(() => setTarget(undefined), 2400);
    return () => window.clearTimeout(timer);
  }, [target]);
  const [notice, setNotice] = useState("");
  const pendingSends = useRef(new Set<string>());
  const [sending, setSending] = useState<string[]>([]);
  const [timers, setTimers] = useState<Record<string, UserTimer | undefined>>({});
  const [timerPending, setTimerPending] = useState(false);
  const [scheduleBot, setScheduleBot] = useState("");
  const bot = workspace.bots.find(item => item.id === workspace.selectedBot);
  const thread = workspace.threads.find(item => item.id === workspace.selectedThreads[bot?.id ?? ""])
    ?? workspace.threads.find(item => item.botId === bot?.id);
  const tasks = workspace.tasks.filter(task => task.botId === bot?.id);
  const routines = workspace.routines.filter(routine => routine.botId === bot?.id);
  const runs = workspace.runs.filter(run => run.botId === bot?.id);
  const showingChat = activity === "chats";
  const showingBots = activity === "bots";
  const showingWork = activity === "tasks" || activity === "routines" || activity === "goals";
  const scheduleScope = workspace.bots.some(profile => profile.id === scheduleBot) ? scheduleBot : "";
  const showBotHome = activity !== "inbox" && !showingWork || activity === "routines" && !!scheduleScope;
  // A docked browser, terminal or file view needs the space beside the chat.
  const inlineHome = wide && !(showingChat && panelDocked && !file);
  const homeOpen = showBotHome && (inlineHome ? (showingWork ? workHome : showingBots ? botDetailsOpen : desktopHome) : compactHome);
  const homeLabel = showingBots ? "Bot details" : "Bot home";
  const timerBot = editor?.type === "bot" ? editor.bot.id : bot?.id;
  const timerScope = showingBots || activity === "routines" || activity === "tasks" ? workspace.bots.map(profile => profile.id).join("\0") : timerBot ?? "";
  const timer = bot && timers[bot.id];
  // The chat header says what this run can use and when the bot next works on its own.
  const runLine = bot && showingChat ? runNote(workspace, bot, thread, timers) : undefined;

  useNotifications({ workspace, active, viewing: editor ? undefined : showingChat ? thread?.id : showingOmp ? ompChat : activity === "tasks" ? workspace.tasks.find(task => task.id === boardTask)?.threadId ?? boardTask : undefined, approvals: conversationApprovals, call, openTask: task => openTask(task), openInbox: () => { setEditor(undefined); selectActivity("inbox"); },
    managed: engineChatAlerts && !environment,
    saveMode: chatAlerts => setWorkspace(state => state.preferences.chatAlerts === undefined ? { ...state, preferences: { ...state.preferences, chatAlerts } } : state),
    openThread: (id, message) => { setCompactHome(false); selectThread(id, message); } });

  useEffect(() => {
    if (!timerScope || timerPending || showingOmp && editor?.type !== "bot") return;
    let active = true;
    let pending = false;
    const botIds = timerScope.split("\0");
    const refresh = async () => {
      if (pending) return;
      pending = true;
      try {
        const updates = await Promise.all(botIds.map(async botId => {
          const response = await call({ op: "bot-timer", botId });
          return response ? [[botId, response.botTimer] as const] : [];
        }));
        if (active) setTimers(previous => ({ ...previous, ...Object.fromEntries(updates.flat()) }));
      } finally { pending = false; }
    };
    void refresh();
    const interval = window.setInterval(() => { if (!document.hidden) void refresh(); }, 20_000);
    return () => { active = false; window.clearInterval(interval); };
  }, [activity, call, editor?.type, timerScope, timerPending]);

  useEffect(() => {
    const query = matchMedia("(min-width: 1080px)");
    const update = () => setWide(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  const openView = useEffectEvent((view: Extract<RyoniLaunchTarget, { kind: "view" }>["view"], visit: number) => {
    if (view === "oni-helper-settings" || view === "ryoku-settings") {
      setEditor({ type: "settings", section: view === "ryoku-settings" ? "ryoku" : "oni-helper", visit });
    } else if (view === "new-chat") {
      setLinkedChat(undefined);
      selectActivity(ompKind === "code" && showingOmp ? "code" : "chat");
      setChatWanted(ompKind === "code" && showingOmp ? "code" : "chat");
    }
    else if (view === "new-task") addTask();
    else selectActivity(view === "chats" ? ompKind : view);
  });
  useEffect(() => {
    let active = true;
    let generation = 0;
    const open = async (link?: RyoniLaunchTarget) => {
      if (!active || !link) return;
      const request = ++generation;
      showIntro(null);
      setChatWanted(false);
      if (link.kind === "view") {
        setEditor(undefined);
        openView(link.view, request);
        return;
      }
      if (link.kind === "omp") {
        // Every way into a chat comes through here, so this is where it lands in the right tab.
        const known = (await call({ op: "omp-chats" }))?.ompChats?.find(chat => chat.id === link.id);
        if (!active || request !== generation) return;
        const kind = known ? chatKindOf(known) : ompKind;
        setSelection(current => ({ ...current, [kind]: link.id }));
        setLinkedChat(link);
        setActivity(kind);
        setEditor(undefined);
        return;
      }
      const { botId, id: threadId } = link;
      const latest = await call({ op: "get" });
      if (!active || request !== generation || !latest) return;
      const destination = latest?.workspace.threads.find(item => item.botId === botId && item.id === threadId);
      if (!latest.workspace.bots.some(item => item.id === botId) || (threadId && !destination)) {
        setNotice("This linked bot conversation is unavailable on this machine.");
        return;
      }
      setWorkspace(state => {
        if (!state.bots.some(item => item.id === botId)) return state;
        const known = state.threads.some(item => item.botId === botId && item.id === threadId);
        return { ...state, selectedBot: botId,
          selectedThreads: known ? { ...state.selectedThreads, [botId]: threadId } : state.selectedThreads };
      });
      setActivity("chats");
      setFile(undefined);
      const prompt = link.prompt && destination?.messages.find(message => message.id === link.prompt && message.role === "user");
      setTarget(prompt ? prompt.id : destination?.messages.at(-1)?.id);
      if (link.prompt && !prompt) setNotice("This linked prompt is no longer available.");
      setEditor(undefined);
      setCompactHome(false);
      setNavOpen(false);
    };
    void window.ryoni?.initialTarget().then(open);
    const unsubscribe = window.ryoni?.onTarget(open);
    const openLocal = (event: Event) => { void open((event as CustomEvent<RyoniLaunchTarget>).detail); };
    window.addEventListener("ryoni:open-thread", openLocal);
    return () => { active = false; unsubscribe?.(); window.removeEventListener("ryoni:open-thread", openLocal); };
  }, [call, setWorkspace]);

  const skipDesktopSetup = welcome === "first" && host.status?.shell && !environment;
  useEffect(() => {
    if (!skipDesktopSetup) return;
    rememberWelcome();
    showIntro(null);
    setActivity("chat");
    setChatWanted("chat");
  }, [skipDesktopSetup]);

  useEffect(() => {
    const keyboard = (event: KeyboardEvent) => {
      if (welcome) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k" && !event.repeat
        && editor?.type !== "settings" && editor?.type !== "bot") {
        event.preventDefault();
        setEditor({ type: "search" });
        setNavOpen(false);
      }
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key === "," && !event.repeat && editor?.type !== "settings") {
        event.preventDefault();
        setEditor({ type: "settings" });
      }
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "b" && !event.repeat && activity === "chats" && !editor
        && !(event.target as HTMLElement | null)?.closest?.(".terminal-panel")) {
        event.preventDefault();
        toggleSidebar(open => setNavOpen(!!open));
      }
      if (event.key === "Escape") setNavOpen(false);
    };
    window.addEventListener("keydown", keyboard);
    return () => window.removeEventListener("keydown", keyboard);
  }, [activity, editor, welcome]);

  useEffect(() => {
    const show = (event: Event) => setNotice((event as CustomEvent<string>).detail);
    window.addEventListener("ryoni:notice", show);
    return () => window.removeEventListener("ryoni:notice", show);
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => setNotice(""), 3200);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  function selectBot(id: string) {
    setFile(undefined);
    setWorkspace(state => ({ ...state, selectedBot: id }));
    setTarget(undefined);
    setNavOpen(false);
    setEditor(undefined);
  }

  function selectThread(id: string, messageId?: string, threads = workspace.threads) {
    const chosen = threads.find(item => item.id === id);
    if (!chosen) return;
    setFile(undefined);
    setWorkspace(state => ({
      ...state, selectedBot: chosen.botId, selectedThreads: { ...state.selectedThreads, [chosen.botId]: id },
    }));
    if (activity !== "chats") setPreviousActivity(activity);
    setActivity("chats");
    setTarget(messageId);
    setNavOpen(false);
    setEditor(undefined);
  }

  function changeThread(change: (thread: Thread) => Thread) {
    if (!bot) return;
    const fallback = newThread(bot.id);
    setWorkspace(state => {
      const current = state.threads.find(item => item.id === state.selectedThreads[bot.id])
        ?? state.threads.find(item => item.botId === bot.id) ?? fallback;
      return {
        ...state, threads: replaceById(state.threads, change(current)),
        selectedThreads: { ...state.selectedThreads, [bot.id]: current.id },
      };
    });
    setTarget(undefined);
  }

  function addThread(owner: Bot | undefined, draft?: string, title?: string) {
    if (!owner) return;
    const next = { ...newThread(owner.id), ...(draft && { draft }), ...(title && { title }) };
    setWorkspace(state => {
      const home = owner.id === controllerBotId && !state.threads.some(thread => thread.botId === owner.id);
      return { ...state, selectedBot: owner.id, threads: [...state.threads, home ? { ...next, title: "Home Chat" } : next],
        selectedThreads: { ...state.selectedThreads, [owner.id]: next.id } };
    });
    if (activity !== "chats") setPreviousActivity(activity);
    setActivity("chats");
    setTarget(undefined);
    setNavOpen(false);
    setCompactHome(false);
    setEditor(undefined);
  }

  function openBotChat(owner: Bot) {
    const existing = workspace.threads.find(item => item.botId === owner.id && item.id === workspace.selectedThreads[owner.id])
      ?? workspace.threads.find(item => item.botId === owner.id && item.title === "Home Chat")
      ?? workspace.threads.find(item => item.botId === owner.id);
    if (existing) selectThread(existing.id);
    else addThread(owner);
    setCompactHome(false);
  }

  function askController() {
    const manager = workspace.bots.find(item => item.id === controllerBotId);
    if (manager) openBotChat(manager);
  }

  function newGoal() {
    if (showingOmp) {
      setEditor(undefined);
      window.dispatchEvent(new Event("ryoni:new-goal"));
      return;
    }
    const owner = showingChat && thread ? bot : workspace.bots.find(item => item.id === controllerBotId);
    const origin = showingChat && thread ? thread : workspace.threads.find(item => item.botId === owner?.id);
    if (!owner || !origin) { addTask(); return; }
    if (!showingChat) selectThread(origin.id);
    setEditor({ type: "prompt-task", botId: owner.id, source: {
      chat: ryoniChatLink({ kind: "bot", botId: owner.id, id: origin.id }), id: "goal", text: "", goal: true, project: owner.project,
    } });
  }

  function inspectBot(id: string) {
    selectBot(id);
    setActivity("bots");
    if (wide) setBotDetailsOpen(true);
    else setCompactHome(true);
  }

  function updateBot(id: string, changes: Partial<Bot>) {
    setWorkspace(state => ({ ...state, bots: state.bots.map(bot => bot.id === id ? { ...bot, ...changes } : bot) }));
  }

  function saveBot(next: Bot, first = "", start = false, question?: string) {
    const home = { ...newThread(next.id), title: "Home Chat", draft: start ? "" : first };
    setWorkspace(state => ({ ...state, selectedBot: next.id, bots: replaceById(state.bots, next),
      threads: [...state.threads, home], selectedThreads: { ...state.selectedThreads, [next.id]: home.id } }));
    if (editor?.type === "bot" && editor.schedule) {
      const { routine, back } = editor.schedule;
      editRoutine({ ...routine, botId: next.id }, back);
      setNotice(`${next.name} is ready. Review the schedule before saving.`);
      return;
    }
    selectActivity("chats");
    setEditor(undefined);
    setNavOpen(false);
    if (start && first) {
      const sourceChat = ryoniChatLink({ kind: "bot", botId: next.id, id: home.id });
      void call({ op: "task-create", text: first, question, botId: next.id, project: next.project, sourceChat, goal: true }).then(response => {
        if (response?.taskId) return;
        setWorkspace(state => ({ ...state, threads: state.threads.map(row => row.id === home.id && !row.draft ? { ...row, draft: first } : row) }));
        setNotice("Could not start the goal. Check the bot and project, then try again.");
      });
    } else setNotice(first ? "Bot created. Your first draft is ready." : "Bot created");
  }

  async function duplicateBot(bot: Bot) {
    const response = await call({ op: "bot-effective-prompt", botId: bot.id, mode: "chat" });
    const documents = response?.botDocuments;
    if (!documents) { setNotice(response?.botFileError ?? "Could not copy this bot’s documents."); return; }
    saveBot({ ...bot, id: crypto.randomUUID(), name: `${bot.name} copy`, instructions: documents["SOUL.md"],
      permission: bot.id === controllerBotId ? "ask" : bot.permission,
      systemPrompt: documents["SYSTEM.md"], memory: "" });
  }

  function deleteBot(id: string) {
    if (id === controllerBotId) return;
    if (workspace.teams?.some(t => t.members.some(m => m.botId === id)) ||
      workspace.goals?.some(g => ["active", "paused"].includes(g.status) && g.members.some(m => m.botId === id))) {
      setNotice("Remove the worker from its teams and finish open goals before deleting it.");
      return;
    }
    setWorkspace(state => {
      const bots = state.bots.filter(item => item.id !== id);
      const { [id]: _removed, ...selectedThreads } = state.selectedThreads;
      return {
        ...state, bots, selectedBot: bots[0]?.id ?? "", selectedThreads,
        threads: state.threads.filter(item => item.botId !== id), tasks: state.tasks.filter(item => item.botId !== id),
        routines: state.routines.filter(item => item.botId !== id), runs: state.runs.filter(item => item.botId !== id),
        approvals: state.approvals.filter(item => item.botId !== id),
      };
    });
    setActivity("bots");
    setEditor(undefined);
    setNotice("Bot removed");
  }

  async function sendMessage(text: string, mentions: ComposerMentionRef[], images: OmpImage[], goal: boolean) {
    if (!bot || !thread || active.includes(thread.id) || pendingSends.current.has(thread.id)) return false;
    setNotice("");
    pendingSends.current.add(thread.id);
    setSending([...pendingSends.current]);
    try {
      if (goal) {
        const sourceChat = ryoniChatLink({ kind: "bot", botId: bot.id, id: thread.id });
        const started = await call({ op: "task-create", text, sourceChat, goal,
          botId: bot.id === controllerBotId ? undefined : bot.id, project: bot.project });
        if (!started?.taskId) setNotice("Could not start the goal. Your draft is still here.");
        return !!started?.taskId;
      }
      const next = await call({ op: "send", botId: bot.id, threadId: thread.id, text, files: thread.files, images, mentions });
      if (!next || next.botTurnBusy) return false;
      setTarget(undefined);
      return next.messageId ?? true;
    } finally {
      pendingSends.current.delete(thread.id);
      setSending([...pendingSends.current]);
    }
  }

  async function runBotWork(request: Extract<EngineRequest, { op: "run" | "automation-run" }>) {
    const next = await call(request);
    if (next?.botTurnBusy) {
      setNotice(next.botTurnBusy === "automation" ? "This automation is already running." : "This conversation is waiting for a reply. Run the task when it finishes.");
      return;
    }
    if (!next?.threadId) return;
    selectThread(next.threadId, next.messageId, next.workspace.threads);
  }

  /** Runs in the background. The board, inbox and notifications follow it. */
  async function startTask(task: Task, note?: string) {
    const next = await call({ op: "run", taskId: task.id, note });
    if (next?.botTurnBusy) setNotice("This task’s conversation is busy. Try again when the reply finishes.");
    return !!next && !next.botTurnBusy;
  }
  function changeTask(id: string, update: Partial<Task>) {
    setWorkspace(state => ({ ...state, tasks: state.tasks.map(task => task.id === id ? { ...task, ...update } : task) }));
  }
  function addTask() {
    setBoardTask("");
    selectActivity("tasks");
  }
  function pauseBot(profile: Bot) {
    setWorkspace(state => ({ ...state, bots: state.bots.map(item => item.id === profile.id ? { ...item, paused: !profile.paused || undefined } : item) }));
    setNotice(profile.paused ? `${profile.name} is back at work` : `${profile.name} is paused`);
  }
  const runAutomation = (routine: Routine) => runBotWork({ op: "automation-run", id: routine.id });

  async function changeTimer(botId: string, active: boolean) {
    if (timerPending) return;
    setTimerPending(true);
    try {
      const response = await call({ op: "bot-timer-toggle", botId, active });
      if (response) {
        setTimers(old => ({ ...old, [botId]: response.botTimer }));
        setNotice(active ? "System timer resumed" : "System timer paused");
      }
    } finally { setTimerPending(false); }
  }

  function openTask(task: Task) {
    if (!task.flow && !task.assignment) { setEditor({ type: "task", task }); return; }
    setEditor(undefined);
    selectActivity("tasks");
    setBoardTask(task.id);
  }

  function openGoal(id?: string) {
    setEditor(undefined);
    setGoalView(id ? { kind: "goal", id } : { kind: "new" });
    selectActivity("goals");
  }

  function editRoutine(routine: Routine, back?: BotEditor) {
    if (routine.goalId) { openGoal(routine.goalId); return; }
    if (!routine.botId || routine.botId === controllerBotId) {
      const unassigned = { ...routine, botId: "", taskId: "" };
      if (!workspace.bots.some(item => item.id !== controllerBotId)) {
        startBot("", { routine: unassigned, back });
        return;
      }
      setEditor({ type: "routine", routine: unassigned, chooseBot: true, back });
      return;
    }
    setEditor({ type: "routine", routine, back });
  }

  function addRoutine(date?: Date, botId = bot?.id, back?: BotEditor) {
    if (!botId) return;
    const routine = { ...newRoutine(botId), startsOn: dayKey(date ?? new Date()) };
    editRoutine(date ? { ...routine, cadence: "Weekly", day: weekday(date) } : routine, back);
  }

  function addCalendarRoutine(date: Date, time = "09:00") {
    const owner = scheduleScope === controllerBotId ? "" : scheduleScope;
    const routine = { ...newRoutine(owner), cadence: "Weekly" as const, day: weekday(date), startsOn: dayKey(date), time };
    editRoutine(routine);
  }

  function filterSchedule(botId: string) {
    setScheduleBot(botId);
    if (botId) selectBot(botId);
    setCompactHome(false);
  }

  function scheduleTask(task: Task) {
    editRoutine(workspace.routines.find(routine => routine.taskId === task.id)
      ?? { ...newRoutine(task.botId, task.id), startsOn: dayKey(new Date()) });
  }

  async function saveRoutine(routine: Routine, title?: string, prompt?: string) {
    const response = await call({ op: "automation-save", automation: routine, title, prompt });
    if (!response?.automationId) return false;
    selectBot(routine.botId);
    setScheduleBot(current => current ? routine.botId : "");
    setEditor(editor?.type === "routine" ? editor.back : undefined);
    setNotice("Automation saved");
    return true;
  }

  function createTaskFrom(message: Message) {
    if (!message.text || !thread || !bot) return;
    const chat = ryoniChatLink({ kind: "bot", botId: bot.id, id: thread.id });
    setEditor({ type: "prompt-task", botId: bot.id, source: { chat, id: message.id, text: message.text } });
  }

  function openRun(run: Run) {
    const assignment = workspace.tasks.find(t => t.id === run.taskId)?.assignment;
    if (assignment) { openGoal(assignment.goalId); return; }
    selectThread(run.threadId, run.id);
  }

  function closeEditor() {
    setEditor(editor?.type === "routine" ? editor.back : editor?.type === "bot" ? editor.schedule?.back : undefined);
    if (editor?.type === "settings" && credentialsChanged) {
      setCredentialsChanged(false);
      if (showingOmp && ompChat) void call({ op: "omp-connect", chatId: ompChat, refresh: true });
    }
  }
  const startBot = (firstDraft?: string, schedule?: BotEditor["schedule"]) => setEditor({ type: "bot", firstDraft, schedule, bot: { ...newBot(), character: nextCharacters(workspace.bots)[0] } });
  const createBot = () => startBot();
  const search = () => { setNavOpen(false); setEditor({ type: "search" }); };
  const chooseChat = () => setEditor({ type: "choose-chat" });
  const discuss = (reply: string, sourceChat: string, project?: string, exclude?: string) =>
    setEditor({ type: "choose-chat", reply, sourceChat, project, exclude });

  function selectActivity(next: Activity) {
    setFile(undefined);
    if (next !== activity) setPreviousActivity(activity);
    if (next === "tasks") setBoardGoal("");
    setActivity(next);
    setTarget(undefined);
    setCompactHome(false);
    setNavOpen(matchMedia("(max-width: 760px)").matches && next === "chats" && next === activity && !navOpen);
  }

  const returnTo = previousActivity !== activity ? previousActivity : activity === "chats" ? "bots" : "chat";
  const back = <Button size="icon-sm" variant="ghost-muted" aria-label="Back" title="Back"
    onClick={() => selectActivity(returnTo)}><ArrowLeftIcon /></Button>;

  function toggleHome() {
    if (wide && showingWork) setWorkHome(value => !value);
    else if (wide && showingBots) setBotDetailsOpen(value => !value);
    else if (inlineHome) setDesktopHome(value => !value);
    else setCompactHome(value => !value);
  }

  const onApproved = (approval: ConversationApproval) => { if (approval.action === "ryoport-view") setApprovedGuestView(approval); };
  // A conversation asks its own questions above its composer. Everything else waits in the Inbox, never as a card over another chat.
  const askedHere = showingChat ? conversationApprovals.filter(item => item.origin.kind === "bot" && item.origin.id === thread?.id)
    : activity === "tasks" || showingBots ? conversationApprovals.filter(item => showingBots && item.origin.kind === "bot" || workspace.tasks.some(task => task.running?.threadId === item.origin.id))
    : showingOmp ? conversationApprovals.filter(item => item.origin.kind === "project" && item.origin.id === ompChat) : [];
  const waitingChats = useWaitingChats(call);
  const waiting = inboxItems(workspace, conversationApprovals, waitingChats).length;
  const openBotThread = (id: string, message?: string) => {
    setEditor(undefined);
    setCompactHome(false);
    selectThread(id, message);
  };
  const openBotFile = (botId: string, path: string) => { setCompactHome(false); setFile({ botId, path }); };
  const home = bot && (
    <BotHome key={bot.id} bot={bot} inherited={workspace.preferences.sharedModel} call={call} threads={workspace.threads} openThread={openBotThread} openChats={() => openBotChat(bot)} view={activity} runs={runs} togglePause={() => pauseBot(bot)} tasks={tasks} routines={routines}
      workspaceConnectors={() => setEditor({ type: "settings", section: "connectors" })}
      timer={timer} timerPending={timerPending} changeTimer={active => void changeTimer(bot.id, active)}
      addAutomation={() => { setCompactHome(false); addRoutine(); }}
      configure={initialTab => { setCompactHome(false); setEditor({ type: "bot", bot, initialTab }); }}
      currentFile={file?.botId === bot.id ? file.path : undefined}
      openFile={path => openBotFile(bot.id, path)}
      openFolder={async () => {
        const result = await call({ op: "bot-home", botId: bot.id });
        if (result?.botHome && !await window.ryoni?.revealWorkspace(result.botHome)) setNotice("Could not open the bot workspace.");
      }}
      openTask={task => { setCompactHome(false); openTask(task); }}
      openRoutine={routine => { setCompactHome(false); editRoutine(routine); }}
      openRun={run => { setCompactHome(false); openRun(run); }} />
  );

  const botNavigation = { workspace, live, working: active, approvals: conversationApprovals, openTask, openMap: () => selectActivity("bots"), thread: showingChat ? thread : undefined, openBot: openBotChat, openThread: selectThread,
    openTeam: (id: string, goalId?: string) => {
      setGoalView(goalId ? { kind: "goal", id: goalId } : { kind: "team", id });
      selectActivity("goals");
    },
    newChat: addThread, discuss, newGoal, openWork: () => { setBoardTask(""); selectActivity("tasks"); },
    openTeams: () => { setGoalView(undefined); selectActivity("goals"); }, createBot, search };
  function openTeamBoard(id = "") {
    selectActivity("tasks");
    setBoardGoal(id);
  }

  if (welcome === "first" && (!host.ready || skipDesktopSetup)) return <main className="empty-workspace" role="status">Opening Ryoni…</main>;
  if (welcome) return <RyokuHost value={host}><Welcome replay={welcome === "replay"} finish={path => {
    showIntro(null);
    if (path === "skip") return;
    setEditor(undefined);
    if (path === "chat") { selectActivity("chat"); setChatWanted("chat"); }
    else if (path === "bot") createBot();
    else if (path === "controller") askController();
    else setEditor({ type: "settings", section: path });
  }} /></RyokuHost>;

  const doctor = host.status?.shell && !environment && workspace.bots.find(item => item.id === doctorBotId);
  const openedTask = editor?.type === "task" ? workspace.tasks.find(item => item.id === editor.task.id) : undefined;
  const settingsPage = editor?.type === "settings" ? (
    <AppSettings welcome={() => showIntro("replay")} key={editor.visit ?? editor.section} workspace={workspace} close={closeEditor} project={ompProject} initialSection={editor.section}
      openBotNotes={bot => setEditor({ type: "bot", bot, initialTab: "memory" })}
      credentialsChanged={() => setCredentialsChanged(true)} call={call} change={update => setWorkspace(state => ({ ...state, ...update(state) }))} />
  ) : editor?.type === "bot" && !workspace.bots.some(item => item.id === editor.bot.id) ? (
    <NewBotDialog bot={editor.bot} firstDraft={editor.firstDraft} scheduling={!!editor.schedule} roster={workspace.bots} inherited={workspace.preferences.sharedModel} call={call} close={closeEditor} save={saveBot} />
  ) : editor?.type === "bot" ? (
    <BotSettingsPanel key={`${editor.bot.id}/${editor.initialTab ?? ""}`} bot={editor.bot} initialTab={editor.initialTab}
      memoryUse={workspace.bots.find(profile => profile.id === editor.bot.id)?.memoryUse}
      changeMemory={memoryUse => updateBot(editor.bot.id, { memoryUse })}
      close={closeEditor} save={changes => { updateBot(editor.bot.id, changes); closeEditor(); setNotice("Bot settings saved"); }}
      call={call} openThread={openBotThread}
      inherited={workspace.preferences.sharedModel}
      workspaceConnectors={() => setEditor({ type: "settings", section: "connectors" })}
      automations={{ tasks: workspace.tasks.filter(item => item.botId === editor.bot.id), routines: workspace.routines.filter(item => item.botId === editor.bot.id),
        timer: timers[editor.bot.id], pending: timerPending, changeTimer: active => void changeTimer(editor.bot.id, active),
        add: () => addRoutine(undefined, editor.bot.id, { ...editor, initialTab: "automations" }),
        edit: routine => editRoutine(routine, { ...editor, initialTab: "automations" }) }}
      duplicate={() => void duplicateBot(editor.bot)}
      remove={() => deleteBot(editor.bot.id)} />
  ) : null;

  return (
    <RyokuHost value={host}><ReadingContext value={workspace.preferences.reading ?? defaultReading}>
    <SpeechProvider voice={showingChat ? bot?.voice : undefined} scope={`${activity}/${showingChat ? thread?.id : ompChat}/${editor?.type ?? ""}`} notice={setNotice}>
    <PendingNotes approvals={conversationApprovals}>
    <DesktopTasks enabled={!environment}>
    <div className="app-shell" data-chat-size={workspace.preferences.reading?.size} data-chat-activity={workspace.preferences.reading?.activity}>
      {(showingOmp || showingChat) && <button type="button" className="skip-link"
        onClick={() => document.querySelector<HTMLElement>(".composer-group .ProseMirror, .composer-group textarea")?.focus()}>Skip to message box</button>}
      <ActivityRail activity={activity} waiting={waiting} onSelect={next => selectActivity(next === "bots" && bot ? "chats" : next)} environment={environment?.name}
        openEnvironments={() => setEditor({ type: "settings", section: "environments" })}
        openDoctor={doctor ? () => openBotChat(doctor) : undefined}
        onSettings={() => setEditor({ type: "settings" })} />
      {showingChat && <Sidebar actions={botNavigation} expanded={navOpen} onClose={() => toggleSidebar(open => setNavOpen(!!open), false)} onNewThread={chooseChat} />}
      {activity === "dashboard" ? <Suspense fallback={<main className="empty-workspace">Opening dashboard…</main>}><UsageDashboard call={call} workspace={workspace}
        openTask={openTask} openRoutine={editRoutine} navigate={selectActivity} openProwl={() => setEditor({ type: "settings", section: "prowl" })} /></Suspense>
        : activity === "vision" ? <Suspense fallback={<main className="empty-workspace">Opening Oni Vision…</main>}><VisionPage environment={environment?.name}
          settingsOpen={editor?.type === "settings"} openSettings={section => setEditor({ type: "settings", section })} /></Suspense>
        : showingOmp ? <Suspense fallback={<main className="empty-workspace">Opening sessions…</main>}><OmpChatsView key={ompKind} kind={ompKind} call={call} ryoku={host.status?.shell === true} selected={ompChat} select={selectOmpChat} schedule={() => { setScheduleBot(""); selectActivity("routines"); }}
        newChat={chatWanted === ompKind} newChatStarted={chatCreated} linkedChat={linkedChat} clearLinkedChat={setLinkedChat} onProject={setOmpProject} bots={botNavigation} approvedGuestView={approvedGuestView}
        asked={askedHere} onApproved={onApproved} companionCard={<RyokuCompanionCard workspace={workspace} change={setWorkspace} call={call} />}
        waitingForApproval={conversationApprovals.some(item => item.origin.kind === "project" && item.origin.id === ompChat)}
        onSettings={section => setEditor({ type: "settings", section })} /></Suspense>
        : <div className="workspace">
        {bot || showingBots || activity === "routines" || activity === "inbox" ? <>
          <header className="workspace-bar">
              {showingChat && bot ? <div className="workspace-path">
                <Button className="open-nav" aria-label="Open sidebar" title="Open sidebar" aria-keyshortcuts="Control+B" aria-expanded={navOpen} size="icon-sm" variant="ghost-muted" onClick={() => toggleSidebar(open => setNavOpen(!!open), true)}><PanelLeft /></Button>
                {back}
                <BotPortrait character={characterOf(bot)} />
                <span className="workspace-bot" title={bot.name}>{bot.name}</span>
                {runLine && <span className="workspace-run" title={`${runLine.use}. ${runLine.title}`}><span>{runLine.use}</span>{runLine.note && <em>· {runLine.note}</em>}</span>}
                <ChevronRight size={12} aria-hidden="true" />
                <h1 title={thread?.title}>{thread?.title || "New conversation"}</h1>
              </div> : <div className="workspace-path">{showingWork && back}<h1>{showingBots ? "Team map" : activity === "inbox" ? "Inbox" : activity === "tasks" ? "Work history" : activity === "goals" ? "Teams and plans" : "Schedule"}</h1></div>}
              <div className="workspace-actions">
                {showingChat && bot && thread && <ThreadCopyMenu thread={{ kind: "bot", botId: bot.id, id: thread.id }}
                  markdown={() => threadMarkdown(thread.title, bot.name, thread.messages)} />}
                {showingChat && <Button className="open-nav" size="icon" variant="ghost-muted" aria-label="New conversation" onClick={chooseChat}><SquarePen /></Button>}
                {showingBots && <>
                  <Button size="icon-sm" variant="ghost-muted" aria-label="Search workspace"
                    aria-keyshortcuts="Control+K" onClick={search}><Search /></Button>
                </>}
                {showingBots && <Button size="compact" variant="secondary" onClick={() => selectActivity("chats")}>Bot chats</Button>}
                {showingBots && <Button size="compact" variant="secondary" onClick={() => {
                  setGoalView({ kind: "team" }); selectActivity("goals");
                }}>Team chats</Button>}
                {activity === "goals" && <Button size="compact" variant="ghost-muted" onClick={() => selectActivity("tasks")}>Team board</Button>}
                {activity === "goals" && <Button size="compact" onClick={() => openGoal()}><Plus /> New goal</Button>}
                {activity === "tasks" && boardTask && <Button size="compact" variant="outline" onClick={() => addTask()}><Plus /> New task</Button>}
                {bot && showBotHome && <Button variant={homeOpen ? "secondary" : "ghost-muted"} size="sm"
                  aria-label={homeLabel} title={homeLabel} aria-expanded={homeOpen} onClick={toggleHome}><PanelRight className="-scale-x-100" /><span className="home-toggle-label">{homeLabel}</span></Button>}
              </div>
          </header>
          {showingChat && <RyokuCompanionCard workspace={workspace} change={setWorkspace} call={call} />}
          <div className="workspace-body">
            <main className="workspace-content">
              {file && <BotFileViewer key={`${file.botId}/${file.path}`} botId={file.botId} path={file.path} call={call}
                close={() => setFile(undefined)} openFile={switchFile} />}
              <div className="bot-workspace-route" hidden={!!file}>
              {showingBots && <BotCanvas workspace={workspace} active={active} live={live} approvals={conversationApprovals} call={call} timers={timers}
                openTeam={botNavigation.openTeam} openTasks={() => selectActivity("tasks")} made={() => setNotice("Work started. Follow it here or in your inbox.")}
                inspect={inspectBot} configure={profile => setEditor({ type: "bot", bot: profile })} pause={pauseBot}
                automate={profile => setEditor({ type: "bot", bot: profile, initialTab: "automations" })}
                chat={openBotChat} openThread={openBotThread} askController={() => askController()} createWorker={createBot} openTask={openTask} />}
              {showingChat && bot && <Conversation bot={bot} onDockChange={setPanelDocked} inherited={workspace.preferences.sharedModel} thread={thread} tasks={workspace.tasks} taskLive={live} taskApprovals={conversationApprovals} target={target}
                  learned={thread && botLearned?.[thread.id]} threads={workspace.threads} openBotFile={openBotFile}
                  roster={workspace.bots} openWorker={openBotChat} notice={setNotice} configureWorker={(profile, initialTab = "access") => setEditor({ type: "bot", bot: profile, initialTab })}
                  visualBrowser={workspace.preferences.visualBrowser} approvedGuestView={approvedGuestView}
                  busy={!!thread && active.includes(thread.id)} sending={!!thread && sending.includes(thread.id)}
                  approvals={askedHere} onApproved={onApproved}
                  helperSettings={() => setEditor({ type: "settings", section: "oni-helper" })}
                  voiceSettings={() => setEditor({ type: "settings", section: "voice" })}
                  onNew={chooseChat} onNewHere={() => addThread(bot)} createBot={createBot} newGoal={newGoal} discuss={thread ? text => discuss(text, ryoniChatLink({ kind: "bot", botId: bot.id, id: thread.id }), undefined, bot.id) : undefined}
                  resume={bot.paused ? () => pauseBot(bot) : undefined} doctor={doctor ? () => openBotChat(doctor) : undefined}
                  onFiles={files => changeThread(value => ({ ...value, files }))}
                  onSend={sendMessage} onCreateTask={createTaskFrom}
                  bookmark={message => {
                    const bookmarked = !message.bookmarked;
                    setWorkspace(state => ({ ...state, threads: state.threads.map(item => item.id === thread?.id && item.botId === bot.id
                      ? { ...item, messages: item.messages.map(row => row.id === message.id ? { ...row, bookmarked } : row) } : item) }));
                    setNotice(bookmarked ? `Saved in ${bot.name}’s Library` : "Bookmark removed");
                  }}
                  schedulePrompt={prompt => setEditor({ type: "routine", routine: { ...newRoutine(bot.id), startsOn: dayKey(new Date()) }, prompt })}
                  onTask={openTask} onRun={task => void startTask(task)} onSchedule={scheduleTask}
                  key={bot.id} call={call} settingsOpen={editor?.type === "settings"}
                  providers={() => setEditor({ type: "settings", section: "providers" })}
                  privacy={() => setEditor({ type: "settings", section: "general#privacy-access" })}
                  dismissMoved={() => updateBot(bot.id, dismissedMove(bot))}
                  onModel={model => setWorkspace(state => ({ ...state, bots: state.bots.map(profile =>
                    profile.id === bot.id ? { ...profile, harness: model?.harness === "omp" ? undefined : model?.harness, provider: model?.provider ?? "auto", model: model?.id ?? "", thinkingLevel: model?.thinkingLevel } : profile) }))} />}
              {activity === "inbox" && <Inbox workspace={workspace} active={active} approvals={conversationApprovals} chats={waitingChats} call={call} approved={onApproved}
                openTask={openTask} openGoal={openGoal} openThread={selectThread} start={task => void startTask(task)} finish={task => { if (task.flow) void call({ op: "task-seen", taskId: task.id }); else changeTask(task.id, { status: "done" }); }}
                dismiss={run => setWorkspace(state => ({ ...state, runs: state.runs.map(item => item.id === run.id ? { ...item, seen: true } : item) }))} />}
              {activity === "goals" && <Goals workspace={workspace} call={call} view={goalView} select={setGoalView}
                board={openTeamBoard} openWorker={openBotChat} />}
              {activity === "tasks" && <TaskBoard workspace={workspace} live={live} approvals={conversationApprovals} call={call} scope={boardGoal} setScope={setBoardGoal}
                selected={boardTask} select={setBoardTask} openTask={openTask} openThread={id => selectThread(id)} openGoal={openGoal} approved={onApproved}
                remove={task => setConfirm({ title: ["Delete this task", lostReports([task, ...partsOf(workspace, task.id)])].filter(Boolean).join(" and ") + "?", description: "The bot’s conversation about it stays.", accept: () => {
                  setBoardTask("");
                  void call({ op: "task-delete", taskId: task.id }).then(reply => {
                    if (!reply) return;
                    for (const row of workspace.tasks) {
                      if (row.id === task.id || row.flow?.parentId === task.id) writeRecovery("draft.task-" + row.id, null);
                    }
                  });
                } })} />}
              {activity === "routines" && <RoutineCalendar bots={workspace.bots} botFilter={scheduleScope} filterByBot={filterSchedule}
                tasks={workspace.tasks} routines={workspace.routines} recentRuns={workspace.runs} threads={workspace.threads} timers={timers} timerPending={timerPending}
                actions={{
                  add: addCalendarRoutine,
                  edit: entry => entry.routine ? editRoutine(entry.routine) : setEditor({ type: "bot", bot: entry.bot, initialTab: "automations" }),
                  toggle: (entry, active) => {
                    if (entry.routine) void call({ op: "automation-toggle", id: entry.routine.id, paused: !active });
                    else void changeTimer(entry.bot.id, active);
                  },
                  run: entry => { if (entry.routine) void runAutomation(entry.routine); },
                  openRun,
                }} />}
              </div>
            </main>
            {home && inlineHome && homeOpen && <aside className="home-pane" aria-label={homeLabel}>{home}</aside>}
          </div>
        </> : <main className="empty-workspace"><Button onClick={createBot}><Plus /> New bot</Button></main>}
      </div>}
      {!inlineHome && compactHome && showBotHome && home &&
        <Overlay title={homeLabel} open close={() => setCompactHome(false)} side>{home}</Overlay>}
      {settingsPage}
      <RemoteFolderPicker />
      <ContextDragGhost />
      <RecentChats />
      <div role="status" aria-live="polite" className="status-announcement">{(error || notice) && <div>{error || notice}</div>}
        {startNotice && <div className="start-notice"><span>{startNoticeText(startNotice, !!environment)}</span>
          {startNotice !== "unavailable" && <Button size="xs" variant="outline" onClick={() => void call({ op: "start-at-sign-in", on: startNotice === "off" })}>{startNotice === "on" ? "Undo" : "Start at sign-in"}</Button>}
          <Button size="icon-xs" variant="ghost-muted" aria-label="Dismiss" onClick={() => void call({ op: "start-at-sign-in" })}><X /></Button></div>}
      </div>
      {editor?.type === "search" && <SearchWorkspace workspace={workspace} call={call} close={closeEditor} selectBot={inspectBot} selectThread={selectThread}
        selectChat={id => window.dispatchEvent(new CustomEvent("ryoni:open-thread", { detail: { kind: "omp", id } }))}
        newChat={() => { selectActivity("chat"); setChatWanted("chat"); }} newCodeChat={() => { selectActivity("code"); setChatWanted("code"); }} newBotChat={chooseChat} newBot={createBot} newGoal={newGoal}
        newTask={() => addTask()}
        go={selectActivity} settings={section => setEditor({ type: "settings", section })} />}
      {editor?.type === "prompt-task" && <TaskComposer key={editor.source.id} workspace={workspace} call={call} focus
        botId={editor.botId} source={{ ...editor.source, close: closeEditor }}
        made={() => setEditor(current => current === editor ? undefined : current)} />}
      {editor?.type === "choose-chat" && <ChooseChatBot bots={host.status?.shell === false ? workspace.bots.filter(row => row.id !== doctorBotId) : workspace.bots} exclude={editor.exclude} reply={editor.reply}
        close={closeEditor} choose={addThread} create={startBot} project={editor.project}
        assign={editor.sourceChat ? async (owner, text, project) => {
          const result = await call({ op: "task-create", text, botId: owner.id, project, sourceChat: editor.sourceChat });
          if (!result?.taskId) return false;
          setEditor(current => current === editor ? undefined : current);
          return true;
        } : undefined} />}
      {openedTask && <TaskDetail key={openedTask.id} workspace={workspace} task={openedTask} close={closeEditor} change={update => changeTask(openedTask.id, update)}
        start={note => startTask(openedTask, note)} stop={threadId => void call({ op: "bot-cancel", threadId })} schedule={() => scheduleTask(openedTask)} openThread={selectThread}
        resume={(() => { const held = workspace.bots.find(item => item.id === openedTask.botId && item.paused); return held ? () => pauseBot(held) : undefined; })()}
        remove={() => setConfirm({ title: "Delete this task?", description: "Its linked routines will also be removed.", accept: () => {
          const id = openedTask.id;
          setWorkspace(state => ({ ...state, tasks: state.tasks.filter(item => item.id !== id), routines: state.routines.filter(item => item.taskId !== id) }));
          closeEditor();
        } })} />}
      {editor?.type === "routine" && <RoutineEditor key={editor.routine.id} routine={editor.routine} owners={editor.chooseBot ? workspace.bots.filter(b => b.id !== controllerBotId) : undefined}
        owner={workspace.bots.find(item => item.id === editor.routine.botId)} initialPrompt={editor.prompt}
        tasks={workspace.tasks.filter(task => !task.assignment && !task.flow && task.botId !== controllerBotId && (editor.chooseBot || task.botId === editor.routine.botId) && (task.action || task.detail.trim()))}
        existing={workspace.routines.some(item => item.id === editor.routine.id)} close={closeEditor} save={saveRoutine}
        run={() => runAutomation(editor.routine)}
        resume={(() => { const held = workspace.bots.find(item => item.id === editor.routine.botId && item.paused); return held ? () => pauseBot(held) : undefined; })()}
        remove={() => setConfirm({ title: "Delete this routine?", description: "Its task and past runs stay in the workspace.", accept: () => {
          setWorkspace(state => ({ ...state, routines: state.routines.filter(item => item.id !== editor.routine.id) }));
          closeEditor();
        } })} />}
      {confirm && <Overlay title={confirm.title} description={confirm.description} open close={() => setConfirm(undefined)} footer={
        <><Button variant="outline" onClick={() => setConfirm(undefined)}>Cancel</Button>
          <Button variant="destructive" onClick={() => { confirm.accept(); setConfirm(undefined); }}>Delete</Button></>}>{null}</Overlay>}
    </div></DesktopTasks></PendingNotes></SpeechProvider></ReadingContext></RyokuHost>
  );
}
