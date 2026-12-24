import { constants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { ChatUsage, UsageOverview, UsageTotals } from "../../../../../desktop/src/usage-api";
import { ompSessionRoots } from "../../../chat/saved-chats";
import { readOmpUsageIndex } from "./index-file";
import { engineHome } from "../../../paths";

const day = 86_400_000;
const days = 30;
const maxFiles = 600;
const fileBudget = 16 * 1024 * 1024;
const scanBudget = 120 * 1024 * 1024;
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" ? value as Record<string, unknown> : {};
const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
const date = (timestamp: number) => new Date(timestamp).toISOString().slice(0, 10);
const zero = (): UsageTotals => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, tokens: 0, cost: 0, calls: 0 });

interface UsageEntry { key: string; indexKey?: string; at: number; provider: string; totals: UsageTotals }
interface Ledger { sessionId?: string; entries: UsageEntry[]; beforeCompaction?: number; limited?: boolean }
const ledgers = new Map<string, { stamp: string; value: Promise<Ledger> }>();
let overview: { result: Promise<UsageOverview>; until: number } | undefined;

function add(totals: UsageTotals, usage: UsageTotals) {
  for (const key of Object.keys(totals) as (keyof UsageTotals)[]) totals[key] += usage[key];
}

export function usageFields(raw: unknown, calls = 0): UsageTotals {
  const value = record(raw);
  const input = number(value.input) ?? 0, output = number(value.output) ?? 0;
  const cacheRead = number(value.cacheRead) ?? 0, cacheWrite = number(value.cacheWrite) ?? 0;
  const orchestration = record(value.orchestration);
  const extra = (number(orchestration.input) ?? 0) + (number(orchestration.output) ?? 0) + (number(orchestration.cacheRead) ?? 0);
  const tokens = number(value.totalTokens ?? value.total) ?? input + output + cacheRead + cacheWrite + extra;
  return { input, output, cacheRead, cacheWrite, tokens, cost: number(record(value.cost).total ?? value.cost) ?? 0, calls };
}

async function inspect(path: string, size: number, budget: number): Promise<Ledger> {
  const start = Math.max(0, size - budget);
  const result: Ledger = { entries: [], limited: start > 0 || undefined };
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  const stream = handle.createReadStream({ start, end: size - 1, autoClose: false });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  let first = start > 0;
  let inheritedEnd: string | undefined;
  let billableFrom = 0;
  const seen = new Set<string>();
  const shelf: UsageEntry[] = [];
  try {
    for await (const line of lines) {
      if (first) { first = false; continue; }
      if (line.length > fileBudget) { result.limited = true; continue; }
      if (!/^\{\s*"type"\s*:\s*"(?:session|message|model_usage|compaction|custom)"/.test(line)) continue;
      let item: Record<string, unknown>;
      try { item = record(JSON.parse(line)); } catch { result.limited = true; continue; }
      if (item.type === "session") {
        if (typeof item.id === "string") result.sessionId = item.id;
        if (typeof item.inheritedThroughEntryId === "string") inheritedEnd = item.inheritedThroughEntryId;
        continue;
      }
      const inheritedBoundary = inheritedEnd !== undefined && item.id === inheritedEnd;
      if (inheritedBoundary) billableFrom = shelf.length;
      if (item.type === "compaction") {
        result.beforeCompaction = number(item.tokensBefore) ?? result.beforeCompaction;
        continue;
      }
      // A tan/reset fork records where inherited bills end. Normal fork copies keep their original call identifiers.
      if (item.type === "custom" && item.customType === "tan-fork-boundary") { billableFrom = shelf.length; continue; }
      const message = item.type === "model_usage" ? item : record(item.message);
      if ((item.type !== "model_usage" && message.role !== "assistant") || typeof message.usage !== "object" || !message.usage) continue;
      const provider = message.provider;
      if (typeof provider !== "string" || !/^[a-z0-9][a-z0-9_.-]{0,80}$/i.test(provider)) continue;
      const at = number(message.timestamp) ?? number(item.timestamp) ?? (typeof item.timestamp === "string" ? Date.parse(item.timestamp) : 0);
      if (!Number.isFinite(at) || at <= 0) continue;
      const totals = usageFields(message.usage, 1);
      if (!totals.tokens && !totals.cost && !record(message.usage).tokensMissing) continue;
      const model = typeof message.model === "string" ? message.model : "";
      const identifier = typeof message.responseId === "string" && message.responseId ? `response:${message.responseId}`
        : typeof item.id === "string" && item.id ? `entry:${item.id}:${at}` : undefined;
      if (!identifier) continue;
      const key = `${provider}/${model}/${identifier}`;
      if (seen.has(key)) continue;
      seen.add(key);
      shelf.push({ key, indexKey: typeof item.id === "string" ? `${provider}/${item.id}/${at}` : undefined, at, provider, totals });
      if (inheritedBoundary) billableFrom = shelf.length;
    }
    result.entries = shelf.slice(billableFrom);
    return result;
  } finally { lines.close(); stream.destroy(); await handle.close(); }
}

async function ledger(path: string, budget = fileBudget) {
  const metadata = await lstat(path).catch(() => undefined);
  if (!metadata?.isFile() || !metadata.size) return undefined;
  const stamp = `${metadata.ino}:${metadata.size}:${metadata.mtimeMs}:${budget}`;
  const previous = ledgers.get(path);
  if (previous?.stamp === stamp) return previous.value;
  const value = inspect(path, metadata.size, budget).catch((): Ledger => ({ entries: [], limited: true }));
  if (ledgers.size >= 320) ledgers.delete(ledgers.keys().next().value!);
  ledgers.set(path, { stamp, value });
  return value;
}

export async function savedChatUsage(path: string): Promise<ChatUsage | undefined> {
  const history = await ledger(path);
  if (!history || history.limited) return;
  const totals = zero();
  for (const item of history.entries) add(totals, item.totals);
  return { totals, beforeCompaction: history.beforeCompaction };
}

export function nativeChatUsage(stats: unknown, saved?: ChatUsage, previous?: ChatUsage): ChatUsage | undefined {
  const row = record(stats), tokens = record(row.tokens), context = record(row.contextUsage);
  if (!Object.keys(tokens).length) return saved ?? previous;
  const calls = Math.max(saved?.totals.calls ?? 0, number(row.assistantMessages) ?? 0);
  const live = usageFields({ ...tokens, cost: row.cost }, calls);
  const totals = saved && saved.totals.tokens >= live.tokens && saved.totals.cost >= live.cost ? saved.totals : live;
  return {
    totals,
    contextTokens: number(context.tokens) ?? previous?.contextTokens,
    contextLimit: number(context.contextWindow) ?? previous?.contextLimit,
    beforeCompaction: saved?.beforeCompaction ?? previous?.beforeCompaction,
  };
}

async function discoverUsageFiles(roots: string[], firstDay: number, offsets: Record<string, [number, number]>) {
  const queue = [...new Set(roots)].map(path => ({ path, level: 0 }));
  const candidates: { path: string; size: number; updated: number; indexedBytes: number }[] = [];
  let limited = false;
  for (let processed = 0; queue.length && processed < 1600; processed++) {
    const { path, level } = queue.shift()!;
    const entries = await readdir(path, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const file = join(path, entry.name);
      if (entry.isDirectory() && level < 5) queue.push({ path: file, level: level + 1 });
      if (entry.isFile() && entry.name.endsWith(".jsonl")) {
        const stat = await lstat(file).catch(() => undefined);
        if (stat?.isFile() && stat.mtimeMs >= firstDay) {
          const [offset = 0, modified = 0] = offsets[file] ?? [];
          if (offset === stat.size && Math.abs(stat.mtimeMs - modified) < 1_000) continue;
          const indexedBytes = offset > 0 && offset < stat.size && stat.mtimeMs >= modified ? offset : 0;
          candidates.push({ path: file, size: stat.size, updated: stat.mtimeMs, indexedBytes });
        }
      }
    }
  }
  if (queue.length || candidates.length > maxFiles) limited = true;
  return { candidates: candidates.sort((a, b) => b.updated - a.updated).slice(0, maxFiles), limited };
}

async function computeOverview(): Promise<UsageOverview> {
  const now = Date.now(), today = Math.floor(now / day) * day;
  const firstDay = today - (days - 1) * day;
  const roots = (await ompSessionRoots().catch(() => []));
  const index = await readOmpUsageIndex(roots, firstDay, now);
  const found = await discoverUsageFiles([...roots, join(engineHome, "bots"), join(engineHome, "bot-sessions"), join(engineHome, "learning")], firstDay, index?.offsets ?? {});
  const daily = new Map(Array.from({ length: days }, (_, index) => {
    const key = date(firstDay + index * day);
    return [key, { date: key, tokens: 0, cost: 0 }];
  }));
  const totals = zero(), providers = new Map<string, UsageTotals>(), calls = new Set<string>(), sessions = new Set(index?.sessions);
  const indexed = new Set(index?.entries);
  function accumulate(provider: string, usage: UsageTotals, bucket: { tokens: number; cost: number }) {
    bucket.tokens += usage.tokens;
    bucket.cost += usage.cost;
    add(totals, usage);
    const aggregate = providers.get(provider) ?? zero();
    add(aggregate, usage);
    providers.set(provider, aggregate);
  }
  for (const group of index?.groups ?? []) {
    const bucket = daily.get(group.date);
    if (bucket) accumulate(group.provider, group, bucket);
  }
  let limited = !roots.length || found.limited;
  let budget = scanBudget;
  for (const file of found.candidates) {
    if (!budget) { limited = true; break; }
    const needed = file.size - file.indexedBytes + (file.indexedBytes ? 1 : 0);
    const allowance = Math.min(fileBudget, budget, needed);
    budget -= allowance;
    const data = await ledger(file.path, allowance);
    if (!data) continue;
    limited ||= needed > allowance || (!file.indexedBytes && data.limited === true);
    for (const item of data.entries) {
      if (item.at < firstDay || item.at > now || calls.has(item.key) || (item.indexKey && indexed.has(item.indexKey))) continue;
      const bucket = daily.get(date(item.at));
      if (!bucket) continue;
      calls.add(item.key);
      if (!sessions.has(file.path)) sessions.add(data.sessionId ?? file.path);
      accumulate(item.provider, item.totals, bucket);
    }
  }
  return { days, conversations: sessions.size, totals, daily: [...daily.values()], limited: limited || undefined,
    providers: [...providers].map(([provider, totals]) => ({ provider, totals })).sort((a, b) => b.totals.cost - a.totals.cost || b.totals.tokens - a.totals.tokens) };
}

export function ompUsageOverview() {
  if (!overview || Date.now() >= overview.until) {
    const result = computeOverview().catch(error => { if (overview?.result === result) overview = undefined; throw error; });
    overview = { result, until: Date.now() + 20_000 };
  }
  return overview.result;
}
