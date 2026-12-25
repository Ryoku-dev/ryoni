import { spawn, type ChildProcess } from "node:child_process";
import { access, mkdir, readFile, readdir, realpath, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { arch, freemem, homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { LocalModelSettings, StrataRow } from "../../../desktop/src/harness/local-api";
import { list, record, string } from "../harness/adapter";
import { OmpError } from "../harness/omp/client";
import { end, endStale as endKilled, launch } from "./background";
import { downloadFile } from "./download";
import { command } from "./hardware";
import { onPath } from "./llama";
import { config, enginesFolder, localHome, modelsFolder, save, type StrataModel } from "./store";

// Strata (github.com/Niko1221/Strata, MIT) keeps large mixture models quick on small cards by placing
// their experts across graphics memory, system memory and disk. Ryoni drives its command line.
const feed = () => (process.env.RYONI_STRATA_URL || "https://github.com/Niko1221/Strata/releases/latest/download").replace(/\/+$/, "");
const platform = `linux-${arch() === "arm64" ? "aarch64" : "x86_64"}`;
const root = join(enginesFolder, "strata"), home = join(localHome, "strata");

interface Install { bin: string; folder: string; env: NodeJS.ProcessEnv; system: boolean }
/** A Strata the person already uses keeps its own folders and models; the one Ryoni installs has folders of its own. */
async function installed(): Promise<Install | undefined> {
  const own = join(root, "current", "bin", "strata");
  if (await access(own, 1).then(() => true, () => false)) return { bin: own, folder: await realpath(join(root, "current")), system: false,
    env: { ...process.env, XDG_DATA_HOME: join(home, "data"), XDG_CONFIG_HOME: join(home, "config"), XDG_STATE_HOME: join(home, "state"), XDG_CACHE_HOME: join(home, "cache"), STRATA_DATA_DIR: root } };
  return outside();
}
async function outside(): Promise<Install | undefined> {
  // a test home must not meet the Strata of whoever runs the tests
  if (process.env.RYONI_ENGINE_HOME && !process.env.RYONI_LOCAL_ELSEWHERE) return;
  const found = await onPath("strata");
  // other programs carry this name too: only one with Strata's own launcher beside it counts
  const real = found && await realpath(found).catch(() => undefined), folder = real && dirname(dirname(real));
  if (real && folder && await access(join(folder, "strata_cli", "launch")).then(() => true, () => false)) return { bin: real, folder, env: process.env, system: true };
}
const needed = async () => { const found = await installed(); if (!found) throw new OmpError("Strata is not installed. Install it in Settings › Local models."); return found; };

/** What `strata … --output json` printed: one object, sometimes with plain lines around it. */
export function answer(text: string): Record<string, unknown> {
  for (const line of text.split("\n")) if (line.startsWith("{")) try { return record(JSON.parse(line)); } catch { /* not the answer */ }
  return {};
}
async function run(at: Install, args: string[], timeout = 30_000, env: NodeJS.ProcessEnv = {}, signal?: AbortSignal) {
  const text = await command(at.bin, [...args, "--output", "json"], { env: { ...at.env, ...env }, timeout, signal }).catch(error => String((error as { stdout?: string }).stdout ?? ""));
  const said = answer(text), problem = string(record(said.error).message);
  if (problem || said.ok !== true) throw new OmpError(problem ? `Strata: ${problem.slice(0, 400)}` : "Strata did not answer. Remove it and install it again in Settings › Local models.");
  return said;
}

let release: { at: number; found: Promise<{ version: string; file: string; sha256: string; size: number }> } | undefined;
export function newest(force = false) {
  if (!release || force || Date.now() - release.at > 6 * 3600_000) {
    const found = (async () => {
      const reply = await fetch(`${feed()}/install-manifest.txt`, { signal: AbortSignal.timeout(20_000) }).catch(() => undefined);
      if (!reply?.ok) throw new OmpError("Could not reach GitHub for Strata. Check the connection and try again.");
      const [, version, file, sha256, size] = (await reply.text()).split(/\r?\n/).map(line => line.trim().split(/\s+/)).find(row => row[0] === platform) ?? [];
      if (!version) throw new OmpError("Strata has no release for this processor.");
      if (!/^[\w.+-]+$/.test(version) || !/^[\w.+-]+$/.test(file) || !/^[0-9a-f]{64}$/.test(sha256 ?? "") || !(Number(size) > 0)) throw new OmpError("Strata’s release list could not be read.");
      return { version, file, sha256, size: Number(size) };
    })();
    release = { at: Date.now(), found };
    found.catch(() => { if (release?.found === found) release.at -= 6 * 3600_000 - 60_000; });
  }
  return release.found;
}

export async function about() {
  const at = await installed();
  return { installed: !!at, system: at?.system || undefined, version: at && !at.system ? basename(at.folder) : undefined };
}

export async function install(job: { signal: AbortSignal; received(bytes: number): void; size(bytes: number): void; checking(): void }) {
  const { version, file, sha256, size } = await newest(true), archive = join(enginesFolder, file), target = join(root, version), incoming = `${target}.incoming`;
  job.size(size);
  await downloadFile({ url: `${feed()}/${file}`, path: archive, size, sha256, signal: job.signal, received: job.received, checking: job.checking });
  await rm(incoming, { recursive: true, force: true });
  await mkdir(incoming, { recursive: true });
  try {
    await command("tar", ["-xzf", archive, "-C", incoming, "--no-same-owner"], { timeout: 300_000 });
    // some releases wrap everything in one folder
    const only = await readdir(incoming), folder = only.length === 1 ? join(incoming, only[0]) : incoming;
    const bin = join(folder, "bin", "strata");
    // its own check of the release's signature, made with the program just unpacked
    await command(bin, ["update", "--check", "--no-engine", "--feed", feed()], { timeout: 120_000, env: { ...process.env, XDG_DATA_HOME: join(home, "data"), XDG_CONFIG_HOME: join(home, "config"), XDG_STATE_HOME: join(home, "state"), XDG_CACHE_HOME: join(home, "cache"), STRATA_DATA_DIR: root } })
      .catch(() => { throw new OmpError("Strata’s release did not pass its own signature check, so Ryoni did not install it."); });
    await stop();
    await rm(target, { recursive: true, force: true });
    await rename(folder, target);
    await rm(join(root, "current"), { force: true });
    await symlink(target, join(root, "current"));
  } finally { await rm(incoming, { recursive: true, force: true }); }
  await rm(archive, { force: true });
  for (const name of await readdir(root)) if (name !== version && name !== "current") await rm(join(root, name), { recursive: true, force: true });
  rows = undefined;
}

export async function remove() {
  if ((await installed())?.system) throw new OmpError("This Strata was installed outside Ryoni. Remove it the way you installed it.");
  await stop();
  await rm(root, { recursive: true, force: true });
  // its engines, settings and conversations; the models stay in the models folder
  await rm(home, { recursive: true, force: true });
  save({ strata: [] }, true);
  rows = undefined;
}

let rows: { at: number; found: Promise<StrataRow[]> } | undefined;
const script = "import json,dataclasses\nfrom strata_cli.launch.catalog import Catalog\nprint(json.dumps([dataclasses.asdict(r) for r in Catalog().rows()],default=str))";
export function readRows(text: string): StrataRow[] {
  const items = list(JSON.parse(text.trim().split("\n").at(-1) || "[]")).map(record);
  return items.flatMap((row): StrataRow[] => {
    const family = string(row.family), model = string(row.model);
    // someone's own build is listed under the stock size it was made from, and is no download
    if (!family || !model || typeof row.download_gb !== "number" || row.offered === false || row.custom === true) return [];
    // with a full disk the verdict on memory moves to a second field
    const said = String(row.verdict), memory = String(said === "disk" ? row.mem_verdict : said);
    const verdict = memory === "no" || memory === "tight" ? "no" as const : said === "disk" ? "disk" as const : memory === "slower" ? "slow" as const : "good" as const;
    return [{ family, familyTitle: string(row.family_title) ?? family, model, about: string(row.about) ?? "", download: Math.round(row.download_gb * 1e9), verdict,
      words: String((said === "disk" && verdict === "no" ? row.mem_words : row.words) || ""), images: !!row.images, installed: !!row.installed, recommended: !!row.recommended }];
  });
}
/** Strata's own list with the verdict it gives for this computer. It has no command for it, so this asks the program's own Python. */
export function catalogue(force = false) {
  if (!rows || force || Date.now() - rows.at > 5 * 60_000) {
    const found = (async () => {
      const at = await needed(), python = join(at.folder, "python", "bin", "python3");
      const text = await command(python, ["-c", script], { cwd: at.folder, env: at.env, timeout: 60_000 }).catch(() => "");
      try { const read = readRows(text); if (read.length) return read; } catch { /* said below */ }
      throw new OmpError("Ryoni could not read this Strata version’s model list. Update Strata, or use strata launch in a terminal.");
    })();
    rows = { at: Date.now(), found };
    found.catch(() => { rows = undefined; });
  }
  return rows.found;
}

const dataDir = (at: Install) => at.system ? [] : ["--data-dir", join(modelsFolder(), "strata")];
export const strataId = (row: { family: string; model: string }) => `strata/${row.family}:${row.model}`;

/** Download one of its models, and the engine it needs, without starting it. */
export async function get(family: string, model: string, job: { signal: AbortSignal; received(bytes: number): void; size(bytes: number): void; checking(): void; say(text: string): void }) {
  const row = (await catalogue()).find(item => item.family === family && item.model === model);
  if (!row) throw new OmpError("Choose a model from Strata’s list.");
  const at = await needed(), context = 32_768;
  job.size(row.download);
  if (!at.system) await mkdir(join(modelsFolder(), "strata"), { recursive: true });
  job.signal.throwIfAborted();
  const child = spawn(at.bin, ["install", "--family", family, "--model", model, "--context", String(context), "--yes", "--no-start", "--no-browser", ...dataDir(at), "--output", "jsonl"],
    { env: at.env, stdio: ["ignore", "pipe", "ignore"], detached: true });
  // it starts helpers of its own, so a stop has to reach the whole group
  const stopAll = () => { if (child.pid) try { process.kill(-child.pid, "SIGTERM"); } catch { /* already gone */ } };
  job.signal.addEventListener("abort", stopAll, { once: true });
  const parts = new Map<string, { done: number; total: number }>();
  let problem = "", finished = false;
  const over = new Promise<void>(resolve => { child.once("error", () => resolve()); child.once("close", () => resolve()); });
  for await (const line of createInterface({ input: child.stdout })) {
    const said = answer(line), event = string(said.event), message = string(said.message);
    if (event === "progress" && typeof said.done_bytes === "number" && typeof said.total_bytes === "number") {
      parts.set(string(said.label) ?? "", { done: said.done_bytes, total: said.total_bytes });
      const sum = (key: "done" | "total") => [...parts.values()].reduce((total, part) => total + part[key], 0);
      job.size(Math.max(row.download, sum("total")));
      job.received(sum("done"));
    } else if (event === "step" && string(said.title)) job.say(string(said.title)!);
    else if (event === "error" && message) problem = message;
    else if (event === "done") finished = said.exit_code === 0;
  }
  await over;
  job.signal.removeEventListener("abort", stopAll);
  job.signal.throwIfAborted();
  if (!finished) throw new OmpError(problem ? `Strata: ${problem.slice(0, 400)}` : "Strata stopped before the download was done. Resume it to go on.");
  const mine: StrataModel = { family, model, name: `${row.familyTitle} ${row.model}`, size: row.download, images: row.images, context };
  save({ strata: [...(config().strata ?? []).filter(item => strataId(item) !== strataId(mine)), mine] }, true);
  rows = undefined;
}

/** What a download given up halfway left behind, which can be most of a model. With another one still going, only its own files. */
export async function dropParts(model: string, others: boolean) {
  const folder = join(modelsFolder(), "strata"), found = await readdir(folder, { recursive: true }).catch(() => []);
  for (const path of found) if (/\.part(\.\w+)?$/.test(path) && (!others || basename(path).toLowerCase().includes(model.toLowerCase()))) await rm(join(folder, path), { force: true });
}

const read = async (path: string) => record(await readFile(path, "utf8").then(JSON.parse, () => ({})));
const argsOf = (data: Record<string, unknown>) => list(data.args).map(String);
const after = (args: string[], name: string) => { const at = args.indexOf(name); return at < 0 ? undefined : args[at + 1]; };
export const servedName = (model: StrataModel) => model.serves ?? `${model.family}-${model.model}`.toLowerCase();

/** The models a Strata outside Ryoni has set up, the person's own builds too, from its own list. True when that moved.
 *  Its catalogue will not do: it names an own build like the stock size, and starting that would download the stock files. */
export async function adopt() {
  const at = await outside(), before = config().strata ?? [];
  const said = at && await run(at, ["models", "list"]).catch(() => undefined);
  // a Strata that did not answer this once has not lost its models
  if (at && !said) return false;
  const rows = list(said?.models).map(record).filter(row => row.component_status === "present" && string(row.source_config));
  const known = rows.length ? await catalogue().catch(() => []) : [];
  const dated = await Promise.all(rows.map(async row => ({ row, at: await stat(string(row.source_config)!).then(info => info.mtimeMs, () => 0) })));
  const found = new Map<string, StrataModel>();
  for (const { row } of dated.sort((a, b) => b.at - a.at)) {
    const source = string(row.source_config)!, args = argsOf(await read(source)), serves = string(row.alias) ?? string(row.id)!;
    const stock = known.find(item => `${item.family}-${item.model}`.toLowerCase() === serves), family = stock?.family ?? string(row.base_family) ?? "own";
    const mine: StrataModel = { family, model: stock?.model ?? (serves.startsWith(`${family}-`) ? serves.slice(family.length + 1) : serves), name: stock ? `${stock.familyTitle} ${stock.model}` : string(row.display_name) ?? string(row.name) ?? serves,
      size: typeof row.custom_bytes === "number" ? row.custom_bytes : stock?.download ?? 0, images: args.includes("--vision"), context: Number(row.context_tokens) || 32_768, config: source, serves };
    // set up twice, the newest counts
    if (!found.has(strataId(mine))) found.set(strataId(mine), mine);
  }
  const next = [...before.filter(row => !row.config && !found.has(strataId(row))), ...found.values()];
  if (JSON.stringify(next) === JSON.stringify(before)) return false;
  save({ strata: next }, true);
  return true;
}

export async function drop(model: StrataModel) {
  const at = await needed();
  if (model.config || at.system) throw new OmpError("This model belongs to a Strata installed outside Ryoni. Delete it there.");
  await stop();
  // a run config names every file a size uses; pictures and drafts are shared, so a file goes with its last user
  const folder = join(home, "data", "strata", "install"), keep = join(modelsFolder(), "strata");
  const configs = await Promise.all((await readdir(folder).catch(() => [])).filter(name => name.endsWith(".json")).map(async name => ({ name, data: record(await readFile(join(folder, name), "utf8").then(JSON.parse, () => ({}))) })));
  const files = (data: Record<string, unknown>) => [...list(data.args), data.tokenizer].filter((value): value is string => typeof value === "string" && value.startsWith(keep + "/") && resolve(value) === value);
  const id = `${model.family}-${model.model}`.toLowerCase(), mine = configs.find(row => row.name.toLowerCase() === `strata-${id}.json` || string(row.data.model_name)?.toLowerCase() === id);
  if (mine) {
    const others = new Set(configs.filter(row => row !== mine).flatMap(row => files(row.data)));
    for (const path of files(mine.data)) if (!others.has(path)) for (const part of await parts(path)) await rm(part, { recursive: true, force: true });
    // what the family still keeps, like a drafter it tried once, serves nobody after its last size
    for (const dir of new Set(files(mine.data).map(path => dirname(path)))) if (dir !== keep && ![...others].some(path => path.startsWith(dir + "/")) && !(await readdir(dir).catch(() => [])).some(name => name.endsWith(".part"))) await rm(dir, { recursive: true, force: true });
    await rm(join(folder, mine.name), { force: true });
  }
  save({ strata: (config().strata ?? []).filter(item => strataId(item) !== strataId(model)) }, true);
  rows = undefined;
}
/** A path, its marks, and the other pieces of a split file. */
async function parts(path: string) {
  const folder = dirname(path), name = basename(path), stem = name.replace(/-\d{5}-of-\d{5}(\.\w+)$/, "");
  return (await readdir(folder).catch(() => [])).filter(item => item === name || item.startsWith(`${name}.`) || stem !== name && item.startsWith(`${stem}-`) && /-\d{5}-of-\d{5}\./.test(item)).map(item => join(folder, item));
}

let serving: { id: string; url: string; settings: string; child?: ChildProcess } | undefined;
const pidFile = join(home, "serve.pid"), runFile = join(home, "serve.json"), logFile = join(home, "serve.log");

/** `strata launch` keeps what someone tuned, like how much system memory a model may take, apart from the config its setup wrote. */
async function tuned(source: string) {
  const first = await read(source), folder = join(process.env.XDG_STATE_HOME || join(homedir(), ".local/state"), "strata", "launch");
  const files = await Promise.all((await readdir(folder).catch(() => [])).filter(name => name.endsWith(".json") && !name.endsWith(".choices.json")).map(async name => ({ data: await read(join(folder, name)), at: (await stat(join(folder, name))).mtimeMs })));
  return files.filter(({ data }) => data.model_name === first.model_name && argsOf(data)[1] === argsOf(first)[1]).sort((a, b) => b.at - a.at)[0]?.data ?? first;
}
/** Run a model of a Strata outside Ryoni from a copy of its config, so its own presets and servers stay as they are. */
async function serveOutside(model: StrataModel, settings: LocalModelSettings, signal?: AbortSignal) {
  const at = await outside(), run = at && await tuned(model.config!), args = run ? argsOf(run) : [];
  if (!at || !args.length) throw new OmpError(`${model.name} is no longer set up in Strata.`);
  const set = (name: string, value: string) => { const index = args.indexOf(name); if (index < 0) args.push(name, value); else args[index + 1] = value; };
  if (settings.context) set("--max-context", String(settings.context));
  // It takes this memory whatever else is running. Asking for nearly all of it gets Strata, or the desktop, ended by Linux.
  const most = Math.max(4, Math.floor(freemem() / 1e9 * .65)), ram = Number(after(args, "--ram-experts-gb"));
  if (ram > most) set("--ram-experts-gb", String(most));
  if (settings.vision === false && args.includes("--vision")) args.splice(args.indexOf("--vision"), 2);
  await mkdir(home, { recursive: true, mode: 0o700 });
  endKilled(pidFile, runFile);
  await writeFile(runFile, JSON.stringify({ ...run, args, port, log: join(home, "engine.log") }), { mode: 0o600 });
  const url = `http://127.0.0.1:${port}`;
  const child = await launch(at.bin, ["serve", "--profile", runFile, "--host", "127.0.0.1", "--port", String(port), ...(settings.parallel ? ["--parallel", String(settings.parallel)] : []), "--shutdown-timeout", "3"],
    { env: { ...at.env, STRATA_API_KEY: config().key }, logFile, pidFile, health: `${url}/health`, patience: 15 * 60_000, signal });
  signal?.throwIfAborted();
  if (!child) throw new OmpError(`Strata could not start ${model.name}. ${reason(await readFile(logFile, "utf8").catch(() => ""))}`);
  return { url, child };
}
/** What Strata said last, without its marks. */
export const reason = (log: string) => {
  const line = log.split("\n").map(row => row.replace(/^\s*(\[[^\]]*\]|strata[ \w]*:)\s*/i, "").trim()).filter(row => /error|fail|not enough|out of memory|cannot|could not/i.test(row)).at(-1);
  return line ? `It said: ${line.slice(0, 240)}` : "It gave no reason.";
};
export const running = () => serving;

/** Start one model and wait until it answers. The first start of a model also measures the card, which takes minutes. */
export async function serve(model: StrataModel, settings: LocalModelSettings, signal?: AbortSignal, loading: () => void = () => undefined) {
  const id = strataId(model), wanted = JSON.stringify([settings.context, settings.vision, settings.parallel]);
  if (serving?.id === id && serving.settings === wanted && await fetch(`${serving.url}/health`, { signal: AbortSignal.timeout(3000) }).then(reply => reply.ok, () => false)) return serving.url;
  loading();
  if (model.config) {
    await stop();
    const { url, child } = await serveOutside(model, settings, signal), mine = serving = { id, url, settings: wanted, child };
    child.once("exit", () => { if (serving === mine) serving = undefined; });
    return url;
  }
  const at = await needed();
  const said = await run(at, ["launch", "--family", model.family, "--model", model.model, "--context", String(settings.context ?? model.context), "--port", String(port), "--access", "local", "--api-key-env", "RYONI_LOCAL_KEY",
    ...(settings.vision === false ? ["--vision", "off"] : []), ...(settings.parallel ? ["--parallel", String(settings.parallel)] : []),
    // its drafting trial takes two minutes at every start: once it said no, believe it
    ...(model.draft === false ? ["--drafting", "off"] : []), "--tune", "skip", "--yes", "--no-tui", "--restart"], 30 * 60_000, { RYONI_LOCAL_KEY: config().key }, signal)
    .catch(async error => { if (signal?.aborted) { await endStale(); signal.throwIfAborted(); } throw error; });
  const url = string(list(said.urls)[0])?.replace(/\/+$/, "");
  if (said.serving === false || !url) throw new OmpError(`Strata: ${(string(said.engine_problem) ?? string(said.message) ?? "it downloaded the model but could not start it.").slice(0, 400)}`);
  if (model.draft === undefined && list(said.notices).some(line => /^Drafting off/.test(String(line))))
    save({ strata: (config().strata ?? []).map(item => strataId(item) === id ? { ...item, draft: false } : item) });
  serving = { id, url, settings: wanted };
  if (signal?.aborted) { await stop(); signal.throwIfAborted(); }
  return url;
}

const port = Number(process.env.RYONI_STRATA_PORT ?? 7743);
/** Strata serves in the background, so one can outlive Ryoni. Only the server on Ryoni's own port is ended, never one the person started. */
export async function endStale() {
  endKilled(pidFile, runFile);
  if (!config().strata?.some(row => !row.config)) return;
  const at = await installed();
  if (!at) return;
  const said = answer(await command(at.bin, ["launch", "--status", "--output", "json"], { env: at.env, timeout: 30_000 }).catch(() => ""));
  for (const row of list(said.running).map(record)) if (row.port === port && string(row.name))
    await command(at.bin, ["launch", "--stop", "--preset", string(row.name)!], { env: at.env, timeout: 60_000 }).catch(() => undefined);
}
export async function stop() {
  const { child } = serving ?? {};
  if (!serving) return;
  serving = undefined;
  if (child) return end(child, pidFile);
  await endStale();
}
