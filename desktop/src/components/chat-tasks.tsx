import { ArrowClockwiseIcon, ArrowSquareOutIcon, ArrowUpIcon, CaretDownIcon, CheckCircleIcon, PauseIcon, PlayIcon, QuotesIcon, TargetIcon, TrashIcon, XIcon } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { useRecoverableDraft, writeRecovery } from "../chat-recovery";
import { projectCitation } from "../chat/transcript-api";
import { PromptText } from "./prompt-actions";
import type { ConversationApproval } from "../conversation-tools-api";
import type { EngineCall } from "../engine-api";
import { controllerBotId, type Bot, type Task, type Thread } from "../model";
import { flowFailed, flowStatus, isFlow, lostReports, type FlowTask, type TaskFlowRequest, type TaskLive } from "../task-flow-api";
import { RunFailure } from "./run-failure";
import { BotPortrait, characterOf } from "../ui/bot-portrait";
import { Button } from "../ui/button";
import { quoted, quoteLimit } from "./chat-reading";
import { OmpActivityGroup, OmpAnswerBody } from "./chat/transcript";
import { isMarkdownFile } from "./bot-file-browser";
import { DocumentMarkdown } from "./document-markdown";
import { ShownView } from "./shown-media";
import { plain } from "../lib/task-view";
import "./chat-tasks.css";

type Props = {
  inline?: boolean; sourceChat?: string; call: EngineCall; tasks: Task[]; roster: Bot[]; approvals: ConversationApproval[];
  configure?: (bot: Bot) => void;
  threads: Thread[];
  openBotFile?: (botId: string, path: string) => void;
  live?: Record<string, TaskLive>; open: (task: Task) => void; draft: string; quote: (text: string) => void;
};

function cardFor(task: FlowTask, tasks: FlowTask[], approvals: ConversationApproval[]) {
  const parts = tasks.filter(item => item.flow.parentId === task.id);
  const waiting = (item: FlowTask) => !!item.running && approvals.some(row => row.origin.kind === "bot" && row.origin.id === item.running?.threadId);
  const focus = task.flow.stage !== "parts" ? task : parts.find(item => waiting(item) || item.flow.stage === "ask")
    ?? parts.find(item => item.flow.stage === "work") ?? parts.find(item => item.flow.stage !== "done") ?? task;
  const approval = waiting(focus);
  return { task, parts, focus, approval, key: focus.id + ":" + focus.flow.log.at(-1)?.at };
}

/** Keep the message editor mounted with its own draft, selection and undo stack while answering. */
export function useChatTasks(props: Props & { autoReply: boolean; returnToChat: () => void }) {
  const [choice, choose] = useState<{ key: string; open: boolean }>();
  const tasks = props.sourceChat ? props.tasks.filter(isFlow) : [];
  const cards = tasks.filter(task => task.flow.sourceChat === props.sourceChat && !task.flow.hiddenFromChat)
    .map(task => cardFor(task, tasks, props.approvals));
  if (!props.inline) cards.reverse();
  const waiting = cards.filter(row => !row.approval && row.focus.flow.stage === "ask" && (row.focus.flow.question || flowFailed(row.focus.flow)));
  const selected = waiting.find(row => row.key === choice?.key);
  const questions = waiting.filter(row => !flowFailed(row.focus.flow));
  const active = selected ? choice?.open && selected : props.autoReply && questions.length === 1 && questions[0];
  const assignments = !!cards.length && <section className="chat-tasks" data-inline={props.inline || undefined} aria-label="Assigned work">
    {cards.map(card => <TaskCard key={card.task.id} {...props} card={card} replying={active === card}
      reply={() => choose({ key: card.key, open: true })} />)}
  </section>;
  const replyBox = active && <TaskReply key={active.key} task={active.focus} roster={props.roster} call={props.call}
    close={() => { choose({ key: active.key, open: false }); requestAnimationFrame(props.returnToChat); }} />;
  return { assignments, replyBox };
}

function TaskReply({ task, roster, call, close }: Pick<Props, "roster" | "call"> & { task: FlowTask; close: () => void }) {
  const name = roster.find(bot => bot.id === task.botId)?.name ?? "Ryoni";
  const answer = useRecoverableDraft("task-" + task.id, "");
  const [pending, setPending] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const failed = flowFailed(task.flow);
  const text = answer.value;
  async function submit() {
    if (!text.trim() || pending) return;
    setPending(true);
    try {
      if (await call({ op: "task-answer", taskId: task.id, text: text.trim() })) answer.clear(text);
    } finally { setPending(false); }
  }
  useEffect(() => {
    const focused = document.activeElement;
    if (focused === document.body || focused?.closest(".chat-task, .composer")) input.current?.focus();
  }, []);
  return <div className="task-reply-box" role="group" aria-label={`Replying to ${name}`}>
    <div><span>{failed ? "Retry with instructions" : `Replying to ${name}`}</span>
      <Button type="button" variant="ghost-muted" size="icon-xs" aria-label="Return to chat" title="Return to chat" disabled={pending} onClick={close}><XIcon /></Button>
    </div>
    <div><textarea ref={input} rows={1} aria-label="Answer bot" placeholder={failed ? "Add instructions and retry…" : `Answer ${name}…`} value={text} maxLength={12000}
      disabled={pending} onChange={event => answer.edit(event.target.value)}
      onKeyDown={event => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") { event.preventDefault(); close(); }
        if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void submit(); }
      }} />
      <Button type="button" size="icon-sm" disabled={pending || !text.trim()} aria-label="Send answer" title="Send answer" onClick={submit}><ArrowUpIcon weight="bold" /></Button>
    </div>
  </div>;
}

function TaskDialogue({ tasks, roster }: { tasks: FlowTask[]; roster: Bot[] }) {
  const pairs = tasks.flatMap(({ id, flow }) => flow.log.flatMap((note, index) => {
    const question = flow.log[index - 1];
    if (note.kind !== "answered" || !note.text || question?.kind !== "asked" || !question.text) return [];
    return [{ id, at: note.at, bot: roster.find(bot => bot.id === question.botId), question: question.text, answer: note.text }];
  }));
  return pairs.sort((a, b) => a.at - b.at).map(({ id, at, bot, question, answer }) => (
    <div className="chat-task-dialogue" key={id + ":" + at}>
      <div>{bot && <BotPortrait character={characterOf(bot)} />}<strong>{bot?.name ?? "Ryoni"}</strong></div>
      <div className="chat-task-question"><p>{question}</p></div>
      <div className="user-message"><div className="user-bubble"><PromptText text={answer} /></div></div>
    </div>
  ));
}

function ReportPreview({ task, threads, openBotFile, call }: Pick<Props, "threads" | "openBotFile" | "call"> & { task: FlowTask }) {
  const thread = threads.find(item => item.id === task.threadId && item.botId === task.botId);
  const reply = thread?.messages.slice().reverse().find(message =>
    message.role === "bot" && !message.failed && message.text.slice(0, 64_000) === task.flow.report);
  if (!thread || !reply?.activity) return null;
  const shown = reply.activity.filter(row => row.name === "ryoni_show" && row.state === "complete");
  if (!shown.length) return null;
  const previews = shown.filter(row => row.shown);
  if (!openBotFile || task.flow.project) return <OmpActivityGroup items={previews} />;
  if (previews.length) return previews.map(({ id, shown: media }) => media && <ShownView key={id} media={media}
    markdown={body => media.documentPath
      ? <DocumentMarkdown body={body} path={media.documentPath} botId={thread.botId} call={call} openFile={file => openBotFile(thread.botId, file)} />
      : <OmpAnswerBody text={body} />} />);
  // Older native runs lost the preview ID. Offer the current file only if
  // the bot wrote it in this turn and named it in the accepted report.
  const files = reply.activity.filter(row => row.name === "write" && row.state === "complete" && row.summary &&
    isMarkdownFile(row.summary) && projectCitation(row.summary)?.path === row.summary && reply.text.includes(row.summary));
  const path = files.length === 1 && files[0].summary;
  return path ? <Button type="button" size="compact" variant="outline" className="chat-task-file" aria-label={`Open ${path}`}
    title={`Open the current file in this bot’s folder · ${path}`} onClick={() => openBotFile(thread.botId, path)}>
    <ArrowSquareOutIcon /><span>Open {path.split("/").at(-1)}</span>
  </Button> : null;
}

function TaskCard({ inline, card, roster, threads, openBotFile, live, approvals, call, open, configure, draft, quote, reply, replying }: Props & {
  card: ReturnType<typeof cardFor>; reply: () => void; replying: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const [pending, setPending] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const { task, parts, focus, approval } = card;
  const stage = approval ? "ask" : focus.flow.stage;
  const paused = stage === "held";
  const done = stage === "done";
  const failed = flowFailed(focus.flow);
  const bot = roster.find(row => row.id === (failed && focus.flow.log.at(-1)?.botId || focus.botId));
  const report = done && task.flow.report?.trim();
  const excerpt = report && quoted(report);
  const included = !!excerpt && draft.includes(excerpt);
  const progress = live?.[focus.id];
  const question = !approval && stage === "ask" && (focus.flow.question || (failed && "The bot couldn’t finish this step."));
  const status = approval ? "Waiting for approval" : stage === "assign" ? "Finding a bot" :
    stage === "parts" ? "Preparing the report" : stage === "check" ? "Reviewing the result" :
    stage === "ready" && bot?.paused ? "Bot paused" : progress?.step || flowStatus(focus.flow);
  const label = [!inline && bot && bot.id !== controllerBotId && bot.name, status, parts.length > 0 &&
    `${parts.filter(row => row.flow.stage === "done").length}/${parts.length} finished`].filter(Boolean).join(" · ");
  async function submit(request: TaskFlowRequest) {
    if (pending) return;
    setPending(true);
    try {
      return await call(request);
    } finally { setPending(false); }
  }
  // Every card can go. A finished report is taken out of the chat only, so it can still be read in Work history.
  const running = !done && !paused && (approval || stage !== "ask");
  // Deleting a goal takes its parts along, so the reports they finished are named before they go.
  const lost = report ? "" : lostReports([task, ...parts]);
  async function remove() {
    setConfirming(false);
    if (report) { await submit({ op: "task-seen", taskId: task.id, hideFromChat: true }); return; }
    if (await submit({ op: "task-delete", taskId: task.id })) for (const row of [task, ...parts]) writeRecovery("draft.task-" + row.id, null);
  }
  return <>
    {inline && <div className="user-message"><div className="user-bubble omp-goal-prompt">
      <span><TargetIcon size={13} /> {task.flow.goal ? "Goal" : "Assignment"}</span>
      <PromptText text={task.flow.request} />
    </div></div>}
    {inline && <TaskDialogue tasks={[task, ...parts]} roster={roster} />}
    <article className="chat-task" data-stage={stage}>
      <div className="chat-task-head">
        <button type="button" className="chat-task-summary" aria-label={`Open task ${task.title}`} title={`View details · ${task.title}`} onClick={() => open(approval ? focus : task)}>
          {bot && <BotPortrait character={characterOf(bot)} working={stage === "work"} />}
          <span><strong>{inline ? bot?.id && bot.id !== controllerBotId ? bot.name : "Ryoni" : task.title}</strong><small role="status">{done && <CheckCircleIcon weight="fill" />} {label}</small></span>
          <ArrowSquareOutIcon size={14} />
        </button>
        {confirming ? <div className="chat-task-controls" role="group" aria-label="Delete this work">
          <span>{running ? "Stop and delete it" : "Delete it"}{lost && ` and ${lost}`}?</span>
          <Button type="button" size="xs" variant="ghost-muted" autoFocus onClick={() => setConfirming(false)}>Keep</Button>
          <Button type="button" size="xs" variant="destructive-outline" disabled={pending} onClick={() => void remove()}>Delete</Button>
        </div> : <div className="chat-task-controls">
          {approval ? <Button type="button" size="xs" onClick={() => open(focus)}>Review</Button>
            : paused ? <Button type="button" size="xs" variant="outline" disabled={pending}
              onClick={() => void submit({ op: "task-resume", taskId: focus.id })}><PlayIcon />Resume</Button>
            : !done && stage !== "ask" && <Button type="button" size="icon-xs" variant="ghost-muted" aria-label="Pause assignment" title="Pause assignment" disabled={pending}
              onClick={() => void submit({ op: "task-stop", taskId: task.id })}><PauseIcon /></Button>}
          {excerpt && <Button type="button" size="xs" variant="outline" aria-label="Quote task result" disabled={included}
            title={report.length > quoteLimit ? "Add the first 4,000 characters to the draft" : "Add the report to the draft"}
            onClick={() => quote(excerpt)}><QuotesIcon />{included ? "In draft" : report.length > quoteLimit ? "Quote excerpt" : "Quote result"}</Button>}
          <Button type="button" size="icon-xs" variant="ghost-muted" aria-label={report ? `Remove ${task.title} from this chat` : `Delete ${task.title}`} disabled={pending}
            title={report ? "Remove from this chat. The report stays in Work history." : "Delete"} onClick={() => { if (running || lost) setConfirming(true); else void remove(); }}><TrashIcon /></Button>
        </div>}
      </div>
      {report && !inline && <button type="button" className="chat-task-peek" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <span>{expanded ? "Hide report" : plain(report.slice(0, 500)) || "Read report"}</span><CaretDownIcon size={14} />
      </button>}
      {!inline && expanded && <TaskDialogue tasks={[task, ...parts]} roster={roster} />}
      {report && (inline || expanded) && <div className="chat-task-report">
        <ReportPreview task={task} threads={threads} call={call} openBotFile={bot?.project ? undefined : openBotFile} />
        <OmpAnswerBody text={report} />
      </div>}
      {question && <div className="chat-task-question">
        {failed ? <RunFailure text={question} /> : <p>{question}</p>}
        {!replying && (failed ? <div className="chat-task-controls">
          <Button type="button" size="compact" disabled={pending} onClick={() => void submit({ op: "task-resume", taskId: focus.id })}>
            <ArrowClockwiseIcon />Retry
          </Button>
          <Button type="button" size="compact" variant="outline" disabled={pending} onClick={reply}>Add instructions</Button>
          {configure && bot && <Button type="button" size="compact" variant="ghost-muted" disabled={pending} onClick={() => configure(bot)}>Change model</Button>}
        </div> : <Button type="button" size="xs" variant="outline" onClick={reply} aria-label={`Reply to ${bot?.name ?? "Ryoni"}`}>Reply</Button>)}
      </div>}
      {!done && !question && !approval && !!parts.length && <div className="chat-task-parts">
        {parts.map(part => <button type="button" key={part.id} onClick={() => open(part)} title={part.title}>
          {roster.find(bot => bot.id === part.botId)?.name} · {part.running && approvals.some(row => row.origin.id === part.running?.threadId) ? "Approval" : flowStatus(part.flow)}</button>)}
      </div>}
    </article>
  </>;
}
