import { randomUUID } from "node:crypto";
import { botMemoryLimit } from "../../../desktop/src/bot-files-api";
import { sharedMemoryLimit } from "../../../desktop/src/shared-memory-api";
import type { LearnedItem, LearnedStore } from "../../../desktop/src/learning-api";
import type { Bot } from "../../../desktop/src/model";
import { handleBotFiles } from "../bot-files";
import { OmpError } from "../harness/omp/client";
import { changeNotes, readNotes } from "../shared-memory";
import { digestOf, isOwn, saveState, setOwn, state, type SavedItem } from "./state";

/** One notes file. The owner's lines and learned lines share it; state.own says which are learned. */
export interface Place { store: LearnedStore; cwd?: string; bot?: Bot }
/** The chat or bot thread a change came from. */
export type Source = Pick<LearnedItem, "chatId" | "botId" | "threadId" | "cwd">;
export interface LineChange { action: "add" | "replace" | "remove"; text?: string; old?: string }

export const edited = "It was edited since, so there is nothing to undo.";
const journalMost = 100;
export const placeKey = ({ store, cwd, bot }: Place) => store === "bot" ? `bot:${bot!.id}` : store === "project" || store === "journal" ? `${store}:${cwd}` : store;
export const placeLimit = ({ store }: Place) => store === "bot" ? botMemoryLimit : sharedMemoryLimit;
export const linesOf = (text: string) => text.split("\n").map(line => line.trimEnd()).filter(line => line.trim());
export const learnedLine = (place: Place, line: string) => isOwn(placeKey(place), line);

export async function readPlace({ store, cwd, bot }: Place) {
  if (store !== "bot") return readNotes(store, cwd);
  const { botFile } = await handleBotFiles(bot!, { op: "bot-file-read", botId: bot!.id, path: "MEMORY.md" });
  if (!botFile) throw new OmpError("Could not open bot memory.");
  return botFile.text;
}

async function changePlace(place: Place, edit: (text: string) => string) {
  const { store, cwd, bot } = place;
  if (store !== "bot") return changeNotes(store, cwd, edit);
  const file = (await handleBotFiles(bot!, { op: "bot-file-read", botId: bot!.id, path: "MEMORY.md" })).botFile;
  if (!file) throw new OmpError("Could not open bot memory.");
  const saved = await handleBotFiles(bot!, { op: "bot-document-save", botId: bot!.id, path: "MEMORY.md", revision: file.revision, text: edit(file.text) });
  if (!saved.botFile) throw new OmpError(saved.botFileError || "Could not save the note.");
}

const titleOf = (line = "") => { const text = line.replace(/^- (?:\d{4}-\d\d-\d\d: )?/, ""); return text.length > 90 ? `${text.slice(0, 89).trimEnd()}…` : text; };

export function record(item: Omit<SavedItem, "id" | "at">) {
  const saved: SavedItem = { ...item, id: randomUUID(), at: Date.now() };
  state.items.push(saved);
  return saved;
}

/** Changes one line and keeps what is needed to put it back. Undefined when the line is already there. */
export async function changeLine(place: Place, change: LineChange, source: Source): Promise<SavedItem | undefined> {
  const { action } = change, key = placeKey(place), next = change.text && `- ${change.text}`;
  let line = -1, same = false;
  await changePlace(place, text => {
    const rows = text ? text.split("\n") : [];
    if (action === "add") {
      if (rows.includes(next!)) { same = true; return text; }
      if (place.store !== "journal") return `${text.trim() ? `${text.trimEnd()}\n` : ""}${next}\n`;
      const kept = [next!, ...rows];
      // Only lines Ryoni wrote are dropped to make room.
      for (let at = kept.length - 1; at > 0 && kept.length > journalMost; at--) if (isOwn(key, kept[at])) kept.splice(at, 1);
      return kept.join("\n");
    }
    line = rows.indexOf(change.old!);
    if (line < 0) throw new OmpError("No saved note reads exactly like that. Read them first.");
    if (action === "replace" && rows.includes(next!)) { same = true; return text; }
    rows.splice(line, 1, ...(action === "replace" ? [next!] : []));
    return rows.join("\n");
  });
  if (same) return;
  const own = !!change.old && isOwn(key, change.old) || undefined;
  if (change.old) setOwn(key, change.old, false);
  if (action !== "remove") setOwn(key, next!, true);
  const item = record({ kind: place.store === "journal" ? "journal" : "memory", action, store: place.store, title: titleOf(next ?? change.old), before: change.old,
    after: action === "remove" ? undefined : next, line: line < 0 ? undefined : line, own, ...source, cwd: place.cwd ?? source.cwd });
  await saveState();
  return item;
}

export async function undoLine(place: Place, item: SavedItem) {
  const { action, before, after } = item, key = placeKey(place);
  await changePlace(place, text => {
    const rows = text ? text.split("\n") : [];
    const at = after === undefined ? -1 : rows.indexOf(after);
    if (action === "remove") {
      if (before === undefined || rows.includes(before)) throw new OmpError(edited);
      rows.splice(Math.min(item.line ?? rows.length, rows.length), 0, before);
    } else {
      if (at < 0 || action === "replace" && rows.includes(before!)) throw new OmpError(edited);
      rows.splice(at, 1, ...(action === "replace" ? [before!] : []));
    }
    return rows.join("\n");
  });
  if (after) setOwn(key, after, false);
  if (before && item.own) setOwn(key, before, true);
}

/** What the owner took back. A review is told, and the engine refuses the same words again. */
const undone = () => state.items.filter(item => item.undone);
export const undoneLines = () => undone().slice(-10).flatMap(item => item.kind === "skill" ? [`Skill ${item.title}${item.action === "update" ? " (that change to it)" : ""}`] : item.after ?? []);
const bodyOf = (text = "") => digestOf(text.replace(/^---\n[\s\S]*?\n---\n/, ""));
/** The same skill again, or its steps under another name. A taken back update leaves the skill open to other changes. */
export const skillUndone = (name: string, body: string) => undone().some(item => item.kind === "skill" && (item.action === "create" && item.title === name || bodyOf(item.after) === digestOf(body)));
/** `since` is when the owner last asked to remember something: that ask outweighs an older Undo. */
export const wasUndone = (text: string, since = 0) => undone().some(item => item.kind !== "skill" && item.after && (item.undoneAt ?? 0) >= since && digestOf(item.after) === digestOf(`- ${text}`));
