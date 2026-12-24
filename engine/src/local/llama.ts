import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { access, mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { arch } from "node:os";
import { delimiter, join } from "node:path";
import type { KvType, LlamaBuild, LocalMachine, LocalModelSettings } from "../../../desktop/src/harness/local-api";
import { list, record, string } from "../harness/adapter";
import { OmpError } from "../harness/omp/client";
import { downloadFile } from "./download";
import { command, readDevices } from "./hardware";
import { config, enginesFolder, extraLines, save } from "./store";

const releases = () => (process.env.RYONI_LLAMA_URL || "https://github.com/ggml-org/llama.cpp/releases").replace(/\/+$/, "");
const api = () => process.env.RYONI_LLAMA_API || "https://api.github.com/repos/ggml-org/llama.cpp/releases/tags";
const cpu = arch() === "arm64" ? "arm64" : "x64";

export interface Asset { name: string; size: number; sha256?: string; url: string }
export interface Release { tag: string; builds: (LlamaBuild & { files: Asset[] })[] }
const newer = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

/** The builds one release offers for this processor, with the one that suits the graphics card marked. */
export function buildsFrom(tag: string, assets: Asset[], machine: Pick<LocalMachine, "gpus" | "cuda">, processor = cpu): Release["builds"] {
  const nvidia = machine.gpus.some(gpu => gpu.vendor === "nvidia"), found: Release["builds"] = [];
  const named = (name: string) => assets.find(asset => asset.name === name);
  const add = (id: string, name: string, about: string, ...files: (Asset | undefined)[]) => {
    if (files.every(file => !!file)) found.push({ id, name, about, size: files.reduce((sum, file) => sum + file!.size, 0), files: files as Asset[] });
  };
  const base = `llama-${tag}-bin-ubuntu`;
  const cudas = assets.flatMap(asset => new RegExp(`^${base}-cuda-([\\d.]+)-${processor}\\.tar\\.gz$`).exec(asset.name)?.[1] ?? []).sort((a, b) => newer(b, a));
  if (nvidia) for (const version of cudas) if (!machine.cuda || newer(version, machine.cuda) <= 0)
    add(`cuda-${version}`, `CUDA ${version}`, "Made for NVIDIA cards", named(`${base}-cuda-${version}-${processor}.tar.gz`), named(`cudart-llama-${tag}-bin-ubuntu-cuda-${version}-${processor}.tar.gz`));
  add("vulkan", "Vulkan", "For any graphics card, and a small download", named(`${base}-vulkan-${processor}.tar.gz`));
  const rocm = assets.flatMap(asset => new RegExp(`^${base}-rocm-([\\d.]+)-${processor}\\.tar\\.gz$`).exec(asset.name)?.[1] ?? []).sort((a, b) => newer(b, a))[0];
  if (rocm && machine.gpus.some(gpu => gpu.vendor === "amd")) add(`rocm-${rocm}`, `ROCm ${rocm}`, "For AMD cards with ROCm installed", named(`${base}-rocm-${rocm}-${processor}.tar.gz`));
  add("cpu", "Processor only", "No graphics card needed", named(`${base}-${processor}.tar.gz`));
  const best = found.find(build => nvidia && machine.cuda && build.id.startsWith("cuda-")) ?? (machine.gpus.length ? found.find(build => build.id === "vulkan") : undefined) ?? found.find(build => build.id === "cpu");
  if (best) best.recommended = true;
  return found;
}

let latest: { at: number; found: Promise<{ tag: string; assets: Asset[] }> } | undefined;
export async function newest(machine: LocalMachine, force = false): Promise<Release> {
  if (!latest || force || Date.now() - latest.at > 6 * 3600_000) {
    const found = (async () => {
      const get = async (url: string) => {
        const reply = await fetch(url, { signal: AbortSignal.timeout(20_000), headers: { accept: "application/vnd.github+json" } }).catch(() => undefined);
        if (!reply?.ok) throw new OmpError(reply?.status === 403 || reply?.status === 429 ? "GitHub is limiting requests from this connection. Try again in an hour." : "Could not reach GitHub for the llama.cpp engine. Check the connection and try again.");
        return reply;
      };
      // the release marked latest holds only the name of the one with the programs in it
      const tag = (await (await get(`${releases()}/latest/download/nightly-tag.txt`)).text()).trim();
      if (!/^b\d{3,7}$/.test(tag)) throw new OmpError("GitHub sent a release name Ryoni does not know.");
      const about = record(await (await get(`${api()}/${tag}`)).json());
      return { tag, assets: list(about.assets).map(record).flatMap((asset): Asset[] => {
        const name = string(asset.name), url = string(asset.browser_download_url), digest = /^sha256:([0-9a-f]{64})$/.exec(string(asset.digest) ?? "")?.[1];
        return name && url && typeof asset.size === "number" ? [{ name, url, size: asset.size, sha256: digest }] : [];
      }) };
    })();
    latest = { at: Date.now(), found };
    found.catch(() => { latest = undefined; });
  }
  const { tag, assets } = await latest.found;
  return { tag, builds: buildsFrom(tag, assets, machine) };
}

const folderOf = (tag: string, build: string) => join(enginesFolder, `llama-${tag}-${build}`);
export async function onPath(name: string) {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) if (dir.startsWith("/") && await access(join(dir, name), 1).then(() => true, () => false)) return join(dir, name);
}
/** The program chats use: the one Ryoni installed, or the computer's own when that was chosen. */
export async function binary() {
  const { llama } = config();
  if (!llama) return undefined;
  if (llama.build === "system") return onPath("llama-server");
  const path = join(folderOf(llama.tag, llama.build), "llama-server");
  return await access(path, 1).then(() => path, () => undefined);
}

export async function install(release: Release, wanted: string | undefined, job: { signal: AbortSignal; received(bytes: number): void; size(bytes: number): void; checking(): void }) {
  if (wanted === "system") {
    if (!await onPath("llama-server")) throw new OmpError("There is no llama-server on this computer’s PATH.");
    await stop();
    return save({ llama: { tag: "", build: "system" } }, true);
  }
  const build = release.builds.find(item => wanted ? item.id === wanted : item.recommended) ?? release.builds.find(item => item.recommended);
  if (!build) throw new OmpError("llama.cpp has no build for this processor.");
  const target = folderOf(release.tag, build.id), incoming = `${target}.incoming`;
  job.size(build.size);
  await mkdir(enginesFolder, { recursive: true, mode: 0o700 });
  let before = 0;
  const archives: string[] = [];
  for (const file of build.files) {
    // a checksum comes with every file of a real release; without one there is nothing to trust
    if (!file.sha256) throw new OmpError("This llama.cpp release has no checksum, so Ryoni did not install it.");
    const path = join(enginesFolder, file.name);
    await downloadFile({ url: file.url, path, size: file.size, sha256: file.sha256, signal: job.signal, received: bytes => job.received(before + bytes), checking: job.checking });
    before += file.size;
    archives.push(path);
  }
  await rm(incoming, { recursive: true, force: true });
  await mkdir(incoming, { recursive: true });
  try {
    // each archive holds one folder; the CUDA libraries belong beside the program
    for (const path of archives) await command("tar", ["-xzf", path, "-C", incoming, "--strip-components=1", "--no-same-owner"], { timeout: 300_000 });
    await command(join(incoming, "llama-server"), ["--version"], { timeout: 60_000 }).catch(error => {
      const said = String((error as { stderr?: string }).stderr ?? "");
      const library = /error while loading shared libraries: (\S+)/.exec(said)?.[1]?.replace(/:$/, "");
      throw new OmpError(library ? `This build needs ${library}, which is not on this computer. Choose another build.` : "This build does not start on this computer. Choose another build.");
    });
    await stop();
    await rm(target, { recursive: true, force: true });
    await rename(incoming, target);
  } finally { await rm(incoming, { recursive: true, force: true }); }
  save({ llama: { tag: release.tag, build: build.id } }, true);
  devicesOf = undefined;
  await Promise.all(archives.map(path => rm(path, { force: true })));
  for (const name of await readdir(enginesFolder)) if (name.startsWith("llama-") && join(enginesFolder, name) !== target) await rm(join(enginesFolder, name), { recursive: true, force: true });
}

export async function remove() {
  await stop();
  const { llama } = config();
  save({ llama: undefined }, true);
  devicesOf = undefined;
  if (llama && llama.build !== "system") await rm(folderOf(llama.tag, llama.build), { recursive: true, force: true });
}

let devicesOf: { path: string; found: Promise<ReturnType<typeof readDevices>> } | undefined;
export async function devices() {
  const path = await binary();
  if (!path) return [];
  if (devicesOf?.path !== path) devicesOf = { path, found: command(path, ["--list-devices"], { timeout: 60_000 }).then(readDevices, () => []) };
  return devicesOf.found;
}

// The router reads what follows a colon as a size and rewrites it, so "UD-Q4_K_XL" would become "Q4_K_XL". No id holds an @.
export const engineName = (id: string) => id.replaceAll(":", "@");
const idFrom = (name: string) => name.replaceAll("@", ":");

export interface Preset { id: string; path: string; projector?: string; eyesInRam?: boolean; context: number; kv: KvType; settings: LocalModelSettings }
/** The file that tells the engine's router every model it may load, and how. */
export function presetText(models: Preset[], reserve: number) {
  const lines = ["version = 1"];
  for (const { id, path, projector, eyesInRam, context, kv, settings } of models) {
    const slots = settings.parallel ?? 1;
    lines.push("", `[${engineName(id)}]`, `model = ${path}`, `ctx-size = ${context * slots}`, `parallel = ${slots}`, `cache-type-k = ${kv}`, `cache-type-v = ${kv}`, `fit-target = ${Math.round(reserve / 1024 ** 2)}`);
    if (projector) lines.push(`mmproj = ${projector}`, ...(eyesInRam ? ["mmproj-offload = false"] : []));
    if (settings.gpuLayers !== undefined) lines.push(`n-gpu-layers = ${settings.gpuLayers}`);
    for (const [name, value] of [["temp", settings.temperature], ["top-p", settings.topP], ["top-k", settings.topK], ["min-p", settings.minP]] as const) if (value !== undefined) lines.push(`${name} = ${value}`);
    try { lines.push(...extraLines(settings.extra)); } catch { /* an old line this version refuses is left out */ }
  }
  return lines.join("\n") + "\n";
}

const preset = join(enginesFolder, "models.ini"), pidFile = join(enginesFolder, "llama.pid"), logFile = join(enginesFolder, "llama.log");
let server: { child: ChildProcess; url: string; preset: string } | undefined, starting: Promise<string> | undefined;
export const running = () => server?.url;

const freePort = (wanted: number) => new Promise<number>((resolve, reject) => {
  const probe = createServer();
  probe.once("error", () => { const any = createServer(); any.once("error", reject); any.listen(0, "127.0.0.1", () => { const { port } = any.address() as { port: number }; any.close(() => resolve(port)); }); });
  probe.listen(wanted, "127.0.0.1", () => probe.close(() => resolve(wanted)));
});

/** An engine that was killed leaves its server holding graphics memory: end the one we started, and only that one. */
function endStale() {
  try {
    const pid = Number(readFileSync(pidFile, "utf8"));
    if (pid > 1 && readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").includes(preset)) process.kill(pid, "SIGTERM");
  } catch { /* nothing is left over */ }
  rmSync(pidFile, { force: true });
}

async function call(path: string, body?: unknown, timeout = 30_000): Promise<Record<string, unknown>> {
  if (!server) throw new OmpError("The local engine is not running.");
  const reply = await fetch(server.url + path, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${config().key}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeout) });
  const data = record(await reply.json().catch(() => ({})));
  if (!reply.ok) throw new OmpError(string(record(data.error).message) ?? `The local engine answered ${reply.status}.`);
  return data;
}

export async function start(models: Preset[]): Promise<string> {
  if (starting) await starting.catch(() => undefined);
  const { reserve, idle, loaded, key } = config(), text = presetText(models, reserve);
  if (server) {
    if (server.preset === text) return server.url;
    // the router compares the list itself: a model that did not change stays loaded
    await writeFile(preset, text, { mode: 0o600 });
    await call("/models?reload=1");
    server.preset = text;
    return server.url;
  }
  starting = (async () => {
    const path = await binary();
    if (!path) throw new OmpError("The llama.cpp engine is not installed. Install it in Settings › Local models.");
    mkdirSync(enginesFolder, { recursive: true, mode: 0o700 });
    endStale();
    writeFileSync(preset, text, { mode: 0o600 });
    const port = await freePort(Number(process.env.RYONI_LOCAL_PORT ?? 7742)), log = openSync(logFile, "w", 0o600);
    // options meant for someone's own llama-server must not reach this one
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("LLAMA_")));
    const child = spawn(path, ["--host", "127.0.0.1", "--port", String(port), "--models-preset", preset, "--models-max", String(loaded), "--no-ui", ...(idle ? ["--sleep-idle-seconds", String(idle * 60)] : [])],
      { env: { ...env, LLAMA_API_KEY: key, LLAMA_CACHE: join(enginesFolder, "cache") }, stdio: ["ignore", log, log] });
    closeSync(log);
    const url = `http://127.0.0.1:${port}`, mine = { child, url, preset: text };
    let ended = false;
    const over = () => { ended = true; if (server === mine) server = undefined; };
    child.once("exit", over);
    child.once("error", over);
    if (child.pid) writeFileSync(pidFile, String(child.pid), { mode: 0o600 });
    for (const until = Date.now() + 60_000; Date.now() < until && !ended;) {
      if (await fetch(`${url}/health`, { signal: AbortSignal.timeout(2000) }).then(reply => reply.ok, () => false)) { server = mine; return url; }
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    child.kill("SIGKILL");
    throw new OmpError(`The llama.cpp engine did not start. ${reason()}`);
  })();
  try { return await starting; } finally { starting = undefined; }
}

export async function stop() {
  await starting?.catch(() => undefined);
  const { child } = server ?? {};
  server = undefined;
  if (!child || child.exitCode !== null) return;
  await new Promise<void>(resolve => {
    const force = setTimeout(() => child.kill("SIGKILL"), 5000);
    child.once("exit", () => { clearTimeout(force); resolve(); });
    child.kill("SIGTERM");
  });
  rmSync(pidFile, { force: true });
}
// a server must never outlive the program that owns it
process.once("exit", () => { server?.child.kill("SIGKILL"); });

/** Why the last load failed, from the engine's log, in words that say what to do. */
export function reason(log?: string) {
  let text = log ?? "";
  if (log === undefined) try { text = readFileSync(logFile, "utf8").slice(-60_000); } catch { /* it said nothing */ }
  const newArch = /unknown model architecture: '([^']+)'/.exec(text)?.[1];
  if (newArch) return `This engine does not know the model type “${newArch}” yet. Update llama.cpp in Settings › Local models, or choose another model.`;
  if (/out of memory|OutOfDeviceMemory|failed to allocate|unable to allocate|cannot allocate memory/i.test(text)) return "There was not enough memory. Shorten the conversation length, choose a smaller size, or close other apps.";
  const lines = text.split("\n").filter(line => /\berror\b|failed/i.test(line)), last = lines.at(-1)?.replace(/^.*?\b(error|failed)/i, "$1").trim().slice(0, 200);
  return last ? `The engine said: ${last}` : "The engine gave no reason.";
}

export type ModelState = "unloaded" | "loading" | "loaded" | "sleeping" | "failed";
export async function states(): Promise<Map<string, ModelState>> {
  if (!server) return new Map();
  const data = await call("/models", undefined, 5000).catch(() => ({ data: [] }));
  return new Map(list(data.data).map(record).flatMap(row => {
    const id = string(row.id), status = record(row.status), value = string(status.value);
    return id ? [[idFrom(id), status.failed ? "failed" : value === "loaded" || value === "loading" || value === "sleeping" ? value : "unloaded"] as [string, ModelState]] : [];
  }));
}

/** Put a model in memory and wait until it can answer. A sleeping one wakes with its first request. */
export async function load(id: string, signal?: AbortSignal) {
  const now = (await states()).get(id);
  if (now === "loaded" || now === "sleeping") return;
  if (now !== "loading") await call("/models/load", { model: engineName(id) });
  for (let quiet = 0; ;) {
    signal?.throwIfAborted();
    await new Promise(resolve => setTimeout(resolve, 200));
    const state = (await states()).get(id);
    if (state === "loaded" || state === "sleeping") return;
    if (!server) throw new OmpError(`The local engine stopped. ${reason()}`);
    if (state === "failed") throw new OmpError(`The model did not load. ${reason()}`);
    // the list shows "unloaded" for a moment before the load begins
    if (state === "loading") quiet = 0; else if (++quiet > 50) throw new OmpError(`The model did not load. ${reason()}`);
  }
}

export async function unload(id?: string) {
  for (const [name, state] of await states()) if ((!id || name === id) && (state === "loaded" || state === "loading" || state === "sleeping"))
    await call("/models/unload?wait=1", { model: engineName(name) }, 60_000).catch(() => undefined);
}
