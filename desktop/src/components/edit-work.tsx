import { useState, type FormEvent } from "react";
import { ArrowLeftIcon, PlayIcon } from "@phosphor-icons/react";
import { cadences, routineDestination, weekdays, type Bot, type Cadence, type Routine, type Task } from "../model";
import { nextRoutineOccurrence, scheduleError } from "../lib/automation-timing";
import { pausedRunWords, routineLimit } from "../lib/bot-runs";
import { unsavedRoutine } from "../lib/bot-routines";
import { BotPortrait, characterOf } from "../ui/bot-portrait";
import { ChoiceSelect } from "../ui/choice-select";
import { Button } from "../ui/button";
import { Overlay } from "../ui/overlay";
import { Textarea } from "../ui/textarea";

function nextRun(draft: Routine, owner?: Bot) {
  if (owner?.paused) return "This bot is paused. Resume it to run scheduled tasks.";
  if (draft.paused) return "Paused until you turn it on.";
  if (window.ryoni?.currentEnvironment()) return "Runs in the remote workspace’s time zone.";
  if (draft.cadence === "RRULE" || draft.cadence === "Cron") return "Uses this computer’s time zone.";
  const at = nextRoutineOccurrence(draft, Date.now());
  return at ? "Next run · " + new Date(at).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric",
    hour: "numeric", minute: "2-digit", timeZoneName: "short" }) : "Choose a future run time.";
}

export function RoutineEditor({ routine, tasks, owner, owners, initialPrompt = "", existing, close, save, remove, run, resume }: {
  routine: Routine; tasks: Task[]; owner?: Bot; owners?: Bot[]; initialPrompt?: string; existing: boolean; close: () => void;
  save: (routine: Routine, title?: string, prompt?: string) => Promise<boolean>; remove: () => void;
  /** Start this routine now. Only offered once the automation has a task of its own to run. */
  run?: () => Promise<unknown> | void; resume?: () => void;
}) {
  const [draft, setDraft] = useState(routine);
  const initialTitle = initialPrompt.trim().split("\n", 1)[0].slice(0, 80);
  const [title, setTitle] = useState(() => tasks.find(task => task.id === routine.taskId)?.title ?? initialTitle);
  const [prompt, setPrompt] = useState(() => tasks.find(task => task.id === routine.taskId)?.detail ?? initialPrompt);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [starting, setStarting] = useState(false);
  const ownerTasks = owners ? tasks.filter(task => task.botId === draft.botId) : tasks;
  const selected = ownerTasks.find(task => task.id === draft.taskId);
  const assigned = owner ?? owners?.find(item => item.id === draft.botId);
  const fromChat = !!initialPrompt && !selected;
  const editablePrompt = !selected || selected.action !== "storage-review";
  const tooLong = editablePrompt && prompt.trim().length > 12000;
  const expression = draft.cadence === "Cron" || draft.cadence === "RRULE";
  const update = (patch: Partial<Routine>) => setDraft(value => ({ ...value, ...patch }));
  // Run now starts the saved routine, so it waits for the form to match what is saved.
  const savedTask = tasks.find(task => task.id === routine.taskId);
  const unsaved = unsavedRoutine(routine, draft) || (editablePrompt && !!savedTask && (title !== savedTask.title || prompt !== savedTask.detail));
  async function runNow() {
    if (starting || unsaved) return;
    setStarting(true);
    try { await run?.(); } finally { setStarting(false); }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (tooLong || saving) return;
    if (!draft.botId) { setError("Choose a bot for this automation."); return; }
    const invalid = scheduleError(draft);
    if (invalid) { setError(invalid); return; }
    setSaving(true);
    setError("");
    try {
      if (!await save(draft, editablePrompt ? title : undefined, editablePrompt ? prompt : undefined)) setError("Could not save this automation.");
    } finally { setSaving(false); }
  }

  return (
    <Overlay title={existing ? "Edit automation" : fromChat ? "Schedule this prompt" : "New automation"} open close={() => { if (!saving) close(); }} footer={
      <>
        <Button variant="ghost-muted" className="mr-auto" disabled={saving} onClick={close}><ArrowLeftIcon /> Back</Button>
        {/* A routine with a task can be proved cheaply, and a grey button has to say what unblocks it. */}
        {existing && selected && <>
          {assigned?.paused && <span className="routine-run-note">{pausedRunWords(assigned.name)}</span>}
          {assigned?.paused && resume && <Button variant="outline" size="sm" onClick={resume}><PlayIcon weight="fill" /> Resume</Button>}
          {unsaved && !assigned?.paused && <span className="routine-run-note">Save to run these changes</span>}
          <Button variant="outline" disabled={!!assigned?.paused || unsaved || starting} onClick={() => void runNow()}><PlayIcon weight="fill" /> {starting ? "Starting…" : "Run now"}</Button>
        </>}
        {existing && <Button variant="ghost-destructive" disabled={saving} onClick={remove}>Delete automation</Button>}
        <Button form="routine-editor" type="submit" disabled={saving || tooLong || !draft.botId || (editablePrompt && (!title.trim() || !prompt.trim()))}>{saving ? "Saving…" : "Save automation"}</Button>
      </>
    }>
      <form id="routine-editor" className="settings-fields" onSubmit={submit}>
        {assigned && <div className="profile-preview">
          <BotPortrait character={characterOf(assigned)} />
          <div><strong>{assigned.name}</strong><p role="status">{nextRun(draft, assigned)}</p>
            {routineLimit(assigned) && <p>{routineLimit(assigned)}</p>}</div>
        </div>}
        {owners && <label className="field"><span>Assigned bot</span>
          <ChoiceSelect aria-label="Assigned bot" value={draft.botId} onValueChange={botId => {
            update({ botId, taskId: "" });
            if (selected) { setTitle(""); setPrompt(""); }
          }}>
            <option value="" disabled>Choose a bot</option>
            {owners.map(owner => <option value={owner.id} key={owner.id}>{owner.name}</option>)}
          </ChoiceSelect>
        </label>}
        {!!ownerTasks.length && <label className="field"><span>Task</span>
          <ChoiceSelect aria-label="Task" value={draft.taskId} onValueChange={selectedValue => {
            const task = ownerTasks.find(item => item.id === selectedValue);
            update({ taskId: task?.id ?? "" }); setTitle(task?.title ?? initialTitle); setPrompt(task?.detail ?? initialPrompt);
          }}>
            <option value="">New bot prompt</option>
            {ownerTasks.map(task => <option key={task.id} value={task.id}>{task.title}</option>)}
          </ChoiceSelect>
        </label>}
        {editablePrompt && <>
          <label className="field"><span>Name</span><input autoFocus required maxLength={100} value={title} onChange={event => setTitle(event.target.value)} /></label>
          <label className="field"><span>Prompt</span><Textarea required rows={3} maxLength={12000} value={prompt} onChange={event => setPrompt(event.target.value)} />
            {fromChat && <small>Only the prompt text is copied. Include any context the bot will need each time.</small>}
            {tooLong && <small role="alert">Shorten the prompt to 12,000 characters.</small>}
          </label>
        </>}
        <div className="field-pair">
          <label className="field"><span>Repeat</span>
            <ChoiceSelect aria-label="Repeat" value={draft.cadence} onValueChange={selectedValue => update({ cadence: selectedValue as Cadence })}>
              {cadences.map(cadence => <option key={cadence}>{cadence}</option>)}
            </ChoiceSelect>
          </label>
          {draft.cadence !== "Hourly" && !expression && <label className="field"><span>Time</span>
            <input type="time" required value={draft.time} onChange={event => update({ time: event.target.value })} />
          </label>}
        </div>
        {expression && <label className="field"><span>{draft.cadence === "Cron" ? "Cron expression" : "Recurrence rule"}</span>
          <input required maxLength={240} spellCheck={false} placeholder={draft.cadence === "Cron" ? "0 9 * * 1-5" : "FREQ=DAILY;BYHOUR=9;BYMINUTE=0"}
            value={draft.expression ?? ""} onChange={event => update({ expression: event.target.value })} />
        </label>}
        {draft.cadence === "Weekly" && <label className="field"><span>Day</span>
          <ChoiceSelect aria-label="Day" value={draft.day} onValueChange={selectedValue => update({ day: selectedValue })}>
            {weekdays.map(day => <option key={day}>{day}</option>)}
          </ChoiceSelect>
        </label>}
        <div className="field-pair">
          <label className="field"><span>Start date</span>
            <input type="date" required={draft.cadence === "Once" || draft.cadence === "RRULE"} value={draft.startsOn ?? ""} onChange={event => update({ startsOn: event.target.value || undefined })} />
          </label>
          <label className="field"><span>Results</span><ChoiceSelect aria-label="Results" value={draft.destination ?? "thread"}
            onValueChange={selectedValue => update({ destination: routineDestination(selectedValue) })}>
            <option value="thread">Task conversation or bot Home Chat</option><option value="new">New conversation for each run</option>
            <option value="inbox">Inbox, with each run in its own conversation</option>
          </ChoiceSelect></label>
        </div>
        <label className="check-field"><input type="checkbox" checked={draft.paused} onChange={event => update({ paused: event.target.checked })} /> Save as paused</label>
        {error && <small role="alert">{error}</small>}
      </form>
    </Overlay>
  );
}
