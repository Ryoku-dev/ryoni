import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename } from "node:path";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type { Message } from "@earendil-works/pi-ai";
import { desktopBlockPattern } from "../../attachment-context";
import { OmpError } from "../omp/client";

// The SDK defaults reserve 16K and keep 20K, more than many local models can hold.
// A Chat conversation runs for weeks, so on a wide window it is shortened at about 64K tokens of history
// and not when the window is nearly full: every later request stays cheap.
export const chatHistoryTokens = 64_000;
export function sessionSettings(window: number, chat = false) {
  const quarter = Math.floor(window / 4);
  const early = chat && window - chatHistoryTokens > 16384;
  return {
    cacheWarming: "off" as const,
    compaction: { enabled: true, reserveTokens: early ? window - chatHistoryTokens : Math.min(16384, quarter), keepRecentTokens: Math.min(20000, quarter) },
  };
}

/** What a summary takes itself. Below this, shortening a chat saves nothing. */
const summaryTokens = 1500;
/** Shortening by hand. The SDK keeps the newest 20K tokens as they are, so it refuses a chat that is smaller than that,
 *  however much of it is old tool output. Asked by the owner, it keeps at most the newest quarter. */
export async function shorten(session: AgentSession, estimate: (message: AgentSession["messages"][number]) => number) {
  const size = session.messages.reduce((sum, message) => sum + (message.role === "system" ? 0 : estimate(message)), 0);
  if (size < summaryTokens * 2) throw new OmpError(`This chat is too short to shorten: it holds about ${Math.ceil(size / 100) * 100} tokens.`);
  const settings = session.settingsManager, { keepRecentTokens } = settings.getCompactionSettings(session.model);
  settings.applyOverrides({ compaction: { keepRecentTokens: Math.min(keepRecentTokens, Math.floor(size / 4)) } });
  try { await session.compact(); }
  catch (error) { throw /already compacted|nothing to compact/i.test(String(error)) ? new OmpError("This chat was already shortened, and nothing was said since.") : error; }
  finally { settings.applyOverrides({ compaction: { keepRecentTokens } }); }
}

function excerpt(text: string, bytes: number, hint = " Request a narrower range for more.") {
  if (Buffer.byteLength(text) <= bytes) return text;
  const note = `\n[… shortened by Ryoni.${hint} …]\n`;
  const data = Buffer.from(text);
  const half = Math.floor((bytes - Buffer.byteLength(note)) / 2);
  let start = half, end = data.length - half;
  while ((data[start] & 0xc0) === 0x80) start--;
  while ((data[end] & 0xc0) === 0x80) end++;
  return data.toString("utf8", 0, start) + note + data.toString("utf8", end);
}

export function limitToolText(text: string, window: number) {
  return excerpt(text, Math.min(48000, Math.floor(window / 2)));
}

// Keep the SDK's argument schemas and validation. Omit redundant descriptions on the smallest models.
const brief = new Map([
  ["read", "Read a file by line range."], ["ls", "List a directory."],
  ["edit", "Apply exact, unique, non-overlapping replacements to the original file."],
  ["write", "Create or overwrite the entire file."], ["bash", "Run a shell command in the workspace."],
  ["ryoni_prowl", "Search project code. Start with context, then find or references."],
  ["task", "Run up to three read-only reviews in parallel on this model."],
  ["ryoni_secret", "Ask the user for a password, token or key in a private card. You get a temporary file path, never the value. Set secret false on a field the user may see typed, like a user name."],
]);

// A 4K window cannot afford the per-field notes: the names and types carry the schema.
function bare(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(bare);
  if (!schema || typeof schema !== "object") return schema;
  return Object.fromEntries(Object.entries(schema).filter(([key, value]) => key !== "description" || typeof value !== "string")
    .map(([key, value]) => [key, bare(value)]));
}

// Project only the request. Keep the complete call/result pairs and leave saved history untouched.
function compactTools(messages: Message[], window: number): Message[] {
  const reads = new Map<string, string>();
  for (const message of messages) if (message.role === "assistant") {
    for (const call of message.content) if (call.type === "toolCall" && call.name === "read") {
      const { path, offset, limit } = call.arguments;
      if (typeof path === "string") reads.set(call.id, JSON.stringify([path, offset, limit]));
    }
  }
  let remaining = window;
  const seen = new Map<string, string>();
  const result = messages.slice();
  // Only the opening set is trimmed: a tool loaded later keeps its field rules, since it arrives after the first request.
  const opening = messages.findIndex(message => message.role === "system" && !!message.toolsAdded);
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (window < 8192 && message.role === "system" && message.toolsAdded) {
      result[i] = { ...message, toolsAdded: message.toolsAdded.map(tool =>
        ({ ...tool, description: brief.get(tool.name) ?? tool.description,
          parameters: (i === opening ? bare(tool.parameters) : tool.parameters) as typeof tool.parameters })) };
    }
    if (message.role !== "toolResult") continue;
    const key = message.toolName === "read" && !message.isError && reads.get(message.toolCallId);
    const body = key && message.content.length === 1 && message.content[0].type === "text" ? message.content[0].text : undefined;
    if (key && body && seen.get(key) === body) {
      result[i] = { ...message, content: [{ type: "text", text: "[Superseded by a later read of the same range.]" }] };
      continue;
    }
    if (key && body) seen.set(key, body);
    result[i] = { ...message, content: message.content.map(part => {
      if (part.type !== "text") return part;
      const text = excerpt(part.text, Math.max(256, remaining));
      remaining -= Buffer.byteLength(text);
      return { ...part, text };
    }) };
  }
  return result;
}

export function projectNotes(instructions: string, window: number) {
  const limit = Math.floor(window / 4);
  return instructions.replace(/<ryoni-memory>([\s\S]*)<\/ryoni-memory>/, (block, notes: string) =>
    Buffer.byteLength(notes) <= limit ? block
      : `<ryoni-memory>Partial notes. Use ryoni_memory to read a scope.\n${excerpt(notes, limit)}</ryoni-memory>`);
}

// Keep the original path and explicitly ask for the missing rules before editing.
export function projectFiles(files: { path: string; content: string }[], window: number) {
  if (!files.length) return files;
  const limit = Math.max(512, Math.floor(window / (window < 8192 ? 8 : 2) / files.length));
  return files.map(({ path, content }) => ({
    path, content: Buffer.byteLength(content) > limit
      ? `Partial project instructions. Read the rest from this file in ranges before editing.\n${excerpt(content, limit)}` : content,
  }));
}

function desktopContext(messages: Message[], keep: boolean) {
  // Each turn keeps the block it was sent with: every one of them was true at the time, and rewriting an
  // earlier message makes a cached provider read the chat again from there to the end. They all go when
  // the chat no longer has ryoni_ryoku, or when compaction writes its own summary.
  if (keep) return messages;
  const clean = (text: string) => text.replace(desktopBlockPattern, "");
  const result = messages.slice();
  for (let i = result.length - 1; i >= 0; i--) {
    const message = result[i];
    if (message.role !== "user") continue;
    const content = typeof message.content === "string" ? clean(message.content) : message.content.slice();
    if (typeof content !== "string") for (let j = content.length - 1; j >= 0; j--) {
      const part = content[j];
      if (part.type === "text") content[j] = { ...part, text: clean(part.text) };
    }
    result[i] = { ...message, content };
  }
  return result;
}

// The SDK tells the model to keep everything from the last summary and sets no size, and a split turn adds
// to it without asking the model, so each summary outgrew the last until it filled a small window (#1265).
const summaryText = (text: string, window: number) => excerpt(text, Math.min(48000, Math.floor(window / 2)), "");

function boundSummaryRequest(messages: Message[], window: number): Message[] {
  const ask = `\n\nKeep the whole summary under ${Math.min(3000, Math.floor(window / 16))} words, even if the previous one is longer. Merge repeated points and drop finished details that no longer matter.`;
  return messages.map((message, i) => i !== messages.length - 1 || message.role !== "user" || typeof message.content === "string" ? message : {
    ...message, content: message.content.map(part => part.type !== "text" ? part : {
      ...part, text: part.text.replace(/(<previous-summary>\n)([\s\S]*)(\n<\/previous-summary>)/, (_, open: string, old: string, close: string) => open + summaryText(old, window) + close) + ask }),
  });
}

const home = homedir().replace(/\/+$/, ""), literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const account = basename(home);
const part = "[^\\s:;,!?|'\"`()<>\\[\\]{}]*";
const above = "/(?:home|media|mnt|users|mail|AccountsService/icons)/";
const named = new RegExp(`(https?://[^\\s;,!?|'"\`()<>\\[\\]{}=&#]+|(?<![^/]/)~/${part})|(${literal(home)}|${above}${literal(account)})(@[\\w-]+(?:\\.[\\w-]+)*)?(/${part})?`, "gi");
/**
 * The home folder is "~", and so is the folder the system names after the account on a disk or in another home.
 * A folder the person called the same, below "~/" or in a web address, keeps its name: without it the model could
 * not find it. Settings reads a path the same way (desk.js and ask.go in the desktop).
 */
export const homeless = (text: string): string => home.length < 2 ? text : text.replace(named, (whole: string, keep: string | undefined, gone: string, _host: string | undefined, rest: string | undefined, at: number) => {
  // the start of a longer name is another name
  if (keep || !rest && /^(?:[\w\-\u00c0-\u1fff\u2070-\u2fff\u3040-\ufefe]|\.\w)/.test(text.slice(at + whole.length))) return whole;
  if (gone === home && !/[\w.~\-\u00c0-\u1fff]/.test(text.charAt(at - 1))) return "~" + (rest ?? "");
  return gone.slice(0, gone.lastIndexOf("/")) + homeless("./~" + (rest ?? "")).slice(1);
});

const taken = new RegExp(`${above}~(?=/|$)`, "gi"), stick = /^\/(?:run\/)?media\/(?=~(?:\/|$))/;
const standing = new RegExp(`^"(?:(?:[^"]*/)?(?:home|media|mnt|users|mail)/)?${literal(account)}(?=["/])`, "i");
/**
 * The way back from homeless, for a Ryofiles that does not know cleaned paths itself (contract, section 6): it gets a
 * stick's path with the account's name in it again. Throws for a path that can mean two places, or whose name such a
 * Ryofiles would say aloud: that call is refused, never guessed.
 */
export function homeward(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(homeward);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, homeward(inner)]));
  if (typeof value !== "string" || !value.startsWith("/")) return value;
  const base = stick.exec(value)?.[0] ?? "";
  if ((value.match(taken)?.length ?? 0) > (base ? 1 : 0) || base && accountEntries(base).some(name => name !== account)) throw new Error("Two places.");
  return base ? base + account + value.slice(base.length + 1) : value;
}
/** What the cleaning would call "~" in this folder. Throws for one that is there and cannot be read: nobody knows then. */
function accountEntries(folder: string) {
  const name = account.toLowerCase();
  try { return readdirSync(folder).filter(entry => entry === "~" || entry.toLowerCase() === name || entry.toLowerCase().startsWith(name + "@")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
}
/** For such a Ryofiles "~/x" is in the home folder, whatever folder stands beside it. Beside "/run/media/~/home" it can also be the rest of a path that was cleaned. */
export function twoHomes({ folder, ...rest }: Record<string, unknown>) {
  if (typeof folder !== "string" || inHome.test(folder) || !/"\s*(?:file:\/\/)?(?:\.\/+)*~(?:\/|")/.test(JSON.stringify(rest))) return false;
  return !existsSync(folder) || !folder.startsWith("/") || accountEntries(folder).length > 0;
}
/**
 * Such a Ryofiles calls the open folder "NAME/Trip", for /mnt/NAME/Trip and for a stick with that label alike, and
 * "~/Trip" also when a drive holds a folder really called "~". In the home folder that name is the person's own.
 */
export const twoPlaces = (open: string) => !inHome.test(open) && standing.test(open) ||
  ["/run/media/" + account, "/media/" + account, "/media", "/mnt"].some(drives => existsSync(drives + "/~"));

const inHome = /^"?(?:~(?=["/]|$)|Home(?="|$))(?![^"]*\/\.\.(?:["/]|$))/, whole = `${literal(account)}(?=[/",)]|$)`;
const oldHome = new RegExp(`(?<![\\w.-])(?:home|[Uu]sers|run/media)/${whole}`, "im"), homes = /"(?:[^"\n]*\/)?(?:home|[Uu]sers)"/, alone = new RegExp(`(?<![\\w/.-])${whole}`, "im");
/**
 * Such a Ryofiles shortens an old home on a drive to "home/NAME", or to NAME in a list of "home", where homeless cannot
 * tell it from any other word. In the home folder a folder of that name is the person's own.
 */
export const saysAccount = (text: string, folder: string) => !inHome.test(folder) && (oldHome.test(text) || homes.test(text) && alone.test(text));

/** An app's bot holds no file tool, so its working folder tells the model nothing but the account's name. No other path in what Ryoni sends tells it either. */
function nameless(messages: Message[]): Message[] {
  return messages.map(message => {
    if (message.role === "assistant") return message;
    const content = typeof message.content === "string" ? homeless(message.content) : message.content.map(part => part.type === "text" ? { ...part, text: homeless(part.text) } : part);
    const sections = message.role === "system" && message.sections && { sections: Object.fromEntries(Object.entries(message.sections)
      .filter(([name]) => name !== "cwd").map(([name, text]) => [name, text && homeless(text)])) };
    return { ...message, ...sections, content } as Message;
  });
}

export function setupContext(session: AgentSession, window: number, desktop = false, pace?: () => string, app = false) {
  // Compaction sends its own prompt, so clean at the stream boundary rather than the turn converter.
  // The pace line rides on one request only and is never saved in the chat.
  const stream = session.agent.streamFunction;
  const manager = session.sessionManager, save = manager.appendCompaction.bind(manager);
  manager.appendCompaction = (summary, ...rest) => save(summaryText(summary, window), ...rest);
  session.agent.streamFunction = (model, context, options) => {
    const line = session.isCompacting ? "" : pace?.() ?? "";
    const kept = desktopContext(context.messages, desktop && !session.isCompacting);
    const bounded = session.isCompacting ? boundSummaryRequest(kept, window) : kept, messages = app ? nameless(bounded) : bounded;
    return stream(model, { ...context, messages: line
      ? [...messages, { role: "user", content: [{ type: "text", text: line }], timestamp: Date.now() }] : messages }, options);
  };
  if (window > 32768) return;
  const convert = session.agent.convertToLlm;
  session.agent.convertToLlm = async messages => compactTools(await convert(messages), window);
}
