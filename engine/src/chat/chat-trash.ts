import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { link, readFile, lstat, mkdir, readdir, realpath, rename, rm, rmdir, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, resolve, sep } from "node:path";
import { harnessIds } from "../../../desktop/src/harness/harness-api";
import { renamedLocal } from "../../../desktop/src/harness/local-api";
import type { ProjectChatAccess, Workspace } from "../../../desktop/src/model";
import type { DeletedChat } from "../../../desktop/src/chat/chat-api";
import { chatTrashDays, type OmpThreadState } from "../../../desktop/src/chat/thread-state";
import { chatHarness, nativeUsedElsewhere, putChatRecord, takeChatRecord, type ChatHarness } from "../harness/chat-state";
import { OmpError } from "../harness/omp/client";
import { engineHome } from "../paths";
import { ompSessionRoots, savedOmpChatIds, type Entry } from "./saved-chats";

/** What Ryoni keeps beside the transcript, so undo returns the chat as the owner left it. */
export interface ChatRecords { draft?: string; state?: OmpThreadState; access?: ProjectChatAccess; staged?: Entry }
interface Move { name: string; from: string; object?: string }
interface Kept extends DeletedChat {
  record?: ChatHarness; data?: ChatRecords; planned?: Move[]; moved: Move[];
  phase?: "moving" | "deleted" | "restoring";
}

const day = 86_400_000;
const root = join(engineHome, "chat-trash");
const hiddenFile = join(engineHome, "hidden-chats.json");
const chatId = /^[a-z0-9][a-z0-9-]{5,89}$/i;
const pruneAt = 10_000;
type HiddenChat = string | { id: string; path: string };
const hiddenId = (row: HiddenChat) => typeof row === "string" ? row : row.id;
const hiddenError = () => new OmpError("Ryoni could not read the hidden chats list. It was not changed.");
let lastHidden: HiddenChat[] = [];
let hiddenWrites = Promise.resolve();
let ids: Promise<Set<string>> | undefined;
const jobs = new Map<string, Promise<unknown>>();
const operations = new Set<Promise<unknown>>();
export const deletingChats = new Set<string>();

export function refuseDeletingChat(id: string) {
  if (deletingChats.has(id)) throw new OmpError("This conversation is being deleted. Wait for it to finish.");
}

export function chatTrashJob<T>(id: string, run: () => Promise<T>) {
  const job = (jobs.get(id) ?? Promise.resolve()).catch(() => undefined).then(run);
  jobs.set(id, job);
  return job.finally(() => { if (jobs.get(id) === job) jobs.delete(id); });
}

export function trackChatTrash<T>(run: () => Promise<T>) {
  const job = run();
  operations.add(job);
  return job.finally(() => { operations.delete(job); });
}

export const chatTrashBusy = () => operations.size > 0 || jobs.size > 0;

export async function waitForChatTrash() {
  while (chatTrashBusy()) await Promise.allSettled([...operations, ...jobs.values()]);
}

/** A chat that is still running, or waiting on the owner, is not safe to take away yet. */
export function deleteBlocker(activity?: { working?: boolean; attention?: boolean }) {
  if (activity?.working) return "Stop this conversation before deleting it.";
  if (activity?.attention) return "Answer what this conversation is waiting for, then delete it.";
}

/** Sessions live in OMP's own folder; a chat Ryoni wrote is only Ryoni's data inside these. */
export function chatDataRoots(sessionRoots: string[]) {
  return [...new Set([...sessionRoots, join(engineHome, "harness")].map(path => path.endsWith(sep) ? path.slice(0, -1) : path))];
}

const inside = (path: string, roots: string[]) => roots.some(root => path === root || path.startsWith(root + sep));
const safe = (path: string) => isAbsolute(path) && resolve(path) === path;
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
const stat = (path: string) => lstat(path).catch(error => { if (!missing(error)) throw error; });
function view({ id, title, cwd, deletedAt, own, attention, attentionReason, canPurge, data }: DeletedChat & { data?: ChatRecords }): DeletedChat {
  const draftPreview = title === "New conversation" && typeof data?.draft === "string" ? data.draft.trim().slice(0, 160) : "";
  return { id, title, cwd, deletedAt, own, ...(attention && { attention, attentionReason, canPurge }), ...(draftPreview && { draftPreview }) };
}
const kept = (id: string) => join(root, id);
const manifest = (id: string) => join(kept(id), "manifest.json");
const badManifest = () => new OmpError("Ryoni could not verify this trash manifest. Its data was kept.");
const nativeRoot = join(engineHome, "harness");

/**
 * Only a chat Ryoni wrote itself may have its file moved. The mark is set when the file is created,
 * so an adopted chat or one handed to another harness is hidden from the list but left on disk.
 */
export function ryoniWroteChat(entry: Entry, roots: string[]) {
  return chatHarness(entry.id)?.origin === "ryoni" && safe(entry.path) && inside(entry.path, roots);
}

async function resolvedPath(path: string): Promise<string> {
  try { return await realpath(path); }
  catch (error) { if (!missing(error) || await stat(path)) throw error; }
  return join(await resolvedPath(dirname(path)), basename(path));
}

const resolvedRoots = new Map<string, Promise<string>>();
function resolvedRoot(path: string) {
  const existing = resolvedRoots.get(path);
  if (existing) return existing;
  const pending = resolvedPath(path).catch(error => { resolvedRoots.delete(path); throw error; });
  resolvedRoots.set(path, pending);
  return pending;
}

async function within(path: string, allowed: string[]) {
  if ((await stat(path))?.isSymbolicLink()) return false;
  const target = await resolvedPath(path);
  const canonical = await Promise.all(allowed.map(resolvedRoot));
  return canonical.some(dir => target !== dir && inside(target, [dir]));
}

async function trashPath(id: string, path: string) {
  if ((await stat(root))?.isSymbolicLink() || (await stat(kept(id)))?.isSymbolicLink() ||
    (await stat(path))?.isSymbolicLink()) return false;
  const expected = join(await resolvedRoot(engineHome), "chat-trash", id);
  const target = await resolvedPath(path);
  return target !== expected && inside(target, [expected]);
}

async function writeKept(value: Kept) {
  const path = manifest(value.id), temporary = `${path}.${randomUUID()}.new`;
  try {
    await writeFile(temporary, JSON.stringify(value), { mode: 0o600, flag: "wx", flush: true });
    await rename(temporary, path);
  } finally { await rm(temporary, { force: true }); }
}

async function nativeMoves(id: string, record?: ChatHarness): Promise<Move[]> {
  const moves: Move[] = [];
  for (const harness of harnessIds) {
    const file = record?.native?.[harness]?.file;
    if (!file || !safe(file) || !inside(file, [nativeRoot]) || file === nativeRoot || nativeUsedElsewhere(file, id) ||
      !await within(file, [nativeRoot]) || !(await stat(file))?.isFile()) continue;
    const ext = /^[.][a-z0-9]{1,8}$/i.test(extname(file)) ? extname(file) : ".file";
    if (!moves.some(item => item.from === file)) moves.push({ name: `native/${harness}${ext}`, from: file });
  }
  return moves;
}

function knownName(name: unknown): name is string {
  if (name === "chat.jsonl" || name === "children") return true;
  if (typeof name !== "string") return false;
  const native = /^native\/([a-z-]+)\.[a-z0-9]{1,8}$/i.exec(name);
  return !!native && harnessIds.some(harness => harness === native[1]);
}

async function readKept(id: string): Promise<Kept | undefined> {
  if (!chatId.test(id)) return;
  if (!await trashPath(id, manifest(id))) throw badManifest();
  const text = await readFile(manifest(id), "utf8").catch(error => { if (!missing(error)) throw error; });
  if (text === undefined) return;
  let value: Kept;
  try { value = JSON.parse(text); } catch { throw badManifest(); }
  const valid = (items: Move[]) => Array.isArray(items) && items.every(item => knownName(item?.name) &&
    typeof item.from === "string" && safe(item.from) && (item.object === undefined || /^\d+:\d+$/.test(item.object))) &&
    new Set(items.map(item => item.name)).size === items.length && new Set(items.map(item => item.from)).size === items.length;
  if (!value || value.id !== id || typeof value.title !== "string" || typeof value.cwd !== "string" ||
    !Number.isSafeInteger(value.deletedAt) || typeof value.own !== "boolean" || !valid(value.moved) ||
    (value.phase !== undefined && (!['moving', 'deleted', 'restoring'].includes(value.phase) || !valid(value.planned!) ||
      value.moved.some(item => !value.planned!.some(plan => item.name === plan.name && item.from === plan.from))))) throw badManifest();
  return value;
}

async function checkPaths(value: Kept, roots: string[]) {
  for (const item of value.planned ?? value.moved) {
    const allowed = item.name.startsWith("native/") ? [nativeRoot] : roots;
    if (!inside(item.from, allowed) || allowed.includes(item.from) ||
      !await within(item.from, allowed) || !await trashPath(value.id, join(kept(value.id), item.name))) throw badManifest();
  }
  const staged = value.data?.staged;
  if (staged && (staged.id !== value.id || typeof staged.path !== "string" || !safe(staged.path) ||
    !inside(staged.path, roots) || roots.includes(staged.path) || !await within(staged.path, roots))) throw badManifest();
}

type FileInfo = Awaited<ReturnType<typeof stat>>;
const correctType = (item: Move, info: FileInfo) => item.name === "children" ? info?.isDirectory() : info?.isFile();
const fileObject = (info: FileInfo) => info ? `${info.dev}:${info.ino}` : undefined;
const restoreConflict = () => new OmpError("A file or folder already exists where this chat was saved. Restoring would replace it.");

async function returnMove(id: string, item: Move, recovering = false) {
  const from = join(kept(id), item.name);
  const saved = await stat(from), original = await stat(item.from);
  if (!saved && correctType(item, original) && item.object === fileObject(original)) return;
  if (!correctType(item, saved) || (item.object && item.object !== fileObject(saved))) {
    throw new OmpError("A saved file for this chat is missing or has changed. Its trash entry was kept.");
  }
  if (original) {
    if (saved!.isFile() && original.isFile() && saved!.dev === original.dev && saved!.ino === original.ino) {
      await unlink(from);
      return;
    }
    // Older builds reserved the name with mkdir. On startup only, an empty
    // subagent folder can be replaced without discarding any new data.
    if (!recovering || !saved!.isDirectory() || !original.isDirectory() || (await readdir(item.from)).length) throw restoreConflict();
  }
  await mkdir(dirname(item.from), { recursive: true, mode: 0o700 });
  if (saved!.isDirectory()) {
    try { await rename(from, item.from); }
    catch (error) {
      if (["EEXIST", "ENOTEMPTY", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) throw restoreConflict();
      throw error;
    }
  } else {
    try { await link(from, item.from); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") throw restoreConflict(); throw error; }
    await unlink(from);
  }
}

async function recoveryJournal(id: string, sessionRoot: string): Promise<Kept> {
  const name = join(sessionRoot, "-ryoni-recovered", id);
  const planned: Move[] = [
    { name: "chat.jsonl", from: `${name}.jsonl` }, { name: "children", from: name },
    ...(await readdir(join(kept(id), "native")).catch(error => { if (!missing(error)) throw error; return []; }))
      .map(file => ({ name: `native/${file}`, from: join(nativeRoot, "recovered", id, file) })).filter(item => knownName(item.name)),
  ];
  const moved: Move[] = [];
  for (const item of planned) if (await stat(join(kept(id), item.name))) moved.push(item);
  if (!moved.length) throw new OmpError("No recoverable chat files were found. The trash entry was kept.");
  return { id, title: `Recovered chat ${id}`, cwd: "", own: true, deletedAt: Date.now(), planned: moved, moved, phase: "restoring" };
}

async function readHidden(): Promise<HiddenChat[]> {
  try {
    const text = await readFile(hiddenFile, "utf8").catch(error => {
      if (!missing(error) || lastHidden.length) throw error;
      return "[]";
    });
    const rows: HiddenChat[] = JSON.parse(text);
    if (!Array.isArray(rows) || !rows.every(row => typeof row === "string" ? chatId.test(row) :
      !!row && typeof row.id === "string" && chatId.test(row.id) && typeof row.path === "string" && safe(row.path))) throw hiddenError();
    return lastHidden = rows;
  } catch { throw hiddenError(); }
}

async function pruneHidden(rows: HiddenChat[], roots: string[]) {
  if (rows.length <= pruneAt) return rows;
  try {
    const presentRoots = (await Promise.all(roots.map(async root => (await stat(await resolvedRoot(root)))?.isDirectory() ? root : undefined)))
      .filter((root): root is string => !!root);
    const possible = new Set<string>();
    for (const row of rows) if (typeof row !== "string" && inside(row.path, presentRoots) && !await stat(row.path)) possible.add(row.id);
    if (!possible.size) return rows;
    const [listed, recovering] = await Promise.all([savedOmpChatIds(roots), trashFolders()]);
    for (const id of [...listed, ...recovering]) possible.delete(id);
    return rows.filter(row => !possible.has(hiddenId(row)));
  } catch { return rows; }
}

function changeHidden(change: (rows: HiddenChat[]) => HiddenChat[], roots: string[]) {
  const job = hiddenWrites.then(async () => {
    const next = await pruneHidden(change(await readHidden()), roots);
    const temporary = `${hiddenFile}.${randomUUID()}.new`;
    try {
      await writeFile(temporary, JSON.stringify(next), { mode: 0o600, flag: "wx", flush: true });
      await rename(temporary, hiddenFile);
      lastHidden = next;
      changed();
    } finally { await rm(temporary, { force: true }); }
  });
  hiddenWrites = job.catch(() => undefined);
  return job;
}

function changed() { ids = undefined; }

async function hasOnly(id: string, names: string[]) {
  const dir = kept(id);
  const top = await readdir(dir);
  const allowed = new Set(["manifest.json", ...names.map(name => name.split("/")[0])]);
  if (top.some(name => !allowed.has(name))) return false;
  if (!top.includes("native")) return true;
  const native = join(dir, "native");
  return (await stat(native))?.isDirectory() && (await readdir(native)).every(name => names.includes(`native/${name}`));
}

async function completed(value: Kept, roots: string[]) {
  if (value.phase !== "deleted" && value.phase !== undefined) return false;
  if (value.own && value.record?.origin !== "ryoni") return false;
  if (value.planned && value.planned.length !== value.moved.length) return false;
  await checkPaths(value, roots);
  for (const item of value.moved) {
    const saved = await stat(join(kept(value.id), item.name));
    if (!correctType(item, saved) || (item.object && item.object !== fileObject(saved))) return false;
  }
  return hasOnly(value.id, value.moved.map(item => item.name));
}

async function removeRestored(id: string) {
  const dir = kept(id);
  await rmdir(join(dir, "native")).catch(error => { if (!missing(error)) throw error; });
  await removeTemps(id);
  if (!await hasOnly(id, [])) throw new OmpError("There are still files in this trash entry. Ryoni kept them.");
  await unlink(manifest(id)).catch(error => { if (!missing(error)) throw error; });
  await rmdir(dir);
  changed();
}

const isTemp = (file: string) => /^manifest\.json\.[\da-f-]{36}\.new$/i.test(file);
async function removeTemps(id: string) {
  const dir = kept(id);
  for (const file of await readdir(dir, { withFileTypes: true })) {
    if (isTemp(file.name) && file.isFile()) await unlink(join(dir, file.name));
  }
}

async function trashFolders() {
  const entries = await readdir(root, { withFileTypes: true }).catch(error => { if (!missing(error)) throw error; return []; });
  return entries.filter(entry => entry.isDirectory() && chatId.test(entry.name)).map(entry => entry.name);
}

async function attentionFor(row: Kept, roots: string[]): Promise<Pick<DeletedChat, "attention" | "attentionReason" | "canPurge">> {
  const reason = (attentionReason: string, canPurge?: true) => ({ attention: true as const, attentionReason, canPurge });
  try {
    if (await completed(row, roots)) return {};
    await checkPaths(row, roots);
    const savedNames: string[] = [];
    let conflict = false;
    for (const item of row.planned ?? row.moved) {
      const saved = await stat(join(kept(row.id), item.name)), home = await stat(item.from);
      if (saved && correctType(item, saved) && item.object === fileObject(saved)) {
        savedNames.push(item.name);
        if (home && item.object !== fileObject(home)) conflict = true;
      } else if (saved || !home || item.object !== fileObject(home)) {
        return reason("A file is missing or has changed. Ryoni kept this entry so you can check its files.");
      }
    }
    const canPurge = row.own && row.record?.origin === "ryoni" && savedNames.length > 0 && await hasOnly(row.id, savedNames) ? true : undefined;
    return reason(conflict ? "A newer file now sits where this chat was. Restoring would replace it."
      : "An earlier change did not finish. Try restoring this chat again.", canPurge);
  } catch {
    return reason("Ryoni could not verify where this chat’s files belong. Check the files before moving them.");
  }
}

async function rows(roots: string[]): Promise<DeletedChat[]> {
  const found = await Promise.all((await trashFolders()).map(async id => {
    const row = await readKept(id).catch(() => undefined);
    if (row) return view({ ...row, ...await attentionFor(row, roots) });
    return { id, title: "Recovered chat", cwd: "", deletedAt: (await stat(kept(id)))?.mtimeMs ?? 0, own: false,
      attention: true as const, attentionReason: "Ryoni could not read the record for this chat. Check its files." };
  }));
  return found.sort((left, right) => right.deletedAt - left.deletedAt);
}

export async function deletedChats(): Promise<DeletedChat[]> {
  const roots = chatDataRoots(await ompSessionRoots().catch(() => []));
  for (const row of await rows(roots)) {
    if (row.attention || row.deletedAt >= Date.now() - chatTrashDays * day) continue;
    await chatTrashJob(row.id, async () => {
      const current = await readKept(row.id);
      // A legacy journal may have moved an adopted chat. Only a newer journal proves ownership.
      if (current?.phase === "deleted" && current.deletedAt < Date.now() - chatTrashDays * day && await completed(current, roots)) {
        await discardTrash(current);
      }
    }).catch(() => undefined);
  }
  return rows(roots);
}

export async function deleteStoredChat(entry: Entry, roots: string[], data: ChatRecords,
  removeRecords?: (keep: (data: ChatRecords) => Promise<void>) => Promise<void>): Promise<DeletedChat> {
  if (!entry || typeof entry.id !== "string" || !chatId.test(entry.id) || typeof entry.title !== "string") {
    throw new OmpError("This chat is unavailable.");
  }
  const { id, title, cwd } = entry;
  const own = ryoniWroteChat(entry, roots), dir = kept(id);
  const record = own ? chatHarness(id) : undefined;
  const planned: Move[] = [];
  if (own && (await stat(entry.path))?.isFile()) {
    planned.push({ name: "chat.jsonl", from: entry.path });
    const children = entry.path.replace(/\.jsonl$/, "");
    if (children !== entry.path && (await stat(children))?.isDirectory()) planned.push({ name: "children", from: children });
  }
  planned.push(...(await nativeMoves(id, record)).filter(item => !planned.some(plan => plan.from === item.from)));
  const value: Kept = { id, title, cwd, own, deletedAt: Date.now(), phase: "moving", record, data, planned, moved: [] };
  if (!await trashPath(id, manifest(id))) throw badManifest();
  await checkPaths(value, roots);
  await mkdir(root, { recursive: true, mode: 0o700 });
  try { await mkdir(dir, { mode: 0o700 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new OmpError("This chat already has a trash entry. Restore it first."); throw error; }
  changed();
  try {
    for (const item of planned) {
      const source = await stat(item.from);
      if (!correctType(item, source)) throw new OmpError("A chat file changed before it could be moved. Try again.");
      item.object = fileObject(source);
    }
    await writeKept(value);
    for (const item of planned) {
      const to = join(dir, item.name);
      await mkdir(dirname(to), { recursive: true, mode: 0o700 });
      if (fileObject(await stat(item.from)) !== item.object) throw new OmpError("A chat file changed before it could be moved. Try again.");
      // An atomic move cannot discard an external writer's changes during a cross-device copy.
      await rename(item.from, to);
      value.moved.push(item);
      await writeKept(value);
    }
    if (!own) await changeHidden(current => [...current.filter(row => hiddenId(row) !== id), safe(entry.path) ? { id, path: entry.path } : id],
      roots.filter(path => path !== nativeRoot));
  } catch (error) {
    let returned = true;
    for (const item of [...value.moved].reverse()) {
      try { await returnMove(id, item); } catch { returned = false; }
    }
    if (returned) await removeRestored(id).catch(() => undefined);
    if ((error as NodeJS.ErrnoException).code === "EXDEV") throw new OmpError("This chat is on a different drive from the trash. Ryoni kept its files.");
    throw error;
  }
  if (record) await takeChatRecord(id);
  await removeRecords?.(async latest => {
    value.data = { ...data, ...latest };
    await writeKept(value);
  });
  await writeKept({ ...value, phase: "deleted" });
  return view(value);
}

type Reapply = (id: string, data: ChatRecords, moving?: boolean) => Promise<void>;

async function returnChat(row: Kept, sessionRoots: string[], reapply?: Reapply, recovering = false) {
  const { id } = row;
  await checkPaths(row, chatDataRoots(sessionRoots));
  const planned = row.planned ?? row.moved;
  for (const item of planned) {
    const saved = await stat(join(kept(id), item.name));
    if (!item.object && correctType(item, saved) && !recovering) item.object = fileObject(saved);
  }
  const moving = recovering && row.phase === "moving";
  if (!moving) await writeKept({ ...row, planned, phase: "restoring" });
  let failure: unknown;
  for (const item of planned) {
    try {
      if (recovering && !item.object) throw badManifest();
      await returnMove(id, item, recovering && row.phase === "restoring");
    } catch (error) { if (!recovering) throw error; failure ??= error; }
  }
  if (failure) throw failure;
  if (row.record && (!moving || !chatHarness(id))) await putChatRecord(id, row.record);
  await reapply?.(id, row.data ?? {}, moving);
  if (!row.own) await changeHidden(current => current.filter(item => hiddenId(item) !== id), sessionRoots);
  await removeRestored(id);
  return { chat: view(row), data: row.data ?? {} };
}

export async function recoverTrash(reapply: Reapply) {
  const sessionRoots = await ompSessionRoots().catch(() => undefined);
  for (const id of await trashFolders()) {
    try {
      let row = await readKept(id);
      if (!row) {
        const files = await readdir(kept(id), { withFileTypes: true });
        if (files.every(file => file.isFile() && isTemp(file.name))) await removeRestored(id);
      } else {
        await removeTemps(id);
        // Undo in an older Ryoni must also bring Ryoni Local back under the name that version refuses.
        if (row.record?.model && renamedLocal(row.record.model) !== row.record.model) await writeKept(row = { ...row, record: { ...row.record, model: renamedLocal(row.record.model) } });
        if (sessionRoots && (row.phase === "moving" || row.phase === "restoring")) await returnChat(row, sessionRoots, reapply, true);
      }
    } catch { /* Keep the entry visible for manual recovery. */ }
  }
}

export function restoreStoredChat(id: string, reapply?: (data: ChatRecords) => Promise<void>) {
  return chatTrashJob(id, async () => {
    if (!chatId.test(id) || !(await stat(kept(id)))?.isDirectory()) return;
    const sessionRoots = await ompSessionRoots();
    const row = await readKept(id) ?? await recoveryJournal(id, sessionRoots[0]);
    return returnChat(row, sessionRoots, reapply && ((_, data) => reapply(data)));
  });
}

async function discardTrash(row: Kept) {
  if (!row.own) {
    if (!(await readHidden()).some(item => hiddenId(item) === row.id)) throw hiddenError();
    for (const item of await nativeMoves(row.id, chatHarness(row.id))) await unlink(item.from);
    await takeChatRecord(row.id);
  }
  await rm(kept(row.id), { recursive: true });
  changed();
}

export function showTrashFiles(id: string) {
  return chatTrashJob(id, async () => {
    if (!chatId.test(id) || !(await stat(kept(id)))?.isDirectory()) throw badManifest();
    const dir = await realpath(kept(id));
    if (dir !== join(await resolvedRoot(engineHome), "chat-trash", id)) throw badManifest();
    await promisify(execFile)("xdg-open", [dir], { timeout: 4000 });
  });
}

export function purgeStoredChat(id: string) {
  return chatTrashJob(id, async () => {
    if (!chatId.test(id)) throw new OmpError("This chat is unavailable.");
    if (!(await stat(kept(id)))?.isDirectory()) return;
    const row = await readKept(id);
    const status = row && await attentionFor(row, chatDataRoots(await ompSessionRoots()));
    if (!row || (status?.attention && !status.canPurge)) {
      throw new OmpError("This trash entry needs attention. Check its files before removing it.");
    }
    await discardTrash(row);
  });
}

/** Chats the list must not show, whether their files are kept or only their record was hidden. */
export function trashedChatIds() {
  if (ids) return ids;
  const pending = (async () => {
    const folders = await trashFolders();
    const hidden = await readHidden().catch(() => {
      if (ids === pending) changed();
      return lastHidden;
    });
    return new Set([...folders, ...hidden.map(hiddenId)]);
  })().catch(error => {
    if (ids === pending) changed();
    throw error;
  });
  return ids = pending;
}

export function withoutChatRecords(workspace: Workspace, id: string): { next: Workspace; data: ChatRecords } {
  const next = { ...workspace };
  const data: ChatRecords = {};
  const draft = workspace.ompDrafts?.[id];
  if (draft !== undefined) { data.draft = draft; next.ompDrafts = Object.fromEntries(Object.entries(workspace.ompDrafts ?? {}).filter(([key]) => key !== id)); }
  const state = workspace.ompThreadStates?.[id];
  if (state) { data.state = state; next.ompThreadStates = Object.fromEntries(Object.entries(workspace.ompThreadStates ?? {}).filter(([key]) => key !== id)); }
  const access = workspace.ompChatAccess?.[id];
  if (access) { data.access = access; next.ompChatAccess = Object.fromEntries(Object.entries(workspace.ompChatAccess ?? {}).filter(([key]) => key !== id)); }
  return { next, data };
}

export function withChatRecords(workspace: Workspace, id: string, data: ChatRecords): Workspace {
  const next = { ...workspace };
  if (data.draft !== undefined) next.ompDrafts = { ...workspace.ompDrafts, [id]: data.draft };
  if (data.state) next.ompThreadStates = { ...workspace.ompThreadStates, [id]: data.state };
  if (data.access) next.ompChatAccess = { ...workspace.ompChatAccess, [id]: data.access };
  return next;
}
