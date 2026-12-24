import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { stripDesktopBlocks } from "../attachment-context";
import { list, record, string } from "../harness/adapter";
import { branchTo, readChat } from "../harness/chat-file";
import { OmpError } from "../harness/omp/client";
import { ompEnvironment } from "../harness/omp/environment";
import { harnessOff } from "../harness/chat-state";
import { displayUserText } from "./transcript";

const exec = promisify(execFile);

/** HTML embeds the session, not just the visible transcript, so every string in the file is scrubbed. */
const scrub = (source: string) => source.split("\n").map(line => {
  if (!line.includes("<ryoku-desktop>")) return line;
  try { return JSON.stringify(JSON.parse(line), (_key, value) => typeof value === "string" ? stripDesktopBlocks(value) : value); }
  catch { return ""; }
}).join("\n");

/** Ryoni's own notes to a running goal are hidden in the chat, so the export leaves them out too.
 *  What came after one hangs on what came before it, or the path to the last message would break. */
function withoutNotes(source: string) {
  const gone = new Map<string, string | null>();
  return source.split("\n").flatMap(line => {
    let row: { type?: string; customType?: string; id?: string; parentId?: string | null };
    try { row = JSON.parse(line); } catch { return [line]; }
    const parentId = row.parentId && gone.has(row.parentId) ? gone.get(row.parentId)! : row.parentId;
    if (row.type === "custom_message" && row.customType === "ryoni-goal" && row.id) { gone.set(row.id, parentId ?? null); return []; }
    return [parentId === row.parentId ? line : JSON.stringify({ ...row, parentId })];
  }).join("\n");
}

/** OMP finds a chat's subagent and advisor transcripts in the folder named after its file, so a copy
 *  has to bring its own. They carry the same desktop blocks: a subagent starts from the owner's turn. */
async function copyNeighbours(from: string, to: string) {
  const files = (await readdir(from).catch(() => [])).filter(name => name.endsWith(".jsonl"));
  if (!files.length) return;
  await mkdir(to, { recursive: true, mode: 0o700 });
  await Promise.all(files.map(async name => {
    await writeFile(join(to, name), scrub(await readFile(join(from, name), "utf8")), { mode: 0o600 });
  }));
}

/** Markdown is text only, so a picture or a tool run leaves a note saying that it happened. */
function markdownTurns(branch: { message?: Record<string, unknown> }[]) {
  return branch.flatMap(entry => {
    const { role, content } = record(entry.message);
    if (role !== "user" && role !== "assistant") return [];
    const parts = typeof content === "string" ? [] : list(content).map(record);
    const words = typeof content === "string" ? content : parts.filter(part => part.type === "text").map(part => string(part.text) ?? "").join("\n");
    const images = parts.filter(part => part.type === "image").length;
    const tools = role === "assistant" ? parts.filter(part => part.type === "toolCall").length : 0;
    const body = (role === "user" ? displayUserText(words) : stripDesktopBlocks(words)).trim();
    const text = [body, images ? `[${images} image${images > 1 ? "s" : ""}]` : "", tools ? `[ran ${tools} tool${tools > 1 ? "s" : ""}]` : ""]
      .filter(Boolean).join("\n\n");
    return text ? [`## ${role === "user" ? "You" : "Reply"}\n\n${text}`] : [];
  });
}

/** OMP exports the branch that ends at a file's last entry, so the copy keeps only the path to the leaf in view.
 *  Ancestors are always written before the leaf, so it stays last. */
function onBranch(source: string, leaf: string) {
  const parent = new Map<string, string | null>();
  for (const line of source.split("\n")) {
    try { const value = JSON.parse(line); if (typeof value?.id === "string") parent.set(value.id, value.parentId ?? null); } catch {}
  }
  if (!parent.has(leaf)) return source;
  const path = new Set<string>();
  for (let id: string | null | undefined = leaf; id && !path.has(id); id = parent.get(id)) path.add(id);
  return source.split("\n").filter(line => {
    try { const value = JSON.parse(line); return typeof value?.id !== "string" || path.has(value.id); } catch { return true; }
  }).join("\n");
}

export async function exportChat(path: string, cwd: string, output: string, nativeHtml?: () => Promise<unknown>, leaf?: string) {
  if (output.toLowerCase().endsWith(".md")) {
    const { entries, branch } = await readChat(path);
    const turns = markdownTurns(leaf ? branchTo(entries, leaf) : branch);
    await writeFile(output, `${turns.join("\n\n")}\n`, { mode: 0o600 });
    return;
  }
  const source = await readFile(path, "utf8");
  const render = (input: string) => (harnessOff("omp") ? Promise.reject(new Error("off")) : exec("omp", ["--export", input, output], { env: ompEnvironment(cwd), timeout: 30_000 }))
    .catch(() => { throw new OmpError("This kind of export uses OMP, which is missing or turned off. Export as Markdown instead."); });
  if (!source.includes("<ryoku-desktop>") && !source.includes('"ryoni-goal"')) { await (nativeHtml ? nativeHtml() : render(path)); return; }
  const dir = await mkdtemp(join(tmpdir(), "ryoni-export-"));
  try {
    const copy = join(dir, basename(path));
    await writeFile(copy, scrub(withoutNotes(leaf ? onBranch(source, leaf) : source)), { mode: 0o600 });
    await copyNeighbours(`${dirname(path)}/${basename(path).replace(/\.jsonl$/, "")}`, `${dir}/${basename(path).replace(/\.jsonl$/, "")}`);
    await render(copy);
  } finally { await rm(dir, { recursive: true, force: true }); }
}
