import { fit, recommend, roughSize, type FittedQuant, type LocalHit, type LocalMachine, type LocalRepo, type ModelShape, type Place } from "../../../desktop/src/harness/local-api";
import { list, record, string } from "../harness/adapter";
import { OmpError } from "../harness/omp/client";
import { readHeader, shapeOf } from "./gguf";
import { site } from "./ollama";

// ollama.com offers its library as pages only, so this reads the two that list models and sizes. A full name like
// "qwen3.5:9b" also works without them, through the registry Ollama itself downloads from.
const registry = () => (process.env.RYONI_OLLAMA_REGISTRY || "https://registry.ollama.ai").replace(/\/+$/, "");
const repoName = /^\w[\w.-]{0,79}\/\w[\w.-]{0,79}$/;

async function page(path: string) {
  const reply = await fetch(site() + path, { signal: AbortSignal.timeout(20_000) }).catch(() => undefined);
  if (reply?.status === 404) throw new OmpError("Ollama’s library has no such model.");
  if (!reply?.ok) throw new OmpError("Could not reach ollama.com. Check the connection and try again.");
  return reply.text();
}
const plain = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/&#39;|&apos;/g, "’").replace(/&quot;/g, "\"").replace(/&(?:lt|gt);/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

/** "27b", "e4b", "8x7b" and "350m" as a number of parameters. */
export const paramsOf = (size: string) => { const [, times = "1", count, unit] = /^e?(?:(\d+)x)?([\d.]+)([bm])$/.exec(size) ?? []; return count ? Number(times) * Number(count) * (unit === "b" ? 1e9 : 1e6) : 0; };
const order: Record<Place, number> = { gpu: 3, split: 2, ram: 1, none: 0 };

export function readHits(html: string, machine: LocalMachine): LocalHit[] {
  return html.split(/<li\b/).slice(1).flatMap((item): LocalHit[] => {
    const repo = /<a href="\/([\w.-]+\/[\w.-]+)"/.exec(item)?.[1];
    if (!repo || !repoName.test(repo)) return [];
    const labels = [...item.matchAll(/>\s*([\w.]+)\s*</g)].map(found => found[1]), has = (label: string) => labels.includes(label);
    // these answer no chat
    if (has("embedding") && !has("tools")) return [];
    const sizes = [...new Set(labels.filter(paramsOf))].sort((a, b) => paramsOf(a) - paramsOf(b));
    // the largest size in the best place this computer has for it
    const best = sizes.map(size => ({ size, place: fit(roughSize(paramsOf(size)), undefined, machine).place })).sort((a, b) => order[b.place] - order[a.place] || paramsOf(b.size) - paramsOf(a.size))[0];
    const [owner, name] = repo.split("/");
    return [{ repo, name, author: owner === "library" ? "" : owner, params: best && paramsOf(best.size), place: best?.place, sizes, about: plain(/<p\b[^>]*>([\s\S]*?)<\/p>/.exec(item)?.[1] ?? "").slice(0, 240) || undefined,
      downloads: Number(/title="([\d,]+) downloads"/.exec(item)?.[1].replaceAll(",", "")) || 0, gated: false, tools: has("tools"), thinking: has("thinking"), vision: has("vision"), cloud: has("cloud") || undefined, moe: false }];
  });
}

/** "qwen3.5", "qwen3.5:9b", "maker/model" or a link to one of them, as the page to open and the size asked for. */
export function named(text: string) {
  const [, path, tag] = /^(?:https?:\/\/(?:www\.)?ollama\.com\/|ollama (?:run|pull) )?((?:[\w.-]+\/)?[\w.-]+)(?::([\w.-]+))?(?:\/tags)?$/.exec(text.trim()) ?? [];
  return path ? { repo: path.includes("/") ? path : `library/${path}`, tag } : undefined;
}
export async function search(query: string, machine: LocalMachine): Promise<LocalHit[]> {
  const words = query.trim().slice(0, 120), one = named(words);
  // a link or a full name goes straight to that model
  if (one && /[:/]/.test(words)) {
    const found = await sizes(one.repo, one.tag).catch(() => []);
    if (found.length) return [{ repo: one.repo, name: one.repo.split("/")[1], author: one.repo.startsWith("library/") ? "" : one.repo.split("/")[0], downloads: 0, gated: false, tools: true, thinking: false, vision: found.some(row => row.eyes), moe: false, cloud: found.some(row => row.cloud) || undefined }];
  }
  return readHits(await page(`/search?q=${encodeURIComponent(one?.repo.split("/")[1] ?? words)}`), machine);
}
/** What ollama.com shows first, with the models that only run on its servers after those that run here. */
export const popular = async (machine: LocalMachine) => { const servers = (row: LocalHit) => Number(!!row.cloud && !row.sizes?.length); return readHits(await page("/search"), machine).filter(row => row.tools).sort((a, b) => servers(a) - servers(b)); };

interface Size { tag: string; digest: string; size: number; context: number; cloud: boolean; eyes: boolean; bits: number }
const units: Record<string, number> = { MB: 1e6, GB: 1e9, TB: 1e12 };
export function readSizes(html: string, repo: string): Size[] {
  const found = new Map<string, Size>();
  for (const block of html.split(`<a href="/${repo}:`).slice(1)) {
    const tag = block.slice(0, block.indexOf("\"")), text = plain(block.slice(block.indexOf(">") + 1)), digest = /\b[0-9a-f]{12}\b/.exec(text)?.[0];
    if (!digest || !/^[\w.-]{1,80}$/.test(tag)) continue;
    // each size is on the page twice, once for narrow windows
    const about = text.slice(0, 160), [, amount, unit] = /([\d.]+)\s?(MB|GB|TB)\b/.exec(about) ?? [], [, length, scale] = /([\d.]+)([KM]) context/.exec(about) ?? [];
    const cloud = /(?:^|-)cloud$/.test(tag);
    // sizes for Apple's MLX need an engine that Ollama for Linux does not bring
    if (!amount && !cloud || !length || /mlx|mxfp|nvfp/i.test(tag)) continue;
    const bits = Number(/(?:q|int|fp|bf)(\d+)/i.exec(tag)?.[1] ?? 0);
    const row: Size = { tag, digest, size: cloud ? 0 : Number(amount) * units[unit], context: Math.round(Number(length) * (scale === "M" ? 1024 ** 2 : 1024)), cloud, eyes: /Image/.test(about), bits };
    const twin = found.get(digest);
    // "9b", "latest" and "9b-q4_K_M" can be one file: the shortest name that says something stays
    if (!twin) found.set(digest, row);
    else found.set(digest, { ...(twin.tag === "latest" || row.tag !== "latest" && row.tag.length < twin.tag.length ? row : twin), bits: twin.bits || bits });
  }
  return [...found.values()];
}
const kept = new Map<string, { at: number; found: Promise<Size[]> }>();
async function sizes(repo: string, tag?: string) {
  let now = kept.get(repo);
  if (!now || Date.now() - now.at > 10 * 60_000) {
    kept.set(repo, now = { at: Date.now(), found: page(`/${repo}/tags`).then(html => readSizes(html, repo)) });
    now.found.catch(() => kept.delete(repo));
  }
  const found = await now.found;
  if (tag && !found.some(row => row.tag === tag)) {
    const { size } = await manifest(repo, tag);
    if (size) found.push({ tag, digest: "none", size, context: 0, cloud: false, eyes: false, bits: 0 });
  }
  return found;
}
async function manifest(repo: string, tag: string) {
  const reply = await fetch(`${registry()}/v2/${repo}/manifests/${tag}`, { signal: AbortSignal.timeout(20_000) });
  const layers = reply.ok ? list(record(await reply.json()).layers).map(record) : [];
  return { size: layers.reduce((sum, row) => sum + (Number(row.size) || 0), 0), model: string(layers.find(row => String(row.mediaType).endsWith(".image.model"))?.digest) };
}

/** The memory a conversation takes, from the first bytes of the file Ollama would download. */
const shapes = new Map<string, Promise<ModelShape | undefined>>();
function shape(repo: string, tag: string) {
  const key = `${repo}:${tag}`;
  if (!shapes.has(key)) shapes.set(key, (async () => {
    const { model: digest } = await manifest(repo, tag);
    if (!digest || !/^sha256:[0-9a-f]{64}$/.test(digest)) return undefined;
    const reply = await fetch(`${registry()}/v2/${repo}/blobs/${digest}`, { headers: { range: "bytes=0-65535" }, signal: AbortSignal.timeout(20_000) });
    if (!reply.ok || !reply.body) return undefined;
    const parts: Uint8Array[] = [];
    let size = 0;
    for await (const part of reply.body as unknown as AsyncIterable<Uint8Array>) { parts.push(part); if ((size += part.length) >= 65_536) break; }
    return shapeOf(readHeader(Buffer.concat(parts), true));
  })().catch(() => { shapes.delete(key); return undefined; }));
  return shapes.get(key)!;
}

export async function detail(repo: string, machine: LocalMachine, here: (tag: string, digest: string) => boolean): Promise<LocalRepo> {
  if (!repoName.test(repo)) throw new OmpError("Choose a model from the list.");
  const rows = await sizes(repo), [owner, name] = repo.split("/");
  // "9b", "9b-q4_K_M" and "9b-q8_0" are one model and take the same memory for a conversation
  const model = (row: Size) => row.tag.split("-")[0], groups = new Map<string, Size>();
  for (const row of rows) if (!row.cloud && (groups.get(model(row))?.size ?? Infinity) > row.size) groups.set(model(row), row);
  const known = new Map(await Promise.all([...groups].slice(0, 12).map(async ([key, row]) => [key, await shape(repo, row.tag)] as const)));
  const quants = rows.map((row): FittedQuant & { here?: boolean; cloud?: boolean; moe?: boolean } => ({ name: row.tag, size: row.size, files: [], bits: row.bits, here: here(row.tag, row.digest) || undefined, ...(row.cloud
    ? { cloud: true, fit: { place: "split" as const, context: row.context, kv: "f16" as const, need: 0, onGpu: 0 } }
    : { moe: known.get(model(row))?.moe, fit: fit(row.size, known.get(model(row)) ?? { arch: "", context: row.context, perToken: row.size / 60_000 }, machine, { kv: "f16" }) }) }));
  // a plain name like "9b" is the 4-bit file Ollama suggests for that size; names with more in them are variants of it
  const own = quants.filter(row => !row.cloud), sized = own.map(row => ({ ...row, bits: row.bits || 4 }));
  const pick = (rows: typeof sized) => recommend(rows, rows.some(row => row.moe && row.fit.place === "split")), best = pick(sized.filter(row => !row.name.includes("-"))) ?? pick(sized);
  own.sort((a, b) => a.size - b.size);
  return { repo, name, author: owner === "library" ? "" : owner, downloads: 0, gated: false, tools: true, thinking: false, vision: rows.some(row => row.eyes), moe: false,
    quants: [...own.map(({ moe: _moe, ...row }) => ({ ...row, recommended: row.name === best?.name || undefined })), ...quants.filter(row => row.cloud)] };
}
/** What a size weighs, before it is fetched. */
export const sizeOf = async (repo: string, tag: string) => (await sizes(repo)).find(row => row.tag === tag);
