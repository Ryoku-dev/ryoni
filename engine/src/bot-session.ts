import { createHash } from "node:crypto";
import { installHostTools, type HostTool } from "./chat/host-tools";
import type { openBotChat } from "./harness/open-bot";
import { OmpError, type OmpClient } from "./harness/omp/client";

type Client = { client: OmpClient; other?: Awaited<ReturnType<typeof openBotChat>>; owner?: { text: string } };
type Warm = Client & {
  id: string; key: string; session?: Awaited<ReturnType<typeof openBotChat>>;
  current: Map<string, HostTool>; disposeHost?: () => void; hostRevision: string; signal?: AbortSignal;
  touched: number; turns: number; busy: boolean; closing?: Promise<void>;
};
const clients = new Map<string, Warm>();
const maxWarm = 3;
let reaper: ReturnType<typeof setInterval> | undefined;
let opens = 0;

export async function acquireBotClient(id: string, config: object, keep: boolean, open: () => Promise<Client>) {
  const key = createHash("sha256").update(JSON.stringify(config)).digest("hex");
  const previous = clients.get(id);
  if (previous) {
    if (previous.busy) throw new OmpError("Wait for the bot's current turn to finish.");
    if (keep && previous.key === key) { previous.busy = true; return previous; }
    await closeBotClient(previous);
  }
  const connected = await open();
  opens++;
  const warm: Warm = { ...connected, id, key, current: new Map(), hostRevision: "[]", touched: Date.now(), turns: 0, busy: true };
  void warm.client.closed.then(() => remove(warm));
  if (keep && clients.size >= maxWarm) {
    const idle = [...clients.values()].filter(entry => !entry.busy).sort((a, b) => a.touched - b.touched)[0];
    if (idle) void closeBotClient(idle);
  }
  if (keep && clients.size < maxWarm) clients.set(id, warm);
  return warm;
}

/** The client of a conversation whose bot is answering right now. */
export const runningBotClient = (id: string) => { const warm = clients.get(id); return warm?.busy ? warm.client : undefined; };

export async function syncBotHostTools(warm: Warm, tools: HostTool[], signal: AbortSignal) {
  warm.current = new Map(tools.map(tool => [tool.name, tool]));
  warm.signal = signal;
  const schemas = tools.map(({ run: _run, ...schema }) => schema);
  const revision = JSON.stringify(schemas);
  if (warm.hostRevision === revision) return;
  // The harness sees stable schemas. Each call still uses the current turn's
  // permissions, approval and cancellation callbacks, never last turn's.
  const proxies = schemas.map(schema => ({ ...schema, run(input: Record<string, unknown>, call: AbortSignal) {
    const current = warm.current.get(schema.name);
    if (!current || !warm.signal) throw new OmpError("This tool is unavailable in this turn.");
    const signal = AbortSignal.any([call, warm.signal]);
    signal.throwIfAborted();
    return current.run(input, signal);
  } }));
  const dispose = await installHostTools(warm.client, proxies);
  warm.disposeHost?.();
  warm.disposeHost = dispose;
  warm.hostRevision = revision;
}

function remove(warm: Warm) {
  if (clients.get(warm.id) === warm) clients.delete(warm.id);
  warm.current.clear();
  warm.disposeHost?.();
  warm.disposeHost = undefined;
}

export function closeBotClient(warm: Warm) {
  remove(warm);
  return warm.closing ??= warm.client.close().catch(() => undefined);
}

export function releaseBotClient(warm: Warm) {
  warm.current.clear();
  warm.signal = undefined;
  warm.touched = Date.now();
  warm.turns++;
  warm.busy = false;
  if (clients.get(warm.id) !== warm) return closeBotClient(warm);
}

export function watchBotClients(exists: (id: string) => boolean) {
  reaper ??= setInterval(() => {
    for (const warm of clients.values())
      if (!warm.busy && (Date.now() - warm.touched >= 10 * 60_000 || !exists(warm.id))) void closeBotClient(warm);
  }, 30_000).unref();
}

export function stopBotClients() {
  clearInterval(reaper);
  reaper = undefined;
  return Promise.all([...clients.values()].map(closeBotClient));
}

export function botClientStats() { return { opens, warm: clients.size }; }
