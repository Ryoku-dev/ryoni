import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { renamedLocal } from "../../../desktop/src/harness/local-api";
import type { LearnedItem } from "../../../desktop/src/learning-api";
import { engineHome } from "../paths";

export const learningHome = join(engineHome, "learning");
const file = join(learningHome, "state.json");

/** One chat or bot thread. `seen` is the last message each review has read, so the counters live in the chat itself. */
export interface Reviewed {
  seen: { memory?: string; skill?: string };
  /** The last message a review read and found nothing in. The next one reads up to here once more. */
  looked?: string;
  /** Idle reviews that failed since one worked. */
  tries?: number;
  /** How many were unread when a review last failed. The next try waits for as many again. */
  failed?: { memory: number; skill: number };
  /** Hashes of what the owner typed. A message another agent sent into the chat is not among them. */
  heard: string[];
  /** When an idle chat gets its review. */
  idleAt?: number;
  /** A compaction shortened the chat before its turns were reviewed. */
  compacted?: boolean;
  /** The model the last turn ran on. A review never goes to another provider. */
  model?: { provider: string; id: string };
  at: number;
}
/** For undo: where a line stood, and whether learning had written the line it replaced or removed. */
export type SavedItem = LearnedItem & { line?: number; own?: boolean; undoneAt?: number; /** Folder and name of a learned skill. */ skill?: string };
export interface SkillRecord { at: number; hash: string; uses: number; usedAt?: number; cwd?: string }
interface State {
  on: boolean;
  items: SavedItem[];
  /** Hashes of the lines learning wrote, by store. A line that is not here is the owner's. */
  own: Record<string, string[]>;
  chats: Record<string, Reviewed>;
  skills: Record<string, SkillRecord>;
  lastError?: string;
  /** When learning was last turned on again. What was said while it was off stays unread. */
  since?: number;
}

const most = { items: 200, chats: 300, heard: 60, own: 400 };
export const digestOf = (text: string) => createHash("sha256").update(text.replace(/\s+/g, " ").trim()).digest("hex").slice(0, 16);

// A missing file is a first run. One that cannot be read may have said "off", so learning stays off and a copy is kept:
// the next save writes over it. Every saved line then counts as the owner's, which is the safe side.
export function load(): State {
  const object = <T>(value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? value : {}) as Record<string, T>;
  let value: Partial<State> = {};
  try {
    const saved: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) throw new Error("not a state");
    value = saved;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      try { copyFileSync(file, `${file}.unreadable`); } catch { /* Nothing to keep. */ }
      value = { on: false, lastError: "Ryoni could not read what it had learned from, so learning is off. Turn it on again to go on." };
    }
  }
  return { on: value.on !== false, since: typeof value.since === "number" ? value.since : undefined, items: Array.isArray(value.items) ? value.items.filter(item => item && typeof item.id === "string") : [],
    own: object(value.own), chats: Object.fromEntries(Object.entries(object<Reviewed>(value.chats)).map(([key, row]) => [key, row.model ? { ...row, model: renamedLocal(row.model) } : row])), skills: object(value.skills), lastError: typeof value.lastError === "string" ? value.lastError : undefined };
}

export const state = load();
let writing = Promise.resolve();

export function saveState() {
  if (state.items.length > most.items) state.items = state.items.slice(-most.items);
  const chats = Object.entries(state.chats);
  if (chats.length > most.chats) state.chats = Object.fromEntries(chats.sort(([, a], [, b]) => b.at - a.at).slice(0, most.chats));
  const data = JSON.stringify(state);
  writing = writing.then(async () => {
    mkdirSync(learningHome, { recursive: true, mode: 0o700 });
    const temporary = `${file}.${randomUUID()}.new`;
    await writeFile(temporary, data, { mode: 0o600, flag: "wx", flush: true });
    await rename(temporary, file);
  }).catch(() => console.warn("Ryoni could not save what it has learned from."));
  return writing;
}

export const reviewed = (key: string) => state.chats[key] ??= { seen: {}, heard: [], at: Date.now() };

export function noteHeard(key: string, text: string) {
  const row = reviewed(key);
  row.heard = [...row.heard, digestOf(text)].slice(-most.heard);
  row.at = Date.now();
}

export const isOwn = (store: string, line: string) => !!state.own[store]?.includes(digestOf(line));
export function setOwn(store: string, line: string, own: boolean) {
  const rest = (state.own[store] ?? []).filter(item => item !== digestOf(line));
  state.own[store] = own ? [...rest, digestOf(line)].slice(-most.own) : rest;
  if (!state.own[store].length) delete state.own[store];
}
/** The owner saved a store by hand. A learned line they took out and later type again is theirs. */
export function keepOwn(store: string, text: string) {
  const left = new Set(text.split("\n").map(digestOf));
  if (state.own[store]) state.own[store] = state.own[store].filter(item => left.has(item));
}
