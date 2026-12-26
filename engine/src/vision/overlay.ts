// Oni on the screen: one `oni-vision overlay` (vision/overlay), started when
// there is something to show and stopped a while after.
import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import type { VisionSettings } from "../../../desktop/src/vision-api";
import type { HandStatus } from "../computer-steps";
import { visionSettings } from "./settings";

/** The bundled program is on PATH; RYONI_VISION names another build. */
export const visionProgram = () => process.env.RYONI_VISION || "oni-vision";

export type Press = "stop" | "continue" | "yes" | "no" | "done" | "answer" | "copy" | "close";

let child: ChildProcess | undefined;
let ready: Promise<boolean> | undefined;
let refusedAt = 0;
let rest: NodeJS.Timeout | undefined;
let last: string | undefined;
let busy = false;
let onPress: (button: Press, question: string | undefined) => void = () => undefined;
// the pill sends a number back, so a late press never answers the next question
let asking = { n: 0, text: undefined as string | undefined };

export function onVisionPress(run: typeof onPress) { onPress = run; }

const send = (line: Record<string, unknown>) => { child?.stdin?.write(`${JSON.stringify(line)}\n`); };

function style(settings: VisionSettings) {
  const { mascot, pointer, size, pointerSpeed: speed, trail, glow, labels, follow, idle } = settings;
  send({ op: "style", mascot, pointer, size, speed, trail, glow, labels, follow, idle });
}

function start(): Promise<boolean> {
  if (ready) return ready;
  // a desktop it cannot draw on is not asked again at every step
  if (Date.now() - refusedAt < 60_000) return Promise.resolve(false);
  const mine = child = spawn(visionProgram(), ["overlay"], { stdio: ["pipe", "pipe", "ignore"] });
  mine.stdin!.on("error", () => undefined);
  return ready = new Promise<boolean>(resolve => {
    const over = () => {
      resolve(false);
      if (child !== mine) return;
      child = ready = undefined;
      refusedAt = Date.now();
    };
    const late = setTimeout(() => { mine.kill(); over(); }, 5000);
    mine.once("error", over);
    mine.once("exit", over);
    createInterface({ input: mine.stdout! }).on("line", text => {
      let line: { event?: string; button?: Press; question?: number };
      try { line = JSON.parse(text); } catch { return; }
      if (line.event === "ready") {
        clearTimeout(late);
        style(visionSettings());
        resolve(true);
      } else if (line.event === "failed") mine.kill();
      else if (line.event === "press" && line.button) onPress(line.button, line.question === asking.n ? asking.text : line.question ? "" : undefined);
    });
  });
}

function stop() {
  const old = child;
  child = ready = undefined;
  // it leaves by itself once nobody speaks to it
  old?.stdin?.end();
  setTimeout(() => old?.kill(), 2000).unref();
}

/** Keeps Oni on screen while there is something to see, or always when the owner wants its company. */
function settle(ms = 5 * 60_000) {
  clearTimeout(rest);
  rest = undefined;
  if (busy) return;
  const { enabled, idle } = visionSettings();
  if (enabled && idle) void start();
  else if (child) (rest = setTimeout(stop, ms)).unref();
}

/** False where Oni cannot be drawn. */
export async function showStatus({ pill, title, detail, say, approve, hand, until, question, progress }: HandStatus): Promise<boolean> {
  busy = pill === "working" || pill === "waiting" || pill === "paused";
  if (question !== asking.text) asking = { n: asking.n + 1, text: question };
  last = say && (pill === "done" || pill === "failed") ? say : undefined;
  if (!busy && !child) return true;
  if (!await start()) return false;
  send({ op: "status", state: pill, title, detail, say, approve, hand, until, progress, answer: pill === "done" && (say?.length ?? 0) > 60, question: question ? asking.n : 0 });
  settle();
  return true;
}

/** What the pill's Copy button is about. */
export const lastReply = () => last;

/** The settings changed, or the engine just started. */
export function refreshOverlay() {
  // apps only tell what their buttons are called when they were asked before they opened
  if (visionSettings().enabled) spawn(visionProgram(), ["access"], { stdio: "ignore" }).on("error", () => undefined);
  if (child) style(visionSettings());
  settle(child && !busy ? 1000 : undefined);
}

export async function demo() {
  refusedAt = 0;
  if (!await start()) throw new Error("Oni cannot draw on this desktop.");
  send({ op: "demo" });
  settle(15_000);
}

export function closeOverlay() { clearTimeout(rest); busy = false; stop(); }
