// The layout and actions follow Paperclip's task page, MIT. See licenses/paperclip-MIT.txt.
import { ArrowUpIcon, CalendarDotsIcon, ChatTeardropTextIcon, CheckIcon, PlayIcon, SquareIcon, TrashIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useEffect, useEffectEvent, useState } from "react";
import { ago, clock } from "../lib/relative-time";
import { pausedRunWords } from "../lib/bot-runs";
import { routineLabel, takesTasks, taskStatusLabels, type Task, type TaskStatus, type Workspace } from "../model";
import { BotItemStatusIcon } from "../ui/bot-item-icon";
import { BotPortrait, characterOf } from "../ui/bot-portrait";
import { Button } from "../ui/button";
import { ChoiceSelect } from "../ui/choice-select";
import { Overlay } from "../ui/overlay";
import { Textarea } from "../ui/textarea";
import { OmpAnswerBody } from "./chat/transcript";
import "./task-detail.css";

export function TaskDetail({ workspace, task, close, change, remove, start, stop, schedule, openThread, resume }: {
  workspace: Workspace; task: Task; close: () => void; change: (update: Partial<Task>) => void; remove: () => void;
  start: (note?: string) => Promise<boolean>; stop: (threadId: string) => void; schedule: () => void; openThread: (id: string, message?: string) => void;
  /** Lets this task's bot take work again. */
  resume?: () => void;
}) {
  const [title, setTitle] = useState(task.title);
  const [detail, setDetail] = useState(task.detail);
  const [note, setNote] = useState("");
  const [starting, setStarting] = useState(false);
  const [shown, setShown] = useState("");
  const [now, setNow] = useState(Date.now);
  const owner = workspace.bots.find(bot => bot.id === task.botId);
  const runs = workspace.runs.filter(run => run.taskId === task.id).sort((a, b) => b.at - a.at);
  const run = runs.find(item => item.id === shown) ?? runs[0];
  const result = run && workspace.threads.find(thread => thread.id === run.threadId)?.messages.find(message => message.id === run.id);
  const routine = workspace.routines.find(item => item.taskId === task.id && !item.completed);
  const running = task.running;
  const dirty = title.trim() !== task.title || detail.trim() !== task.detail;
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);

  function save() { if (dirty && title.trim()) change({ title: title.trim(), detail: detail.trim() }); }
  // Another page can take this one's place while a field still has the focus.
  const leave = useEffectEvent(save);
  useEffect(() => () => leave(), []);
  async function begin(text?: string) {
    save();
    setStarting(true);
    if (await start(text)) { setNote(""); setShown(""); }
    setStarting(false);
  }

  return <Overlay open side title={routine ? "Scheduled task" : "Task"} close={() => { save(); close(); }} footer={<>
    <Button variant="ghost-destructive" size="sm" className="mr-auto" onClick={remove}><TrashIcon /> Delete</Button>
    {task.threadId && <Button variant="outline" size="sm" onClick={() => openThread(task.threadId!, run?.threadId === task.threadId ? run.id : task.messageId)}><ChatTeardropTextIcon /> Conversation</Button>}
    {running ? <Button variant="outline" size="sm" onClick={() => stop(running.threadId)}><SquareIcon weight="fill" /> Stop</Button>
      : task.status === "review" ? <Button size="sm" onClick={() => { change({ status: "done" }); close(); }}><CheckIcon /> Mark done</Button>
        : <Button size="sm" disabled={starting || owner?.paused || !title.trim()} onClick={() => void begin()}><PlayIcon weight="fill" /> Run now</Button>}
    {/* A grey button with no reason reads as a broken app, so the pause says itself. */}
    {owner?.paused && !running && task.status !== "review" && <>
      <span className="task-run-note">{pausedRunWords(owner.name)}</span>
      {resume && <Button size="sm" variant="outline" onClick={resume}><PlayIcon weight="fill" /> Resume</Button>}
    </>}
  </>}>
    <div className="task-detail">
      <Textarea unstyled aria-label="Title" className="task-title" rows={1} maxLength={100} value={title} onChange={event => setTitle(event.target.value.replace(/\n/g, " "))} onBlur={save} />
      <dl>
        <dt>Status</dt><dd><BotItemStatusIcon status={task.status === "review" ? "needs_you" : task.status} />
          {running ? <span className="text-live">Running for {clock(now - running.at)}</span>
            : <ChoiceSelect compact aria-label="Status" value={task.status} onValueChange={value => change({ status: value as TaskStatus })}>
              {Object.entries(taskStatusLabels).map(([status, label]) => <option value={status} key={status}>{label}</option>)}</ChoiceSelect>}</dd>
        <dt>Assigned to</dt><dd>{owner && <BotPortrait character={characterOf(owner)} />}
          <ChoiceSelect compact aria-label="Assigned to" disabled={!!running || !!routine} value={task.botId} onValueChange={botId => change({ botId, threadId: undefined, messageId: undefined })}>
            {workspace.bots.filter(bot => takesTasks(bot) || bot.id === task.botId).map(bot => <option value={bot.id} key={bot.id}>{bot.name}</option>)}</ChoiceSelect>
          {owner?.paused && <small>Paused</small>}</dd>
        <dt>Schedule</dt><dd><Button size="compact" variant="ghost-muted" onClick={schedule}><CalendarDotsIcon />{routine ? routine.paused ? `${routineLabel(routine)}, paused` : routineLabel(routine) : "Add a schedule"}</Button></dd>
      </dl>
      <Textarea aria-label="Instructions" className="task-instructions" rows={3} placeholder="What should the bot do? Say what a good result looks like." value={detail}
        onChange={event => setDetail(event.target.value)} onBlur={save} />
      {result && <section aria-label="Result">
        <h3>{run === runs[0] ? "Latest result" : "Result"}<small>{ago(run.at)}</small></h3>
        {run.failed ? <p className="task-failure" role="alert"><WarningCircleIcon size={15} />{result.text}</p> : <div className="task-result"><OmpAnswerBody text={result.text} /></div>}
        {!running && <form className="side-composer" onSubmit={event => { event.preventDefault(); if (note.trim()) void begin(note.trim()); }}>
          <textarea rows={1} aria-label="Send back with a note" placeholder="Ask for changes and run it again" value={note} maxLength={12000} onChange={event => setNote(event.target.value)}
            onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} />
          <Button type="submit" size="icon-sm-pill" aria-label="Send back" title="Send back" disabled={starting || !note.trim() || owner?.paused}><ArrowUpIcon /></Button>
        </form>}
      </section>}
      {runs.length > 0 && <section aria-label="Runs"><h3>Runs<small>{runs.length}</small></h3>
        <ul className="task-runs">{runs.slice(0, 30).map(item => <li key={item.id}><button type="button" aria-pressed={item.id === run?.id} onClick={() => setShown(item.id)}>
          <BotItemStatusIcon status={item.failed ? "canceled" : "done"} className={item.failed ? "task-run-failed" : undefined} />
          <span>{item.failed ? "Failed" : "Finished"}{item.routineId ? " on schedule" : ""}</span><time dateTime={new Date(item.at).toISOString()}>{ago(item.at)}</time></button>
          <Button size="icon-micro" variant="ghost-muted" aria-label="Open this run" title="Open in conversation" onClick={() => openThread(item.threadId, item.id)}><ChatTeardropTextIcon /></Button></li>)}</ul>
      </section>}
    </div>
  </Overlay>;
}
