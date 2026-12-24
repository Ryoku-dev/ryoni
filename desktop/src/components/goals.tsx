import { useEffect, useState } from "react";
import { ArrowRightIcon, CalendarDotsIcon, ChatTeardropTextIcon, CheckCircleIcon, FlagIcon, KanbanIcon,
  PauseIcon, PlayIcon, PlusIcon, SlidersHorizontalIcon, UsersThreeIcon } from "@phosphor-icons/react";
import type { EngineCall } from "../engine-api";
import { activeGoal, goalProgress, goalSteps, goalTasks, teamBot, type TeamGoal, type WorkerTeam } from "../team-api";
import { controllerBotId, taskStatusLabels, type Bot, type Task, type Workspace } from "../model";
import { TeamCountdown, TeamLifetime, TeamManagement } from "./team-management";
import { Button } from "../ui/button";
import { Overlay } from "../ui/overlay";
import { BotItemStatusIcon } from "../ui/bot-item-icon";
import { plain } from "../lib/task-view";
import { dateTime, GoalForm } from "./goal-form";
import { TeamEditor, TeamFace } from "./team-members";
import { TeamChat, progressLabels } from "./team-chat";
import { OmpAnswerBody } from "./chat/transcript";
import "./goals.css";

export type GoalView = { kind: "new" | "team" | "goal"; id?: string };

function GoalDetail({ goal, team, workspace, call, openBoard, openResearch, chat, limits }: {
  goal: TeamGoal; team: WorkerTeam; workspace: Workspace; call: EngineCall; openBoard: () => void; limits: () => void;
  openResearch?: () => void; chat?: () => void;
}) {
  const tasks = goalTasks(workspace, goal.id);
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [pending, setPending] = useState(false);
  const current = team.current?.goalId === goal.id ? team.current : undefined;
  const { usage } = goal;
  // A goal that ended without steps is finished or canceled, and nothing left promises a plan.
  const ended = goal.status === "done" || goal.status === "canceled";
  const empty = goal.status === "paused"
    ? { title: "This goal is paused", note: "Nothing runs until you resume it. Controller will then write the steps from the research.", action: "resume" as const }
    : ended
      ? { title: goal.status === "done" ? "This goal is finished" : "This goal was canceled",
        note: "Controller never handed out a step for it.", action: "" as const }
      : { title: "No steps yet", note: "Controller has not handed out any steps. Say what matters and it will plan the work.", action: "chat" as const };
  const control = async (action: "pause" | "resume" | "cancel") => {
    setPending(true);
    const result = await call({ op: "team-control", action, id: goal.id });
    setPending(false);
    setConfirm(false);
    setError(result?.teamError || "");
  };
  return <div className="goal-overview">
    <div className="goal-overline"><FlagIcon weight="fill" />{goalProgress(goal, tasks)}
      <span><CalendarDotsIcon /> Due {dateTime(goal.dueAt)}</span></div>
    <h2>{goal.title}</h2>
    {!!team.deleteAt && <TeamLifetime team={team} call={call} />}
    {workspace.teams?.filter(t => t.id === goal.researchTeamId && t.deleteAt).map(t => <div key={t.id}>
      <small>{t.name} · Research</small><TeamLifetime team={t} call={call} />
    </div>)}
    {goal.brief && <p className="goal-brief">{goal.brief}</p>}
    <div className="goal-indicators">
      <span><b>{usage.turns} / {goal.turns}</b> turns</span>
      <span><b>{usage.tokens.toLocaleString()}{goal.tokens ? " / " + goal.tokens.toLocaleString() : ""}</b> tokens{usage.missing ? " · partial" : ""}</span>
      <span><b>{usage.unpriced ? "Unpriced" : "$" + usage.dollars.toFixed(usage.dollars > 0 && usage.dollars < .01 ? 4 : 2)}{goal.dollars ? " / $" + goal.dollars : ""}</b> est.</span>
    </div>
    <div className="goal-buttons">
      <Button variant="outline" size="compact" onClick={openBoard}><KanbanIcon /> Board</Button>
      {openResearch && <Button variant="outline" size="compact" onClick={openResearch}><ChatTeardropTextIcon /> Research chat</Button>}
      {activeGoal(goal) && <>
        <Button size="compact" variant="ghost-muted" disabled={pending} onClick={() => void control(goal.status === "paused" ? "resume" : "pause")}>
          {goal.status === "paused" ? <><PlayIcon /> Resume</> : <><PauseIcon /> Pause</>}</Button>
        <Button size="compact" variant="ghost-muted" disabled={!!current} title={current ? "Pause before changing the budget" : "Edit deadline and budget"} onClick={limits}><SlidersHorizontalIcon /> Limits</Button>
        <Button size="compact" variant="ghost-destructive" onClick={() => setConfirm(true)}>Cancel goal</Button>
      </>}
    </div>
    {(error || goal.reason) && <p className="goal-hold" role="alert">{error || goal.reason}</p>}
    <section className="goal-plan">
      <header><TeamFace bot={teamBot(workspace.bots, controllerBotId)} working={current?.botId === controllerBotId} />
        <div><strong>Controller</strong><small>{current?.botId === controllerBotId ? progressLabels[current.kind] : "Plans, assigns and checks each step"}</small></div>
        <span>{goalSteps(tasks)}</span></header>
      {goal.plan ? <OmpAnswerBody text={goal.plan} /> : !tasks.length && !ended && <p>The plan appears here once Controller has read the research.</p>}
    </section>
    <section aria-label="Goal steps" className="goal-phases">
      {tasks.length ? tasks.map((task, i) => <div key={task.id}>
        {task.assignment?.phase !== tasks[i - 1]?.assignment?.phase && <h3>{task.assignment?.phase}</h3>}
        <AssignmentRow task={task} ws={workspace} working={current?.taskId === task.id && current.botId === task.botId} />
      </div>) : <div className="goal-empty">
        <strong>{empty.title}</strong><p>{empty.note}</p>
        {empty.action === "resume" ? <Button size="compact" disabled={pending} onClick={() => void control("resume")}><PlayIcon /> Resume goal</Button>
          : empty.action === "chat" && chat && <Button size="compact" variant="outline" onClick={chat}>Message the team</Button>}
      </div>}
    </section>
    {confirm && <Overlay open title="Cancel this goal?" description="Stops active work and cancels pending assignments. Reports and completed work stay in the team chat."
      close={() => setConfirm(false)} footer={<><Button variant="outline" onClick={() => setConfirm(false)}>Keep goal</Button>
        <Button variant="destructive" disabled={pending} onClick={() => void control("cancel")}>Cancel goal</Button></>}>{null}</Overlay>}
  </div>;
}

function AssignmentRow({ task, ws, working }: { task: Task; ws: Workspace; working: boolean }) {
  const assignment = task.assignment!;
  const worker = teamBot(ws.bots, task.botId);
  return <details className="assignment-row">
    <summary><BotItemStatusIcon status={task.status === "review" ? "needs_you" : task.status} />
      <span><b>{task.title}</b><small>{worker?.name} · {working ? "Working" : task.status === "review" ? "Controller review" :
          assignment.startsAt && !assignment.attempts && task.status === "planned" ? `Starts ${dateTime(assignment.startsAt)}` : taskStatusLabels[task.status]}</small></span>
      <TeamFace bot={worker} working={working} />
    </summary>
    <div><p>{task.detail}</p><b>Acceptance criteria</b><p>{assignment.criteria}</p>
      {assignment.report && <><b>Worker report</b><OmpAnswerBody text={assignment.report} /></>}
      {assignment.activity && <small>{assignment.activity}</small>}
      {assignment.feedback && <><b>Controller feedback</b><OmpAnswerBody text={assignment.feedback} /></>}
    </div>
  </details>;
}

export function Goals({ workspace, call, view, select, board, openWorker }: {
  workspace: Workspace; call: EngineCall; view?: GoalView; select: (next: GoalView) => void; board: (goalId: string) => void;
  openWorker: (bot: Bot) => void;
}) {
  const { goals = [], teams = [], bots } = workspace;
  const [editor, setEditor] = useState<"new" | { edit: string } | "limits" | undefined>(view?.kind === "team" && !view.id && !teams.length ? "new" : undefined);
  const editing = typeof editor === "object" ? teams.find(t => t.id === editor.edit) : undefined;
  const [panel, setPanel] = useState<"plan" | "chat">(view?.kind === "team" ? "chat" : "plan");
  const [ask, setAsk] = useState(0);
  const goal = view?.kind === "new" || view?.kind === "team" ? undefined : goals.find(g => g.id === view?.id) ?? goals[0];
  const saved = teams.find(t => t.id === (goal?.teamId ?? view?.id));
  const archive = !saved && workspace.archivedRooms?.find(t => t.id === (goal?.teamId ?? view?.id));
  const team: WorkerTeam | undefined = saved ?? (archive ? { ...archive, replies: [] } : goal || view?.id ? undefined : teams[0]);
  const creating = !goal && (view?.kind !== "team" || !team);
  const showGoal = (id: string) => { setPanel("plan"); select({ kind: "goal", id }); };
  const showRoom = (id: string) => { setPanel("chat"); select({ kind: "team", id }); };
  // The composer belongs to the chat panel: below 860 px the plan is what shows until this render
  // lands, and an archived team has no composer at all. So the focus waits for the panel.
  useEffect(() => {
    if (ask) document.querySelector<HTMLTextAreaElement>(".room-composer textarea")?.focus();
  }, [ask]);
  const researchId = goal?.researchTeamId;
  const formProps = { bots, teams, call, initialTeam: team?.id, addTeam: () => setEditor("new"), saved: showGoal };
  return <section className="goals-page" aria-label="Goals and worker teams">
    <nav className="goals-nav" aria-label="Goals and teams">
      <header>Goals <span>{goals.length}</span><Button variant="ghost-muted" size="icon-xs" title="Set a goal" aria-label="Set a goal" onClick={() => select({ kind: "new" })}><PlusIcon /></Button></header>
      {creating && <button className="goal-nav-item" aria-current="page" type="button" onClick={() => document.querySelector<HTMLInputElement>(".goal-create input")?.focus()}><FlagIcon /><span>New goal</span></button>}
      {goals.map(g => {
        const rows = goalTasks(workspace, g.id);
        return <button className="goal-nav-item" key={g.id} aria-current={goal?.id === g.id ? "page" : undefined} onClick={() => showGoal(g.id)}>
          {g.status === "done" ? <CheckCircleIcon /> : g.status === "paused" ? <PauseIcon /> : <FlagIcon />}
          <span>{g.title}<small>{goalProgress(g, rows)}</small></span>
        </button>;
      })}
      <header>Teams <span>{teams.length}</span><Button variant="ghost-muted" size="icon-xs" aria-label="Create team" title="Create team" onClick={() => setEditor("new")}><PlusIcon /></Button></header>
      {!teams.length && <button className="goal-nav-item" onClick={() => setEditor("new")}><UsersThreeIcon /> New worker team</button>}
      {teams.map(t => <button key={t.id} className="goal-nav-item" aria-current={view?.kind === "team" && t.id === team?.id ? "page" : undefined}
        onClick={() => showRoom(t.id)}><ChatTeardropTextIcon />
        <span>{t.name}<small>{t.deleteAt ? <TeamCountdown team={t} /> : t.current ? progressLabels[t.current.kind] : t.members.length + " workers"}</small></span>
      </button>)}
    </nav>
    {creating ? <div className="goal-create">
      <div className="goal-create-inner">
        <header><TeamFace bot={teamBot(bots, controllerBotId)} /><div><h2>Set a team goal</h2>
          <p>Researchers gather evidence. Controller plans, assigns and reviews each step.</p></div></header>
        <GoalForm {...formProps} />
      </div>
    </div> : team && <>
      <div className="goals-mobile team-options">
        <button type="button" aria-pressed={panel === "plan"} onClick={() => setPanel("plan")}>{goal ? "Plan" : "Members"}</button>
        <button type="button" aria-pressed={panel === "chat"} onClick={() => setPanel("chat")}>Team chat</button>
      </div>
      <div className="goal-split" data-panel={panel}>
        {goal ? <GoalDetail key={goal.id} workspace={workspace} call={call} team={team} goal={goal} openBoard={() => board(goal.id)}
          openResearch={researchId && (teams.some(t => t.id === researchId) || workspace.archivedRooms?.some(t => t.id === researchId))
            ? () => showRoom(researchId) : undefined} limits={() => setEditor("limits")}
          chat={archive ? undefined : () => { showRoom(team.id); setAsk(n => n + 1); }} /> :
          <div className="goal-overview">
            <div className="goal-overline"><UsersThreeIcon /> {archive ? "Archived team" : "Worker team"}</div><h2>{team.name}</h2>
            <p className="goal-team-line">A team is a few bots that share one chat. Controller plans the steps, each bot does its own, and every report comes back here.</p>
            <TeamLifetime team={team} call={call} />
            {!!team.members.length && <ul className="member-list">{team.members.map(m => {
              const b = teamBot(bots, m.botId);
              return <li key={m.botId}><TeamFace bot={b} working={team.current?.botId === m.botId} /><strong>{b?.name}</strong><span>{m.research ? "Research only" : "Worker"}</span></li>;
            })}</ul>}
            {!archive && <div className="goal-buttons"><Button size="compact" onClick={() => select({ kind: "new", id: team.id })}>Set goal <ArrowRightIcon /></Button>
              <Button size="compact" variant="outline" onClick={() => setEditor({ edit: team.id })}>Manage members</Button>
              <TeamManagement direct team={team} workspace={workspace} call={call} onDelete={() => select({ kind: "new" })} /></div>}
            {!team.members.length && <div className="goal-empty"><strong>Nobody on this team yet</strong>
              <p>Add a bot and it can take a step, answer in the chat and keep its own memory.</p>
              {!archive && <Button size="compact" variant="outline" onClick={() => setEditor({ edit: team.id })}>Manage members</Button>}</div>}
            {!!team.members.length && <div className="goal-team-goals">
              {goals.filter(g => g.teamId === team.id || g.researchTeamId === team.id).map(g => <button key={g.id} className="goal-nav-item" onClick={() => showGoal(g.id)}>
                <FlagIcon /><span>{g.title}<small>{goalProgress(g, goalTasks(workspace, g.id))}</small></span><ArrowRightIcon /></button>)}
              {!goals.some(g => g.teamId === team.id || g.researchTeamId === team.id) && <div className="goal-empty">
                <strong>No goals yet</strong><p>A goal is the work you give the team. Set one and Controller writes the steps.</p>
                {!archive && <Button size="compact" onClick={() => select({ kind: "new", id: team.id })}>Set goal <ArrowRightIcon /></Button>}
              </div>}
            </div>}
            {!!team.posts.length && <section className="goal-recent">
              <h3>Latest from the team</h3>
              {[...team.posts].reverse().slice(0, 3).map(post => {
                const who = teamBot(bots, post.botId);
                return <button key={post.id} className="goal-nav-item" onClick={() => showRoom(team.id)}>
                  {who ? <TeamFace bot={who} /> : <ChatTeardropTextIcon size={16} />}
                  <span>{who?.name ?? "Ryoni"}<small>{plain(post.text).slice(0, 120) || post.kind}</small></span>
                  <time>{dateTime(post.at)}</time></button>;
              })}
            </section>}
          </div>}
        <TeamChat key={team.id} team={team} workspace={workspace} call={call} edit={() => setEditor({ edit: team.id })} openGoal={showGoal}
          archived={!!archive} openWorker={openWorker} />
      </div>
    </>}
    {(editor === "new" || editing) && <TeamEditor bots={bots} team={editing} call={call} close={() => setEditor(undefined)}
      saved={id => { setEditor(undefined); if (editor === "new") select({ kind: creating && view?.kind !== "team" ? "new" : "team", id }); }} />}
    {editor === "limits" && goal && <Overlay title="Deadline and budget" open close={() => setEditor(undefined)}>
      <GoalForm {...formProps} goal={goal} saved={() => setEditor(undefined)} /></Overlay>}
  </section>;
}
