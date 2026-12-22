import { CheckCircleIcon, CircleIcon, CursorClickIcon, DesktopIcon, HandIcon, HandPointingIcon, PlayIcon, SquareIcon } from "@phosphor-icons/react";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { ComputerResult, ComputerTarget, EngineRequest, EngineResponse } from "../engine-api";
import { modelLabel } from "../harness/pool-api";
import { providerName } from "../model";
import { CopyControl } from "./chat/message-code";
import { RyokuSettingsButton } from "./chat/message-link";
import { quoted, quoteLimit } from "./chat-reading";
import { Overlay } from "../ui/overlay";
import { Button } from "../ui/button";
import "./computer-task.css";

const labels = { working: "Working", paused: "Paused", failed: "Failed", done: "Complete", cancelled: "Stopped" };
type Settings = NonNullable<EngineResponse["computerSettings"]>;

function modelName(key?: string, automatic?: Settings["automatic"]) {
  if (!key) return automatic ? modelLabel(automatic.provider, automatic.id) : "Automatic";
  const [provider, id] = key.split(/\/(.*)/s);
  return id ? modelLabel(provider, id) : key;
}

const isActive = (task?: ComputerResult | null) => task?.id && (task.state === "working" || task.state === "paused") ? task : undefined;
type Status = { task?: ComputerResult | null; disconnected?: boolean; interrupted?: string; finished?: string };
type Steering = { key: string; text: string };
const DesktopContext = createContext<Status & {
  reconnect: () => void; dismiss: (id?: string) => void;
  instruction: string; setInstruction: (value: string) => void;
  steer?: Steering; setSteer: (value?: Steering) => void;
}>({
  reconnect: () => {}, dismiss: () => {}, instruction: "", setInstruction: () => {}, setSteer: () => {},
});

/** Watch Ryoku's single desktop task even when the owner changes chats or closes the side panel. */
export function DesktopTasks({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const [status, setStatus] = useState<Status>({});
  const [connection, setConnection] = useState(0);
  // Drafts follow this local desktop across panels. Screen access and model consent never do.
  const [instruction, setInstruction] = useState("");
  const [steer, setSteer] = useState<Steering>();
  useEffect(() => {
    if (!enabled) { setInstruction(""); setSteer(undefined); }
  }, [enabled]);
  useEffect(() => {
    const host = window.ryoni;
    if (!enabled || !host?.watchComputer) { setStatus({}); return; }
    let live = true;
    const stop = host.watchComputer(task => {
      if (live) setStatus(prior => {
        const pending = isActive(prior.task)?.id ?? prior.interrupted;
        if (task === undefined) return { disconnected: true, interrupted: pending, finished: prior.finished };
        // Only announce results observed in this session. Replayed status must not reopen a dismissed result.
        const finished = task?.state === "done" || task?.state === "failed"
          ? task.id === pending || task.id === prior.finished ? task.id : undefined
          : undefined;
        return { task, finished };
      });
    });
    return () => { live = false; stop(); };
  }, [enabled, connection]);
  const dismiss = (id?: string) => setStatus(prev => id && id === prev.finished ? { ...prev, finished: undefined } : prev);
  return <DesktopContext value={{ ...status, instruction, setInstruction, steer, setSteer, dismiss, reconnect: () => setConnection(n => n + 1) }}>{children}</DesktopContext>;
}

export function DesktopTaskAction() {
  const { task, interrupted, finished, dismiss } = useContext(DesktopContext);
  const [open, setOpen] = useState(false);
  const active = isActive(task);
  if (!open && !active && !interrupted && !finished) return null;
  const state = interrupted ? "Disconnected" : task?.question ? "Needs you" : task?.state && labels[task.state];
  const title = "Desktop task · " + state;
  return <>
    <Button className="rail-action desktop-task-action" variant="ghost-muted" size="icon" tooltipSide="right"
      data-state={task?.state} data-active={active?.state === "working" || undefined} aria-label={title} title={title} onClick={() => setOpen(true)}>
      <DesktopIcon weight="duotone" /><span>{active?.state === "working" ? "Desktop" : interrupted ? "Offline" : state}</span>
    </Button>
    {open && <Overlay title="Computer use" open close={() => { dismiss(task?.id); setOpen(false); }}><ComputerTask /></Overlay>}
  </>;
}

/** The last few steps, newest at the bottom, so the owner can follow what just happened. */
function Trail({ steps, live }: { steps: string[]; live: boolean }) {
  const [all, setAll] = useState(false);
  const shown = all ? steps : steps.slice(-5);
  const first = steps.length - shown.length;
  return <div className="desktop-trail">
    {(first > 0 || all && steps.length > 5) && <button type="button" onClick={() => setAll(value => !value)}>
      {all ? "Show fewer steps" : `${first} earlier ${first === 1 ? "step" : "steps"}`}</button>}
    <ol aria-label="Steps so far">{shown.map((step, i) =>
      <li key={first + i} data-now={live && first + i === steps.length - 1 || undefined}>{step}</li>)}</ol>
  </div>;
}

export function ComputerTask({ addResult }: { addResult?: (text: string) => void }) {
  const { task, disconnected, reconnect, finished, dismiss, instruction, setInstruction, steer, setSteer } = useContext(DesktopContext);
  const [settings, setSettings] = useState<Settings>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [creating, setCreating] = useState(() => !!instruction && !isActive(task));
  const [review, setReview] = useState(false);
  const [showMe, setShowMe] = useState(false);
  const [fallback, setFallback] = useState(false);
  const [reload, setReload] = useState(0);
  const lock = useRef(false);

  useEffect(() => {
    const host = window.ryoni;
    if (!host) return;
    let live = true;
    setError("");
    setFallback(false);
    setSettings(undefined);
    void host.engine({ op: "computer-settings" }).then(result => {
      if (live) setSettings(result.computerSettings);
    }).catch(() => { if (live) setError("Could not check computer use."); });
    return () => { live = false; };
  }, [reload]);

  async function run(request: EngineRequest) {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    setError("");
    try {
      const reply = await window.ryoni?.engine(request);
      if (!reply?.computerTask) throw new Error();
      // The live stream also covers work started or paused outside this panel. Never roll it back to a stale RPC reply.
      if (request.op === "computer-task") {
        if (request.expected === null) { setInstruction(""); setCreating(false); setReview(false); }
        else setSteer(undefined);
      }
    } catch (cause) {
      if (cause instanceof Error && cause.message.includes("model changed")) {
        setReview(false);
        setSettings(undefined);
        setError("The desktop model changed. Refresh to review the current model.");
      } else setError(cause instanceof Error && cause.message.includes("task changed") ? "The desktop task changed. Check the latest request."
        : "Could not update the desktop task. Check computer use in Ryoku and refresh.");
    } finally { lock.current = false; setPending(false); }
  }

  const active = isActive(task);
  const problem = disconnected ? "Connection lost. The task may still be running." : error;
  const expected: ComputerTarget | undefined = active && { id: active.id!, state: active.state!, question: active.question };
  const key = JSON.stringify(expected);
  const steering = steer && steer.key === key ? steer.text : "";
  useEffect(() => {
    if (active) { setCreating(false); setReview(false); setFallback(false); }
    if (task !== undefined && steer && steer.key !== key) setSteer(undefined);
  }, [active, key, task, steer, setSteer]);
  const allowed = !!settings?.enabled;
  const control = (action: "pause" | "resume" | "cancel" | "yes" | "no") => expected && void run({ op: "computer-control", action, expected });
  const route = settings?.route?.length ? settings.route : ["ember/ember"];
  const model = (key: string) => /^(pool|ember)\//.test(key) ? modelName(key)
    : providerName(key.split("/")[0]) + " · " + modelName(key);

  return <section className="desktop-task" aria-label="Computer use">
    <header>
      <DesktopIcon size={15} /><strong>Desktop task</strong>
      {task?.state && !creating && <span role="status" data-state={task.state}>{task.question && active ? "Needs you" : labels[task.state]}</span>}
      {active ? <div>
        {active.state === "working" ? <Button size="xs" variant="outline" aria-label="Take over the desktop task" disabled={pending}
          onClick={() => control("pause")}><HandIcon /> Take over</Button>
          : !active.question && allowed && <Button size="xs" aria-label="Hand back the desktop task" disabled={pending}
            onClick={() => control("resume")}><PlayIcon weight="fill" /> Hand back</Button>}
        <Button size="xs" variant="outline" aria-label="Stop desktop task" disabled={pending} onClick={() => control("cancel")}><SquareIcon /> Stop</Button>
      </div> : !creating && allowed && settings?.route && <Button size="xs" variant="outline" disabled={task === undefined || pending}
        aria-label="New desktop task" onClick={() => setCreating(true)}>{instruction ? "Resume draft" : "New task"}</Button>}
    </header>
    {allowed && !settings?.route && <p>Update the Ryoni engine to review desktop models before starting a task.</p>}
    {settings && !allowed && !problem && <p>Computer use is off in Ryoku. Local preview is still available. <RyokuSettingsButton page="voice-typing" />
      <Button size="xs" variant="ghost-muted" onClick={() => setReload(n => n + 1)}>Refresh</Button></p>}
    {active && expected ? <>
      <p className="desktop-goal">{active.goal || active.title}</p>
      <small>{modelName(active.model || settings?.model, settings?.automatic)} · {active.steps} {active.steps === 1 ? "step" : "steps"}{active.mode === "show" ? " · Showing you how" : ""} · Runs across chats</small>
      {!!active.plan?.length && <ol>{active.plan.map((step, i) => <li key={i} data-done={step.done || undefined}>
        {step.done ? <CheckCircleIcon aria-label="Done" /> : <CircleIcon aria-label="Pending" />} {step.text}
      </li>)}</ol>}
      {!!active.trail?.length && <Trail steps={active.trail} live={active.state === "working"} />}
      {active.question ? <div className="desktop-ask">
        <strong role="status">{active.question}</strong>
        {active.hand && <p>You press this one in the app. Ryoni goes on once it is done.</p>}
        {(active.approve || active.hand) && <div role="group" aria-label={active.hand ? "Say whether you did it" : "Answer yes or no"}>
          <Button size="xs" variant="outline" disabled={pending} onClick={() => control("no")}>No</Button>
          <Button size="xs" variant={active.hand ? "outline" : undefined} disabled={pending} onClick={() => control("yes")}>{active.hand ? "Done" : "Yes"}</Button>
        </div>}
      </div> : active.detail && active.detail !== active.trail?.at(-1) && <p>{active.detail}</p>}
      {allowed && <form className="desktop-steer" onSubmit={event => {
        event.preventDefault();
        if (steering.trim()) void run({ op: "computer-task", expected, text: steering.trim(), wait: 0 });
      }}>
        <input aria-label={active.question ? "Answer desktop question" : "Steer desktop task"} maxLength={2000} value={steering} disabled={pending}
          placeholder={active.approve || active.hand ? "Or say what to do instead" : active.question ? "Your answer" : "Add an instruction…"} onChange={event => setSteer({ key, text: event.target.value })} />
        <Button type="submit" size="xs" disabled={pending || !steering.trim()} aria-label={active.state === "paused" ? "Send answer and resume" : "Send instruction"}>
          {active.state === "paused" ? "Send & resume" : "Send"}
        </Button>
      </form>}
    </> : creating && allowed ? <>
      <small>Runs on this computer using <b>{model(route[0])}</b>{settings?.route?.length ? "" : " if signed in"}. Closing the panel leaves the task running.</small>
      {review ? <p className="desktop-goal">{instruction}</p> : <textarea rows={2} aria-label="Desktop instruction" maxLength={2000}
        placeholder={showMe ? "What should Ryoni show you?" : "What should Ryoni do on this computer?"} value={instruction} onChange={event => setInstruction(event.target.value)} />}
      <div className="desktop-mode" role="radiogroup" aria-label="How Ryoni helps">
        {([[false, CursorClickIcon, "Do it for me", "Ryoni works, you watch"], [true, HandPointingIcon, "Show me how", "Ryoni points, you click"]] as const).map(([value, Icon, name, about]) =>
          <label key={name}>
            <input type="radio" name="desktop-mode" checked={showMe === value} disabled={pending} onChange={() => setShowMe(value)} />
            <Icon weight={showMe === value ? "duotone" : "regular"} aria-hidden="true" /><span><b>{name}</b><small>{about}</small></span>
          </label>)}
      </div>
      {review && <>
        <p>The model can see {showMe ? "" : "and control "}your whole screen, including other windows. Close sensitive content first.{!showMe
          && " You make the last press yourself when something is sent, paid for, posted or deleted. Take over at any time."}</p>
        {route.some((key, index) => (index === 0 || fallback) && key.startsWith("pool/")) &&
          <p>Ryoni Auto can use more than one provider you set up.</p>}
        {route.length > 1 && <label className="desktop-fallback">
          <input type="checkbox" aria-label="Allow fallback models" checked={fallback} disabled={pending} onChange={event => setFallback(event.target.checked)} />
          Allow fallback to {route.slice(1).map(model).join(", ")} if the first model fails.
        </label>}
      </>}
      <footer>
        <Button size="xs" variant="ghost-muted" disabled={pending} onClick={() => { setCreating(false); setReview(false); setInstruction(""); }}>Cancel</Button>
        {review ? <>
          <Button size="xs" variant="outline" disabled={pending} onClick={() => setReview(false)}>Edit</Button>
          <Button size="xs" aria-label="Start desktop task" disabled={pending || task === undefined || !settings?.route}
            onClick={() => void run({ op: "computer-task", text: instruction.trim(), expected: null,
              mode: showMe ? "show" : undefined, reviewedModels: fallback ? route : route.slice(0, 1), wait: 0 })}>Start desktop task</Button>
        </> : <Button size="xs" aria-label="Review desktop task" disabled={!instruction.trim()} onClick={() => { setFallback(false); setReview(true); }}>Review task</Button>}
      </footer>
    </> : task?.reply && <details className="desktop-result" key={task.id} open={!addResult || !!finished || task.state === "failed"}
      onToggle={event => { if (!event.currentTarget.open) dismiss(task.id); }}>
      <summary>{task.title || "Last result"}</summary>
      <p>{task.reply}</p>
      <footer>
        <CopyControl value={task.reply} className="desktop-copy" label="Copy desktop result">Copy</CopyControl>
        {addResult && task.state === "done" && <Button size="xs" variant="outline" aria-label="Add desktop result to draft"
          onClick={() => { dismiss(task.id); addResult(quoted(task.reply)); }}>
          {task.reply.trim().length > quoteLimit ? "Quote first 4,000 characters" : "Add to draft"}
        </Button>}
      </footer>
    </details>}
    {problem && <p role="alert">{problem} <Button size="xs" variant="outline" onClick={() => {
      if (disconnected) reconnect();
      setReload(n => n + 1);
    }}>Refresh</Button></p>}
  </section>;
}
