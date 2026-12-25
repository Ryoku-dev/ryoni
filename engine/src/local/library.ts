import { readdir, rm, rmdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { fit, groupQuants, isProjector, type LocalFile, type LocalMachine, type LocalModel, type ModelShape } from "../../../desktop/src/harness/local-api";
import { OmpError } from "../harness/omp/client";
import { fileHeader, shapeOf, templateOf } from "./gguf";
import { projector } from "./hub";
import { config, modelsFolder, save } from "./store";

export interface Local extends Omit<LocalModel, "state" | "speed" | "settings" | "problem" | "off"> { files: string[]; projector?: string }

const home = homedir();
/** Where other apps keep the same files. Ryoni reads them and never deletes one. */
const elsewhere = (): [string, string][] => process.env.RYONI_ENGINE_HOME && !process.env.RYONI_LOCAL_ELSEWHERE ? [] : [
  [join(process.env.HF_HUB_CACHE || join(process.env.HF_HOME || join(process.env.XDG_CACHE_HOME || join(home, ".cache"), "huggingface"), "hub")), "Hugging Face cache"],
  [join(home, ".lmstudio", "models"), "LM Studio"], [join(home, ".cache", "lm-studio", "models"), "LM Studio"],
  [join(home, "models"), "your models folder"], [join(home, ".cache", "llama.cpp"), "llama.cpp"], [join(home, ".local", "share", "nomic.ai", "GPT4All"), "GPT4All"],
];

async function walk(root: string, depth = 6): Promise<LocalFile[]> {
  const found: LocalFile[] = [];
  const into = async (dir: string, left: number) => {
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const path = join(dir, entry.name);
      // a name with a line break could end the engine's list early
      if (entry.name.startsWith(".") || /[\r\n]/.test(entry.name)) continue;
      if (entry.isDirectory()) { if (left && entry.name !== "blobs") await into(path, left - 1); }
      // Hugging Face's cache keeps links to its files
      else if (/\.gguf$/i.test(entry.name)) { const info = await stat(path).catch(() => undefined); if (info?.isFile()) found.push({ path: relative(root, path), size: info.size }); }
    }
  };
  await into(root, depth);
  return found;
}

/** "owner/model" from where a file sits: Ryoni's and LM Studio's folders, or a Hugging Face cache entry. */
export function repoOf(path: string) {
  const parts = path.split("/"), cached = parts.find(part => part.startsWith("models--"));
  if (cached) { const [, owner, ...rest] = cached.split("--"); return rest.length ? `${owner}/${rest.join("--")}` : undefined; }
  return parts.length > 2 ? `${parts[0]}/${parts[1]}` : undefined;
}

const headers = new Map<string, Promise<{ shape?: ModelShape; tools: boolean; thinking?: "switch" | "effort" }>>();
const about = (path: string, size: number) => {
  const key = `${path}:${size}`;
  if (!headers.has(key)) headers.set(key, fileHeader(path).then(header => ({ shape: shapeOf(header), ...templateOf(header["tokenizer.chat_template"]) }), () => ({ tools: false })));
  return headers.get(key)!;
};

// the engine reads these names from a list with [brackets]
const idOf = (repo: string, quant: string) => `${repo}:${quant}`.replace(/[^\w.:/+-]/g, "-");

const engineNow = () => config().llama?.tag || "system";
const isBlind = (id: string) => config().blind?.[id] === engineNow();
/** The engine refuses a whole model over a picture file it does not know. It answers without pictures instead. */
export function withoutPictures(id: string) { save({ blind: { ...config().blind, [id]: engineNow() } }, true); forget(); }

async function scan(root: string, external: string | undefined, machine: LocalMachine): Promise<Local[]> {
  const files = await walk(root), sets = new Map<string, LocalFile[]>();
  for (const file of files) { const key = repoOf(file.path) ?? dirname(file.path); sets.set(key, [...sets.get(key) ?? [], file]); }
  const found = await Promise.all([...sets.values()].flatMap(set => {
    const reader = projector(set.filter(file => isProjector(file.path)));
    return groupQuants(set).map(async (quant): Promise<Local | undefined> => {
      const first = join(root, quant.files[0].path), { shape, tools, thinking } = await about(first, quant.files[0].size);
      const repo = repoOf(quant.files[0].path), title = repo?.split("/")[1] ?? basename(first).replace(/(-\d{5}-of-\d{5})?\.gguf$/i, "");
      const id = idOf(repo ?? "file", repo ? quant.name : title), saved = config().models[id] ?? {}, eyes = isBlind(id) ? undefined : reader, vision = !!eyes && saved.vision !== false;
      return { id, name: title.replace(/[-_.]?GGUF$/i, "").replace(/-/g, " "), engine: "llama", repo, quant: repo ? quant.name : undefined, size: quant.size, folder: dirname(first), external,
        shape, tools, thinking, vision: !!eyes, projector: eyes && join(root, eyes.path), eyes: eyes?.size, files: quant.files.map(file => join(root, file.path)),
        fit: plan(id, quant.size, shape, machine, vision ? eyes!.size : 0) };
    });
  }));
  return found.filter(row => !!row) as Local[];
}

// What Ryoni chose for a model stays chosen: free memory moves all day, and a chat's window must not move with it.
// It chooses again only when the old choice would push the model off the graphics card, or far more has become free.
const rank = { gpu: 2, split: 1, ram: 1, none: 0 };
const plans = new Map<string, { key: string; context: number; kv: LocalModel["fit"]["kv"] }>();
export const dropPlan = (id: string) => plans.delete(id);
/** `only` is the one conversation format an engine offers, when there is no choice. */
export function plan(id: string, size: number, shape: ModelShape | undefined, machine: LocalMachine, eyes: number, only?: LocalModel["fit"]["kv"]) {
  const { context, kv = only, parallel = 1 } = config().models[id] ?? {}, key = JSON.stringify([size, context, kv, parallel, eyes, machine.reserve]);
  const saved = plans.get(id) ?? config().plans?.[id];
  const now = saved?.key === key ? fit(size, shape, machine, { context: saved.context, kv: saved.kv, eyes, parallel }) : undefined;
  const made = fit(size, shape, machine, { context, kv, eyes, parallel });
  if (now && rank[now.place] >= rank[made.place] && made.context <= now.context * 2) return now;
  // too big for the memory free right now is not a choice worth keeping
  if (made.place === "none") return made;
  plans.set(id, { key, context: made.context, kv: made.kv });
  save({ plans: { ...config().plans, [id]: { key, context: made.context, kv: made.kv } } }, !!now);
  return made;
}

let kept: { at: number; key: string; found: Promise<Local[]> } | undefined;
export const forget = () => { kept = undefined; };
/** Every GGUF model on this computer Ryoni can use, its own first. */
export function library(machine: LocalMachine): Promise<Local[]> {
  const roots: [string, string | undefined][] = [[modelsFolder(), undefined], ...config().folders.map((path): [string, string] => [path, "Your folder"]), ...elsewhere()];
  const key = JSON.stringify(roots);
  if (kept?.key !== key || Date.now() - kept.at > 20_000) {
    const found = Promise.all(roots.map(([root, external]) => scan(root, external, machine))).then(lists => {
      const seen = new Set<string>();
      return lists.flat().filter(row => !seen.has(row.id) && !!seen.add(row.id));
    });
    kept = { at: Date.now(), key, found };
    found.catch(forget);
  }
  return kept!.found;
}

export async function drop(model: Local, others: Local[]) {
  if (model.external) throw new OmpError(`This file belongs to ${model.external}. Delete it there.`);
  const root = modelsFolder(), files = [...model.files, ...(model.projector && !others.some(row => row.id !== model.id && row.projector === model.projector) ? [model.projector] : [])];
  for (const path of files) {
    if (!path.startsWith(root + "/")) continue;
    await rm(path, { force: true });
    // the folders it leaves empty
    for (let dir = dirname(path); dir.startsWith(root + "/"); dir = dirname(dir)) if (!await rmdir(dir).then(() => true, () => false)) break;
  }
  forget();
}
