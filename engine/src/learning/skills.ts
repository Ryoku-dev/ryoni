import { createHash, randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { lstat, mkdir, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { basename, dirname, join, sep } from "node:path";
import type { LearnedScope, LearnedSkill } from "../../../desktop/src/learning-api";
import { changedMeanwhile } from "../../../desktop/src/shared-memory-api";
import { OmpError } from "../harness/omp/client";
import { engineHome } from "../paths";
import { control, hasSecret } from "./ground";
import { edited, record, type Source } from "./notes";
import { saveState, state, type SavedItem } from "./state";

// Learned skills never share a folder with the owner's own, so nothing here can touch those.
const root = join(engineHome, "learned-skills");
export const builtInSkills = join(dirname(process.argv[1] ?? ""), "..", "skills-native");
const nameRule = /^[a-z0-9][a-z0-9-]{0,63}$/;
const bodyMost = 12 * 1024, activeMost = 25, unusedFor = 30 * 24 * 60 * 60_000;

export interface SkillAt { name: string; scope: LearnedScope; cwd?: string }
const folderOf = ({ scope, cwd }: Pick<SkillAt, "scope" | "cwd">) => {
  if (scope !== "project") return scope;
  if (!cwd) throw new OmpError("Choose the project of this skill.");
  return `project-${createHash("sha256").update(cwd).digest("hex").slice(0, 20)}`;
};
const keyOf = (at: SkillAt) => `${folderOf(at)}/${at.name}`;
const fileOf = (key: string, archived = false) => join(root, ...(archived ? ["archive"] : []), key, "SKILL.md");
// Undo and "edited since" need the exact file, so this one keeps its whitespace.
const hashOf = (text: string) => createHash("sha256").update(text).digest("hex");

function read(key: string, archived = false) { try { return readFileSync(fileOf(key, archived), "utf8"); } catch { return undefined; } }
function parse(text: string) {
  const [, head = "", body = text] = /^---\n([\s\S]*?)\n---\n+([\s\S]*)$/.exec(text) ?? [];
  const raw = /^description:\s*(.*)$/m.exec(head)?.[1].trim() ?? "";
  let description = raw;
  try { if (raw.startsWith('"')) description = String(JSON.parse(raw)); } catch { /* The owner's own quoting. Shown as it is. */ }
  return { description, body: body.trim() };
}
const fileText = (name: string, description: string, body: string) => `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n${body.trim()}\n`;

/** Refuses a link anywhere on the way: a skill folder must not lead a write into another place. */
async function plainPath(path: string) {
  for (let at = path; at.startsWith(root); at = dirname(at)) {
    const info = await lstat(at).catch(() => undefined);
    if (info && (info.isSymbolicLink() || at === path && info.isFile() && info.nlink > 1)) throw new OmpError("This skill folder is a link, so Ryoni left it alone.");
  }
}

async function write(key: string, text: string) {
  const path = fileOf(key);
  await plainPath(path);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = join(dirname(path), `.${randomUUID()}.new`);
  await writeFile(temporary, text, { mode: 0o600, flag: "wx" });
  await rename(temporary, path);
}

async function remove(key: string, archived = false) {
  await plainPath(fileOf(key, archived));
  await rm(fileOf(key, archived), { force: true });
  await rmdir(dirname(fileOf(key, archived))).catch(() => undefined);
}

export function skillText({ name, description, body }: { name: unknown; description: unknown; body: unknown }) {
  if (typeof name !== "string" || !nameRule.test(name)) throw new OmpError("Use a skill name of lowercase letters, numbers and hyphens.");
  const line = typeof description === "string" ? description.replace(/[\s`<>]+/g, " ").trim() : "";
  if (!line || line.length > 160 || control.test(line)) throw new OmpError("Describe the skill in one line of up to 160 characters.");
  // A model often repeats the header it saw in another skill.
  const text = typeof body === "string" ? body.replace(/^\s*---\n[\s\S]*?\n---\n+/, "").replace(/\r\n?/g, "\n").trim() : "";
  if (!text || Buffer.byteLength(text) > bodyMost || control.test(text)) throw new OmpError("A skill needs a text of up to 12 KB.");
  if (hasSecret(`${line}\n${text}`)) throw new OmpError("A skill cannot hold a password, token or key.");
  return fileText(name, line, text);
}

/** Every skill name a chat could already load. The owner's folders come from the caller. */
function taken(folders: string[]) {
  return new Set([...folders, builtInSkills].flatMap(folder => { try { return readdirSync(folder); } catch { return []; } }).map(name => basename(name, ".md").toLowerCase()));
}

function keys(archived = false) {
  const base = archived ? join(root, "archive") : root;
  const list = (path: string) => { try { return readdirSync(path, { withFileTypes: true }).filter(row => row.isDirectory()).map(row => row.name); } catch { return []; } };
  return list(base).filter(scope => /^(?:chat|code|project-[a-f0-9]{20})$/.test(scope))
    .flatMap(scope => list(join(base, scope)).filter(name => nameRule.test(name) && existsSync(join(base, scope, name, "SKILL.md"))).map(name => `${scope}/${name}`));
}

export function learnedSkills(): LearnedSkill[] {
  return [false, true].flatMap(archived => keys(archived).map(key => {
    const text = read(key, archived) ?? "", saved = state.skills[key], [folder, name] = key.split("/");
    return { name, scope: folder.startsWith("project-") ? "project" as const : folder as "chat" | "code", cwd: saved?.cwd, description: parse(text).description.slice(0, 160), uses: saved?.uses ?? 0,
      usedAt: saved?.usedAt, at: saved?.at ?? 0, edited: saved?.hash !== hashOf(text) || undefined, archived: archived || undefined };
  })).sort((left, right) => (right.usedAt ?? right.at) - (left.usedAt ?? left.at));
}

/** The learned skills a review of this chat may read and update. */
export const skillsFor = (places: Omit<SkillAt, "name">[]) => {
  const folders = places.map(folderOf);
  return keys().filter(key => folders.includes(key.split("/")[0])).map(key => {
    const text = read(key) ?? "";
    return { key, name: key.split("/")[1], ...parse(text), own: state.skills[key]?.hash === hashOf(text) };
  });
};

/** Creates or updates a learned skill. Owner-edited ones and names in use elsewhere are refused. */
export async function learnSkill(at: SkillAt, input: { description: unknown; body: unknown }, source: Source, ownerFolders: string[]) {
  const text = skillText({ name: at.name, ...input }), key = keyOf(at), before = read(key);
  if (before === undefined) {
    if (taken(ownerFolders).has(at.name) || [...keys(), ...keys(true)].some(other => other.split("/")[1] === at.name)) throw new OmpError("Another skill already has this name.");
    if (keys().filter(other => other.startsWith(`${folderOf(at)}/`)).length >= activeMost) throw new OmpError("There are already 25 learned skills here.");
  } else if (state.skills[key]?.hash !== hashOf(before)) throw new OmpError("The owner changed this skill.");
  if (before === text) return;
  await write(key, text);
  const now = Date.now(), previous = state.skills[key];
  state.skills[key] = { ...previous, uses: previous?.uses ?? 0, at: now, hash: hashOf(text), cwd: at.scope === "project" ? at.cwd : undefined };
  const item = record({ kind: "skill", action: before === undefined ? "create" : "update", store: "skill", title: at.name, before, after: text, ...source, cwd: at.scope === "project" ? at.cwd : source.cwd });
  item.skill = key;
  await saveState();
  return item;
}

export async function undoSkill(item: SavedItem) {
  const key = item.skill!;
  if (read(key) !== item.after) throw new OmpError(edited);
  if (item.before === undefined) { await remove(key); delete state.skills[key]; return; }
  await write(key, item.before);
  state.skills[key] = { ...state.skills[key], hash: hashOf(item.before) };
}

/** The owner's own actions on a learned skill in Settings. */
export async function skillAction(action: "read" | "save" | "archive" | "restore" | "delete", at: SkillAt, input: { body?: string; description?: string; expected?: string } = {}) {
  if (!nameRule.test(at.name) || !["chat", "code", "project"].includes(at.scope)) throw new OmpError("This skill is unavailable.");
  const key = keyOf(at), archived = !existsSync(fileOf(key)), text = read(key, archived);
  if (text === undefined) throw new OmpError("This skill is unavailable.");
  if (action === "save") {
    // The recorded hash stays as it was. The file no longer matches it, and that is what "edited" means.
    if (archived) throw new OmpError("Restore this skill before you edit it.");
    if (input.expected !== undefined && input.expected !== parse(text).body) throw new OmpError(changedMeanwhile);
    await write(key, skillText({ name: at.name, description: input.description ?? parse(text).description, body: input.body }));
  } else if (action === "delete") { await remove(key, archived); delete state.skills[key]; }
  else if (action === "archive" && !archived || action === "restore" && archived) await move(key, action === "archive");
  await saveState();
  const row = learnedSkills().find(skill => skill.name === at.name && !!skill.archived === !existsSync(fileOf(key)) && skill.scope === at.scope && (at.scope !== "project" || skill.cwd === at.cwd));
  return row && { ...row, body: parse(read(key, row.archived) ?? "").body };
}

async function move(key: string, archive: boolean) {
  const from = dirname(fileOf(key, !archive)), to = dirname(fileOf(key, archive));
  if (existsSync(to)) throw new OmpError("A skill with this name is already there.");
  if (!archive && keys().filter(other => other.split("/")[0] === key.split("/")[0]).length >= activeMost) throw new OmpError("There are already 25 learned skills here. Archive one first.");
  await plainPath(fileOf(key, !archive)); await plainPath(fileOf(key, archive));
  await mkdir(dirname(to), { recursive: true, mode: 0o700 });
  await rename(from, to);
  // A restored skill gets its full 30 days again.
  if (!archive && state.skills[key]) state.skills[key].usedAt = Date.now();
}

/** Puts away what nobody used for 30 days. The files stay, and Settings can bring one back. */
export async function archiveUnused(now = Date.now()) {
  let moved = 0;
  for (const key of keys()) {
    const saved = state.skills[key];
    if (!saved || saved.hash !== hashOf(read(key) ?? "") || now - Math.max(saved.at, saved.usedAt ?? 0) < unusedFor) continue;
    await move(key, true).then(() => { moved++; }, () => undefined);
  }
  if (moved) await saveState();
}

// What a chat loads.
/** Handed to the harness beside the owner's skill folders. */
export const learnedFolders = (places: Omit<SkillAt, "name">[]) => places.map(place => join(root, folderOf(place))).filter(existsSync);
export const isLearnedFolder = (path: string) => path.startsWith(root + sep);

export function skillUsed(path: string) {
  if (!isLearnedFolder(path)) return;
  const saved = state.skills[path.slice(root.length + 1).split(sep).slice(0, 2).join("/")];
  if (!saved) return;
  saved.uses++; saved.usedAt = Date.now();
  void saveState();
}

/** One short line each, most used first, and never more than a page of them. */
export function learnedList(skills: { name: string; description: string; filePath: string }[]) {
  const uses = (path: string) => state.skills[path.slice(root.length + 1).split(sep).slice(0, 2).join("/")]?.uses ?? 0;
  let left = 2000;
  const lines = [...skills].sort((a, b) => uses(b.filePath) - uses(a.filePath)).map(skill => `- ${skill.name}: ${skill.description.slice(0, 100)}`).filter(line => (left -= line.length) > 0);
  return lines.length ? `Guides you learned with this user. Before work one fits, load it with skill:\n${lines.join("\n")}` : "";
}
