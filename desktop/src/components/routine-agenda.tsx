import { CalendarCheckIcon, CalendarDotsIcon, ClockCounterClockwiseIcon, PlayIcon, PlusIcon } from "@phosphor-icons/react";
import { calendarDay, dayKey, routineDateLabel } from "../lib/calendar";
import { routineLabel, type Run } from "../model";
import { BotPortrait, characterOf } from "../ui/bot-portrait";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { timerSchedule } from "./bot-timer";
import { nextScheduled, scheduleState, scheduleTime, type ScheduleEntry } from "./routine-entries";

export type AgendaView = "Upcoming" | "Day" | "All";
const agendaTabs: AgendaView[] = ["Upcoming", "Day", "All"];
const shortDate = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" });
const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone.replaceAll("_", " ");

export type ScheduleActions = {
  edit: (entry: ScheduleEntry) => void;
  toggle: (entry: ScheduleEntry, enabled: boolean) => void;
  run: (entry: ScheduleEntry) => void;
  add: (date: Date, time?: string) => void;
  openRun: (run: Run) => void;
};

export interface RecentScheduleRun { run: Run; botName: string; title: string; result?: string }

function dayLabel(date: Date, today: Date) {
  const key = dayKey(date);
  if (key === dayKey(today)) return "Today";
  if (key === dayKey(calendarDay(today, 1))) return "Tomorrow";
  return shortDate.format(date);
}

export function RoutineAgenda({ entries, dayEntries, recent, selected, today, view, changeView, clearFilter, chooseDay, actions, timerPending }: {
  entries: ScheduleEntry[];
  dayEntries: ScheduleEntry[];
  recent: RecentScheduleRun[];
  selected: Date;
  today: Date;
  view: AgendaView;
  changeView: (view: AgendaView) => void;
  clearFilter?: () => void;
  chooseDay: (date: Date) => void;
  actions: ScheduleActions;
  timerPending: boolean;
}) {
  const upcoming = nextScheduled(entries);
  const rows = view === "Day" ? dayEntries : view === "All" ? entries : upcoming.map(({ entry }) => entry);
  const dateLabel = routineDateLabel(selected);
  const title = view === "Day" ? dateLabel : view === "All" ? "All automations" : "Upcoming runs";
  return <aside className="calendar-agenda" aria-label="Schedule details">
    <div className="calendar-agenda-toolbar">
      <h3>Agenda</h3>
      <div className="calendar-segments" role="group" aria-label="Agenda view">
        {agendaTabs.map(tab => <Button key={tab} type="button" size="compact" aria-pressed={view === tab}
          variant={view === tab ? "secondary" : "ghost-muted"} onClick={() => changeView(tab)}>{tab}</Button>)}
      </div>
    </div>
    <section className="calendar-agenda-list" aria-label={title}>
      <div className="calendar-agenda-heading"><h3>{title}</h3><span>{rows.length}</span></div>
      {rows.length ? <ul>
        {rows.map((entry, index) => {
          const state = scheduleState(entry);
          const at = view === "Upcoming" ? upcoming[index].at : undefined;
          const when = at ? clock.format(at) : view === "Day" ? scheduleTime(entry, selected)
            : entry.routine ? routineLabel(entry.routine) : timerSchedule(entry.timer);
          return <li key={entry.key} className="calendar-agenda-item">
            <button type="button" className="calendar-agenda-open" onClick={() => actions.edit(entry)} title={entry.title}>
              <BotPortrait character={characterOf(entry.bot)} />
              <span><strong>{entry.title}</strong><small>{entry.bot.name}</small></span>
            </button>
            <div className="calendar-agenda-meta">
              {at ? <time dateTime={new Date(at).toISOString()}>{dayLabel(new Date(at), today)} <b>{when}</b></time> : <span>{when}</span>}
              {state !== "Enabled" && <small>{state}</small>}
            </div>
            {at ? <Button size="icon-xs" variant="ghost-muted" title="Show in calendar"
              aria-label={`Show ${entry.title} on ${routineDateLabel(new Date(at))}`}
              onClick={() => chooseDay(calendarDay(new Date(at)))}><CalendarDotsIcon /></Button>
              : entry.routine?.goalId ? <Button size="xs" variant="ghost-muted" onClick={() => actions.edit(entry)}>Goal</Button>
              : <div className="calendar-agenda-actions">
                <Switch aria-label={`Enable automation for ${entry.title}`} checked={state === "Enabled"}
                  disabled={entry.timer ? timerPending : state === "Complete" || !entry.task.action}
                  onCheckedChange={enabled => actions.toggle(entry, enabled)} />
                {entry.routine && <Button size="icon-xs" variant="ghost-muted" title="Run automation now"
                  aria-label={`Run ${entry.title}`} disabled={!entry.task.action} onClick={() => actions.run(entry)}><PlayIcon /></Button>}
              </div>}
          </li>;
        })}
      </ul> : <div className="calendar-empty">
        <span className="calendar-empty-icon"><CalendarCheckIcon size={21} /></span>
        <div><strong>{view === "Day" ? "No automations on this date" : view === "All" || !entries.length
          ? "No automations scheduled" : "No upcoming runs"}</strong>
          <p>{view === "Day" ? "Choose another day or schedule a bot task here." : entries.length
            ? "See paused or completed schedules in All." : "Give a bot a task to run on a schedule."}</p>
        </div>
        {view === "Upcoming" && entries.length > 0 ?
          <Button size="compact" variant="outline" onClick={() => changeView("All")}>View all</Button> :
          <div className="calendar-empty-actions">
            <Button size="compact" variant="outline" onClick={() => actions.add(selected)}><PlusIcon /> Schedule a task</Button>
            {clearFilter && !entries.length && <Button size="compact" variant="ghost-muted" onClick={clearFilter}>Show all bots</Button>}
          </div>}
      </div>}
    </section>
    {!!recent.length && <section className="calendar-history" aria-label="Recent runs">
      <div className="calendar-agenda-heading"><h3>Recent runs</h3></div>
      <ul>
        {recent.map(({ run, botName, title, result }) => <li key={run.id}>
          <button type="button" className="calendar-history-open" onClick={() => actions.openRun(run)}>
            <ClockCounterClockwiseIcon size={15} aria-hidden="true" />
            <span><strong>{title}</strong><small>{result ? `${botName} · ${result}` : botName}</small></span>
            <time dateTime={new Date(run.at).toISOString()} title={shortDate.format(new Date(run.at))}>{dayLabel(new Date(run.at), today)}</time>
            <span className="calendar-history-result" data-failed={run.failed || undefined}>{run.failed ? "Failed" : "Done"}</span>
          </button>
        </li>)}
      </ul>
    </section>}
    <div className="calendar-timezone">{timeZone}</div>
  </aside>;
}
