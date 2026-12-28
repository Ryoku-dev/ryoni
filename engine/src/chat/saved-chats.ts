import { ompEnvironment } from "../harness/omp/environment";
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { open, readdir, lstat, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, normalize } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { titleFromPrompt } from "../../../desktop/src/model";
import type { OmpChat, OmpMessageHit, OmpSubagent } from "../../../desktop/src/chat/chat-api";
import type { OmpTranscriptMessage } from "../../../desktop/src/chat/transcript-api";
import type { ChatImageRef } from "../../../desktop/src/chat-images-api";
import { OmpError } from "../harness/omp/client";
import { composeTranscript, displayUserText, transcriptEntry } from "./transcript";
import { nativeModel } from "./events";
import { retireStagedOmpChats, stagedOmpChats } from "./staged-chats";
import { chatImageBlock, chatImageReference, maxToolImageBytes } from "../chat-images";
import { parseMasked } from "../secret-mask";
import { chatHarness, harnessOff } from "../harness/chat-state";
import { engineHome } from "../paths";
import { trashedChatIds } from "./chat-trash";

type RecordEntry = {
  id?: string; type?: string; title?: string; name?: string; cwd?: string; parentId?: string; timestamp?: string;
  mode?: string; data?: { goal?: { objective?: string } };
  parentSession?: string; forkTrigger?: string; continuationOf?: string;
  model?: unknown;
  message?: { role?: string; content?: string | { type: string; text?: string }[]; timestamp?: number; provider?: string; model?: string; stopReason?: string };
};
export type Entry = OmpChat & { path: string; draftOnly?: true };
type ScannedChat = { entry: Entry; parent?: string; createdAt?: number };

const exec = promisify(execFile);
const sessionId = /^[a-z0-9][a-z0-9-]{5,89}$/i;
let catalog: Entry[] = [];
let checked = 0;
let loading: Promise<Entry[]> | undefined;
const unsaved = new Map<string, Entry>();
const transcripts = new Map<string, { stamp: string; messages: OmpTranscriptMessage[] }>();
const missingParent = "Unavailable conversation";

function parse(line: string): RecordEntry {
  try { return parseMasked(line) as RecordEntry || {}; } catch { return {}; }
}

function sessionModel(entry?: RecordEntry & { provider?: string; modelId?: string }) {
  const route = typeof entry?.model === "string" ? /^([\w.-]+)\/(.+)$/.exec(entry.model) : undefined;
  return nativeModel(entry?.model) ?? nativeModel({ provider: entry?.provider ?? route?.[1], id: entry?.modelId ?? route?.[2] });
}

function transcriptText(message?: RecordEntry["message"]) {
  return displayUserText((typeof message?.content === "string" ? message.content : Array.isArray(message?.content)
    ? message.content.filter(block => block?.type === "text" && typeof block.text === "string").map(block => block.text).join("\n") : "").trim());
}

async function sessionMetadata(path: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const data = Buffer.alloc(24576);
    const { bytesRead } = await file.read(data);
    return data.subarray(0, bytesRead).toString("utf8").split("\n").map(parse);
  } finally { await file.close(); }
}

function forkParent(header?: RecordEntry) {
  if (!header || header.continuationOf || (header.forkTrigger && header.forkTrigger !== "fork")) return;
  return typeof header.parentSession === "string" && header.parentSession ? header.parentSession : undefined;
}

function parentId(parent: string) {
  if (sessionId.test(parent)) return parent;
  if (!isAbsolute(parent)) return;
  const file = basename(parent, ".jsonl");
  const id = file.slice(file.lastIndexOf("_") + 1);
  return sessionId.test(id) ? id : undefined;
}

function creationTime(header?: RecordEntry) {
  const value = typeof header?.timestamp === "string" ? Date.parse(header.timestamp) : NaN;
  return Number.isFinite(value) ? value : undefined;
}

function forkOrigin(id: string, parent: string | undefined, createdAt: number | undefined,
  byId: ReadonlyMap<string, Entry>, byPath: ReadonlyMap<string, Entry>): OmpChat["forkedFrom"] {
  if (!parent) return;
  const entryAtPath = isAbsolute(parent) ? byPath.get(normalize(parent)) : undefined;
  const sourceId = entryAtPath?.id ?? parentId(parent);
  if (!sourceId || sourceId === id) return;
  const source = byId.get(sourceId) ?? entryAtPath;
  return { id: sourceId, title: source?.title ?? missingParent, createdAt };
}

export const shortTitle = titleFromPrompt;

async function item(path: string, updated: number): Promise<ScannedChat | undefined> {
  const records = await sessionMetadata(path);
  const header = records.find(entry => entry.type === "session");
  if (!header?.id || !sessionId.test(header.id) || !header.cwd || !isAbsolute(header.cwd)) return;
  const parent = forkParent(header);
  const first = records.find(entry => entry.message?.role === "user");
  const titleRecord = records.findLast(entry => entry.type === "session_info" || entry.type === "title");
  const goal = records.find(row => row.type === "mode_change" && row.mode === "goal")?.data?.goal?.objective;
  const named = titleRecord?.name || titleRecord?.title || header.title;
  const given = named !== "New conversation" && named;
  const title = given || shortTitle(transcriptText(first?.message) || (typeof goal === "string" ? goal : "")) || named;
  const reply = records.findLast(entry => entry.message?.role === "assistant")?.message;
  const model = sessionModel(records.findLast(entry => entry.type === "model_change")) ?? nativeModel({ id: reply?.model, provider: reply?.provider });
  if (!first && !title && !parent) return;
  return { parent, createdAt: creationTime(header), entry: { id: header.id, cwd: header.cwd, local: header.cwd === homedir(), updated, path, model,
    title: (title || "Conversation").split("\n")[0].slice(0, 120) } };
}

/** Where OMP keeps its profile. Turned off, OMP is not started for it: the answer it gave last time is used. */
async function profilePath() {
  const remembered = join(engineHome, "omp-config-path");
  if (harnessOff("omp")) {
    const saved = await readFile(remembered, "utf8").then(text => text.trim(), () => "");
    if (saved) return saved;
  } else {
    try {
      const path = (await exec("omp", ["config", "path"], { env: ompEnvironment(), timeout: 4500, maxBuffer: 32_768 })).stdout.trim();
      if (isAbsolute(path)) await writeFile(remembered, path, { mode: 0o600 }).catch(() => undefined);
      return path;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new OmpError("Ryoni could not open the configured chat profile.");
    }
  }
  // Without OMP, the folder it would use is still where chats are written, so one on the way finds them.
  const profile = (process.env.OMP_PROFILE ?? process.env.PI_PROFILE)?.trim();
  if (profile && !/^[a-z0-9_-][a-z0-9._-]*$/i.test(profile)) throw new OmpError("Choose a valid chat profile.");
  const root = process.env.PI_CONFIG_DIR || process.env.OMP_CONFIG_DIR || ".omp";
  return process.env.PI_CODING_AGENT_DIR || join(isAbsolute(root) ? root : join(homedir(), root),
    ...(profile && profile !== "default" ? ["profiles", profile] : []), "agent");
}

export async function ompSessionRoots() {
  const config = await profilePath();
  if (!isAbsolute(config)) throw new OmpError("OMP returned an unavailable session directory.");
  const xdgRoot = join(process.env.XDG_DATA_HOME || join(homedir(), ".local/share"), "omp");
  const profile = /\/profiles\/([a-z0-9._-]+)\/agent\/?$/i.exec(config)?.[1];
  return [...new Set([join(config, "sessions"), join(xdgRoot, ...(profile ? ["profiles", profile, "sessions"] : ["sessions"]))])];
}

async function sessionPaths(roots: string[], strict = false) {
  const read = (path: string) => readdir(path, { withFileTypes: true }).catch(error => {
    if (strict && error.code !== "ENOENT") throw error;
    return [];
  });
  return (await Promise.all(roots.map(async root => {
    const entries = await read(root);
    const buckets = entries.filter(entry => entry.isDirectory());
    const paths = await Promise.all(buckets.map(async bucket => {
      const direct = await read(join(root, bucket.name));
      return direct.filter(entry => entry.isFile() && entry.name.endsWith(".jsonl")).map(entry => join(root, bucket.name, entry.name));
    }));
    return [...paths.flat(), ...entries.filter(entry => entry.isFile() && entry.name.endsWith(".jsonl")).map(entry => join(root, entry.name))];
  }))).flat();
}

/** Pruning requires checking actual session headers, not guessing their ids from filenames. */
export async function savedOmpChatIds(roots: string[]) {
  const paths = await sessionPaths(roots, true), ids = new Set<string>();
  for (let offset = 0; offset < paths.length; offset += 30) {
    for (const records of await Promise.all(paths.slice(offset, offset + 30).map(sessionMetadata))) {
      const id = records.find(row => row.type === "session")?.id;
      if (id) ids.add(id);
    }
  }
  return ids;
}

async function discover() {
  const files = await sessionPaths(await ompSessionRoots());
  const candidates = (await Promise.all(files.map(async path => {
    const stat = await lstat(path).catch(() => undefined);
    return { path, updated: stat?.isFile() ? stat.mtimeMs : 0 };
  }))).filter(file => file.updated > 0).sort((left, right) => right.updated - left.updated);
  const unique = new Map<string, ScannedChat>();
  const entriesByPath = new Map<string, Entry>();
  for (let offset = 0; offset < candidates.length; offset += 30) {
    const batch = await Promise.all(candidates.slice(offset, offset + 30).map(({ path, updated }) => item(path, updated).catch(() => undefined)));
    for (const row of batch) {
      if (!row) continue;
      const { entry } = row;
      entriesByPath.set(normalize(entry.path), entry);
      if (!unique.has(entry.id)) unique.set(entry.id, row);
    }
  }
  const entriesById = new Map(Array.from(unique, ([id, { entry }]) => [id, entry]));
  checked = Date.now();
  return catalog = Array.from(unique.values(), ({ entry, parent, createdAt }) => {
    const forkedFrom = forkOrigin(entry.id, parent, createdAt, entriesById, entriesByPath);
    return forkedFrom ? { ...entry, forkedFrom } : entry;
  });
}

function list(refresh = false) {
  if (!refresh && Date.now() - checked < 3500) return Promise.resolve(catalog);
  return loading ??= discover().finally(() => { loading = undefined; });
}

export async function ompChats(refresh = false): Promise<OmpChat[]> {
  const [entries, staged, trashed] = await Promise.all([list(refresh), stagedOmpChats(), trashedChatIds()]);
  if (staged.size) void retireStagedOmpChats(entries).catch(() => undefined);
  for (const entry of entries) {
    const pending = unsaved.get(entry.id);
    if (pending && (pending.updated <= entry.updated ||
      (pending.path === entry.path && pending.title === entry.title && pending.forkedFrom?.id === entry.forkedFrom?.id))) unsaved.delete(entry.id);
  }
  const known = new Map(staged);
  for (const entry of entries) known.set(entry.id, entry);
  for (const entry of unsaved.values()) known.set(entry.id, entry);
  return [...known.values()].filter(entry => !trashed.has(entry.id)).sort((left, right) => right.updated - left.updated).map(entry => {
    const chat = publicEntry(entry);
    if (!chat.forkedFrom) return chat;
    const title = known.get(chat.forkedFrom.id)?.title ?? chat.forkedFrom.title;
    return title === chat.forkedFrom.title ? chat : { ...chat, forkedFrom: { ...chat.forkedFrom, title } };
  });
}

export async function findOmpChat(id: string) {
  if (typeof id !== "string" || !sessionId.test(id)) throw new OmpError("This chat is unavailable.");
  if ((await trashedChatIds()).has(id)) throw new OmpError("This chat is unavailable.");
  const known = unsaved.get(id) ?? catalog.find(item => item.id === id) ?? (await list()).find(item => item.id === id);
  if (known) return known;
  const chat = (await stagedOmpChats()).get(id);
  if (!chat) throw new OmpError("This chat is unavailable. Refresh the chat list.");
  // Clearing a restored draft must leave its open composer usable until the next launch.
  rememberOmpChat(chat);
  return chat;
}

/** Delete takes the chat out of every live view of it. The trash manifest is what brings it back. */
export function forgetOmpChat(entry: Entry) {
  unsaved.delete(entry.id);
  catalog = catalog.filter(item => item.id !== entry.id);
  transcripts.delete(entry.path);
}

/** The chat file holds what was said. Which harness goes on with it is kept beside it. */
export function publicEntry({ path: _path, draftOnly: _draftOnly, ...chat }: Entry): OmpChat {
  const own = chatHarness(chat.id);
  if (!own) return chat;
  // `own` is who wrote the file; the harness and model say where it goes on from here.
  // The saved error is cleared as soon as a turn starts again, so it is the last turn's.
  const publicChat: OmpChat = { ...chat, own: own.origin === "ryoni", workdir: own.workdir,
    ...(own.error && { failed: true as const }), ...(own.stopped && !own.error && { stopped: true as const }) };
  return own.harness !== "omp" ? { ...publicChat, harness: own.harness, model: own.model } : publicChat;
}

export function rememberOmpChat(entry: Entry) { unsaved.set(entry.id, entry); }

export async function loadOmpForkOrigin(path: string, id: string, prior: Entry): Promise<OmpChat["forkedFrom"]> {
  const records = await sessionMetadata(path).catch(() => []);
  const header = records.find(record => record.type === "session" && record.id === id);
  const parent = forkParent(header);
  if (!parent) return;
  const entries = [...catalog, ...unsaved.values(), prior];
  return forkOrigin(id, parent, creationTime(header), new Map(entries.map(entry => [entry.id, entry])),
    new Map(entries.map(entry => [normalize(entry.path), entry])));
}

export async function readOmpMessages(path: string, promptId?: string, before?: string): Promise<OmpTranscriptMessage[]> {
  const metadata = await lstat(path).catch(error => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (!metadata?.isFile()) return [];
  const stamp = `${metadata.ino}:${metadata.size}:${metadata.mtimeMs}`;
  const cached = transcripts.get(path);
  if (!promptId && !before && cached?.stamp === stamp) return cached.messages;
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  const file = handle.createReadStream();
  const rows = createInterface({ input: file, crlfDelay: Infinity });
  type TranscriptRow = NonNullable<ReturnType<typeof transcriptEntry>>;
  const branch = new Map<string, { parent?: string; row?: TranscriptRow }>();
  let leaf: string | undefined;
  try {
    for await (const line of rows) {
      const entry = parse(line);
      if (!entry.id || entry.type === "session") continue;
      leaf = entry.id;
      const parent = entry.parentId || undefined;
      branch.set(leaf, { parent, row: entry.type === "message" || entry.type === "custom_message" || entry.type === "custom" ? transcriptEntry(entry, "history", branch.size, 18000) : undefined });
    }
  } finally { file.destroy(); }
  const records: TranscriptRow[] = [];
  if (before) {
    if (!branch.has(before)) return [];
    leaf = branch.get(before)?.parent;
  }
  const visited = new Set<string>();
  let found = false;
  while (leaf && !visited.has(leaf) && (promptId ? !found || records.length < 65 : records.length < 600)) {
    visited.add(leaf);
    const entry = branch.get(leaf);
    if (entry?.row) {
      if (promptId && entry.row.type === "message" && entry.row.value.promptId === promptId) found = true;
      if (promptId && !found && records.length >= 23) records.shift();
      records.push(entry.row);
    }
    leaf = entry?.parent;
  }
  if (promptId) return found ? composeTranscript(records.reverse()) : [];
  const messages = composeTranscript(records.reverse());
  if (before) return messages;
  if (transcripts.size >= 6) transcripts.delete(transcripts.keys().next().value!);
  transcripts.set(path, { stamp, messages });
  return messages;
}

/** The first message of a chat that holds the words, with the prompt it belongs to so the window can open there. */
async function firstMention(entry: Entry, asked: string, needle: RegExp, deadline: number): Promise<OmpMessageHit | undefined> {
  const handle = await open(entry.path, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => undefined);
  if (!handle) return;
  const file = handle.createReadStream();
  let prompt: string | undefined, index = 0;
  try {
    for await (const line of createInterface({ input: file, crlfDelay: Infinity })) {
      if (Date.now() > deadline) return;
      // Most of a saved chat is tool output. Only what was said is searched, so only those lines are parsed.
      const asking = line.includes('"role":"user"');
      if (!asking && !(line.includes('"role":"assistant"') && needle.test(line))) continue;
      const row = transcriptEntry(parse(line), "history", index++, 18000);
      if (row?.type !== "message") continue;
      if (row.value.role === "user") prompt = row.value.promptId;
      const at = row.value.text.toLowerCase().indexOf(asked);
      if (at < 0) continue;
      const from = Math.max(0, at - 18);
      return { chatId: entry.id, title: entry.title, cwd: entry.cwd, ...(entry.local ? { local: true } : {}), ...(prompt ? { prompt } : {}),
        text: (from ? "…" : "") + row.value.text.slice(from, at + asked.length + 110).replace(/\s+/g, " ").trim() };
    }
  } finally { file.destroy(); }
}

/** Chats where the words were said, newest first. grep picks the files, so gigabytes of tool output are never parsed. */
export async function searchOmpMessages(query: string, budget = 8000, among?: Entry[]): Promise<{ hits: OmpMessageHit[]; partial?: true }> {
  const asked = query.trim().toLowerCase();
  if (asked.length < 3 || asked.length > 200) return { hits: [] };
  // The files hold JSON, so a quote or a line break in the words is written the way JSON writes it.
  const written = JSON.stringify(asked).slice(1, -1), needle = new RegExp(written.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  const deadline = Date.now() + budget, trashed = among ? new Set<string>() : await trashedChatIds();
  const entries = (among ?? await list()).filter(entry => !trashed.has(entry.id)).sort((left, right) => right.updated - left.updated);
  const hits: OmpMessageHit[] = [];
  // Starting grep costs more than reading 40 chats, so each batch is twice the last: recent chats answer
  // at once, and thousands of old ones take a handful of runs, four at a time.
  for (let offset = 0, size = 40; offset < entries.length && hits.length < 12; offset += size, size = Math.min(size * 2, 1600)) {
    const left = deadline - Date.now();
    if (left < 200) return { hits, partial: true };
    const batch = entries.slice(offset, offset + size), share = Math.max(40, Math.ceil(batch.length / 4));
    // ponytail: a scan with a time limit, and only ASCII letters match in either case. An index is the upgrade.
    let late = false;
    const found = (await Promise.all(Array.from({ length: Math.ceil(batch.length / share) }, (_, part) =>
      exec("grep", ["-l", "-i", "-F", "-e", written, "--", ...batch.slice(part * share, (part + 1) * share).map(entry => entry.path)],
        { timeout: left, maxBuffer: 1 << 22, env: { ...process.env, LC_ALL: "C" } })
        .then(out => out.stdout, (error: { killed?: boolean; stdout?: string }) => { late ||= !!error.killed; return String(error.stdout ?? ""); })))).join("\n");
    const paths = new Set(found.split("\n"));
    for (const entry of batch) {
      if (hits.length >= 12 || !paths.has(entry.path)) continue;
      const hit = await firstMention(entry, asked, needle, deadline);
      if (hit) hits.push(hit);
    }
    if (late) return { hits, partial: true };
  }
  return { hits };
}

export async function readNativeChatImage(chatId: string, ref: ChatImageRef, agentId?: string) {
  const chat = await findOmpChat(chatId).catch(() => undefined);
  if (!chat) return;
  const path = agentId ? (await childSessions(chat.path)).get(agentId)?.path : chat.path;
  if (!path) return;
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => undefined);
  if (!handle) return;
  if (!(await handle.stat()).isFile()) { await handle.close(); return; }
  const file = handle.createReadStream();
  const rows = createInterface({ input: file, crlfDelay: Infinity });
  try {
    for await (const line of rows) {
      const entry = parse(line);
      if (!entry.message || !["user", "toolResult"].includes(entry.message.role ?? "") || !Array.isArray(entry.message.content)) continue;
      for (const item of entry.message.content) {
        const block = item.type === "image" && chatImageBlock(item, entry.message.role === "toolResult" ? maxToolImageBytes : undefined);
        if (block && block.mimeType === ref.mimeType && chatImageReference(block, "").id === ref.id) return block.data;
      }
    }
  } finally { file.destroy(); }
}

// OMP retires completed children from the RPC registry. Accept only its own task sessions
// directly under this chat, with a matching parent header, never a renderer-supplied path.
export async function childSessions(parent: string, depth = 0, parentId?: string) {
  const children = new Map<string, { path: string; agent: OmpSubagent }>();
  const root = parent.replace(/\.jsonl$/, "");
  if (depth > 5 || root === parent || !(await lstat(root).catch(() => undefined))?.isDirectory()) return children;
  const files = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const file of files) {
    if (!file.isFile() || !/^[\w.-]{1,180}\.jsonl$/.test(file.name)) continue;
    const path = join(root, file.name);
    const entries = await sessionMetadata(path).catch(() => []);
    const header = entries.find(row => row.type === "session");
    if (!header || header.forkTrigger !== "task" || header.parentSession !== parent) continue;
    const id = basename(file.name, ".jsonl");
    const model = sessionModel(entries.findLast(row => row.type === "model_change"));
    const assignment = transcriptText(entries.find(row => row.message?.role === "user")?.message)
      .replace(/^Complete assignment thoroughly:\s*/, "").slice(0, 800);
    const agent: OmpSubagent = { id, name: id, status: "archived", assignment, parentId,
      startedAt: Date.parse(header.timestamp ?? "") || undefined,
      model };
    children.set(id, { path, agent });
    for (const [child, value] of await childSessions(path, depth + 1, id)) children.set(child, value);
  }
  return children;
}
