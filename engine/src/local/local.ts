import { mkdir, rm, statfs, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { bytes, discrete, memory, type Fit, type LocalJob, type LocalMachine, type LocalModel, type LocalReply, type LocalRequest, type LocalStatus, type LocalTest } from "../../../desktop/src/harness/local-api";
import { list, record, string } from "../harness/adapter";
import { OmpError } from "../harness/omp/client";
import { rememberSecret } from "../secret-mask";
import { dropParts, downloadFile } from "./download";
import { readMachine } from "./hardware";
import { fileUrl, filesFor, hubHeaders, picks, repoDetail, search } from "./hub";
import { drop, dropPlan, forget, library, type Local } from "./library";
import * as llama from "./llama";
import { checkedSettings, config, localRevision, modelsFolder, save, type SavedDownload, type StrataModel } from "./store";
import * as strata from "./strata";

export { localRevision };
let changed: () => void = () => undefined;
/** Called when a model came or went, so the model menu hears of it. */
export const onLocalChange = (listener: () => void) => { changed = listener; };

// --- this computer

let machine: { at: number; found: Promise<LocalMachine> } | undefined;
let others: { ram: number; gpus: number[] } | undefined;
/** Memory other apps use is read while no model of ours is loaded, or our own would look like theirs. */
async function here(fresh = false): Promise<LocalMachine> {
  if (!machine || fresh || Date.now() - machine.at > 8000) machine = { at: Date.now(), found: readMachine(modelsFolder(), config().reserve) };
  const now = await machine.found, ours = !!strata.running() || [...(await llama.states()).values()].some(state => state === "loaded" || state === "loading");
  if (!ours || !others) others = { ram: now.ram.free, gpus: now.gpus.map(gpu => gpu.used) };
  return { ...now, reserve: config().reserve, ram: { ...now.ram, free: Math.max(now.ram.free, others.ram) }, gpus: now.gpus.map((gpu, index) => ({ ...gpu, used: Math.min(gpu.used, others!.gpus[index] ?? gpu.used) })) };
}

// --- models

const none: Fit = { place: "split", context: 0, kv: "f16", need: 0, onGpu: 0 };
const fromStrata = (row: StrataModel): Local => ({ id: strata.strataId(row), name: row.name, engine: "strata", size: row.size, folder: join(modelsFolder(), "strata"), tools: true, thinking: "effort",
  vision: row.images, files: [], fit: { ...none, context: config().models[strata.strataId(row)]?.context ?? row.context } });
const everything = async () => [...(await library(await here())), ...(config().strata ?? []).map(fromStrata)];
const problems = new Map<string, string>();

/** What the model menu offers: only what an installed engine can start. */
export async function localModels(): Promise<LocalModel[]> {
  const { strata: own, llama: engine, models, speeds } = config();
  if (!engine && !own?.length) return [];
  // memory other apps hold now may be free by the next message: only what could never fit stays out of the menu
  const now = await here(), most = now.ram.total + discrete(now).reduce((sum, gpu) => sum + (gpu.shared ? 0 : gpu.total), 0);
  return (await everything()).filter(row => row.engine === "strata" || !!engine && row.size * 1.1 < most).map(row => ({ ...row, settings: models[row.id] ?? {}, state: "ready" as const, speed: speeds[row.id] }));
}
/** Whether there is anything to offer, without looking at the disk. */
export const localConfigured = () => !!config().llama || !!config().strata?.length;
export const localKey = () => config().key;

const presets = async () => (await library(await here())).filter(row => row.fit.place !== "none").map(row => {
  const settings = config().models[row.id] ?? {};
  return { id: row.id, path: row.files[0], projector: settings.vision === false ? undefined : row.projector, eyesInRam: row.fit.eyesInRam, context: row.fit.context, kv: row.fit.kv, settings };
});

// --- answers. One engine holds the graphics card at a time, and a model that is answering is never taken away.

const busy = new Map<string, number>();
const waiting: (() => void)[] = [];
const free = () => { for (const go of waiting.splice(0)) go(); };
let line: Promise<unknown> = Promise.resolve();
let idleTimer: NodeJS.Timeout | undefined;
const stopped = (signal: AbortSignal) => new Promise<never>((_, reject) => { const stop = () => reject(signal.reason); if (signal.aborted) stop(); else signal.addEventListener("abort", stop, { once: true }); });

/** Bring a model into memory for one answer. Call `done` when the answer ended, whatever became of it. */
export function useModel(id: string, signal: AbortSignal = new AbortController().signal, say: (text?: string) => void = () => undefined) {
  const next = line.then(async () => {
    signal.throwIfAborted();
    const model = (await everything()).find(row => row.id === id);
    if (!model) throw new OmpError("This model is no longer on this computer. Choose another one.");
    // other models may stay when the same engine has room for them
    const room = model.engine === "llama" ? config().loaded - 1 : 0;
    const inTheWay = () => { const now = [...busy.keys()].filter(other => other !== id); return now.length > room || now.some(other => other.startsWith("strata/") !== (model.engine === "strata")) ? now[0] : undefined; };
    for (let other = inTheWay(); other; other = inTheWay()) {
      say(`Waiting for ${(await everything()).find(row => row.id === other)?.name ?? "another model"} to finish its answer`);
      await Promise.race([new Promise<void>(resolve => { waiting.push(resolve); }), stopped(signal)]);
    }
    clearTimeout(idleTimer);
    try {
      if (model.fit.place === "none") throw new OmpError(`${model.name} needs ${memory(model.fit.need)} of memory and less is free now. Close other apps, shorten the conversation length, or choose a smaller size.`);
      let url: string, name = llama.engineName(id);
      if (model.engine === "strata") {
        const row = config().strata!.find(item => strata.strataId(item) === id)!;
        await llama.stop();
        url = await strata.serve(row, config().models[id] ?? {}, signal, () => say(`Loading ${model.name}${row.draft === undefined ? ". The first start also measures your graphics card, which can take a few minutes" : ""}`));
        name = `${row.family}-${row.model}`.toLowerCase();
      } else {
        await strata.stop();
        url = await llama.start(await presets());
        const state = (await llama.states()).get(id);
        if (state !== "loaded") say(state === "sleeping" ? `Waking ${model.name}` : `Loading ${model.name}`);
        await llama.load(id, signal);
      }
      problems.delete(id);
      say();
      busy.set(id, (busy.get(id) ?? 0) + 1);
      let ended = false;
      return { url: `${url}/v1`, model: name, done: () => {
        if (ended) return;
        ended = true;
        const left = (busy.get(id) ?? 1) - 1;
        if (left > 0) busy.set(id, left); else busy.delete(id);
        free();
        // llama.cpp puts an idle model to sleep itself; Strata is stopped here
        const { idle } = config();
        if (model.engine === "strata" && idle && !busy.size) { clearTimeout(idleTimer); idleTimer = setTimeout(() => { if (!busy.size) void strata.stop(); }, idle * 60_000); idleTimer.unref(); }
      } };
    } catch (error) {
      say();
      if (!signal.aborted) problems.set(id, error instanceof Error ? error.message : "The model did not load.");
      throw error;
    }
  });
  line = next.catch(() => undefined);
  return next;
}

const tests = new Map<string, LocalTest | "running">();
async function test(id: string): Promise<LocalTest> {
  const started = Date.now();
  let used: Awaited<ReturnType<typeof useModel>> | undefined;
  try {
    used = await useModel(id, AbortSignal.timeout(20 * 60_000));
    const { url, model } = used;
    const ask = (max_tokens: number) => fetch(`${url}/chat/completions`, { method: "POST", headers: { authorization: `Bearer ${localKey()}`, "content-type": "application/json" }, signal: AbortSignal.timeout(5 * 60_000),
      body: JSON.stringify({ model, max_tokens, cache_prompt: false, chat_template_kwargs: { enable_thinking: false }, ...(id.startsWith("strata/") ? { reasoning_effort: "none" } : {}),
        messages: [{ role: "system", content: "You are a helpful assistant on the owner's own computer. ".repeat(40) }, { role: "user", content: "In two or three sentences, say hello and tell me one nice thing about running a model at home." }] }) });
    // Vulkan builds its programs during the first request, which would be counted as slow reading
    await ask(1).then(reply => reply.arrayBuffer());
    const from = Date.now(), reply = await ask(160);
    const data = record(await reply.json().catch(() => ({})));
    if (!reply.ok) return { ok: false, text: string(record(data.error).message)?.slice(0, 300) ?? `The engine answered ${reply.status}.`, ms: Date.now() - from };
    const message = record(record(list(data.choices)[0]).message), timings = record(data.timings), usage = record(data.usage);
    const text = (string(message.content) || string(message.reasoning_content) || "").trim(), ms = Date.now() - from;
    const write = typeof timings.predicted_per_second === "number" ? timings.predicted_per_second : typeof usage.completion_tokens === "number" ? usage.completion_tokens / ms * 1000 : undefined;
    // an engine that remembered the text read only its last words, and their speed says nothing
    const read = typeof timings.prompt_per_second === "number" && Number(timings.prompt_n) > 100 ? timings.prompt_per_second : undefined;
    if (write) save({ speeds: { ...config().speeds, [id]: { write, read, at: Date.now() } } });
    return { ok: !!text, text: text || "The model sent an empty answer.", write, read, ms };
  } catch (error) { return { ok: false, text: error instanceof Error ? error.message : "The test did not finish.", ms: Date.now() - started }; }
  finally { used?.done(); }
}

// --- downloads

interface Job extends LocalJob { stop?: AbortController; saved?: SavedDownload; again?: () => void; over?: Promise<void>; marks: [number, number][] }
const jobs = new Map<string, Job>();
const showing = ({ stop: _stop, saved: _saved, again: _again, over: _over, marks: _marks, ...job }: Job): LocalJob => job;

function begin(start: Omit<Job, "state" | "received" | "marks" | "stop" | "over">, work: (job: Job, signal: AbortSignal) => Promise<void>) {
  const stop = new AbortController();
  const job: Job = { ...start, state: "running", received: 0, marks: [], stop, again: () => begin(start, work) };
  jobs.set(job.id, job);
  job.over = work(job, stop.signal).then(() => { jobs.delete(job.id); forget(); changed(); }, error => {
    if (jobs.get(job.id) !== job) return;
    job.speed = undefined;
    job.state = stop.signal.aborted ? "paused" : "failed";
    job.message = stop.signal.aborted ? undefined : error instanceof OmpError ? error.message : "It stopped unexpectedly. Try again.";
  });
}
/** Bytes in hand, and the speed over the last few seconds. */
const received = (job: Job, value: number) => {
  job.received = value;
  job.state = "running";
  const now = Date.now(), last = job.marks.at(-1);
  if (last && now - last[0] < 500) return;
  job.marks = [...job.marks.filter(([at]) => now - at < 8000), [now, value]];
  const [at, from] = job.marks[0];
  job.speed = now - at > 900 ? Math.max(0, (value - from) / (now - at) * 1000) : undefined;
};
const hooks = (job: Job, signal: AbortSignal) => ({ signal, received: (value: number) => received(job, value), size: (value: number) => { job.size = value; },
  checking: () => { job.state = "checking"; job.speed = undefined; }, say: (text: string) => { job.message = text; } });

async function roomFor(size: number) {
  const { disk } = await here(true);
  if (disk.free < size + 1e9) throw new OmpError(`This needs ${bytes(size + 1e9)} of disk and ${bytes(disk.free)} is free. Free some space, or choose another models folder.`);
}

function fetchModel(saved: SavedDownload) {
  const size = saved.files.reduce((sum, file) => sum + file.size, 0);
  begin({ id: saved.id, kind: "model", engine: "llama", title: saved.title, size, saved }, async (job, signal) => {
    // Ryoni's folder is laid out like LM Studio's, so the two can share one
    const root = join(modelsFolder(), saved.repo);
    let before = 0;
    for (const file of saved.files) {
      await downloadFile({ url: fileUrl(saved.repo, file.path), path: join(root, file.path), size: file.size, sha256: file.sha256, headers: hubHeaders(), signal,
        received: value => received(job, before + value), checking: () => { job.state = "checking"; job.speed = undefined; } });
      before += file.size;
    }
    save({ downloads: config().downloads.filter(item => item.id !== saved.id) }, true);
  });
}

function fetchStrata(saved: SavedDownload) {
  const { family, model } = saved.strata!;
  begin({ id: saved.id, kind: "model", engine: "strata", title: saved.title, size: 0, saved }, async (job, signal) => {
    await strata.get(family, model, hooks(job, signal));
    save({ downloads: config().downloads.filter(item => item.id !== saved.id) });
  });
}
const go = (saved: SavedDownload) => saved.strata ? fetchStrata(saved) : fetchModel(saved);

function installEngine(engine: LocalJob["engine"], build?: string) {
  const id = `engine:${engine}`;
  if (jobs.get(id)?.state === "running") return;
  begin({ id, kind: "engine", engine, title: engine === "llama" ? "llama.cpp engine" : "Strata engine", size: 0 }, async (job, signal) => {
    if (busy.size) throw new OmpError("A local model is answering. Install once it has finished.");
    if (engine === "strata") return strata.install(hooks(job, signal));
    await llama.install(build === "system" ? { tag: "", builds: [] } : await llama.newest(await here(true), true), build, hooks(job, signal));
  });
}

let resumed = false;
/** Go on with what a restart cut short, and end a server a crash left behind. */
export async function startLocal() {
  if (resumed) return;
  resumed = true;
  for (const saved of config().downloads) {
    if (!saved.paused) go(saved);
    else jobs.set(saved.id, { id: saved.id, kind: "model", engine: saved.strata ? "strata" : "llama", title: saved.title, size: saved.files.reduce((sum, file) => sum + file.size, 0), received: 0, state: "paused", saved, marks: [], again: () => go(saved) });
  }
  if (config().strata?.length) await strata.endStale();
  if (config().serve && config().llama) await llama.start(await presets()).catch(() => undefined);
}
export async function stopLocal() {
  // the saved list keeps these, so the next start goes on with them
  for (const job of jobs.values()) job.stop?.abort();
  clearTimeout(idleTimer);
  await Promise.all([llama.stop(), strata.stop()]);
}

// --- requests from Settings

async function status(fresh = false): Promise<LocalStatus> {
  const [now, states, engine, path, system] = await Promise.all([here(fresh), llama.states(), strata.about(), llama.binary(), llama.onPath("llama-server")]);
  const { llama: own, models, speeds, folders, reserve, idle, loaded, serve, token, key } = config();
  const [newest, newestStrata, devices] = await Promise.all([llama.newest(now).catch(error => error as Error), engine.installed && !engine.system ? strata.newest().catch(() => undefined) : undefined, llama.devices()]);
  const release = newest instanceof Error ? undefined : newest, serving = strata.running();
  const builds = [...(release?.builds ?? []).map(({ files: _files, ...build }) => build), ...(system ? [{ id: "system", name: "The one on this computer", about: system, size: 0 }] : [])];
  return {
    machine: now, jobs: [...jobs.values()].map(showing),
    engines: [
      { id: "llama", installed: !!path, version: own?.tag || undefined, build: own?.build, builds, devices: devices.map(device => device.name), system: own?.build === "system" || undefined, running: !!llama.running(),
        update: path && own?.build !== "system" && release && release.tag !== own?.tag ? release.tag : undefined, problem: newest instanceof Error && !path ? newest.message : undefined },
      { id: "strata", installed: engine.installed, version: engine.version, system: engine.system, running: !!serving, update: newestStrata && newestStrata.version !== engine.version ? newestStrata.version : undefined },
    ],
    models: (await everything()).map(({ files: _files, projector: _projector, ...row }) => {
      const state = row.engine === "strata" ? serving?.id === row.id ? "loaded" as const : "unloaded" as const : states.get(row.id) ?? "unloaded", problem = problems.get(row.id);
      return { ...row, settings: models[row.id] ?? {}, speed: speeds[row.id], test: tests.get(row.id), problem, state: state === "unloaded" || state === "failed" ? problem ? "failed" as const : "ready" as const : state };
    }),
    settings: { folder: modelsFolder(), folders, reserve, idle, loaded, serve, hasToken: !!token },
    endpoint: llama.running() ? { url: `${llama.running()}/v1`, key } : serving ? { url: `${serving.url}/v1`, key } : undefined,
  };
}

const folderOf = async (value: unknown) => {
  const path = typeof value === "string" ? value.trim().replace(/^~(?=\/|$)/, process.env.HOME ?? "~").replace(/\/+$/, "") : "";
  if (!isAbsolute(path) || /[\r\n]/.test(path) || path === "") throw new OmpError("Enter the full path of a folder, like /home/you/models.");
  // the list is read again and again, and a whole home folder is no list of models
  if (`${homedir()}/`.startsWith(`${resolve(path)}/`)) throw new OmpError("Choose a folder made for models, not your whole home folder.");
  return resolve(path);
};
async function set(patch: Extract<LocalRequest, { op: "local-set" }>["patch"]) {
  const next: Partial<ReturnType<typeof config>> = {}, whole = (value: number, min: number, max: number, name: string) => { if (!Number.isInteger(value) || value < min || value > max) throw new OmpError(`${name} must be between ${min} and ${max}.`); return value; };
  if (patch.folder !== undefined) {
    const folder = await folderOf(patch.folder), probe = join(folder, ".ryoni-write-test");
    if (jobs.size) throw new OmpError("Wait for the downloads to finish, or remove them, before moving to another folder.");
    await mkdir(folder, { recursive: true }).then(() => writeFile(probe, "")).then(() => rm(probe)).catch(() => { throw new OmpError("Ryoni cannot write to that folder. Choose another one."); });
    // the models already downloaded stay usable from where they are
    if (folder !== modelsFolder()) next.folders = [...new Set([...config().folders.filter(item => item !== folder), modelsFolder()])];
    next.folder = folder;
  }
  if (patch.folders) {
    if (!Array.isArray(patch.folders) || patch.folders.length > 20) throw new OmpError("Add up to 20 folders.");
    next.folders = [...new Set(await Promise.all(patch.folders.map(folderOf)))];
    for (const folder of next.folders) if (!config().folders.includes(folder)) await statfs(folder).catch(() => { throw new OmpError(`There is no folder at ${folder}.`); });
  }
  if (patch.reserve !== undefined) next.reserve = whole(patch.reserve, 0, 64 * 1024 ** 3, "Memory to leave free");
  if (patch.idle !== undefined) next.idle = whole(patch.idle, 0, 24 * 60, "Minutes");
  if (patch.loaded !== undefined) next.loaded = whole(patch.loaded, 1, 8, "Models in memory");
  if (patch.serve !== undefined) next.serve = !!patch.serve;
  if (patch.token !== undefined) {
    const token = String(patch.token).trim();
    if (token && !/^hf_[A-Za-z0-9]{16,100}$/.test(token)) throw new OmpError("A Hugging Face token starts with hf_.");
    if (token) rememberSecret(token);
    next.token = token || undefined;
  }
  // these are given to the server when it starts
  const restart = next.idle !== undefined && next.idle !== config().idle || next.loaded !== undefined && next.loaded !== config().loaded;
  if (restart && busy.size) throw new OmpError("A local model is answering. Change this once it has finished.");
  save(next, next.reserve !== undefined || next.folder !== undefined || next.folders !== undefined);
  forget();
  machine = undefined;
  if (restart) await llama.stop();
  if (next.serve && config().llama) await llama.start(await presets());
}

export async function localRequest(request: LocalRequest): Promise<LocalReply> {
  switch (request.op) {
    case "local": if (request.refresh) forget(); return { local: await status(request.refresh) };
    case "local-search": return { localHits: await search(String(request.query ?? ""), await here()) };
    case "local-picks": return { localPicks: await picks(await here()) };
    case "local-repo": {
      const now = await here(), mine = await library(now);
      return { localRepo: await repoDetail(request.repo, now, quant => mine.some(row => row.repo === request.repo && row.quant === quant)) };
    }
    case "local-download": {
      const { title, files } = await filesFor(request.repo, String(request.quant)), id = `${request.repo}:${request.quant}`;
      if (jobs.has(id) && jobs.get(id)!.state !== "failed") return { local: await status() };
      await roomFor(files.reduce((sum, file) => sum + file.size, 0));
      const saved: SavedDownload = { id, repo: request.repo, quant: request.quant, title, files };
      save({ downloads: [...config().downloads.filter(item => item.id !== id), saved] });
      fetchModel(saved);
      // the first model brings the engine it needs
      if (!await llama.binary()) installEngine("llama");
      return { local: await status() };
    }
    case "local-job": {
      const job = jobs.get(String(request.id));
      if (!job) return { local: await status() };
      const mark = (paused: boolean) => job.saved && save({ downloads: config().downloads.map(item => item.id === job.id ? { ...item, paused: paused || undefined } : item) });
      if (request.action === "pause") { mark(true); job.stop?.abort(); job.state = "paused"; job.speed = undefined; }
      else if (request.action === "resume") { if (job.state === "paused" || job.state === "failed") { mark(false); job.again?.(); } }
      else {
        job.stop?.abort();
        jobs.delete(job.id);
        const { saved } = job;
        if (saved) {
          save({ downloads: config().downloads.filter(item => item.id !== saved.id) });
          await job.over;
          if (saved.strata) await strata.dropParts(saved.strata.model, [...jobs.values()].some(other => other.saved?.strata));
          await Promise.all(saved.files.map(file => dropParts(join(modelsFolder(), saved.repo, file.path))));
          // finished pieces of a split model are no use alone; the picture reader may serve another size
          const whole = (await library(await here())).some(row => row.id === saved.id);
          if (!whole && saved.files.length > 1) for (const file of saved.files) if (!/mmproj/i.test(file.path)) await rm(join(modelsFolder(), saved.repo, file.path), { force: true });
          forget();
        }
      }
      return { local: await status() };
    }
    case "local-engine": {
      if (request.engine !== "llama" && request.engine !== "strata") throw new OmpError("Choose an engine.");
      if (request.action === "install") installEngine(request.engine, request.build);
      else {
        if (busy.size) throw new OmpError("A local model is answering. Remove the engine once it has finished.");
        await (request.engine === "llama" ? llama.remove() : strata.remove());
        changed();
      }
      return { local: await status() };
    }
    case "local-model": {
      const all = await everything(), model = all.find(row => row.id === request.id);
      if (!model) throw new OmpError("This model is no longer on this computer.");
      if (request.action === "load") { problems.delete(model.id); void useModel(model.id).then(used => used.done(), () => undefined); return { local: await status() }; }
      if (busy.has(model.id)) throw new OmpError(`${model.name} is answering now. Try again once it has finished.`);
      if (request.action === "unload" || request.action === "delete") await (model.engine === "strata" ? strata.running()?.id === model.id && strata.stop() : llama.unload(model.id));
      if (request.action === "delete") {
        if (model.engine === "strata") await strata.drop(config().strata!.find(row => strata.strataId(row) === model.id)!);
        else await drop(model, all);
        const without = <T>(rows: Record<string, T> = {}) => Object.fromEntries(Object.entries(rows).filter(([id]) => id !== model.id));
        save({ models: without(config().models), speeds: without(config().speeds), plans: without(config().plans) }, true);
        problems.delete(model.id);
        tests.delete(model.id);
        changed();
      }
      return { local: await status() };
    }
    case "local-model-set": {
      const settings = checkedSettings(request.settings);
      if (!(await everything()).some(row => row.id === request.id)) throw new OmpError("This model is no longer on this computer.");
      if (busy.has(request.id)) throw new OmpError("This model is answering now. Save once it has finished.");
      // saving also measures again what fits, with the memory free now
      const { [request.id]: _old, ...plans } = config().plans ?? {};
      dropPlan(request.id);
      save({ models: { ...config().models, [request.id]: settings }, plans }, true);
      problems.delete(request.id);
      forget();
      // a running engine takes the new list now, so a loaded model comes back with its new settings
      if (llama.running()) await llama.start(await presets());
      changed();
      return { local: await status() };
    }
    case "local-test": {
      const id = String(request.id);
      if (tests.get(id) !== "running") { tests.set(id, "running"); void test(id).then(done => tests.set(id, done)); }
      return { local: await status() };
    }
    case "local-set": await set(request.patch ?? {}); changed(); return { local: await status(true) };
    case "local-strata": await strata.adopt(); return { strata: await strata.catalogue(), local: await status() };
    case "local-strata-get": {
      const { family, model } = request, id = strata.strataId({ family: String(family), model: String(model) });
      if (jobs.has(id) && jobs.get(id)!.state !== "failed") return { local: await status() };
      const row = (await strata.catalogue()).find(item => item.family === family && item.model === model);
      if (!row) throw new OmpError("Choose a model from Strata’s list.");
      const saved: SavedDownload = { id, repo: "", quant: "", title: `${row.familyTitle} ${row.model}`, files: [], strata: { family, model } };
      save({ downloads: [...config().downloads.filter(item => item.id !== id), saved] });
      fetchStrata(saved);
      return { local: await status() };
    }
  }
}
