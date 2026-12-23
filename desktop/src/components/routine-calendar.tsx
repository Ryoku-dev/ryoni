import { CalendarDotsIcon, CaretLeftIcon, CaretRightIcon, PauseIcon, PlusIcon } from "@phosphor-icons/react";
import { useMemo, useState } from "react";
import { calendarDay, calendarDays, calendarTitle, dayKey, repeatedRuns, routineDateLabel, stepCalendar, type CalendarView } from "../lib/calendar";
import { runResultLine } from "../lib/routine-results";
import type { Bot, Routine, Run, Task, Thread } from "../model";
import { BotPortrait, characterOf } from "../ui/bot-portrait";
import { Button } from "../ui/button";
import { ChoiceSelect } from "../ui/choice-select";
import type { UserTimer } from "../bot-automation-api";
import { RoutineWeek } from "./routine-week";
import { RoutineAgenda, type AgendaView, type ScheduleActions } from "./routine-agenda";
import { recentRoutineRuns, scheduleEntries, scheduleState, scheduleTime, scheduledOn, type ScheduleEntry } from "./routine-entries";

const views: CalendarView[] = ["Month", "Week", "Day"];
const weekdayFormat = new Intl.DateTimeFormat(undefined, { weekday: "short" });

interface RoutineCalendarProps {
  bots: Bot[];
  botFilter: string;
  filterByBot: (botId: string) => void;
  routines: Routine[];
  tasks: Task[];
  recentRuns: Run[];
  threads: Thread[];
  timers: Record<string, UserTimer | undefined>;
  timerPending: boolean;
  actions: ScheduleActions;
}

function CalendarEvent({ entry, date, open, repeat }: { entry: ScheduleEntry; date: Date; open: () => void; repeat?: boolean }) {
  const state = scheduleState(entry);
  const when = scheduleTime(entry, date);
  // A run that repeats one already named in the month shows as its time; the full name is in the title.
  return <button type="button" className="calendar-event" data-inactive={state !== "Enabled" || undefined} data-paused={state === "Paused" || undefined}
    data-repeat={repeat || undefined} title={`${entry.title} · ${entry.bot.name} · ${when}${state === "Paused" ? " · Paused" : ""}`}
    aria-label={`${entry.title}, ${entry.bot.name}, ${when}${state !== "Enabled" ? `, ${state}` : ""}`} onClick={open}>
    <BotPortrait character={characterOf(entry.bot)} />
    <span className="calendar-event-title">{entry.title}</span>
    <span className="calendar-event-time">{state === "Paused" ? state : when}</span>
    {state === "Paused" && <PauseIcon className="calendar-event-pause" size={12} weight="fill" aria-hidden="true" />}
  </button>;
}

export function RoutineCalendar({ bots, botFilter, filterByBot, routines, tasks, recentRuns, threads, timers, timerPending, actions }: RoutineCalendarProps) {
  const today = calendarDay(new Date());
  const [anchor, setAnchor] = useState(today);
  const [selected, setSelected] = useState(today);
  const [view, setView] = useState<CalendarView>("Month");
  const [agendaView, setAgendaView] = useState<AgendaView>("Upcoming");
  const visibleBots = useMemo(() => botFilter ? bots.filter(bot => bot.id === botFilter) : bots, [bots, botFilter]);
  const entries = useMemo(() => scheduleEntries(visibleBots, tasks, routines, timers), [visibleBots, tasks, routines, timers]);
  const days = calendarDays(anchor, view);
  // In a month, what runs every day is said once above the days instead of thirty times inside them.
  const daily = view === "Month" ? entries.filter(entry => days.every(date => scheduledOn([entry], date).length)) : [];
  const plannedDays = days.map(date => ({ date, planned: scheduledOn(entries, date).filter(entry => !daily.includes(entry)) }));
  const dayEntries = scheduledOn(entries, selected);
  const repeats = view === "Month" ? repeatedRuns(plannedDays) : new Set<string>();
  const renderEvent = (entry: ScheduleEntry, date: Date) =>
    <CalendarEvent key={entry.key} entry={entry} date={date} open={() => actions.edit(entry)} repeat={repeats.has(`${dayKey(date)}|${entry.key}`)} />;
  const addOn = (date: Date, time?: string) => {
    showDate(date);
    actions.add(date, time);
  };
  const recent = recentRoutineRuns(recentRuns, routines, botFilter).slice(0, 6).flatMap(run => {
      const bot = visibleBots.find(item => item.id === run.botId);
      const task = tasks.find(item => item.id === run.taskId);
      return bot && task ? [{ run, botName: bot.name, title: task.title, result: runResultLine(run, threads) }] : [];
    });

  function showDate(date: Date, inspect = false) {
    setAnchor(date);
    setSelected(date);
    if (inspect || view === "Day") setAgendaView("Day");
  }

  function changeView(value: CalendarView) {
    setAnchor(selected);
    setView(value);
    if (value === "Day") setAgendaView("Upcoming");
  }

  return <section className="routine-calendar" aria-label="Automation calendar" data-view={view}>
    <div className="calendar-toolbar">
      <div className="calendar-navigation">
        <h2 aria-live="polite">{calendarTitle(anchor, view, days)}</h2>
        <div className="calendar-arrows">
          <Button size="icon-sm" variant="ghost-muted" aria-label={`Previous ${view.toLowerCase()}`}
            onClick={() => showDate(stepCalendar(anchor, view, -1))}><CaretLeftIcon /></Button>
          <Button size="icon-sm" variant="ghost-muted" aria-label={`Next ${view.toLowerCase()}`}
            onClick={() => showDate(stepCalendar(anchor, view, 1))}><CaretRightIcon /></Button>
        </div>
        <Button size="compact" variant="outline" onClick={() => showDate(today)}>Today</Button>
      </div>
      <div className="calendar-toolbar-actions">
        <div className="calendar-segments" role="group" aria-label="Calendar view">
          {views.map(value => <Button key={value} size="compact" variant={view === value ? "secondary" : "ghost-muted"}
            aria-pressed={view === value} onClick={() => changeView(value)}>{value}</Button>)}
        </div>
        <ChoiceSelect className="calendar-bot-filter" value={botFilter} aria-label="Filter by bot" onValueChange={filterByBot}>
          <option value="">All bots</option>
          {bots.map(bot => <option key={bot.id} value={bot.id}>{bot.name}</option>)}
        </ChoiceSelect>
        <Button size="sm" variant="outline" disabled={!bots.length} onClick={() => actions.add(selected)}><PlusIcon /> New automation</Button>
      </div>
    </div>
    <div className="calendar-workspace">
      {view === "Week" && <RoutineWeek days={plannedDays} today={today} selected={selected}
        chooseDay={date => showDate(date, true)} add={addOn} renderEvent={renderEvent} />}
      {view === "Day" ? <div className="calendar-day-view" aria-label="Selected day">
        <header><h3>{routineDateLabel(selected)}</h3><span>{dayEntries.length} scheduled</span></header>
        {dayEntries.length ? <div className="calendar-day-events">
          {dayEntries.map(entry => renderEvent(entry, selected))}
        </div> : <div className="calendar-empty calendar-day-empty">
          <CalendarDotsIcon size={24} />
          <div><strong>No automations on this date</strong><p>Use the arrows to check another day.</p></div>
          <Button size="compact" variant="outline" onClick={() => actions.add(selected)}><PlusIcon /> Schedule a task</Button>
        </div>}
      </div> : <div className="calendar-grid" data-compact-week={view === "Week" || undefined}>
        {daily.length > 0 && <div className="calendar-daily"><span>Every day</span>{daily.map(entry => renderEvent(entry, today))}</div>}
        <div className="calendar-weekdays" aria-hidden="true">
          {days.slice(0, 7).map(date => <span key={dayKey(date)}>{weekdayFormat.format(date)}</span>)}
        </div>
        <ul className="calendar-days" aria-label={`${view} days`}>
          {plannedDays.map(({ date, planned }) => {
            const key = dayKey(date);
            const limit = view === "Month" ? 3 : 7;
            const isToday = key === dayKey(today);
            const isSelected = key === dayKey(selected);
            return <li key={key} className="calendar-day" data-selected={isSelected || undefined}
              data-outside={view === "Month" && date.getMonth() !== anchor.getMonth() || undefined}
              data-past={key < dayKey(today) || undefined}>
              <div className="calendar-day-header">
                <button className="calendar-date" type="button" aria-current={isToday ? "date" : undefined} aria-pressed={isSelected}
                  aria-label={`${routineDateLabel(date)}, ${planned.length} ${planned.length === 1 ? "automation" : "automations"}`}
                  onClick={() => showDate(date, true)}>
                  {view === "Week" && <span>{weekdayFormat.format(date)}</span>}<strong>{date.getDate()}</strong>
                </button>
                <Button className="calendar-date-add" size="icon-xs" variant="ghost-muted" title="Schedule on this date"
                  aria-label={`Schedule on ${routineDateLabel(date)}`} onClick={() => addOn(date)}><PlusIcon /></Button>
              </div>
              {planned.length > 0 && <div className="calendar-cell-events">
                {planned.slice(0, limit).map(entry => renderEvent(entry, date))}
                {planned.length > limit && <Button className="calendar-more-events" size="xs" variant="ghost-muted"
                  onClick={() => showDate(date, true)}>+{planned.length - limit} more</Button>}
              </div>}
            </li>;
          })}
        </ul>
      </div>}
      <RoutineAgenda entries={entries} dayEntries={dayEntries} recent={recent} selected={selected} today={today} view={agendaView}
        changeView={setAgendaView} clearFilter={botFilter ? () => filterByBot("") : undefined} chooseDay={date => showDate(date, true)} actions={actions} timerPending={timerPending} />
    </div>
  </section>;
}
