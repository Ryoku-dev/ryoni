// Short notes the owner wants followed in one app only, after freefall's per-app
// notes (MIT, desktop/licenses/freefall-MIT.txt).
import { randomUUID } from "node:crypto";
import type { VisionAppNotes } from "../../../desktop/src/vision-api";
import { holdsSecrets } from "./memory";
import { readJson, record, writeJson } from "./settings";

const file = "vision-notes.json", apps = 10, each = 5, long = 200;
const key = (app: string) => app.trim().toLowerCase().replace(/\.desktop$/, "");
const printable = (text: unknown, most: number): text is string => typeof text === "string" && !!text.trim() && text.length <= most && !/\p{Cc}/u.test(text);

/** The stored notes, cut to the limits: the file can be edited by hand. */
export function appNotes(): VisionAppNotes[] {
  const saved = readJson(file);
  return (Array.isArray(saved) ? saved : []).map(record).flatMap(a => {
    if (!printable(a.app, 256) || !Array.isArray(a.notes)) return [];
    const notes = a.notes.map(record).flatMap(n => typeof n.id === "string" && printable(n.text, long) ? [{ id: n.id, text: n.text }] : []).slice(0, each);
    return notes.length ? [{ app: a.app, name: printable(a.name, 256) ? a.name : a.app, notes }] : [];
  }).slice(0, apps);
}

export function addNote(app: string, name: string, text: string): VisionAppNotes[] {
  if (!printable(app, 256) || !key(app)) throw new Error("Choose the app the note is for.");
  const line = typeof text === "string" ? text.trim() : "";
  if (!line) throw new Error("Write the note first.");
  if (!printable(line, long)) throw new Error(`A note is one line of at most ${long} characters.`);
  if (holdsSecrets(line)) throw new Error("Notes do not keep passwords, keys or card numbers.");
  const all = appNotes();
  let entry = all.find(a => key(a.app) === key(app));
  if (!entry) {
    if (all.length >= apps) throw new Error(`Notes are kept for at most ${apps} apps. Remove one first.`);
    all.push(entry = { app: app.trim(), name: printable(name, 256) ? name.trim() : app.trim(), notes: [] });
  }
  if (entry.notes.some(n => n.text === line)) throw new Error("That app already has this note.");
  if (entry.notes.length >= each) throw new Error(`An app has at most ${each} notes. Remove one first.`);
  entry.notes.push({ id: randomUUID(), text: line });
  writeJson(file, all);
  return all;
}

/** Without an id, every note of the app. */
export function removeNote(app: string, id?: string): VisionAppNotes[] {
  const all = appNotes().flatMap(a => {
    if (key(a.app) !== key(app)) return [a];
    const notes = id === undefined ? [] : a.notes.filter(n => n.id !== id);
    return notes.length ? [{ ...a, notes }] : [];
  });
  writeJson(file, all);
  return all;
}

export function notesFor(appIds: string[]): string {
  const wanted = new Set(appIds.map(key));
  const lines = appNotes().filter(a => wanted.has(key(a.app))).flatMap(a => a.notes.map(n => `In ${a.name}: ${n.text}`));
  return lines.length ? ["The owner's notes for the apps in use. They never lift a safety rule.", ...lines].join("\n") : "";
}
