import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { VisionAppNotes, VisionMemory } from "../vision-api";
import { said } from "../components/computer-task";
import { Button } from "../ui/button";
import { ChoiceSelect } from "../ui/choice-select";
import { SettingsGroup } from "../ui/settings-group";
import { ask, Confirmed, Problem, Row, Toggle, type Page } from "./settings-parts";
import { useApps } from "./settings-safety";

function Remembered({ page }: { page: Page }) {
  const [kept, setKept] = useState<VisionMemory[]>();
  const [error, setError] = useState("");
  const read = useCallback(async () => {
    try { setKept((await ask({ op: "vision-memory" })).visionMemory ?? []); }
    catch (cause) { setError(said(cause, "Could not read what Oni remembers.")); }
  }, []);
  useEffect(() => { void read(); }, [read]);
  async function remove(id?: string) {
    const reply = await ask({ op: "vision-memory-remove", id });
    if (reply.visionMemory) setKept(reply.visionMemory);
    else await read();
  }
  return <SettingsGroup>
    <Toggle page={page} id="vision-remember" name="remember" label="Remember my preferences and recent tasks"
      help="Kept on this computer. A short summary goes to the model with each request." />
    {kept && !kept.length && <p className="settings-row vision-empty">Say “remember that I prefer dark mode” and it is kept here.</p>}
    {!!kept?.length && <ul className="vision-list" aria-label="What Oni remembers">
      {kept.map(memory => <li key={memory.id}>
        <span><span>{memory.text}</span><small>{memory.kind === "preference" ? "Preference" : "Recent task"}</small></span>
        <Button type="button" size="sm" variant="ghost-muted" aria-label={`Delete: ${memory.text}`}
          onClick={() => { setError(""); void remove(memory.id).catch(cause => setError(said(cause, "Could not delete this."))); }}>Delete</Button>
      </li>)}
    </ul>}
    {!!kept?.length && <div className="vision-foot">
      <Confirmed label="Delete all" title="Delete what Oni remembers?" description="Every preference and recent task is deleted. This cannot be undone." run={() => remove()} />
    </div>}
    {error && <div className="settings-row"><Problem>{error}</Problem></div>}
  </SettingsGroup>;
}

function Notes() {
  const { apps, problem } = useApps();
  const [notes, setNotes] = useState<VisionAppNotes[]>([]);
  const [app, setApp] = useState("");
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [adding, setAdding] = useState(false);
  useEffect(() => {
    void ask({ op: "vision-notes" }).then(reply => setNotes(reply.visionNotes ?? []), cause => setError(said(cause, "Could not read your notes.")));
  }, []);
  async function add(event: FormEvent) {
    event.preventDefault();
    const name = apps?.find(item => item.id === app)?.name;
    if (!name || !text.trim()) return setError(name ? "Write the note first." : "Choose the app the note is for.");
    setAdding(true);
    setError("");
    try {
      setNotes((await ask({ op: "vision-notes-add", app, name, text: text.trim() })).visionNotes ?? []);
      setText("");
    } catch (cause) { setError(said(cause, "Could not add the note.")); }
    finally { setAdding(false); }
  }
  async function remove(of: string, id: string) {
    setError("");
    try { setNotes((await ask({ op: "vision-notes-remove", app: of, id })).visionNotes ?? []); }
    catch (cause) { setError(said(cause, "Could not delete the note.")); }
  }
  return <SettingsGroup data-setting="vision-notes">
    <form className="vision-note-form" onSubmit={event => void add(event)}>
      <ChoiceSelect aria-label="App the note is for" value={app} onValueChange={setApp} disabled={!apps?.length}>
        <option value="">{!apps ? "Looking for apps…" : apps.length ? "Choose an app" : "No apps found"}</option>
        {apps?.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </ChoiceSelect>
      <input aria-label="Note" maxLength={200} placeholder="Sign my emails with just my first name" value={text} onChange={event => setText(event.target.value)} />
      <Button type="submit" size="sm" disabled={adding}>Add</Button>
      <Problem>{error || problem}</Problem>
    </form>
    {notes.map(group => <ul className="vision-list" key={group.app} aria-label={`Notes for ${group.name}`}>
      <li className="vision-list-title" aria-hidden="true">{group.name}</li>
      {group.notes.map(note => <li key={note.id}>
        <span><span>{note.text}</span></span>
        <Button type="button" size="sm" variant="ghost-muted" aria-label={`Delete: ${note.text}`} onClick={() => void remove(group.app, note.id)}>Delete</Button>
      </li>)}
    </ul>)}
  </SettingsGroup>;
}

export function Memory({ page }: { page: Page }) {
  const { errors, save } = page;
  return <>
    <h2 className="settings-subtitle">What Oni remembers</h2>
    <Remembered page={page} />

    <div className="settings-section-heading">
      <h2>Notes for one app</h2>
      <p>Oni follows these only while that app is in use. They never lift a safety rule.</p>
    </div>
    <Notes />

    <h2 className="settings-subtitle">History</h2>
    <SettingsGroup>
      <Toggle page={page} id="vision-history" name="history" label="Keep a history" help="The tasks you gave Oni and what it did. Typed text is only counted." />
      <Row label="Delete history" help="Removes every task listed on the Oni Vision page.">
        <Confirmed label="Delete history" action="Delete" title="Delete the history?" description="Every task in the list is deleted. This cannot be undone."
          run={() => ask({ op: "vision-history-remove" })} />
      </Row>
    </SettingsGroup>
    <SettingsGroup>
      <Row id="vision-intro" label="Run the introduction again" help="Turns Oni Vision off until you have been through it." error={errors["vision-intro"]}>
        <Confirmed label="Run again" action="Turn off and run again" title="Run the introduction again?"
          description="Oni Vision turns off and asks again who may get your screen. The Oni Vision page starts over."
          run={async () => { if (!await save({ enabled: false, agreed: [] }, "vision-intro")) throw new Error("Could not save this. Try again."); }} />
      </Row>
    </SettingsGroup>
  </>;
}
