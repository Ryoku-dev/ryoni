// Models that run on this computer: what the engine reports to Settings › Local models, and the
// arithmetic both sides share for what fits. Sizes are bytes everywhere.

/** The provider id chats use for a model Ryoni runs itself. "local" is a server the person runs. */
export const thisComputer = "this-computer";
/** Ryoni Local. It was saved as pool/local up to 0.7.8. Ryoni 0.5.25 lets Ember answer for every pool model it does not
 *  know, so going back to it sent such a chat to Ember, earlier words included. A provider it does not know it refuses. */
export const ryoniLocal = { provider: thisComputer, id: "ryoni-local" };
export const isRyoniLocal = (provider?: string, id?: string) => provider === thisComputer && id === ryoniLocal.id || provider === "pool" && id === "local";
/** A model choice as an earlier Ryoni saved it, under today's name. */
export function renamedLocal<T extends { provider: string; id?: string; model?: unknown }>(choice: T): T {
  const field = typeof choice.model === "string" ? "model" : "id";
  return choice.provider === "pool" && choice[field] === "local" ? { ...choice, provider: ryoniLocal.provider, [field]: ryoniLocal.id } : choice;
}
/** "Qwen3 VL 8B Instruct" for "unsloth/Qwen3-VL-8B-Instruct-GGUF:Q4_K_M", where only the id is known. */
export function localLabel(id: string) {
  const own = id.replace(/^(?:ollama\/(?:library\/)?|strata\/|file:)/, "");
  return own !== id ? own : id.replace(/^.*\/|:[^:]*$/g, "").replace(/[-_.]gguf$/i, "").replace(/[-_]+/g, " ");
}
/** Models Ollama runs on its own servers for the signed-in account. Kept apart, because nothing about them is local. */
export const ollamaCloud = "ollama-account";

export type LocalEngineId = "llama" | "strata" | "ollama";
export const engineNames: Record<LocalEngineId, string> = { llama: "llama.cpp", ollama: "Ollama", strata: "Strata" };
export type KvType = "f16" | "q8_0" | "q4_0";
export const kvTypes: Record<KvType, string> = { f16: "Full", q8_0: "Half size", q4_0: "Quarter size" };
/** gpu: all of it in graphics memory. split: shared with system memory. ram: no graphics card. none: too big. */
export type Place = "gpu" | "split" | "ram" | "none";

export interface LocalGpu {
  name: string;
  vendor: "nvidia" | "amd" | "intel" | "other";
  total: number;
  /** what other apps hold, measured while no local model was loaded */
  used: number;
  /** a chip inside the processor: its memory is system memory */
  shared?: boolean;
}
export interface LocalMachine {
  cpu: string;
  ram: { total: number; free: number };
  gpus: LocalGpu[];
  /** the newest CUDA the NVIDIA driver can run, like "13.5" */
  cuda?: string;
  disk: { total: number; free: number };
  /** graphics memory the person wants left alone */
  reserve: number;
}

/** What a model's own file header says about the memory a conversation takes. */
export interface ModelShape {
  arch: string;
  /** the longest conversation it was trained for, in tokens */
  context: number;
  /** bytes one token of conversation takes, stored in full */
  perToken: number;
  /** layers that only look back over a short window, so they stop growing */
  windowed?: { perToken: number; size: number };
  moe?: boolean;
}

export interface Fit {
  place: Place;
  context: number;
  kv: KvType;
  /** weights, conversation and working memory together */
  need: number;
  /** how much of that lands in graphics memory, 0 to 1 */
  onGpu: number;
  /** it fits, with little left for other apps */
  tight?: boolean;
  /** the picture reader waits in system memory, so all of the text model can stay on the card */
  eyesInRam?: boolean;
}

const GB = 1024 ** 3;
const kvScale: Record<KvType, number> = { f16: 1, q8_0: 34 / 64, q4_0: 18 / 64 };
export const contextSteps = [262_144, 131_072, 65_536, 32_768, 16_384, 8_192];
/** Ryoni's own instructions and tools need this much before a chat is useful. */
export const smallestContext = 8_192;

export const conversationBytes = (shape: Pick<ModelShape, "perToken" | "windowed">, context: number, kv: KvType = "f16") =>
  kvScale[kv] * (shape.perToken * context + (shape.windowed ? shape.windowed.perToken * Math.min(context, shape.windowed.size + 1024) : 0));

/** The cards a model runs on: a chip in the processor counts only when there is no card. */
export const discrete = (machine: LocalMachine) => { const own = machine.gpus.filter(gpu => !gpu.shared); return own.length ? own : machine.gpus; };
/** What a model may take of the system memory free now, with some kept back for everything else. */
export const ramRoom = (machine: LocalMachine) => Math.max(0, machine.ram.free - 1.5 * GB);
/** Graphics memory a model could take now. A chip that shares system memory can never have more than is free there. */
export function gpuRoom(machine: LocalMachine) {
  const gpus = discrete(machine), room = gpus.reduce((sum, gpu) => sum + Math.max(0, gpu.total - gpu.used - machine.reserve), 0);
  return gpus.every(gpu => gpu.shared) ? Math.min(room, ramRoom(machine)) : room;
}

/** Where a model of this size would run here, and the longest conversation that keeps it there. `eyes` is its picture reader; each of `parallel` answers keeps a conversation of its own. */
export function fit(size: number, shape: ModelShape | undefined, machine: LocalMachine, fixed: { context?: number; kv?: KvType; eyes?: number; parallel?: number } = {}): Fit {
  const known = shape ?? { arch: "", context: 32_768, perToken: size / 60_000 };
  const trained = Math.max(known.context || 32_768, 1024), eyes = fixed.eyes ?? 0;
  const steps = fixed.context ? [Math.min(fixed.context, trained)] : contextSteps.filter(step => step <= Math.min(trained, 131_072));
  if (!steps.length) steps.push(trained);
  // working memory beside the weights: measured at 0.3 to 0.7 GB across the models tried
  const need = (context: number, kv: KvType) => size * 1.01 + 0.45 * GB + conversationBytes(known, context, kv) * (fixed.parallel ?? 1);
  const gpu = gpuRoom(machine), shared = discrete(machine).every(item => item.shared), ram = ramRoom(machine);
  const all = shared ? Math.max(gpu, ram) : gpu + ram;
  const at = (context: number, kv: KvType, place: Place, eyesInRam = false): Fit => {
    const total = need(context, kv) + eyes;
    return { place, context, kv, need: total, onGpu: place === "none" ? 0 : Math.min(1, (eyesInRam ? total - eyes : gpu) / total), ...(place !== "none" && total > all * 0.85 ? { tight: true } : {}), ...(eyesInRam ? { eyesInRam } : {}) };
  };
  const formats: KvType[] = fixed.kv ? [fixed.kv] : ["f16", "q8_0"];
  // everything in graphics memory first, down to a conversation of 16K tokens
  for (const context of steps) for (const kv of formats) {
    if (!gpu || context < Math.min(16_384, steps[0]) && !fixed.context) continue;
    if (need(context, kv) + eyes <= gpu) return at(context, kv, "gpu");
    if (eyes && !shared && eyes <= ram && need(context, kv) <= gpu) return at(context, kv, "gpu", true);
  }
  // past that point speed comes from the processor, so a very long conversation is not worth its memory
  for (const context of steps) for (const kv of formats.slice(0, 1))
    if ((context <= 32_768 || fixed.context) && need(context, kv) + eyes <= all) return at(context, kv, gpu > GB ? "split" : "ram");
  return at(steps.at(-1)!, formats.at(-1)!, "none");
}

/** Before the exact sizes are known: a model of this many parameters at the usual 4-bit size. */
export const roughSize = (params: number) => params * 0.62;

export interface LocalFile { path: string; size: number; sha256?: string }
export interface Quant {
  /** as the publisher names it, like UD-Q4_K_XL */
  name: string;
  /** bits a weight takes, from the name: 1 to 8, or 16 for the original */
  bits: number;
  size: number;
  files: LocalFile[];
}

const quantName = /(?:^|[-_.])((?:UD-)?(?:(?:I?Q|TQ)\d(?:_[A-Z0-9]+)*|BF16|FP?16|FP?32|(?:MXFP|NVFP)\d(?:_[A-Z]+)*))$/i;
const helper = /(?:^|\/)(?:mmproj|mtp|dflash|dspark|eagle\d?|imatrix)[-_.]|(?:^|\/)MTP\/|[-_.](?:mmproj|imatrix)[-_.]/i;
export const isProjector = (path: string) => /mmproj/i.test(path) && /\.gguf$/i.test(path);
const shard = /-(\d{5})-of-(\d{5})$/;

/** The sizes a repository offers. Draft and picture files are not sizes, and a split file is one size. */
export function groupQuants(files: LocalFile[]): Quant[] {
  const found = new Map<string, Quant & { parts: number }>();
  for (const file of files) {
    if (!/\.gguf$/i.test(file.path) || helper.test(file.path)) continue;
    const base = file.path.replace(/\.gguf$/i, ""), part = shard.exec(base), stem = base.replace(shard, "");
    const name = quantName.exec(stem)?.[1] ?? stem.split("/").at(-1)!;
    const digits = /(?:Q|FP?)(\d+)/i.exec(name);
    const row = found.get(stem) ?? { name, bits: digits ? Math.min(16, Number(digits[1])) : 0, size: 0, files: [], parts: part ? Number(part[2]) : 1 };
    row.size += file.size;
    row.files.push(file);
    found.set(stem, row);
  }
  const names = new Set<string>();
  return [...found.values()].filter(row => row.files.length === row.parts).sort((a, b) => a.size - b.size)
    // two folders may carry the same size twice
    .filter(row => !names.has(row.name) && names.add(row.name))
    .map(({ parts: _parts, ...row }) => ({ ...row, files: row.files.sort((a, b) => a.path < b.path ? -1 : 1) }));
}

/** What a compression level means for the answers, in words. */
export const quality = (bits: number) => bits >= 16 ? "Uncompressed" : bits >= 8 ? "Same as the original in practice" : bits >= 6 ? "Very close to the original"
  : bits === 5 ? "Slight loss" : bits === 4 ? "Best balance" : bits === 3 ? "Some loss" : bits ? "Clear loss" : "";

export type FittedQuant = Quant & { fit: Fit };
/** The size to download here: the best one that stays in graphics memory, or the usual 4-bit one when it has to share. */
export function recommend<T extends FittedQuant>(quants: T[], moe = false): T | undefined {
  // MXFP4 and NVFP4 are made for a few cards, and Q4_0 or Q4_1 is an older method: suggested only when a publisher has nothing else
  const odd = (row: T) => Number(/FP4|^Q[2-6]_[01]$/i.test(row.name));
  const best = (test: (row: T) => boolean) => quants.filter(test).sort((a, b) => odd(a) - odd(b) || b.size - a.size)[0];
  const usual = (row: T) => row.bits >= 4 && row.bits <= 6;
  return best(row => usual(row) && row.fit.place === "gpu" && row.fit.context >= 32_768)
    ?? best(row => usual(row) && row.fit.place === "gpu")
    // a mixture of experts keeps its speed when it shares; a dense model is quicker one step smaller
    ?? (moe ? undefined : best(row => row.bits === 3 && row.fit.place === "gpu"))
    ?? best(row => row.bits === 4 && row.fit.place !== "none" && !row.fit.tight)
    ?? best(row => row.fit.place !== "none" && row.bits > 1 && !row.fit.tight)
    ?? best(row => row.fit.place !== "none");
}

export interface LocalModelSettings {
  /** unset means Ryoni picks what fits */
  context?: number;
  kv?: KvType;
  /** layers kept in graphics memory; unset lets the engine measure */
  gpuLayers?: number;
  vision?: boolean;
  parallel?: number;
  temperature?: number;
  topP?: number;
  topK?: number;
  minP?: number;
  /** more llama-server options, one "name = value" a line */
  extra?: string;
}

export interface LocalModel {
  id: string;
  name: string;
  engine: LocalEngineId;
  repo?: string;
  quant?: string;
  size: number;
  /** the folder it lives in */
  folder: string;
  /** another app downloaded it: Ryoni uses it and never deletes it */
  external?: string;
  shape?: ModelShape;
  tools: boolean;
  thinking?: "switch" | "effort";
  /** the thinking levels an Ollama model names itself; "none" means it can be turned off */
  levels?: string[];
  vision: boolean;
  /** Ollama answers on its own servers: nothing is loaded here */
  cloud?: boolean;
  /** turned off by the person: out of every menu, and nothing starts it */
  off?: boolean;
  /** the size of the file that reads pictures */
  eyes?: number;
  settings: LocalModelSettings;
  fit: Fit;
  state: "ready" | "loading" | "loaded" | "sleeping" | "failed";
  problem?: string;
  /** tokens a second in the last test */
  speed?: { write: number; read?: number; at: number };
  /** the last test since Ryoni started; loading alone can take minutes, so nobody waits on the request */
  test?: LocalTest | "running";
}

export interface LocalJob {
  id: string;
  kind: "model" | "engine";
  engine: LocalEngineId;
  title: string;
  state: "running" | "checking" | "paused" | "failed";
  received: number;
  size: number;
  /** bytes a second */
  speed?: number;
  message?: string;
}

export interface LlamaBuild { id: string; name: string; about: string; size: number; recommended?: boolean }
export interface LocalEngine {
  id: LocalEngineId;
  installed: boolean;
  version?: string;
  /** the newest release, when it differs from the one here */
  update?: string;
  build?: string;
  builds?: LlamaBuild[];
  /** graphics cards the installed engine can use, as it names them */
  devices?: string[];
  /** found on this computer rather than installed by Ryoni */
  system?: boolean;
  running: boolean;
  /** what installing it downloads */
  size?: number;
  /** why it cannot run here */
  problem?: string;
}

export interface LocalTest { ok: boolean; text: string; write?: number; read?: number; ms: number }

export interface LocalStatus {
  machine: LocalMachine;
  engines: LocalEngine[];
  models: LocalModel[];
  jobs: LocalJob[];
  settings: { folder: string; folders: string[]; reserve: number; idle: number; loaded: number; serve: boolean; hasToken: boolean; pick?: string };
  /** the model Ryoni Local uses now */
  pick?: string;
  /** the Ollama account; `url` is the page to approve this computer on, while that is awaited */
  account?: { name?: string; plan?: string; url?: string };
  /** the OpenAI-compatible address for other apps, while the engine runs */
  endpoint?: { url: string; key: string };
}

export interface LocalHit {
  repo: string;
  name: string;
  author: string;
  params?: number;
  context?: number;
  downloads: number;
  updated?: string;
  gated: boolean;
  tools: boolean;
  thinking: boolean;
  vision: boolean;
  moe: boolean;
  /** estimated from the parameter count, before the real sizes are read */
  place?: Place;
  /** from Ollama's library: what it says about itself, and the sizes it comes in */
  about?: string;
  sizes?: string[];
  cloud?: boolean;
}
export interface LocalPick extends LocalHit { quant: string; size: number; fit: Fit; why: string }
export interface LocalRepo extends LocalHit {
  arch?: string;
  license?: string;
  shape?: ModelShape;
  quants: (FittedQuant & { recommended?: boolean; here?: boolean; cloud?: boolean })[];
  projector?: LocalFile;
}

/** One row of Strata's own catalogue, with the verdict it gives for this computer. */
export interface StrataRow {
  family: string; familyTitle: string; model: string; about: string;
  download: number; words: string; verdict: "good" | "slow" | "no" | "disk";
  images: boolean; installed: boolean; recommended: boolean;
}

export type LocalRequest =
  | { op: "local"; refresh?: boolean }
  | { op: "local-search"; query: string; source?: "ollama" }
  | { op: "local-picks" }
  | { op: "local-repo"; repo: string; source?: "ollama" }
  | { op: "local-download"; repo: string; quant: string; source?: "ollama" }
  | { op: "local-job"; id: string; action: "pause" | "resume" | "discard" }
  | { op: "local-engine"; engine: LocalEngineId; action: "install" | "remove"; build?: string }
  | { op: "local-model"; id: string; action: "on" | "off" | "delete" }
  | { op: "local-model-set"; id: string; settings: LocalModelSettings }
  | { op: "local-test"; id: string }
  | { op: "local-set"; patch: Partial<{ folder: string; folders: string[]; reserve: number; idle: number; loaded: number; serve: boolean; token: string; pick: string }> }
  | { op: "local-ollama"; action: "sign-in" | "cancel" | "sign-out" }
  | { op: "local-strata" }
  | { op: "local-strata-get"; family: string; model: string };

export interface LocalReply {
  local?: LocalStatus;
  localHits?: LocalHit[];
  localPicks?: LocalPick[];
  localRepo?: LocalRepo;
  strata?: StrataRow[];
  /** why a request did not go through, in words for the page */
  localProblem?: string;
}

export const bytes = (value: number) => value >= 100e9 ? `${Math.round(value / 1e9)} GB` : value >= 1e9 ? `${(value / 1e9).toFixed(1).replace(/\.0$/, "")} GB` : `${Math.max(1, Math.round(value / 1e6))} MB`;
/** Memory is sold in powers of two: an 8 GB card should read 8 GB. */
export const memory = (value: number) => { const gb = Math.max(0, value) / GB; return `${gb >= 10 ? Math.round(gb) : Number(gb.toFixed(1))} GB`; };
export const tokens = (value: number) => value >= 1_000_000 ? `${Math.round(value / 104_857.6) / 10}M`.replace(".0M", "M") : `${Math.round(value / 1024)}K`;

/** One line that says where a model runs and why, for the person choosing it. */
export function fitWords(row: Fit, machine: LocalMachine, moe?: boolean) {
  const chip = discrete(machine).every(gpu => gpu.shared);
  if (row.tight && row.place !== "gpu") return "Fits, with little memory left for other apps";
  if (row.place === "gpu") return chip ? "Fits this computer’s shared memory" : "Runs on your graphics card";
  if (row.place === "split") return moe ? "Shares with system memory, still quick" : "Shares with system memory, slower";
  if (row.place === "ram") return "Runs on the processor, slower";
  return "Too big for this computer";
}
