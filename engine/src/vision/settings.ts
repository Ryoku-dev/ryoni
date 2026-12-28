// Oni Vision's settings, and the small JSON files the other stores here share.
import { copyFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { characterIds } from "../../../desktop/src/bot-characters";
import { ollamaCloud, ryoniLocal, thisComputer } from "../../../desktop/src/harness/local-api";
import type { VisionSettings } from "../../../desktop/src/vision-api";
import { ryokuHere } from "../../../desktop/electron/ryoku.mjs";
import { engineHome } from "../paths";

export function readJson(name: string): unknown {
  try { return JSON.parse(readFileSync(join(engineHome, name), "utf8")); } catch { return undefined; }
}

export function writeJson(name: string, value: unknown) {
  const file = join(engineHome, name), temporary = `${file}.${process.pid}.tmp`;
  mkdirSync(engineHome, { recursive: true, mode: 0o700 });
  // a file broken by hand reads as empty, so keep it before it is written over
  try { JSON.parse(readFileSync(file, "utf8")); } catch (error) { if (error instanceof SyntaxError) copyFileSync(file, `${file}.bad`); }
  writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 });
  renameSync(temporary, file);
}

export const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

export const visionDefaults: VisionSettings = {
  enabled: false, mode: "drive", drive: true, pace: "normal", model: "", show: true,
  mascot: "crown", pointer: "tail", size: "normal", pointerSpeed: "normal", trail: true, glow: true, labels: true, idle: false, follow: false,
  draw: true, seeDrawings: true, seeOni: false,
  press: "owner", countdown: 0, tolerance: "standard",
  privateApp: "", hideManagers: true, remember: true, history: true, speak: false,
  livePause: "normal", keys: { ask: "", stop: "", talk: "", live: "" }, agreed: [],
};

/** What Ryoku's own settings say about computer use. The file outlives a removed Ryoku, so callers ask whether Ryoku is here. */
export function ryokuSays(): boolean | undefined {
  try {
    const conf = readFileSync(join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "ryoku", "agent.conf"), "utf8");
    const said = /^\s*computer_use\s*=\s*(true|false)\s*$/m.exec(conf);
    return said ? said[1] === "true" : undefined;
  } catch { return undefined; }
}

type Field = Exclude<keyof VisionSettings, "keys">;
const flag = (value: unknown) => typeof value === "boolean";
const one = (...values: unknown[]) => (value: unknown) => values.includes(value);
const fields: Record<Field, (value: unknown) => boolean> = {
  enabled: flag, mode: one("drive", "background", "guide", "dry"), drive: flag, pace: one("careful", "normal", "fast"),
  model: v => typeof v === "string" && v.length <= 200 && (!v || /^[a-z0-9_.-]+\/[\w.:@/-]+$/i.test(v)),
  show: flag, mascot: one("", ...characterIds), pointer: one("tail", "jelly", "glass", "classic"), size: one("small", "normal", "large"),
  pointerSpeed: one("slow", "normal", "fast"), trail: flag, glow: flag, labels: flag, idle: flag, follow: flag,
  draw: flag, seeDrawings: flag, seeOni: flag,
  press: one("owner", "ask", "auto"), countdown: v => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 3600,
  tolerance: one("sensitive", "standard", "assistive"),
  privateApp: v => typeof v === "string" && v.length <= 256 && !/\p{Cc}/u.test(v),
  hideManagers: flag, remember: flag, history: flag, speak: flag, livePause: one("short", "normal", "long"),
  agreed: v => Array.isArray(v) && v.length <= 200 && v.every(p => typeof p === "string" && /^[a-z0-9_.-]{1,80}$/i.test(p)),
};

const modifiers = ["Super", "Ctrl", "Alt", "Shift"];
const named = ["Space", "Enter", "Return", "Escape", "Tab", "Backspace", "Delete", "Insert", "Home", "End", "PageUp", "PageDown",
  "Up", "Down", "Left", "Right", "Print", "Plus", "Minus", "Equal", "Comma", "Period", "Slash", "Backslash"];
const title = (word: string, known: string[]) => known.find(k => k.toLowerCase() === word.toLowerCase());

/** An accelerator in one spelling, so that the same keys compare equal. Throws what is wrong with it. */
function accelerator(value: unknown): string {
  if (value === "") return "";
  const parts = typeof value === "string" && value.length <= 60 ? value.split("+").map(p => p.trim()) : [];
  const last = parts.pop() ?? "", held = parts.map(p => title(p, modifiers));
  const key = title(last, named) ?? (/^([a-z0-9]|f([1-9]|1\d|2[0-4])|[-=,./;'`[\]\\])$/i.test(last) ? last.toUpperCase() : undefined);
  if (!key || held.some(m => !m)) throw new Error("Write a shortcut like Super+Alt+O.");
  if (!held.some(m => m !== "Shift")) throw new Error(key === "Escape" ? "Escape alone belongs to your apps. Add Super, Ctrl or Alt." : "Add Super, Ctrl or Alt so normal typing never triggers it.");
  return [...modifiers.filter(m => held.includes(m)), key].join("+");
}

// Ryoni 0.5.25 moves on to its usual models, Ember first, when it does not know the provider chosen for
// computer use, and sends them pictures of the screen. Such a model is saved behind one it does know.
const behind = new RegExp(`^[^/]+/(?=(?:${thisComputer}|${ollamaCloud})/|pool/free$)`);
/** The chosen model as it is written in the file, under today's name. */
export const plainModel = (model: unknown) => model === "pool/local" ? `${ryoniLocal.provider}/${ryoniLocal.id}`
  : typeof model === "string" ? model.replace(behind, "") : "";
/** Whether this model an earlier Ryoni would hand to another company, so it stays saved behind one. */
export const hidesBehind = (model: string) => behind.test(`-/${model}`);

// drive off keeps the real mouse out of reach, whatever mode was saved
const held = (settings: VisionSettings): VisionSettings => !settings.drive && settings.mode === "drive" ? { ...settings, mode: "background" } : settings;

export function visionSettings(): VisionSettings {
  const saved = record(readJson("computer-settings.json")), keys = record(saved.keys);
  // whoever let Ryoku use this computer before Oni Vision had its own switch keeps that
  const settings: Record<string, unknown> = { ...visionDefaults, enabled: ryokuHere() && ryokuSays() === true };
  // whoever chose a model here reads today's name, whatever an earlier Ryoni wrote
  for (const [name, fits] of Object.entries(fields)) if (fits(saved[name])) settings[name] = name === "model" ? plainModel(saved[name]) : saved[name];
  const key = (value: unknown) => { try { return accelerator(value); } catch { return ""; } };
  const used = new Set<string>(), own: Record<string, string> = {};
  // keys that are double in a file broken by hand go to Stop first
  for (const which of ["stop", "ask", "talk", "live"]) {
    const wish = key(keys[which]);
    own[which] = used.has(wish) ? "" : wish;
    used.add(wish);
  }
  settings.keys = own;
  return held(settings as unknown as VisionSettings);
}

export function saveVisionSettings(patch: unknown): VisionSettings {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new Error("Send the settings to change.");
  const next: VisionSettings = visionSettings();
  for (const [name, value] of Object.entries(patch)) {
    if (name === "keys") {
      for (const [which, keys] of Object.entries(record(value))) {
        if (which !== "ask" && which !== "stop" && which !== "talk" && which !== "live") throw new Error(`There is no shortcut called ${which}.`);
        next.keys[which] = accelerator(keys);
      }
      if (!value || typeof value !== "object") throw new Error("Write a shortcut like Super+Alt+O.");
    } else if (!Object.hasOwn(fields, name)) throw new Error(`There is no setting called ${name}.`);
    else if (!fields[name as Field](value)) throw new Error(name === "model" ? "Choose a model as provider/id." : `That is not a value for ${name}.`);
    else Object.assign(next, { [name]: value });
  }
  const used = Object.values(next.keys).filter(Boolean);
  if (new Set(used).size < used.length) throw new Error("Each shortcut needs its own keys.");
  const file = record(readJson("computer-settings.json")), saved = held(next), chosen = record(patch).enabled !== undefined || flag(file.enabled);
  // saving a pointer or an agreement must not uncover the model an earlier Ryoni needed
  const keep = record(patch).model === undefined && typeof file.model === "string" && behind.test(file.model) ? file.model : undefined;
  writeJson("computer-settings.json", { ...(chosen ? saved : { ...saved, enabled: undefined }), ...(keep === undefined ? {} : { model: keep }) });
  return saved;
}
