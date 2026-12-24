import { useState } from "react";
import { MagnifyingGlassIcon } from "@phosphor-icons/react";
import { controllerBotId, takesTasks, type Bot } from "../model";
import { cleanupLabel, cleanupOptions, defaultCleanupMinutes, type TeamMember, type WorkerTeam } from "../team-api";
import type { EngineCall } from "../engine-api";
import { BotPortrait } from "../ui/bot-portrait";
import { characterOf } from "../bot-characters";
import { Button } from "../ui/button";
import { ChoiceSelect } from "../ui/choice-select";
import { Overlay } from "../ui/overlay";

export function TeamFace({ bot, working }: { bot?: Bot; working?: boolean }) {
  return bot ? <BotPortrait character={characterOf(bot)} working={working} /> : null;
}

export function TeamCleanupField({ value, change }: { value: number; change: (minutes: number) => void }) {
  return <div className="team-lifetime">
    <span>After the last goal</span>
    <ChoiceSelect compact aria-label="After the last goal" value={String(value)} onValueChange={v => change(Number(v))}>
      {cleanupOptions.map(minutes => <option key={minutes} value={String(minutes)}>
        {minutes ? "Delete team after " + cleanupLabel(minutes) : "Keep team"}
      </option>)}
    </ChoiceSelect>
  </div>;
}

export function TeamEditor({ close, saved, team, bots, call }: {
  close: () => void; saved: (id: string) => void; team?: WorkerTeam; bots: Bot[]; call: EngineCall;
}) {
  const [name, setName] = useState(team?.name ?? "");
  const [members, setMembers] = useState<TeamMember[]>(team?.members ?? []);
  const [cleanupMinutes, setCleanup] = useState(team ? team.cleanupMinutes ?? 0 : defaultCleanupMinutes);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const workers = bots.filter(bot => takesTasks(bot) || bot.id !== controllerBotId && team?.members.some(row => row.botId === bot.id));
  const results = workers.filter(bot => [bot.name, bot.jobTitle, bot.purpose].some(field => field?.toLowerCase().includes(query.toLowerCase().trim())));
  const ready = !!name.trim() && members.length >= 2 && members.length <= 24;
  return <Overlay open title={team ? "Edit team" : "New worker team"} close={close}
    footer={<><Button variant="outline" onClick={close}>Cancel</Button>
      <Button form="worker-team-editor" type="submit" disabled={!ready || pending}>{team ? "Save team" : "Create team"}</Button></>}>
    <form className="goal-form team-editor" id="worker-team-editor" onSubmit={async e => {
      e.preventDefault();
      if (!ready || pending) return;
      setPending(true);
      const result = await call({ op: "team-save", id: team?.id, name, members, cleanupMinutes });
      setPending(false);
      if (result?.teamId) saved(result.teamId);
      else setError(result?.teamError || "Could not save this team.");
    }}>
      <label className="field"><span>Team name</span><input autoFocus required maxLength={70} placeholder="Name your team" value={name} onChange={e => setName(e.target.value)} /></label>
      <div className="team-roster">
        <div className="team-roster-filter"><MagnifyingGlassIcon /><input type="search" aria-label="Search workers" value={query}
          placeholder="Find workers" onChange={event => setQuery(event.target.value)} /><span>{members.length} selected</span></div>
        <ul className="member-list">{results.map(bot => {
          const member = members.find(m => m.botId === bot.id);
          return <li key={bot.id} data-selected={!!member || undefined}>
            <label><input type="checkbox" aria-label={bot.name} checked={!!member} disabled={!member && members.length >= 24}
              onChange={() => setMembers(member ? members.filter(m => m !== member) : [...members, { botId: bot.id, research: false }])} />
              <TeamFace bot={bot} /><strong>{bot.name}</strong></label>
            {member && <label><input type="checkbox" aria-label={bot.name + " research only"} checked={member.research}
              onChange={() => setMembers(members.map(m => m === member ? { ...m, research: !m.research } : m))} /> Research only</label>}
          </li>;
        })}</ul>
        {!results.length && <p>{workers.length < 2 ? "Create at least two workers in Bots or ask Controller to hire them." : "No matching workers"}</p>}
      </div>
      <p>Choose 2–24 workers. Members share this chat. Researchers gather evidence before other workers start.</p>
      <TeamCleanupField value={cleanupMinutes} change={setCleanup} />
      <p>{cleanupMinutes ? "Workers stay. Completed goals keep a read-only copy of their team chat." : "This team stays available for future goals."}
        {team && " Existing goals keep their original assignments."}</p>
      {error && <p role="alert">{error}</p>}
    </form>
  </Overlay>;
}
