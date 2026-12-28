import { modelLabel } from "../harness/pool-api";
import { isRyoniDefault } from "../harness/harness-api";
import { useResolvedBotModel } from "./model-fields";
import {
  BrainIcon, CpuIcon, ShieldCheckIcon, CalendarDotsIcon as CalendarClock, CaretRightIcon as ChevronRight, ClockIcon as Clock3,
  FolderOpenIcon as FolderOpen, HouseIcon, PlugIcon, ChatTeardropTextIcon, SlidersHorizontalIcon as SlidersHorizontal,
  BooksIcon, PauseIcon, PlayIcon, PlusIcon, WarningCircleIcon,
} from "@phosphor-icons/react";
import { useState } from "react";
import { botAccess, controllerBotId, settingsBotId, permissionLabels, providerName, formatTime, type ModelSelection, type Bot, type Routine, type Run, type Task, type Thread } from "../model";
import { runResult } from "../lib/bot-runs";
import { runResultLine } from "../lib/routine-results";
import { routineRowWords, routineState, workTasks } from "../lib/bot-routines";
import { BotPortrait, characterOf } from "../ui/bot-portrait";
import { BotItemStatusIcon } from "../ui/bot-item-icon";
import { BotPanelSection } from "../ui/bot-panel-section";
import { Button } from "../ui/button";
import type { Activity } from "./sidebar";
import type { UserTimer } from "../bot-automation-api";
import type { EngineCall } from "../engine-api";
import { BotConnectors } from "./bot-connectors";
import { BotFileBrowser } from "./bot-file-browser";
import { BotLibrary } from "./bot-library";
import { BotTimerRow } from "./bot-timer";
import { fromRoutine } from "./routine-entries";
import "./bot-home.css";

interface HomeProps {
  bot: Bot;
  inherited: ModelSelection;
  call: EngineCall;
  threads: Thread[];
  openThread: (id: string, message?: string) => void;
  openChats: () => void;
  view: Activity;
  tasks: Task[];
  routines: Routine[];
  runs: Run[];
  timer?: UserTimer;
  timerPending: boolean;
  changeTimer: (active: boolean) => void;
  addAutomation: () => void;
  configure: (section?: string) => void;
  workspaceConnectors: () => void;
  openFolder: () => void;
  openFile: (path: string) => void;
  currentFile?: string;
  openTask: (task: Task) => void;
  openRoutine: (routine: Routine) => void;
  openRun: (run: Run) => void;
  togglePause: () => void;
}

type Section = "work" | "routines" | "runs";

/** Pause means nothing on a bot that has never worked or been scheduled, so it waits until there is something to hold. */
export const canPause = (bot: Bot, tasks: Task[], routines: Routine[]) => !!bot.paused || routines.length > 0 || tasks.some(task => task.botId === bot.id && task.running);

export function BotHome({ bot, inherited, call, threads, openThread, openChats, view, tasks, routines, runs, timer, timerPending, changeTimer, addAutomation, configure, workspaceConnectors, openFolder, openFile, currentFile, openTask, openRoutine, openRun, togglePause }: HomeProps) {
  const [closed, setClosed] = useState<Section[]>([]);
  const fold = (name: Section) => ({
    open: !closed.includes(name),
    onOpenChange: (open: boolean) => setClosed(value => open ? value.filter(item => item !== name) : [...value, name]),
  });
  const [panel, setPanel] = useState<"home" | "library" | "connectors" | "files">("home");
  const manager = bot.id === controllerBotId;
  // It holds one app's tools and only answers in its chat, so there is no access, connector or schedule to set.
  const settings = bot.id === settingsBotId;
  const chosen = bot.provider === "auto" ? inherited : bot;
  const opens = useResolvedBotModel(call, chosen, undefined, bot.id, isRyoniDefault(chosen.provider, chosen.model)).model;
  const model = opens ? { provider: opens.provider, model: opens.id } : chosen;
  const work = workTasks(tasks, routines);

  return <>
    <nav className="bot-home-tabs" aria-label="Bot workspace">
      <Button variant="ghost-muted" size="xs" type="button" aria-current={panel === "home" ? "page" : undefined} onClick={() => setPanel("home")}><HouseIcon /> Home</Button>
      <Button variant="ghost-muted" size="xs" type="button" aria-current={panel === "library" ? "page" : undefined} onClick={() => setPanel("library")}><BooksIcon /> Library</Button>
      {!settings && <Button variant="ghost-muted" size="xs" type="button" aria-current={panel === "connectors" ? "page" : undefined} onClick={() => setPanel("connectors")}><PlugIcon /> Connectors</Button>}
      <Button variant="ghost-muted" size="xs" type="button" aria-current={panel === "files" ? "page" : undefined} onClick={() => setPanel("files")}><FolderOpen /> Files</Button>
    </nav>
    {panel === "library" ? <BotLibrary botId={bot.id} threads={threads} open={openThread} /> :
      panel === "files" ? <BotFileBrowser botId={bot.id} call={call} current={currentFile} open={openFile} reveal={openFolder} /> :
      panel === "connectors" ? <BotConnectors botId={bot.id} call={call} openThread={openThread} workspaceConnectors={workspaceConnectors} /> : <div className="home-content">
      <section className="home-identity" data-manager={manager || undefined}>
        <div className="home-title"><BotPortrait character={characterOf(bot)} icon={bot.icon} animate />
          <div><strong>{bot.name}</strong><span>{manager ? "Manager" : bot.jobTitle || "Worker"}{bot.paused && <b className="home-paused">Paused</b>}</span></div>
        </div>
        {bot.purpose && <p>{bot.purpose}</p>}
        <div className="home-profile">
          <button type="button" onClick={() => configure("model")}><CpuIcon /><span>Model</span><small>{modelLabel(model.provider, model.model) || providerName(model.provider)}</small><ChevronRight /></button>
          {!settings && <button type="button" onClick={() => configure("access")}><ShieldCheckIcon /><span>Default access</span><small>{permissionLabels[botAccess(bot)]}</small><ChevronRight /></button>}
        </div>
        <div className="home-quick-actions">
          {settings ? null : view === "chats" ? <Button size="xs" variant="outline" onClick={() => configure("memory")}><BrainIcon /> Remember something</Button>
            : <Button size="xs" type="button" onClick={openChats}><ChatTeardropTextIcon /> Give it a task</Button>}
          <Button variant="outline" size="xs" aria-label="Bot settings" onClick={() => configure()}><SlidersHorizontal /> Settings</Button>
          {!manager && canPause(bot, tasks, routines) && <Button variant="outline" size="xs" aria-pressed={!!bot.paused} title={bot.paused ? "Let this bot take work again" : "Hold scheduled and assigned work"} onClick={togglePause}>
            {bot.paused ? <PlayIcon weight="fill" /> : <PauseIcon weight="fill" />} {bot.paused ? "Resume" : "Pause"}</Button>}
        </div>
      </section>
      {work.length > 0 && (
        <BotPanelSection title="Tasks" summary={work.length} fold={fold("work")} className="home-section">
          {work.map(task => <button key={task.id} className="home-row" onClick={() => openTask(task)}>
            <BotItemStatusIcon status={task.status === "review" ? "needs_you" : task.status} />
            <span>{task.title}</span><ChevronRight size={12} />
          </button>)}
        </BotPanelSection>
      )}
      {view !== "routines" && !settings && (
        <BotPanelSection title="Automations" summary={routines.length + (timer ? 1 : 0) || undefined} fold={fold("routines")} className="home-section"
          actionsShown actions={<Button size="icon-xs" variant="ghost-muted" aria-label="New automation" title="New automation" onClick={addAutomation}><PlusIcon /></Button>}>
          {timer && <BotTimerRow timer={timer} pending={timerPending} change={changeTimer} />}
          {routines.map(routine => {
            const task = tasks.find(item => item.id === routine.taskId);
            if (!task) return null;
            return <button key={routine.id} className="home-row home-run" onClick={() => openRoutine(routine)}>
              <CalendarClock size={13} /><span><b>{task.title}</b><small>{routineRowWords(routine, runs, bot.paused)}</small></span>
              <small>{routineState(routine, task, bot.paused)}</small>
            </button>;
          })}
          {!routines.length && !timer && <button className="home-row home-start" onClick={addAutomation}><CalendarClock size={14} /><span>Schedule a task</span><ChevronRight size={12} /></button>}
        </BotPanelSection>
      )}
      {runs.length > 0 && (
        <BotPanelSection title="Recent runs" fold={fold("runs")} className="home-section">
          {runs.map(run => {
          const reply = threads.find(item => item.id === run.threadId)?.messages.find(message => message.id === run.id);
          const alone = fromRoutine(run, routines) ? runResult(bot, reply?.activity) : "";
          // What a routine may not do reads as the reason under a failed run, so the real reason stands there.
          const why = run.failed ? runResultLine(run, threads) : "";
          const note = why || alone;
          return <button key={run.id} className="home-row home-run" onClick={() => openRun(run)} title={[why, alone].filter(Boolean).join("\n") || undefined}>
            {run.failed ? <WarningCircleIcon className="home-run-failed" size={13} /> : <Clock3 size={13} />}
            <span><b>{tasks.find(task => task.id === run.taskId)?.title || "Task run"}</b>{note && <small className="home-run-note">{note}</small>}</span>
            <small>{run.failed ? "Failed" : formatTime(run.at)}</small>
          </button>;
        })}
        </BotPanelSection>
      )}
    </div>}
  </>;
}
