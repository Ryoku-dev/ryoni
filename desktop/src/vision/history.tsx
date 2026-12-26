import { CaretRightIcon, CursorClickIcon, FlaskIcon, HandPointingIcon, MagnifyingGlassIcon, StackIcon } from "@phosphor-icons/react";
import { useCallback, useEffect, useState } from "react";
import type { VisionMode, VisionRequest, VisionTask } from "../vision-api";
import { CopyControl } from "../components/chat/message-code";
import { said } from "../components/computer-task";
import { Button } from "../ui/button";
import { modeNames, modelName } from "./words";

const modeIcons = { drive: CursorClickIcon, background: StackIcon, guide: HandPointingIcon, dry: FlaskIcon };
const clocks = [["look", "Looking"], ["think", "Thinking"], ["act", "Acting"], ["owner", "Waiting for you"]] as const;
const ended = { done: "", failed: "Failed", cancelled: "Ended" };

function span(ms: number) {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

function TimeSplit({ task }: { task: VisionTask }) {
  const parts = clocks.map(([key, name]) => ({ key, name, ms: task.clocks?.[key] ?? 0 })).filter(part => part.ms >= 500);
  if (!parts.length) return null;
  return <div className="vision-clocks">
    <div aria-hidden="true">{parts.map(part => <i key={part.key} data-clock={part.key} style={{ flexGrow: part.ms }} />)}</div>
    <ul aria-label="Where the time went">{parts.map(part => <li key={part.key} data-clock={part.key}>{part.name} <span>{span(part.ms)}</span></li>)}</ul>
  </div>;
}

export function History({ changed, kept, busy, again }: {
  /** Anything that may have added a task. */
  changed: string;
  /** The owner's setting. */
  kept: boolean;
  busy: boolean;
  again: (goal: string, mode: VisionMode) => void;
}) {
  const [tasks, setTasks] = useState<VisionTask[]>();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState("");
  const [error, setError] = useState("");
  const ask = useCallback(async (request: VisionRequest) => {
    try {
      const reply = await window.ryoni!.engine(request);
      if (reply.visionHistory) setTasks(reply.visionHistory);
      setError("");
      return true;
    } catch (cause) { setError(said(cause, "Could not read your recent tasks.")); return false; }
  }, []);
  useEffect(() => {
    void ask({ op: "vision-history" });
    // A finished task is written a moment after it is announced.
    const later = window.setTimeout(() => void ask({ op: "vision-history" }), 1500);
    return () => window.clearTimeout(later);
  }, [ask, changed]);

  if (!tasks && !error) return null;
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = (tasks ?? []).filter(task => {
    const text = [task.goal, task.reply, ...task.trail].join(" ").toLowerCase();
    return words.every(word => text.includes(word));
  });
  const today = new Date().setHours(0, 0, 0, 0);
  const day = (at: number) => at >= today ? "Today" : at >= new Date(today - 1).setHours(0, 0, 0, 0) ? "Yesterday" : "Earlier";
  const groups = ["Today", "Yesterday", "Earlier"].map(title => ({ title, rows: found.filter(task => day(task.at) === title) })).filter(group => group.rows.length);

  return <section className="vision-history" aria-labelledby="vision-recent">
    <header>
      <h2 id="vision-recent">Recent</h2>
      {(tasks?.length ?? 0) > 6 && <label className="vision-search"><MagnifyingGlassIcon aria-hidden="true" />
        <input type="search" aria-label="Search recent tasks" placeholder="Search" value={query} onChange={event => setQuery(event.target.value)} /></label>}
    </header>
    {error && <p className="desktop-problem" role="alert">{error}<Button size="xs" variant="outline" onClick={() => void ask({ op: "vision-history" })}>Try again</Button></p>}
    {tasks && !tasks.length && <p className="vision-quiet">{kept ? "Tasks you give Oni are listed here." : "History is off. Turn it on in settings to list tasks here."}</p>}
    {!!tasks?.length && !found.length && <p className="vision-quiet" role="status">No task matches “{query.trim()}”.</p>}
    {groups.map(group => <div key={group.title}>
      <h3>{group.title}</h3>
      <ul>{group.rows.map(task => {
        const Icon = modeIcons[task.mode] ?? CursorClickIcon, shown = open === task.id;
        return <li key={task.id}>
          <button type="button" className="vision-row" aria-expanded={shown} onClick={() => setOpen(shown ? "" : task.id)}>
            <CaretRightIcon className="vision-caret" aria-hidden="true" />
            <span className="vision-row-copy"><strong>{task.goal}</strong><small>{task.reply.split("\n").find(line => line.trim()) ?? "No answer"}</small></span>
            <span className="vision-row-meta">
              {ended[task.state] && <em data-state={task.state}>{ended[task.state]}</em>}
              <Icon role="img" aria-label={modeNames[task.mode]} />
              <span>{span(task.ms)}</span>
            </span>
          </button>
          {shown && <div className="vision-row-detail">
            {task.reply && <p className="vision-reply">{task.reply}</p>}
            <TimeSplit task={task} />
            {!!task.trail.length && <ol aria-label="What Oni did">{task.trail.map((step, i) => <li key={i}>{step}</li>)}</ol>}
            <p className="vision-quiet">{[modeNames[task.mode], task.model && modelName(task.model), `${task.steps} ${task.steps === 1 ? "step" : "steps"}`].filter(Boolean).join(", ")}</p>
            <footer>
              <Button size="sm" disabled={busy} onClick={() => again(task.goal, task.mode)}>Do it again</Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => again(task.goal, "dry")}>Show me first</Button>
              <CopyControl value={task.reply || task.goal} className="desktop-copy" label="Copy answer">Copy</CopyControl>
              <Button size="sm" variant="ghost-destructive" onClick={() => void ask({ op: "vision-history-remove", id: task.id }).then(ok => ok && ask({ op: "vision-history" }))}>Delete</Button>
            </footer>
          </div>}
        </li>;
      })}</ul>
    </div>)}
  </section>;
}
