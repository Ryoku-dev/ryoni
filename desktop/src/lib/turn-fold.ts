import type { OmpActivity, OmpOutputPart, OmpTranscriptMessage } from "../chat/transcript-api";
import { actionHost, actionPhrase, reportsAnAction } from "./tool-phrase";
import { citedSources } from "./answer-sources";

export type TimelineRow = { key: string; message: OmpTranscriptMessage } | { key: string; activity: OmpActivity[] } | { key: "fork-origin" };
export type WorkedRow = { key: string; worked: TimelineRow[]; ms: number; failed: number; browserRows: OmpActivity[] };
/** Several identical steps in a row, shown as one line that opens back into them. */
export type RepeatRow = { key: string; tool: OmpActivity; items: OmpActivity[]; failed: number; cancelled: number; action: string };

/** The files a turn wrote, which its reply may name. */
export const madeFiles = (rows: readonly OmpActivity[]) => rows.flatMap(row =>
  (row.name === "write" || row.name === "edit") && row.state === "complete" && row.resultFile?.includes(".") ? [row.resultFile] : []);

/** Results the user came for, and anything that went wrong, stay on screen. */
export const shows = (row: OmpActivity): boolean => row.name === "ryoni_show" || row.name === "ryoni_secret"
  || !!(row.shown || (row.resultFile && row.name !== "write" && row.name !== "edit") || row.images?.length || row.sources?.length || row.picks?.length || row.gallery?.length || row.page || row.children?.some(stays));
// A step the owner denied keeps its own row: folded away it was only a count in a header.
export const stays = (row: OmpActivity): boolean => row.state !== "complete" || !!row.denied || shows(row);

/**
 * A failed call that a later call made good: the same tool on the same target, or show_picks, whose
 * retry usually retitles the cards. The retry is the result, so the miss only adds noise.
 */
export function retried(items: readonly OmpActivity[]): Set<string> {
  const ids = new Set<string>();
  items.forEach((row, at) => {
    if (row.kind === "tool" && row.state === "error" && !row.denied && !blockedBrowser(row)
      && items.slice(at + 1).some(later => later.kind === "tool" && later.name === row.name && ((!!row.summary && later.summary === row.summary) || row.name === "show_picks") && later.state === "complete" && !later.denied)) ids.add(row.id);
  });
  return ids;
}

type ResponsePart = Exclude<OmpOutputPart, { kind: "prompt" }>;
type LiveSteps = { kind: "steps"; id: string; parts: ResponsePart[]; items: OmpActivity[] };

/** Keep the current action in view without moving text or results across a tool call. */
export function foldLiveSteps(parts: readonly ResponsePart[], thinking: boolean) {
  const rows: (ResponsePart | LiveSteps)[] = [];
  const mended = retried(parts.flatMap(part => part.kind === "activity" ? [part.activity] : []));
  for (const part of parts) {
    const fold = part.kind === "thinking" && !(thinking && part === parts.at(-1)) ||
      part.kind === "activity" && (!stays(part.activity) || mended.has(part.activity.id)) && part.activity.kind !== "subagent" &&
        !part.activity.children?.some(child => child.kind === "subagent");
    if (!fold) {
      rows.push(part);
      continue;
    }
    const last = rows.at(-1);
    const group: LiveSteps = last?.kind === "steps" ? last : { id: part.id, kind: "steps", parts: [], items: [] };
    if (last !== group) rows.push(group);
    group.parts.push(part);
    if (part.kind === "activity") group.items.push(part.activity);
  }
  return rows;
}

export const blockedBrowser = (row: OmpActivity) => row.name === "ryoni_browser" && row.state === "error" && /blocked automated browsing/i.test(row.error ?? "");

export function browserSummaryRows(rows: readonly OmpActivity[]): OmpActivity[] {
  return rows.flatMap(row => [
    ...(blockedBrowser(row) || row.name === "ryoni_browser" && row.state === "complete" && actionHost(row.summary) ? [row] : []),
    ...browserSummaryRows(row.children ?? []),
  ]);
}

function browserLabel(rows: readonly OmpActivity[]) {
  const sites = new Set(rows.map(row => actionHost(row.summary)).filter(Boolean)).size;
  const blocked = new Set(rows.filter(blockedBrowser).map(row => actionHost(row.summary) ?? row.id)).size;
  return `${sites ? `Visited ${sites} ${sites === 1 ? "site" : "sites"}` : "Used the browser"}${blocked ? ` · ${blocked} blocked` : ""}`;
}

export function labelsForActivity(all: readonly OmpActivity[], failed = 0) {
  const denied = all.filter(item => item.denied).length;
  const items = denied ? all.filter(item => !item.denied) : all;
  const tail = [failed && `${failed} failed`, denied && `${denied} denied`].filter(Boolean).join(", ");
  if (items.length === 1 && !failed) {
    const item = items[0];
    if (item.name === "todo") return "Updated tasks";
    if (item.name === "web_search" && item.summary) return "Searched for " + item.summary;
  }
  const phrases = [
    ["edit write", "Edited % file"], ["bash", "Ran % command"], ["read", "Read % file"],
    ["web_search web_images web_fetch", "Used % web tool"], ["find grep ryoni_prowl", "Ran % search"],
  ];
  const browser = items.filter(row => row.name === "ryoni_browser").length;
  const browserSites = browserSummaryRows(items);
  const visible = browser || browserSites.length ? [browserLabel(browserSites)] : [];
  const numbered = (phrase: string, count: number) => phrase.replace("%", String(count)) + (count === 1 ? "" : phrase.endsWith("search") ? "es" : "s");
  let other = items.length - browser;
  // An edit is what the owner looks for, so it comes first and never costs the other kinds their place.
  const most = items.some(item => item.name === "edit" || item.name === "write") ? 3 : 2;
  for (const [names, phrase] of phrases) {
    const tools = names.split(" ");
    const matches = items.filter(item => tools.includes(item.name));
    if (!matches.length) continue;
    other -= matches.length;
    const files = phrase.endsWith(" file") && matches.every(item => item.summary && !item.summary.endsWith("…"));
    const count = files ? new Set(matches.map(item => item.summary!.replace(/^\.\//, ""))).size : matches.length;
    visible.push(numbered(phrase, count));
    if (visible.length === most) break;
  }
  if (other) visible.push(numbered(visible.length ? "% other action" : "% tool action", other));
  const line = visible.join(" · ");
  return tail ? `${line}${line ? ", " : ""}${tail}` : line;
}

/** A step whose summary is the action it took can be counted as that action. */
function actionOf(row: OmpActivity) {
  return reportsAnAction(row.name, row.visual) ? actionPhrase(row.summary, false) : "";
}

const sameStep = (a: OmpActivity, b: OmpActivity) => a.name === b.name && a.visual === b.visual && a.summary === b.summary;

/**
 * Fold runs of the same tool doing the same thing, so a turn that clicked 22 times reads as one line.
 * A step still running, or one carrying a result, stays on its own row.
 */
export function foldRepeated(items: readonly OmpActivity[], least = 3): (OmpActivity | RepeatRow)[] {
  const rows: (OmpActivity | RepeatRow)[] = [];
  for (let at = 0; at < items.length;) {
    const first = items[at];
    let end = at + 1;
    while (end < items.length && first.kind === "tool" && first.name !== "ryoni_prowl" && sameStep(first, items[end])) end++;
    const run = items.slice(at, end);
    at = end;
    // A folded run reads as one tick, so a step you refused keeps its own row.
    if (run.length < least || run.some(row => shows(row) || row.denied || row.children?.length || row.state === "running")) {
      rows.push(...run);
      continue;
    }
    const tool = run[run.length - 1];
    rows.push({ key: tool.id, tool, items: run, action: actionOf(tool),
      failed: run.filter(row => row.state === "error").length, cancelled: run.filter(row => row.state === "cancelled").length });
  }
  return rows;
}

/** "clicked 22 times", or "22 times" when the step has no action word of its own. */
export function repeatPhrase(count: number, action: string) {
  return `${action ? `${action} ` : ""}${count} ${count === 1 ? "time" : "times"}`;
}

export function splitWork(items: readonly OmpActivity[] = []) {
  const mended = retried(items);
  const folds = (row: OmpActivity) => !stays(row) || mended.has(row.id);
  return { work: items.filter(folds), kept: items.filter(row => !folds(row)) };
}

/** What a failed turn sends again: the message nothing answered yet, or "Continue" when part of the work is there. */
export function retryTurn(messages: readonly OmpTranscriptMessage[], resendable: (message: OmpTranscriptMessage) => boolean) {
  const last = [...messages].reverse().find(message => message.role !== "event");
  return last && last.role === "user" && resendable(last) ? last : messages.length ? "Continue" as const : undefined;
}

/** Puts the steps of each finished turn behind one row, leaving the answer. A turn still running does not end in plain text. */
export function foldTurns(rows: TimelineRow[]): (TimelineRow | WorkedRow)[] {
  const result: (TimelineRow | WorkedRow)[] = [];
  for (let start = 0; start < rows.length;) {
    let end = start + 1;
    while (end < rows.length && !starts(rows[end])) end++;
    result.push(...foldTurn(rows.slice(start, end)));
    start = end;
  }
  return result;
}

const starts = (row: TimelineRow) => row.key === "fork-origin" || ("message" in row && row.message.role !== "bot");

function foldTurn(turn: TimelineRow[]): (TimelineRow | WorkedRow)[] {
  const [asked, ...rest] = turn, last = rest.at(-1);
  if (!last || !("message" in asked) || asked.message.role !== "user" || !("message" in last) || !last.message.text) return turn;
  const { sequence, activity, ...answer } = last.message;
  const ms = (last.message.endedAt ?? answer.at) - asked.message.at - (asked.message.waited ?? 0);
  if (!(ms > 0) || sequence?.at(-1)?.kind === "activity") return turn;
  const steps = rest.slice(0, -1);
  const final = sequence?.at(-1);
  if (sequence && final?.kind === "text") {
    if (sequence.length > 1) steps.push({ key: `${last.key}:before`, message: { ...last.message, text: "", sequence: sequence.slice(0, -1) } });
    answer.text = final.text;
  } else if (activity?.length) steps.push({ key: `${last.key}:before`, activity });
  // The answer leaves its steps behind here, so it carries the pages they read: without them every web link in it
  // would read as one the turn never opened.
  const did = rest.flatMap(row => "activity" in row ? row.activity : "message" in row ? row.message.activity ?? [] : []);
  const sources = citedSources(did), made = madeFiles(did);
  const kept: OmpActivity[] = [];
  const worked = steps.flatMap((row): TimelineRow[] => {
    const items = "activity" in row ? row.activity : "message" in row ? row.message.activity : undefined;
    const split = splitWork(items);
    kept.push(...split.kept);
    if ("activity" in row) return split.work.length ? [{ ...row, activity: split.work }] : [];
    if (!("message" in row)) return [row];
    const sequence = row.message.sequence?.filter(part => part.kind === "text" || split.work.some(item => item.id === part.id));
    if (!row.message.text && !sequence?.length && !split.work.length) return [];
    return [{ ...row, message: { ...row.message, sequence, activity: split.work } }];
  });
  const browserRows = browserSummaryRows(kept);
  if (!worked.length && !browserRows.some(blockedBrowser)) return turn;
  const failures = (row: OmpActivity) => row.state === "error" && !blockedBrowser(row);
  const failed = kept.reduce((total, row) => total + (row.state === "error" ? Number(failures(row))
    : row.children?.filter(failures).length ?? 0), 0);
  return [asked, { key: `${asked.key}:worked`, worked, ms, failed, browserRows },
    ...(kept.length ? [{ key: `${asked.key}:kept`, activity: kept }] : []), { key: last.key, message: { ...answer, sources, ...(made.length && { made }) } }];
}

/**
 * Which replies may open the chat folder: only an answer that wrote or changed a file inside it, or
 * that closed a turn which did. A write kept on screen outside the fold counts the same way. Tool
 * paths are relative to the folder the chat works in; a bash step counts when it carries one.
 */
export function folderReplies(rows: readonly (TimelineRow | WorkedRow)[], folder: string): Set<string> {
  const steps = (row: TimelineRow) => "activity" in row ? row.activity : "message" in row ? row.message.activity ?? [] : [];
  // "notes.md" is written in the chat folder; "/home/…" and a climb out with ".." are not.
  const inside = (path: string) => !!path && !path.split("/").includes("..")
    && (path.startsWith(folder + "/") || path === folder || !/^[~/]/.test(path));
  const wrote = (item: OmpActivity) => (item.name === "write" || item.name === "edit") && inside(item.resultFile ?? item.summary ?? "");
  const pathish = (token: string) => !token.includes("://") && (token.includes("/") || /^\w[\w-]*\.[a-z]{1,8}$/i.test(token));
  const built = (item: OmpActivity) => item.name === "bash" && (item.summary ?? "")
    .split(/[\s"'`;|&()<>]+/).some(token => pathish(token) && inside(token));
  const keys = new Set<string>();
  if (!folder) return keys;
  let armed = false;
  for (const row of rows) {
    if ("worked" in row) armed = row.worked.some(step => steps(step).some(item => wrote(item) || built(item)));
    else if ("activity" in row) armed = armed || row.activity.some(item => wrote(item) || built(item));
    else if ("message" in row) {
      // A reply that wrote the files itself, in the same message, opens the folder too.
      const own = row.message.role === "bot" && (row.message.activity ?? []).some(item => wrote(item) || built(item));
      if (row.message.role !== "bot") armed = false;
      else { if ((armed || own) && row.message.text) keys.add(row.key); armed = false; }
    }
  }
  return keys;
}
