// The hands on a Ryoku desktop: `ryoku agent mcp`, kept warm between tasks, and
// the shell's own pointer and pill. Nothing outside this folder knows them.
import { execFile } from "node:child_process";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { rmSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import type { McpClient } from "@earendil-works/pi-mcp";
import { sdkModule } from "../../harness/ryoni/sdk";
import { HandsHeld, type ComputerHands, type Control, type HandTool, type Look, type Step } from "../../computer-steps";

// Which ryoku binary is on PATH, and when it was written. A desktop update
// replaces it, and a server opened before kept running the old code.
export function ryokuStamp(): string {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    try { return `${join(dir, "ryoku")} ${statSync(join(dir, "ryoku")).mtimeMs}`; } catch { /* next */ }
  }
  return "";
}

const guide = `This is a Ryoku desktop. Its own operations change the desktop itself, are faster than clicking and need no window: search finds them (volume, brightness, dark mode, workspaces, windows, installing from Ryostore, virtual machines, what slows the computer down), run runs one with the exact ID and arguments. music.play "song or artist" plays music in Ryotunes when no open window is meant.
annotate draws on the screen over every window, to show or explain something. It belongs to no app: never click a drawing, and never use it to draw inside an app. clipboard puts a long text or a picture on the clipboard to paste with ctrl+v. save_screenshot keeps a picture of the screen or part of it as a file.`;

// what the model gets besides steps; the rest of the server's tools are steps here
const extras = new Set(["search", "run", "run_confirmed", "annotate", "locate", "clipboard", "save_screenshot"]);

// Ryoku logs each Jev call's tokens; count the ones this task made
export async function jevSince(began: number) {
  const runtime = process.env.XDG_RUNTIME_DIR;
  const lines = runtime ? await readFile(join(runtime, "ryoku-agent", "jev-usage.jsonl"), "utf8").catch(() => "") : "";
  const rows = lines.split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(row => row.at * 1000 >= began - 1000);
  return { calls: rows.length, inputTokens: rows.reduce((sum, row) => sum + (row.input_tokens ?? 0), 0) };
}

type Content = { type: string; text?: string; data?: string; mimeType?: string }[];

// An operation is another way to do what a click or a key does, so what is the owner's to press is not run here either.
export function ownersOwn(params: { operation?: unknown; args?: unknown }): string | undefined {
  const operation = String(params?.operation ?? ""), [first] = Array.isArray(params?.args) ? params.args.map(String) : [];
  if (operation === "terminal.type") return "Bring that terminal to the front with a window line and use type and key there: only then is what it runs checked.";
  if (operation === "store.remove" || operation === "manager.app" && first === "remove") return "Removing something is the owner's to do. Open it in Ryostore or RyoManager, then write the click on its Remove button: they are shown what to press.";
  return undefined;
}

const tooOld = "This Ryoku is older than Ryoni needs for computer use. Run ryoku update, then try again.";
let hands: ComputerHands | undefined;
export function ryokuHands(): ComputerHands {
  if (hands) return hands;
  let client: Promise<McpClient> | undefined;
  let opened = "";
  // the promise is kept, not the client: two calls at once must share one server
  const open = (): Promise<McpClient> => {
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
  };
  const call = async (name: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<Content> => {
    const { toLlmContent } = await sdkModule("pi-mcp");
    const result = await (await open()).callTool(name, params, { signal, timeoutMs: /^run/.test(name) ? 15 * 60_000 : 150_000 });
    const content = toLlmContent(result) as Content;
    if (result.isError) {
      const message = content.map(c => c.text ?? "").join(" ") || `${name} failed`;
      if (/owner is using the mouse or keyboard/i.test(message)) throw new HandsHeld("busy", message);
      if (/owner stopped computer use/i.test(message)) throw new HandsHeld("stopped", message);
      throw new Error(message);
    }
    return content;
  };
  const words = async (name: string, params: Record<string, unknown>, signal?: AbortSignal) =>
    (await call(name, params, signal)).map(c => c.text ?? "").join(" ").trim();
  const ref = (target: Extract<Step, { do: "click" }>["target"]) => "ref" in target ? target.ref : undefined;

  hands = {
    guide: async () => guide,
    async look({ zoom, ...options }, signal) {
      const content = await call("look", options, signal).catch(error => {
        if (/unknown tool/i.test(String(error?.message))) throw new Error(tooOld);
        throw error;
      });
      const look = JSON.parse(content.find(c => c.type === "text")!.text!) as Look;
      // one that says nothing of it does not hold back while a password is asked for
      if (look.held === undefined) throw new Error(tooOld);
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
        case "window": await call("run", { operation: "window.focus", args: [step.id] }, signal); return "brought it to the front";
        case "open": {
          if (/^(https?:\/\/|mailto:|file:\/\/|~\/)/i.test(step.what) || isAbsolute(step.what)) return words("open", { target: step.what }, signal);
          if (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(step.what)) return words("open", { target: `https://${step.what}` }, signal);
          const apps = JSON.parse(await words("state", { section: "apps" }, signal)) as { id: string; name?: string }[];
          const wanted = step.what.toLowerCase(), named = (test: (name: string) => boolean) => apps.find(a => test((a.name ?? "").toLowerCase()) || test(a.id.toLowerCase().replace(/\.desktop$/, "")));
          const app = named(name => name === wanted) ?? named(name => name.split(/[\s.-]+/).includes(wanted)) ?? named(name => name.startsWith(wanted));
          if (!app) throw new Error(`No installed app is called ${step.what}.`);
          await call("run", { operation: "app.launch", args: [app.id] }, signal);
          return `opened ${app.name ?? app.id}`;
        }
      }
    },
    words: async signal => JSON.parse(await words("words", {}, signal)) as Control[],
    tools: async () => (await (await open()).listTools()).filter(tool => extras.has(tool.name)).map((tool): HandTool => ({
      name: tool.name, label: tool.title ?? tool.name, description: tool.description ?? tool.name,
      parameters: { ...tool.inputSchema, type: "object", properties: tool.inputSchema.properties ?? {} } as any,
      execute: async (_id, params: any, signal) => ({ content: await call(tool.name, params, signal) as any, details: undefined }),
      ...(/^run/.test(tool.name) ? { refuses: ownersOwn } : {}),
      ...(tool.name === "run_confirmed" ? { asks: (params: any) => `Run ${[params?.operation, ...(params?.args ?? [])].join(" ").slice(0, 400)}?` } : {}),
    })),
    // The pill and the shared task file follow every change; neither is needed
    // for the task to work, so a missing shell is quiet.
    async status({ id, state, pill, title, goal, detail, say, approve, hand, updated }) {
      await presence.status(JSON.stringify({ state: pill, title, detail, say, approve, hand }));
      const runtime = process.env.XDG_RUNTIME_DIR;
      if (!runtime) return;
      const path = join(runtime, "ryoku-agent", "task.json"), temp = `${path}.${process.pid}.tmp`;
      await mkdir(join(runtime, "ryoku-agent"), { recursive: true });
      await writeFile(temp, JSON.stringify({ id, state, goal, title, updated, question: approve ? detail : undefined }), { mode: 0o600 });
      await rename(temp, path);
    },
    point: async target => "ref" in target ? call("ui_act", { ref: target.ref, do: "show" })
      : "at" in target ? call("point", { x: target.at[0], y: target.at[1], label: target.label ?? "" }) : undefined,
    spent: jevSince,
    resume: () => { if (process.env.XDG_RUNTIME_DIR) rmSync(join(process.env.XDG_RUNTIME_DIR, "ryoku-agent", "stopped"), { force: true }); },
  };
  return hands;
}

export const presence = {
  // waited for: two at once can arrive the wrong way round, and the pill then hides a question
  status: (json: string) => new Promise<void>(done => { execFile("ryoku-shell", ["ipc", "call", "agentpresence", "status", json], { timeout: 1000 }, () => done()); }),
};
