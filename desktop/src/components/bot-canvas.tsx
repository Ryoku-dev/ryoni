// Distance levels follow OpenCove's canvas, and the live line on each bot follows Cline Kanban. Written for Ryoni, no code was copied.
import { CornersOutIcon, GearSixIcon, ChatTeardropTextIcon, CalendarDotsIcon, ListBulletsIcon, MagnifyingGlassIcon, MinusIcon, PauseIcon, PlayIcon, PlusIcon, SidebarSimpleIcon, TreeStructureIcon } from "@phosphor-icons/react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type ReactNode } from "react";
import type { ConversationApproval } from "../conversation-tools-api";
import type { EngineCall } from "../engine-api";
import { botSchedules, botTeams, type BotSchedule, type BotTeam, type BotTimers } from "../lib/bot-groups";
import { deskHeights, deskKey, layoutCanvas, routePath, type DeskSize, type Point } from "../lib/canvas-layout";
import { askedFor, plain, taskAt, taskGroup, taskHolder, taskLine } from "../lib/task-view";
import { useCamera } from "../lib/use-camera";
import { controllerBotId, type Bot, type Task, type Workspace } from "../model";
import { flowFailed, isFlow, partsOf, type FlowTask, type TaskLive } from "../task-flow-api";
import { BotPortrait, characterOf } from "../ui/bot-portrait";
import { Button } from "../ui/button";
import { useSettled } from "./conversation-approval";
import { TaskComposer } from "./task-composer";
import { Elapsed } from "./task-room";
import { TeamCountdown, TeamManagement } from "./team-management";
import "./bot-canvas.css";

const taskType = "application/x-ryoni-task";
const planRows = 8;
const nextRun = new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });
const savedPlaces = "ryoni.canvas.places";
function readPlaces(): Record<string, Point> { try { return JSON.parse(localStorage.getItem(savedPlaces) ?? "{}"); } catch { return {}; } }

/** Only work that is not under way can change hands. */
const movable = (task: Task): task is FlowTask => isFlow(task) && ["ready", "held", "ask", "done"].includes(task.flow.stage);
const lift = (task: Task) => movable(task) ? { draggable: true, onDragStart: (event: DragEvent) => {
  event.stopPropagation(); event.dataTransfer.setData(taskType, task.id); event.dataTransfer.effectAllowed = "move"; } } : {};

interface Desk { bot: Bot; size: DeskSize; job?: Task; approval?: ConversationApproval; waiting: number; since?: number; live?: TaskLive; line: string; state: string }

function readDesk(ws: Workspace, bot: Bot, active: string[], live: Record<string, TaskLive>, approvals: ConversationApproval[], schedule?: BotSchedule): Desk {
  const tasks = ws.tasks.filter(task => task.botId === bot.id && task.status !== "canceled");
  const groups = tasks.map(task => ({ task, group: taskGroup(ws, task, approvals) }));
  const threads = ws.threads.filter(thread => thread.botId === bot.id);
  const approval = approvals.find(row => row.origin.kind === "bot" && threads.some(thread => thread.id === row.origin.id));
  const asking = groups.find(row => row.group === "ask")?.task;
  const working = groups.find(row => row.group === "work" && (!row.task.flow || row.task.running))?.task;
  const fresh = groups.filter(row => row.task.flow?.fresh).map(row => row.task).sort((a, b) => taskAt(b) - taskAt(a))[0];
  const waiting = groups.filter(row => row.group === "next").length;
  const job = approval ? tasks.find(task => task.running?.threadId === approval.origin.id) : asking ?? working;
  if (approval || asking) return { bot, size: "ask", job, approval, waiting, live: job && live[job.id], line: job ? taskLine(ws, job, live[job.id], approvals) : "",
    state: !approval && job?.flow && flowFailed(job.flow) ? "Run failed" : "Needs you" };
  if (working) return { bot, size: "open", job: working, waiting, since: live[working.id]?.startedAt ?? working.running?.at, live: live[working.id], line: taskLine(ws, working, live[working.id]), state: "Working" };
  if (threads.some(thread => active.includes(thread.id)) || ws.teams?.some(team => team.current?.botId === bot.id)) return { bot, size: "idle", waiting, line: "Replying in a chat", state: "Working" };
  if (fresh) return { bot, size: "open", job: fresh, waiting, line: taskLine(ws, fresh), state: "Finished" };
  const next = groups.find(row => row.group === "next")?.task;
  return { bot, size: "idle", waiting, job: undefined, state: bot.paused ? "Paused" : "",
    line: bot.paused ? "Paused" : next ? `Next: ${next.title}` : schedule?.nextAt ? `${schedule.title}, ${nextRun.format(schedule.nextAt)}` : bot.jobTitle && bot.jobTitle !== bot.name ? bot.jobTitle : bot.purpose };
}

interface Actions {
  openThread: (id: string) => void;
  inspect: (id: string) => void; configure: (bot: Bot) => void; automate: (bot: Bot) => void; chat: (bot: Bot) => void; pause: (bot: Bot) => void; openTask: (task: Task) => void;
}

function DeskCard({ desk, selected, dim, select, drop, call, actions, style }: {
  desk: Desk; selected: boolean; dim: boolean; select: () => void; drop: (taskId: string) => void; call: EngineCall; actions: Actions; style?: CSSProperties;
}) {
  const { bot, job, approval } = desk;
  const [over, setOver] = useState(false);
  const [pending, setPending] = useState(false);
  const settled = useSettled(approval?.id ?? "");
  // The desk shows two lines of an ask, so it can only refuse. Yes is said where the ask is whole.
  async function deny(event: { detail: number }) {
    if (!approval || !settled(event)) return;
    setPending(true);
    await call({ op: "conversation-approval", approvalId: approval.id, allow: false });
    setPending(false);
  }
  return <article className="canvas-desk" data-size={desk.size} data-state={desk.state || undefined} data-selected={selected || undefined} data-dim={dim || undefined} data-over={over || undefined} style={style}
    onDoubleClick={() => actions.chat(bot)}
    onDragOver={event => { if (event.dataTransfer.types.includes(taskType)) { event.preventDefault(); event.stopPropagation(); setOver(true); } }}
    onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setOver(false); }}
    onDrop={event => { setOver(false); const id = event.dataTransfer.getData(taskType); if (id) { event.preventDefault(); event.stopPropagation(); drop(id); } }}>
    <button type="button" className="desk-head" aria-pressed={selected} aria-label={[bot.name, desk.state, job?.title].filter(Boolean).join(", ")} onClick={select}
      onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); actions.chat(bot); } }}>
      <BotPortrait character={characterOf(bot)} working={desk.state === "Working"} />
      <span><strong>{bot.name}</strong>{desk.size === "idle" && <small>{desk.line}</small>}</span>
      {desk.size !== "idle" && <em>{desk.state === "Working" && desk.since ? <Elapsed since={desk.since} /> : desk.state}</em>}
    </button>
    {desk.size !== "idle" && <div className="desk-work">
      {job ? <button type="button" className="desk-job" {...lift(job)} onClick={() => actions.openTask(job)}>{job.title}</button>
        : approval && <span className="desk-job">{approval.origin.title}</span>}
      {approval ? <code>{askedFor(approval)}</code> : <p>{desk.live?.text ? plain(desk.live.text).slice(-160) : desk.line}</p>}
      {desk.size === "ask" && <footer>{approval ? <>
        {!(approval.action === "remember" || approval.action === "settings" || approval.secret) &&
          <Button size="compact" variant="ghost-muted" disabled={pending} onClick={event => void deny(event)}>Deny</Button>}
        <Button size="compact" variant="outline" onClick={() => job ? actions.openTask(job) : actions.openThread(approval.origin.id)}>
          {approval.action === "remember" ? "Review note" : approval.action === "settings" || approval.secret ? "Answer" : "Review"}</Button></>
        : job && <Button size="compact" variant="outline" onClick={() => actions.openTask(job)}>Answer</Button>}</footer>}
    </div>}
    {selected && <div className="desk-tools" role="toolbar" aria-label={bot.name}>
      <Button size="compact" variant="ghost" onClick={() => actions.chat(bot)}><ChatTeardropTextIcon /> Chat</Button>
      <Button size="icon-sm" variant="ghost-muted" aria-label="Details" title="Details" onClick={() => actions.inspect(bot.id)}><SidebarSimpleIcon className="-scale-x-100" /></Button>
      <Button size="icon-sm" variant="ghost-muted" aria-label="Automations" title="Automations" onClick={() => actions.automate(bot)}><CalendarDotsIcon /></Button>
      <Button size="icon-sm" variant="ghost-muted" aria-label={bot.paused ? "Resume" : "Pause"} title={bot.paused ? "Resume" : "Pause"} onClick={() => actions.pause(bot)}>{bot.paused ? <PlayIcon /> : <PauseIcon />}</Button>
      <Button size="icon-sm" variant="ghost-muted" aria-label="Settings" title="Settings" onClick={() => actions.configure(bot)}><GearSixIcon /></Button>
    </div>}
  </article>;
}

interface Flight { id: string; title: string; path: string; length: number; home: boolean }

export function BotCanvas({ workspace: ws, active, live, approvals, call, timers, createWorker, askController, openTeam, openTasks, made, ...actions }: Actions & {
  workspace: Workspace; active: string[]; live: Record<string, TaskLive>; approvals: ConversationApproval[]; call: EngineCall; timers: BotTimers;
  createWorker: () => void; askController: () => void; openTeam: (id: string) => void; openTasks: () => void; made: (taskId: string) => void;
}) {
  const [list, setList] = useState(false);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState("");
  const [places, setPlaces] = useState(readPlaces);
  const [flights, setFlights] = useState<Flight[]>([]);
  const viewport = useRef<HTMLElement>(null), world = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ width: 1300, height: 700 });
  const schedules = botSchedules(ws, timers);
  const teams = botTeams(ws);
  const manager = ws.bots.find(bot => bot.id === controllerBotId);
  const desks = new Map(ws.bots.filter(bot => bot.id !== controllerBotId).map(bot => [bot.id, readDesk(ws, bot, active, live, approvals, schedules.find(row => row.botId === bot.id && !row.paused))]));
  const plan = ws.tasks.filter(isFlow).filter(task => !["done"].includes(task.flow.stage) && !partsOf(ws, task.id).length).sort((a, b) => taskAt(b) - taskAt(a));
  const planHeight = 64 + (plan.length ? Math.min(plan.length, planRows) * 34 + (plan.length > planRows ? 34 : 0) + 8 : 0);
  const shape = JSON.stringify([teams.map(team => [team.id, team.botIds.map(id => [id, desks.get(id)?.size])]), planHeight, places, view]);
  const layout = useMemo(() => layoutCanvas(teams.map(team => ({ id: team.id, desks: team.botIds.flatMap(id => { const desk = desks.get(id); return desk ? [{ id, size: desk.size }] : []; }) })), planHeight, view, places),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- shape says when any of these changed in a way that moves something
    [shape]);
  const camera = useCamera(viewport, world, layout);
  useEffect(() => { if (camera.size.width) setView(old => Math.abs(old.width - camera.size.width) > 40 || Math.abs(old.height - camera.size.height) > 40 ? camera.size : old); }, [camera.size]);
  useEffect(() => { try { localStorage.setItem(savedPlaces, JSON.stringify(places)); } catch { /* Session only. */ } }, [places]);

  const search = query.trim().toLocaleLowerCase();
  const hidden = (desk: Desk) => !!search && ![desk.bot.name, desk.bot.jobTitle, desk.bot.purpose, desk.job?.title].some(text => text?.toLocaleLowerCase().includes(search));
  const states = [...desks.values()];
  const waiting = states.filter(desk => desk.size === "ask"), working = states.filter(desk => desk.state === "Working").length;
  const holderNow = (task: FlowTask) => partsOf(ws, task.id).length ? controllerBotId : taskHolder(task, live[task.id]);
  const teamOf = (botId: string) => teams.find(team => team.botIds.includes(botId));
  const busyTeams = new Set(plan.filter(task => task.running).map(task => teamOf(task.botId)?.id));

  // A task is seen travelling only when it really changed hands.
  const holders = useRef<Map<string, string>>(undefined);
  const hands = plan.map(task => task.id + holderNow(task)).join();
  useLayoutEffect(() => {
    const before = holders.current, next = new Map(ws.tasks.filter(isFlow).map(task => [task.id, holderNow(task)]));
    holders.current = next;
    if (!before || list || document.documentElement.dataset.ryokuReducedMotion !== undefined || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const moves = [...next].flatMap(([id, holder]): Flight[] => {
      const from = before.get(id), task = ws.tasks.find(row => row.id === id)!;
      if (from === holder || !from && task.flow?.parentId === undefined) return [];
      const home = holder === controllerBotId, botId = home ? from : holder, team = botId && teamOf(botId);
      const desk = team && layout.desks[deskKey(team.id, botId)], route = team && layout.teams[team.id]?.route;
      if (!desk || !route) return [];
      const last = route.at(-1)!, points = [...route, { x: last.x, y: desk.y + 28 }];
      const length = points.reduce((sum, point, i) => i ? sum + Math.abs(point.x - points[i - 1].x) + Math.abs(point.y - points[i - 1].y) : 0, 0);
      return [{ id: id + Date.now(), title: task.title, path: routePath(points), length, home }];
    });
    // ponytail: more than six at once would be noise, so only six are shown.
    if (moves.length) setFlights(old => [...old, ...moves].slice(-6));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when a task changes hands, not on every live line
  }, [hands]);

  function nextWaiting() {
    const index = waiting.findIndex(desk => desk.bot.id === selected), desk = waiting[(index + 1) % waiting.length], team = desk && teamOf(desk.bot.id);
    if (!desk || !team) return;
    setSelected(desk.bot.id);
    if (list) document.getElementById(`desk-${desk.bot.id}`)?.scrollIntoView({ block: "center" });
    else { const box = layout.desks[deskKey(team.id, desk.bot.id)]; camera.go({ x: box.x - 120, y: box.y - 120, width: box.width + 240, height: box.height + 240 }); }
  }
  function keys(event: KeyboardEvent<HTMLElement>) {
    if (event.ctrlKey || event.metaKey || event.altKey || (event.target as HTMLElement).closest("input, textarea, [role=combobox]")) return;
    if (event.key === "Escape") setSelected("");
    else if (event.key === "w") nextWaiting();
    else if (event.key === "n") viewport.current?.querySelector<HTMLTextAreaElement>(".task-composer textarea")?.focus();
    else if (event.key === "+" || event.key === "=") camera.zoom(1.2);
    else if (event.key === "-") camera.zoom(1 / 1.2);
    else if (event.key === "0") camera.zoom(1 / camera.scale());
    else if (event.key === "!" || event.key === "1" && event.shiftKey) camera.fit();
    else return;
    event.preventDefault();
  }
  function dragTeam(event: React.PointerEvent<HTMLElement>, team: BotTeam) {
    if (event.button !== 0 || (event.target as HTMLElement).closest("button:not([data-handle])")) return;
    const handle = event.currentTarget, from = layout.teams[team.id], start = { x: event.clientX, y: event.clientY };
    handle.setPointerCapture(event.pointerId);
    const move = (next: PointerEvent) => {
      const k = camera.scale(), dx = (next.clientX - start.x) / k, dy = (next.clientY - start.y) / k;
      if (Math.hypot(dx, dy) * k < 4) return;
      const snap = (value: number) => Math.round(value / 24) * 24;
      setPlaces(old => ({ ...old, [team.id]: { x: snap(from.x + dx), y: snap(from.y + dy) } }));
    };
    const up = () => { handle.removeEventListener("pointermove", move); handle.removeEventListener("lostpointercapture", up); };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("lostpointercapture", up);
  }

  const card = (desk: Desk, style?: CSSProperties, key = desk.bot.id) => <DeskCard key={key} desk={desk} style={style} call={call} actions={actions} selected={selected === desk.bot.id} dim={hidden(desk)}
    select={() => setSelected(old => old === desk.bot.id ? "" : desk.bot.id)} drop={taskId => void call({ op: "task-assign", taskId, botId: desk.bot.id })} />;
  const title = (team: BotTeam) => {
    const own = team.botIds.flatMap(id => desks.get(id) ?? []), busy = own.filter(desk => desk.state === "Working").length, ask = own.filter(desk => desk.size === "ask").length;
    return <>
      {team.team ? <button type="button" className="team-name" onClick={() => openTeam(team.id)} title="Open the team chat">{team.title}</button> : <span className="team-name">{team.title}</span>}
      {team.team?.deleteAt ? <TeamCountdown team={team.team} /> : <small>{[busy && `${busy} working`, ask && `${ask} need${ask === 1 ? "s" : ""} you`].filter(Boolean).join(", ") || own.length}</small>}
      {team.team && <TeamManagement workspace={ws} call={call} team={team.team} />}
    </>;
  };
  const controller: ReactNode = manager && <div className="canvas-controller" style={list ? undefined : { height: planHeight }}>
    <button type="button" className="desk-head" onClick={askController} title="Chat with Controller">
      <BotPortrait character={characterOf(manager)} working={plan.some(task => holderNow(task) === controllerBotId)} />
      <span><strong>Controller</strong><small>{plan.length ? plan.length === 1 ? "One open task" : `${plan.length} open tasks` : "Hands out the work and checks it"}</small></span>
    </button>
    {!!plan.length && <ul>{plan.slice(0, planRows).map(task => {
      const holder = ws.bots.find(bot => bot.id === holderNow(task));
      return <li key={task.id}><button type="button" data-group={taskGroup(ws, task, approvals)} onClick={() => actions.openTask(task)} {...lift(task)} title={taskLine(ws, task, live[task.id], approvals)}>
        <span>{task.title}</span>{holder && holder.id !== controllerBotId ? <BotPortrait character={characterOf(holder)} /> : <small>{task.flow.stage === "check" ? "Checking" : task.flow.stage === "held" ? "Stopped" : "Deciding"}</small>}</button></li>;
    })}{plan.length > planRows && <li><button type="button" onClick={openTasks}><span>{plan.length - planRows} more</span></button></li>}</ul>}
  </div>;

  return <section className="bot-canvas" aria-label="Bots" ref={viewport} tabIndex={0} data-view={list ? "list" : "canvas"} data-level={list ? "near" : camera.level} onKeyDown={keys}
    onClick={event => { if (!(event.target as HTMLElement).closest(".canvas-desk, .canvas-fixed")) setSelected(""); }}>
    <div className="canvas-fixed canvas-bar">
      <label className="canvas-float canvas-search"><MagnifyingGlassIcon size={14} /><input type="search" aria-label="Find a bot" placeholder="Find a bot or task" value={query} onChange={event => setQuery(event.target.value)} /></label>
      {working > 0 && <span className="canvas-count">{working} working</span>}
      {waiting.length > 0 && <Button size="compact" variant="outline" className="canvas-waiting" onClick={nextWaiting}>{waiting.length} need{waiting.length === 1 ? "s" : ""} you</Button>}
      <span className="ml-auto" />
      <TeamManagement workspace={ws} call={call} />
      <Button size="sm" variant="secondary" onClick={createWorker}><PlusIcon /> New bot</Button>
    </div>
    <div className={list ? "canvas-list" : "canvas-world"} ref={world}>
      {!list && <svg className="canvas-lines" aria-hidden="true">{teams.map(team => <path key={team.id} d={routePath(layout.teams[team.id].route)} data-busy={busyTeams.has(team.id) || undefined} />)}</svg>}
      {controller}
      {teams.map(team => {
        const box = layout.teams[team.id];
        return <section key={team.id} aria-label={team.title} className="canvas-team">
          <header data-handle style={list ? undefined : { left: box.x, top: box.y, width: box.width }} onPointerDown={list ? undefined : event => dragTeam(event, team)}>{title(team)}</header>
          {team.botIds.map(id => {
            const desk = desks.get(id), place = layout.desks[deskKey(team.id, id)];
            return desk && card(desk, list || !place ? undefined : { left: place.x, top: place.y, width: place.width, height: deskHeights[desk.size] }, deskKey(team.id, id));
          })}
        </section>;
      })}
      {!teams.length && <div className="canvas-empty" style={{ left: 400, top: 0 }}><strong>Build your team</strong>
        <p>Choose a role or give Controller a task to find the right help.</p>
        <Button size="sm" onClick={createWorker}><PlusIcon /> Create your first bot</Button></div>}
      {flights.map(flight => <div key={flight.id} className="canvas-flight" data-home={flight.home || undefined} aria-hidden="true"
        style={{ offsetPath: `path("${flight.path}")`, animationDuration: `${Math.round(Math.min(900, 380 + flight.length * .45))}ms` }} onAnimationEnd={() => setFlights(old => old.filter(row => row.id !== flight.id))}>{flight.title}</div>)}
    </div>
    <div className="canvas-fixed canvas-dock"><TaskComposer key={selected} workspace={ws} call={call} made={made} botId={selected} /></div>
    <div className="canvas-fixed canvas-float canvas-zoom" role="group" aria-label="View">
      {!list && <>
        <Button size="icon-sm" variant="ghost-muted" aria-label="Zoom out" title="Zoom out" onClick={() => camera.zoom(1 / 1.2)}><MinusIcon /></Button>
        <Button size="compact" variant="ghost-muted" aria-label="Actual size" title="Actual size" onClick={() => camera.zoom(1 / camera.scale())}>{camera.percent}%</Button>
        <Button size="icon-sm" variant="ghost-muted" aria-label="Zoom in" title="Zoom in" onClick={() => camera.zoom(1.2)}><PlusIcon /></Button>
        <Button size="icon-sm" variant="ghost-muted" aria-label={Object.keys(places).length ? "Tidy up" : "Show everything"} title={Object.keys(places).length ? "Tidy up" : "Show everything"} onClick={() => { setPlaces({}); camera.fit(); }}><CornersOutIcon /></Button>
      </>}
      <Button size="icon-sm" variant="ghost-muted" aria-label={list ? "Show the canvas" : "Show a list"} title={list ? "Show the canvas" : "Show a list"} onClick={() => setList(!list)}>{list ? <TreeStructureIcon /> : <ListBulletsIcon />}</Button>
    </div>
  </section>;
}
