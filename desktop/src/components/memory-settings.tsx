import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { EngineCall } from "../engine-api";
import { markGone, type LearnedItem, type LearningReply, type LearningState } from "../learning-api";
import { ago } from "../lib/relative-time";
import { doctorBotId, type Bot } from "../model";
import { changedMeanwhile, sharedMemoryLimit, type SharedNotes } from "../shared-memory-api";
import { Button } from "../ui/button";
import { ChoiceSelect } from "../ui/choice-select";
import { SettingsGroup } from "../ui/settings-group";
import { SettingsSkeleton } from "../ui/skeleton";
import { Switch } from "../ui/switch";
import { LearnedLine, learnedText } from "./chat/learned-lines";
import { LearnedSkillDialog, skillPlace, skillUse } from "./learned-skill";
import "./memory-settings.css";

type Store = "you" | "project" | "chat" | "journal";
type Saved = { error?: string; text?: string };
type Draft = { text: string; base: string; error?: string };
// Words that could not be saved stay here when the page closes, and are back when it opens.
const drafts = new Map<string, Draft>();
const nameOf = (cwd: string) => cwd.split("/").filter(Boolean).at(-1) ?? cwd;

/** Notes as text. They save when the owner leaves the field, and never over something newer. */
export function NoteField({ id, label, title, text, hint, placeholder, limit = sharedMemoryLimit, save }: {
  id: string; label: string; title?: string; text: string; hint: string; placeholder?: string; limit?: number;
  save: (text: string, expected?: string) => Promise<Saved>;
}) {
  const [draft, setDraft] = useState(() => drafts.get(id));
  const [status, setStatus] = useState<"" | "saving" | "saved">("");
  const busy = useRef(false);
  const conflict = !!draft && draft.base !== text && status !== "saving";
  function edit(next?: Draft) {
    if (next) drafts.set(id, next); else drafts.delete(id);
    setDraft(next);
  }
  async function commit(over = false) {
    const now = drafts.get(id);
    if (!now || busy.current || now.base !== text && !over) return;
    if (now.text.trim() === text) return edit();
    busy.current = true;
    setStatus("saving");
    const { error, text: kept = now.text.trim() } = await save(now.text, over ? undefined : now.base);
    busy.current = false;
    const typed = drafts.get(id) ?? now;
    edit(error ? { ...typed, error } : typed.text === now.text ? undefined : { text: typed.text, base: kept });
    setStatus(error ? "" : "saved");
  }
  const latest = useRef(commit);
  useEffect(() => { latest.current = commit; });
  // Closing Settings with Escape leaves no blur behind.
  useEffect(() => () => void latest.current(), []);
  return <div className="memory-note">
    {title && <p className="memory-note-title">{title}</p>}
    {conflict && <div className="document-conflict" role="alert">
      <p>{changedMeanwhile} This is saved now, and yours is below.</p>
      <pre>{text || "(Empty)"}</pre>
      <Button variant="outline" size="xs" onClick={() => edit()}>Use the saved text</Button>
      <Button variant="ghost-muted" size="xs" onClick={() => void commit(true)}>Keep mine</Button>
    </div>}
    <textarea aria-label={label} value={draft?.text ?? text} maxLength={limit} placeholder={placeholder} spellCheck
      onChange={event => { setStatus(""); edit({ text: event.target.value, base: draft?.base ?? text }); }} onBlur={() => void commit()} />
    <p className="memory-note-foot">{draft?.error && !conflict ? <span role="alert">Not saved. {draft.error}</span>
      : <span role="status">{status === "saving" ? "Saving…" : status === "saved" ? "Saved" : hint}</span>}</p>
  </div>;
}

function Change({ item, where, call, undone, open }: { item: LearnedItem; where: string; call: EngineCall; undone: () => void; open?: () => void }) {
  const when = ago(item.at);
  return <div className="memory-change" data-undone={item.undone || undefined}>
    {item.undone ? <p>{learnedText(item)}</p> : <LearnedLine item={item} call={call} undone={undone} open={open} />}
    <small>{[item.undone && "Undone", where, when].filter(Boolean).join(" · ")}</small>
  </div>;
}

/** Everything Ryoni remembers and learned, in one place. A bot's own notes stay in that bot's settings. */
export function MemorySettings({ call, project, projects = [], bots, openBot }: {
  call: EngineCall; project?: string; projects?: string[]; bots: Bot[]; openBot?: (bot: Bot) => void;
}) {
  const [learning, setLearning] = useState<LearningState>();
  const [shared, setShared] = useState<SharedNotes[]>();
  const [others, setOthers] = useState<LearningReply["learningNotes"]>();
  const [error, setError] = useState("");
  const [picked, setPicked] = useState<string>();
  const [skill, setSkill] = useState<string>();
  const [archived, setArchived] = useState(false);
  const [all, setAll] = useState(false);
  const read = useCallback(() => {
    void call({ op: "shared-memory" }).catch(() => undefined).then(reply => {
      if (reply?.sharedMemory) setShared(reply.sharedMemory);
      setError(reply?.sharedMemory ? "" : "Could not read what Ryoni remembers.");
    });
    void call({ op: "learning-notes" }).then(reply => { if (reply?.learningNotes) setOthers(reply.learningNotes); }, () => undefined);
    void call({ op: "learning-state" }).then(reply => { if (reply?.learning) setLearning(reply.learning); }, () => undefined);
  }, [call]);
  useEffect(() => {
    read();
    // A review can end while this page is open.
    const timer = window.setInterval(() => { if (!document.hidden) read(); }, 10_000);
    return () => window.clearInterval(timer);
  }, [read]);

  const textOf = (store: Store, cwd?: string) => (store === "you" || store === "project" ? shared?.find(note => note.cwd === cwd)
    : others?.find(note => note.store === store && note.cwd === cwd))?.text ?? "";
  const saver = (store: Store, cwd?: string) => async (text: string, expected?: string): Promise<Saved> => {
    const lost = "The engine did not answer. Your text is kept here.";
    if (store === "you" || store === "project") {
      const reply = await call({ op: "shared-memory-save", cwd, text, expected }).catch(() => undefined);
      if (reply?.sharedMemory) setShared(reply.sharedMemory);
      return reply?.sharedMemory ? { error: reply.sharedMemoryError, text: reply.sharedMemory.find(note => note.cwd === cwd)?.text ?? "" } : { error: lost };
    }
    const reply = await call({ op: "learning-notes-save", store, cwd, text, expected }).catch(() => undefined);
    const notes = reply?.learningNotes ?? (await call({ op: "learning-notes" }).catch(() => undefined))?.learningNotes;
    if (notes) setOthers(notes);
    return reply ? { error: reply.learningError, text: notes?.find(note => note.store === store && note.cwd === cwd)?.text ?? "" } : { error: lost };
  };
  const field = (store: Store, props: { label: string; title?: string; hint: string; placeholder?: string; limit?: number }, cwd?: string): ReactNode =>
    <NoteField key={`${store}:${cwd ?? ""}`} id={`${store}:${cwd ?? ""}`} text={textOf(store, cwd)} save={saver(store, cwd)} {...props} />;

  if (!shared) return error ? <SettingsGroup className="memory-page"><p className="memory-problem settings-empty"><span role="alert">{error}</span>
    <Button size="xs" variant="outline" onClick={read}>Try again</Button></p></SettingsGroup> : <SettingsGroup><SettingsSkeleton /></SettingsGroup>;

  const known = [...new Set([...(project ? [project] : []), ...projects, ...shared.flatMap(note => note.cwd ?? []), ...(others ?? []).flatMap(note => note.cwd ?? [])])];
  const cwd = picked ?? known[0];
  const skills = learning?.skills.filter(row => !row.archived) ?? [], put = learning?.skills.filter(row => row.archived) ?? [];
  const items = markGone(learning?.items ?? [], name => !!learning?.skills.some(saved => saved.name === name), item => item.store === "bot" || !others ? undefined
    : textOf(item.store as Store, item.store === "project" || item.store === "journal" ? item.cwd : undefined)), team = bots.filter(bot => bot.id !== doctorBotId);
  const whereOf = (item: LearnedItem) => item.store === "bot" || item.botId ? bots.find(bot => bot.id === item.botId)?.name ?? "A bot" : item.store === "chat" ? "Chat"
    : item.store === "you" ? "About you" : item.cwd ? nameOf(item.cwd) : "Chat";
  const turn = async (on: boolean) => {
    const before = learning;
    if (learning) setLearning({ ...learning, on });
    const reply = await call({ op: "learning-set", on }).catch(() => undefined);
    setLearning(reply?.learning ?? before);
  };
  const row = (item: LearningState["skills"][number]) => <div className="field settings-row" key={`${item.scope}/${item.cwd ?? ""}/${item.name}`}>
    <span>{item.name}<small>{item.description}</small><small>{[skillPlace(item), skillUse(item), item.edited && "Edited by you", item.archived && "Archived"].filter(Boolean).join(" · ")}</small></span>
    <Button size="sm" variant="outline" aria-label={`Open the skill ${item.name}`} onClick={() => setSkill(item.name)}>Open</Button>
  </div>;

  return <>
    <SettingsGroup>
      <div data-setting="learn-chats">
        <label className="field settings-row"><span>Learn from chats<small>Ryoni looks back after about ten messages, or once a chat has been quiet for ten minutes. What it saves shows under the answer, with Undo.</small></span>
          <Switch aria-label="Learn from chats" checked={learning?.on ?? false} disabled={!learning} onCheckedChange={on => void turn(on)} /></label>
        {learning?.on === false && <p className="memory-problem">Nothing new is saved. What is already here is still used.</p>}
        {learning?.on && learning.lastError && <p className="memory-problem" role="status">Ryoni could not learn from the last chat. {learning.lastError.includes("did not finish in time") ? "The model took too long." : learning.lastError}</p>}
      </div>
    </SettingsGroup>
    <h2 className="settings-subtitle">About you</h2>
    <SettingsGroup divided={false} data-setting="about-you">
      {field("you", { label: "About you", hint: "Every chat reads this. Ryoni changes only the lines it added itself.", placeholder: "- Keep answers short" })}
    </SettingsGroup>
    {(textOf("chat") || drafts.has("chat:")) && <><h2 className="settings-subtitle">Chat</h2>
      <SettingsGroup divided={false}>{field("chat", { label: "Notes for Chat", hint: "Only chats in the Chat tab read this." })}</SettingsGroup></>}
    <h2 className="settings-subtitle">Projects</h2>
    <SettingsGroup data-setting="project-notes">
      {cwd ? <>
        <div className="field settings-row"><span>Project<small>Only Code chats in this project read its notes.</small></span>
          <ChoiceSelect aria-label="Project" value={cwd} onValueChange={setPicked}>
            {known.map(path => <option key={path} value={path} data-detail={known.some(other => other !== path && nameOf(other) === nameOf(path)) ? path : undefined}>{nameOf(path)}</option>)}
          </ChoiceSelect></div>
        {field("project", { title: "Notes", label: `Notes for ${nameOf(cwd)}`, hint: "How this project works and what you decided.", placeholder: "- Run the tests with npm test" }, cwd)}
        {others && field("journal", { title: "Work journal", label: `Work journal of ${nameOf(cwd)}`, hint: "What was finished, newest first. A new chat reads the newest five lines.", placeholder: "Nothing yet. Ryoni adds a line when work here is finished.", limit: 40_000 }, cwd)}
      </> : <p className="settings-empty">Open a project in Code and its notes show here.</p>}
    </SettingsGroup>
    <h2 className="settings-subtitle">Skills Ryoni wrote</h2>
    <SettingsGroup data-setting="learned-skills">
      {skills.map(row)}
      {archived && put.map(row)}
      {!learning?.skills.length && <p className="settings-empty">None yet. When a longer task works out, Ryoni can write its steps down for next time.</p>}
      {!!put.length && <div className="memory-more"><Button size="xs" variant="ghost-muted" aria-expanded={archived} onClick={() => setArchived(!archived)}>
        {archived ? "Hide archived" : `Show archived (${put.length})`}</Button></div>}
    </SettingsGroup>
    {openBot && !!team.length && <><h2 className="settings-subtitle">Bots</h2>
      <p className="memory-aside">Each bot keeps its own notes.</p>
      <SettingsGroup data-setting="bot-notes">
        {team.map(bot => <div className="field settings-row" key={bot.id}><span>{bot.name}{bot.memoryUse === "off" && <small>Notes are off for this bot.</small>}</span>
          <Button size="sm" variant="outline" aria-label={`Open the notes of ${bot.name}`} onClick={() => openBot(bot)}>Open</Button></div>)}
      </SettingsGroup></>}
    <h2 className="settings-subtitle">Recent changes</h2>
    <SettingsGroup data-setting="recent-learned">
      {items.slice(0, all ? undefined : 8).map(item => <Change key={item.id} item={item} where={whereOf(item)} call={call} undone={read}
        open={item.kind === "skill" ? () => setSkill(item.title) : undefined} />)}
      {!items.length && <p className="settings-empty">Nothing saved yet. Every note and skill Ryoni saves is listed here, newest first.</p>}
      {items.length > 8 && <div className="memory-more"><Button size="xs" variant="ghost-muted" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${items.length}`}</Button></div>}
    </SettingsGroup>
    {skill && <LearnedSkillDialog name={skill} call={call} close={() => setSkill(undefined)} changed={read} />}
  </>;
}
