import { fit, groupQuants, isProjector, recommend, roughSize, type LocalFile, type LocalHit, type LocalMachine, type LocalPick, type LocalRepo, type ModelShape } from "../../../desktop/src/harness/local-api";
import { list, record, string } from "../harness/adapter";
import { OmpError } from "../harness/omp/client";
import { readHeader, shapeOf, templateOf } from "./gguf";
import { config } from "./store";

export const hubUrl = () => (process.env.RYONI_HUB_URL || "https://huggingface.co").replace(/\/+$/, "");
export const hubHeaders = (): Record<string, string> => { const { token } = config(); return token ? { authorization: `Bearer ${token}` } : {}; };
export const isRepo = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9][\w.-]{0,95}\/[A-Za-z0-9][\w.-]{0,95}$/.test(value) && !value.includes("..");
// a path from the listing becomes a path on this disk
const safePath = (path: string) => /^[\w][\w.+@ ()-]*(\/[\w][\w.+@ ()-]*){0,4}$/.test(path) && !path.includes("..");
export const fileUrl = (repo: string, path: string) => `${hubUrl()}/${repo}/resolve/main/${path.split("/").map(encodeURIComponent).join("/")}`;

async function ask(path: string): Promise<unknown> {
  let reply: Response;
  try { reply = await fetch(hubUrl() + path, { headers: hubHeaders(), signal: AbortSignal.timeout(20_000) }); }
  catch { throw new OmpError("Could not reach Hugging Face. Check the connection and try again."); }
  if (reply.status === 401 || reply.status === 403) throw new OmpError(config().token ? "Hugging Face refused the access token. Check it under Engine and settings." : "Hugging Face needs an access token for this model. Add one under Engine and settings.");
  if (reply.status === 404) throw new OmpError("Hugging Face has no such model.");
  if (reply.status === 429) throw new OmpError("Hugging Face is limiting requests from this connection. Wait a few minutes, or add an access token under Engine and settings.");
  if (!reply.ok) throw new OmpError(`Hugging Face answered ${reply.status}. Try again in a moment.`);
  return reply.json().catch(() => { throw new OmpError("Hugging Face sent an answer Ryoni could not read."); });
}

const wanted = ["gguf", "downloads", "likes", "tags", "gated", "lastModified", "pipeline_tag"].map(name => `expand[]=${name}`).join("&");
// picture, sound and video makers are GGUF files too, and none of them can chat
const chats = (row: Record<string, unknown>) => { const kind = string(row.pipeline_tag); return !kind || /text-generation|text-to-text|any-to-any|conversational|question/.test(kind); };

export function hit(value: unknown, machine?: LocalMachine): LocalHit | undefined {
  const row = record(value), repo = string(row.id), gguf = record(row.gguf);
  if (!isRepo(repo) || !chats(row)) return undefined;
  const [author, title] = repo.split("/"), tags = list(row.tags).map(String), template = templateOf(gguf.chat_template);
  const params = typeof gguf.total === "number" && gguf.total > 1e6 ? gguf.total : undefined;
  const name = title.replace(/[-_.]?GGUF$/i, "").replace(/-/g, " ");
  const moe = /\d+x[\d.]+B|\bA\d+(\.\d+)?B\b|moe/i.test(name) || /moe|gpt-oss/i.test(string(gguf.architecture) ?? "");
  const context = typeof gguf.context_length === "number" ? gguf.context_length : undefined;
  return { repo, name, author, params, context, moe, downloads: Number(row.downloads) || 0, updated: string(row.lastModified), gated: !!row.gated,
    tools: template.tools, thinking: !!template.thinking, vision: string(row.pipeline_tag) === "image-text-to-text" || tags.includes("image-text-to-text"),
    place: params && machine ? fit(roughSize(params), undefined, machine).place : undefined };
}

export async function search(query: string, machine: LocalMachine): Promise<LocalHit[]> {
  const words = query.trim().replace(/^https?:\/\/huggingface\.co\//, "").replace(/\/(tree|blob)\/.*$/, "").slice(0, 120);
  // a pasted address or a full name goes straight to that model
  if (isRepo(words)) {
    const one = await ask(`/api/models/${words}?${wanted}`).then(row => hit(row, machine), () => undefined);
    if (one) return [one];
  }
  const rows = list(await ask(`/api/models?filter=gguf&search=${encodeURIComponent(words.replace("/", " "))}&sort=downloads&limit=40&${wanted}`));
  return rows.flatMap(row => hit(row, machine) ?? []);
}

/** The memory shape from the first bytes of a remote file: the settings come before the word list. */
async function remoteShape(repo: string, path: string): Promise<ModelShape | undefined> {
  try {
    const reply = await fetch(fileUrl(repo, path), { headers: { ...hubHeaders(), range: "bytes=0-65535" }, signal: AbortSignal.timeout(20_000) });
    if (!reply.ok || !reply.body) return undefined;
    const parts: Uint8Array[] = [];
    let size = 0;
    for await (const part of reply.body as unknown as AsyncIterable<Uint8Array>) { parts.push(part); if ((size += part.length) >= 65_536) break; }
    return shapeOf(readHeader(Buffer.concat(parts), true));
  } catch { return undefined; }
}

const known = new Map<string, { at: number; found: Promise<Found> }>();
interface Found { hit: LocalHit; files: LocalFile[]; shape?: ModelShape; license?: string; arch?: string }
function find(repo: string): Promise<Found> {
  const kept = known.get(repo);
  if (kept && Date.now() - kept.at < 10 * 60_000) return kept.found;
  const found = (async () => {
    const [about, tree] = await Promise.all([ask(`/api/models/${repo}?${wanted}`), ask(`/api/models/${repo}/tree/main?recursive=true`)]);
    const row = hit({ ...record(about), pipeline_tag: undefined });
    if (!row) throw new OmpError("Hugging Face has no such model.");
    const files = list(tree).map(record).flatMap((item): LocalFile[] => {
      const path = string(item.path), sha256 = string(record(item.lfs).oid);
      return item.type === "file" && path && safePath(path) && typeof item.size === "number" && item.size > 0 ? [{ path, size: item.size, ...(sha256 && /^[0-9a-f]{64}$/.test(sha256) ? { sha256 } : {}) }] : [];
    });
    const smallest = groupQuants(files)[0]?.files[0];
    return { hit: row, files, shape: smallest && await remoteShape(repo, smallest.path), arch: string(record(record(about).gguf).architecture),
      license: list(record(about).tags).map(String).find(tag => tag.startsWith("license:"))?.slice(8) };
  })();
  known.set(repo, { at: Date.now(), found });
  found.catch(() => known.delete(repo));
  return found;
}

/** The picture reader that goes with a model: the 16-bit one, which every engine build can run. */
export const projector = (files: LocalFile[]) => files.filter(file => isProjector(file.path))
  .sort((a, b) => Number(/F16/i.test(b.path) && !/BF16/i.test(b.path)) - Number(/F16/i.test(a.path) && !/BF16/i.test(a.path)) || a.size - b.size)[0];

export async function repoDetail(repo: string, machine: LocalMachine, here: (quant: string) => boolean): Promise<LocalRepo> {
  if (!isRepo(repo)) throw new OmpError("Choose a model from the list.");
  const { hit: row, files, shape, license, arch } = await find(repo);
  const eyes = projector(files);
  const quants = groupQuants(files).map(quant => ({ ...quant, fit: fit(quant.size, shape, machine, { eyes: eyes?.size }), here: here(quant.name) || undefined }));
  const moe = shape?.moe ?? row.moe, best = recommend(quants, moe);
  return { ...row, moe, context: shape?.context ?? row.context, vision: !!eyes, arch, license, shape, projector: eyes, quants: quants.map(quant => ({ ...quant, recommended: quant === best || undefined })) };
}

/** The files one size needs, from the publisher's list rather than from the page's request. */
export async function filesFor(repo: string, name: string) {
  if (!isRepo(repo)) throw new OmpError("Choose a model from the list.");
  const { hit: row, files } = await find(repo), quant = groupQuants(files).find(item => item.name === name);
  if (!quant) throw new OmpError("This size is gone. Open the model again.");
  const eyes = projector(files);
  return { title: `${row.name} ${quant.name}`, files: [...quant.files, ...(eyes ? [eyes] : [])] };
}

let picked: { at: number; rows: Promise<LocalHit[]> } | undefined;
/**
 * What to try first here. The list is Unsloth's own builds, by what people use now: they cover every
 * open model of note and publish each one in every size. Only models that can use tools make sense in Ryoni.
 */
export async function picks(machine: LocalMachine): Promise<LocalPick[]> {
  if (!picked || Date.now() - picked.at > 3600_000) {
    const rows = Promise.all(["trendingScore", "downloads"].map(sort => ask(`/api/models?author=unsloth&filter=gguf&sort=${sort}&limit=60&${wanted}`)))
      .then(lists => { const seen = new Set<string>(); return lists.flatMap(rows => list(rows)).flatMap(row => hit(row) ?? []).filter(row => row.tools && !row.gated && !seen.has(row.repo) && !!seen.add(row.repo)); });
    picked = { at: Date.now(), rows };
    rows.catch(() => { picked = undefined; });
  }
  const rows = await picked.rows, year = Date.now() - 365 * 86_400_000;
  const close = rows.filter(row => row.params && !/abliterat|uncensor|med|embed|rerank|guard|ocr/i.test(row.repo) && (!row.updated || Date.parse(row.updated) > year))
    .filter(row => fit(roughSize(row.params!), undefined, machine).place !== "none").slice(0, 24);
  const fitted = (await Promise.all(close.map(async (row): Promise<LocalPick | undefined> => {
    const detail = await repoDetail(row.repo, machine, () => false).catch(() => undefined), best = detail?.quants.find(quant => quant.recommended);
    return detail && best && best.bits >= 3 && best.fit.context >= 16_384 && (!best.fit.tight || best.fit.place === "gpu") ? { ...row, moe: detail.moe, context: detail.context, vision: detail.vision, quant: best.name, size: best.size, fit: best.fit, why: "" } : undefined;
  }))).filter(row => !!row) as LocalPick[];
  return choosePicks(fitted);
}

/** One list from many: the most able on the card, a larger one that shares, and a small quick one. */
export function choosePicks(rows: LocalPick[]) {
  const out: LocalPick[] = [], bySize = [...rows].sort((a, b) => (b.params ?? 0) - (a.params ?? 0));
  // "Qwen3.5 9B" and "gemma 4 E4B it qat" are families: one row each
  const family = (row: LocalPick) => row.name.toLowerCase().replace(/[\d.]+b\b.*/, "").replace(/[^a-z]/g, "").slice(0, 8);
  const add = (row: LocalPick | undefined, why: string) => { if (row && !out.some(item => item.repo === row.repo)) out.push({ ...row, why }); };
  const fast = bySize.filter(row => row.fit.place === "gpu"), shared = bySize.filter(row => row.fit.place === "split" && row.moe), rest = bySize.filter(row => row.fit.place !== "gpu");
  add(fast[0], "The most able one your graphics card holds");
  add(fast.find(row => family(row) !== family(fast[0])), "A second opinion, also all on the graphics card");
  add(shared[0], "Larger, and still quick when it shares with system memory");
  add(shared.find(row => family(row) !== family(shared[0])), "Another large one that shares well");
  add(fast.filter(row => (row.params ?? 0) < 6e9 && row.repo !== fast[0]?.repo)[0], "Small and quick, leaves memory for other apps");
  if (!out.length) { add(rest[0], "The most able one this computer can run"); add(rest.at(-1), "The quickest one here"); }
  return out;
}
