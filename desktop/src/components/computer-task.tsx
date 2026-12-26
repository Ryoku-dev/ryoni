import { CheckCircleIcon, CircleIcon, PauseIcon, PlayIcon, SquareIcon } from "@phosphor-icons/react";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode, type SVGProps } from "react";
import type { ComputerResult, ComputerTarget, EngineRequest } from "../engine-api";
import type { BotCharacter } from "../bot-characters";
import { modeNames, modelName } from "../vision/words";
import { CopyControl } from "./chat/message-code";
import { quoted, quoteLimit } from "./chat-reading";
import { BotPortrait } from "../ui/bot-portrait";
import { Button } from "../ui/button";
import "./computer-task.css";

/** An eye with two short horns, filled like the rail's other icons. */
export function OniEyeIcon(props: SVGProps<SVGSVGElement>) {
  return <svg viewBox="0 0 256 256" width="1em" height="1em" fill="currentColor" stroke="currentColor" strokeWidth="10" strokeLinejoin="round" aria-hidden="true" {...props}>
    <path d="M66 92C62 70 52 52 36 40C62 36 90 48 104 74ZM190 92C194 70 204 52 220 40C194 36 166 48 152 74Z" />
    <path fillRule="evenodd" d="M8 148C36 104 80 82 128 82S220 104 248 148C220 192 176 214 128 214S36 192 8 148ZM128 104a44 44 0 1 0 0 88a44 44 0 1 0 0-88ZM128 126a22 22 0 1 1 0 44a22 22 0 1 1 0-44Z" />
  </svg>;
}

export const isActive = (task?: ComputerResult | null) => task?.id && (task.state === "working" || task.state === "paused") ? task : undefined;
const isOver = (task?: ComputerResult | null) => task?.state === "done" || task?.state === "failed";
export const said = (cause: unknown, fallback: string) =>
  cause instanceof Error && cause.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") || fallback;

/** `at` is when this status arrived, so the clock can run on between two of them. */
type Status = { task?: ComputerResult | null; at?: number; disconnected?: boolean; interrupted?: string; finished?: string };
type Steering = { key: string; text: string };
const DesktopContext = createContext<Status & {
  reconnect: () => void; dismiss: (id?: string) => void; started: (task: ComputerResult) => void;
  instruction: string; setInstruction: (value: string | ((current: string) => string)) => void;
  steer?: Steering; setSteer: (value?: Steering) => void;
}>({
  reconnect: () => {}, dismiss: () => {}, started: () => {}, instruction: "", setInstruction: () => {}, setSteer: () => {},
});
export const useDesktop = () => useContext(DesktopContext);

/** Watch the single desktop task even when the owner changes chats or closes the side panel. */
export function DesktopTasks({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const [status, setStatus] = useState<Status>({});
  const [connection, setConnection] = useState(0);
  // Drafts follow this local desktop across views.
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
        const finished = isOver(task) && (task!.id === pending || task!.id === prior.finished) ? task!.id : undefined;
        return { task, at: Date.now(), finished };
      });
    });
    return () => { live = false; stop(); };
  }, [enabled, connection]);
  const dismiss = (id?: string) => setStatus(prior => id && id === prior.finished ? { ...prior, finished: undefined } : prior);
  // What a request answers with. The stream may already be ahead of it, and a quick job may be over before it ever said "working".
  const started = (reply: ComputerResult) => setStatus(prior => {
    if (isActive(prior.task) && prior.task!.id !== reply.id) return prior;
    const known = prior.task?.id === reply.id;
    const task = known ? prior.task! : reply;
    return { ...prior, task, at: known ? prior.at : Date.now(), finished: isOver(task) ? task.id : prior.finished };
  });
  return <DesktopContext value={{ ...status, instruction, setInstruction, steer, setSteer, dismiss, started, reconnect: () => setConnection(n => n + 1) }}>{children}</DesktopContext>;
}

type RailState = "working" | "needs" | "paused" | "lost";
export const railWords: Record<RailState, string> = { working: "Working", needs: "Needs you", paused: "Paused", lost: "Connection lost" };
export function useRailState(): RailState | undefined {
  const { task, interrupted } = useDesktop();
  if (interrupted) return "lost";
  const active = isActive(task);
  return active && (active.question ? "needs" : active.state === "working" ? "working" : "paused");
}

/** One request to the desktop task at a time, and what went wrong with it. */
export function useDesktopRequest(modelChanged?: () => void) {
  const { started, setSteer } = useDesktop();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const lock = useRef(false);
  async function send(request: EngineRequest) {
    if (lock.current) return false;
    lock.current = true;
    setPending(true);
    setError("");
    try {
      const reply = await window.ryoni?.engine(request);
      if (!reply) throw new Error();
      if (reply.computerTask) started(reply.computerTask);
      if (request.op === "computer-task" && request.expected) setSteer(undefined);
      return true;
    } catch (cause) {
      const message = said(cause, "Oni could not do that. Try again.");
      if (message.includes("model changed")) {
        modelChanged?.();
        setError("The model changed. Check who gets your screen, then start again.");
      } else setError(message.includes("task changed") ? "The task changed. Check the latest request." : message);
      return false;
    } finally { lock.current = false; setPending(false); }
  }
  return { send, pending, error, setError };
}

export function DesktopProblem({ error }: { error: string }) {
  const { disconnected, reconnect } = useDesktop();
  const problem = disconnected ? "Connection lost. The task may still be running." : error;
  return problem ? <p className="desktop-problem" role="alert">{problem}
    {disconnected && <Button size="xs" variant="outline" onClick={reconnect}>Reconnect</Button>}</p> : null;
}

/** The last few steps, newest at the bottom, so the owner can follow what just happened. */
function Trail({ steps, live }: { steps: string[]; live?: boolean }) {
  const [all, setAll] = useState(false);
  const shown = all ? steps : steps.slice(-5);
  const first = steps.length - shown.length;
  return <div className="desktop-trail" data-all={all || undefined}>
    {(first > 0 || all && steps.length > 5) && <button type="button" onClick={() => setAll(value => !value)}>
      {all ? "Show fewer steps" : `${first} earlier ${first === 1 ? "step" : "steps"}`}</button>}
    <ol aria-label="Steps">{shown.map((step, i) =>
      <li key={first + i} data-now={live && first + i === steps.length - 1 || undefined}>{step}</li>)}</ol>
  </div>;
}

function useNow(ticking: boolean) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [ticking]);
  return now;
}

const resultModes = { show: "guide", background: "background", dry: "dry" } as const;

/** The task under way: what it is doing, what it asks, and the controls. */
export function LiveTask({ send, pending, mascot, model }: {
  send: (request: EngineRequest) => Promise<boolean>; pending: boolean;
  /** The oni that bounces beside the goal. Left out where space is tight. */
  mascot?: BotCharacter; model?: string;
}) {
  const { task, at, steer, setSteer } = useDesktop();
  const active = isActive(task);
  const expected: ComputerTarget | undefined = active && { id: active.id!, state: active.state!, question: active.question };
  const key = JSON.stringify(expected);
  useEffect(() => {
    if (task !== undefined && steer && steer.key !== key) setSteer(undefined);
  }, [key, task, steer, setSteer]);
  const now = useNow(active?.state === "working" || !!active?.until);
  if (!active || !expected) return null;

  const working = active.state === "working";
  const text = steer && steer.key === key ? steer.text : "";
  const seconds = Math.floor((active.ms + (working && at ? Math.max(0, now - at) : 0)) / 1000) || 0;
  // The last tick can be older than the question itself.
  const left = active.until ? Math.max(0, Math.ceil((active.until - Math.max(now, at ?? 0)) / 1000)) : undefined;
  const answerable = active.approve || active.hand;
  const control = (action: "pause" | "resume" | "cancel" | "yes" | "no") => void send({ op: "computer-control", action, expected });
  const form = <form className="desktop-steer" onSubmit={event => {
    event.preventDefault();
    if (text.trim()) void send({ op: "computer-task", expected, text: text.trim(), wait: 0 });
  }}>
    <input aria-label={active.question ? "Answer Oni" : "Add an instruction"} maxLength={2000} value={text} disabled={pending}
      placeholder={answerable ? "Or say what to do instead" : active.question ? "Your answer" : "Add an instruction"} onChange={event => setSteer({ key, text: event.target.value })} />
    <Button type="submit" size="sm" variant={active.question && !answerable ? "default" : "outline"} disabled={pending || !text.trim()}>
      {working ? "Send" : "Send and continue"}
    </Button>
  </form>;

  return <div className="desktop-live">
    <div className="desktop-head">
      {mascot && <BotPortrait character={mascot} working={working} />}
      <div className="desktop-head-copy">
        <p className="desktop-goal">{active.goal || active.title}</p>
        <p className="desktop-meta">
          <span role="status" data-state={active.question ? "needs" : active.state}>{active.question ? "Needs you" : working ? "Working" : "Paused"}</span>
          <span aria-label="Time taken">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</span>
          <span>{modelName(active.model || model)}</span>
          {active.mode && <span>{modeNames[resultModes[active.mode]]}</span>}
        </p>
      </div>
      <div className="desktop-controls">
        {working ? <Button size="sm" variant="outline" disabled={pending} onClick={() => control("pause")}><PauseIcon weight="fill" /> Pause</Button>
          : !active.question && <Button size="sm" disabled={pending} onClick={() => control("resume")}><PlayIcon weight="fill" /> Continue</Button>}
        <Button size="sm" variant="outline" disabled={pending} onClick={() => control("cancel")}><SquareIcon weight="fill" /> End</Button>
      </div>
    </div>
    {active.question && <div className="desktop-ask">
      <strong role="alert">{active.question}</strong>
      {active.hand && <p>You press this one in the app. Oni goes on once it is done.</p>}
      {answerable && <div role="group" aria-label={active.hand ? "Say whether you did it" : "Answer yes or no"}>
        <Button variant="outline" disabled={pending} onClick={() => control("no")}>
          {active.hand ? "Leave it" : "No"}{left !== undefined && <span className="desktop-countdown" title="Seconds until this counts as no">{left} s</span>}</Button>
        <Button disabled={pending} onClick={() => control("yes")}>{active.hand ? "I did it" : "Yes, go on"}</Button>
      </div>}
      {form}
    </div>}
    {!!active.plan?.length && <ol className="desktop-plan" aria-label="Plan">{active.plan.map((step, i) => <li key={i} data-done={step.done || undefined}>
      {step.done ? <CheckCircleIcon weight="fill" aria-label="Done" /> : <CircleIcon aria-label="Not done yet" />} {step.text}
    </li>)}</ol>}
    {!!active.trail?.length && <Trail steps={active.trail} live={working} />}
    {!active.question && active.detail && active.detail !== active.trail?.at(-1) && <p className="desktop-detail">{active.detail}</p>}
    {!active.question && form}
  </div>;
}

/** The side panel's view of Oni Vision: the running task and its last result. Asking happens in its own section. */
export function ComputerTask({ addResult }: { addResult?: (text: string) => void }) {
  const { task, finished, dismiss } = useDesktop();
  const { send, pending, error } = useDesktopRequest();
  const active = isActive(task);
  return <section className="desktop-task" aria-label="Oni Vision">
    <header>
      <OniEyeIcon /><strong>Oni Vision</strong>
      <Button size="xs" variant="outline" onClick={() => window.dispatchEvent(new CustomEvent("ryoni:open-thread", { detail: { kind: "view", view: "vision" } }))}>Open Oni Vision</Button>
    </header>
    {active ? <LiveTask send={send} pending={pending} /> : task?.reply ? <details className="desktop-result" key={task.id} open={!addResult || !!finished || task.state === "failed"}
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
    </details> : <p className="desktop-detail">Ask Oni to see and use this computer.</p>}
    <DesktopProblem error={error} />
  </section>;
}
