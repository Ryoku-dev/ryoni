// The hands on any Linux desktop: `oni-vision hands` (vision/hands), kept warm
// between tasks, and what the desktop itself adds.
import { execFile } from "node:child_process";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { rmSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { McpClient } from "@earendil-works/pi-mcp";
import type { VisionCheck } from "../../../desktop/src/vision-api";
import { desktop } from "../desktop";
import { sdkModule } from "../harness/ryoni/sdk";
import { HandsHeld, NeedsMouse, type ComputerHands, type Control, type HandSetup, type HandTool, type Look, type Step } from "../computer-steps";
import { showStatus, visionProgram } from "./overlay";

type Content = { type: string; text?: string; data?: string; mimeType?: string }[];

const drawing = `annotate draws on the screen over every window, to show or explain something. It belongs to no app: never click a drawing, and never use it to draw inside an app.`;
const copying = `clipboard puts a long text or a picture on the clipboard to paste with ctrl+v. save_screenshot keeps a picture of the screen or part of it as a file.`;
const own = new Set(["annotate", "clipboard", "save_screenshot"]);

const missing = "Oni Vision’s program is missing from this Ryoni. Update or reinstall Ryoni.";
let kept: { client: Promise<McpClient>; setup: string } | undefined;
let setup: HandSetup = { mode: "drive" };

function connect() {
  if (kept) return kept.client;
  const mine = { setup: "", client: undefined as unknown as Promise<McpClient> };
  mine.client = (async () => {
    const { McpClient, StdioTransport } = await sdkModule("pi-mcp");
    const next = new McpClient({ name: "ryoni-computer", version: "1.0.0" });
    await next.connect(new StdioTransport({ command: visionProgram(), args: ["hands"] })).catch((error: unknown) => {
      throw new Error(/ENOENT/.test(String(error)) ? missing : `Oni’s hands did not start: ${(error as Error)?.message ?? error}`);
    });
    next.onClose?.(() => { if (kept === mine) kept = undefined; });
    return next;
  })();
  mine.client.catch(() => { if (kept === mine) kept = undefined; });
  kept = mine;
  return mine.client;
}

async function call(name: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<Content> {
  const client = await connect(), wanted = JSON.stringify(setup);
  // a program that was started again knows nothing of the task
  if (kept && kept.setup !== wanted && name !== "configure") {
    await call("configure", { ...setup });
    if (kept) kept.setup = wanted;
  }
  const { toLlmContent } = await sdkModule("pi-mcp");
  const result = await client.callTool(name, params, { signal, timeoutMs: 150_000 });
  const content = toLlmContent(result) as Content;
  if (!result.isError) return content;
  const message = content.map(c => c.text ?? "").join(" ") || `${name} failed`;
  const reason = (result as { structuredContent?: { reason?: string } }).structuredContent?.reason;
  if (reason === "busy" || reason === "stopped") throw new HandsHeld(reason, message);
  if (reason === "needs-mouse") throw new NeedsMouse(message);
  throw new Error(message);
}

const words = async (name: string, params: Record<string, unknown>, signal?: AbortSignal) =>
  (await call(name, params, signal)).map(c => c.text ?? "").join(" ").trim();
const ref = (target: Extract<Step, { do: "click" }>["target"]) => "ref" in target ? target.ref : undefined;

// neither needs a task, so neither wakes the hands
function told<T>(what: string): Promise<T> {
  return new Promise((resolve, reject) => execFile(visionProgram(), [what], { timeout: 20_000, maxBuffer: 4 << 20 }, (error, out) => {
    try { resolve(JSON.parse(out)); }
    catch { reject(new Error((error as NodeJS.ErrnoException | null)?.code === "ENOENT" ? missing : "Oni could not look at this desktop.")); }
  }));
}
// what the desktop program answers, with each reason shaped like the line it shows on
export const visionCheck = async (): Promise<VisionCheck> => {
  const check = await told<VisionCheck>("check");
  // a compositor or a Go error says it in lower case, and Settings shows it by itself
  return { ...check, parts: check.parts?.map(part => part.why ? { ...part, why: part.why.replace(/^\p{Ll}/u, one => one.toUpperCase()) } : part) };
};
export const visionApps = () => told<{ id: string; name: string }[]>("apps");

/** The program can have been replaced by an update: the next call starts the new one. */
export function closeHands() {
  const old = kept;
  kept = undefined;
  void old?.client.then(client => client.close()).catch(() => undefined);
}

export const visionHands: ComputerHands = {
  begin(next) { setup = next; },
  async guide() {
    const name = process.env.XDG_CURRENT_DESKTOP?.replace(/[^\w:. -]/g, "").slice(0, 40), extra = setup.private ? undefined : await desktop();
    return [extra ? "" : `This is a Linux desktop${name ? ` (${name})` : ""}.`, extra ? extra.computer.guide : "", drawing, setup.mode === "guide" ? "" : copying,
      setup.private ? `The owner chose one app for you: ${setup.private}. Only it is shown to you, and nothing you do reaches another. If it is not open yet, open it.` : ""].filter(Boolean).join("\n");
  },
  async look({ zoom, ...options }, signal) {
    const content = await call("look", options, signal);
    const look = JSON.parse(content.find(c => c.type === "text")!.text!) as Look;
    const picture = zoom ? (await call("zoom", { region: zoom }, signal)).find(c => c.type === "image") : content.find(c => c.type === "image");
    return { ...look, picture: picture && { data: picture.data!, mimeType: picture.mimeType! } };
  },
  async act(step, signal) {
    switch (step.do) {
      case "click": {
        const { target } = step;
        if ("at" in target) return words("click", { x: target.at[0], y: target.at[1], button: step.button ?? "left", count: step.count ?? 1 }, signal);
        return words("ui_act", { ref: ref(target), do: "click", ...(step.button || step.count ? { button: step.button ?? "left", count: step.count ?? 1 } : {}) }, signal);
      }
      case "hover": return "at" in step.target ? words("move", { x: step.target.at[0], y: step.target.at[1] }, signal) : words("ui_act", { ref: ref(step.target), do: "hover" }, signal);
      case "focus": return "at" in step.target ? words("click", { x: step.target.at[0], y: step.target.at[1] }, signal) : words("ui_act", { ref: ref(step.target), do: "focus" }, signal);
      case "set": return words("ui_act", { ref: ref(step.target), do: "set", value: step.text }, signal);
      case "type": return words("type", { text: step.text }, signal);
      case "key": return words("key", { keys: step.keys, repeat: step.repeat ?? 1 }, signal);
      case "scroll": return words("scroll", { ...(step.at ? { x: step.at[0], y: step.at[1] } : {}), direction: step.direction, amount: step.amount }, signal);
      case "drag": return words("drag", { path: step.path }, signal);
      case "wait": return words("wait", { seconds: step.seconds }, signal);
      case "window": return words("focus", { id: step.id }, signal);
      case "open": {
        if (/^(https?:\/\/|mailto:|file:\/\/|~\/)/i.test(step.what) || isAbsolute(step.what)) return words("open", { target: step.what }, signal);
        if (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(step.what)) return words("open", { target: `https://${step.what}` }, signal);
        // "open firefox https://example.org": the address is what matters, and the owner's browser takes it
        const address = /\s(https?:\/\/\S+)$/i.exec(step.what)?.[1];
        if (address) return words("open", { target: address }, signal);
        const wanted = step.what.toLowerCase(), apps = await visionApps();
        const named = (test: (name: string) => boolean) => apps.find(a => test((a.name ?? "").toLowerCase()) || test(a.id.toLowerCase().replace(/\.desktop$/, "")));
        const app = named(name => name === wanted) ?? named(name => name.split(/[\s.-]+/).includes(wanted)) ?? named(name => name.startsWith(wanted));
        if (!app) throw new Error(`No installed app is called ${step.what}.`);
        await call("launch", { id: app.id }, signal);
        return `opened ${app.name ?? app.id}`;
      }
    }
  },
  words: async signal => JSON.parse(await words("words", {}, signal)) as Control[],
  async tools() {
    const { mode, draw } = setup;
    const listed = (await (await connect()).listTools()).filter(tool => own.has(tool.name)
      && (tool.name === "annotate" ? mode === "guide" || draw !== false && mode !== "dry" : mode !== "dry" && mode !== "guide"));
    const mine = listed.map((tool): HandTool => ({
      name: tool.name, label: tool.title ?? tool.name, description: tool.description ?? tool.name,
      parameters: { ...tool.inputSchema, type: "object", properties: tool.inputSchema.properties ?? {} } as any,
      execute: async (_id, params: any, signal) => ({ content: await call(tool.name, params, signal) as any, details: undefined }),
    }));
    // a desktop's own operations reach every app, so one that was chosen alone does without them
    if (setup.private || mode === "guide") return mine;
    const extra = await (await desktop())?.computer.tools().catch(() => [] as HandTool[]) ?? [];
    return [...mine, ...mode === "dry" ? extra.filter(tool => tool.name === "search") : extra];
  },
  async status(shown) {
    // the oni on the screen; a desktop with a status line of its own takes over where it cannot be drawn
    if (!await showStatus(shown)) await (await desktop())?.computer.status(shown);
    const runtime = process.env.XDG_RUNTIME_DIR;
    if (!runtime) return;
    // the hands, and on Ryoku the voice, read what the task waits for
    const path = join(runtime, "ryoku-agent", "task.json"), temp = `${path}.${process.pid}.tmp`;
    await mkdir(join(runtime, "ryoku-agent"), { recursive: true, mode: 0o700 });
    await writeFile(temp, JSON.stringify({ id: shown.id, state: shown.state, goal: shown.goal, title: shown.title, updated: shown.updated, question: shown.approve ? shown.detail : undefined }), { mode: 0o600 });
    await rename(temp, path);
  },
  point: async target => "ref" in target ? call("ui_act", { ref: target.ref, do: "show" })
    : "at" in target ? call("point", { x: target.at[0], y: target.at[1], label: target.label ?? "" }) : undefined,
  spent: async since => (await desktop())?.computer.spent(since) ?? { calls: 0, inputTokens: 0 },
  resume(made) {
    if (!process.env.XDG_RUNTIME_DIR) return;
    const path = join(process.env.XDG_RUNTIME_DIR, "ryoku-agent", "stopped");
    const at = made && statSync(path, { throwIfNoEntry: false })?.mtimeMs;
    // a file's time runs up to a kernel tick behind the clock, and counts parts of a millisecond
    if (!made || at !== undefined && at >= made.from - 10 && Math.floor(at) <= made.to) rmSync(path, { force: true });
  },
};
