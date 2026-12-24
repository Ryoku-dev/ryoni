import { ArrowLeftIcon, ArrowRightIcon, ArrowUpIcon, ChatTeardropTextIcon, CheckIcon, SquareIcon, TrashIcon } from "@phosphor-icons/react";
import { Fragment, useEffect, useMemo, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useRecoverableDraft } from "../chat-recovery";
import { parseRyoniChatLink } from "../chat-links-api";
import type { ConversationApproval } from "../conversation-tools-api";
import type { EngineCall } from "../engine-api";
import { taskHolder, taskLine } from "../lib/task-view";
import { clock } from "../lib/relative-time";
import { useBotLive } from "../lib/use-bot-live";
import { controllerBotId, formatTime, takesTasks, type Task, type Workspace } from "../model";
import type { OmpTranscriptMessage } from "../chat/transcript-api";
import { flowFailed, flowStatus, partsOf, type FlowTask, type TaskFlowRequest, type TaskLive, type TaskNote } from "../task-flow-api";
import { RunFailure } from "./run-failure";
import { BotPortrait, characterOf } from "../ui/bot-portrait";
import { Button } from "../ui/button";
import { ChoiceSelect } from "../ui/choice-select";
import { ConversationApprovalNotice } from "./conversation-approval";
import { ShownContext } from "./shown-media";
import { OmpActivityGroup, OmpAnswerBody, OmpLiveResponse } from "./chat/transcript";
import { PromptText } from "./prompt-actions";

/** Counts up on its own, so a busy list does not redraw every second. */
export function Elapsed({ since }: { since?: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return since ? <time className="task-clock">{clock(now - since)}</time> : null;
}

const says: Partial<Record<TaskNote["kind"], string>> = {
  hired: "hired", assigned: "gave this to", split: "split this into parts", returned: "sent it back", accepted: "checked it", stopped: "Stopped",
};

export function TaskRoom({ workspace: ws, task, live, approvals, call, close, select, openThread, openGoal, approved, remove }: {
  workspace: Workspace; task: Task; live: Record<string, TaskLive>; approvals: ConversationApproval[]; call: EngineCall; close: () => void;
  select: (id: string) => void; openThread: (id: string) => void; openGoal: (id: string) => void; approved: (approval: ConversationApproval) => void; remove: (task: FlowTask) => void;
}) {
  const draft = useRecoverableDraft("task-" + task.id, "");
  const text = draft.value;
  const [pending, setPending] = useState(false);
  const pane = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const flow = task.flow;
  const turn = useBotLive(task.running?.threadId);
  const bot = (id?: string) => ws.bots.find(row => row.id === id);
  const face = (id?: string, working = false) => { const owner = bot(id); return owner && <BotPortrait character={characterOf(owner)} working={working} />; };
  const owner = bot(task.botId), now = live[task.id];
  const parent = ws.tasks.find(row => row.id === flow?.parentId);

  const shownIn = useMemo(() => ({ call, threadId: task.threadId }), [call, task.threadId]);
  useEffect(() => { if (flow?.fresh) void call({ op: "task-seen", taskId: task.id }); }, [call, flow?.fresh, task.id]);
  useLayoutEffect(() => { if (follow.current && pane.current) pane.current.scrollTop = pane.current.scrollHeight; });

  const heading = (children: ReactNode, actions?: ReactNode) => <header className="task-heading">
    <Button className="task-back" size="icon-sm" variant="ghost-muted" aria-label="All tasks" title="All tasks" onClick={close}><ArrowLeftIcon /></Button>
    <div><h2>{task.title}</h2><p>{children}</p></div>
    <div className="task-actions">{actions}</div>
  </header>;

  if (!flow) {
    const job = task.assignment;
    return <section className="task-room" aria-label={task.title}>
      {heading(<>{face(task.botId)}{owner?.name ?? "Former bot"}<span>{taskLine(ws, task, now, approvals)}</span></>,
        job && <Button size="compact" variant="outline" onClick={() => openGoal(job.goalId)}>Open goal <ArrowRightIcon /></Button>)}
      <div className="task-log"><div>
        <OmpAnswerBody text={task.detail} />
        {job?.criteria && <p className="task-note"><b>Right when</b> {job.criteria}</p>}
        {job?.report && <article className="bot-message">{face(task.botId)}<div className="message-body"><div className="message-meta"><strong>{owner?.name}</strong></div><OmpAnswerBody text={job.report} /></div></article>}
        {job?.feedback && <article className="bot-message">{face(controllerBotId)}<div className="message-body"><div className="message-meta"><strong>Controller</strong></div><OmpAnswerBody text={job.feedback} /></div></article>}
      </div></div>
    </section>;
  }

  const act = async (request: TaskFlowRequest) => { setPending(true); const reply = await call(request); setPending(false); return !!reply; };
  const { stage } = flow, parts = partsOf(ws, task.id);
  const busy = stage === "assign" || stage === "work" || stage === "check" || stage === "parts";
  // A split task also answers for its parts, so nobody has to open each one.
  const threads = new Set([task, ...parts].map(row => row.running?.threadId));
  const asked = approvals.filter(row => row.origin.kind === "bot" && threads.has(row.origin.id));
  const failed = flowFailed(flow);
  // Each attempt is a message in the bot's own conversation. The notes say what happened between them.
  const messages = ws.threads.find(thread => thread.id === task.threadId)?.messages.filter(row => row.role !== "user") ?? [];
  const created = flow.log.find(note => note.kind === "created");
  const timeline: ({ at: number; message: OmpTranscriptMessage } | { at: number; note: TaskNote })[] = [
    ...messages.map(message => ({ at: message.at, message })),
    ...flow.log.filter(note => !["created", "started", "reported"].includes(note.kind) && !(note.kind === "asked" && note.botId !== controllerBotId && messages.some(row => row.text.replace(/^\s*QUESTION:\s*/, "") === note.text))
      && !(note.kind === "failed" && messages.some(row => row.failed && row.text === note.text))).map(note => ({ at: note.at, note })),
  ].sort((a, b) => a.at - b.at);

  const spoken = (id: string | undefined, at: number, body: ReactNode, key?: string | number) => <article key={key} className="bot-message">{face(id)}
    <div className="message-body"><div className="message-meta"><strong>{bot(id)?.name ?? "Former bot"}</strong><time dateTime={new Date(at).toISOString()}>{formatTime(at)}</time></div>{body}</div></article>;

  function line(note: TaskNote, key: number) {
    if (note.kind === "answered") return <div key={key} className="user-message"><div className="user-bubble"><PromptText text={note.text ?? ""} /></div></div>;
    if (note.kind === "asked") return spoken(note.botId, note.at, <OmpAnswerBody text={note.text ?? ""} />, key);
    if (note.kind === "resumed") return <p key={key} className="task-note">Resumed</p>;
    if (note.kind === "failed") return <div key={key} className="task-note" data-failed><RunFailure text={note.text} /></div>;
    const mine = !note.botId && note.kind === "accepted" || note.text === "You chose this bot.";
    return <Fragment key={key}>
      <p className="task-note">
        {mine ? note.kind === "assigned" ? <>You gave this to <b>{bot(note.botId)?.name ?? "a former bot"}</b></> : note.text
          : note.kind === "stopped" ? "Stopped"
            : <><b>Controller</b> {says[note.kind]}{(note.kind === "assigned" || note.kind === "hired") && <> <b>{bot(note.botId)?.name ?? "a former bot"}</b></>}{note.text ? `. ${note.text}` : ""}</>}
      </p>
      {note.kind === "split" && <ul className="task-parts">{parts.map(part => <li key={part.id}><button type="button" onClick={() => select(part.id)}>
        {face(part.botId, !!part.running)}<span><strong>{part.title}</strong><small>{bot(part.botId)?.name} · {taskLine(ws, part, live[part.id], approvals)}</small></span>
        {part.running ? <Elapsed since={part.running.at} /> : <small>{flowStatus(part.flow)}</small>}</button></li>)}</ul>}
    </Fragment>;
  }

  const source = flow.sourceChat && parseRyoniChatLink(flow.sourceChat);
  const hint = stage === "ask" ? failed ? "Say what to change, or try again" : `Answer ${bot(flow.log.at(-1)?.botId)?.name ?? "the question"}`
    : stage === "done" ? "Ask for a change" : "Add a note and carry on";
  async function send() {
    if (!text.trim() || pending) return;
    follow.current = true;
    if (await act({ op: "task-answer", taskId: task.id, text })) draft.clear(text);
  }

  return <ShownContext value={shownIn}><section className="task-room" aria-label={task.title}>
    {heading(<>
      {face(taskHolder(task, now))}
      {task.botId === controllerBotId ? "Controller" : <ChoiceSelect compact aria-label="Who does it" disabled={busy || flow.log.at(-1)?.kind === "asked"} value={task.botId} onValueChange={botId => void act({ op: "task-assign", taskId: task.id, botId })}>
        {ws.bots.filter(takesTasks).map(row => <option key={row.id} value={row.id} disabled={row.paused}>{row.name}{row.paused ? " · Paused" : ""}</option>)}</ChoiceSelect>}
      <span>{flowStatus(flow)}</span>
      {parent && <span><button type="button" className="text-link" onClick={() => select(parent.id)}>Part of {parent.title}</button></span>}
      {flow.project && <span title={flow.project}>{flow.project.split("/").at(-1)}</span>}
    </>, <>
      {(stage === "ask" || stage === "held") && <Button size="compact" variant="ghost-muted" disabled={pending} onClick={() => void act({ op: "task-done", taskId: task.id })}><CheckIcon /> Mark done</Button>}
      {source && <Button size="compact" variant="outline" aria-label="Return to source chat" title="Return to source chat"
        onClick={() => window.dispatchEvent(new CustomEvent("ryoni:open-thread", { detail: source }))}><ArrowLeftIcon />Source chat</Button>}
      {task.threadId && <Button size="icon-sm" variant="ghost-muted" aria-label="Open the whole conversation" title="Open the whole conversation" onClick={() => openThread(task.threadId!)}><ChatTeardropTextIcon /></Button>}
      <Button size="icon-sm" variant="ghost-muted" aria-label="Delete task" title="Delete task" onClick={() => remove({ ...task, flow })}><TrashIcon /></Button>
    </>)}
    <div className="task-log" ref={pane} onScroll={event => { const view = event.currentTarget; follow.current = view.scrollHeight - view.scrollTop - view.clientHeight < 44; }}><div>
      <div className="user-message"><div className="user-bubble"><PromptText text={created?.text ?? flow.request} /></div></div>
      {timeline.map((item, index) => "note" in item ? line(item.note, index)
        : item.message.text === "Bot turn stopped." ? null
        : item.message.failed ? <div key={index} className="task-note" data-failed>
            <OmpActivityGroup items={item.message.activity} /><RunFailure text={item.message.text} />
          </div>
          : spoken(task.botId, item.at, <><OmpActivityGroup items={item.message.activity} /><OmpAnswerBody text={item.message.text.replace(/^\s*QUESTION:\s*/, "")} /></>, index))}
      {stage === "done" && !!parts.length && flow.report && spoken(controllerBotId, flow.log.at(-1)?.at ?? 0, <OmpAnswerBody text={flow.report} />)}
      {turn && <OmpLiveResponse output={turn} name={owner?.name} mark={face(task.botId, true)} />}
    </div></div>
    <footer className="task-foot">
      {asked[0] && <ConversationApprovalNotice key={asked[0].id} inline={!parts.length} approval={asked[0]} count={asked.length} call={call} onApproved={approved} />}
      {busy || stage === "ready" ? <div className="task-now" role="status">
        <span>{taskLine(ws, task, now, approvals)}</span>
        <Elapsed since={now?.startedAt ?? task.running?.at} />
        <Button size="compact" variant="outline" disabled={pending} onClick={() => void act({ op: "task-stop", taskId: task.id })}><SquareIcon weight="fill" /> Stop</Button>
      </div> : <form className="task-composer" onSubmit={event => { event.preventDefault(); void send(); }}>
        <textarea rows={1} aria-label={hint} placeholder={hint} value={text} disabled={pending} maxLength={12_000} onChange={event => draft.edit(event.target.value)}
          onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }} />
        {(stage === "held" || failed) && !text.trim() && <Button size="compact" variant="outline" disabled={pending} onClick={() => void act({ op: "task-resume", taskId: task.id })}>{failed ? "Try again" : "Start"}</Button>}
        <Button type="submit" size="icon-sm-pill" aria-label="Send" title="Send" disabled={pending || !text.trim()}><ArrowUpIcon weight="bold" /></Button>
      </form>}
    </footer>
  </section></ShownContext>;
}
