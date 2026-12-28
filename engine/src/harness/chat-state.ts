import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { lstat, open, readdir, realpath, rename, rmdir, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { harnessIds, isHarness, type HarnessId } from "../../../desktop/src/harness/harness-api";
import { isRyoniLocal, renamedLocal } from "../../../desktop/src/harness/local-api";
import type { OmpChatModel } from "../../../desktop/src/chat/chat-api";
import { engineHome } from "../paths";
import type { ChatGoal } from "./goal";

/** A harness's own session for a chat, and the last line of the chat it has seen. */
export interface NativeSession { id: string; file?: string; upTo: string | null }
export interface ChatHarness {
  harness: HarnessId;
  model?: OmpChatModel;
  effort?: string;
  native?: Partial<Record<HarnessId, NativeSession>>;
  /** Where a chat with no project works. Ryoni makes the folder when the chat opens for a turn. */
  workdir?: string;
  /** Plan first: the chat may read and plan but not edit, and asks before any shell command, until the owner starts building. */
  plan?: boolean;
  /** What this chat keeps working on by itself. A fork never takes it along. */
  goal?: ChatGoal;
  /** Why the last answer failed. It stays, also after a restart, until the next message. */
  error?: string;
  /** The owner stopped the last turn. It stays, also after a restart, until the next message, and never sits beside an error. */
  stopped?: true;
  /** Set once, when Ryoni writes the chat file. A delete only moves a chat it is present on. */
  origin?: "ryoni";
  used: number;
}
type ChatChange = Partial<Omit<ChatHarness, "used" | "origin">>;
interface Saved { default?: HarnessId; off?: HarnessId[]; chats: Record<string, ChatHarness> }

const file = join(engineHome, "harnesses.json");
// ponytail: one small JSON file, a table of its own if people keep thousands of switched chats.
const most = 3000;
let saved: Saved = load();
let writing = Promise.resolve();

function load(): Saved {
  try {
    const value = JSON.parse(readFileSync(file, "utf8")) as Saved;
    const chats = Object.fromEntries(Object.entries(value.chats ?? {})
      .filter(([, row]) => isHarness(row?.harness))
      .map(([id, row]) => [id, { ...row, ...row.model && { model: renamedLocal(row.model) }, origin: row.origin === "ryoni" ? "ryoni" as const : undefined }]));
    return { default: isHarness(value.default) ? value.default : undefined, off: value.off?.filter(isHarness), chats };
  } catch { return { chats: {} }; }
}

/** Clear/rewind invalidates one native resume copy. Never sweep the directory or remove the shared chat. */
async function discardResume({ file: path, id }: NativeSession) {
  const root = join(engineHome, "harness", "ryoni", "sessions");
  if (!path || dirname(path) !== root || !/^[a-f0-9-]{36}$/.test(id) || !path.endsWith("_" + id + ".jsonl")) return;
  if (await realpath(path) !== path || !(await lstat(path)).isFile()) return;
  const handle = await open(path, "r");
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(8192), 0, 8192, 0);
    const header = JSON.parse(buffer.toString("utf8", 0, bytesRead).split("\n", 1)[0]);
    if (header.type !== "session" || header.id !== id) return;
    if (Object.values(saved.chats).some(row => row.native?.ryoni?.id === id || row.native?.ryoni?.file === path)) return;
    await unlink(path);
  } finally { await handle.close(); }
}

function save(discard?: NativeSession, strict = false) {
  const rows = Object.entries(saved.chats);
  if (rows.length > most) saved.chats = Object.fromEntries(rows.sort(([, a], [, b]) => b.used - a.used).slice(0, most));
  const data = JSON.stringify(saved);
  const task = writing.then(async () => {
    const temporary = `${file}.${randomUUID()}.new`;
    await writeFile(temporary, data, { mode: 0o600, flag: "wx", flush: true });
    await rename(temporary, file);
    if (discard) await discardResume(discard).catch(() => undefined);
  });
  writing = task.catch(() => console.warn("Ryoni could not save which harness each chat uses."));
  return strict ? task : writing;
}

/** At engine start, so that an older Ryoni also finds Ryoni Local under the name it refuses. */
export const saveRenamedChats = () => Object.values(saved.chats).some(row => isRyoniLocal(row.model?.provider, row.model?.id)) ? save() : undefined;

export const defaultHarness = (): HarnessId => saved.default ?? "ryoni";
/** What other harnesses keep on disk about a chat. OpenCode has a database instead, which nothing here reads. */
export const nativeFiles = (chatId: string) => Object.values(saved.chats[chatId]?.native ?? {}).flatMap(native => native?.file ?? []);
export const nativeUsedElsewhere = (path: string, chatId: string) => Object.keys(saved.chats)
  .some(id => id !== chatId && nativeFiles(id).includes(path));
export const harnessOff = (id: HarnessId) => !!saved.off?.includes(id);
export const chatHarness = (chatId: string): ChatHarness | undefined => saved.chats[chatId];
export const harnessOf = (chatId: string): HarnessId => saved.chats[chatId]?.harness ?? "omp";

export function setDefaultHarness(id: HarnessId) { saved = { ...saved, default: id, off: saved.off?.filter(item => item !== id) }; return save(); }
export function setHarnessOff(id: HarnessId, off: boolean) {
  const rest = harnessIds.filter(item => item !== id && saved.off?.includes(item));
  saved = { ...saved, off: off ? [...rest, id] : rest, default: off && saved.default === id ? undefined : saved.default };
  return save();
}

export function updateChatHarness(chatId: string, change: ChatChange) {
  const previous = saved.chats[chatId];
  saved.chats[chatId] = { ...previous, ...change, harness: change.harness ?? previous?.harness ?? "omp", native: { ...previous?.native, ...change.native }, used: Date.now() };
  const cleared = change.native && Object.hasOwn(change.native, "ryoni") && !change.native.ryoni;
  return save(cleared ? previous?.native?.ryoni : undefined);
}

/** A chat that is gone keeps no goal: a late save must not bring its record back. */
export function saveChatGoal(chatId: string, goal: ChatGoal | undefined) {
  if (saved.chats[chatId]) void updateChatHarness(chatId, { goal });
}

export function saveChatError(chatId: string, error?: string, stopped?: true) {
  const row = saved.chats[chatId];
  // A failure is the more useful answer, so the mark only goes on a chat that did not fail.
  const mark = error ? undefined : stopped;
  if (row && (row.error !== error || row.stopped !== mark)) void updateChatHarness(chatId, { error, stopped: mark });
}

/** Ryoni wrote this chat file. Only this mark lets a delete move it, and a harness switch never takes it away. */
export function createRyoniChat(chatId: string, change: ChatChange) {
  const previous = saved.chats[chatId];
  saved.chats[chatId] = { ...previous, ...change, harness: change.harness ?? previous?.harness ?? "ryoni", native: { ...previous?.native, ...change.native }, origin: "ryoni", used: Date.now() };
  return save();
}

/** Ryoni's own folders for chats that have no project. */
export const chatWorkdirs = () => join(homedir(), "Ryoni", "Chats");
/** Named by the owner's own day and the start of the chat id, so they can tell which chat made what. */
export const chatWorkdir = (id: string) => join(chatWorkdirs(), `${new Date().toLocaleDateString("en-CA")}-${id.slice(0, 8)}`);

/** Take a folder back when the chat that made it holds nothing. Written files always stay. */
async function dropEmpty(path: string) {
  if (dirname(path) !== chatWorkdirs()) return;
  // rmdir refuses a folder that is not empty, so a write that lands meanwhile is kept.
  await rmdir(path).catch(() => undefined);
}

/** A chat delete and an engine start both leave empty folders behind; nothing here touches a file. */
export async function sweepChatWorkdirs() {
  const root = chatWorkdirs();
  const held = new Set(Object.values(saved.chats).flatMap(row => row.workdir ? [row.workdir] : []));
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const path = join(root, entry.name);
    if (entry.isDirectory() && !held.has(path)) await dropEmpty(path);
  }
}

/** Delete keeps the harness record in the chat trash so undo can put it back exactly. */
export async function takeChatRecord(chatId: string) {
  const previous = saved.chats[chatId];
  if (!previous) return;
  delete saved.chats[chatId];
  try { await save(undefined, true); }
  catch (error) { saved.chats[chatId] ??= previous; throw error; }
  if (previous.workdir) await dropEmpty(previous.workdir);
}

/** Restore puts the record back, or takes it away again when the chat never had one. */
export async function putChatRecord(chatId: string, record: ChatHarness | undefined) {
  if (record) saved.chats[chatId] = record;
  else delete saved.chats[chatId];
  return save(undefined, true);
}

/** Keeps a harness's session for a chat. A fork starts with the model its chat uses now, not the one it was opened with. */
export function rememberNative(from: string, chatId: string, harness: HarnessId, native: NativeSession | undefined) {
  const now = saved.chats[from];
  // A fork keeps the folder so the work a chat started stays in one place.
  const change: ChatChange = { harness, model: now?.model, effort: now?.effort, workdir: now?.workdir, native: { [harness]: native } };
  // A fork is a file Ryoni just wrote; keeping the chat as it was says nothing about who wrote it.
  return chatId === from ? updateChatHarness(chatId, change) : createRyoniChat(chatId, change);
}
