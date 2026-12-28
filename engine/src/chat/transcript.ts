import { createHash } from "node:crypto";
import { ompSourceUrl, shownLinkUrl, type OmpActivity, type OmpActivityState, type OmpPage, type OmpPick, type OmpPicture, type OmpSource, type OmpTranscriptMessage } from "../../../desktop/src/chat/transcript-api";
import type { OmpFrame } from "../harness/omp/client";
import { prowlOperations } from "../prowl-catalog";
import { prowlReferences } from "../prowl-references";
import { cacheChatImage, chatImageBlock, chatImageReference, isChatImageReference, maxToolImageBytes } from "../chat-images";
import { restoreVideoPaths, stripDesktopBlocks } from "../attachment-context";
import { sentReferences } from "../composer-mentions";
import { isAbort, isDenial } from "../denial";
import { isShownMedia } from "../shown-media";
import { maskSecrets } from "../secret-mask";

const activityLimit = 20;
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const items = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
// The desktop block sits before the mentions block, so a turn can end with two of them.
export function displayUserText(value: string) {
  return stripDesktopBlocks(value.replace(/^<ryoni-earlier>\n[\s\S]*?\n<\/ryoni-earlier>\n\n/u, "")
    .replace(/(?:^|\n\n)<ryoni-mentions>\n[\s\S]*\n<\/ryoni-mentions>$/u, ""));
}
const identifier = (value: unknown) => typeof value === "string" && /^[\w.:/-]{1,200}$/u.test(value) ? value : undefined;
// Responses joins the call and item IDs, e.g. call_…|fc_… . OMP sends that opaque ID on both the call and its result.
const toolId = (value: unknown) => typeof value === "string" && /^[\w.:/|-]{1,300}$/u.test(value) ? value : undefined;
const secrets = /(?:\b(?:bearer|basic)\s+[\w/.+=-]{6,}|(?:secret|password|token|api[_ -]?key|authorization|cookie)["']?\s*[:=]\s*\S+|sk-[\w-]{12,}|gh[pousr]_[\w]{12,}|github_pat_[\w_]{12,}|AKIA[A-Z0-9]{16}|eyJ[\w-]{12,}\.[\w-]+|-----BEGIN [A-Z ]*PRIVATE KEY-----|[a-zA-Z0-9_%=-]{65,})/i;
const prowlLabels = new Map(prowlOperations.filter(operation => operation.agent).map(operation => [operation.id, operation.label]));

function summary(value: unknown, limit = 160) {
  if (typeof value !== "string" || value.length > 2000) return undefined;
  const text = value.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim();
  if (!text || secrets.test(text)) return undefined;
  const safe = text.replace(/https?:\/\/\S+/g, url => shownLinkUrl(url) ?? "[link]");
  return safe.length > limit ? `${safe.slice(0, limit - 1).trimEnd()}…` : safe;
}

function price(value: unknown) {
  const amount = typeof value === "number" ? value : typeof value === "string" ? Number.parseFloat(value) : NaN;
  return Number.isFinite(amount) && amount > 0 && amount < 1e9 ? Math.round(amount * 100) / 100 : undefined;
}

function rating(value: unknown) {
  const score = price(value);
  return score !== undefined && score <= 100 ? Math.round(score * 10) / 10 : undefined;
}

function imageRef(value: unknown, fallback = "Search result image") {
  if (!isChatImageReference(value)) return;
  return { id: value.id, mimeType: value.mimeType, name: summary(value.name, 120) ?? fallback };
}

/** Where a price came from: the word model, or the bare host of the page it was read off. */
function priceOrigin(value: unknown) {
  const text = (typeof value === "string" ? value : "").trim().toLowerCase().replace(/^[a-z]+:\/\//u, "").split("/")[0];
  if (text.length > 253) return undefined;
  return text === "model" || /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9-]{1,63})+$/u.test(text) ? text : undefined;
}

/** A time a card can print, and a currency a card can format. Picks, pages and listings all read them. */
function readWhen(value: unknown) {
  return typeof value === "string" && Date.parse(value) ? new Date(value).toISOString() : undefined;
}

/** The date a page states for itself. Anything else is not a date worth showing. */
function pageDate(value: unknown) {
  return typeof value === "string" && /^\d{4}-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?$/u.test(value) ? value : undefined;
}

function currency(value: unknown) {
  const code = typeof value === "string" ? value.trim().toUpperCase() : "";
  return /^[A-Z]{3}$/u.test(code) ? code : undefined;
}

/** What a result listing needs to read as one: the words, the price and a locally cached image. */
function sources(response: Record<string, unknown>) {
  const unique = new Map<string, OmpSource>();
  for (const item of [...items(response.sources).slice(0, 30), ...items(response.citations).slice(0, 20)]) {
    const row = record(item), url = ompSourceUrl(row.url);
    if (!url || unique.has(url)) continue;
    const source: OmpSource = { url, title: summary(row.title) ?? new URL(url).hostname };
    const snippet = summary(row.snippet ?? row.text ?? row.description, 220);
    const site = summary(row.site ?? row.siteName, 60);
    const image = imageRef(row.image ?? row.thumbnail), favicon = imageRef(row.favicon ?? row.icon);
    const cost = price(row.price), score = rating(row.rating);
    const money = currency(row.currency);
    // Both come from a tool result: keep a time the engine can read and a page it would link to.
    const seen = readWhen(row.readAt);
    const costFrom = ompSourceUrl(row.priceUrl);
    if (snippet) source.snippet = snippet;
    if (site) source.site = site;
    if (image) source.image = image;
    if (favicon) source.favicon = favicon;
    if (cost !== undefined) { source.price = cost; if (money) source.currency = money; }
    if (cost !== undefined && costFrom) source.priceUrl = costFrom;
    if (seen) source.readAt = seen;
    const dated = pageDate(row.pageDate);
    if (dated) source.pageDate = dated;
    if (score !== undefined) source.rating = score;
    if (row.listing === true) source.listing = true;
    unique.set(url, source);
  }
  return unique.size ? [...unique.values()].slice(0, 12) : undefined;
}

/** What a pick card needs to read as a recommendation: the name, the reason, the price, a picture. */
function picks(value: unknown) {
  const found: OmpPick[] = [];
  for (const item of items(value).slice(0, 8)) {
    const row = record(item), name = summary(row.name, 120), why = summary(row.why, 220);
    if (!name || !why) continue;
    const url = ompSourceUrl(row.url), image = imageRef(row.image, "Pick image"), icon = imageRef(row.favicon, "Site icon");
    const cost = price(row.price), score = rating(row.rating), badge = summary(row.badge, 28), from = priceOrigin(row.priceSource);
    const money = currency(row.currency), seen = readWhen(row.readAt);
    const pick: OmpPick = { name, why };
    if (url) pick.url = url;
    if (image) pick.image = image;
    if (icon) pick.favicon = icon;
    if (badge) pick.badge = badge;
    if (row.product === true) pick.product = true;
    if (row.article === true) pick.article = true;
    if (cost !== undefined) { pick.price = cost; if (money) pick.currency = money; if (from) pick.priceSource = from; }
    // The same provenance a page card carries: when the engine read the price it shows.
    if (seen) pick.readAt = seen;
    const dated = pageDate(row.pageDate);
    if (dated) pick.pageDate = dated;
    // The card reads “4.6 of 5”, so a score above that scale is not one.
    if (score !== undefined && score <= 5) pick.rating = score;
    found.push(pick);
  }
  return found.length ? found : undefined;
}

function gallery(value: unknown) {
  const pictures: OmpPicture[] = [];
  const dimension = (side: unknown) => typeof side === "number" && Number.isInteger(side) && side >= 1 && side <= 20_000 ? side : undefined;
  for (const item of items(value).slice(0, 35)) {
    const row = record(item), page = ompSourceUrl(row.page), title = summary(row.title), thumb = imageRef(row.thumb, "Picture");
    if (!page || !title || !thumb) continue;
    const site = summary(row.site, 60), width = dimension(row.width), height = dimension(row.height);
    pictures.push({ page, title, thumb, ...(site && { site }), ...(width && { width }), ...(height && { height }) });
    if (pictures.length === 12) break;
  }
  return pictures.length ? pictures : undefined;
}

/** What a page card needs: the address, a title, and only the facts the engine bounded. */
function pageRead(value: unknown): OmpPage | undefined {
  const row = record(value), url = ompSourceUrl(row.url), title = summary(row.title, 160);
  if (!url || !title) return undefined;
  if (row.blocked === true) {
    const blockedReason = summary(row.blockedReason, 60);
    return { url, title, blocked: true, ...(blockedReason && { blockedReason }) };
  }
  const readAt = readWhen(row.readAt);
  const page: OmpPage = { url, title };
  const site = summary(row.site, 60), description = summary(row.description, 220);
  const image = imageRef(row.image, "Page image"), favicon = imageRef(row.favicon, "Site icon");
  const cost = price(row.price);
  const money = currency(row.currency);
  if (site) page.site = site;
  if (description) page.description = description;
  if (image) page.image = image;
  if (favicon) page.favicon = favicon;
  if (cost !== undefined) { page.price = cost; if (money) page.currency = money; }
  if (readAt) page.readAt = readAt;
  const dated = pageDate(row.pageDate);
  if (dated) page.pageDate = dated;
  return page;
}

function state(value: unknown): OmpActivityState {
  if (value === "failed" || value === "error") return "error";
  if (value === "aborted" || value === "cancelled") return "cancelled";
  if (value === "completed" || value === "complete") return "complete";
  return "running";
}

function subagent(owner: string, value: unknown, status?: OmpActivityState): OmpActivity | undefined {
  const row = record(value);
  const id = identifier(row.id ?? row.name), name = summary(id, 100);
  if (!id || !name) return undefined;
  return {
    id: `${owner}:subagent:${id}`, kind: "subagent", name, state: status ?? state(row.status),
    provider: identifier(row.provider ?? record(row.model).provider ?? (typeof row.resolvedModelIdentity === "string" ? row.resolvedModelIdentity.split("/")[0] : undefined) ?? (typeof row.model === "string" && row.model.includes("/") ? row.model.split("/")[0] : undefined)),
    summary: summary(row.stage ?? row.assignment ?? row.description ?? row.task, 160),
    startedAt: typeof row.startedAt === "number" ? row.startedAt : undefined,
  };
}

function resultState(result: Record<string, unknown>, fallback: OmpActivityState): OmpActivityState {
  if (result.aborted === true || result.cancelled === true) return "cancelled";
  return result.isError === true ? "error" : fallback;
}

function textOutput(result: Record<string, unknown>) {
  const block = items(result.content).map(record).find(item => item.type === "text" && typeof item.text === "string");
  return typeof block?.text === "string" ? block.text : undefined;
}

// What ends the output of a command that Stop ended while it ran: Ryoni's own harness writes the
// first, OMP the second. Such a command did run, so it is no failure and keeps what it printed.
const stopMark = /(?:^|\n)\s*(?:Command aborted|\[aborted\])\s*$/;
const stoppedRunning = (name: string, result: Record<string, unknown>, failed: boolean) =>
  name === "bash" && failed && stopMark.test(textOutput(result) ?? "");

const outputLimit = 4000;
/** The end of what a command printed: the last lines are where a build or a test says what went wrong. */
function commandOutput(result: Record<string, unknown>, stopped = false) {
  // OMP ends the result with its own notes for the model, such as [took 2.43s] and [exit code 1]: the step already says those.
  const raw = textOutput(result);
  const text = (stopped ? raw?.replace(stopMark, "") : raw)?.replace(/(?:\s*\[(?:took|ended by|exit code) [^\]\n]*\])+\s*$/, "").trimEnd();
  if (!text) return;
  const tail = text.length > outputLimit ? text.slice(-outputLimit) : text;
  return maskSecrets(tail === text ? text : "…" + tail.slice(tail.indexOf("\n") + 1));
}

// A step the owner declined or stopped holds words meant for the model, not anything the command printed.
const ranAtAll = (row: OmpActivity) => !row.denied && row.state !== "cancelled";

function prowlOutput(result: Record<string, unknown>) {
  return textOutput(result)?.slice(0, 8400);
}

/** Why a tool failed, as one line. `summary` drops control codes, long blobs and secrets. */
// Tool messages written for the model, put in words the owner would use.
const plainFailures: [RegExp, string][] = [[/^No system check is saved yet\. Use check\.?$/i, "No system check has been run yet."],
  [/peek target must be file:line/i, "Prowl needs a file and a line, like src/app.ts:12."],
  // What OMP writes for a step that was running when its process went away.
  [/^Previous OMP process exited before this tool returned/i, "Ryoni restarted while this ran, so its result is not known."]];
const plainFailure = (text?: string) => plainFailures.find(([pattern]) => text && pattern.test(text))?.[1] ?? text;

function failureReason(result: Record<string, unknown>) {
  const nested = summary(record(result.error).message ?? result.error, 220);
  return plainFailure(nested || summary(textOutput(result)?.split("\n").map(line => line.trim()).find(Boolean), 220));
}

function visualActivity(name: string, args: Record<string, unknown>): OmpActivity["visual"] {
  if (name === "ryoni_ryoport") return ["screen", "console", "click"].includes(String(args.action)) ? "machine" : undefined;
  if (name === "ryoni_browser" || name === "browser") return "browser";
  if (name === "computer" || name === "computer_use") return "computer";
  if (!/^eval(?:_|$)/.test(name)) return;
  const code = args.code ?? args.script ?? args.expression;
  if (typeof code !== "string") return;
  if (/\bcomputer\s*\./.test(code)) return "computer";
  if (/\bbrowser\s*\./.test(code)) return "browser";
}

function toolImages(content: unknown, visual?: OmpActivity["visual"], cache = false) {
  const images = items(content).filter(item => record(item).type === "image").slice(0, 6).flatMap((item, index) => {
    const block = chatImageBlock(item, maxToolImageBytes);
    if (!block) return [];
    const label = visual === "computer" ? "Desktop screenshot" : visual === "browser" ? "Browser screenshot" : visual === "machine" ? "Machine screenshot" : "Tool screenshot";
    const ref = chatImageReference(block, index ? `${label} ${index + 1}` : label);
    if (cache) void cacheChatImage(block, ref).catch(() => undefined);
    return [ref];
  });
  return images.length ? images : undefined;
}

function projection(id: string, name: string, status: OmpActivityState, details: unknown, args?: unknown, output?: string, reason?: string): OmpActivity {
  const activity: OmpActivity = { id, name, kind: "tool", state: status };
  const meta = record(details);
  const input = record(args);
  // A no from the owner is neither a failure nor done, and the words meant for the model stay off the row.
  if (status === "error" && isDenial(reason)) { activity.state = "denied"; activity.denied = true; }
  else if (status === "error" && isAbort(reason)) activity.state = "cancelled";
  else if (status === "error" && reason) activity.error = reason;
  activity.visual = visualActivity(name, input);
  if (name === "ryoni_ryoport") {
    const action = input.action === "guest-exec" ? "Guest shell" : input.action;
    activity.summary = summary([action, input.name].filter(value => typeof value === "string").join(" · "));
  }
  if (name === "ryoni_doctor") activity.summary = summary([input.action, input.id ?? input.unit ?? input.source ?? input.page].filter(value => typeof value === "string").join(" "));
  if (name === "ryoni_memory") activity.summary = summary(input.action);
  if (name === "ryoni_ryoku") activity.summary = summary(input.operation ?? input.query ?? input.section ?? input.action);
  if (activity.visual && name !== "ryoni_ryoport") {
    const code = input.code ?? input.script ?? input.expression;
    const operation = typeof code === "string" ? /\b(?:computer|browser)\s*\.\s*(\w+)/.exec(code)?.[1] : input.action;
    activity.summary = summary(operation);
  }
  if (name === "ryoni_browser") {
    const step = record(meta.step), action = step.action ?? input.action;
    const url = typeof input.url === "string" && input.url.trim();
    const host = typeof step.host === "string" ? step.host : url && url !== "about:blank"
      ? URL.parse(/^[\w+.-]+:\/\//u.test(url) ? url : `https://${url}`)?.hostname : undefined;
    activity.summary = summary([action, host].filter(value => typeof value === "string").join(" · "));
  }
  if (name === "ryoni_show") {
    activity.summary = summary(input.title);
    if (status === "complete" && isShownMedia(meta.shown)) activity.shown = meta.shown;
  }
  if (name === "write" || name === "edit" || name === "ryoni_show") {
    const file = input.path ?? input.file_path;
    if (typeof file === "string" && file.trim() && file.length <= 4096 && !/[\p{Cc}\p{Cf}]/u.test(file)) activity.resultFile = file;
  }
  if (name === "read" || name === "write" || name === "edit") {
    const file = input.path ?? input.file_path;
    // The full path, unshortened: a result file outside the chat folder opens only if the bot touched it.
    if (typeof file === "string" && file.trim() && file.length <= 4096 && !/[\p{Cc}\p{Cf}]/u.test(file)) activity.touched = file;
  }
  if (name === "bash") activity.summary = summary(input.command, 400);
  if (name === "read" || name === "edit" || name === "write") activity.summary = summary(input.path ?? input.file_path);
  if (name === "grep" || name === "find") activity.summary = summary(input.pattern ?? input.query);
  if (name === "ryoni_bots" || name === "ryoni_automations") activity.summary = summary([input.action, input.name ?? input.title ?? input.botId].filter(value => typeof value === "string").join(" "));
  if (name === "ryoni_prowl") {
    const operation = typeof input.action === "string" ? prowlLabels.get(input.action) : undefined;
    activity.summary = summary(input.query, 240);
    activity.prowl = operation ? { operation } : {};
    if (output && status === "complete") Object.assign(activity.prowl, prowlReferences(output, path => summary(path, 360) === path));
    if (output && status === "error") activity.prowl.error = plainFailure(summary(output.split("\n")[0]));
  }
  if (name === "web_search") {
    const response = record(meta.response);
    activity.summary = summary(items(response.searchQueries)[0] ?? record(args).query, 160);
    activity.provider = response.provider === "none" ? undefined : summary(response.provider, 45);
    activity.sources = sources(response);
  }
  if (name === "web_images" || name === "show_image") {
    activity.summary = summary(meta.query ?? input.query, 160);
    activity.gallery = gallery(meta.images);
  }
  if (name === "show_picks") {
    activity.summary = summary(meta.title ?? input.title, 120);
    activity.picks = picks(meta.picks);
  }
  if (name === "web_read") {
    const read = pageRead(meta.page);
    if (read) activity.page = read;
    activity.summary = summary(read?.title ?? input.url, 160);
  }
  // The typed text stays out of the transcript: a form field can hold the owner's password.
  if (name === "web_browse") {
    const step = record(meta.step);
    activity.summary = summary([step.action ?? input.action, step.target ?? input.url ?? input.ref ?? input.selector ?? input.key]
      .filter(value => typeof value === "string").join(" · "), 160);
  }
  if (name === "task" || name === "spawn_agent") {
    const agents = items(meta.results).length ? items(meta.results) : items(meta.progress).length ? items(meta.progress)
      : items(input.tasks).length ? items(input.tasks) : input.name ? [input] : [];
    activity.summary = summary(input.task ?? input.context);
    if (agents.length) activity.children = agents.slice(0, activityLimit).flatMap(item => {
      const row = record(item);
      return subagent(id, row, row.aborted ? "cancelled" : row.exitCode === 0 ? "complete" : typeof row.exitCode === "number" || status === "error" ? "error" : status === "cancelled" ? "cancelled" : undefined) ?? [];
    });
  }
  if (name === "bash" && Array.isArray(meta.toolCommands)) {
    activity.children = meta.toolCommands.slice(0, activityLimit).flatMap((item, index) => {
      const call = record(item), tool = identifier(call.tool), mode = call.mode;
      if (!tool || tool === "bash" || (mode !== "help" && mode !== "execute") || typeof call.exitCode !== "number") return [];
      return [{ ...projection(`${id}:command:${index}`, tool, call.exitCode === 0 ? "complete" : "error", call.inner, call.args), mode }];
    });
  }
  return activity;
}

/** Long turns keep their latest steps, and everything that was shown to the user. */
function recentActivity(rows: OmpActivity[]) {
  return rows.length > activityLimit ? rows.filter((row, index) => row.name === "ryoni_show" || row.gallery?.length || index >= rows.length - activityLimit) : rows;
}

function mergeActivity(rows: OmpActivity[], value: OmpActivity): OmpActivity[] {
  const position = rows.findIndex(row => row.id === value.id);
  if (position < 0) return recentActivity([...rows, value]);
  const current = rows[position];
  const next = rows.slice();
  next[position] = {
    ...value, state: value.state === "running" && current.state !== "cancelled" ? current.state : value.state,
    summary: value.summary ?? current.summary, sources: value.sources ?? current.sources, error: value.error ?? current.error, denied: value.denied ?? current.denied,
    exit: value.exit ?? current.exit, output: value.output ?? current.output,
    picks: value.picks ?? current.picks, page: value.page ?? current.page, resultFile: value.resultFile ?? current.resultFile, touched: value.touched ?? current.touched, gallery: value.gallery ?? current.gallery,
    provider: value.provider ?? current.provider, startedAt: current.startedAt ?? value.startedAt, endedAt: value.endedAt ?? current.endedAt,
    visual: value.visual ?? current.visual, images: value.images ?? current.images, shown: value.shown ?? current.shown,
    prowl: value.prowl && { ...current.prowl, ...value.prowl },
    children: value.children?.reduce(mergeActivity, current.children ?? []) ?? current.children,
  };
  return next;
}

/** The exit code a shell tool reported, from either shape Ryoni keeps it in. */
function exitCode(result: Record<string, unknown>) {
  const code = record(result.details).exitCode ?? record(result.structuredContent).exit_code;
  return typeof code === "number" && Number.isInteger(code) ? code : undefined;
}

// "Found nothing" is exit 1 (grep, test) or 2 (ls of a missing path) from a command that only looks.
// A build, a test run, a missing binary (126, 127) or a timeout or kill (124, 130 and up) stays red.
// A saved result has no command, so the code alone decides there.
const probes = /^(?:grep|egrep|fgrep|rg|test|\[|ls|find|diff|cmp|stat|file|which|readlink|command|type)$/;
function ranQuietly(code: number, command?: unknown) {
  if (code === 0) return true;
  if (code !== 1 && code !== 2) return false;
  if (typeof command !== "string") return true;
  return command.split(/&&|\|\||[;|]/).every(part => probes.test(part.trim().split(/\s+/)[0] ?? ""));
}

function toolFrame(frame: Record<string, unknown>, prior: OmpActivity[] = []) {
  const id = toolId(frame.toolCallId), name = identifier(frame.toolName);
  if (!id || !name) return undefined;
  const complete = frame.type === "tool_execution_end";
  const result = record(complete ? frame.result : frame.partialResult ?? frame.update);
  // A command that reported an exit code ran. Only a tool that could not run is a failure.
  const exit = name === "bash" && complete ? exitCode(result) : undefined;
  const stopped = complete && stoppedRunning(name, result, frame.isError === true || result.isError === true);
  const status = stopped ? "cancelled" : exit !== undefined && exit !== 0 ? (ranQuietly(exit, record(frame.args).command ?? prior.find(row => row.id === id)?.summary) ? "complete" : "error")
    : complete ? resultState(result, frame.isError === true ? "error" : "complete") : "running";
  const activity = projection(id, name, status, result.details, frame.args, name === "ryoni_prowl" && complete ? prowlOutput(result) : undefined,
    status === "error" ? failureReason(result) : undefined);
  if (exit !== undefined && status !== "error") activity.exit = exit;
  if (name === "bash" && (stopped || ranAtAll(activity))) activity.output = commandOutput(result, stopped);
  if (frame.type === "tool_execution_start") activity.startedAt = Date.now();
  activity.visual ??= prior.find(row => row.id === id)?.visual;
  activity.images = toolImages(result.content, activity.visual, true);
  return activity;
}

function mergeSubagent(rows: OmpActivity[], parent: string | undefined, value: OmpActivity) {
  if (!parent || !rows.some(row => row.id === parent)) return mergeActivity(rows, value);
  return rows.map(row => row.id === parent ? { ...row, children: mergeActivity(row.children ?? [], value) } : row);
}

export function settleTranscriptActivity(rows: OmpActivity[], at = Date.now()): OmpActivity[] {
  return rows.map(row => ({
    ...row,
    ...(row.state === "running" ? { state: "cancelled", endedAt: at } : {}),
    children: row.children && settleTranscriptActivity(row.children, at),
  }));
}

export function applyTranscriptEvent(detail: { streamActivity?: OmpActivity[] }, frame: OmpFrame) {
  const prior = detail.streamActivity ?? [];
  if (frame.type === "tool_execution_start" || frame.type === "tool_execution_update" || frame.type === "tool_execution_end" || frame.type === "tool_stream_update") {
    const tool = toolFrame(frame, prior);
    if (tool) detail.streamActivity = mergeActivity(prior, tool);
  } else if (frame.type === "subagent_lifecycle" || frame.type === "subagent_progress") {
    const payload = record(frame.payload), progress = record(payload.progress), owner = toolId(payload.parentToolCallId);
    const agent = subagent(owner ?? "turn", { ...progress, ...payload });
    if (agent) detail.streamActivity = mergeSubagent(prior, owner, { ...agent,
      ...(agent.state === "running" ? { startedAt: Date.now() } : { endedAt: Date.now() }) });
  } else if (frame.type === "subagent_event") {
    const payload = record(frame.payload), id = identifier(payload.id), event = record(payload.event);
    if (!id) return;
    const tool = event.type === "tool_execution_start" || event.type === "tool_execution_end" ? toolFrame(event) : undefined;
    const provider = identifier(record(event.model).provider ?? record(event.message).provider);
    if (!tool && !provider) return;
    const attach = (row: OmpActivity): OmpActivity => {
      if (row.kind === "subagent" && row.id.endsWith(`:subagent:${id}`)) return { ...row, provider: provider ?? row.provider,
        children: tool ? mergeActivity(row.children ?? [], tool) : row.children };
      return row.children ? { ...row, children: row.children.map(attach) } : row;
    };
    detail.streamActivity = prior.map(attach);
  } else if (frame.type === "message_update") {
    const event = record(frame.assistantMessageEvent), messageId = identifier(frame.messageId) ?? "assistant";
    if (event.type === "thinking_start" || event.type === "thinking_delta" || event.type === "thinking_end") {
      detail.streamActivity = mergeActivity(prior, { id: `${messageId}:reasoning`, kind: "reasoning", name: "Reasoning",
        state: event.type === "thinking_end" ? "complete" : "running" });
    } else if (event.type === "toolcall_start" || event.type === "toolcall_end") {
      const call = record(event.toolCall ?? event.block), id = toolId(call.id), name = identifier(call.name);
      if (id && name) detail.streamActivity = mergeActivity(prior, projection(id, name, "running", undefined, call.arguments));
    }
  } else if (frame.type === "session_settled" && prior.length) {
    detail.streamActivity = settleTranscriptActivity(prior);
  }
}

// OMP stores a /skill: message as the whole skill file followed by the person's words.
function skillMessage(row: Record<string, unknown>, id: string, textLimit: number): OmpTranscriptMessage | undefined {
  const details = record(row.details), name = typeof details.name === "string" ? details.name.slice(0, 120) : "";
  if (row.customType !== "skill-prompt" || !name) return;
  const content = typeof row.content === "string" ? row.content : items(row.content).map(item => record(item).text).filter(text => typeof text === "string").join("\n");
  const args = typeof details.args === "string" ? details.args : "";
  const at = typeof row.timestamp === "number" ? row.timestamp : Date.parse(String(row.timestamp)) || 0;
  const references = sentReferences(content);
  return { id, role: "user", at, text: displayUserText(args).slice(0, textLimit), ...(references?.length ? { references } : {}),
    skill: { name, text: content.replace(/^\[IMPORTANT:[^\n]*\]\s*/, "").split(/\n+---\n+\[Skill directory: /)[0].slice(0, textLimit) },
    promptId: createHash("sha256").update(JSON.stringify([at, name, args])).digest("hex").slice(0, 32) };
}

type TranscriptEntry = { type: "message"; value: OmpTranscriptMessage } | { type: "result"; value: OmpActivity } | { type: "waited"; value: number } | { type: "stopped" };

export function transcriptEntry(item: unknown, prefix: string, index: number, textLimit = 30000): TranscriptEntry | undefined {
  const entry = record(item), native = entry.type === "message" && Object.hasOwn(entry, "message"), row = native ? record(entry.message) : entry;
  if (row.role === "toolResult") {
    const id = toolId(row.toolCallId), name = identifier(row.toolName);
    if (id && name) {
      // The same rule as the live row: a command with an exit code ran, so a reload does not turn it red.
      const exit = name === "bash" ? exitCode(row) : undefined;
      const stopped = stoppedRunning(name, row, row.isError === true);
      const state = stopped ? "cancelled" : exit !== undefined && exit !== 0 ? (ranQuietly(exit) ? "complete" : "error") : resultState(row, "complete");
      const value = projection(id, name, state, row.details, undefined, name === "ryoni_prowl" ? prowlOutput(row) : undefined,
        state === "error" ? failureReason(row) : undefined);
      if (exit !== undefined && state !== "error") value.exit = exit;
      if (name === "bash" && (stopped || ranAtAll(value))) value.output = commandOutput(row, stopped);
      // A saved result holds when it ended and sometimes how long it took. The row only has to say it started.
      if (stopped) value.startedAt = typeof row.timestamp === "number" ? row.timestamp - (typeof row.durationMs === "number" ? row.durationMs : 0) : 1;
      value.images = toolImages(row.content, value.visual);
      return { type: "result", value };
    }
    return;
  }
  if (entry.type === "custom" && entry.customType === "ryoni-compacted") {
    const at = typeof entry.timestamp === "number" ? entry.timestamp : Date.parse(String(entry.timestamp)) || 0;
    return { type: "message", value: { id: identifier(entry.id) || `${prefix}:compacted:${index}`, role: "event", at,
      text: "Earlier messages were shortened to keep this chat quick." } };
  }
  if (entry.type === "custom" && entry.customType === "ryoni-waited") {
    const { ms } = record(entry.data);
    return typeof ms === "number" && ms > 0 ? { type: "waited", value: ms } : undefined;
  }
  if (entry.type === "custom" && entry.customType === "ryoni-goal-done") {
    const { objective, evidence } = record(entry.data), at = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) || 0 : 0;
    if (typeof objective !== "string" || typeof evidence !== "string") return;
    return { type: "message", value: { id: identifier(entry.id) || `${prefix}:goal:${index}`, role: "event", at, text: "Goal done",
      goalDone: { objective: objective.slice(0, textLimit), evidence: evidence.slice(0, textLimit) } } };
  }
  if (row.role === "custom" || row.type === "custom_message") {
    const value = skillMessage(row, identifier(entry.id) || `${prefix}:skill:${index}`, textLimit);
    return value && { type: "message", value };
  }
  if (row.role !== "user" && row.role !== "assistant") return;
  const blocks = items(row.content), doer = row.role === "assistant";
  const images = doer ? [] : blocks.filter(item => record(item).type === "image").slice(0, 6).flatMap((item, index) => {
    const block = chatImageBlock(item);
    return block ? [chatImageReference(block, `Image ${index + 1}`)] : [];
  });
  const content = (typeof row.content === "string" ? row.content : blocks.map(item => {
    const block = record(item);
    if (block.type === "image") return images.length ? "" : "[Image attachment]";
    if (block.type !== "text" || typeof block.text !== "string") return "";
    if (!doer && images.length) restoreVideoPaths(block.text, images);
    return (doer ? block.text : displayUserText(block.text)).slice(0, textLimit);
  }).filter(Boolean).join("\n")).trim();
  const text = (doer ? content : displayUserText(content)).slice(0, textLimit);
  const timestamp = typeof row.timestamp === "number" && Number.isFinite(row.timestamp) ? row.timestamp : typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) || 0 : 0;
  const message: OmpTranscriptMessage = { id: (native && identifier(entry.id)) || `${prefix}:${timestamp}:${index}`,
    text, at: timestamp, role: doer ? "bot" : "user" };
  const references = doer ? undefined : sentReferences(typeof row.content === "string" ? row.content : blocks.map(item => {
    const block = record(item);
    return block.type === "text" && typeof block.text === "string" ? block.text : "";
  }).join("\n"));
  if (references?.length) message.references = references;
  const written = doer && native && typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : NaN;
  if (written > timestamp) message.endedAt = written;
  if (!doer) message.promptId = createHash("sha256").update(JSON.stringify([
    typeof row.timestamp === "number" ? row.timestamp : null,
    typeof row.content === "string" ? row.content : blocks.flatMap(item => {
      const block = record(item);
      return block.type === "text" && typeof block.text === "string" ? [block.text] : [];
    }),
    images.map(image => image.id),
  ])).digest("hex").slice(0, 32);
  if (images.length) message.images = images;
  const provider = identifier(row.provider), model = identifier(row.model);
  if (doer && provider && model) message.model = { provider, id: identifier(row.responseModel) ?? model };
  if (doer) {
    const activity = recentActivity(blocks.flatMap(item => {
      const block = record(item), id = toolId(block.id), name = identifier(block.name);
      return block.type === "toolCall" && id && name ? [projection(id, name, "cancelled", undefined, block.arguments)] : [];
    }));
    if (activity.length) {
      message.activity = activity;
      if (text) message.sequence = blocks.flatMap<NonNullable<OmpTranscriptMessage["sequence"]>[number]>(item => {
        const block = record(item), id = toolId(block.id);
        if (block.type === "text" && typeof block.text === "string" && block.text.trim()) return [{ kind: "text", text: block.text.slice(0, textLimit) }];
        return block.type === "toolCall" && id && activity.some(row => row.id === id) ? [{ kind: "activity", id }] : [];
      });
    }
  }
  // Both harnesses save the reply Stop cut with this reason. Without words of its own it marks the message before it.
  const stopped = doer && row.stopReason === "aborted";
  if (stopped) message.stopped = true;
  if (text || message.activity?.length || message.images?.length) return { type: "message", value: message };
  if (stopped) return { type: "stopped" };
}

// "app.ts" and "app.ts:12-18" name the same file, which is how a corrected peek reads.
const lookupFile = (query?: string) => query?.replace(/:\d+(?:-\d+)?$/u, "");

export function composeTranscript(rows: TranscriptEntry[], limit = 120): OmpTranscriptMessage[] {
  const result: OmpTranscriptMessage[] = [];
  const calls = new Map<string, OmpTranscriptMessage>();
  for (const row of rows) {
    if (row.type === "result") {
      const owner = calls.get(row.value.id);
      if (owner) owner.activity = mergeActivity(owner.activity ?? [], row.value);
    } else if (row.type === "waited") {
      const asked = result.findLast(message => message.role === "user");
      if (asked) asked.waited = (asked.waited ?? 0) + row.value;
    } else if (row.type === "stopped") {
      const last = result.at(-1);
      if (last) last.stopped = true;
    } else {
      const message = { ...row.value };
      for (const task of message.activity ?? []) calls.set(task.id, message);
      result.push(message);
    }
  }
  for (const message of result) message.activity &&= message.activity.map((row, at, all) =>
    // A failure the same tool call later got past was part of the work, so it stops reading as red.
    // A code lookup counts as the same step when a later one of its kind on the same file worked, as a corrected citation does.
    row.state === "error" && row.summary && all.slice(at + 1).some(next => next.name === row.name && next.state === "complete"
      && (next.summary === row.summary || row.name === "ryoni_prowl" && next.prowl?.operation === row.prowl?.operation && lookupFile(next.summary) === lookupFile(row.summary)))
      ? { ...row, state: "complete", error: undefined, ...(row.prowl && { prowl: { ...row.prowl, error: undefined } }) } : row);
  return result.slice(-limit);
}

/** OMP leaves a reply that Stop cut before its first word out of the list of a resumed chat. Its saved chat still has it. */
export function keepStopMark(live: OmpTranscriptMessage[], saved: OmpTranscriptMessage[]) {
  const last = live.at(-1);
  if (last && saved.at(-1)?.stopped) last.stopped = true;
  return live;
}

export function nativeTranscript(value: unknown, prefix: string) {
  return composeTranscript(items(value).slice(-600).flatMap((item, index) => transcriptEntry(item, prefix, index) ?? []));
}
