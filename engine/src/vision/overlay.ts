// Oni on the screen: one `oni-vision overlay` (vision/overlay), started when
// there is something to show and stopped a while after.
import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import type { VisionSettings } from "../../../desktop/src/vision-api";
import type { HandStatus } from "../computer-steps";
import { visionSettings } from "./settings";

/** The bundled program is on PATH; RYONI_VISION names another build. */
export const visionProgram = () => process.env.RYONI_VISION || "oni-vision";

export type Press = "stop" | "continue" | "yes" | "no" | "done" | "answer" | "copy" | "close" | "mute";

let child: ChildProcess | undefined;
let ready: Promise<boolean> | undefined;
let refusedAt = 0;
// an overlay that had been on the screen may try again at once, once
let forgiven = false;
// the last reason the program itself gave
let why: string | undefined;
// the status line last asked for, so a restarted overlay stands not empty
let shownLine: Record<string, unknown> | undefined;
let rest: NodeJS.Timeout | undefined;
let last: string | undefined;
let busy = false;
let onPress: (button: Press, question: string | undefined) => void = () => undefined;
// the pill sends a number back, so a late press never answers the next question
let asking = { n: 0, text: undefined as string | undefined };

// Live voice: the microphone is open in the ask box's page, so the pill has to say so for as long as it is.
let voice = false;
let listenLater: NodeJS.Timeout | undefined, silent: NodeJS.Timeout | undefined;
const waiting = new Set<(on: boolean) => void>();

function listening(words = "Say what you want done") {
  clearTimeout(listenLater);
  if (busy) return;
  shownLine = { op: "status", state: "listening", title: "Listening", detail: words, voice: true };
  send(shownLine);
}

/** Turns the pill's microphone sign on or off, with the words last heard. False where Oni cannot be drawn. */
export async function setVoice(on: boolean, words?: string): Promise<boolean> {
  const was = voice;
  // words on their way when the owner turned it off do not turn it on again
  if (on && words && !was) return false;
  voice = on;
  if (!on) {
    clearTimeout(listenLater);
    clearTimeout(silent);
    for (const tell of waiting) tell(false);
    if (!was) return true;
    if (busy && shownLine) { shownLine.voice = false; send(shownLine); }
    else { shownLine = undefined; send({ op: "status", state: "idle" }); }
    settle();
    return true;
  }
  heardFrom();
  const shown = await start();
  if (!voice) return shown;
  if (busy && shownLine) { shownLine.voice = true; if (!was) send(shownLine); }
  else if (!was || words) listening(words);
  return shown;
}

// a page that is gone cannot turn its sign off
function heardFrom() {
  clearTimeout(silent);
  (silent = setTimeout(() => void setVoice(false), 50_000)).unref();
}

/** Answers false as soon as the owner turns the microphone off on the pill, or true after a while. */
export function waitVoice(): Promise<boolean> {
  if (!voice) return Promise.resolve(false);
  heardFrom();
  return new Promise(resolve => {
    const tell = (on: boolean) => { clearTimeout(late); waiting.delete(tell); resolve(on); };
    const late = setTimeout(() => tell(true), 20_000);
    waiting.add(tell);
  });
}

export function onVisionPress(run: typeof onPress) { onPress = run; }

const send = (line: Record<string, unknown>) => { child?.stdin?.write(`${JSON.stringify(line)}\n`); };

function style(settings: VisionSettings) {
  const { mascot, pointer, size, pointerSpeed: speed, trail, glow, labels, follow, idle, show } = settings;
  send({ op: "style", mascot, pointer, size, speed, trail, glow, labels, follow, idle, hidden: !show });
}

function start(): Promise<boolean> {
  if (ready) return ready;
  // a desktop it cannot draw on is not asked again at every step
  if (Date.now() - refusedAt < 60_000) return Promise.resolve(false);
  const retried = forgiven;
  forgiven = false;
  const mine = child = spawn(visionProgram(), ["overlay"], { stdio: ["pipe", "pipe", "ignore"] });
  // what an older program complained about says nothing about this one
  why = undefined;
  mine.stdin!.on("error", () => undefined);
  return ready = new Promise<boolean>(resolve => {
    let up = false;
    const born = Date.now();
    const over = () => {
      resolve(false);
      if (child !== mine) return;
      child = ready = undefined;
      if (!up || (retried && Date.now() - born < 60_000)) {
        refusedAt = Date.now();
        forgiven = false;
      } else forgiven = true;
      // the sign that the microphone is on comes back at once, or the microphone goes off
      if (up && voice) void start().then(back => { if (!back) void setVoice(false); else listening(); });
    };
    const late = setTimeout(() => { mine.kill(); over(); }, 5000);
    mine.once("error", over);
    mine.once("exit", over);
    createInterface({ input: mine.stdout! }).on("line", text => {
      let line: { event?: string; why?: string; button?: Press; question?: number };
      try { line = JSON.parse(text); } catch { return; }
      if (line.event === "ready") {
        clearTimeout(late);
        up = true;
        style(visionSettings());
        if (shownLine) send(shownLine);
        resolve(true);
      } else if (line.event === "failed") { if (line.why) why = line.why; mine.kill(); }
      else if (line.event === "press" && line.button === "mute") void setVoice(false);
      else if (line.event === "press" && line.button === "close" && voice && !busy) listening();
      else if (line.event === "press" && line.button) onPress(line.button, line.question === asking.n ? asking.text : line.question ? "" : undefined);
    });
  });
}

function stop() {
  const old = child;
  child = ready = undefined;
  forgiven = false;
  // it leaves by itself once nobody speaks to it
  old?.stdin?.end();
  setTimeout(() => old?.kill(), 2000).unref();
}

/** Keeps Oni on screen while there is something to see, or always when the owner wants its company. */
function settle(ms = 5 * 60_000) {
  clearTimeout(rest);
  rest = undefined;
  if (busy || voice) return;
  const { enabled, idle } = visionSettings();
  if (enabled && idle) void start();
  else if (child) (rest = setTimeout(stop, ms)).unref();
}

/** One sentence on what the overlay last said it could not do. */
function plain(text: string) {
  return `Oni is not on the screen: ${text.replace(/^Oni cannot draw on this desktop: /, "").replace(/\.+$/, "")}.`;
}

/** False where Oni cannot be drawn. */
export async function showStatus(shown: HandStatus): Promise<boolean> {
  const { pill, title, detail, say, approve, hand, until, question, progress } = shown;
  busy = pill === "working" || pill === "waiting" || pill === "paused";
  if (question !== asking.text) asking = { n: asking.n + 1, text: question };
  last = say && (pill === "done" || pill === "failed") ? say : undefined;
  // an answer that ended is not shown again to a program started hours later
  if (!busy) shownLine = undefined;
  clearTimeout(listenLater);
  if (voice && pill === "idle") { listening(); return start(); }
  if (!busy && voice) (listenLater = setTimeout(listening, Math.min(20, Math.max(6, (say ?? "").split(/\s+/).length * .5)) * 1000)).unref();
  if (!busy && !child) return true;
  const line = { op: "status", state: pill, title, detail, say, approve, hand, until, progress, voice, answer: pill === "done" && (say?.length ?? 0) > 60, question: question ? asking.n : 0 };
  if (busy) shownLine = line;
  const was = child !== undefined;
  if (!await start()) {
    // the task line is where the owner sees that Oni is gone, and why
    if (why) shown.detail = `${detail ? detail + ". " : ""}${plain(why)}`;
    return false;
  }
  // one that has just come up was handed the standing line as it came up
  if (was) send(line);
  settle();
  return true;
}

/** What the pill's Copy button is about. */
export const lastReply = () => last;

/** The settings changed, or the engine just started. */
export function refreshOverlay() {
  // apps only tell what their buttons are called when they were asked before they opened
  if (visionSettings().enabled) spawn(visionProgram(), ["access"], { stdio: "ignore" }).on("error", () => undefined);
  if (!visionSettings().enabled) void setVoice(false);
  if (child) style(visionSettings());
  settle(child && !busy ? 1000 : undefined);
}

export async function demo() {
  refusedAt = 0;
  if (!await start()) throw new Error(why || "Oni cannot draw on this desktop.");
  send({ op: "demo" });
  settle(15_000);
}

/** The owner is done with Oni on screen; the next ask starts from nothing. */
export function closeOverlay() { clearTimeout(rest); void setVoice(false); busy = false; refusedAt = 0; stop(); }
