// Ryoni's model pool: a gateway on loopback that serves one OpenAI-compatible model and walks the
// owner's providers in order. A provider that errors, times out or runs out of quota is put to
// rest for a while and the request moves to the next one before any reply reaches the chat.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import { learnedNames, poolCatalog, poolModels, type PoolAttempt, type PoolCatalogProvider, type PoolLogEntry, type PoolMemberStatus,
  type PoolCatalogModel, type PoolModelId, type PoolReply, type PoolRequest, type PoolStatus, type PoolTier } from "../../../../desktop/src/harness/pool-api";
import { thisComputer } from "../../../../desktop/src/harness/local-api";
import { useLocal } from "../../local/local";
import { rememberSecret } from "../../secret-mask";
import { fromOpenAI, streamToAnthropic, toOpenAI, type AnthropicRequest } from "./pool-anthropic";
import { OmpError } from "../omp/client";

// direct: the owner wants this provider called by its own client, not through the gateway
type Member = { key?: string; on: boolean; models: string[]; found?: PoolCatalogModel[]; foundAt?: number; direct?: boolean };
type Config = { token: string; order: string[]; members: Record<string, Member> };
type Usage = { day: string; requests: number; input: number; output: number; failures: number; served: number };
type Rest = { until: number; strikes: number; reason: string; rejected?: boolean; guess?: boolean };
export type Route = { provider: PoolCatalogProvider; model: string; key: string; local?: boolean };

let dir = "";
let keyOf: (id: string) => Promise<string | undefined> = async () => undefined;
/** Where the pool keeps its file, and how it reads the keys Ryoni already saved for the paid lane. */
export function setupPool(agentDir: string, savedKey: typeof keyOf) { dir = agentDir; keyOf = savedKey; }

const free = new Map(poolCatalog.map(item => [item.id, item]));
// the paid lane is every provider connected in Settings › Models, fed by providers.ts
let paid = new Map<string, PoolCatalogProvider>();
// the names arrive with the first read of the runtime, so before that a paid provider is unknown, not missing
let paidFed = false;
export const paidLearned = () => paidFed;
export type PaidMember = { id: string; name: string; subscription: boolean; gateway?: string; keyless?: boolean; models: PoolCatalogModel[] };
export function setPaid(list: PaidMember[]) {
  paidFed = true;
  for (const { id, name } of list) learnedNames.set(id, name);
  paid = new Map(list.map(item => [item.id, { id: item.id, name: item.name, tier: "paid" as const, ryoni: item.id, subscription: item.subscription || undefined,
    keyless: item.keyless || undefined, baseUrl: item.gateway ?? "", models: item.models }]));
}
const catalogById = { get: (id: string) => free.get(id) ?? paid.get(id), has: (id: string) => free.has(id) || paid.has(id) };
// Ember works in Ryoni and Ryoku only. The gateway serves any program here, so a file that names Ember loses it on read.
const validId = (id: unknown): id is string => typeof id === "string" && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(id) && id !== "ember";
/** A subscription, a provider with no OpenAI-compatible endpoint, or one the owner marked: called directly, never through the gateway. */
export const isDirect = (provider: PoolCatalogProvider, member?: Member) => provider.tier === "paid" && (!provider.baseUrl || !!provider.subscription || member?.direct === true);
const file = () => join(dir, "pool.json");
const usageFile = () => join(dir, "pool-usage.json");
const today = () => new Date().toLocaleDateString("sv");

function writePrivate(path: string, data: unknown) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${path}.${randomUUID()}`;
  try { writeFileSync(tmp, JSON.stringify(data), { mode: 0o600, flag: "wx" }); renameSync(tmp, path); }
  finally { rmSync(tmp, { force: true }); }
}

export function readPool(): Config {
  let data: Partial<Config> = {};
  try { data = JSON.parse(readFileSync(file(), "utf8")); } catch { /* a first run starts empty */ }
  const members: Record<string, Member> = {};
  for (const [id, value] of Object.entries(data.members ?? {})) {
    const known = catalogById.get(id);
    // a paid member is kept while Providers has not said yet what is connected
    if (!validId(id) || !value || typeof value !== "object") continue;
    const key = typeof value.key === "string" && /^[!-~]{6,8192}$/.test(value.key) ? value.key : undefined;
    if (key) rememberSecret(key);
    const found = Array.isArray(value.found) ? value.found.filter(item => item && typeof item.id === "string" && typeof item.context === "number").slice(0, 80) : undefined;
    members[id] = { key, on: !known || known.keyless || known.ryoni ? value.on === true : value.on !== false, foundAt: typeof value.foundAt === "number" ? value.foundAt : undefined, found,
      direct: value.direct === true || undefined,
      models: (Array.isArray(value.models) ? value.models : []).filter((model): model is string => typeof model === "string" && model.length < 240) };
  }
  const order = [...new Set([...(data.order ?? []), ...poolCatalog.map(item => item.id), ...paid.keys()].filter(validId))];
  const config = { token: typeof data.token === "string" && data.token.length >= 32 ? data.token : `ryoni-pool-${randomBytes(24).toString("hex")}`, order, members };
  if (config.token !== data.token) writePrivate(file(), config);
  return config;
}

// --- health and usage, kept between restarts so today's counts and the log survive an update

const rests = new Map<string, Rest>();
const latency = new Map<string, number>();
let saved: { usage: Record<string, Usage>; totals: PoolStatus["totals"]; log: PoolLogEntry[]; left: Record<string, PoolMemberStatus["left"]>; rests?: Record<string, Rest> } | undefined;
function state() {
  if (saved) return saved;
  try { saved = JSON.parse(readFileSync(usageFile(), "utf8")); } catch { /* new */ }
  saved = { usage: saved?.usage ?? {}, totals: saved?.totals ?? { requests: 0, rescued: 0, input: 0, output: 0, since: Date.now() },
    log: saved?.log ?? [], left: saved?.left ?? {}, rests: saved?.rests };
  // rests outlive a restart, so a spent or refused provider is not asked again right away
  for (const [key, rest] of Object.entries(saved.rests ?? {})) if (rest?.until > Date.now() && !rests.has(key)) rests.set(key, rest);
  return saved;
}
let flushTimer: NodeJS.Timeout | undefined;
function saveUsage() {
  clearTimeout(flushTimer);
  flushTimer = undefined;
  const now = Date.now();
  try { writePrivate(usageFile(), { ...state(), rests: Object.fromEntries([...rests].filter(([, rest]) => rest.until > now)) }); } catch { /* counts are a nicety */ }
}
const flush = () => { flushTimer ??= setTimeout(saveUsage, 3000); };
// a program that ends within those 3 s still leaves its counts and rests behind
process.once("exit", () => { if (flushTimer) saveUsage(); });
function usage(id: string) {
  const all = state().usage;
  if (all[id]?.day !== today()) all[id] = { day: today(), requests: 0, input: 0, output: 0, failures: 0, served: 0 };
  return all[id];
}

const restKey = (route: { provider: { id: string }; model: string }, whole: boolean) => whole ? route.provider.id : `${route.provider.id}/${route.model}`;
function resting(route: Route) {
  const now = Date.now();
  return [rests.get(route.provider.id), rests.get(restKey(route, false))].find(rest => rest && rest.until > now);
}

/** How long a provider rests after a failure: what it asked for, or a doubling backoff. */
export function restFor(status: PoolAttempt["status"], headers: Headers | undefined, strikes: number) {
  const told = toldRest(status, headers);
  if (told) return told;
  if (status === 402) return 24 * 3600_000;
  if (status === 401 || status === 403) return 3600_000;
  if (status === 404) return 6 * 3600_000;
  // a 429 with no hint: 90 s, then 3, 6, 12 minutes up to an hour; anything else 10 s doubling to 15 minutes
  return status === 429 ? Math.min(90_000 * 2 ** strikes, 3600_000) : Math.min(10_000 * 2 ** strikes, 15 * 60_000);
}

function toldRest(status: PoolAttempt["status"], headers: Headers | undefined) {
  const after = headers?.get("retry-after");
  const asked = after ? (/^\d+(\.\d+)?$/.test(after) ? Number(after) * 1000 : Date.parse(after) - Date.now()) : NaN;
  if (Number.isFinite(asked) && asked > 0) return Math.min(asked, 6 * 3600_000);
  const reset = headers && resetIn(headers);
  if (status === 429 && reset) return Math.min(reset, 6 * 3600_000);
}

// Groq writes "1m30.5s", others plain seconds or a timestamp
const duration = (text: string) => {
  if (/^\d+(\.\d+)?$/.test(text)) { const n = Number(text); return n > 1e9 ? n * (n > 1e12 ? 1 : 1000) - Date.now() : n * 1000; }
  let total = 0;
  for (const [, n, unit] of text.matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)) total += Number(n) * ({ ms: 1, s: 1000, m: 60_000, h: 3600_000 } as Record<string, number>)[unit];
  return total || NaN;
};
const pairs = (headers: Headers) => { const out: [string, string][] = []; headers.forEach((value, name) => out.push([name, value])); return out; };
const resetIn = (headers: Headers) => {
  const values = pairs(headers).filter(([name]) => /^x-ratelimit-reset/.test(name)).map(([, value]) => duration(value)).filter(n => n > 0);
  return values.length ? Math.max(...values) : undefined;
};

/** What the provider says is left, read from x-ratelimit-* headers (Groq, Cerebras, Mistral, OpenAI, NVIDIA and more). */
export function leftFromHeaders(headers: Headers): NonNullable<PoolMemberStatus["left"]> {
  const found = new Map<string, { remaining?: number; limit?: number; reset?: number }>();
  for (const [name, value] of pairs(headers)) {
    const match = /^x-ratelimit-(remaining|limit|reset)-(.+)$/.exec(name);
    if (!match) continue;
    const row = found.get(match[2]) ?? {};
    if (match[1] === "reset") row.reset = duration(value); else row[match[1] as "remaining" | "limit"] = Number(value);
    found.set(match[2], row);
  }
  const words: Record<string, string> = { requests: "requests", tokens: "tokens this minute", "requests-day": "requests today", "tokens-day": "tokens today",
    "requests-minute": "requests this minute", "tokens-minute": "tokens this minute", "tokens-month": "tokens this month", "requests-hour": "requests this hour",
    "tokens-hour": "tokens this hour", "requests-month": "requests this month" };
  // Claude and ChatGPT subscriptions report the share of their 5-hour and weekly windows used
  const windows: NonNullable<PoolMemberStatus["left"]> = [];
  for (const [window, label] of [["5h", "% of the 5-hour window"], ["7d", "% of the weekly limit"]]) {
    const used = Number(headers.get(`anthropic-ratelimit-unified-${window}-utilization`) ?? NaN), reset = Number(headers.get(`anthropic-ratelimit-unified-${window}-reset`));
    if (Number.isFinite(used)) windows.push({ label, remaining: Math.max(0, Math.round((1 - used) * 100)), limit: 100, resetAt: reset > 1e9 ? reset * 1000 : undefined });
  }
  for (const [window, label] of [["primary", "% of the 5-hour window"], ["secondary", "% of the weekly limit"]]) {
    const used = Number(headers.get(`x-codex-${window}-used-percent`) ?? NaN), after = Number(headers.get(`x-codex-${window}-reset-after-seconds`));
    if (Number.isFinite(used)) windows.push({ label, remaining: Math.max(0, Math.round(100 - used)), limit: 100, resetAt: Number.isFinite(after) ? Date.now() + after * 1000 : undefined });
  }
  return [...windows, ...[...found].filter(([, row]) => Number.isFinite(row.remaining)).map(([kind, row]) => ({
    label: words[kind] ?? kind.replaceAll("-", " "), remaining: Number.isFinite(row.limit) ? Math.min(row.remaining!, row.limit!) : row.remaining!, limit: Number.isFinite(row.limit) ? row.limit : undefined,
    resetAt: row.reset && Number.isFinite(row.reset) ? Date.now() + row.reset : undefined,
  }))].sort((a, b) => (a.limit ? a.remaining / a.limit : 1) - (b.limit ? b.remaining / b.limit : 1));
}

// --- routes

async function routesFor(tiers: PoolTier[], config = readPool()): Promise<Route[]> {
  state();
  const routes: Route[] = [];
  for (const id of config.order) {
    const provider = catalogById.get(id), member = config.members[id];
    if (!provider || !tiers.includes(provider.tier) || member?.on === false || isDirect(provider, member)) continue;
    const key = provider.ryoni ? (member?.on ? await keyOf(provider.ryoni) : undefined) : provider.keyless && member?.on ? member.key ?? "" : member?.key;
    if (key === undefined) continue;
    const models = chosenModels(provider, member);
    for (const model of models) routes.push({ provider, model, key });
  }
  // rested routes go last, soonest back first, so a pool that is all resting still tries
  const now = Date.now(), restUntil = (route: Route) => resting(route)?.until ?? now;
  return routes.map((route, index) => ({ route, index })).sort((a, b) => Number(restUntil(a.route) > now) - Number(restUntil(b.route) > now)
    || (restUntil(a.route) > now ? restUntil(a.route) - restUntil(b.route) : a.index - b.index)).map(item => item.route);
}
/** What a provider offers today: its own list when Ryoni has read it, the catalog's otherwise. */
export const availableModels = (provider: PoolCatalogProvider, member?: Member) => member?.found?.length ? member.found : provider.models;
/** The owner's picks, or the two best of what is offered: two models give a provider a second chance when one is rate limited. */
const chosenModels = (provider: PoolCatalogProvider, member?: Member) =>
  member?.models.length ? member.models : availableModels(provider, member).slice(0, provider.tier === "paid" || provider.keyless ? 1 : 2).map(item => item.id);

// models a chat cannot use: speech, embeddings, guards, OCR and the like
const notChat = /embed|whisper|tts|ocr|guard|moderation|orpheus|transcribe|voxtral|clip|retriev|pii|detector|calibration|safety|translate|fim|rerank|starcoder|cosmos|allam|decider|image|audio|vision-embed|realtime/i;
/** Ranks a provider's own model list by the catalog's preferences, so new free models are picked up as they appear. */
export function rankModels(provider: PoolCatalogProvider, listed: { id: string; context?: number; tools?: boolean }[]): PoolCatalogModel[] {
  const prefer = (provider.prefer ?? []).map(pattern => new RegExp(pattern, "i"));
  const score = (id: string) => { const at = prefer.findIndex(pattern => pattern.test(id)); return at < 0 ? prefer.length : at; };
  const known = new Map(provider.models.map(item => [item.id, item]));
  return listed.filter(item => !notChat.test(item.id) && item.tools !== false)
    .sort((a, b) => score(a.id) - score(b.id) || a.id.localeCompare(b.id))
    .map(item => ({ id: item.id, name: known.get(item.id)?.name ?? prettyName(item.id), context: item.context ?? known.get(item.id)?.context ?? 131_072 }));
}
const prettyName = (id: string) => id.replace(/^[^/]+\//, "").replace(/:free$/, "").split(/[-_]/).map(word => /^\d|^[a-z]{1,3}$/.test(word) && !/^(pro|max|air|mini|nano)$/.test(word) ? word.toUpperCase() : word.charAt(0).toUpperCase() + word.slice(1)).join(" ");

/** Reads the models a provider offers this key today. */
async function discover(provider: PoolCatalogProvider, key: string): Promise<PoolCatalogModel[] | undefined> {
  const reply = await fetch(`${provider.baseUrl.replace(/\/+$/, "")}/models`, { headers: key ? { authorization: `Bearer ${key}` } : {}, signal: AbortSignal.timeout(15_000) }).catch(() => undefined);
  if (!reply?.ok) return undefined;
  const data = await reply.json().catch(() => undefined) as { data?: unknown[]; models?: unknown[] } | undefined;
  const rows = (data?.data ?? data?.models ?? []) as { id?: string; name?: string; context_length?: number; context_window?: number; supported_parameters?: string[] }[];
  const listed = rows.filter(row => typeof row?.id === "string").map(row => ({ id: row.id!.replace(/^models\//, ""), context: row.context_length ?? row.context_window,
    tools: row.supported_parameters ? row.supported_parameters.includes("tools") : undefined }))
    // a shared gateway lists paid models too: keep its free ones
    .filter(row => !["openrouter-free", "kilo"].includes(provider.id) || /:free$|^openrouter\/free$|^kilo-auto\/free$|-free$/.test(row.id));
  const ranked = rankModels(provider, listed);
  return ranked.length ? ranked.slice(0, 40) : undefined;
}
const discovering = new Set<string>();
async function refreshModels(id: string, force = false) {
  const provider = catalogById.get(id), config = readPool(), member = config.members[id];
  if (!provider || provider.ryoni || discovering.has(id) || (!member?.key && !provider.keyless)) return;
  if (!force && member?.foundAt && Date.now() - member.foundAt < 24 * 3600_000) return;
  discovering.add(id);
  try {
    const found = await discover(provider, member?.key ?? "");
    const fresh = readPool();
    if (!fresh.members[id]) return;
    fresh.members[id].foundAt = Date.now();
    if (found) {
      fresh.members[id].found = found;
      // picks a provider no longer lists are dropped, so a retired model is not tried forever
      fresh.members[id].models = fresh.members[id].models.filter(model => found.some(item => item.id === model));
    }
    writePrivate(file(), fresh);
  } finally { discovering.delete(id); }
}

const capped = (body: Record<string, unknown>, cap?: number) => cap && Number(body.max_tokens) > cap ? { ...body, max_tokens: cap } : body;

// Thinking modes that refuse a replayed tool turn once its reasoning is gone. Every other provider
// refuses the field itself: pi replays what a reply streamed back (thinkingSignature "reasoning_content"),
// which the next provider never sent, so a chat's second message used to fail everywhere at once.
export const replaysThinking = new Set(["deepseek", "moonshotai", "moonshotai-cn", "kimi-coding", "opencode-go"]);
const thinkingFields = ["reasoning_content", "reasoning_details", "reasoning_opaque", "reasoning", "thinking"];
const messageFields = ["role", "content", "tool_calls", "tool_call_id", "name"];
const callFields = ["id", "type", "function", "custom"];

/** Tool arguments the way a provider reads them: a JSON string of an object, "{}" when a stream broke. */
export const argText = (value: unknown) => {
  const text = typeof value === "string" ? value : value && typeof value === "object" && !Array.isArray(value) ? JSON.stringify(value) : "";
  if (!text.trim()) return "{}";
  try { const back = JSON.parse(text); return back && typeof back === "object" && !Array.isArray(back) ? text : "{}"; } catch { return "{}"; }
};

/**
 * A chat's own history as a provider that never saw it will take it back: no thinking it did not
 * ask for, tool arguments that parse, and every call answered by a tool message that follows it.
 * Strict keeps only the standard fields, for a route that refused the rest.
 */
export function replay(messages: unknown[], keep = false, strict = false): unknown[] {
  const out = [...messages];
  const roleOf = (value: unknown) => (value as { role?: string } | undefined)?.role;
  for (const [at, message] of out.entries()) {
    if (!message || typeof message !== "object") continue;
    const copy = { ...message } as Record<string, unknown>;
    let fixed = false;
    for (const field of thinkingFields) if (field in copy && (field === "thinking" || !keep)) { delete copy[field]; fixed = true; }
    if (strict) for (const field of Object.keys(copy)) if (!messageFields.includes(field) && !(keep && field === "reasoning_content")) { delete copy[field]; fixed = true; }
    const calls = Array.isArray(copy.tool_calls) ? copy.tool_calls as Record<string, unknown>[] : undefined;
    if (calls?.length) {
      const whole = replayCalls(calls, out, at, roleOf, strict);
      if (whole.length ? JSON.stringify(whole) !== JSON.stringify(calls) : true) {
        if (whole.length) copy.tool_calls = whole; else delete copy.tool_calls;
        fixed = true;
      }
    }
    if (fixed) out[at] = copy;
  }
  return out;
}

/**
 * One turn's tool calls, paired with the results that follow it. A call that lost its id takes back a
 * result no call names, so the pair survives; a call whose result is gone goes with it, except on the
 * turn a chat is still waiting on. Also where arguments become the JSON string the provider parses.
 */
function replayCalls(calls: Record<string, unknown>[], out: unknown[], at: number, roleOf: (value: unknown) => string | undefined, strict: boolean) {
  const own = new Set(calls.map(call => call?.id).filter(id => typeof id === "string" && id));
  const run: number[] = [];
  for (let after = at + 1; roleOf(out[after]) === "tool"; after++) run.push(after);
  const named = new Set(run.map(row => (out[row] as { tool_call_id?: unknown }).tool_call_id).filter((id): id is string => typeof id === "string" && !!id));
  // a result no call names is free for a call that lost its id, in order
  const spare = run.filter(row => !own.has((out[row] as { tool_call_id?: unknown }).tool_call_id));
  const whole: Record<string, unknown>[] = [];
  for (const [index, call] of calls.entries()) {
    if (!call || typeof call !== "object") continue;
    const entry = { ...call } as Record<string, unknown>;
    let id = typeof entry.id === "string" && entry.id ? entry.id : "";
    if (!id) {
      const row = spare.shift();
      const answer = row === undefined ? undefined : out[row] as { tool_call_id?: unknown };
      id = answer && typeof answer.tool_call_id === "string" && answer.tool_call_id ? answer.tool_call_id : `ryoni-call-${at}-${index}`;
      if (answer && answer.tool_call_id !== id) out[row!] = { ...(answer as object), tool_call_id: id };
      entry.id = id;
      named.add(id);
    }
    if (at !== out.length - 1 && !named.has(id)) continue;
    const job = entry.function as Record<string, unknown> | undefined;
    if (job && typeof job === "object") entry.function = { ...job, arguments: argText(job.arguments) };
    if (strict) for (const field of Object.keys(entry)) if (!callFields.includes(field)) delete entry[field];
    whole.push(entry);
  }
  return whole;
}

/** The request as one provider accepts it. Strict drops everything but the basics, for a provider that refused the rest. */
export function shape(body: Record<string, unknown>, route: { provider: { id: string }; model: string }, strict = false) {
  const out: Record<string, unknown> = { ...body, model: route.model };
  for (const field of ["store", "prompt_cache_key", "prompt_cache_retention", "metadata", "user", "service_tier", "parallel_tool_calls"]) delete out[field];
  if (out.max_completion_tokens !== undefined) { out.max_tokens ??= out.max_completion_tokens; delete out.max_completion_tokens; }
  if (out.stream) out.stream_options = { include_usage: true };
  if (Array.isArray(out.messages)) out.messages = replay(out.messages, replaysThinking.has(route.provider.id), strict);
  if (strict) for (const field of Object.keys(out)) if (!["model", "messages", "tools", "tool_choice", "stream", "max_tokens", "temperature"].includes(field)) delete out[field];
  if (strict && Array.isArray(out.messages)) out.messages = out.messages.map(message => message && typeof message === "object" && (message as { role?: string }).role === "developer" ? { ...message, role: "system" } : message);
  return out;
}

/** OpenCode refuses a request that names no conversation, and asks apps to say who they are. The
    name is hashed: Claude Code's holds its account id. */
export const opencodeHeaders = (session?: string) => ({ "user-agent": "Ryoni",
  "x-opencode-session": session ? createHash("sha256").update(session).digest("hex").slice(0, 32) : randomUUID() });

const firstTimeout = 60_000;
// a model on this computer may first have to be read from disk, then read a long chat on a processor
const localTimeout = 15 * 60_000;
type Outcome = { ok: true; response: Response; spent?: NonNullable<PoolMemberStatus["left"]>[number]; text?: string; held?: Uint8Array[]; reader?: ReadableStreamDefaultReader<Uint8Array> } | { ok: false; status: PoolAttempt["status"]; error: string; headers?: Headers };

async function attempt(route: Route, body: Record<string, unknown>, signal: AbortSignal, strict: boolean, session?: string): Promise<Outcome> {
  signal.throwIfAborted();
  const abort = new AbortController(), stop = () => abort.abort();
  signal.addEventListener("abort", stop, { once: true });
  const timer = setTimeout(stop, route.local ? localTimeout : firstTimeout);
  let kept = false;
  try {
    const response = await fetch(`${route.provider.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
      method: "POST", signal: abort.signal, body: JSON.stringify(capped(shape(body, route, strict), outCaps.get(restKey(route, false)))),
      headers: { "content-type": "application/json", ...(route.key ? { authorization: `Bearer ${route.key}` } : {}),
        ...(route.provider.id.startsWith("openrouter") ? { "http-referer": "https://ryoku.dev", "x-title": "Ryoni" } : {}),
        ...(route.provider.id.startsWith("opencode") ? opencodeHeaders(session) : {}),
        ...(route.provider.id === "anthropic" ? { "x-api-key": route.key, "anthropic-version": "2023-06-01" } : {}) },
    });
    const left = leftFromHeaders(response.headers);
    if (left.length) { state().left[route.provider.id] = left; flush(); }
    // the provider says this window is spent: rest until it refills instead of meeting a 429
    const spent = response.ok ? left.find(item => item.remaining <= 0 && /request/.test(item.label) && item.resetAt) : undefined;
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      return { ok: false, status: response.status, headers: response.headers, error: errorText(text) || response.statusText };
    }
    if (!body.stream) {
      const text = await response.text();
      const reply = (() => { try { return JSON.parse(text); } catch { return undefined; } })();
      const message = reply?.choices?.[0]?.message;
      if (reply?.error || !message) return { ok: false, status: 502, error: errorText(text) || "The provider sent no answer." };
      kept = true;
      return { ok: true, response, text, spent };
    }
    // A provider can stream reasoning and then reject its own tool call. Keep the
    // request eligible for fallback until the first answer or action.
    const reader = response.body!.getReader(), decoder = new TextDecoder(), held: Uint8Array[] = [];
    let pending = "", bytes = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (!done) { held.push(value); bytes += value.byteLength; }
      pending += decoder.decode(value, { stream: !done });
      const end = done ? pending.length : pending.lastIndexOf("\n") + 1;
      const text = pending.slice(0, end);
      pending = pending.slice(end);
      const verdict = opened(text);
      if (typeof verdict === "object") return { ok: false, status: 502, error: verdict.error };
      // with no other provider to move on to, there is no reason to hold the thinking back
      if (verdict === "content" || verdict && route.local) { kept = true; return { ok: true, response, held, reader, spent }; }
      if (done) return { ok: false, status: 502, error: "The provider closed the reply before it began." };
      if (verdict === "thinking") timer.refresh();
      if (bytes > 4 * 1024 * 1024) return { ok: false, status: 502, error: "The provider sent too much data without an answer." };
    }
  } catch (error) {
    if (signal.aborted) throw error;
    return { ok: false, status: abort.signal.aborted ? "timeout" : "network", error: abort.signal.aborted ? `No reply within ${route.local ? "15 minutes" : "a minute"}.` : String((error as Error)?.cause ?? (error as Error)?.message ?? error) };
  } finally {
    clearTimeout(timer);
    // a reply that is being passed on stops with the chat; a failed one needs no listener
    if (!kept) { signal.removeEventListener("abort", stop); stop(); }
  }
}

/** Whether a stream has begun answering, failed, or not said yet. */
export function opened(text: string): "content" | "thinking" | { error: string } | undefined {
  let thinking = false;
  for (const line of text.split("\n")) {
    if (/^data:\s*\[DONE\]\s*$/.test(line)) return { error: "The provider sent an empty reply." };
    const data = /^data:\s*(\{.*\})\s*$/.exec(line)?.[1];
    if (!data) continue;
    let event: { error?: unknown; choices?: { delta?: { content?: string | null; tool_calls?: unknown[]; reasoning?: string; reasoning_content?: string } }[] };
    try { event = JSON.parse(data); } catch { continue; }
    if (event.error) return { error: errorText(data) };
    const delta = event.choices?.[0]?.delta;
    if (delta && (delta.content || delta.tool_calls?.length)) return "content";
    if (delta?.reasoning || delta?.reasoning_content) thinking = true;
  }
  return thinking ? "thinking" : undefined;
}

function errorText(text: string) {
  try { const data = JSON.parse(text); const error = Array.isArray(data) ? data[0]?.error : data.error; return String(error?.message ?? error ?? data.message ?? text).slice(0, 300); }
  catch { return text.slice(0, 300); }
}

function strike(route: Route, status: PoolAttempt["status"], headers: Headers | undefined, error: string) {
  // the key or the whole provider is at fault: rest every model of it
  const whole = status === 401 || status === 402 || status === 403 || status === "network" || (typeof status === "number" && status >= 500)
    || (status === 429 && /per month|\/\s*month|monthly|trial key/i.test(error));
  const key = restKey(route, whole), before = rests.get(key);
  const strikes = before && before.until > Date.now() - 10 * 60_000 ? before.strikes + 1 : 0;
  rests.set(key, { until: Date.now() + restFor(status, headers, strikes), strikes, reason: error, rejected: status === 401 || status === 403, guess: !toldRest(status, headers) || undefined });
  flush();
  return whole;
}

export type Served = { ok: true; route: Route; outcome: Extract<Outcome, { ok: true }>; attempts: PoolAttempt[]; started: number }
  | { ok: false; attempts: PoolAttempt[]; status: number; error: string };

/** Tries each route in turn until one starts a good reply. */
// Free tiers cap tokens per minute as well as context: Groq's is 8,000. A request a route refused
// as too large is not sent there again at that size for an hour.
const ceilings = new Map<string, { tokens: number; until: number }>();
// a request bigger than a route takes at all; "too many tokens" this minute is a rate, rested like a 429
const tooLarge = /request too large|too long|context.{0,20}(length|window|limit)|maximum context|reduce the length|prompt is too/i;
// the most a route writes in one reply, read from its refusals ("max_tokens must be less than or equal to 16384")
const outCaps = new Map<string, number>();
// what a provider says when it objects to the conversation rather than to the request
const refused = /messages?[.\[]|tool_call|property '|unsupported|must be satisfied/i;

/** Why one route said no, in the chat's words. */
const refusal = (attempt: PoolAttempt) => {
  const status = attempt.status, error = attempt.error ?? "";
  if (status === 429) return "ran out of requests for now";
  if (status === 402) return "needs credit";
  if (status === 401 || status === 403) return "refused the key";
  if (status === 404) return "does not have that model";
  if (status === "timeout") return "did not answer in time";
  if (status === "network") return "could not be reached";
  if (typeof status === "number" && status >= 500) return "had a server error";
  if (status === 413 || tooLarge.test(error)) return "could not hold the whole conversation";
  if (typeof status === "number" && refused.test(error)) return `refused the conversation history (${status})`;
  return typeof status === "number" ? `returned ${status}` : "did not answer";
};

/**
 * One plain line for the chat when every route failed, named by provider. The bodies and keys a
 * provider sends stay in the pool log, where Settings shows them; a chat only needs to know who said no.
 */
function poolFailure(model: PoolModelId, attempts: PoolAttempt[]) {
  const lead = model === "free" ? "No free provider could answer this chat."
    : model === "paid" ? "None of your paid providers could answer this chat." : "No provider for Ryoni Auto could answer this chat.";
  const said = new Map<string, PoolAttempt>();
  for (const attempt of attempts) said.set(attempt.provider, attempt);
  const clauses = new Map<string, string[]>();
  for (const [id, attempt] of said) {
    const clause = refusal(attempt), names = clauses.get(clause) ?? [];
    clauses.set(clause, [...names, catalogById.get(id)?.name ?? id]);
  }
  const say = (names: string[]) => names.length > 4 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`
    : names.length < 2 ? names[0] : names.length === 2 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  // The chat waits by itself when it knows when the first of them is back.
  const resting = attempts.filter(attempt => attempt.status === 429).map(attempt => rests.get(`${attempt.provider}/${attempt.model}`) ?? rests.get(attempt.provider));
  const seconds = Math.max(1, Math.ceil((Math.min(...resting.map(rest => rest?.until ?? Infinity)) - Date.now()) / 1000)), minutes = Math.ceil(seconds / 60);
  // "about" is a promise to the chat's own wait: nobody told us this time, so it may look again sooner.
  const about = resting.some(rest => rest?.guess) ? "about " : "";
  return `${lead} ${[...clauses].map(([clause, names]) => `${say(names)} ${clause}`).join("; ")}.${Number.isFinite(minutes) ? ` Try again in ${about}${minutes > 1 ? `${minutes} minutes` : seconds > 1 ? `${seconds} seconds` : "1 second"}.` : ""}`;
}
/**
 * The whole sentence for a task Ryoni Paid or Ryoni Free did not take or did not finish: one short
 * reason per provider that refused, read back from the pool's own log since the task began, never a
 * provider's error text (it can hold part of a key), and the way out the owner can follow.
 */
export function taskFailure(model: "paid" | "free", since: number, tookStep = false) {
  // each provider once, in the order it was first asked, keeping its last refusal
  const last = new Map<string, PoolAttempt>();
  for (const entry of state().log.filter(entry => entry.model === model && !entry.ok && entry.at >= since).reverse())
    for (const attempt of entry.attempts) last.set(attempt.provider, attempt);
  const keys = [...last.values()].some(attempt => [401, 402, 403].includes(attempt.status as number));
  const why = last.size ? [...last].map(([id, attempt]) => `${catalogById.get(id)?.name ?? id} ${refusal(attempt)}`).join("; ")
    : model === "paid" ? "None of your paid providers answered" : "None of the free providers answered";
  const out = model === "paid" && keys
    ? `Check ${last.size > 1 ? "their keys" : "its key"} and credit in Settings › Models, or choose another model in Ryoni Settings › Oni Vision.`
    : "Try again later, or choose another model in Ryoni Settings › Oni Vision.";
  return `Ryoni ${model === "paid" ? "Paid" : "Free"} did not ${tookStep ? "finish" : "take"} this task. ${why}. ${out}`;
}

export const outputCap = (error: string) => Number(/max[ _](?:completion[ _])?tokens.{0,80}?(\d{3,7})/i.exec(error)?.[1]) || undefined;
/** A rough count, a token being about four characters of JSON. */
export const estimateTokens = (body: Record<string, unknown>) =>
  Math.ceil(JSON.stringify([body.messages, body.tools]).length / 4) + (Number(body.max_tokens ?? body.max_completion_tokens) || 0);
const contextOf = (route: Route) => availableModels(route.provider, readPool().members[route.provider.id]).find(item => item.id === route.model)?.context;
function fits(route: Route, tokens: number) {
  const ceiling = ceilings.get(restKey(route, false));
  if (ceiling && ceiling.until > Date.now() && tokens >= ceiling.tokens) return false;
  return tokens <= (contextOf(route) ?? Infinity);
}

// a chat stays on the route that last answered it (Kilo's sticky decision), so the model
// does not change between turns and the provider's prompt cache keeps working
const sticky = new Map<string, string>();
// Keep routes that answered a build request in prose as fallbacks for tool turns.
// The next tool turn can ask for a call without forcing later replies to use tools.
const toolShy = new Map<string, number>();
const forceTool = new Set<string>();
export function poolAvoid(session: string | undefined, route: string, force = false) {
  const key = route.replace(/^pool:/, "");
  toolShy.set(key, Date.now() + 6 * 3600_000);
  if (session && sticky.get(session) === key) sticky.delete(session);
  if (session && force) forceTool.add(session);
}
/** Drop the forced tool turn when the nudge never reached the pool; the next reply asks nothing. */
export function poolForceClear(session: string | undefined) { if (session) forceTool.delete(session); }
const remember = (session: string | undefined, route: Route) => {
  if (!session) return;
  sticky.delete(session); sticky.set(session, restKey(route, false));
  if (sticky.size > 500) sticky.delete(sticky.keys().next().value!);
};

/** Ryoni Local: one model on this computer. Nothing stands in for it, so a chat meant to stay here never leaves. */
async function serveLocal(body: Record<string, unknown>, signal: AbortSignal): Promise<Served> {
  const started = Date.now(), used = await useLocal(signal).catch((error: Error) => { signal.throwIfAborted(); return error.message || "The model did not load."; });
  // it travels in a header, which holds plain letters only
  const name = typeof used === "string" ? "" : used.name.replace(/[^ -~]/g, "");
  const said = (status: PoolAttempt["status"], error?: string) => [{ provider: thisComputer, model: name, status, ms: Date.now() - started, error }];
  if (typeof used === "string") return { ok: false, attempts: said(503, used), status: 503, error: used };
  const route: Route = { provider: { id: thisComputer, name: "This computer", tier: "free", baseUrl: used.url, models: [] }, model: used.model, key: used.key, local: true };
  const outcome = await attempt(route, body, signal, false).catch(error => { used.done(); throw error; });
  const { reader } = outcome.ok ? outcome : {};
  // the model stays in memory until its last word is out
  if (!reader) used.done();
  else void reader.closed.then(used.done, used.done);
  return outcome.ok ? { ok: true, route: { ...route, model: name }, outcome, attempts: said(200), started }
    : { ok: false, attempts: said(outcome.status, outcome.error), status: typeof outcome.status === "number" ? outcome.status : 502, error: outcome.error };
}

export async function serve(model: PoolModelId, body: Record<string, unknown>, signal: AbortSignal, only?: string[], session?: string): Promise<Served> {
  if (model === "local") return serveLocal(body, signal);
  const tokens = estimateTokens(body);
  const listed = (await routesFor(poolModels[model].tiers)).filter(route => !only?.length || only.includes(route.provider.id));
  const tooled = Array.isArray(body.tools) && body.tools.length > 0, now = Date.now();
  const shy = (route: Route) => tooled && (toolShy.get(restKey(route, false)) ?? 0) > now;
  const preferred: Route[] = [], deferred: Route[] = [], oversized: Route[] = [];
  for (const route of listed) {
    if (!fits(route, tokens)) oversized.push(route);
    else if (shy(route)) deferred.push(route);
    else preferred.push(route);
  }
  const routes = [...preferred, ...deferred, ...oversized];
  const kept = session ? preferred.findIndex(route => restKey(route, false) === sticky.get(session)) : -1;
  if (kept > 0 && !resting(routes[kept])) routes.unshift(...routes.splice(kept, 1));
  const attempts: PoolAttempt[] = [];
  if (!routes.length) return { ok: false, attempts, status: 503, error: "No provider is ready for Ryoni Auto. Add one in Settings › Models." };
  let forced = tooled && !!session && forceTool.delete(session) && body.tool_choice === undefined;
  let last: Extract<Outcome, { ok: false }> | undefined;
  const down = new Set<string>();
  for (const route of routes) {
    // the provider itself failed a moment ago: its other models would too
    if (down.has(route.provider.id)) continue;
    for (const strict of [false, true]) {
      const started = Date.now();
      const outcome = await attempt(route, forced ? { ...body, tool_choice: "required" } : body, signal, strict, session);
      forced = false;
      const ms = Date.now() - started;
      usage(route.provider.id).requests++;
      if (outcome.ok) {
        latency.set(route.provider.id, Math.round((latency.get(route.provider.id) ?? ms) * .6 + ms * .4));
        rests.delete(restKey(route, false)); rests.delete(route.provider.id);
        if (outcome.spent) rests.set(restKey(route, false), { until: outcome.spent.resetAt!, strikes: 0, reason: `No ${outcome.spent.label} left` });
        attempts.push({ provider: route.provider.id, model: route.model, status: outcome.response.status, ms });
        remember(session, route);
        return { ok: true, route, outcome, attempts, started };
      }
      usage(route.provider.id).failures++;
      attempts.push({ provider: route.provider.id, model: route.model, status: outcome.status, ms, error: outcome.error });
      last = outcome;
      // too long a reply asked for: ask again within the route's own limit
      const cap = outcome.status === 400 || outcome.status === 422 ? outputCap(outcome.error) : undefined;
      if (!strict && cap && cap < (Number(body.max_tokens ?? body.max_completion_tokens) || Infinity)) { outCaps.set(restKey(route, false), cap); continue; }
      // a 400 may be a field this provider does not take: try once more with only the basics
      if (!strict && (outcome.status === 400 || outcome.status === 422) && !/context|token|too long|length/i.test(outcome.error)) continue;
      if (outcome.status === 413 || tooLarge.test(outcome.error)) ceilings.set(restKey(route, false), { tokens: Math.floor(tokens * .9), until: Date.now() + 3600_000 });
      else if ((typeof outcome.status !== "number" || ![400, 422].includes(outcome.status)) && strike(route, outcome.status, outcome.headers, outcome.error)) down.add(route.provider.id);
      break;
    }
  }
  flush();
  return { ok: false, attempts, status: typeof last?.status === "number" ? last.status : 502, error: poolFailure(model, attempts) };
}

function record(model: PoolModelId, served: Served, input = 0, output = 0) {
  const s = state(), now = Date.now();
  const entry: PoolLogEntry = { id: randomUUID(), at: now, model, ok: served.ok, attempts: served.attempts,
    ms: served.attempts.reduce((sum, item) => sum + item.ms, 0), ...(served.ok ? { provider: served.route.provider.id, served: served.route.model, input, output } : {}) };
  if (served.ok) {
    const today = usage(served.route.provider.id);
    today.served++; today.input += input; today.output += output;
    if (served.attempts.length > 1) s.totals.rescued++;
    s.totals.requests++; s.totals.input += input; s.totals.output += output;
  }
  s.log = [entry, ...s.log].slice(0, 80);
  flush();
  return entry;
}

// --- the gateway

let server: Server | undefined;
let address: string | undefined;
const defaultPort = Number(process.env.RYONI_POOL_PORT) || 7741;

/** Starts the gateway once and gives its URL. */
export function startPool(): Promise<string> {
  if (address) return Promise.resolve(address);
  return new Promise((resolve, reject) => {
    const next = createServer((request, response) => { void handle(request, response).catch(() => { if (!response.headersSent) send(response, 500, { error: { message: "Ryoni Auto could not answer." } }); else response.end(); }); });
    next.keepAliveTimeout = 30_000;
    const listen = (port: number) => next.listen(port, "127.0.0.1");
    next.on("error", error => (error as NodeJS.ErrnoException).code === "EADDRINUSE" && !next.listening ? listen(0) : reject(error));
    next.on("listening", () => {
      server = next;
      const port = (next.address() as { port: number }).port;
      resolve(address = `http://127.0.0.1:${port}/v1`);
    });
    listen(defaultPort);
    next.unref();
  });
}
export const stopPool = () => { server?.close(); server = undefined; address = undefined; };

function send(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}

const poolModelId = (value: unknown): PoolModelId | undefined => {
  const id = String(value ?? "").replace(/^(ryoni\/|pool\/)/, "").replace(/~.*$/, "");
  return Object.hasOwn(poolModels, id) ? id as PoolModelId : undefined;
};

async function handle(request: IncomingMessage, response: ServerResponse) {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  const token = readPool().token;
  const given = request.headers.authorization?.replace(/^Bearer\s+/i, "") ?? request.headers["x-api-key"];
  if (given !== token) return send(response, 401, { error: { message: "Use the API key shown in Settings › Models under Use it in other tools.", type: "authentication_error" } });
  if (request.method === "GET" && url.pathname === "/v1/models")
    return send(response, 200, { object: "list", data: Object.entries(poolModels).map(([id, item]) => ({ id, object: "model", owned_by: "ryoni", name: item.name })) });
  const anthropic = url.pathname === "/v1/messages" || url.pathname === "/v1/messages/count_tokens";
  if (request.method !== "POST" || (url.pathname !== "/v1/chat/completions" && !anthropic)) return send(response, 404, { error: { message: "Not found." } });
  let body: Record<string, unknown>;
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of request) { size += chunk.length; if (size > 64 * 1024 * 1024) throw new Error(); chunks.push(chunk); }
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch { return send(response, 400, { error: { message: "Send a JSON chat request." } }); }
  if (url.pathname === "/v1/messages/count_tokens") return send(response, 200, { input_tokens: estimateTokens(toOpenAI(body as AnthropicRequest, "")) });
  if (anthropic) return messages(body as AnthropicRequest, response);
  const model = poolModelId(body.model);
  if (!model) return send(response, 404, { error: { message: `Choose ${Object.keys(poolModels).join(", ")}.`, type: "invalid_request_error" } });
  const abort = new AbortController();
  response.on("close", () => { if (!response.writableFinished) abort.abort(); });
  const session = [request.headers["x-session-affinity"], request.headers["x-session-id"]].find(value => typeof value === "string") as string | undefined;
  // Ryoni's own chats name the gateway's share of their chain after a tilde
  const only = /~([a-z0-9._,-]+)$/.exec(String(body.model))?.[1].split(",");
  const served = await serve(model, body, abort.signal, only, session).catch(() => undefined);
  if (!served) return;
  if (!served.ok) { record(model, served); return send(response, served.status, { error: { message: served.error, type: "pool_exhausted" } }); }
  const { outcome } = served;
  // which provider answered and what was skipped, for tools that want to show it
  const told = { "x-ryoni-provider": served.route.provider.id, "x-ryoni-model": served.route.model, "x-ryoni-attempts": String(served.attempts.length) };
  if (!outcome.reader) {
    const text = outcome.text ?? "";
    let used: { prompt_tokens?: number; completion_tokens?: number } | undefined;
    try { used = JSON.parse(text).usage; } catch { /* still pass it on */ }
    record(model, served, used?.prompt_tokens, used?.completion_tokens);
    response.writeHead(200, { "content-type": "application/json", ...told }).end(text);
    return;
  }
  response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive", ...told });
  // an empty first chunk names the route; pi keeps it as the reply's responseModel
  response.write(`data: ${JSON.stringify({ id: "ryoni-route", object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: `pool:${served.route.provider.id}/${served.route.model}`, choices: [] })}\n\n`);
  // the usage chunk comes last; keep the tail of the stream to read it
  const held = outcome.held ?? [];
  let tail = "", index = 0, chunk: Uint8Array | undefined = held[index++];
  const decoder = new TextDecoder();
  try {
    while (chunk) {
      response.write(chunk);
      tail = (tail + decoder.decode(chunk, { stream: true })).slice(-8192);
      if (index < held.length) { chunk = held[index++]; continue; }
      const next = await outcome.reader.read();
      chunk = next.done ? undefined : next.value;
    }
  } catch { /* the provider or the chat went away: end what was sent */ }
  const used = tail.split("\n").map(line => { try { return JSON.parse(line.replace(/^data:\s*/, "")).usage; } catch { return undefined; } }).filter(Boolean).at(-1);
  record(model, served, used?.prompt_tokens, used?.completion_tokens);
  response.end();
}

// Claude Code asks for Claude models by name: those go to Ryoni Free, unless the name is a pool model
async function messages(request: AnthropicRequest, response: ServerResponse) {
  const model = poolModelId(request.model) ?? "free";
  const fail = (status: number, message: string) => send(response, status, { type: "error", error: { type: status === 429 ? "rate_limit_error" : "api_error", message } });
  const abort = new AbortController();
  response.on("close", () => { if (!response.writableFinished) abort.abort(); });
  const served = await serve(model, toOpenAI(request, model), abort.signal, undefined, request.metadata?.user_id).catch(() => undefined);
  if (!served) return;
  if (!served.ok) { record(model, served); return fail(served.status === 429 ? 429 : 529, served.error); }
  const told = { "x-ryoni-provider": served.route.provider.id, "x-ryoni-model": served.route.model, "x-ryoni-attempts": String(served.attempts.length) };
  const { outcome } = served, name = request.model ?? model;
  if (!outcome.reader) {
    const reply = fromOpenAI(JSON.parse(outcome.text ?? "{}"), name);
    record(model, served, reply.usage.input_tokens, reply.usage.output_tokens);
    return void response.writeHead(200, { "content-type": "application/json", ...told }).end(JSON.stringify(reply));
  }
  response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive", ...told });
  const stream = streamToAnthropic(name, (event, data) => response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
  const decoder = new TextDecoder(), held = outcome.held ?? [];
  try {
    for (let index = 0;; index++) {
      const chunk = held[index] ?? await outcome.reader.read().then(next => next.done ? undefined : next.value);
      if (!chunk) break;
      stream.push(decoder.decode(chunk, { stream: true }));
    }
  } catch { /* the provider or the client went away: close what was sent */ }
  const used = stream.end();
  record(model, served, used.input_tokens, used.output_tokens);
  response.end();
}

// --- settings

async function status(): Promise<PoolStatus> {
  const config = readPool(), s = state(), now = Date.now();
  const members = await Promise.all(config.order.filter(id => catalogById.has(id)).map(async (id): Promise<PoolMemberStatus> => {
    const provider = catalogById.get(id)!, member = config.members[id];
    const keyed = provider.ryoni ? !!provider.subscription || !!provider.keyless || !!(await keyOf(provider.ryoni)) : !!member?.key || !!provider.keyless;
    const on = provider.ryoni || provider.keyless ? member?.on === true : member?.on !== false;
    const models = chosenModels(provider, member);
    if (member?.key || (provider.keyless && member?.on)) void refreshModels(id).catch(() => undefined);
    const rest = [rests.get(id), ...models.map(model => rests.get(`${id}/${model}`))].filter(item => item && item.until > now)
      .sort((a, b) => a!.until - b!.until)[0];
    const allResting = (rests.get(id)?.until ?? 0) > now || models.every(model => (rests.get(`${id}/${model}`)?.until ?? 0) > now);
    const day = usage(id);
    return {
      id, on, keyed, models, available: availableModels(provider, member), until: rest?.until, reason: rest?.reason, latency: latency.get(id),
      name: provider.name, tier: provider.tier, direct: isDirect(provider, member), subscription: provider.subscription, gateway: !!provider.baseUrl && !provider.subscription, keyless: provider.keyless,
      state: !keyed ? "no-key" : !on ? "off" : rest?.rejected ? "rejected" : allResting && rest ? "cooling" : "ready",
      today: { requests: day.requests, input: day.input, output: day.output, failures: day.failures, served: day.served },
      left: s.left[id] ?? (provider.daily && keyed ? [{ label: "requests today", remaining: Math.max(0, provider.daily - day.requests), limit: provider.daily }] : undefined),
    };
  }));
  return { url: address, token: config.token, running: !!server, order: config.order, members, log: s.log.slice(0, 40), totals: s.totals };
}

/** OpenRouter keeps a key endpoint that says what is left. */
let askedOpenRouter = 0;
async function refreshOpenRouter(config: Config) {
  const key = config.members["openrouter-free"]?.key;
  if (!key || Date.now() - askedOpenRouter < 60_000) return;
  askedOpenRouter = Date.now();
  const reply = await fetch("https://openrouter.ai/api/v1/key", { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(8000) }).catch(() => undefined);
  const data = await reply?.json().catch(() => undefined) as { data?: { is_free_tier?: boolean; free_model_daily_requests?: { limit?: number; remaining?: number } } } | undefined;
  if (!data?.data) return;
  // the free count resets at midnight UTC
  const reset = new Date(); reset.setUTCHours(24, 0, 0, 0);
  const counted = data.data.free_model_daily_requests, daily = counted?.limit ?? (data.data.is_free_tier === false ? 1000 : 50);
  state().left["openrouter-free"] = [{ label: "free requests today", remaining: counted?.remaining ?? Math.max(0, daily - usage("openrouter-free").requests), limit: daily, resetAt: reset.getTime() }];
}

function save(config: Config) {
  try { writePrivate(file(), config); }
  catch { throw new OmpError("Could not save your model providers. Check file permissions and disk space."); }
}

let changes = 0;
/** Counts member changes, so a chat opened on what the pool offered before opens again. */
export const poolRevision = () => changes;

export async function poolRequest(request: PoolRequest): Promise<PoolReply> {
  const config = readPool();
  if (request.op === "pool-set") {
    const provider = catalogById.get(String(request.provider));
    if (!provider) throw new OmpError("Choose a provider in Settings › Models.");
    if (request.direct === false && (!provider.baseUrl || provider.subscription)) throw new OmpError(`${provider.name} can only be called directly.`);
    const member = config.members[provider.id] ?? { on: !provider.ryoni && !provider.keyless, models: [] };
    if (request.forget) { delete config.members[provider.id]; rests.delete(provider.id); }
    else {
      if (request.key !== undefined) {
        if (provider.ryoni) throw new OmpError(`${provider.name} uses the key saved for Ryoni.`);
        const key = String(request.key).trim();
        if (!/^[!-~]{6,8192}$/.test(key)) throw new OmpError("Enter a valid API key.");
        rememberSecret(key);
        member.key = key; member.on = true;
        for (const id of [...rests.keys()]) if (id === provider.id || id.startsWith(provider.id + "/")) rests.delete(id);
      }
      if (typeof request.on === "boolean") member.on = request.on;
      if (typeof request.direct === "boolean") member.direct = request.direct || undefined;
      if (Array.isArray(request.models)) member.models = request.models.filter(model => typeof model === "string" && /^[^\s\x00-\x1f]{1,240}$/.test(model)).slice(0, 12);
      config.members[provider.id] = member;
    }
    save(config);
    changes++;
    // a new key or a provider just turned on: read what it offers today before the first request
    if (!request.forget && (request.key !== undefined || request.on)) await refreshModels(provider.id, request.key !== undefined).catch(() => undefined);
  } else if (request.op === "pool-order") {
    if (!Array.isArray(request.order)) throw new OmpError("Choose an order.");
    config.order = [...new Set([...request.order.filter(id => catalogById.has(id)), ...config.order])];
    save(config);
  } else if (request.op === "pool-test") {
    const one = request.provider ? catalogById.get(request.provider) : undefined;
    if (one && isDirect(one, config.members[one.id])) {
      const model = chosenModels(one, config.members[one.id])[0], started = Date.now();
      const { headers, ...result } = await testDirect(one.id, model).catch((error: Error): Tested => ({ ok: false, text: error.message || "No reply." }));
      const ms = Date.now() - started;
      noteDirect(one.id, model, result.ok ? 200 : 502, headers, ms, result.ok ? undefined : result.text, { input: 0, output: 0 });
      return { poolTest: { ...result, provider: one.id, model, ms, attempts: [{ provider: one.id, model, status: result.ok ? 200 : 502, ms }] }, pool: await status() };
    }
    const model = request.model ?? (request.provider && catalogById.get(request.provider)?.tier === "paid" ? "paid" : "free");
    const body = { model, stream: false, max_tokens: 400, messages: [{ role: "user", content: "Reply with one short friendly sentence that says you are ready." }] };
    const started = Date.now();
    const served = await serve(model, body, AbortSignal.timeout(90_000), request.provider ? [request.provider] : undefined);
    if (!served.ok) { record(model, served); return { poolTest: { ok: false, ms: Date.now() - started, attempts: served.attempts, text: served.error }, pool: await status() }; }
    const data = (() => { try { return JSON.parse(served.outcome.text ?? ""); } catch { return undefined; } })() as { choices?: { message?: { content?: string; reasoning_content?: string } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } } | undefined;
    record(model, served, data?.usage?.prompt_tokens, data?.usage?.completion_tokens);
    const message = data?.choices?.[0]?.message as { content?: string; reasoning_content?: string; reasoning?: string } | undefined;
    const text = message?.content?.trim() || "(it was still thinking when the test ended)";
    return { poolTest: { ok: true, text, provider: served.route.provider.id, model: served.route.model, ms: Date.now() - started, attempts: served.attempts }, pool: await status() };
  } else await refreshOpenRouter(config).catch(() => undefined);
  await startPool().catch(() => undefined);
  return { pool: await status() };
}

/** Something in the pool could serve, without asking for keys. */
export const poolConfigured = () => Object.entries(readPool().members).some(([id, member]) => member.on && (member.key || catalogById.get(id)?.ryoni || catalogById.get(id)?.keyless) && catalogById.has(id));

/** The providers in the pool that could serve one tier, in its order. */
const laneIds = (tier: PoolTier) => {
  const { order, members } = readPool();
  return order.filter(id => {
    const provider = catalogById.get(id), member = members[id];
    return provider?.tier === tier && member?.on && (member.key || provider.ryoni || provider.keyless);
  });
};
/** Something in the pool could serve Ryoni Paid: a paid member is on, as routesFor(["paid"]) would find it. */
export const paidConfigured = () => laneIds("paid").length > 0;

/** Something in the pool could serve Ryoni Free. The free providers are known without the first read. */
export const freeConfigured = () => laneIds("free").length > 0;

/** The pool's models for pi, when at least one provider can serve them. */
export async function poolModelsFor(): Promise<{ id: PoolModelId; name: string; context: number }[]> {
  const config = readPool(), out: { id: PoolModelId; name: string; context: number }[] = [];
  for (const [id, item] of Object.entries(poolModels) as [PoolModelId, typeof poolModels[PoolModelId]][]) {
    const routes = [...await routesFor(item.tiers, config), ...directRoutes(item.tiers, config)];
    // Auto is the choice Settings saves and the one the welcome page promises, so it stays offered with
    // free providers only: it answers free today and takes a paid key up the moment one is turned on.
    if (!routes.length) continue;
    const contexts = routes.map(route => availableModels(route.provider, config.members[route.provider.id]).find(model => model.id === route.model)?.context ?? 32_768);
    // the median window: a longer chat simply moves to the providers that can hold it
    const sorted = contexts.sort((a, b) => a - b);
    out.push({ id, name: item.name, context: Math.max(32_768, sorted[Math.floor((sorted.length - 1) / 2)]) });
  }
  return out;
}

// --- direct members: Ryoni's own chats call them with each provider's own client

const directRoutes = (tiers: PoolTier[], config: Config): Route[] => config.order.flatMap(id => {
  const provider = catalogById.get(id), member = config.members[id];
  if (!provider || !tiers.includes(provider.tier) || !member?.on || !isDirect(provider, member)) return [];
  return chosenModels(provider, member).map(model => ({ provider, model, key: "" }));
});

export type ChainStep = { kind: "gateway"; only: string[] } | { kind: "direct"; provider: string; model: string; picture?: false };
/** Whether the owner said yes to this provider seeing the screen */
export type Allowed = (provider: string) => boolean;
/** Who could answer on a pool model at one moment: true for a member its own client calls, false for one at the gateway.
 *  Given to poolChain, nobody else is asked, and a member called in the other way since then is left out. */
export type PoolMembers = Record<string, boolean>;
export function poolMembers(model: string): PoolMembers {
  const { members } = readPool(), { tiers } = poolModels[Object.hasOwn(poolModels, model) ? model as PoolModelId : "free"];
  return Object.fromEntries(tiers.flatMap(laneIds).map(id => [id, isDirect(catalogById.get(id)!, members[id])]));
}
/** One rule for the page and the request: the model is known to read pictures */
const readsPictures = (provider: string, model: string) => catalogById.get(provider)?.models.some(row => row.id === model && row.image) === true;
/** The models of one member that may be looked at */
const pictureModels = (member: string, tiers: PoolTier[], config: Config, allowed?: Allowed) => {
  const provider = catalogById.get(member), entry = config.members[member];
  if (!provider || !allowed || !tiers.includes(provider.tier) || entry?.on === false || !allowed(member)) return [];
  return chosenModels(provider, entry).filter(model => readsPictures(member, model));
};

/** The order a Ryoni chat tries its pool: gateway members in runs, direct members one model at a time */
export function poolChain(model: string, began?: PoolMembers, allowed?: Allowed): ChainStep[] {
  const id = Object.hasOwn(poolModels, model) ? model as PoolModelId : "free", config = readPool(), steps: ChainStep[] = [];
  // only Ryoni Paid asks for a yes by name
  const rule = id === "paid" ? allowed : undefined, tiers = poolModels[id].tiers;
  state();
  const routes = directRoutes(tiers, config);
  const direct = new Set(routes.map(route => route.provider.id));
  const seen = new Map<string, string[]>();
  for (const member of config.order) {
    const models = pictureModels(member, tiers, config, rule);
    if (models.length) seen.set(member, models);
  }
  if (!direct.size && !seen.size && !began) return [{ kind: "gateway", only: [] }];
  const now = Date.now(), later: ChainStep[] = [];
  const send = (provider: string, model: string, picture: boolean) => {
    const route = { provider: catalogById.get(provider)!, model, key: "" };
    ((resting(route)?.until ?? 0) > now ? later : steps).push({ kind: "direct", provider, model, ...(picture ? {} : { picture: false }) });
  };
  for (const member of config.order) {
    const provider = catalogById.get(member), entry = config.members[member];
    if (!provider || !tiers.includes(provider.tier) || entry?.on === false) continue;
    if (began && began[member] !== direct.has(member)) continue;
    // a direct member is asked by its own client; only the rest is lifted out of a gateway run
    const promoted = direct.has(member) ? undefined : seen.get(member);
    for (const model of promoted ?? []) send(member, model, true);
    if (!direct.has(member)) {
      if (promoted && !chosenModels(provider, entry).some(model => !promoted.includes(model))) continue;
      // alone in its run the gateway would ask a resting member again at every step
      if (rule && chosenModels(provider, entry).every(model => (resting({ provider, model, key: "" })?.until ?? 0) > now)) { later.push({ kind: "gateway", only: [member] }); continue; }
      const last = steps.at(-1);
      if (last?.kind === "gateway") last.only.push(member); else steps.push({ kind: "gateway", only: [member] });
      continue;
    }
    // a resting direct member waits at the end, like a resting route at the gateway
    for (const route of routes.filter(route => route.provider.id === member)) send(member, route.model, !rule || rule(member) && readsPictures(member, route.model));
  }
  return [...steps, ...later];
}

/** Whether one step of the chain carries a picture */
const carries = (step: ChainStep, sees: (provider: string, model: string) => boolean) =>
  step.kind === "direct" && step.picture !== false && sees(step.provider, step.model);

/** Who a task on this pool model asks, read off the chain that sends */
export function poolReaders(model: PoolModelId, seesPictures: (provider: string, model: string) => boolean, allowed?: Allowed): { name: string; picture: boolean; id?: string; asks?: true }[] {
  const rule = model === "paid" ? allowed : undefined, view = rule ? readsPictures : seesPictures;
  const names = (chain: ChainStep[]) => new Set(chain.filter(step => carries(step, view)).flatMap(step => step.kind === "direct" ? [step.provider] : []));
  const asked = names(poolChain(model, undefined, rule));
  // what a yes would open
  const once = rule ? names(poolChain(model, undefined, () => true)) : asked;
  const ids = new Set(poolModels[model].tiers.flatMap(laneIds));
  return readPool().order.filter(id => ids.has(id)).map(id => ({
    ...(rule ? { id: `pool.${id}` } : {}), name: catalogById.get(id)!.name, picture: once.has(id),
    ...(once.has(id) && !asked.has(id) ? { asks: true as const } : {}),
  }));
}

type Tested = { ok: boolean; text: string; headers?: Headers };
let testDirect: (provider: string, model: string) => Promise<Tested> = async () => ({ ok: false, text: "Not ready yet." });
export const setDirectTester = (test: typeof testDirect) => { testDirect = test; };

/** What one direct attempt did: rests, today's counts, what is left, the log. */
export function noteDirect(provider: string, model: string, status: PoolAttempt["status"], headers: Headers | undefined, ms: number, error?: string, used?: { input: number; output: number }) {
  const entry = catalogById.get(provider);
  if (!entry) return;
  const route: Route = { provider: entry, model, key: "" };
  const day = usage(provider);
  day.requests++;
  if (headers) { const left = leftFromHeaders(headers); if (left.length) state().left[provider] = left; }
  if (error === undefined) {
    latency.set(provider, Math.round((latency.get(provider) ?? ms) * .6 + ms * .4));
    rests.delete(restKey(route, false)); rests.delete(provider);
    if (used) { day.served++; day.input += used.input; day.output += used.output; }
  } else { day.failures++; strike(route, status, headers, error); }
  flush();
  return { provider, model, status, ms, ...(error ? { error } : {}) } satisfies PoolAttempt;
}

/** A chat's pool request that ended in this process, logged beside the gateway's. */
export function logDirect(model: PoolModelId, attempts: PoolAttempt[], ok: boolean, input = 0, output = 0) {
  const s = state(), served = ok ? attempts.at(-1) : undefined;
  s.log = [{ id: randomUUID(), at: Date.now(), model, ok, attempts, ms: attempts.reduce((sum, item) => sum + item.ms, 0),
    ...(served ? { provider: served.provider, served: served.model, input, output } : {}) }, ...s.log].slice(0, 80);
  if (ok) { s.totals.requests++; s.totals.input += input; s.totals.output += output; if (attempts.length > 1) s.totals.rescued++; }
  flush();
}
