import { useEffect, useState } from "react";
import { ArrowRightIcon, CalendarDotsIcon, CoinsIcon, MagnifyingGlassIcon, PlusIcon, UsersThreeIcon } from "@phosphor-icons/react";
import { type TeamGoal, type TeamGoalLimits, teamBot, type WorkerTeam } from "../team-api";
import type { Bot } from "../model";
import type { EngineCall } from "../engine-api";
import { dayKey } from "../lib/calendar";
import { Button } from "../ui/button";
import { ChoiceSelect } from "../ui/choice-select";
import { Textarea } from "../ui/textarea";
import { TeamCleanupField, TeamFace } from "./team-members";
import { cleanupLabel } from "../team-api";
import type { UsageAllowance } from "../usage-api";

const localTime = (date: Date) => dayKey(date) + "T" + date.toTimeString().slice(0, 5);
export const dateTime = (at: number) => new Date(at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

function AllowanceNote({ call }: { call: EngineCall }) {
  const [limits, setLimits] = useState<UsageAllowance[]>();
  useEffect(() => {
    let alive = true;
    void call({ op: "usage-allowance" }).then(result => {
      if (alive) setLimits(result?.usageAllowances?.filter(r => r.usedPercent !== undefined).sort((a,b) => b.usedPercent! - a.usedPercent!) ?? []);
    });
    return () => { alive = false; };
  }, [call]);
  if (!limits) return <small>Checking provider allowances…</small>;
  return <small>{limits.length ? limits.slice(0, 3).map(row => row.provider + " · " + row.label + " · " + Math.max(0, 100 - row.usedPercent!).toFixed(0) + "% left").join("  /  ")
    : "No allowance reported. Your goal limits still apply."}</small>;
}

export function GoalForm({ goal, teams, bots, initialTeam, addTeam, call, saved }: {
  goal?: TeamGoal; teams: WorkerTeam[]; bots: Bot[]; initialTeam?: string; addTeam: () => void;
  call: EngineCall; saved: (id: string) => void;
}) {
  const [title, setTitle] = useState("");
  const [brief, setBrief] = useState("");
  const [teamId, setTeamId] = useState(initialTeam ?? "");
  useEffect(() => {
    if (initialTeam) {
      if (teams.find(t => t.id === initialTeam)?.members.every(m => m.research)) setResearchId(initialTeam);
      else setTeamId(initialTeam);
    }
  }, [initialTeam]);
  const [researchId, setResearchId] = useState(teams.find(t => t.id === initialTeam && t.members.every(m => m.research))?.id ?? "");
  const [web, setWeb] = useState(false);
  const [date, setDate] = useState(goal ? localTime(new Date(goal.dueAt)) : "");
  const [pace, setPace] = useState<"spread" | "now">(goal?.pace ?? "now");
  const [turns, setTurns] = useState(String(goal?.turns ?? 20));
  const [tokens, setTokens] = useState(String(goal?.tokens ?? ""));
  const [dollars, setDollars] = useState(String(goal?.dollars ?? ""));
  const [reserve, setReserve] = useState(String(goal?.reserve ?? 10));
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const team = teams.find(t => t.id === teamId && t.members.some(m => !m.research)) ?? teams.find(t => t.members.some(m => !m.research));
  const research = teams.find(t => t.id === researchId && t.id !== team?.id);
  const [policy, setPolicy] = useState<{ id: string; minutes: number }>();
  const cleanupMinutes = policy && team?.id === policy.id ? policy.minutes : team?.cleanupMinutes ?? 0;
  const reports = research?.members.length ?? team?.members.filter(m => m.research).length ?? 0;
  const assignments = Math.min(48, Math.floor((Number(turns) - reports * 2 - 1) / 2));
  function when(value: string) {
    setDate(value);
    setPace(+new Date(value) - Date.now() > 86400_000 ? "spread" : "now");
  }
  return <form className="goal-form" onSubmit={async event => {
    event.preventDefault();
    if (pending || !goal && !team) return;
    const limits: TeamGoalLimits = { dueAt: +new Date(date), pace, turns: +turns, reserve: +reserve, dollars: dollars ? +dollars : undefined, tokens: tokens ? +tokens : undefined };
    setPending(true);
    const result = await call(goal ? { op: "team-control", id: goal.id, action: "limits", limits } :
      { op: "team-goal", brief: { title, brief, teamId: team!.id, web, researchTeamId: research?.id, cleanupMinutes, ...limits } });
    setPending(false);
    if (result?.goalId) saved(result.goalId);
    else setError(result?.teamError || "Could not save the goal.");
  }}>
    {!goal && <div className="goal-fields">
      <label className="field"><span>What should the team achieve?</span>
        <input required maxLength={120} placeholder="Plan a week of meals and a shopping list" value={title} onChange={e => setTitle(e.target.value)} /></label>
      <label className="field"><span>What counts as done?</span><Textarea rows={3} maxLength={8000} value={brief}
        placeholder="Include deliverables, constraints, project paths and checks." onChange={e => setBrief(e.target.value)} /></label>
      <div className="goal-form-row"><h3><UsersThreeIcon /> Worker team</h3><Button type="button" variant="ghost-muted" size="xs" onClick={addTeam}><PlusIcon /> New team</Button></div>
      {team ? <>
        <div className="field-pair">
          <ChoiceSelect aria-label="Worker team" value={team.id} onValueChange={value => { setTeamId(value); setResearchId(""); }}>
            {teams.filter(t => t.members.some(m => !m.research)).map(t => <option value={t.id} key={t.id}>{t.name}</option>)}
          </ChoiceSelect>
          <ChoiceSelect aria-label="Research team" value={research?.id ?? ""} onValueChange={setResearchId}>
            <option value="">Team researchers</option>
            {teams.filter(t => t.id !== team.id).map(t => <option value={t.id} key={t.id}>{t.name} · research</option>)}
          </ChoiceSelect>
        </div>
        <div className="brief-roster">
          {[...(research?.members.map(m => ({ ...m, research: true })) ?? team.members.filter(m => m.research)),
            ...team.members.filter(m => !m.research && !research?.members.some(other => other.botId === m.botId))].map(m => {
            const bot = teamBot(bots, m.botId);
            return <span key={m.botId}><TeamFace bot={bot} />{bot?.name}{m.research && <MagnifyingGlassIcon aria-label="Research" />}</span>;
          })}
        </div>
        {!research && !team.members.some(m => m.research) && <p role="alert">Assign a researcher in the team or choose a separate research team.</p>}
        <TeamCleanupField value={cleanupMinutes} change={minutes => setPolicy({ id: team.id, minutes })} />
        {cleanupMinutes > 0 && <p>Workers and goal history stay available.</p>}
        {!!research?.cleanupMinutes && <p>{research.name} also closes {cleanupLabel(research.cleanupMinutes)} after its last goal.</p>}
      </> : <button className="new-team-start" type="button" onClick={addTeam}><PlusIcon /> Choose workers for a team</button>}
      <label className="goal-check"><input type="checkbox" checked={web} onChange={e => setWeb(e.target.checked)} /> Allow researchers to search the web</label>
    </div>}
    <div className="goal-fields">
      <h3><CalendarDotsIcon /> When should this be done?</h3>
      <div className="field"><input aria-label="Deadline" type="datetime-local" required min={localTime(new Date())} value={date} onChange={e => when(e.target.value)} /></div>
      <div className="team-options" role="group" aria-label="Deadline shortcuts">
        {[["In 2 hours", 2], ["Tomorrow", 24], ["In a week", 168], ["In 30 days", 720]].map(([label,hours]) =>
          <button type="button" key={label} onClick={() => when(localTime(new Date(Date.now() + Number(hours) * 3600_000)))}>{label}</button>)}
      </div>
      <ChoiceSelect aria-label="Pacing" value={pace} onValueChange={value => setPace(value === "now" ? "now" : "spread")}>
        <option value="now">Start each step when ready</option>
        <option value="spread">Spread work across the calendar</option>
      </ChoiceSelect>
      <h3><CoinsIcon /> Budget and usage</h3>
      <div className="field-pair">
        <label className="field"><span>Max turns</span><input type="number" required min={goal ? 1 : reports * 2 + 3} max={500} value={turns} onChange={e => setTurns(e.target.value)} /></label>
        <label className="field"><span>Keep in reserve (%)</span><input type="number" required min={0} max={99} value={reserve} onChange={e => setReserve(e.target.value)} /></label>
        <label className="field"><span>Cost limit (USD)</span><input type="number" min=".01" step=".01" placeholder="Optional" value={dollars} onChange={e => setDollars(e.target.value)} /></label>
        <label className="field"><span>Token limit</span><input type="number" min="1" placeholder="Optional" value={tokens} onChange={e => setTokens(e.target.value)} /></label>
      </div>
      {!goal && reports > 0 && <p aria-live="polite">{assignments < 1 ? `Allow at least ${reports * 2 + 3} turns for this team.`
        : `After research and planning, up to ${assignments} ${assignments === 1 ? "assignment fits" : "assignments fit"}. Each attempt uses one worker turn and one review turn.`}</p>}
      <AllowanceNote call={call} />
      <p>Ryoni checks reported costs and tokens between calls. A single call can exceed the remaining budget.</p>
      {error && <p role="alert">{error}</p>}
      <Button type="submit" disabled={pending || !goal && !team}>{goal ? "Save limits" : "Start research"}<ArrowRightIcon /></Button>
    </div>
  </form>;
}
