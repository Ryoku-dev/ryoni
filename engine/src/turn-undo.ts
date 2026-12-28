// Undo for a turn's file changes. Before a message goes out, the project folder as it is on disk is
// written into Git's object store as a tree and held under refs/ryoni/turn/<chat>, and once more when
// the turn is over (end). Undo puts back the files the two differ in, unless one was changed again
// since. It keeps what it replaced (redo) and what it left (undone), so redo can tell the same.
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

const ref = (kind: "turn" | "end" | "redo" | "undone", chatId: string) => {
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

// One chat's snapshots are taken in the order they were asked for, so the end of a turn is never
// noted after the next one began, and undo does not read one that is still being written.
const queues = new Map<string, Promise<unknown>>();
function inOrder<T>(chatId: string, work: () => Promise<T>) {
  const run = (queues.get(chatId) ?? Promise.resolve()).then(work);
  queues.set(chatId, run.catch(() => undefined));
  return run;
}

// Chats with a snapshot from before their last message and none from the end of its turn.
const open = new Set<string>();

/** Called before a message goes out. A folder without Git, or one too slow to read, gets no undo: the message still goes. */
export function rememberTurn(chatId: string, path: string) {
  return inOrder(chatId, async () => {
    open.delete(chatId);
    const cwd = await projectDirectory(path).catch(() => "");
    if (!cwd || skipped.has(cwd)) return;
    try {
      if (!await inRepository(cwd)) return;
      const before = await capture(cwd);
      // The end and the redo belong to the snapshot that is replaced now.
      for (const kind of ["end", "redo", "undone"] as const) await git(cwd, ["update-ref", "-d", ref(kind, chatId)]).catch(() => undefined);
      await git(cwd, ["update-ref", ref("turn", chatId), before]);
      open.add(chatId);
    } catch { skipped.add(cwd); }
  });
}

/** Called when the turn a message started is over: what differs from before it is the turn's own, and what
 *  changes afterwards is somebody else's. Without this snapshot undo takes the folder as it finds it. */
export function endTurn(chatId: string, path: string) {
  if (!open.delete(chatId)) return Promise.resolve();
  return inOrder(chatId, async () => {
    try {
      const cwd = await projectDirectory(path);
      await git(cwd, ["update-ref", ref("end", chatId), await capture(cwd)]);
    } catch { /* No end: undo works as it did without one. */ }
  });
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

/** What putting `target` back would change in a folder that was left as `left`: only files that are still
 *  as they were left. What two threads write at the same moment cannot be told apart, so the dialog
 *  lists the files before anything happens. */
async function plan(cwd: string, target: string, left: string) {
  const now = await capture(cwd);
  const since = left ? (await changed(cwd, left, now)).map(file => file.path) : [];
  const files: TurnChanges["files"] = [];
  let kept = 0;
  for (const file of await changed(cwd, target, left || now)) {
    const again = since.some(path => path === file.path || path.startsWith(`${file.path}/`) || file.path.startsWith(`${path}/`))
      // Gone when the folder was left and there again, but ignored or too big for a snapshot to see.
      || !!left && file.status === "deleted" && await lstat(join(cwd, file.path)).then(info => !info.isDirectory(), () => false);
    if (again) kept++; else files.push(file);
  }
  return { files, kept, now };
}

/** What undo would put back for this chat's last message, or what redo would bring again. Nothing when Git cannot say. */
export async function turnChanges(chatId: string, path: string): Promise<TurnChanges> {
  const turn = ref("turn", chatId), end = ref("end", chatId), again = ref("redo", chatId), undone = ref("undone", chatId);
  return inOrder(chatId, async (): Promise<TurnChanges> => {
    try {
      const cwd = await projectDirectory(path);
      if (skipped.has(cwd) || !await inRepository(cwd)) return { files: [] };
      const redo = await saved(cwd, again), target = redo || await saved(cwd, turn);
      if (!target) return { files: [] };
      const { files, kept } = await plan(cwd, target, await saved(cwd, redo ? undone : end));
      return { files: files.slice(0, fileLimit), more: Math.max(0, files.length - fileLimit) || undefined, redo: !!redo || undefined, ...(kept && { kept }) };
    } catch { return { files: [] }; }
  });
}

/** Puts the turn's files back to how they were before the chat's last message, or forward again after an undo. */
export async function undoTurn(chatId: string, path: string, redo: boolean) {
  const turn = ref("turn", chatId), end = ref("end", chatId), again = ref("redo", chatId), undone = ref("undone", chatId);
  return inOrder(chatId, async () => {
    const cwd = await projectDirectory(path);
    const target = await saved(cwd, redo ? again : turn);
    if (!target) throw new OmpError(redo ? "There is nothing to redo." : "There is no saved state from before this turn.");
    const { files, now } = await plan(cwd, target, await saved(cwd, redo ? undone : end));
    // Files the target does not hold were made since: they go. Everything else comes back from the target, into the folder only.
    const made = files.filter(file => file.status === "added").map(file => file.path);
    const back = files.filter(file => file.status !== "added").map(file => file.path);
    for (let at = 0; at < back.length; at += 200) await git(cwd, ["restore", `--source=${target}`, "--worktree", "--", ...back.slice(at, at + 200).map(file => `:(literal)${file}`)]);
    await Promise.all(made.map(file => rm(join(cwd, file), { force: true })));
    if (redo) for (const name of [again, undone]) await git(cwd, ["update-ref", "-d", name]).catch(() => undefined);
    else if (files.length) {
      await git(cwd, ["update-ref", again, now]);
      await git(cwd, ["update-ref", undone, await capture(cwd)]);
    }
    return files.length;
  });
}
