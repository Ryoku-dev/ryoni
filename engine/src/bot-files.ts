import { constants } from "node:fs";
import { link, open, lstat, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { basename, isAbsolute, join, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { botDocuments, botMemoryLimit, type BotDocumentName, type BotFilesReply, type BotFilesRequest } from "../../desktop/src/bot-files-api";
import { controllerDocuments } from "../../desktop/src/controller-documents";
import { controllerBotId, type Bot } from "../../desktop/src/model";
import { openBotHome } from "./bot-home";
import { maskSecrets, secretLike } from "./secret-mask";

const textLimit = 512 * 1024;
const imageLimit = 3 * 1024 * 1024;
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const writes = new Map<string, Promise<unknown>>();
const initializing = new Map<string, Promise<void>>();
const controllerMarker = ".ryoni-controller-documents-v1";
const builtInMarker = ".ryoni-built-in-documents";

async function homeFor(bot: Bot) {
  const directory = await openBotHome(bot.id);
  if (!(await lstat(directory)).isDirectory()) throw new Error("The bot workspace is unavailable.");
  return realpath(directory);
}

async function scopedPath(home: string, value: unknown, rootAllowed = false) {
  if (value === "" && rootAllowed) return home;
  if (typeof value !== "string" || !value || value.length > 4096 || /[\\\0]/.test(value)) throw new Error("Choose a file inside this bot’s workspace.");
  const parts = value.split("/");
  if (parts.some(part => !part || part === "." || part === ".." || part.startsWith(".ryoni-")) || parts[0] === "sessions") {
    throw new Error("Choose a file inside this bot’s workspace.");
  }
  let path = home;
  for (const part of parts) {
    path = join(path, part);
    if ((await lstat(path)).isSymbolicLink()) throw new Error("Linked files open through the system’s file manager.");
  }
  const resolved = await realpath(path);
  if (!resolved.startsWith(home + sep)) throw new Error("Choose a file inside this bot’s workspace.");
  return resolved;
}

async function readBytes(path: string, limit: number) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error("Choose a regular file.");
    if (info.size > limit) throw new Error("This file is too large for the preview.");
    const data = Buffer.alloc(Math.min(info.size + 1, limit + 1));
    let length = 0;
    while (length < data.length) {
      const { bytesRead } = await file.read(data, length, data.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > limit) throw new Error("This file is too large for the preview.");
    if (length > info.size) throw new Error("The file changed while opening. Try again.");
    return data.subarray(0, length);
  } finally { await file.close(); }
}

async function readText(path: string) {
  const data = await readBytes(path, textLimit);
  if (data.includes(0)) throw new Error("This file does not contain plain text.");
  try { return new TextDecoder("utf-8", { fatal: true }).decode(data); }
  catch { throw new Error("This file does not contain UTF-8 text."); }
}

const documentName = (path: string): path is BotDocumentName => (botDocuments as readonly string[]).includes(path);

function initialize(home: string, bot: Bot) {
  const existing = initializing.get(home);
  if (existing) return existing;
  const job = initializeDocuments(home, bot).finally(() => initializing.delete(home));
  initializing.set(home, job);
  return job;
}

async function initializeDocuments(home: string, bot: Bot) {
  const seed: Record<BotDocumentName, string> = { "SOUL.md": bot.instructions, "SYSTEM.md": bot.systemPrompt, "MEMORY.md": bot.memory };
  const controller = bot.id === controllerBotId;
  const marker = join(home, controllerMarker);
  const migrate = controller && !await lstat(marker).catch(error => { if (error.code !== "ENOENT") throw error; });
  await Promise.all(botDocuments.map(async name => {
    const target = join(home, name);
    const original = await lstat(target).catch(error => { if (error.code !== "ENOENT") throw error; });
    const text = seed[name] || (controller ? controllerDocuments[name] : "");
    if (original) {
      if (migrate && original.isFile() && original.size === 0) {
        const document = await open(target, constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const current = await document.stat();
          if (current.isFile() && current.ino === original.ino && current.size === 0) {
            await document.writeFile(text, "utf8");
            await document.sync();
          }
        } finally { await document.close(); }
      }
      return;
    }
    const temporary = join(home, `.ryoni-${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, text, { flag: "wx", mode: 0o600, flush: true });
      await link(temporary, target).catch(error => { if (error.code !== "EEXIST") throw error; });
    } finally { await rm(temporary, { force: true }); }
  }));
  if (migrate) await writeFile(marker, "", { flag: "wx", mode: 0o600 }).catch(error => { if (error.code !== "EEXIST") throw error; });
}

async function importFiles(home: string, sources: string[]) {
  if (!Array.isArray(sources) || sources.length > 24 || sources.some(path => typeof path !== "string" || path.length > 4096 || !isAbsolute(path))) {
    throw new Error("Choose up to 24 local files to import.");
  }
  const imported: string[] = [], skipped: string[] = [];
  for (const path of sources) {
    const name = basename(path);
    const temporary = join(home, `.ryoni-${randomUUID()}.tmp`);
    try {
      if (!name || name === "sessions" || name.startsWith(".ryoni-") || /[\\\0]/.test(name)) throw new Error("Reserved file name.");
      const input = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        if (!(await input.stat()).isFile()) throw new Error("Choose a regular file.");
        const output = await open(temporary, "wx", 0o600);
        try {
          await pipeline(input.createReadStream(), output.createWriteStream());
          await link(temporary, join(home, name));
          imported.push(name);
        } finally { await output.close(); }
      } finally { await input.close(); }
    } catch { skipped.push(name); }
    finally { await rm(temporary, { force: true }); }
  }
  return { imported, skipped };
}

export async function readBotDocuments(bot: Bot, includeMemory = true): Promise<Record<BotDocumentName, string>> {
  const home = await homeFor(bot);
  await initialize(home, bot);
  const [soul, system, memory] = await Promise.all(botDocuments.map(async name =>
    name === "MEMORY.md" && !includeMemory ? "" : readText(await scopedPath(home, name))));
  return { "SOUL.md": soul, "SYSTEM.md": system, "MEMORY.md": memory };
}

async function saveDocument(home: string, request: Extract<BotFilesRequest, { op: "bot-document-save" }>) {
  const { path, text, revision } = request;
  if (!documentName(path) || typeof text !== "string" || text.includes("\0") || Buffer.byteLength(text) > textLimit || typeof revision !== "string") {
    throw new Error("Choose an instruction or memory document and enter valid text.");
  }
  const key = join(home, path);
  const previous = writes.get(key) ?? Promise.resolve();
  const job = previous.catch(() => undefined).then(async () => {
    const target = await scopedPath(home, path);
    const current = await readText(target);
    if (hash(current) !== revision) throw new Error("The file changed on disk. Reload it before saving.");
    if (path === "MEMORY.md") {
      // Existing longer documents can still be shortened without discarding anything.
      if (text.length > botMemoryLimit && text.length >= current.length)
        throw new Error("Bot memory is full. Shorten the notes before saving.");
      if (secretLike.test(text) || maskSecrets(text) !== text)
        throw new Error("Remove passwords, tokens and keys before saving to bot memory.");
    }
    const temporary = join(home, `.ryoni-${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, text, { flag: "wx", mode: 0o600, flush: true });
      await rename(temporary, target);
    } finally { await rm(temporary, { force: true }); }
    return { path, text, revision: hash(text) };
  });
  writes.set(key, job);
  try { return await job; }
  finally { if (writes.get(key) === job) writes.delete(key); }
}

/** Gives a built-in bot its current documents where the saved text is one it was given before: a release older than
 * the marker (earlier, as sha256) or the text the marker says it got last. Text the owner edited stays. A document not
 * written yet is left for the seed. Returns the same test by document, for the bot's seed fields. */
export async function refreshBuiltInDocuments(bot: Bot, current: Partial<Record<BotDocumentName, string>>,
  earlier: Partial<Record<BotDocumentName, ReadonlySet<string>>>) {
  const home = await homeFor(bot);
  const marker = join(home, builtInMarker);
  const before = await readText(marker).catch(() => "");
  const given = (() => { try { return JSON.parse(before) as Record<string, unknown>; } catch { return {}; } })();
  // Per document, so one document's built-in text pasted into another counts as the owner's edit.
  const unedited = (path: BotDocumentName, text: string) => earlier[path]?.has(hash(text)) || given?.[path] === hash(text);
  for (const [path, text] of Object.entries(current) as [BotDocumentName, string][]) {
    const saved = await readText(join(home, path)).catch(() => undefined);
    if (saved !== undefined && saved !== text && unedited(path, saved)) await saveDocument(home, { op: "bot-document-save", botId: bot.id, path, text, revision: hash(saved) });
  }
  const after = JSON.stringify(Object.fromEntries(Object.entries(current).map(([path, text]) => [path, hash(text!)])));
  if (after !== before) {
    const temporary = join(home, `.ryoni-${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, after, { flag: "wx", mode: 0o600, flush: true });
      await rename(temporary, marker);
    } finally { await rm(temporary, { force: true }); }
  }
  return unedited;
}

function imageType(data: Buffer) {
  if (data.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return "image/png";
  if (data.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"))) return "image/jpeg";
  if (/^GIF8[79]a$/.test(data.toString("ascii", 0, 6))) return "image/gif";
  if (data.toString("ascii", 0, 4) === "RIFF" && data.toString("ascii", 8, 12) === "WEBP") return "image/webp";
}

export async function handleBotFiles(bot: Bot, request: Exclude<BotFilesRequest, { op: "bot-effective-prompt" }>): Promise<BotFilesReply> {
  try {
    const home = await homeFor(bot);
    await initialize(home, bot);
    if (request.op === "bot-file-import") return { botFileImport: await importFiles(home, request.sources) };
    if (request.op === "bot-document-save" && request.path === "MEMORY.md" && request.expectedMemoryUse &&
        request.expectedMemoryUse !== (bot.memoryUse ?? "all")) throw new Error("Memory settings changed. Check who receives notes and try again.");
    if (request.op === "bot-document-save") return { botFile: await saveDocument(home, request) };
    if (request.op === "bot-files") {
      const prefix = request.path ?? "";
      const directory = await scopedPath(home, prefix, true);
      if (!(await lstat(directory)).isDirectory()) throw new Error("Choose a folder.");
      const rows = await readdir(directory, { withFileTypes: true });
      return { botFiles: rows.filter(entry => (entry.isDirectory() || entry.isFile()) && !entry.name.startsWith(".ryoni-") &&
          (!!prefix || entry.name !== "sessions"))
        .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name, undefined, { numeric: true }))
        .slice(0, 1000).map(entry => ({ name: entry.name, path: prefix ? `${prefix}/${entry.name}` : entry.name, directory: entry.isDirectory() })) };
    }
    const file = await scopedPath(home, request.path);
    if (request.op === "bot-file-image") {
      const data = await readBytes(file, imageLimit);
      const type = imageType(data);
      if (!type) throw new Error("This image format is unavailable in the reader.");
      return { botFileImage: `data:${type};base64,${data.toString("base64")}` };
    }
    const text = await readText(file);
    return { botFile: { path: request.path, text, revision: hash(text) } };
  } catch (error) {
    return { botFileError: error instanceof Error && !("code" in error) ? error.message : "The bot file could not be opened." };
  }
}
