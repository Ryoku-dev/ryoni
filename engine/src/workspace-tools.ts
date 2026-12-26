import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { extname, isAbsolute, join, sep } from "node:path";
import { promisify } from "node:util";
import type { WorkspaceDiff, WorkspaceDiffFile, WorkspaceDiffScope, WorkspaceFile, WorkspaceFileList } from "../../desktop/src/workspace-tools-api";
import { OmpError } from "./harness/omp/client";
import { projectDirectory } from "./projects/projects";
import { maskSecrets, withoutSecrets } from "./secret-mask";

const exec = promisify(execFile);
const fileLimit = 400;
const patchLimit = 240 * 1024;
const newFileLimit = 5 * 1024 * 1024;
const totalPatchLimit = 5 * 1024 * 1024;
const listLimit = 20_000;
const textLimit = 1024 * 1024;
const imageLimit = 6 * 1024 * 1024;
const images: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".avif": "image/avif",
};
const skippedFolders = new Set([".git", "node_modules", ".cache", "__pycache__", ".venv", "target"]);

async function git(cwd: string, args: string[], maxBuffer = 48 * 1024 * 1024) {
  return (await exec("git", ["--no-pager", "-c", "core.fsmonitor=false", "-c", "core.quotePath=false", ...args], {
    cwd, timeout: 9000, maxBuffer, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
  })).stdout;
}
const tryGit = (cwd: string, args: string[]) => git(cwd, args).then(text => text.trim(), () => "");

const statuses: Record<string, WorkspaceDiffFile["status"]> = { A: "added", D: "deleted", R: "renamed", C: "added" };

/** Reads `git diff --raw --numstat -p -z`: raw rows, numstat rows, then the patches in the same order. */
export function parseDiff(output: string): WorkspaceDiffFile[] {
  const start = output.search(/(^|\0)diff --(git|cc|combined) /);
  const records = (start < 0 ? output : output.slice(0, start)).split("\0");
  const patches = start < 0 ? [] : output.slice(start).replace(/^\0/, "").split(/^(?=diff --(?:git|cc|combined) )/m);
  const kinds: WorkspaceDiffFile["status"][] = [];
  const files: WorkspaceDiffFile[] = [];
  for (let i = 0; i < records.length; i++) {
    const raw = /^:+[0-7 ]+ [0-9a-f.]+ [0-9a-f. ]+ ([A-Z])/.exec(records[i]);
    if (raw) { kinds.push(statuses[raw[1]] ?? "modified"); i += raw[1] === "R" || raw[1] === "C" ? 2 : 1; continue; }
    const row = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(records[i]);
    if (!row) continue;
    const previousPath = row[3] ? undefined : records[++i];
    const path = row[3] || records[++i];
    const binary = row[1] === "-" || undefined;
    files.push({ path, previousPath, status: kinds[files.length] ?? "modified", binary,
      added: binary ? 0 : Number(row[1]), removed: binary ? 0 : Number(row[2]), patch: binary ? undefined : patches[files.length] });
  }
  return files;
}

async function readBytes(path: string, limit: number) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new OmpError("Choose a regular file.");
    const data = Buffer.alloc(Math.min(info.size, limit));
    let length = 0;
    while (length < data.length) {
      const { bytesRead } = await file.read(data, length, data.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    return { size: info.size, data: data.subarray(0, length) };
  } finally { await file.close(); }
}

export async function untrackedFile(cwd: string, path: string): Promise<WorkspaceDiffFile> {
  const file: WorkspaceDiffFile = { path, status: "untracked", added: 0, removed: 0 };
  try {
    const { data, size } = await readBytes(join(cwd, path), patchLimit);
    if (data.includes(0)) return { ...file, binary: true };
    const lines = data.toString("utf8").replace(/\n$/, "").split("\n");
    const added = data.length ? lines.length : 0;
    return { ...file, added, truncated: size > data.length || undefined,
      patch: added ? `--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${added} @@\n${lines.map(line => "+" + line).join("\n")}\n` : undefined };
  } catch { return file; }
}

async function branchBase(cwd: string) {
  const head = await tryGit(cwd, ["rev-parse", "--abbrev-ref", "origin/HEAD"]);
  for (const name of [head, "origin/main", "origin/master", "main", "master"]) {
    if (!name || name === "origin/HEAD") continue;
    const commit = await tryGit(cwd, ["merge-base", "HEAD", name]);
    if (commit) return { name, commit };
  }
}

export async function workspaceDiff(path: string, scope: WorkspaceDiffScope): Promise<WorkspaceDiff> {
  const cwd = await projectDirectory(path);
  const empty: WorkspaceDiff = { repository: false, scope, added: 0, removed: 0, files: [] };
  if (await tryGit(cwd, ["rev-parse", "--is-inside-work-tree"]) !== "true") return empty;
  const branch = await tryGit(cwd, ["branch", "--show-current"]);
  const base = scope === "branch" ? await branchBase(cwd) : undefined;
  const from = base?.commit || await tryGit(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"])
    || await tryGit(cwd, ["hash-object", "-t", "tree", "/dev/null"]);
  let output: string;
  try {
    output = await git(cwd, ["diff", "--raw", "--numstat", "-p", "-z", "-M", "--relative", "--no-color", "--no-ext-diff", "--no-textconv", from, "--", "."]);
  } catch { throw new OmpError("Git could not read the changes in this project."); }
  const others = (await git(cwd, ["ls-files", "--others", "--exclude-standard", "-z", "--", "."]).catch(() => "")).split("\0").filter(Boolean);
  const tracked = parseDiff(output);
  const untracked = await Promise.all(others.slice(0, Math.max(0, fileLimit - tracked.length)).map(file => untrackedFile(cwd, file)));
  const files = [...tracked, ...untracked];
  let budget = totalPatchLimit;
  for (const file of files) {
    if (!file.patch) continue;
    if (file.patch.length > patchLimit || file.patch.length > budget) { file.truncated = true; file.patch = undefined; }
    else budget -= file.patch.length;
  }
  const remote = scope === "working" && branch && await tryGit(cwd, ["remote"]);
  const unpushed = remote ? Number(await tryGit(cwd, ["rev-list", "--count", "HEAD", "--not", "--remotes"])) || 0 : undefined;
  return { repository: true, scope, branch: branch || undefined, base: base?.name, unpushed,
    added: files.reduce((sum, file) => sum + file.added, 0), removed: files.reduce((sum, file) => sum + file.removed, 0),
    files: files.slice(0, fileLimit).sort((a, b) => a.path.localeCompare(b.path)),
    more: Math.max(0, tracked.length + others.length - fileLimit) || undefined };
}

/** A commit can run hooks and a push reaches the network: they get a minute, and no prompt to hang on. */
async function slowGit(cwd: string, args: string[]) {
  try {
    return (await exec("git", ["--no-pager", "-c", "core.quotePath=false", ...args], { cwd, timeout: 60_000, maxBuffer: 4 * 1024 * 1024,
      // Literal paths: a file named like Git's path magic, such as ":/", must never widen a commit.
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_EDITOR: "true", SSH_ASKPASS_REQUIRE: "never", GIT_LITERAL_PATHSPECS: "1" } })).stdout;
  } catch (error) {
    const said = error as { stderr?: string; stdout?: string; killed?: boolean };
    if (said.killed) throw new OmpError("Git did not finish within a minute. Run it in the terminal to see what it waits for.");
    // Git answers a first commit on a new computer with a page of text. Say the two commands instead.
    if (/Please tell me who you are|unable to auto-detect email|auto-detection is disabled/.test(said.stderr ?? "")) throw new OmpError(
      "Git does not know your name and email yet. Run these in a terminal, then commit again:\ngit config --global user.name \"Your Name\"\ngit config --global user.email \"you@example.com\"");
    // The last lines are where a hook or the remote says why.
    throw new OmpError((said.stderr || said.stdout || "").trim().split("\n").slice(-6).join("\n").slice(-900) || "Git could not do that.");
  }
}

const insideProject = (path: unknown): path is string => typeof path === "string" && !!path && !isAbsolute(path)
  && !path.split("/").includes("..") && !/[\0\n]/.test(path);

/** Commits just the named files, as they are on disk. Anything else the owner staged stays staged. */
export async function workspaceCommit(path: string, message: unknown, paths: unknown) {
  const cwd = await projectDirectory(path);
  if (typeof message !== "string" || !message.trim() || message.length > 4000) throw new OmpError("Write a commit message of up to 4,000 characters.");
  if (!Array.isArray(paths) || !paths.length || paths.length > fileLimit * 2 || !paths.every(insideProject)) throw new OmpError("Choose the changed files to commit.");
  // The old name of a staged rename is already out of the index and off the disk: add would refuse it, commit takes it.
  const indexed = new Set((await git(cwd, ["--literal-pathspecs", "ls-files", "-z", "--", ...paths])).split("\0"));
  const here = await Promise.all(paths.map(file => indexed.has(file) || lstat(join(cwd, file)).then(() => true, () => false)));
  // Never an add without a path: that would stage the whole folder.
  const present = paths.filter((_, index) => here[index]);
  if (present.length) await slowGit(cwd, ["add", "-A", "--", ...present]);
  await slowGit(cwd, ["commit", "-m", message.trim(), "--", ...paths]);
  return await tryGit(cwd, ["log", "-1", "--format=%h %s"]);
}

const draftLimit = 24_000;

/** What a commit of these files would hold, as words for a model: recent subjects, the files and the patch, cut to fit a small prompt, without the lines that look like secrets. */
export async function commitDraft(path: string, paths: unknown) {
  const cwd = await projectDirectory(path);
  if (!Array.isArray(paths) || !paths.length || paths.length > fileLimit * 2 || !paths.every(insideProject)) throw new OmpError("Choose the changed files to commit.");
  const shape = ["--no-color", "--no-ext-diff", "--no-textconv"];
  // ponytail: a repository with no commit yet has no HEAD to compare with, so only its new files are described.
  const known = await tryGit(cwd, ["--literal-pathspecs", "diff", ...shape, "--stat=100", "--patch", "HEAD", "--", ...paths]);
  const fresh = (await tryGit(cwd, ["--literal-pathspecs", "ls-files", "--others", "--exclude-standard", "-z", "--", ...paths])).split("\0").filter(Boolean);
  let added = "";
  for (const file of fresh) {
    if (added.length > draftLimit) { added += `\nnew file: ${file}`; continue; }
    // Without an index to compare with, Git exits 1 when the two differ and still prints the patch.
    added += await exec("git", ["--no-pager", "diff", "--no-index", ...shape, "--", "/dev/null", file], { cwd, timeout: 9000, maxBuffer: 4 * 1024 * 1024 })
      .then(() => "", error => typeof error.stdout === "string" ? error.stdout.slice(0, draftLimit) : `\nnew file: ${file}`);
  }
  // A line that looks like a key or a password is left out: a subject line loses nothing by it.
  const changes = withoutSecrets(maskSecrets(`${known}\n${added}`.trim()));
  if (!changes) throw new OmpError("These files have no changes to describe.");
  const recent = await tryGit(cwd, ["log", "-8", "--format=%s"]);
  return [recent && `Recent commit subjects in this repository:\n${recent}`,
    `Changes to commit:\n${changes.length > draftLimit ? changes.slice(0, draftLimit) + "\n[cut here: the rest is not shown]" : changes}`].filter(Boolean).join("\n\n");
}

/** What a model is asked for, around commitDraft's text. One line, because the commit form holds one. */
export const commitAsk = (changes: string) => `Write the subject line of the Git commit for the changes below. Say what changed, in the imperative, in at most 72 characters, with no period at the end. Match the style of the recent subjects when there are any. Answer with that one line only: no quotes, no code fence, no explanation.\n\n${changes}`;

/** The first real line of a model's answer, without the fence, quotes or label some models add. */
export function commitSubject(answer: string) {
  const line = answer.split("\n").map(row => row.trim()).find(row => row && !row.startsWith("```")) ?? "";
  return line.replace(/^(?:commit message|subject)\s*:\s*/i, "").replace(/^(["'`])(.*)\1$/, "$2").trim().slice(0, 200);
}

/** Pushes the current branch to its upstream, or publishes it to the first remote. Never forces. */
export async function workspacePush(path: string) {
  const cwd = await projectDirectory(path);
  const branch = await tryGit(cwd, ["branch", "--show-current"]);
  if (!branch) throw new OmpError("This checkout is not on a branch. Create a branch before pushing.");
  const upstream = await tryGit(cwd, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  if (upstream) { await slowGit(cwd, ["push"]); return upstream; }
  const remotes = (await tryGit(cwd, ["remote"])).split("\n").filter(Boolean);
  const remote = remotes.includes("origin") ? "origin" : remotes[0];
  if (!remote) throw new OmpError("This repository has no remote to push to.");
  await slowGit(cwd, ["push", "--set-upstream", remote, branch]);
  return `${remote}/${branch}`;
}

// The last change taken out of each project, kept so one click puts it back. Gone when the engine restarts.
const reverted = new Map<string, { top: string; patch: string }>();

async function applyPatch(top: string, patch: string, reverse: boolean) {
  const run = exec("git", ["apply", "--whitespace=nowarn", ...(reverse ? ["-R"] : []), "-"], { cwd: top, timeout: 9000 });
  run.child.stdin?.end(patch);
  await run.catch(() => { throw new OmpError("This file changed since it was shown. Refresh and try again."); });
}

/**
 * Takes one change of a file, or all of them, back out of the working folder. `shown` is the change as the
 * window drew it, so a file the agent edited meanwhile is refused. `undo` puts the last one back.
 */
export async function workspaceRevert(path: string, file: unknown, hunk: unknown, shown: unknown, undo: unknown) {
  const cwd = await projectDirectory(path);
  if (undo) {
    const last = reverted.get(cwd);
    if (!last) throw new OmpError("There is nothing to put back.");
    await applyPatch(last.top, last.patch, false);
    reverted.delete(cwd);
    return;
  }
  if (!insideProject(file)) throw new OmpError("Choose a changed file in this project.");
  const top = await tryGit(cwd, ["rev-parse", "--show-toplevel"]);
  // Fixed prefixes, so the owner's diff settings cannot change what the patch names.
  const shape = ["--no-color", "--no-ext-diff", "--no-textconv", "--binary", "--src-prefix=a/", "--dst-prefix=b/"];
  let diff = top ? await git(cwd, ["--literal-pathspecs", "diff", ...shape, "HEAD", "--", file]).catch(() => "") : "";
  // A file Git does not know yet has no change against the last commit. Reverting it removes it, and the
  // patch that would make it is what puts it back.
  if (top && !diff && hunk === undefined && !await tryGit(cwd, ["--literal-pathspecs", "ls-files", "--", file])) {
    const size = (await lstat(join(cwd, file)).catch(() => undefined))?.size;
    if (size === undefined) throw new OmpError("This file is no longer there. Refresh and try again.");
    if (size > newFileLimit) throw new OmpError("This new file is over 5 MB, too large to put back afterwards. Delete it in your file manager.");
    const inside = await tryGit(cwd, ["rev-parse", "--show-prefix"]);
    // Without an index to compare with, Git exits 1 when the two differ and still prints the patch.
    diff = await exec("git", ["--no-pager", "diff", "--no-index", ...shape, "--", "/dev/null", inside + file], { cwd: top, timeout: 9000, maxBuffer: 48 * 1024 * 1024 })
      .then(() => "", error => typeof error.stdout === "string" ? error.stdout : "");
  }
  const at = diff.search(/^@@ /m);
  if (hunk === undefined ? !diff.trim() : at < 0) throw new OmpError("This file has no changes to revert.");
  let patch = diff;
  if (hunk !== undefined) {
    const part = diff.slice(at).split(/^(?=@@ )/m)[Number(hunk)];
    if (part?.split("\n").slice(1).filter(row => row && row[0] !== "\\").join("\n") !== shown) throw new OmpError("This file changed since it was shown. Refresh and try again.");
    patch = diff.slice(0, at) + part;
  }
  await applyPatch(top, patch, true);
  reverted.set(cwd, { top, patch });
}

async function walk(root: string) {
  const files: string[] = [];
  const queue = [""];
  while (queue.length && files.length < listLimit) {
    const folder = queue.shift()!;
    const entries = await readdir(join(root, folder), { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const path = folder ? `${folder}/${entry.name}` : entry.name;
      if (entry.isDirectory()) { if (!skippedFolders.has(entry.name)) queue.push(path); }
      else if (entry.isFile()) files.push(path);
    }
  }
  return files;
}

export async function workspaceFiles(path: string): Promise<WorkspaceFileList> {
  const cwd = await projectDirectory(path);
  const listed = await git(cwd, ["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", "."]).catch(() => undefined);
  let files: string[];
  if (listed === undefined) files = await walk(cwd);
  else {
    const deleted = new Set((await git(cwd, ["ls-files", "--deleted", "-z", "--", "."]).catch(() => "")).split("\0"));
    files = [...new Set(listed.split("\0"))].filter(file => file && !deleted.has(file));
  }
  return { files: files.slice(0, listLimit).sort(), more: files.length > listLimit || undefined };
}

export async function workspaceFile(root: string, path: string): Promise<WorkspaceFile> {
  const cwd = await projectDirectory(root);
  if (typeof path !== "string" || !path || path.length > 4096 || path.includes("\0") || isAbsolute(path)) throw new OmpError("Choose a file in this project.");
  const resolved = await realpath(join(cwd, path)).catch(() => undefined);
  if (!resolved) throw new OmpError("This file is no longer in the project.");
  if (!resolved.startsWith(cwd === sep ? sep : cwd + sep)) throw new OmpError("This file is outside the project.");
  const mime = images[extname(resolved).toLowerCase()];
  const { size, data } = await readBytes(resolved, mime ? imageLimit : textLimit);
  if (size > data.length) return { path, size, reason: "This file is too large to preview." };
  if (mime) return { path, size, image: `data:${mime};base64,${data.toString("base64")}` };
  if (data.includes(0)) return { path, size, reason: "This file does not contain text." };
  return { path, size, text: data.toString("utf8") };
}
