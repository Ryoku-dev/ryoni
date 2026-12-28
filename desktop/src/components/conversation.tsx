import { RememberNote } from "./bot-memory";
import { useVoicePreferences } from "../voice-input";
import { useSpeech } from "./read-aloud";
import { MessageTimeline } from "./message-timeline";
import { ryoniChatLink } from "../chat-links-api";
import { useChatTasks } from "./chat-tasks";
import { RunFailure } from "./run-failure";
import { runMark } from "../lib/bot-runs";
import { githubWatchFor } from "../bot-connectors-api";
import { GitHubWatch } from "./bot-connectors";
import { PromptActions, PromptText, ReplyActions } from "./prompt-actions";
import { useLearnedLines } from "./chat/learned-lines";
import type { LearnedItem } from "../learning-api";
import { isChatMedia, SentChatImages, useChatImages } from "./chat-images";
import { ChatComposerInput, type ComposerInputHandle } from "./chat-composer-input";
import { VoiceComposerControl, type VoiceSubmitHandle } from "./voice-composer-control";
import { ChatAccessMenu, type ChatAccessChoice } from "./chat-access-menu";
import type { OmpImage } from "../chat-images-api";
import { emberFirstModel, emberFirstWords, useEmberFirst } from "./chat/use-ember-first";
import { OfferRyoniAuto, useResolvedBotModel } from "./model-fields";
import { BotMovedNotice } from "./bot-moved-notice";
import type { VisualBrowserPreferences } from "../visual-browser-api";
import type { EngineCall } from "../engine-api";
import type { ComposerMentionRef } from "../composer-mentions-api";
import type { OmpModelRow } from "../chat/chat-api";
import type { OmpTranscriptMessage } from "../chat/transcript-api";
import { SentReferences, useComposerMentions } from "./composer-mentions";
import { fileDrop, pastedFiles } from "../lib/context-drag";
import { ModelPicker } from "./chat/model-picker";
import { botCommand, matchBotCommands, OmpCommands } from "./chat/commands";
import { threadMarkdown } from "../chat/thread-state";
import { ShownContext } from "./shown-media";
import { OmpActivityGroup, OmpAnswerBody, OmpLiveResponse, WorkedFor } from "./chat/transcript";
import { citedSources } from "../lib/answer-sources";
import { blockedBrowser, browserSummaryRows, splitWork } from "../lib/turn-fold";
import { AnswerSelection, FindInChat, withQuote } from "./chat-reading";
import { composerShortcuts, ShortcutList } from "./shortcut-list";
import { Overlay } from "../ui/overlay";
import { DraftWarning, useComposerComfort } from "./composer-comfort";
import { useRecentChat } from "./recent-chats";
import { useRecoverableDraft } from "../chat-recovery";
import { LiveTurnStatus } from "./live-turn-status";
import { ConversationApprovalNotice } from "./conversation-approval";
import { useExit } from "../lib/use-exit";
import { panelKinds, RightPanel, useRightPanel, type PanelChoice } from "./right-panel";
import { agentBrowserTab, useVisualAutoOpen, VisualSurface } from "./visual-workspace";
import { useRyokuHost } from "../integrations/ryoku/use-ryoku-native";
import { panelTab, type PanelKind } from "../lib/panel-state";
import { FilesPanel } from "./files-panel";
import type { ConversationApproval } from "../conversation-tools-api";
import { useBotLive } from "../lib/use-bot-live";
import {
  ArrowDownIcon as ArrowDown, ArrowUpIcon as ArrowUp, BookmarkSimpleIcon, BrainIcon, BrowserIcon, ChatTeardropTextIcon, CalendarDotsIcon as CalendarClock,
  CheckCircleIcon as CheckCircle2, WarningCircleIcon as CircleAlert, InfoIcon,
  CircleNotchIcon, SidebarSimpleIcon, FileTextIcon as FileText, ListPlusIcon as ListPlus, PaperclipIcon as Paperclip, PlayIcon as Play,
  StethoscopeIcon, HeadphonesIcon, PencilSimpleIcon, PlusIcon as Plus, QueueIcon, SquareIcon, XIcon as X,
} from "@phosphor-icons/react";
import { Fragment, lazy, Suspense, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { modelLabel } from "../harness/pool-api";
import { freeAsksAnswer, isRyoniDefault } from "../harness/harness-api";
import { botAccess, chatMessageLimit, controllerBotId, doctorBotId, settingsBotId, takesTasks, providerName, formatTime, type Attachment, type Bot, type ModelSelection, type Message, type Task, type Thread } from "../model";
import { doctorSaved, doctorStart } from "../integrations/ryoku/doctor-bot";
import { settingsStart } from "../integrations/ryoku/settings-bot";
import { ControllerAnswer } from "./controller-answer";
import { BotPortrait, characterOf } from "../ui/bot-portrait";
import { RouteLabel } from "../ui/route-label";
import { BotItemStatusIcon } from "../ui/bot-item-icon";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon } from "../ui/input-group";
import "./bot-conversation.css";
import "./chat/composer-queue.css";

const TerminalPanel = lazy(() => import("./terminal-panel"));
const transcriptDate = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
// The pages a saved reply read, once per reply: a new list each draw would redraw every answer on each key.
const pagesOf = new WeakMap<object, ReturnType<typeof citedSources>>();
function readPages(rows?: Parameters<typeof citedSources>[0]) {
  if (!rows?.length) return undefined;
  if (!pagesOf.has(rows)) pagesOf.set(rows, citedSources(rows));
  return pagesOf.get(rows)!.length ? pagesOf.get(rows) : undefined;
}

function TranscriptDate({ at }: { at: number }) {
  return <div className="conversation-date">
    <time dateTime={new Date(at).toISOString()}>{transcriptDate.format(at)}</time><span />
  </div>;
}

interface Props {
  bot: Bot;
  roster: Bot[];
  openWorker: (worker: Bot) => void;
  configureWorker: (worker: Bot, tab?: string) => void;
  notice: (message: string) => void;
  inherited: ModelSelection;
  thread?: Thread;
  /** What this thread taught the bot. */
  learned?: LearnedItem[];
  threads: Thread[];
  openBotFile: (botId: string, path: string) => void;
  tasks: Task[];
  taskApprovals: ConversationApproval[];
  taskLive?: Record<string, import("../task-flow-api").TaskLive>;
  target?: string;
  busy: boolean;
  sending: boolean;
  approvals: ConversationApproval[];
  onDockChange: (docked: boolean) => void;
  onApproved: (approval: ConversationApproval) => void;
  visualBrowser?: VisualBrowserPreferences;
  approvedGuestView?: ConversationApproval;
  onNew: () => void;
  /** A fresh conversation with this bot. */
  onNewHere: () => void;
  createBot: () => void;
  newGoal: () => void;
  /** Lets this bot take work again, for a run that stopped because it was held. */
  resume?: () => void;
  /** Opens the Doctor conversation, for a run whose agent could not start. */
  doctor?: () => void;
  onFiles: (files: Attachment[]) => void;
  onSend: (text: string, mentions: ComposerMentionRef[], images: OmpImage[], goal: boolean) => Promise<boolean | string>;
  onCreateTask: (message: Message) => void;
  bookmark: (message: Message) => void;
  schedulePrompt: (text: string) => void;
  discuss?: (text: string) => void;
  onTask: (task: Task) => void;
  onRun: (task: Task) => void;
  onSchedule: (task: Task) => void;
  call: EngineCall;
  onModel: (model?: OmpModelRow) => void;
  settingsOpen: boolean;
  providers: () => void;
  /** Opens Settings and the part that says what an agent may do. */
  privacy: () => void;
  dismissMoved: () => void;
  voiceSettings?: () => void;
  helperSettings: () => void;
}

function FileChip({ file, remove }: { file: Attachment; remove?: () => void }) {
  const size = file.size < 1024 ? `${file.size} B` : `${Math.ceil(file.size / 1024)} KB`;
  return (
    <span className="file-chip" title={`${file.path ?? file.name} (${size})`}>
      <FileText size={14} /><span>{file.name}</span>
      {remove && <Button variant="ghost-muted" size="icon-micro" onClick={remove} aria-label={`Remove ${file.name}`}><X /></Button>}
    </span>
  );
}

function TaskCard({ task, open, run, schedule }: { task: Task; open: () => void; run: () => void; schedule: () => void }) {
  return (
    <div className="message-task">
      <BotItemStatusIcon status={task.status === "review" ? "needs_you" : task.status} />
      <button className="text-link" onClick={open}>{task.title}</button>
      <div className="row-actions">
        <Button size="icon-xs" variant="ghost-muted" aria-label={`Schedule ${task.title}`} title="Schedule task"
          onClick={schedule}><CalendarClock /></Button>
        <Button size="icon-xs" variant="ghost-muted" aria-label={`Run ${task.title}`} title="Run task" disabled={!!task.running} onClick={run}><Play /></Button>
      </div>
    </div>
  );
}

export function Conversation(props: Props) {
  const [modelOpen, setModelOpen] = useState(false);
  const [shortcuts, setShortcuts] = useState(false);
  const [memory, setMemory] = useState<{ thread?: string; text: string }>();
  const remember = (text: string) => setMemory({ thread: thread?.id, text });
  const [changingAccess, setChangingAccess] = useState(false);
  const { bot, thread, tasks, target } = props;
  const host = useRyokuHost();
  const doctor = bot.id === doctorBotId;
  // The Settings bot holds Settings' tools only, so it has no access to choose, no browser and no tasks.
  const settings = bot.id === settingsBotId, start = doctor ? doctorStart : settings ? settingsStart : undefined;
  // It stays in the list after its owner leaves Ryoku, with the chats they had.
  const away = !!start && host.status?.shell === false;
  // Doctor leads with the check it already has. Reading it is a file read; nothing runs here.
  const [lastCheck, setLastCheck] = useState("");
  useEffect(() => {
    if (!doctor) return;
    let active = true;
    void props.call({ op: "doctor-findings" })
      .then(reply => { if (active) setLastCheck(doctorSaved(reply?.doctorFindings)); }, () => undefined);
    return () => { active = false; };
  }, [doctor, props.call]);
  const showDefault = bot.provider === "auto" || (bot.id === controllerBotId && props.roster.some(worker => worker.provider === "auto"));
  // Ember was turned on from here, so the default is read again
  const [emberTaken, setEmberTaken] = useState(0);
  const inheritedModel = useResolvedBotModel(props.call, props.inherited, undefined, bot.provider === "auto" ? bot.id : undefined, showDefault && !props.settingsOpen, emberTaken);
  const needsModel = bot.provider === "auto" && !inheritedModel.model;
  const noDefault = !props.inherited.model || props.inherited.provider === "auto" || isRyoniDefault(props.inherited.provider, props.inherited.model);
  const ember = useEmberFirst(props.call, needsModel && noDefault && !inheritedModel.loading && !props.settingsOpen);
  /** Before anything goes out: turns Ember on when it stands in. False: send nothing. */
  async function emberOn() {
    if (!ember.offered) return true;
    const said = await ember.take();
    if (said.problem) props.notice(said.problem);
    if (said.on) setEmberTaken(times => times + 1);
    return !!said.on;
  }
  const viewport = useRef<HTMLDivElement>(null);
  const readingThread = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const composer = useRef<ComposerInputHandle>(null);
  const composerForm = useRef<HTMLFormElement>(null);
  const voice = useRef<VoiceSubmitHandle>(null);
  const [dictating, setDictating] = useState(false);
  const followBottom = useRef(true);
  const lastTop = useRef(0);
  const currentThread = useRef("");
  const [atBottom, setAtBottom] = useState(true);
  const messages = thread?.messages;
  const learned = useLearnedLines({ items: props.learned, messages, call: props.call });
  const assignment = thread && tasks.find(item => item.flow && item.threadId === thread.id);
  const watch = thread?.title === "Home Chat" && bot.id !== controllerBotId && githubWatchFor(bot.purpose);
  const last = messages?.at(-1);
  const speech = useSpeech();
  const microphone = useVoicePreferences();
  const [spoken, setSpoken] = useState(false);
  const [awaitingReply, setAwaitingReply] = useState<string>();
  useEffect(() => { setSpoken(false); setAwaitingReply(undefined); }, [thread?.id]);
  useEffect(() => {
    // Match the response reserved by this Send. Other conversations and automations stay silent.
    const reply = awaitingReply && messages?.find(message => message.id === awaitingReply);
    if (!reply) return;
    setAwaitingReply(undefined);
    if (spoken && !dictating && reply.role === "bot" && !reply.run && !reply.failed &&
        !document.querySelector("[data-app-modal]")) speech.read(reply.id, reply.text);
  }, [awaitingReply, messages, speech, spoken, dictating]);
  const live = useBotLive(thread?.id);
  const busy = props.busy || !!live;
  const waiting = live || (busy || props.sending ? {
    busy: true, status: props.sending ? "Sending your message" : "Opening the bot workspace",
  } : undefined);
  const hasLiveOutput = live?.streamParts?.length
    ? live.streamParts.some(part => part.kind === "activity" || (part.kind !== "prompt" && part.text.trim()))
    : !!(live?.stream?.trim() || live?.streamThinking?.trim() || live?.streamActivity?.some(row => row.kind !== "reasoning"));
  const character = characterOf(bot);
  const call = props.call;
  const panel = useRightPanel(thread ? `bot-${thread.id}` : "");
  const { machines } = host;
  useVisualAutoOpen(panel, thread ? `bot-${thread.id}` : "", live?.streamActivity, props.visualBrowser?.openPanel !== false, props.approvedGuestView);
  const [home, setHome] = useState<{ bot: string; path?: string }>();
  const panelOpen = panel.state.open;
  const sidePanel = useExit(!!thread && panelOpen, thread?.id ?? "");
  useEffect(() => {
    if (bot.project || (!panelOpen && !messages?.length) || home?.bot === bot.id) return;
    let mounted = true;
    void call({ op: "bot-home", botId: bot.id }).then(reply => { if (mounted && reply?.botHome) setHome({ bot: bot.id, path: reply.botHome }); });
    return () => { mounted = false; };
  }, [call, bot.id, bot.project, home?.bot, panelOpen, messages?.length]);
  const homePath = bot.project ?? (home?.bot === bot.id ? home.path : undefined);
  const panelChoices: PanelChoice[] = [{ kind: "browser" }, { kind: "terminal", unavailable: homePath ? undefined : "Opening workspace" },
    { kind: "files", unavailable: homePath ? undefined : "Opening workspace" }, { kind: "computer" }, ...(machines ? [{ kind: "machine" } as const] : [])];

  async function openTerminal(replace?: string) {
    const cwd = homePath ?? (await call({ op: "bot-home", botId: bot.id }))?.botHome;
    if (!cwd) return;
    const { terminal } = await call({ op: "terminal-open", cwd, cols: 80, rows: 24 }) ?? {};
    if (!terminal) return;
    if (replace) {
      void call({ op: "terminal-close", terminalId: replace.slice("terminal:".length) });
      panel.replace(replace, panelTab("terminal", terminal.id, panelKinds.terminal.label));
    }
    else panel.show("terminal", { ref: terminal.id });
  }
  function launchPanel(kind: PanelKind) {
    if (kind === "terminal") void openTerminal();
    else panel.show(kind);
  }
  // The same keys as in coding chats. They are also the way out of a terminal, which takes Tab for itself.
  const panelKey = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (!event.ctrlKey || event.shiftKey || document.querySelector('[data-app-modal], [role="dialog"][aria-modal="true"]')) return;
    const key = event.key.toLowerCase();
    if (!event.altKey && key === "/") { event.preventDefault(); setShortcuts(true); return; }
    if (event.altKey ? key !== "b" : key !== "j") return;
    event.preventDefault();
    const tab = panel.state.tabs.find(item => item.kind === "terminal");
    if (panel.state.open && (event.altKey || panel.tab?.kind === "terminal")) { panel.toggle(false); composer.current?.focus(); }
    else if (event.altKey) panel.toggle(true);
    else if (tab) panel.activate(tab.id);
    else launchPanel("terminal");
  });
  useEffect(() => {
    const receive = (event: globalThis.KeyboardEvent) => panelKey(event);
    window.addEventListener("keydown", receive);
    return () => window.removeEventListener("keydown", receive);
  }, []);

  const threadId = thread?.id;
  const persistDraft = useCallback(async (text: string) => !!await call({ op: "draft", botId: bot.id, threadId, text, background: true }), [call, bot.id, threadId]);
  const recoveryKey = threadId ? `bot-${threadId}` : "";
  const draft = useRecoverableDraft(recoveryKey, thread?.draft ?? "", persistDraft);
  const mentions = useComposerMentions({ value: draft.value, change: draft.edit, input: composer,
    scope: { botId: bot.id }, identity: thread?.id ? `${bot.id}/${thread.id}` : bot.id, call: props.call });
  const comfort = useComposerComfort({ identity: recoveryKey, value: draft.value, change: draft.edit, messages, input: composer, call, enabled: !props.sending });
  useRecentChat("bot", thread?.id, thread?.title, bot.name, bot.id);
  const imageDraft = useChatImages(thread?.id ?? "", composer);
  const hasDraft = !!(draft.value.trim() || thread?.files.length || imageDraft.images.length);
  const tooLong = draft.value.length > chatMessageLimit;
  const sendReady = (!needsModel || ember.offered) && !tooLong && !!thread && !busy && !props.sending && !imageDraft.busy && !changingAccess;
  // what the first message to Ember took with it, until its answer comes or fails
  const emberSent = useRef<{ thread: string; id: string; text: string; files: Thread["files"]; media: typeof imageDraft.images; references: typeof mentions.selected }>(undefined);
  useEffect(() => {
    const sent = emberSent.current;
    if (!sent || busy || thread?.id !== sent.thread) return;
    const from = thread.messages.findIndex(message => message.id === sent.id);
    const after = from < 0 ? [] : thread.messages.slice(from + 1);
    const failed = after.some(message => message.role === "event" && message.failed);
    if (!failed && !after.some(message => message.role === "bot" && message.text)) return;
    emberSent.current = undefined;
    if (!failed || draft.value) return;
    draft.edit(sent.text);
    if (sent.files.length) props.onFiles(sent.files);
    if (sent.references.length) mentions.restore(sent.references);
    if (sent.media.length) requestAnimationFrame(() => composer.current?.captureImages()(sent.media));
  }, [busy, thread]);
  const asked = props.approvals[0];
  const browse = useCallback(async (url: string) => {
    if (!threadId) return void window.ryoni?.openDocumentLink(url);
    const reply = await call({ op: "visual-browser-action", scope: `bot-${threadId}`, action: "new", url });
    if (reply?.visualBrowser) panel.show("browser");
  }, [call, panel.show, threadId]);
  const [fileTarget, setFileTarget] = useState<{ thread?: string; path: string; line?: number; at: number }>();
  const shownIn = useMemo(() => ({ call, threadId, browse, showPanel: panel.show,
    project: homePath ? { cwd: homePath, open: (path: string, line?: number) => {
      setFileTarget({ thread: threadId, path, line, at: Date.now() });
      panel.show("files");
    } } : undefined,
  }), [call, threadId, browse, panel.show, homePath]);
  const goalCommand = /^\/goal(?:\s+([\s\S]+))?$/i.exec(draft.value.trim());
  // Escape shuts the command menu for the words typed so far, and the next letter opens it again.
  const [commandsShut, setCommandsShut] = useState<string>();
  const [commandCursor, setCommandCursor] = useState(0);
  const commands = props.sending || draft.value === commandsShut ? [] : matchBotCommands(draft.value);
  const commandAt = Math.min(commandCursor, commands.length - 1);
  const canQueue = !goalCommand && !tooLong && !!thread && busy && !!draft.value.trim() && !imageDraft.images.length && !thread.files.length && !mentions.selected.length;
  const queue = (action: "add" | "remove" | "send", fields: { id?: string; text?: string } = {}) => thread && call({ op: "bot-queue", botId: bot.id, threadId: thread.id, action, ...fields });
  // A message with files, pictures or mentions cannot be queued. It waits in the composer and goes when the
  // reply ends. ponytail: kept by this window, so closing it drops the wait and keeps the draft.
  const [held, setHeld] = useState<string>();
  const holdable = busy && !canQueue && !goalCommand && !tooLong && !!thread && hasDraft && !imageDraft.busy && !props.sending;
  const releaseHeld = useEffectEvent(() => {
    const from = held;
    setHeld(undefined);
    if (from === threadId) composerForm.current?.requestSubmit();
  });
  useEffect(() => { if (held && (held !== threadId || !busy)) releaseHeld(); }, [held, threadId, busy]);

  async function changeAccess(permission: ChatAccessChoice) {
    if (!thread || changingAccess) return;
    setChangingAccess(true);
    try { await props.call({ op: "bot-chat-access", botId: bot.id, threadId: thread.id, permission }); }
    finally { setChangingAccess(false); }
  }

  function jump(instant = false) {
    const scroll = viewport.current;
    if (!scroll) return;
    const reduce = document.documentElement.hasAttribute("data-ryoku-reduced-motion") || matchMedia("(prefers-reduced-motion: reduce)").matches;
    scroll.scrollTo({ top: scroll.scrollHeight, behavior: instant || reduce ? "instant" : "smooth" });
  }

  useLayoutEffect(() => {
    if (currentThread.current !== thread?.id) {
      currentThread.current = thread?.id ?? "";
      followBottom.current = true;
    }
    const item = target ? document.getElementById(`message-${target}`) : null;
    if (item) {
      followBottom.current = false;
      item.scrollIntoView({ block: "center", behavior: "instant" });
    }
  }, [thread?.id, target]);

  useLayoutEffect(() => {
    if (followBottom.current) jump(true);
  }, [thread?.id, last?.id, thread?.files.length, live]);
  useLayoutEffect(() => {
    const pane = viewport.current;
    const content = readingThread.current;
    if (!pane || !content || target) return;
    const resize = new ResizeObserver(() => {
      if (followBottom.current) pane.scrollTop = pane.scrollHeight;
    });
    resize.observe(content);
    resize.observe(pane);
    return () => resize.disconnect();
  }, [target]);

  function attach(incoming: File[]) {
    if (!incoming.length || props.sending) return;
    void imageDraft.add(incoming.filter(isChatMedia));
    const local = !window.ryoni?.currentEnvironment();
    const items = incoming.filter(file => !isChatMedia(file)).map(file => ({
      id: `${file.name}:${file.size}:${file.lastModified}`, name: file.name, size: file.size,
      path: local ? window.ryoni?.filePath(file) || undefined : undefined,
    }));
    const attached = new Map((thread?.files ?? []).map(file => [file.id, file]));
    if (items.length) {
      items.forEach(file => attached.set(file.id, file));
      props.onFiles([...attached.values()]);
    }
  }

  /** Stops the running reply, and takes back a message that was waiting for its end. */
  function stopReply() {
    if (!thread) return;
    setHeld(undefined);
    void props.call({ op: "bot-cancel", threadId: thread.id });
  }

  /** Takes a queued message back into the composer, after anything already typed there. */
  async function editQueued(item: { id: string; text: string }) {
    // ponytail: a message that leaves the queue at this very moment is both sent and put back; check the reply if that is ever seen.
    if (!await queue("remove", { id: item.id })) return;
    draft.edit(draft.value.trim() ? `${draft.value}\n${item.text}` : item.text);
    requestAnimationFrame(() => { composer.current?.focus(); composer.current?.setSelectionRange(Infinity, Infinity); });
  }

  /** Runs a slash command of this conversation. Goal only completes, so its objective can follow. */
  function runCommand(name: string, rest = "") {
    if (name === "goal") {
      draft.edit("/goal ");
      requestAnimationFrame(() => { composer.current?.focus(); composer.current?.setSelectionRange(Infinity, Infinity); });
      return;
    }
    draft.edit("");
    if (name === "new") props.onNewHere();
    else if (name === "model") setModelOpen(true);
    else if (name === "remember") remember(rest);
    else if (name === "hotkeys") setShortcuts(true);
    else if (name === "copy" && thread) void window.ryoni?.copyText(threadMarkdown(thread.title, bot.name, thread.messages))
      .then(copied => props.notice(copied ? "Conversation copied." : "Could not copy the conversation."));
  }

  async function submit(event: { preventDefault: () => void }) {
    event.preventDefault();
    if (replyBox) return;
    const typed = !props.sending && !thread?.files.length && !imageDraft.images.length && !mentions.selected.length ? botCommand(draft.value) : undefined;
    if (typed) { runCommand(typed.name, typed.rest); return; }
    if (goalCommand && busy) { props.notice("Wait for this reply to finish or use New goal."); return; }
    if (canQueue) {
      const text = draft.value;
      if (await queue("add", { text })) draft.clear(text);
      return;
    }
    if (holdable) { setHeld(thread.id); return; }
    if (!sendReady || voice.current?.finalize(() => composerForm.current?.requestSubmit()) || !hasDraft) return;
    followBottom.current = true;
    const outgoing = imageDraft.images;
    speech.stop();
    if (goalCommand && (thread?.files.length || outgoing.length || mentions.selected.length)) {
      props.notice("A goal takes text and a project folder. Remove attachments and mentions or send a regular message.");
      return;
    }
    if (goalCommand && !goalCommand[1]) {
      props.newGoal();
      draft.clear(draft.value);
      return;
    }
    const standsIn = ember.offered;
    if (!await emberOn()) return;
    const kept = standsIn && !goalCommand && thread ? { thread: thread.id, text: draft.value, files: thread.files, media: outgoing, references: mentions.selected } : undefined;
    const sent = await props.onSend(goalCommand?.[1] ?? draft.value, mentions.selected, outgoing, !!goalCommand);
    if (typeof sent === "string") emberSent.current = kept && { ...kept, id: sent };
    if (sent) {
      if (spoken && typeof sent === "string" && currentThread.current === threadId) setAwaitingReply(sent);
      draft.clear(draft.value);
      mentions.clear();
      imageDraft.remove(outgoing.map(image => image.id));
    }
  }

  function appendToDraft(text: string) {
    draft.edit(withQuote(draft.value, text));
    requestAnimationFrame(() => { composer.current?.focus(); composer.current?.setSelectionRange(Infinity, Infinity); });
  }

  function renderMessage(message: OmpTranscriptMessage, asked?: OmpTranscriptMessage) {
    const task = message.taskId ? tasks.find(item => item.id === message.taskId) : message.role === "event" ? assignment : undefined;
    const madeTask = tasks.some(item => item.messageId === message.id);
    if (message.role === "user" && message.source === "connector") return (
      <details className="connector-source" id={`message-${message.id}`}>
        <summary>{thread?.title || "Connector"} · View source</summary>
        <code>{message.text}</code>
      </details>
    );
    if (message.role === "user" && message.source === "agent" && assignment) return (
      <div className="message-event" id={`message-${message.id}`}>
        <span>{assignment.flow?.goal ? "Goal" : "Assignment"} · {assignment.title}</span>
        <Button variant="ghost-muted" size="compact" onClick={() => props.onTask(assignment)}>View task</Button>
      </div>
    );
    // A reply that was stopped did not fail: it gets a quiet line, with no alarm and no Doctor.
    const stopped = message.role === "event" && message.failed && !message.run && message.text.endsWith("Bot turn stopped.");
    const freeAsks = message.role === "event" && message.failed && !message.run ? freeAsksAnswer(message.text) : undefined, quiet = stopped || !!freeAsks;
    if (message.role === "event") return (
      <div id={`message-${message.id}`}>
        {!!message.activity?.length && <div className="message-event-activity"><OmpActivityGroup items={message.activity} /></div>}
        <div className="message-event" data-failed={message.failed && !quiet || undefined} data-stopped={quiet || undefined}>
          {stopped ? <SquareIcon size={14} weight="fill" /> : freeAsks ? <InfoIcon size={14} /> : message.failed ? <CircleAlert size={14} /> : <CheckCircle2 size={14} />}
          {message.failed ? <div>{message.run && <strong>{message.run === "connector" ? "Connector run failed" : message.run === "scheduled" ? "Scheduled run failed" : "Task run failed"}</strong>}
            <RunFailure text={stopped ? message.text.replace(/Bot turn stopped\.$/, "Reply stopped.") : freeAsks ?? message.text} {...(message.id === messages?.at(-1)?.id && !message.run && !freeAsks ? {
              // Only the newest failure of a chat turn gets a way on: an older card, or a timed,
              // connector or task run, would re-send the wrong words or blame a later pause.
              paused: bot.paused, resume: props.resume, doctor: stopped ? undefined : props.doctor,
              retry: asked?.text.trim() && !props.busy ? () => { void props.onSend(asked!.text, [], [], false); } : undefined,
            } : {})} /></div> : <span>{message.text}</span>}
          {task && <Button variant="ghost-muted" size="compact" onClick={() => props.onTask(task)}>View task</Button>}
        </div>
      </div>
    );
    if (message.role === "user") return (
      <div className="user-message" data-prompt-target={target === message.id || undefined} id={`message-${message.id}`}>
        <div className="user-bubble">
          <SentReferences references={message.references} /><SentChatImages images={message.images} />
          {message.text && <PromptText text={message.text} />}
          {!!message.files?.length && <div className="file-row">{message.files.map(file => <FileChip key={file.id} file={file} />)}</div>}
        </div>
        <PromptActions remember={remember} at={message.at} text={message.text} reuse={appendToDraft} reference={thread ? { kind: "bot", botId: bot.id, id: thread.id, prompt: message.id } : undefined}>
          {takesTasks(bot) && message.text && !madeTask && <Button size="icon-micro" variant="ghost-muted"
            aria-label="Create task from message" title="Create task from message" onClick={() => props.onCreateTask(message)}><ListPlus /></Button>}
          {takesTasks(bot) && message.text.trim() && !message.source && !message.preview && <Button size="icon-xs" variant="ghost-muted"
            aria-label="Schedule this prompt" title="Schedule this prompt" onClick={() => props.schedulePrompt(message.text)}><CalendarClock /></Button>}
        </PromptActions>
      </div>
    );
    const worked = asked && message.text ? message.at - asked.at : 0;
    const { work, kept } = splitWork(message.activity);
    const browserRows = browserSummaryRows(kept);
    return (
      <article className="bot-message" id={`message-${message.id}`} data-reply-target={target === message.id || undefined}>
        <BotPortrait character={character} />
        <div className="message-body">
          <div className="message-meta"><strong>{bot.name}</strong><time dateTime={new Date(message.at).toISOString()}>{formatTime(message.at)}</time>
            {message.preview && <small>Example</small>}
            {runMark(message.run, message.routine) && <small>{runMark(message.run, message.routine)}</small>}
            {message.run === "connector" && <small>Connector run</small>}
            {message.model && <small title={providerName(message.model.provider)}><RouteLabel provider={message.model.provider} id={message.model.id} /></small>}
            {message.tool === "storage-review" && <small>Downloads reviewed</small>}
          </div>
          {worked > 0 && (work.length > 0 || browserRows.some(blockedBrowser)) ? <>
            <WorkedFor ms={worked} items={[...work, ...browserRows]}>{work.length ? <OmpActivityGroup items={work} /> : null}</WorkedFor>
            <OmpActivityGroup items={kept} /></>
            : <OmpActivityGroup items={message.activity} />}
          {bot.id === controllerBotId ? <ControllerAnswer text={message.text} workerIds={message.workerIds} roster={props.roster}
            defaultModel={inheritedModel.model ? modelLabel(inheritedModel.model.provider, inheritedModel.model.id) : modelLabel(props.inherited.provider, props.inherited.model)}
            open={props.openWorker} configure={props.configureWorker} /> : message.text && <OmpAnswerBody text={message.text} sources={readPages(message.activity)} />}
          {learned.lines(message.id)}
          {/* ponytail: asks the same words again as a new message. A question with files or pictures is left to the owner. */}
          {message.text && <ReplyActions id={message.id} discuss={props.discuss} remember={remember} text={message.text} quote={appendToDraft}
            retry={message.id === messages?.at(-1)?.id && !message.preview && !props.busy && asked?.text.trim() && !asked.files?.length && !asked.images?.length
              ? () => { void props.onSend(asked.text, [], [], false); } : undefined}>
            {!message.preview && <Button size="icon-xs" variant="ghost-muted" aria-label="Bookmark reply" aria-pressed={!!message.bookmarked}
              title={message.bookmarked ? "Remove bookmark" : "Bookmark in bot library"} onClick={() => props.bookmark(message)}>
              <BookmarkSimpleIcon weight={message.bookmarked ? "fill" : "regular"} />
            </Button>}
          </ReplyActions>}
          {task && <TaskCard task={task} open={() => props.onTask(task)} run={() => props.onRun(task)} schedule={() => props.onSchedule(task)} />}
        </div>
      </article>
    );
  }

  const sourceChat = thread && ryoniChatLink({ kind: "bot", botId: bot.id, id: thread.id });
  const showAssignment = !messages?.length && !waiting && !!sourceChat && tasks.some(task => task.flow?.sourceChat === sourceChat && !task.flow.hiddenFromChat);
  const { assignments, replyBox } = useChatTasks({
    call, sourceChat, tasks, roster: props.roster, inline: showAssignment, approvals: props.taskApprovals,
    threads: props.threads, openBotFile: props.openBotFile,
    live: props.taskLive, open: props.onTask, configure: profile => props.configureWorker(profile, "model"), draft: draft.value, quote: appendToDraft,
    autoReply: !hasDraft && !waiting && !asked && !dictating && !imageDraft.busy,
    returnToChat: () => composer.current?.focus(),
  });
  return (
    <ShownContext value={shownIn}><div className="visual-chat-layout">
    <div className="conversation bot-conversation" data-context-drop={props.sending ? undefined : thread?.id}
      {...fileDrop({ enabled: !!thread && !props.sending, references: () => false, take: (files, data) => { if (!imageDraft.attachUri(data)) attach(files); } })}>
      <div className="bot-transcript-viewport">
      <div ref={viewport} className="conversation-scroll" onScroll={event => {
        const scroll = event.currentTarget;
        // A shown page can grow before the last jump's scroll event arrives. Only scrolling up stops following.
        const near = followBottom.current && scroll.scrollTop >= lastTop.current || scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 44;
        lastTop.current = scroll.scrollTop;
        followBottom.current = near;
        setAtBottom(near);
      }}>
        <div className="reading-thread" ref={readingThread}>
          {messages?.length ? (
            <>
              {messages.map((message, index) => {
                const previous = messages[index - 1];
                const separator = !previous || new Date(previous.at).toDateString() !== new Date(message.at).toDateString();
                // A stopped reply leaves its written words before the line that says so, so that line's request is one further back.
                const request = message.role === "event" && previous?.role === "bot" ? messages[index - 2] : previous;
                return <Fragment key={message.id}>
                  {separator && <TranscriptDate at={message.at} />}
                  {renderMessage(message, request?.role === "user" ? request : undefined)}
                </Fragment>;
              })}
            </>
          ) : showAssignment ? assignments : !waiting && (
            <div className="empty-chat bot-chat-intro">
              <BotPortrait character={character} animate />
              <h2>{bot.id === controllerBotId && bot.name === "Controller" ? "What would you like to get done?" : bot.name}</h2>
              {bot.id === controllerBotId ? <p>Describe an outcome and Ryoni will find the right bot, follow its work and bring the result back here.</p>
                : start ? <p>{away ? start.away : start.line}</p> : bot.purpose && <p>{bot.purpose}</p>}
              {doctor && lastCheck && <p className="doctor-last">{lastCheck}</p>}
              {!thread ? <Button variant="outline" onClick={props.onNew}><Plus /> New conversation</Button> :
                <div className="bot-starter-actions">
                  {doctor && !away && <Button size="sm" variant="outline" disabled={!sendReady} onClick={async () => { if (await emberOn()) void props.onSend(doctorStart.text, [], [], false); }}>
                    <StethoscopeIcon /> {doctorStart.check}</Button>}
                  {!start && (bot.id === controllerBotId ? <Button size="sm" variant="outline" onClick={props.createBot}><Plus /> Create a bot</Button>
                    : <Button size="sm" variant="outline" onClick={() => remember("")}><BrainIcon /> Add a preference</Button>)}
                  {!start && !hasDraft && <Button size="sm" variant="outline" onClick={props.newGoal}><ChatTeardropTextIcon /> Start a goal</Button>}
                  {!start && bot.id !== controllerBotId && <Button size="sm" variant="outline" onClick={() => panel.show("browser")}><BrowserIcon /> Open browser</Button>}
                </div>}
            </div>
          )}
          {watch && <GitHubWatch key={bot.id + watch.target} botId={bot.id} paused={bot.paused} call={call} suggestion={watch} />}
          {waiting && (hasLiveOutput
            ? <OmpLiveResponse output={waiting} name={bot.name} mark={<BotPortrait character={character} working />} />
            : <article className="bot-message bot-reply-pending" aria-label={`${bot.name} is preparing a reply`}>
              <BotPortrait character={character} working />
              <div className="message-body">
                <div className="message-meta"><strong>{bot.name}</strong></div>
                <div className="bot-reply-pending-copy"><span>Preparing a reply</span><i /><i /><i /></div>
              </div>
            </article>)}
        </div>
      </div>
      <FindInChat key={`find-${thread?.id}`} content={readingThread} onJump={() => { followBottom.current = false; }} />
      {shortcuts && <Overlay open close={() => setShortcuts(false)} title="Keyboard shortcuts">
        <ShortcutList rows={[["Search chats, messages, bots and actions", "Ctrl K"], ["Find in this chat", "Ctrl F"], ["Terminal", "Ctrl J"],
          ["Show or hide the side panel", "Ctrl Alt B"], ...composerShortcuts]} />
      </Overlay>}
      {thread && <AnswerSelection key={thread.id} helperSettings={props.helperSettings} scroll={viewport} quote={appendToDraft} remember={remember} discuss={props.discuss} />}
      <MessageTimeline key={thread?.id} content={readingThread} messages={(messages ?? []).filter(message => message.role === "user" && !message.preview && !message.source &&
        !message.text.startsWith("Configured workflow:\n"))} viewport={viewport} jump={() => { followBottom.current = false; }} />
      </div>
      <div className="composer-footer">
        {!showAssignment && assignments}
        {spoken && <div className="spoken-replies">
          <HeadphonesIcon weight="fill" /><span role="status">{speech.active ? "Reading aloud" : dictating ? "Dictating a message"
            : microphone.enabled ? `Replies play aloud · ${microphone.shortcut === "hold" ? "Hold" : "Press"} Ctrl+Shift+D to dictate`
            : "New replies play aloud in this chat"}</span>
          {speech.active && <Button variant="ghost-muted" size="xs" onClick={speech.stop}>Stop reading</Button>}
          <Button size="xs" variant="outline" aria-label="End spoken replies" onClick={() => {
            setSpoken(false); setAwaitingReply(undefined); speech.stop();
          }}>End</Button>
        </div>}
        {!atBottom && <Button className="jump-to-latest" variant="outline" size="compact" title="Jump to latest" onClick={() => jump()}><ArrowDown /><span>Latest</span></Button>}
        {asked ? <ConversationApprovalNotice key={asked.id} inline approval={asked} count={props.approvals.length} call={call} onApproved={props.onApproved} />
          : waiting && <LiveTurnStatus key={thread?.id} output={waiting} />}
        {needsModel && thread && !busy && !props.settingsOpen && <div className="bot-model-start">
          {ember.offered ? <span role="status">{emberFirstWords}</span> : inheritedModel.loading ? <span role="status">Checking available models…</span>
            : <OfferRyoniAuto call={props.call} setup={{ providers: props.providers, models: () => setModelOpen(true) }}
              choose={({ harness, provider, model }) => props.onModel({ harness, provider, id: model })} />}
        </div>}
        <BotMovedNotice bot={bot} dismiss={props.dismissMoved} />
        <form className="composer" ref={composerForm} onSubmit={submit}>
          {replyBox}
          {!!commands.length && !replyBox && <div className="bot-commands"><OmpCommands commands={commands} pick={command => runCommand(command.name)} cursor={commandAt} setCursor={setCommandCursor} /></div>}
          <InputGroup className="composer-group" hidden={!!replyBox} aria-label="Message composer">
            {!!thread?.queued?.length && <ul className="bot-queue" aria-label="Queued messages">{thread.queued.map((item, index) => <li key={item.id}>
              <QueueIcon size={14} /><span title={busy ? "The bot reads this at its next step, or when this reply ends" : undefined}>{item.text}</span>
              {!index && <Button type="button" size="xs" variant="ghost-muted" disabled={needsModel} title={busy ? "Stop this reply and send this now" : undefined} onClick={() => void queue("send")}>Send now</Button>}
              <Button type="button" size="icon-micro" variant="ghost-muted" aria-label="Edit queued message" title="Edit" onClick={() => void editQueued(item)}><PencilSimpleIcon /></Button>
              <Button type="button" size="icon-micro" variant="ghost-muted" aria-label="Remove queued message" title="Remove" onClick={() => void queue("remove", { id: item.id })}><X /></Button>
            </li>)}</ul>}
            {held === threadId && <p className="omp-after-reply" role="status"><span>Sends this message when this reply ends.</span>
              <Button size="xs" type="button" variant="ghost-muted" onClick={() => setHeld(undefined)}>Cancel</Button></p>}
            {mentions.popup}
            {comfort.stashed}
            <DraftWarning text={draft.value} />
            {mentions.chips}
            {imageDraft.busy && <small className="chat-image-preparing" role="status">Preparing attachment…</small>}
            {imageDraft.error && <p className="chat-image-error" role="alert">{imageDraft.error}</p>}
            {imageDraft.images.some(image => image.videoPath) && bot.id !== controllerBotId && (thread?.permission ?? botAccess(bot)) === "read-only" && (
              <small className="chat-image-preparing">The original video is linked. To convert it, choose Ask for approval or Full access.</small>
            )}
            {thread?.files.some(file => !file.path) && <small className="chat-image-error" role="alert">File path unavailable. Reattach the local file or import it into the remote bot’s Files.</small>}
            {!!thread?.files.length && <InputGroupAddon align="block-start" className="file-row draft-files">
              {thread.files.map(file => <FileChip key={file.id} file={file} remove={props.sending ? undefined : () => props.onFiles(thread.files.filter(item => item.id !== file.id))} />)}
            </InputGroupAddon>}
            <ChatComposerInput ref={composer} identity={thread?.id ?? ""} recoveryKey={recoveryKey} value={draft.value} aria={mentions.inputAria}
              placeholder={start ? `${start.ask}…` : busy ? `Message ${bot.name} while it works…` : `Message ${bot.name}…`} label="Message" readOnly={props.sending} onChange={value => { draft.edit(value); setCommandCursor(0); }} onImages={imageDraft.update}
              onFocus={mentions.openFocus} onBlur={mentions.closeFocus} onCaret={mentions.updateCaret} onPaste={(event, selection) => {
                // Copied files and folders attach as a drop of them does. Pictures are left to the image paste.
                const rest = props.sending ? undefined : pastedFiles(event, () => false), others = rest?.filter(file => !isChatMedia(file)) ?? [];
                attach(others);
                if (rest && others.length === rest.length) { event.preventDefault(); return true; }
                return props.sending || imageDraft.paste(event) || mentions.paste(event, selection) || comfort.paste(event);
              }}
              onKeyDown={event => {
                if (mentions.keys(event) || (!commands.length && comfort.keys(event))) return;
                if (commands.length && !event.isComposing) {
                  if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setCommandsShut(draft.value); return; }
                  if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                    event.preventDefault(); setCommandCursor(Math.max(0, Math.min(commands.length - 1, commandAt + (event.key === "ArrowDown" ? 1 : -1)))); return;
                  }
                  if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) { event.preventDefault(); runCommand(commands[commandAt].name); return; }
                }
                // Escape stops the reply, as in a terminal agent. An open menu takes the key first.
                if (event.key === "Escape" && busy && thread && !event.isComposing && !dictating) { event.preventDefault(); stopReply(); return; }
                if (event.key === "Enter" && !event.shiftKey && !event.isComposing) void submit(event);
              }} />
            <InputGroupAddon align="block-end" className="composer-tools">
              <input ref={input} type="file" multiple hidden onChange={event => { attach(Array.from(event.target.files ?? [])); event.target.value = ""; }} />
              <Button variant="ghost-muted" size="icon-sm" aria-label="Attach files" title="Attach files" disabled={props.sending} onClick={() => input.current?.click()}><Paperclip /></Button>
              {thread && <Button type="button" size="icon-sm" variant={panel.state.open && panel.tab?.kind === "browser" ? "secondary" : "ghost-muted"}
                aria-label="Chat browser" title="Chat browser" aria-pressed={panel.state.open && panel.tab?.kind === "browser"}
                onClick={() => panel.state.open && panel.tab?.kind === "browser" ? panel.toggle(false) : panel.show("browser")}><BrowserIcon /></Button>}
              {thread && <Button type="button" size="icon-sm" variant={panel.state.open ? "secondary" : "ghost-muted"} aria-label="Side panel" title="Side panel"
                aria-expanded={panel.state.open} aria-controls="visual-workspace" onClick={() => panel.toggle()}><SidebarSimpleIcon className="-scale-x-100" /></Button>}
              <span className="omp-composer-divider" />
              <ModelPicker call={props.call} forHarness="ryoni" model={bot.provider !== "auto" ? { harness: bot.harness, provider: bot.provider, id: bot.model, name: modelLabel(bot.provider, bot.model) || "Provider default" } : ember.offered ? { ...emberFirstModel, harness: "ryoni" } : inheritedModel.model}
                onPick={async ({ harness, provider, id }) => { props.onModel({ harness, provider, id }); return true; }}
                modelEffort={{ value: bot.thinkingLevel, change: async thinkingLevel => {
                  const model = bot.provider !== "auto" ? { harness: bot.harness, provider: bot.provider, id: bot.model } : inheritedModel.model;
                  if (!model) return false;
                  props.onModel({ harness: model.harness, provider: model.provider, id: model.id, thinkingLevel });
                  return true;
                } }} ryoniProviders={props.providers} open={modelOpen} setOpen={setModelOpen}
                modelLocked={props.sending} afterReply={busy} useDefault={bot.provider === "auto" ? undefined : () => props.onModel()} />
              {!settings && <ChatAccessMenu value={thread?.permission} inherited={botAccess(bot)} manager={bot.id === controllerBotId}
                disabled={!thread || busy || props.sending || changingAccess} configure={() => props.configureWorker(bot)}
                privacy={props.privacy}
                change={permission => void changeAccess(permission)} />}
              <span className="ml-auto" />
              {thread && speech.available && !spoken && !dictating &&
                <Button type="button" size="icon-sm" variant="ghost-muted" aria-label="Speak new replies" title="Read new replies aloud in this chat"
                  onClick={() => setSpoken(true)}><HeadphonesIcon /></Button>}
              <VoiceComposerControl key={threadId ?? bot.id} ref={voice} composer={composer} disabled={!thread || props.sending}
                onActiveChange={setDictating} openSettings={props.voiceSettings} />
              {(canQueue || holdable) && <Button type="submit" size="icon-sm" variant="secondary" aria-label="Queue message" title="Send after this reply"><QueueIcon /></Button>}
              {busy && thread ? <Button type="button" size="icon-sm" aria-label="Stop response" title="Stop response"
                onClick={stopReply}><SquareIcon weight="fill" /></Button>
                : <Button type="submit" size="icon-sm" aria-label={goalCommand ? "Start goal" : "Send"} title={goalCommand ? "Start goal" : props.sending ? "Sending…" : "Send"} disabled={!sendReady || (!hasDraft && !dictating)}>
                  {props.sending ? <CircleNotchIcon className="animate-spin motion-reduce:animate-none" /> : <ArrowUp />}</Button>}
            </InputGroupAddon>
          </InputGroup>
          <div className="composer-context">
            <span>{goalCommand ? "Start a monitored goal in this chat" : holdable && held !== threadId ? "Enter sends this with its attachments when the reply finishes." : mentions.selected.some(ref => ref.kind === "file") ? "Referenced text is included with this message" : ""}</span>
          </div>
        </form>
      </div>
    </div>
    {thread && sidePanel.mounted && <RightPanel key={thread.id} leaving={sidePanel.leaving} still={sidePanel.still} onDockChange={props.onDockChange} panel={panel} waiting={!!asked} choices={panelChoices} launch={launchPanel}
      closed={tab => { if (tab.kind === "terminal" && tab.ref) void call({ op: "terminal-close", terminalId: tab.ref }); }}
      render={(tab, { mini, resizing, active }) => {
        if (tab.kind === "terminal") return <Suspense fallback={null}><TerminalPanel key={tab.ref} call={call} id={tab.ref ?? ""} restart={() => void openTerminal(tab.id)}
          openLink={browse} /></Suspense>;
        if (tab.kind === "files") return homePath && <FilesPanel key={homePath} call={call} cwd={homePath} active={active} target={fileTarget?.thread === thread.id ? fileTarget : undefined}
          mention={path => { composer.current?.captureText()("`" + path + "` "); composer.current?.focus(); }} />;
        if (tab.kind !== "browser" && tab.kind !== "computer" && tab.kind !== "machine") return null;
        return <VisualSurface scope={`bot-${thread.id}`} surface={tab.kind}
          browserLock={bot.id === controllerBotId ? "Controller delegates browsing" : props.visualBrowser?.agent === false ? "Agent access off" : undefined}
          addResult={props.sending ? undefined : appendToDraft} attach={props.sending ? undefined : imageDraft.attach} initialMachine={tab.ref}
          openBrowser={() => panel.show("browser")} close={() => panel.close(tab.id)} userOpened={tab.ref !== agentBrowserTab}
          messages={messages} live={live?.streamActivity} mini={mini} resizing={resizing}
          stopAgent={() => { void call({ op: "bot-cancel", threadId: thread.id }); }} />;
      }} />}
    {learned.dialog}
    {memory && memory.thread === thread?.id && <RememberNote bot={bot} text={memory.text} call={call} close={() => setMemory(undefined)}
      saved={() => { setMemory(undefined); props.notice(`Saved to ${bot.name}’s memory`); }} />}
    </div></ShownContext>
  );
}
