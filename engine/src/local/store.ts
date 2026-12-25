import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { kvTypes, type KvType, type LocalFile, type LocalModelSettings, type ModelShape } from "../../../desktop/src/harness/local-api";
import { OmpError } from "../harness/omp/client";
import { engineHome } from "../paths";
import { rememberSecret } from "../secret-mask";

// Beside the app's own data, not in it: removing Ryoni must not take 100 GB of models with it.
export const localHome = process.env.RYONI_ENGINE_HOME ? join(engineHome, "local") : join(process.env.XDG_DATA_HOME || join(homedir(), ".local/share"), "ryoni-local");
const file = join(engineHome, "harness", "ryoni", "local.json");

export interface SavedDownload { id: string; repo: string; quant: string; title: string; files: LocalFile[]; paused?: boolean;
  /** one from Strata's list, which its own program downloads */
  strata?: { family: string; model: string };
  /** one from Ollama's library, by the name Ollama gives it */
  ollama?: string }
export interface StrataModel { family: string; model: string; name: string; size: number; images: boolean; context: number;
  /** its trial start said drafting does not pay on this card */
  draft?: false;
  /** the run config of a Strata outside Ryoni that has this model */
  config?: string;
  /** the name its server knows the model by, when that is not family-model */
  serves?: string }
/** What Ollama last said about a model it has, so a menu can list it while Ollama is not running. */
export interface OllamaModel { name: string; digest: string; size: number; quant?: string; context: number; shape?: ModelShape; tools: boolean; vision: boolean; thinking?: "switch" | "effort"; levels?: string[]; cloud?: true }
export interface LocalConfig {
  /** what clients send to the engine Ryoni runs: made here once, for this computer only */
  key: string;
  token?: string;
  folder?: string;
  folders: string[];
  reserve: number;
  /** minutes without a request before a model leaves memory; 0 keeps it */
  idle: number;
  loaded: number;
  serve: boolean;
  llama?: { tag: string; build: string };
  strata?: StrataModel[];
  /** the Ollama Ryoni installed. Its models stay where they first went, also when the models folder moves or the engine goes */
  ollama?: { tag?: string; models: string };
  ollamaModels?: OllamaModel[];
  ollamaAccount?: { name: string; plan?: string };
  /** another app's model files were found, so there is something to offer before an engine is here */
  found?: boolean;
  /** models whose picture file the engine of this version could not read: they run without pictures until it is updated */
  blind?: Record<string, string>;
  /** models turned off */
  off?: string[];
  /** the model chosen for Ryoni Local; without one Ryoni picks */
  pick?: string;
  models: Record<string, LocalModelSettings>;
  /** the conversation length Ryoni picked for each model left on automatic */
  plans?: Record<string, { key: string; context: number; kv: KvType }>;
  speeds: Record<string, { write: number; read?: number; at: number }>;
  downloads: SavedDownload[];
}

let cache: LocalConfig | undefined;
export function config(): LocalConfig {
  if (cache) return cache;
  let saved: Partial<LocalConfig> = {};
  try { saved = JSON.parse(readFileSync(file, "utf8")) as Partial<LocalConfig>; }
  catch (error) {
    // a file that cannot be read is kept for the owner to look at, never written over
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") try { renameSync(file, `${file}.unreadable`); } catch { /* the defaults still work */ }
  }
  cache = { key: `sk-ryoni-${randomBytes(18).toString("hex")}`, folders: [], reserve: 512 * 1024 ** 2, idle: 10, loaded: 1, serve: false, models: {}, speeds: {}, downloads: [], ...saved };
  for (const secret of [cache.key, cache.token]) if (secret) rememberSecret(secret);
  if (!saved.key) save({});
  return cache;
}

let revision = 0;
/** Moves whenever a chat's model or its settings may have changed. */
export const localRevision = () => revision;
export function save(patch: Partial<LocalConfig>, touch = false) {
  cache = { ...config(), ...patch };
  const tmp = `${file}.${randomUUID()}`;
  try {
    mkdirSync(join(file, ".."), { recursive: true, mode: 0o700 });
    writeFileSync(tmp, JSON.stringify(cache), { mode: 0o600, flag: "wx", flush: true });
    renameSync(tmp, file);
  } catch { throw new OmpError("Could not save the local model settings. Check file permissions and disk space."); }
  finally { rmSync(tmp, { force: true }); }
  if (touch) revision++;
}

export const modelsFolder = () => config().folder || join(localHome, "models");
export const enginesFolder = join(localHome, "engines");

// These belong to Ryoni: another port, key or file would cut its own chats off from the engine.
const owned = /^(m|mu|model.*|hf.*|host|port|api-key.*|path|ssl.*|alias|a|c|ctx-size|np|parallel|mmproj.*|mm|ui.*|webui.*|no-ui|tools|agent|log-file|slot-save-path|media-path|rpc|lora.*|control-vector.*|chat-template-file|grammar-file|json-schema-file|cache-disk.*|load-on-startup|stop-timeout)$/;
/** The extra options as preset lines. Each line is checked, because one bad line stops every model. */
export function extraLines(text = "") {
  return text.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith("#")).map(line => {
    const found = /^-{0,2}([a-z][a-z0-9-]*)(?:\s*=\s*|\s+)?(.*)$/.exec(line);
    if (!found) throw new OmpError(`“${line.slice(0, 60)}” is not an option. Write one “name = value” a line.`);
    if (owned.test(found[1])) throw new OmpError(`Ryoni sets “${found[1]}” itself. Remove that line.`);
    return `${found[1]} = ${found[2] || "true"}`;
  });
}

const between = (value: unknown, min: number, max: number, name: string, whole = false) => {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max || whole && !Number.isInteger(value)) throw new OmpError(`${name} must be ${whole ? "a whole number " : ""}between ${min} and ${max}.`);
  return value;
};
/** Settings come from a form: keep only what an engine accepts, and drop what is back to automatic. */
export function checkedSettings(given: LocalModelSettings): LocalModelSettings {
  if (!given || typeof given !== "object") throw new OmpError("Check the model settings.");
  const extra = typeof given.extra === "string" ? given.extra.trim().slice(0, 4000) : "";
  extraLines(extra);
  const kv = given.kv && Object.hasOwn(kvTypes, given.kv) ? given.kv as KvType : undefined;
  const out: LocalModelSettings = {
    context: between(given.context, 2048, 4_194_304, "Conversation length", true), kv, gpuLayers: between(given.gpuLayers, 0, 999, "Layers on the graphics card", true),
    parallel: between(given.parallel, 1, 16, "Answers at once", true), vision: given.vision === false ? false : undefined,
    temperature: between(given.temperature, 0, 5, "Temperature"), topP: between(given.topP, 0, 1, "Top P"), topK: between(given.topK, 0, 1000, "Top K", true), minP: between(given.minP, 0, 1, "Min P"),
    ...(extra ? { extra } : {}),
  };
  return Object.fromEntries(Object.entries(out).filter(([, value]) => value !== undefined)) as LocalModelSettings;
}
