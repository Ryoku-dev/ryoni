// What a Ryoku desktop adds to Oni Vision: `ryoku agent mcp`, kept warm between
// tasks, for its operations. Nothing outside this folder knows them.
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { statSync } from "node:fs";
import { delimiter, join } from "node:path";
import type { McpClient } from "@earendil-works/pi-mcp";
import { sdkModule } from "../../harness/ryoni/sdk";
import { HandsHeld, type HandStatus, type HandTool } from "../../computer-steps";

// Which ryoku binary is on PATH, and when it was written. A desktop update
// replaces it, and a server opened before kept running the old code.
export function ryokuStamp(): string {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    try { return `${join(dir, "ryoku")} ${statSync(join(dir, "ryoku")).mtimeMs}`; } catch { /* next */ }
  }
  return "";
}

const guide = `This is a Ryoku desktop. Its own operations change the desktop itself, are faster than clicking and need no window: search finds them (volume, brightness, dark mode, workspaces, windows, installing from Ryostore, virtual machines, what slows the computer down), run runs one with the exact ID and arguments. music.play "song or artist" plays music in Ryotunes when no open window is meant.`;

// Ryoku's own operations. Its screen, mouse and keyboard are not used: Oni Vision has hands of its own.
const extras = new Set(["search", "run", "run_confirmed"]);

// Ryoku logs each Jev call's tokens; count the ones this task made
export async function jevSince(began: number) {
  const runtime = process.env.XDG_RUNTIME_DIR;
  const lines = runtime ? await readFile(join(runtime, "ryoku-agent", "jev-usage.jsonl"), "utf8").catch(() => "") : "";
  const rows = lines.split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(row => row.at * 1000 >= began - 1000);
  return { calls: rows.length, inputTokens: rows.reduce((sum, row) => sum + (row.input_tokens ?? 0), 0) };
}

type Content = { type: string; text?: string; data?: string; mimeType?: string }[];

// The desktop takes an operation name case-insensitively and splits it on spaces, so every spelling
// it would answer to is read the same way here.
const looksFor = (operation: unknown) => String(operation ?? "").toLowerCase().replace(/[^a-z]/g, "") === "uilocate";

// Answering it sends a picture of the screen to a model, and Oni Vision finds things on its own, so
// no model of Ryoni is offered the operation or allowed to run it.
export const hideLookups = <T extends { id?: unknown }>(rows: T[]): T[] => rows.filter(row => !looksFor(row?.id));

/** The same operation, out of the desktop's own answers: a row of a search, or a sentence of its guide. */
export function withoutLookups(text: string): string {
  let found: { operations?: { id?: unknown }[] };
  try { found = JSON.parse(text); } catch { return text.split(/(?<=[.!?])(?=\s)/).filter(sentence => !/ui\.locate/i.test(sentence)).join(""); }
  if (!Array.isArray(found?.operations)) return text;
  const shown = hideLookups(found.operations);
  return shown.length === found.operations.length ? text : JSON.stringify({ ...found, operations: shown });
}

// An operation is another way to do what a click or a key does, so what is the owner's to press is not run here either.
export function ownersOwn(params: { operation?: unknown; args?: unknown }): string | undefined {
  const operation = String(params?.operation ?? ""), [first] = Array.isArray(params?.args) ? params.args.map(String) : [];
  if (looksFor(operation)) return "Finding something by how it looks would send a picture of the screen to another model. Use Oni Vision for that.";
  if (operation === "terminal.type") return "Bring that terminal to the front with a window line and use type and key there: only then is what it runs checked.";
  if (operation === "store.remove" || operation === "manager.app" && first === "remove") return "Removing something is the owner's to do. Open it in Ryostore or RyoManager, then write the click on its Remove button: they are shown what to press.";
  return undefined;
}

let client: Promise<McpClient> | undefined;
let opened = "";
// the promise is kept, not the client: two calls at once must share one server
function open(): Promise<McpClient> {
  if (client && ryokuStamp() === opened) return client;
  void client?.then(old => old.close()).catch(() => undefined);
  opened = ryokuStamp();
  const mine: Promise<McpClient> = (async () => {
    const { McpClient, StdioTransport } = await sdkModule("pi-mcp");
    const next = new McpClient({ name: "ryoni-computer", version: "1.0.0" });
    await next.connect(new StdioTransport({ command: "ryoku", args: ["agent", "mcp"] }));
    next.onClose?.(() => { if (client === mine) client = undefined; });
    return next;
  })();
  mine.catch(() => { if (client === mine) client = undefined; });
  return client = mine;
}

// The search answer is the desktop's own JSON: what it found, less the operation no model is offered.
const offered = (name: string, content: Content): Content =>
  name === "search" ? content.map(row => row.text ? { ...row, text: withoutLookups(row.text) } : row) : content;

async function call(name: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<Content> {
  const { toLlmContent } = await sdkModule("pi-mcp");
  const result = await (await open()).callTool(name, params, { signal, timeoutMs: 15 * 60_000 });
  const content = toLlmContent(result) as Content;
  if (!result.isError) return content;
  const message = content.map(c => c.text ?? "").join(" ") || `${name} failed`;
  if (/owner is using the mouse or keyboard/i.test(message)) throw new HandsHeld("busy", message);
  if (/owner stopped computer use/i.test(message)) throw new HandsHeld("stopped", message);
  throw new Error(message);
}

/** What Ryoku adds to Oni Vision: its operations, and its pill where Oni cannot be drawn. */
export const ryokuComputer = {
  guide,
  tools: async () => (await (await open()).listTools()).filter(tool => extras.has(tool.name)).map((tool): HandTool => ({
    name: tool.name, label: tool.title ?? tool.name, description: tool.description ?? tool.name,
    parameters: { ...tool.inputSchema, type: "object", properties: tool.inputSchema.properties ?? {} } as any,
    execute: async (_id, params: any, signal) => ({ content: offered(tool.name, await call(tool.name, params, signal)) as any, details: undefined }),
    ...(/^run/.test(tool.name) ? { refuses: ownersOwn } : {}),
    ...(tool.name === "run_confirmed" ? { asks: (params: any) => `Run ${[params?.operation, ...(params?.args ?? [])].join(" ").slice(0, 400)}?` } : {}),
  })),
  status: ({ pill, title, detail, say, approve, hand }: HandStatus) => presence.status(JSON.stringify({ state: pill, title, detail, say, approve, hand })),
  spent: jevSince,
};

export const presence = {
  // waited for: two at once can arrive the wrong way round, and the pill then hides a question
  status: (json: string) => new Promise<void>(done => { execFile("ryoku-shell", ["ipc", "call", "agentpresence", "status", json], { timeout: 1000 }, () => done()); }),
};
