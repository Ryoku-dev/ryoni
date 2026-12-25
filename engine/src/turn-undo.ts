// Undo for a turn's file changes. Before a message goes out, the project folder as it is on disk is
// written into Git's object store as a tree and held under refs/ryoni/turn/<chat>. Undo puts the files
// that changed since then back, and keeps what it replaced under refs/ryoni/redo/<chat>.
import { execFile } from "node:child_process";
import { copyFile, lstat, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import type { TurnChanges } from "../../desktop/src/workspace-tools-api";
import { OmpError } from "./harness/omp/client";
import { projectDirectory } from "./projects/projects";

const exec = promisify(execFile);
const identity = { GIT_AUTHOR_NAME: "Ryoni", GIT_AUTHOR_EMAIL: "ryoni@localhost", GIT_COMMITTER_NAME: "Ryoni", GIT_COMMITTER_EMAIL: "ryoni@localhost" };
// ponytail: a new file over this size is left out of the snapshot, so undo does not remove it. Raise it if that bites.
const bigFile = 5 * 1024 * 1024;
const fileLimit = 400;

async function git(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  return (await exec("git", ["--no-pager", "-c", "core.fsmonitor=false", "-c", "core.quotePath=false", ...args],
    { cwd, timeout: 9000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", ...env } })).stdout.trim();
}

const ref = (kind: "turn" | "redo", chatId: string) => {
  if (!/^[a-z0-9][a-z0-9-]{5,89}$/i.test(chatId)) throw new OmpError("Choose a conversation.");
  return `refs/ryoni/${kind}/${chatId}`;
};

/** The folder as it is on disk, as a commit nothing points to but our ref. Uses its own index, so the owner's staging is untouched. */
async function capture(cwd: string) {
  const work = await mkdtemp(join(tmpdir(), "ryoni-undo-"));
  try {
    const index = join(work, "index");
    await copyFile(await git(cwd, ["rev-parse", "--path-format=absolute", "--git-path", "index"]), index).catch(() => undefined);
    const fresh = (await git(cwd, ["ls-files", "--others", "--exclude-standard", "-z", "--", "."])).split("\0").filter(Boolean);
    const sizes = await Promise.all(fresh.slice(0, 4000).map(file => lstat(join(cwd, file)).then(info => info.size, () => 0)));
    const skipped = fresh.filter((_, at) => (sizes[at] ?? 0) > bigFile).slice(0, 200);
    await git(cwd, ["add", "-A", "--", ".", ...skipped.map(file => `:(exclude,literal)${file}`)], { GIT_INDEX_FILE: index });
    const tree = await git(cwd, ["write-tree"], { GIT_INDEX_FILE: index });
    return await git(cwd, ["commit-tree", tree, "-m", "Ryoni: the project folder at one moment"], identity);
  } finally { await rm(work, { recursive: true, force: true }); }
}

const inRepository = (cwd: string) => git(cwd, ["rev-parse", "--is-inside-work-tree"]).then(text => text === "true", () => false);

// Folders where the snapshot failed or ran out of time, such as a home folder kept in Git. They get no undo
// until the engine restarts, so a message there waits for Git once, not every time.
const skipped = new Set<string>();

/** Called before a message goes out. A folder without Git, or one too slow to read, gets no undo: the message still goes. */
export async function rememberTurn(chatId: string, path: string) {
  const cwd = await projectDirectory(path).catch(() => "");
  if (!cwd || skipped.has(cwd)) return;
  try {
    if (!await inRepository(cwd)) return;
    await git(cwd, ["update-ref", ref("turn", chatId), await capture(cwd)]);
    await git(cwd, ["update-ref", "-d", ref("redo", chatId)]).catch(() => undefined);
  } catch { skipped.add(cwd); }
}

async function changed(cwd: string, from: string, to: string): Promise<TurnChanges["files"]> {
  const rows = (await git(cwd, ["diff", "--name-status", "--no-renames", "--relative", "-z", from, to, "--", "."])).split("\0");
  const files: TurnChanges["files"] = [];
  for (let at = 0; at + 1 < rows.length; at += 2) {
    const path = rows[at + 1]!;
    if (!path || isAbsolute(path) || path.split("/").includes("..")) continue;
    files.push({ path, status: rows[at] === "A" ? "added" : rows[at] === "D" ? "deleted" : "modified" });
  }
  return files;
}

async function saved(cwd: string, name: string) {
  return git(cwd, ["rev-parse", "--verify", "--quiet", `${name}^{commit}`]).catch(() => "");
}

/** What undo would put back for this chat's last message, or what redo would bring again. Nothing when Git cannot say. */
export async function turnChanges(chatId: string, path: string): Promise<TurnChanges> {
  const turn = ref("turn", chatId), again = ref("redo", chatId);
  try {
    const cwd = await projectDirectory(path);
    if (skipped.has(cwd) || !await inRepository(cwd)) return { files: [] };
    const redo = await saved(cwd, again), before = redo || await saved(cwd, turn);
    if (!before) return { files: [] };
    const files = await changed(cwd, before, await capture(cwd));
    return { files: files.slice(0, fileLimit), more: Math.max(0, files.length - fileLimit) || undefined, redo: !!redo || undefined };
  } catch { return { files: [] }; }
}

/** Puts the folder back to how it was before the chat's last message, or forward again after an undo. */
export async function undoTurn(chatId: string, path: string, redo: boolean) {
  const cwd = await projectDirectory(path);
  const target = await saved(cwd, ref(redo ? "redo" : "turn", chatId));
  if (!target) throw new OmpError(redo ? "There is nothing to redo." : "There is no saved state from before this turn.");
  const now = await capture(cwd), files = await changed(cwd, target, now);
  // Files the target does not hold were made since: they go. Everything else comes back from the target, into the folder only.
  const made = files.filter(file => file.status === "added").map(file => file.path);
  const back = files.filter(file => file.status !== "added").map(file => file.path);
  for (let at = 0; at < back.length; at += 200) await git(cwd, ["restore", `--source=${target}`, "--worktree", "--", ...back.slice(at, at + 200).map(file => `:(literal)${file}`)]);
  await Promise.all(made.map(file => rm(join(cwd, file), { force: true })));
  if (redo) await git(cwd, ["update-ref", "-d", ref("redo", chatId)]);
  else await git(cwd, ["update-ref", ref("redo", chatId), now]);
  return files.length;
}
