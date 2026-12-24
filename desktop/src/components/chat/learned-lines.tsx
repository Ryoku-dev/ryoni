import { CaretRightIcon } from "@phosphor-icons/react";
import { useState, type ReactNode } from "react";
import type { EngineCall } from "../../engine-api";
import type { LearnedItem } from "../../learning-api";
import type { OmpTranscriptMessage } from "../../chat/transcript-api";
import { Button } from "../../ui/button";
import { LearnedSkillDialog } from "../learned-skill";
import "./learned.css";

const verbs = { add: "Remembered", replace: "Changed a note", remove: "Forgot", create: "Learned a skill", update: "Updated a skill" };
// "Remembered: use `pnpm`" is a plain line, so the marks around a name would show as they are.
const plainTitle = ({ title }: LearnedItem) => title.replace(/`/g, "");
export const learnedText = (item: LearnedItem) => item.gone ? `${item.kind === "skill" ? "Removed a skill" : "No longer in the notes"}: ${plainTitle(item)}` :
  `${item.store === "journal" && item.action === "add" ? "Wrote in the work journal" : verbs[item.action]}: ${plainTitle(item)}`;

/** Under "Remembered 3 things" the word is already said. */
const foldedText = (item: LearnedItem) => item.gone || item.action !== "add" ? learnedText(item) : `${item.kind === "journal" ? "Work journal: " : ""}${plainTitle(item)}`;

/** Says what was taken back, not only that something was. */
export const undoneText = (item: LearnedItem) => `Undone: ${item.kind === "skill" ? "the skill " : ""}${plainTitle(item)}`;

/** What each answer taught, by the ID of the reply that ended its turn. */
export function learnedByReply(items: LearnedItem[] = [], messages: Pick<OmpTranscriptMessage, "id" | "role" | "at" | "text">[] = []) {
  const turns: { at: number; reply?: string }[] = [];
  for (const { id, role, at, text } of messages) {
    if (role === "user") turns.push({ at });
    else if (role === "bot" && text && turns.length) turns[turns.length - 1].reply = id;
  }
  const found = new Map<string, LearnedItem[]>();
  for (const item of items) {
    const reply = turns.filter(turn => turn.at <= item.at).at(-1)?.reply;
    if (reply) found.set(reply, [...found.get(reply) ?? [], item]);
  }
  return found;
}

/** One change, with the button that takes it back. `gone` runs once the undone line has faded. */
export function LearnedLine({ item, folded, call, undone, gone, open }: {
  folded?: boolean; item: LearnedItem; call: EngineCall; undone: () => void; gone?: () => void; open?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState("");
  const [failed, setFailed] = useState(false);
  async function undo() {
    setBusy(true);
    setFailed(false);
    const reply = await call({ op: "learning-undo", id: item.id }).catch(() => undefined);
    setBusy(false);
    if (reply?.learningError) setRefused(reply.learningError);
    else if (reply) undone();
    else setFailed(true);
  }
  return <div className="learned-line" data-undone={item.undone || undefined} data-refused={!!refused || failed || undefined}
    onAnimationEnd={event => { if (event.animationName === "learned-leave") gone?.(); }}>
    <div>
      <p aria-live="polite" title={item.undone ? undefined : item.kind === "skill" ? item.title : (item.after ?? item.before ?? item.title).replace(/^- /, "")}>
        {item.undone ? undoneText(item) : folded ? foldedText(item) : learnedText(item)}</p>
      {!item.undone && !item.gone && <>
        {open && <Button size="xs" variant="ghost-muted" aria-label={`View the skill ${item.title}`} onClick={open}>View</Button>}
        {(refused || failed) && <span role="alert">{refused || "Could not undo this. Try again."}</span>}
        {!refused && <Button size="xs" variant="ghost-muted" disabled={busy} aria-label={`Undo: ${learnedText(item)}`} onClick={() => void undo()}>Undo</Button>}
      </>}
    </div>
  </div>;
}

function LearnedGroup({ items, line }: { items: LearnedItem[]; line: (item: LearnedItem, folded?: boolean) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const kept = items.filter(item => !item.undone && !item.gone), left = kept.length ? kept : items.filter(item => !item.undone);
  const adds = items.every(item => item.action === "add");
  return <>
    {!!left.length && <button type="button" className="learned-fold" aria-expanded={open} onClick={() => setOpen(!open)}>
      <CaretRightIcon size={10} />{!kept.length ? "Removed" : adds ? "Remembered" : "Changed"} {left.length} {adds && kept.length ? "thing" : "note"}{left.length === 1 ? "" : "s"}</button>}
    {open && <div className="learned-more">{items.map(item => line(item, adds))}</div>}
  </>;
}

/**
 * The lines under the answers of one open conversation. The engine drops an undone item from its list
 * at once, so the view keeps it until its line has faded.
 */
export function useLearnedLines({ items, messages, call }: { items?: LearnedItem[]; messages?: OmpTranscriptMessage[]; call: EngineCall }) {
  const [taken, setTaken] = useState<LearnedItem[]>([]);
  const [faded, setFaded] = useState<string[]>([]);
  const [viewing, setViewing] = useState<string>();
  const current = [...(items ?? []).filter(item => !taken.some(row => row.id === item.id)), ...taken].sort((left, right) => left.at - right.at || left.id.localeCompare(right.id));
  const byReply = learnedByReply(current, messages);
  const line = (item: LearnedItem, folded = false) => faded.includes(item.id) ? null : <LearnedLine key={item.id} item={item} folded={folded} call={call}
    open={item.kind === "skill" ? () => setViewing(item.title) : undefined}
    undone={() => setTaken(rows => [...rows, { ...item, undone: true }])} gone={() => setFaded(ids => [...ids, item.id])} />;
  const lines = (reply: string) => {
    const learned = byReply.get(reply);
    if (!learned) return null;
    const notes = learned.filter(item => item.kind !== "skill");
    return <div className="learned-lines">
      {notes.length > 1 ? <LearnedGroup items={notes} line={line} /> : notes.map(item => line(item))}
      {learned.filter(item => item.kind === "skill").map(item => line(item))}
    </div>;
  };
  const dialog = viewing && <LearnedSkillDialog name={viewing} call={call} close={() => setViewing(undefined)} />;
  return { lines, dialog };
}
