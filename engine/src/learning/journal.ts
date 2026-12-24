import { count, list, record, string } from "../harness/adapter";
import type { ChatEntry } from "../harness/chat-file";
import { control, hasSecret, sameNote } from "./ground";
import { changeLine, linesOf, plainLine, readPlace, wasUndone, type Place, type Source } from "./notes";

const cut = (text: string, most: number) => { const line = text.replace(/\s+/g, " ").trim(); return line.length > most ? `${line.slice(0, most - 1).replace(/\s+\S*$/, "")}…` : line; };
const words = (content: unknown) => typeof content === "string" ? content : list(content).map(part => string(record(part).text) ?? "").join("\n");

/** Each shell command of a chat as it was sent, by the ID of its call. The transcript holds a shortened one. */
export const ranHere = (branch: ChatEntry[]) => new Map(branch.flatMap(entry => list(record(entry.message).content).map(record).flatMap(part =>
  part.type === "toolCall" && part.name === "bash" ? [[String(part.id), string(record(part.arguments).command) ?? ""] as const] : [])));

/** The subject of each commit in one command: from what git printed, or from the command when git was told to be quiet. */
function commits(command: string, output: string, ok: boolean) {
  if (!/\bgit\b[^\n;&|]*\bcommit\b/.test(command)) return [];
  const printed = [...output.matchAll(/^\[[^\]\n]* [0-9a-f]{7,40}\] (.+)$/gm)].map(match => match[1]);
  if (printed.length || !ok) return printed;
  const given = /\bcommit\b[^\n;&|]*?\s-[a-z]*m\s*(?:"\$\(cat <<-?\s*['"]?\w+['"]?\n\s*([^\n]+)|"((?:[^"\\]|\\.)+)"|'([^']+)')/.exec(command);
  return given ? [(given[1] ?? given[2] ?? given[3]).split("\n")[0]] : [];
}
/** "Released v1.2.0" for a release, "Tagged v1.2.0" for a tag. Deleting or listing tags is neither. */
function release(command: string) {
  const plain = command.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, " ");
  const made = /\bgh\s+release\s+create\s+([^\s;&|]+)/.exec(plain);
  if (made) return `Released ${made[1]}`;
  if (/\b(?:npm|pnpm|yarn|cargo)\s+publish\b(?![^\n;&|]*--dry-run)/.test(plain)) return "Published a release";
  const tag = /\bgit\b[^\n;&|]*?\stag\s([^\n;&|]*)/.exec(plain)?.[1];
  const name = tag && !/(?:^|\s)(?:-[dln]|--(?:delete|list|contains|points-at))/.test(tag) ? /(?:^|\s)((?:[\w-]*[-/])?v?\d+\.\d+[\w.+-]*)/.exec(tag)?.[1] : undefined;
  return name && `Tagged ${name}`;
}

/** What was finished since the owner's last message, in one line: a goal, a release or commits. Read from the chat, so no model is asked. */
export function finishedWork(branch: ChatEntry[]): string | undefined {
  const since = branch.slice(branch.findLastIndex(entry => record(entry.message).role === "user") + 1);
  const calls = new Map<string, string>(), subjects: string[] = [];
  let released: string | undefined;
  for (const entry of since) {
    if (entry.type === "custom" && entry.customType === "ryoni-goal-done") return `Goal done: ${cut((string(record(entry.data).objective) ?? "").split(/(?<=[.!?])\s|\n/)[0], 160)}`;
    const message = record(entry.message);
    if (message.role === "assistant") for (const part of list(message.content).map(record)) if (part.type === "toolCall" && part.name === "bash") calls.set(String(part.id), string(record(part.arguments).command) ?? "");
    const command = message.role === "toolResult" && calls.get(String(message.toolCallId));
    if (!command) continue;
    const ok = !message.isError && !count(record(message.details).exitCode);
    subjects.push(...commits(command, words(message.content), ok));
    if (ok) released = release(command) ?? released;
  }
  const work = cut([...new Set(subjects)].slice(-3).join("; "), 160);
  return released ? work ? `${released}: ${work}` : released : work || undefined;
}

export async function writeWork(line: string, place: Place, source: Source) {
  if (hasSecret(line) || control.test(line) || wasUndone(line)) return;
  if (linesOf(await readPlace(place)).slice(0, 10).some(row => sameNote(plainLine(row), line))) return;
  await changeLine(place, { action: "add", text: `${new Date().toLocaleDateString("en-CA")}: ${line}` }, source);
}
