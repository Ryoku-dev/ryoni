import * as AlertDialog from "radix-ui/alert-dialog";
import { useCallback, useEffect, useState } from "react";
import type { EngineCall } from "../engine-api";
import type { LearnedSkill } from "../learning-api";
import { ago } from "../lib/relative-time";
import { changedMeanwhile } from "../shared-memory-api";
import { Button } from "../ui/button";
import { Overlay } from "../ui/overlay";
import { OmpAnswerBody } from "./chat/transcript";
import "./chat/learned.css";

type Opened = LearnedSkill & { body: string };
type Draft = { description: string; body: string; base: string };
// Closing the dialog keeps words nobody saved yet.
const drafts = new Map<string, Draft>();
const keyOf = ({ name, scope, cwd }: LearnedSkill) => JSON.stringify([name, scope, cwd]);

export const skillPlace = ({ scope, cwd }: Pick<LearnedSkill, "scope" | "cwd">) =>
  scope === "chat" ? "Chat" : scope === "code" ? "Every project" : cwd?.split("/").filter(Boolean).at(-1) ?? "One project";
export function skillUse({ uses, usedAt }: Pick<LearnedSkill, "uses" | "usedAt">) {
  if (!uses) return "Not used yet";
  const when = usedAt ? ago(usedAt) : "";
  return `Used ${uses === 1 ? "once" : `${uses} times`}${when && `, last ${when === "Now" ? "just now" : /\d[mhd]$/.test(when) ? `${when} ago` : `on ${when}`}`}`;
}

/** A saved note that says what a skill says. Most of its longer words are in the skill, so the rule outlives a delete. */
export function noteLike(skill: Pick<Opened, "name" | "description" | "body">, notes: string[]) {
  const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []);
  const said = words(`${skill.name} ${skill.description} ${skill.body}`);
  return notes.flatMap(text => text.split("\n")).find(line => {
    const own = [...words(line)];
    return own.length >= 3 && own.filter(word => said.has(word)).length >= own.length * .7;
  })?.replace(/^- /, "").replace(/`/g, "");
}

/** Read, change or put away one skill Ryoni wrote. Names are unique across every place. */
export function LearnedSkillDialog({ name, call, close, changed }: { name: string; call: EngineCall; close: () => void; changed?: () => void }) {
  const [skill, setSkill] = useState<Opened>();
  const [draft, setDraft] = useState<Draft>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [stays, setStays] = useState<string>();
  const read = useCallback(async () => {
    const state = await call({ op: "learning-state" }).catch(() => undefined);
    const row = state?.learning?.skills.find(item => item.name === name);
    const reply = row && await call({ op: "learning-skill-read", name, scope: row.scope, cwd: row.cwd }).catch(() => undefined);
    if (reply?.learningSkill) { setSkill(reply.learningSkill); setDraft(drafts.get(keyOf(reply.learningSkill))); }
    else setError(reply?.learningError ?? (state?.learning && !row ? "This skill is no longer here." : "Could not read this skill."));
    return reply?.learningSkill;
  }, [call, name]);
  useEffect(() => { void read(); }, [read]);

  // The same lesson is sometimes kept as a note too, and deleting the skill does not touch that.
  useEffect(() => {
    if (!confirm || !skill) return;
    let live = true;
    void Promise.all([call({ op: "shared-memory" }), call({ op: "learning-notes" })]).then(([shared, learned]) => {
      const here = [...shared?.sharedMemory ?? [], ...learned?.learningNotes?.filter(note => note.store === "chat") ?? []];
      if (live) setStays(noteLike(skill, here.filter(note => !note.cwd || note.cwd === skill.cwd).map(note => note.text)));
    }, () => undefined);
    return () => { live = false; };
  }, [call, confirm, skill]);

  const dirty = !!skill && !!draft && (draft.body !== draft.base || draft.description !== skill.description);
  function edit(next?: Draft) {
    setDraft(next);
    if (!skill) return;
    if (next) drafts.set(keyOf(skill), next); else drafts.delete(keyOf(skill));
  }
  async function act(action: "save" | "archive" | "restore" | "delete") {
    if (!skill) return;
    setBusy(true);
    setError("");
    const at = { name: skill.name, scope: skill.scope, cwd: skill.cwd };
    const reply = await call(action === "save" ? { op: "learning-skill-save", ...at, body: draft!.body, description: draft!.description, expected: draft!.base }
      : { op: `learning-skill-${action}`, ...at }).catch(() => undefined);
    setBusy(false);
    if (!reply || reply.learningError) {
      setError(reply?.learningError ?? "Nothing was changed. Try again.");
      // The newer text is what the owner chooses against, so it is read before they choose.
      if (reply?.learningError === changedMeanwhile) await read();
      return;
    }
    edit();
    changed?.();
    if (action === "delete" || !reply.learningSkill) close(); else setSkill(reply.learningSkill);
  }
  const conflict = !!skill && !!draft && draft.base !== skill.body;

  return <Overlay open aboveSettings title={name} description={skill && !draft ? skill.description : undefined} close={() => { if (!busy) close(); }}
    footer={skill && (draft ? <>
      <Button size="sm" variant="ghost-muted" disabled={busy} onClick={() => { edit(); setError(""); }}>Cancel</Button>
      <Button size="sm" disabled={busy || !dirty || conflict} onClick={() => void act("save")}>{busy ? "Saving…" : "Save"}</Button>
    </> : <>
      <Button size="sm" variant="ghost-destructive" disabled={busy} onClick={() => { setError(""); setConfirm(true); }}>Delete</Button>
      {skill.archived ? <Button size="sm" disabled={busy} onClick={() => void act("restore")}>Restore</Button> : <>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void act("archive")}>Archive</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => edit({ description: skill.description, body: skill.body, base: skill.body })}>Edit</Button></>}
    </>)}>
    <div className="learned-skill">
      {error && !confirm && <p role="alert">{error}</p>}
      {!skill ? !error && <p role="status">Reading the skill…</p> : draft ? <>
        {conflict && <div className="document-conflict"><p>Ryoni’s newer text:</p><pre>{skill.body}</pre>
          <Button size="xs" variant="outline" onClick={() => { edit(); setError(""); }}>Use the newer text</Button>
          <Button size="xs" variant="ghost-muted" onClick={() => { edit({ ...draft, base: skill.body }); setError(""); }}>Keep mine</Button></div>}
        <label>When to use it<input value={draft.description} maxLength={160} onChange={event => edit({ ...draft, description: event.target.value })} /></label>
        <label>Steps<textarea value={draft.body} autoFocus spellCheck={false} onChange={event => edit({ ...draft, body: event.target.value })} /></label>
      </> : <>
        <p className="learned-skill-meta">{[skillPlace(skill), skillUse(skill), skill.edited && "Edited by you", skill.archived && "Archived"].filter(Boolean).join(" · ")}</p>
        <OmpAnswerBody text={skill.body} />
      </>}
    </div>
    {confirm && <AlertDialog.Root open onOpenChange={open => { if (!open && !busy) { setConfirm(false); setError(""); } }}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="overlay-scrim trash-confirm-scrim" />
        <AlertDialog.Content className="overlay-content trash-confirm-popup" data-app-modal="">
          <div className="overlay-heading"><div>
            <AlertDialog.Title>Delete “{name}”?</AlertDialog.Title>
            <AlertDialog.Description>This cannot be undone. Archive keeps the skill but stops using it.</AlertDialog.Description>
            {stays && <p className="learned-skill-note">A note in Memory says the same and stays: “{stays.length > 140 ? `${stays.slice(0, 139).trimEnd()}…` : stays}”</p>}
          </div></div>
          {error && <div className="overlay-body"><p role="alert">{error}</p></div>}
          <div className="overlay-footer">
            <AlertDialog.Cancel asChild><Button size="sm" variant="ghost-muted" disabled={busy}>Cancel</Button></AlertDialog.Cancel>
            <Button size="sm" variant="destructive" disabled={busy} onClick={() => void act("delete")}>{busy ? "Deleting…" : "Delete"}</Button>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>}
  </Overlay>;
}
