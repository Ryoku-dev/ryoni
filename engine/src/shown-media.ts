import { createHash, randomUUID } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { mkdir, open, readdir, realpath, rename, rm, stat, utimes, type FileHandle } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { shownType, shownTypes, type ShownMedia } from "../../desktop/src/shown-media-api";
import type { ConversationApproval } from "../../desktop/src/conversation-tools-api";
import { approveConversationAction } from "./conversation-approvals";
import { OmpError } from "./harness/omp/client";
import type { HostTool } from "./chat/host-tools";
import { engineHome } from "./paths";

const root = join(engineHome, "shown");
const storeLimit = 512 * 1024 * 1024;
const aliases: Record<string, string> = { htm: "html", jpeg: "jpg", opus: "ogg", markdown: "md", text: "txt", log: "txt" };

const ascii = (data: Buffer, start: number, text: string) => data.toString("latin1", start, start + text.length) === text;
const signatures: Record<string, (data: Buffer) => boolean> = {
  png: data => ascii(data, 0, "\x89PNG\r\n\x1a\n"),
  jpg: data => ascii(data, 0, "\xff\xd8\xff"),
  gif: data => ascii(data, 0, "GIF87a") || ascii(data, 0, "GIF89a"),
  webp: data => ascii(data, 0, "RIFF") && ascii(data, 8, "WEBP"),
  // A bare MPEG frame has 11 sync bits and layer III. ADTS AAC uses layer 0.
  mp3: data => ascii(data, 0, "ID3") || data[0] === 0xff && (data[1] & 0xe6) === 0xe2,
  wav: data => ascii(data, 0, "RIFF") && ascii(data, 8, "WAVE"),
  ogg: data => ascii(data, 0, "OggS"),
  flac: data => ascii(data, 0, "fLaC"),
  m4a: data => ascii(data, 4, "ftyp"),
  mp4: data => ascii(data, 4, "ftyp"),
  mov: data => ["ftyp", "moov", "mdat", "wide", "free"].some(name => ascii(data, 4, name)),
  webm: data => ascii(data, 0, "\x1a\x45\xdf\xa3"),
  pdf: data => ascii(data, 0, "%PDF-"),
  svg: data => /^\s*(<\?xml[^>]*>\s*|<!--[\s\S]*?-->\s*|<!DOCTYPE[^>]*>\s*)*<svg[\s>]/i.test(data.toString("utf8")),
  html: data => /^\s*</.test(data.toString("utf8")),
};
const textTypes = new Set(["html", "svg", "md", "csv", "txt"]);

async function prune(keep: string) {
  const files = (await Promise.all((await readdir(root)).map(async name => {
    const info = await stat(join(root, name)).catch(() => undefined);
    return info ? [{ name, size: info.size, at: info.mtimeMs }] : [];
  }))).flat().sort((a, b) => b.at - a.at);
  let total = files.find(file => file.name === keep)?.size ?? 0;
  for (const { name, size } of files) {
    if (name === keep) continue;
    total += size;
    if (total > storeLimit) await rm(join(root, name), { force: true });
  }
}

async function* parts(file: FileHandle) {
  const buffer = Buffer.alloc(256 * 1024);
  for (let at = 0; ;) {
    const { bytesRead } = await file.read(buffer, 0, buffer.length, at);
    if (!bytesRead) return;
    at += bytesRead;
    yield buffer.subarray(0, bytesRead);
  }
}

async function keepCopy(extension: string, write: (copy: FileHandle) => Promise<void>) {
  const { limit } = shownTypes[extension];
  await mkdir(root, { recursive: true, mode: 0o700 });
  const temporary = join(root, `${randomUUID()}.new`);
  const copy = await open(temporary, "wx+", 0o600);
  try {
    await write(copy);
    const { size } = await copy.stat();
    if (!size) throw new OmpError("This file is empty.");
    const start = Buffer.alloc(Math.min(size, textTypes.has(extension) ? limit : 4096));
    await copy.read(start, 0, start.length, 0);
    if (textTypes.has(extension)) {
      try { new TextDecoder("utf-8", { fatal: true }).decode(start); } catch { throw new OmpError("Save this file as UTF-8 text to show it."); }
      if (start.includes(0)) throw new OmpError("This file is not plain text.");
    }
    if (signatures[extension]?.(start) === false) throw new OmpError(`The contents are not a .${extension} file. Check the file or its extension.`);
    const hash = createHash("sha256");
    for await (const part of parts(copy)) hash.update(part);
    const id = `${hash.digest("hex")}.${extension}`;
    await rename(temporary, join(root, id));
    const now = new Date();
    await utimes(join(root, id), now, now);
    await prune(id);
    return { id, size };
  } finally {
    await copy.close();
    await rm(temporary, { force: true });
  }
}

const hidden = (path: string) => path.split(sep).some(part => part.startsWith("."));
const inside = (folder: string, path: string) => path.startsWith(folder.endsWith(sep) ? folder : folder + sep);

/** Opens a file an agent named. Without `ask`, only files inside `folder` are allowed. */
async function openShownFile(value: string, folder: string, ask?: (path: string) => Promise<void>) {
  if (!value.trim() || value.length > 4096 || value.includes("\0")) throw new OmpError("Give the path of a file.");
  const requested = resolve(folder, value);
  const base = await realpath(folder);
  const path = await realpath(requested).catch(() => { throw new OmpError("This file does not exist."); });
  const within = inside(base, path);
  if (!within && (inside(resolve(folder), requested) || inside(base, requested))) throw new OmpError("This link points outside the working folder. Show the real file instead.");
  if (hidden(within ? relative(base, path) : path)) throw new OmpError("Files in hidden folders, and hidden files, cannot be shown.");
  const suffix = extname(path).slice(1).toLowerCase();
  const extension = aliases[suffix] ?? suffix;
  const type = Object.hasOwn(shownTypes, extension) ? shownTypes[extension] : undefined;
  if (!type) throw new OmpError("Ryoni can show HTML, images, audio, video, PDF, Markdown, CSV and text files.");
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => { throw new OmpError("This file cannot be read."); });
  try {
    const info = await file.stat();
    if (!info.isFile() || await realpath(`/proc/self/fd/${file.fd}`) !== path) throw new OmpError("Choose a regular file.");
    if (info.size > type.limit) throw new OmpError(`This file is too large to show. The limit for this type is ${type.limit / 1024 / 1024} MB.`);
    if (!within) {
      if (!ask) throw new OmpError("This file is outside the working folder.");
      await ask(path);
    }
    const documentPath = within && type.kind === "markdown" ? relative(base, path) : undefined;
    return { file, extension, limit: type.limit, documentPath, name: path.slice(path.lastIndexOf(sep) + 1), version: `${path}:${info.size}:${info.mtimeMs}` };
  } catch (error) { await file.close(); throw error; }
}

// An answer names the same file again on every reload, so an unchanged file keeps its copy.
const copies = new Map<string, { id: string; size: number }>();

async function copyShownFile(value: string, folder: string, ask?: (path: string) => Promise<void>) {
  const { file, extension, limit, name, version, documentPath } = await openShownFile(value, folder, ask);
  try {
    const kept = copies.get(version), now = new Date();
    if (kept && await utimes(join(root, kept.id), now, now).then(() => true, () => false)) return { ...kept, name, documentPath };
    const saved = await keepCopy(extension, async copy => {
      let length = 0;
      for await (const part of parts(file)) {
        length += part.length;
        if (length > limit) throw new OmpError("This file grew while Ryoni was reading it. Try again when it is finished.");
        await copy.write(part);
      }
    });
    copies.set(version, saved);
    return { ...saved, name, documentPath };
  } finally { await file.close(); }
}

const cleanTitle = (value: unknown) => typeof value === "string" ? value.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim().slice(0, 120) : "";
const remoteUrl = /^\s*(?:https?:)?\/\//i;
const remoteAttributes = new Set(["src", "poster", "background", "data"]);

function remoteSrcset(value: string) {
  // A comma inside a URL belongs to it (notably in data images).
  // Skip descriptors until the next separator when the URL has no trailing comma.
  const urls = /[^\s,][^\s]*/g;
  for (let url; (url = urls.exec(value));) {
    if (remoteUrl.test(url[0])) return true;
    if (url[0].endsWith(",")) continue;
    const comma = value.indexOf(",", urls.lastIndex);
    if (comma < 0) break;
    urls.lastIndex = comma + 1;
  }
  return false;
}

function remoteCss(css: string) {
  const tokens = /\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|(?<![\w-])url\(\s*["']?\s*((?:https?:)?\/\/)/gi;
  for (const token of css.matchAll(tokens)) if (token[1]) return true;
  return false;
}

function hasRemoteResources(html: string) {
  // Give feedback for resource references the page cannot load.
  // The renderer's CSP and network limits still enforce isolation.
  const tags = /<!--[\s\S]*?(?:-->|$)|<([a-z][^\s/<>"']*)((?:"[^"]*"|'[^']*'|[^"'<>])*)>/gi;
  for (let tag; (tag = tags.exec(html));) {
    if (!tag[1]) continue;
    const name = tag[1].toLowerCase();
    for (const attr of tag[2].matchAll(/([^\s=/"'<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
      const key = attr[1].toLowerCase(), value = attr[2] ?? attr[3] ?? attr[4] ?? "";
      if (remoteAttributes.has(key) || key === "href" && name === "link") {
        if (remoteUrl.test(value)) return true;
      } else if (key === "srcset" && remoteSrcset(value) || key === "style" && remoteCss(value)) return true;
    }
    if (name === "style" || name === "script" || name === "title" || name === "textarea") {
      const end = new RegExp(`</${name}(?=[\\s/>])[^>]*>`, "gi");
      end.lastIndex = tags.lastIndex;
      const close = end.exec(html);
      if (name === "style" && remoteCss(html.slice(tags.lastIndex, close?.index))) return true;
      tags.lastIndex = close ? end.lastIndex : html.length;
    }
  }
  return false;
}

export async function showMedia(input: Record<string, unknown>, folder: string, ask?: (path: string) => Promise<void>): Promise<ShownMedia> {
  const { html, path, height } = input;
  const title = cleanTitle(input.title);
  if (!title) throw new OmpError("Give it a short title.");
  if ((typeof html === "string") === (typeof path === "string")) throw new OmpError("Give either html or path, not both.");
  if (height !== undefined && (typeof height !== "number" || !Number.isInteger(height) || height < 80 || height > 2000)) throw new OmpError("Height must be a whole number from 80 to 2000.");
  let saved: { id: string; size: number; documentPath?: string };
  if (typeof html === "string") {
    const data = Buffer.from(html);
    if (data.length > shownTypes.html.limit) throw new OmpError("This page is too large to show. The limit is 2 MB.");
    if (hasRemoteResources(html)) throw new OmpError("A shown page cannot load remote images or files. Use web_images to show pictures, or pass path to an image file.");
    saved = await keepCopy("html", copy => copy.writeFile(data));
  } else saved = await copyShownFile(path as string, folder, ask);
  const { kind } = shownType(saved.id)!;
  return { id: saved.id, kind, title, size: saved.size, documentPath: saved.documentPath,
    height: kind === "html" ? height as number | undefined : undefined };
}

/** A page from a code block, previewed on request. Whatever it links from the network stays unloaded: the frame has none. */
export async function showCode(html: unknown, title: unknown): Promise<ShownMedia | undefined> {
  if (typeof html !== "string" || Buffer.byteLength(html) > shownTypes.html.limit) return;
  const saved = await keepCopy("html", copy => copy.writeFile(html)).catch(error => { if (error instanceof OmpError) return undefined; throw error; });
  return saved && { id: saved.id, kind: "html", title: cleanTitle(title) || "Preview", size: saved.size };
}

export async function shownFromAnswer(path: unknown, folder: string): Promise<ShownMedia | undefined> {
  if (typeof path !== "string" || !isAbsolute(path)) return;
  const saved = await copyShownFile(path, folder).catch(error => { if (error instanceof OmpError) return; throw error; });
  const kind = saved && shownType(saved.id)!.kind;
  if (saved && (kind === "image" || kind === "audio" || kind === "video")) return { id: saved.id, kind, title: cleanTitle(saved.name) || "File", size: saved.size };
}

export function isShownMedia(value: unknown): value is ShownMedia {
  const row = value as Partial<ShownMedia> | null;
  return !!row && typeof row === "object" && shownType(row.id)?.kind === row.kind && typeof row.title === "string" && row.title.length <= 120 &&
    typeof row.size === "number" && (row.height === undefined || typeof row.height === "number") &&
    (row.documentPath === undefined || row.kind === "markdown" && typeof row.documentPath === "string" &&
      row.documentPath.split("/").every(part => part && !part.startsWith(".")));
}

async function openShown(id: unknown): Promise<{ file: FileHandle; info: Stats } | undefined> {
  if (!shownType(id)) return;
  const file = await open(join(root, id as string), constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => undefined);
  return file && { file, info: await file.stat() };
}

export async function shownText(id: unknown) {
  if (!["markdown", "csv", "text"].includes(shownType(id)?.kind ?? "")) return;
  const shown = await openShown(id);
  try { return await shown?.file.readFile("utf8"); } finally { await shown?.file.close(); }
}

/** Answers one `bytes=` range, so audio and video can seek without loading everything. */
export function byteRange(header: string | undefined, size: number): { start: number; end: number } | "invalid" | undefined {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? "");
  if (!match || !match[1] && !match[2]) return;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return start > end ? "invalid" : { start, end };
}

export async function serveShown(id: string, rangeHeader: string | undefined, response: ServerResponse) {
  const shown = await openShown(id).catch(() => undefined);
  if (!shown) { response.writeHead(404).end(); return; }
  const { file, info: { size } } = shown;
  const range = byteRange(rangeHeader, size);
  if (range === "invalid") {
    await file.close();
    response.writeHead(416, { "content-range": `bytes */${size}` }).end();
    return;
  }
  const { start, end } = range ?? { start: 0, end: size - 1 };
  response.writeHead(range ? 206 : 200, {
    "content-type": shownType(id)!.mimeType, "content-length": end - start + 1, "accept-ranges": "bytes",
    ...(range ? { "content-range": `bytes ${start}-${end}/${size}` } : {}),
  });
  await pipeline(file.createReadStream({ start, end }), response).catch(() => undefined);
}

const pageRules = [
  "Page rules: one self-contained page with inline <style> and <script>. It has no network and no local files, so embed data, and images as data: URLs.",
  "Use these theme variables, not fixed colors, so it follows the app in light and dark: --background, --foreground, --card, --muted, --muted-foreground, --border, --primary, --primary-foreground,",
  "--accent, --destructive, --warning, --success, --info, --chart-1 to --chart-6, --radius, --font-sans, --font-mono. The base sheet sets text, font and links.",
  "The frame is as wide as a reply (about 700px, less in a narrow window) and as tall as the page, so use fluid widths and wrap wide tables in an overflow-x:auto div.",
  "Give html, body and the outer element no background, card, border, banner title or side padding. Give charts a fixed pixel height. Never use vh units or height:100% on html or body.",
].join(" ");

export function showTool(origin: () => ConversationApproval["origin"] & { cwd: string }): HostTool {
  return {
    name: "ryoni_show", label: "Show", loadMode: "essential",
    description: `Show the user something inside this conversation: an HTML page you write (chart, diagram, table, mockup) or a finished image, audio, video, PDF, Markdown, CSV or text file. It appears in place, and the user can enlarge it and save a copy. Pass html or path. A file outside the working folder needs the user's approval. Do not announce it or repeat its contents in your answer. ${pageRules}`,
    parameters: {
      type: "object", additionalProperties: false, required: ["title"],
      properties: {
        title: { type: "string", description: "A few words naming what is shown." },
        html: { type: "string", description: "The page itself. Give this or path." },
        path: { type: "string", description: "A file, absolute or relative to the working folder. Give this or html." },
        height: { type: "integer", minimum: 80, maximum: 2000, description: "Only for a page that cannot size itself, such as a full-size canvas. Other pages fit their content." },
      },
    },
    run: async (input, signal) => {
      const { cwd, id, kind, title, fullAccess } = origin();
      const shown = await showMedia(input, cwd, path => approveConversationAction({ action: "show", origin: { id, kind, title, fullAccess }, target: cleanTitle(input.title), detail: path }, signal));
      return { content: [{ type: "text", text: `Shown to the user in this conversation: ${shown.title}. They can see it above your reply, so do not describe it, repeat its contents or give its path.` }], details: { shown } };
    },
  };
}
