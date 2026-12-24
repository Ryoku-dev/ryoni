import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, realpath, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import type { OmpClone, OmpProjectInfo } from "../../../desktop/src/projects/project-api";
import { OmpError } from "../harness/omp/client";

const git = promisify(execFile);
const jobs = new Map<string, { state: OmpClone; controller: AbortController }>();

export async function projectDirectory(path: string) {
  if (typeof path !== "string" || !isAbsolute(path) || path.length > 4096) throw new OmpError("Choose a project folder.");
  const resolved = await realpath(path).catch(() => undefined);
  if (!resolved || !(await stat(resolved).catch(() => undefined))?.isDirectory()) throw new OmpError("This project folder is unavailable.");
  return resolved;
}

function cloneUrl(value: string) {
  if (typeof value !== "string" || !value || value.length > 3000 || /[\x00-\x20\x7f]/.test(value)) throw new OmpError("Enter a Git repository URL.");
  if (/^[\w-]+@[\w.-]+:[\w./~%-]+$/.test(value)) return value;
  try {
    const url = new URL(value);
    if (["https:", "http:", "ssh:"].includes(url.protocol) && url.hostname && !url.password
      && (!url.username || url.protocol === "ssh:") && !url.hash && !url.search) return url.href;
  } catch { /* The form also accepts Git's SSH shorthand. */ }
  throw new OmpError("Use an HTTPS or SSH repository URL without embedded credentials.");
}

function explainCloneFailure(stderr: string) {
  if (/authentication failed|could not read username|permission denied \(publickey\)|host key verification failed/i.test(stderr)) {
    return "Git could not authenticate. Check your Git credential helper, SSH account, or repository access.";
  }
  if (/not found|does not appear to be a git repository/i.test(stderr)) return "Git could not find this repository.";
  if (/could not resolve|failed to connect|connection reset/i.test(stderr)) return "Git could not reach the remote repository.";
  return "Git could not clone this repository into the selected folder.";
}

export async function createProjectDirectory(folder: string, name: string) {
  if (typeof name !== "string" || !/^[a-z0-9][a-z0-9._ -]{0,119}$/i.test(name) || name.trim() !== name) {
    throw new OmpError("Enter a folder name that starts with a letter or number.");
  }
  const path = join(await projectDirectory(folder), name);
  try { await mkdir(path, { mode: 0o700 }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new OmpError("That destination folder already exists.");
    throw new OmpError("Could not create the destination folder.");
  }
  return path;
}

export async function initializeProject(folder: string, name: string) {
  const path = await createProjectDirectory(folder, name);
  try {
    // Older git has no --initial-branch, so fall back to naming the unborn branch afterwards.
    const init = { timeout: 10_000, maxBuffer: 32_768 };
    await git("git", ["init", "--quiet", "--initial-branch=main", "--", path], init).catch(async () => {
      await git("git", ["init", "--quiet", "--", path], init);
      await git("git", ["-C", path, "symbolic-ref", "HEAD", "refs/heads/main"], init);
    });
    // No commit: the owner decides what the first one holds.
    await writeFile(join(path, ".gitignore"), "node_modules/\n__pycache__/\n*.pyc\n.venv/\n.env\ndist/\nbuild/\n.DS_Store\n*.log\n", { flag: "wx" });
    return path;
  } catch {
    await rm(path, { recursive: true, force: true }).catch(() => undefined);
    throw new OmpError("Git could not initialize the new project folder.");
  }
}

function originLabel(source?: string) {
  if (!source) return;
  let location: string;
  try {
    const url = new URL(source);
    if (!["http:", "https:", "ssh:", "git:"].includes(url.protocol) || !url.hostname) return;
    location = `${url.host}${url.pathname}`;
  } catch {
    const ssh = /^[\w.-]+@([\w.-]+):([\w./-]+)$/.exec(source);
    if (!ssh) return;
    location = `${ssh[1]}/${ssh[2]}`;
  }
  if (/(?:sk-[\w-]{12,}|gh[pousr]_[\w]{12,}|github_pat_[\w_]{12,}|[\w-]{56,})/i.test(location)) return;
  return location.replace(/\.git\/?$/, "").slice(0, 220);
}

export async function ompProjectInfo(cwd: string): Promise<OmpProjectInfo> {
  const path = await projectDirectory(cwd).catch(() => undefined);
  if (!path) return {};
  async function read(args: string[]) {
    try {
      const { stdout } = await git("git", ["-C", path!, ...args], { timeout: 1500, maxBuffer: 32_768 });
      return stdout.trim();
    } catch { return undefined; }
  }
  const [branch, list, origin] = await Promise.all([
    read(["branch", "--show-current"]), read(["worktree", "list", "--porcelain"]), read(["config", "--local", "--get", "remote.origin.url"]),
  ]);
  const rules = (["AGENTS.md", "CLAUDE.md"] as const).find(name => existsSync(join(path, name)));
  return { branch: branch?.slice(0, 160) || (list ? "Detached HEAD" : undefined),
    worktrees: list?.split("\n").filter(line => line.startsWith("worktree ")).length,
    origin: originLabel(origin), rules };
}

export async function beginClone(repository: string, folder: string, name: string) {
  const source = cloneUrl(repository);
  const running = [...jobs.values()].filter(job => job.state.state === "cloning").length;
  if (running >= 3) throw new OmpError("Wait for a clone to finish before starting another.");
  const path = await createProjectDirectory(folder, name);
  const id = randomUUID(), controller = new AbortController();
  const state: OmpClone = { id, state: "cloning" };
  jobs.set(id, { state, controller });
  execFile("git", ["-c", "protocol.file.allow=never", "-c", "protocol.ext.allow=never", "clone", "--no-recurse-submodules", "--", source, path], {
    signal: controller.signal, timeout: 300_000, maxBuffer: 512_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND || "ssh -o BatchMode=yes" },
  }, async (error, _stdout, stderr) => {
    if (error) {
      await rmdir(path).catch(() => undefined);
      state.state = controller.signal.aborted ? "cancelled" : "failed";
      state.message = controller.signal.aborted ? undefined : explainCloneFailure(stderr);
    } else Object.assign(state, { state: "complete", path });
    setTimeout(() => jobs.delete(id), 15 * 60_000).unref();
  });
  return state;
}

export function cloneStatus(id: string, cancel = false) {
  const job = jobs.get(id);
  if (!job) throw new OmpError("This clone is no longer available.");
  if (cancel && job.state.state === "cloning") job.controller.abort();
  return job.state;
}

export function stopClones() {
  for (const job of jobs.values()) if (job.state.state === "cloning") job.controller.abort();
}
