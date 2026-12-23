import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { open, readFile, readlink, statfs } from "node:fs/promises";
import { availableParallelism, freemem, homedir, hostname, loadavg, tmpdir, totalmem } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import type { OmpWorkspaceChange, OmpWorkspacePort, OmpWorkspaceStatus } from "../../../desktop/src/projects/workspace-api";
import { ompProjectInfo, projectDirectory } from "./projects";
import { untrackedFile } from "../workspace-tools";

const exec = promisify(execFile);
const snapshots = new Map<string, { until: number; pending: Promise<Omit<OmpWorkspaceStatus, "ports">> }>();
const fileDisplayLimit = 100;

function label(value: string, limit: number) {
  return value.replace(/[\p{Cc}\p{Cf}]+/gu, " ").trim().slice(0, limit);
}

async function readGit(cwd: string, args: string[]) {
  try {
    return (await exec("git", ["--no-pager", "-c", "core.fsmonitor=false", ...args], {
      cwd, timeout: 2200, maxBuffer: 2 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    })).stdout;
  } catch { return undefined; }
}

/** New files count as changes too. Their lines are read for the first hundred. */
async function withUntracked(cwd: string, changes: ReturnType<typeof changesFrom>) {
  const paths = (await readGit(cwd, ["ls-files", "--others", "--exclude-standard", "-z", "--", "."]))?.split("\0").filter(Boolean) ?? [];
  const found = await Promise.all(paths.slice(0, fileDisplayLimit).map(path => untrackedFile(cwd, path)));
  return { ...changes, count: changes.count + paths.length, added: changes.added + found.reduce((sum, file) => sum + file.added, 0),
    files: [...changes.files, ...found.map(({ path, added, binary }) => ({ path: label(path, 512), added, removed: 0, binary }))].slice(0, fileDisplayLimit) };
}

function changesFrom(output: string) {
  const records = output.split("\0");
  const files: OmpWorkspaceChange[] = [];
  let count = 0, added = 0, removed = 0;
  for (let i = 0; i < records.length; i++) {
    const row = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(records[i]);
    if (!row) continue;
    // A renamed path is encoded as an empty field, then its two NUL-separated paths.
    const previousPath = row[3] ? undefined : records[++i];
    const path = row[3] || records[++i];
    if (!path) continue;
    const binary = row[1] === "-" || row[2] === "-";
    const insertions = binary ? 0 : Number(row[1]);
    const deletions = binary ? 0 : Number(row[2]);
    count++;
    added += insertions;
    removed += deletions;
    if (files.length < fileDisplayLimit) files.push({ path: label(path, 512), previousPath: previousPath && label(previousPath, 512),
      added: insertions, removed: deletions, binary: binary || undefined });
  }
  return { count, added, removed, files };
}

async function gitStatus(cwd: string): Promise<OmpWorkspaceStatus["git"]> {
  const { branch, worktrees, origin } = await ompProjectInfo(cwd);
  if (branch === undefined && worktrees === undefined) return;
  const diff = ["diff", "--numstat", "-z", "--no-ext-diff", "--no-textconv", "--no-color"];
  const [upstream, latest, tracked] = await Promise.all([
    readGit(cwd, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]),
    readGit(cwd, ["log", "-1", "--format=%h%x00%s", "HEAD", "--"]),
    readGit(cwd, [...diff, "HEAD", "--"]),
  ]);
  const [hash, subject] = latest?.trimEnd().split("\0") ?? [];
  const staged = tracked === undefined && !hash ? await readGit(cwd, [...diff, "--cached", "--"]) : undefined;
  const output = tracked ?? staged;
  return { origin, branch: branch && label(branch, 160), worktrees,
    upstream: upstream ? label(upstream, 160) : undefined,
    commit: hash && /^[a-f0-9]{4,64}$/.test(hash) ? { hash, subject: label(subject ?? "", 240) } : undefined,
    changes: output === undefined ? undefined : await withUntracked(cwd, changesFrom(output)) };
}

function inProject(cwd: string, candidate: string) {
  if (!isAbsolute(candidate)) return false;
  const path = relative(cwd, candidate);
  return path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

async function ownedBy(pid: string, root?: number) {
  if (!root) return false;
  for (let depth = 0; depth < 32 && Number(pid) > 1; depth++) {
    if (Number(pid) === root) return true;
    const stat = await readFile("/proc/" + pid + "/stat", "utf8").catch(() => "");
    if (!stat) break;
    pid = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1];
  }
  return false;
}

async function projectPorts(cwd: string, agentPid?: number, serverPid?: number): Promise<OmpWorkspacePort[]> {
  const scoped = ![homedir(), sep, tmpdir(), "/tmp"].includes(cwd);
  if (process.platform !== "linux" || (!scoped && !agentPid)) return [];
  let sockets: string;
  try {
    sockets = (await exec("ss", ["-H", "-ltnpe"], { timeout: 1000, maxBuffer: 512_000 })).stdout;
  } catch { return []; }
  const directories = new Map<string, Promise<string>>();
  const matches = await Promise.all(sockets.split("\n").slice(0, 1000).flatMap(line => {
    const address = line.trim().split(/\s+/, 5)[3];
    const local = /^(?:127\.0\.0\.1|0\.0\.0\.0|\[::1?\]|\*):([0-9]{1,5})$/.exec(address ?? "");
    if (!local) return [];
    const port = Number(local[1]);
    if (port < 1 || port > 65535) return [];
    return [...line.matchAll(/\("([\w.-]{1,48})",pid=(\d{1,10}),/g)].map(async ([, name, pid]) => {
      if (!directories.has(pid)) directories.set(pid, readlink(`/proc/${pid}/cwd`).catch(() => ""));
      const directory = await directories.get(pid)!;
      // OpenCode's own server listens on loopback; it is the harness, not something the project started.
      if (Number(pid) === serverPid) return;
      const agent = await ownedBy(pid, agentPid);
      if (!agent) {
        if (!scoped || !inProject(cwd, directory) || Number(pid) === process.pid) return;
        // Electron's Chromium and Node inspectors both bind to loopback in development.
        const executable = await readlink(`/proc/${pid}/exe`).catch(() => "");
        if (/\/electron[0-9]*$/.test(executable)) return;
        if (name.startsWith("node") && process.argv[1]) {
          const command = await readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => "");
          if (command.split("\0", 2)[1] === join(dirname(process.argv[1]), "cli.mjs")) return;
        }
      }
      return { port, name, agent, ipv6: address.startsWith("[") || /\bv6only:1\b/.test(line) };
    });
  }));
  const ports = new Map<number, OmpWorkspacePort>();
  for (const match of matches) if (match && !ports.has(match.port)) ports.set(match.port, match);
  return [...ports.values()].sort((left, right) => left.port - right.port).slice(0, 32);
}

async function projectScripts(cwd: string) {
  const file = await open(join(cwd, "package.json"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => undefined);
  if (!file) return;
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > 512 * 1024) return;
    const buffer = Buffer.alloc(info.size);
    const { bytesRead } = await file.read(buffer);
    const { scripts } = JSON.parse(buffer.toString("utf8", 0, bytesRead));
    if (!scripts || typeof scripts !== "object" || Array.isArray(scripts)) return;
    return Object.keys(scripts).filter(key => /^[a-zA-Z0-9][a-zA-Z0-9_./:@-]{0,80}$/.test(key) && typeof scripts[key] === "string").slice(0, 80);
  } catch { return; }
  finally { await file.close(); }
}

async function machineLoad(cwd: string) {
  const fs = await statfs(cwd).catch(() => undefined);
  return { load1: loadavg()[0], cores: availableParallelism(), memory: Math.round(100 * (1 - freemem() / totalmem())),
    disk: fs?.blocks ? Math.round(100 * (1 - fs.bavail / fs.blocks)) : undefined };
}

export async function ompWorkspaceStatus(cwd: string, refresh = false, agentPid?: number, serverPid?: number): Promise<OmpWorkspaceStatus> {
  const path = await projectDirectory(cwd);
  // Git is relatively expensive and shared by chats. Listeners change independently per process.
  let snapshot = snapshots.get(path);
  if (refresh || !snapshot || snapshot.until <= Date.now()) {
    if (snapshots.size >= 20 && !snapshot) snapshots.delete(snapshots.keys().next().value!);
    const pending = Promise.all([gitStatus(path), projectScripts(path), machineLoad(path)])
      .then(([git, scripts, load]) => ({ cwd: path, hostname: label(hostname(), 180), git, scripts, load }));
    snapshot = { until: Date.now() + 6000, pending };
    snapshots.set(path, snapshot);
  }
  const [workspace, ports] = await Promise.all([snapshot.pending, projectPorts(path, agentPid, serverPid)]);
  return { ...workspace, ports };
}
