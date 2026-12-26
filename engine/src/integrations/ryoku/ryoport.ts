import { spawn } from "node:child_process";
import { access, mkdir, readdir, readFile, realpath, rename, rm, stat, statfs, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { machineFields, type RyoportBuild, type RyoportImage, type RyoportInstaller, type RyoportJob, type RyoportMachineField, type RyoportOperation, type RyoportReply, type RyoportRequest } from "../../../../desktop/src/integrations/ryoku/ryoku-native-api";
import { engineHome } from "../../paths";
import { installed, localCommand } from "../../commands";
import { openRyokuSettings, openRyoport, ryokuNative } from "./ryoku-native";
import { machineInput, machineName, machineScreen, vmLaunchEnvironment } from "./ryoport-console";
import { OmpError } from "../../harness/omp/client";
import type { HostTool } from "../../chat/host-tools";
import { approveConversationAction } from "../../conversation-approvals";
import type { ConversationApproval } from "../../../../desktop/src/conversation-tools-api";
import { confirmTarget, previewTarget, runTarget, ryoportInventory, targetPlan } from "./ryoport-targets";
import { guardMachineStorage, guestCommand, guestLogin, machineIdentity, nativeMachine, runGuestCommand, type GuestCommand, type NativeMachine } from "./ryoport-guest";

const isoDirectory = join(engineHome, "iso-builds");
const checkout = () => process.env.RYONI_RYOKU_SOURCE || fileURLToPath(new URL("../../../../../", import.meta.url));
const jobs = new Map<string, RyoportJob>();
const renamedTargets = new Set<string>();
const jobFile = join(engineHome, "ryoport-jobs.json");
let loaded: Promise<void> | undefined;
let writes = Promise.resolve();
const minBuildSpace = 10 * 1024 ** 3;
type Origin = ConversationApproval["origin"] & { cwd: string };
const catalogKey = /^[a-z0-9][a-z0-9_.-]{0,62}$/i;
const capacity = /^[1-9][0-9]{0,4}[MG]$/;

export const ryoportGuide = `Use ryoni_ryoport for local virtual machines, RyoSSH servers and containers. Use inventory to list configured server aliases and local containers without contacting servers. RyoSSH is Ryoport’s SSH interface. Use ping to check an alias’s SSH port or connect to open a terminal for the user. Both show the exact command for owner approval. Use saved aliases only. A terminal launch does not confirm a login. For VMs, use list. Start headless by default. For isolated CLI work, package installs, TUI checks, and tests, use an instant cloud VM and guest-exec over the machine's Ryoport SSH connection. Instant machines keep changes across restarts by default. Use disposable:true to discard writes from the first boot on shutdown. Ryoport keeps the machine entry for later use. Use tty:true with scripted stdin for short TUI runs. Request screen or console when the user wants to see or build a graphical interface, or when an installer needs visual interaction. Tell the user why you need a visual view and wait for their approval in Ryoni. Inspect a machine to learn its provisioning defaults and SSH readiness. Use Ryoport's managed SSH identity through guest-exec. Never ask the user to copy a private key. Use installers then install for an OS installation image, or import a local ISO. These prepare the VM. Boot it and complete any image-specific installer separately. Configuration, rename, resize, and removal require a stopped machine. Jobs return an ID. Check jobs and verify completion before continuing. Before actions that need an owner decision, tell the user what you are requesting and that Approve once or Deny appears in Ryoni. Respect denial, and explain if you need the user to act in a guest installer or sign-in screen.`;

function name(value: unknown) {
  if (typeof value !== "string" || !machineName.test(value)) throw new OmpError("Use a machine name with letters, numbers, dots, hyphens, or underscores.");
  return value;
}

function loadJobs() {
  return loaded ??= (async () => {
    const rows: unknown = await readFile(jobFile, "utf8").then(JSON.parse).catch(() => []);
    if (!Array.isArray(rows)) return;
    for (const row of (rows as RyoportJob[]).slice(-28)) {
      if (!row || typeof row.id !== "string" || typeof row.title !== "string") continue;
      if (row.state === "running") {
        row.state = "error";
        append(row, "Ryoni restarted while tracking this operation. Check the machine’s current state.");
      }
      jobs.set(row.id, row);
    }
  })();
}

function saveJobs() {
  const stored = JSON.stringify([...jobs.values()].slice(-28));
  writes = writes.then(async () => {
    const draft = jobFile + ".new";
    try { await writeFile(draft, stored, { mode: 0o600 }); await rename(draft, jobFile); }
    finally { await rm(draft, { force: true }); }
  }).catch(() => undefined);
}

const exists = (path: string) => access(path).then(() => true, () => false);
function json<T>(args: string[]) { return localCommand("ryovm", args, 6500).then(value => JSON.parse(value) as T); }

async function buildStatus(source?: string): Promise<RyoportBuild> {
  const directory = await realpath(source ?? checkout()).catch(() => undefined);
  if (!directory || !await exists(join(directory, "installation", "iso", "build.sh")) || !await exists(join(directory, ".git"))) {
    return { available: false, reason: "Choose a Ryoku source checkout in Settings › Ryoku." };
  }
  if (!await installed("mkarchiso")) return { available: false, directory, reason: "The Arch ISO builder is unavailable on this host." };
  const space = await statfs(engineHome).catch(() => undefined);
  if (!space || space.bavail * space.bsize < minBuildSpace) {
    const available = space ? Math.floor(space.bavail * space.bsize / 1024 ** 3) : 0;
    return { available: false, directory, reason: `Ryoku ISO builds need 10 GiB of free working space. ${available} GiB is available.` };
  }
  return { available: true, directory };
}

async function machines() {
  const rows = await json<NativeMachine[] | null>(["list"]);
  return (rows ?? []).filter(row => typeof row.name === "string" && machineName.test(row.name)).map(row => ({
    name: row.name, os: row.os || "Linux", running: row.running, installed: row.installed, instant: row.instant,
    disposable: row.disposable, ram: row.ram, cores: row.cores, display: row.display, spice: !!row.spice,
    disk: row.disk, tpm: row.tpm, secureboot: row.secureboot,
  }));
}

async function catalog() {
  const rows = await json<RyoportImage[]>(["cloud-catalog"]);
  return rows.filter(row => /^[a-z0-9][a-z0-9-]{0,31}$/i.test(row.os)).map(({ os, name, size }) => ({ os, name, size }));
}

let installerCache: { expires: number; rows: Promise<RyoportInstaller[]> } | undefined;
function installers() {
  if (!installerCache || installerCache.expires < Date.now()) {
    const rows = localCommand("ryovm", ["catalog"], 16_000).then(output => {
      const records = JSON.parse(output) as { OS: string; "Display Name": string; Release: string; Option?: string }[];
      return records.filter(row => catalogKey.test(row.OS) && catalogKey.test(row.Release) && (!row.Option || catalogKey.test(row.Option)))
        .map(row => ({ os: row.OS, name: row["Display Name"] || row.OS, release: row.Release, edition: row.Option || undefined }));
    }).catch(error => { installerCache = undefined; throw error; });
    installerCache = { expires: Date.now() + 180_000, rows };
  }
  return installerCache.rows;
}

async function fleet(source?: string): Promise<RyoportReply> {
  const [caps, list, images, build] = await Promise.all([
    json<{ ready: boolean }>(["caps"]).catch(() => ({ ready: false })),
    machines().catch(() => null), catalog().catch(() => []), buildStatus(source),
  ]);
  return { ryoportFleet: { ready: caps.ready && !!list, reason: !list ? "Ryoni could not connect to the Ryoport machine interface." :
    !caps.ready ? "Ryoport needs Quickemu, QEMU, and access to KVM." : undefined,
    machines: list ?? [], images, jobs: [...jobs.values()].slice(-10).reverse(), build } };
}

async function isoPath(path: unknown, cwd?: string) {
  if (typeof path !== "string" || path.length > 4096 || !isAbsolute(path) || !/\.iso$/i.test(path)) throw new OmpError("Choose a local .iso file.");
  const resolved = await realpath(path).catch(() => undefined);
  if (!resolved || !await stat(resolved).then(value => value.isFile(), () => false)) throw new OmpError("That ISO file is unavailable.");
  if (cwd) {
    const roots = await Promise.all([cwd, isoDirectory].map(root => realpath(root).catch(() => undefined)));
    if (!roots.some(root => {
      if (!root) return false;
      const subpath = relative(root, resolved);
      return subpath && subpath !== ".." && !subpath.startsWith("../") && !isAbsolute(subpath);
    })) throw new OmpError("Choose an ISO in this workspace or one built by Ryoni.");
  }
  return resolved;
}

const configKeys: Record<RyoportMachineField, string> = {
  cores: "cpu_cores", ram: "ram", tpm: "tpm", secureBoot: "secureboot", sshUser: "ryovm_ssh_user", iso: "iso",
};

async function configValue(field: RyoportMachineField, value: unknown, cwd?: string) {
  if (typeof value !== "string" || !Object.hasOwn(configKeys, field)) throw new OmpError("Choose a supported machine setting.");
  const input = value.trim();
  if (field === "iso") return input ? isoPath(input, cwd) : "";
  if (field === "cores" && (input === "auto" || /^[1-9][0-9]{0,2}$/.test(input))) return input;
  if (field === "ram" && (input === "auto" || capacity.test(input))) return input;
  if ((field === "tpm" || field === "secureBoot") && (input === "on" || input === "off")) return input;
  if (field === "sshUser" && (!input || /^[a-z_][a-z0-9_.-]{0,63}$/i.test(input))) return input;
  throw new OmpError("Use auto or a CPU count for cores, a size such as 4G for memory, or on/off for firmware switches.");
}

const stopped = new Set(["edit", "rename", "resize", "remove"]);

function reserveMachine(vm?: string) {
  if (vm && (renamedTargets.has(vm) || [...jobs.values()].some(job => job.state === "running" && job.name === vm))) throw new OmpError("Another operation is using this machine.");
  if ([...jobs.values()].filter(job => job.state === "running").length >= 3) throw new OmpError("Wait for one of the current machine jobs to finish.");
}

function append(job: RyoportJob, line: string) {
  const row = line.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "").slice(0, 700);
  if (row.trim()) job.log = `${job.log ?? ""}${row}\n`.slice(-6500);
}

async function runJob(job: RyoportJob, args: string[], build?: { directory: string; out: string }, env?: NodeJS.ProcessEnv) {
  const isolated = !build && ["launch", "instant"].includes(args[0]) && !!process.env.XDG_RUNTIME_DIR &&
    await exists(join(process.env.XDG_RUNTIME_DIR, "bus")) && await installed("systemd-run");
  const command = build ? "bash" : isolated ? "systemd-run" : "ryovm";
  const argv = isolated ? ["--user", "--scope", "--collect", "--quiet", `--unit=ryoni-guest-${job.id}`, "ryovm", ...args] : args;
  const child = spawn(command, argv, { cwd: build?.directory, env,
    stdio: ["ignore", "pipe", "pipe"] });
  const streams = [child.stdout, child.stderr];
  for (const stream of streams) {
    const lines = createInterface({ input: stream });
    lines.on("line", line => {
      let event: { phase?: string; event?: string; message?: string; name?: string; line?: string; recv?: number; total?: number; bps?: number } | undefined;
      if (line.startsWith("{")) {
        try { event = JSON.parse(line); } catch {}
      }
      if (event?.event === "progress") {
        const received = Math.max(0, event.recv ?? 0);
        const total = event.total && event.total > 0 ? event.total : undefined;
        job.stage = "download";
        job.transfer = { received, total, rate: event.bps && event.bps > 0 ? event.bps : undefined };
        job.progress = total ? Math.min(100, Math.floor(received * 100 / total)) : undefined;
        return;
      }
      if (event?.phase && event.phase !== "log") {
        if (event.phase === "done" && event.name && machineName.test(event.name)) job.name = event.name;
        if (event.phase === "error" && event.message) job.failure = event.message.split(/\r?\n/)[0].slice(0, 400);
        job.stage = event.phase;
        job.transfer = undefined;
        job.progress = undefined;
      }
      append(job, event?.message ?? event?.line ?? line);
    });
  }
  const code = await new Promise<number | null>(resolve => {
    child.once("error", error => { append(job, error.message); resolve(-1); });
    child.once("close", resolve);
  });
  if (code !== 0) {
    job.failure ??= job.log?.trim().split("\n").at(-1)?.slice(0, 400) || "Ryoport did not complete this operation.";
    job.state = "error";
    return;
  }
  if (build) {
    const files = await readdir(build.out).catch(() => []);
    const iso = files.find(file => file.endsWith(".iso"));
    if (!iso) { append(job, "The builder returned without an ISO."); job.state = "error"; return; }
    job.iso = join(build.out, iso);
  }
  job.state = "done";
}

export function ryoportBusy() {
  return [...jobs.values()].some(job => job.state === "running");
}

async function startOperation(operation: RyoportOperation, source?: string, cwd?: string): Promise<RyoportReply> {
  const { action } = operation;
  let vm = "name" in operation ? name(operation.name) : undefined;
  if (action === "console") {
    await localCommand("ryovm", ["console", vm!], 6000);
    return {};
  }
  reserveMachine(vm);
  if (vm && stopped.has(action)) {
    const detail = await nativeMachine(vm);
    if (detail.running) throw new OmpError("Stop this machine before changing or removing it.");
    if (action === "remove" || action === "resize") await guardMachineStorage(detail, action === "remove");
  }
  let args: string[], env: NodeJS.ProcessEnv | undefined, build: { directory: string; out: string } | undefined;
  let title: string;
  const jobId = crypto.randomUUID();
  switch (action) {
    case "instant": {
      const { os } = operation;
      if (!(await catalog()).some(image => image.os === os)) throw new OmpError("Choose a distribution from the Ryoport catalog.");
      args = ["instant", os, vm!, ...(operation.disposable === true ? ["--disposable"] : [])];
      env = vmLaunchEnvironment(vm!);
      title = `Create ${vm}`;
      break;
    }
    case "install": {
      const match = (await installers()).find(row => row.os === operation.os && row.release === operation.release && row.edition === (operation.edition || undefined));
      if (!match) throw new OmpError("Choose an OS, release, and edition from the installer catalog.");
      vm = name([match.os, match.release, match.edition].filter(Boolean).join("-"));
      args = ["create", match.os, match.release, ...(match.edition ? [match.edition] : [])];
      title = `Prepare installer for ${vm}`;
      break;
    }
    case "import":
      args = ["import", vm!, await isoPath(operation.path, cwd), "linux"];
      title = `Import ${vm}`;
      break;
    case "start":
      args = ["launch", vm!, "headless"];
      env = vmLaunchEnvironment(vm!);
      title = `Start ${vm}`;
      break;
    case "stop":
      args = ["stop", vm!];
      title = `Stop ${vm}`;
      break;
    case "edit":
      args = ["config", vm!, configKeys[operation.field], await configValue(operation.field, operation.value, cwd)];
      title = `Edit ${vm} · ${machineFields[operation.field]}`;
      break;
    case "rename":
      args = ["rename", vm!, name(operation.newName)];
      reserveMachine(operation.newName);
      title = `Rename ${vm} to ${operation.newName}`;
      break;
    case "resize":
      if (typeof operation.size !== "string" || !capacity.test(operation.size)) throw new OmpError("Enter the new disk capacity, such as 64G.");
      args = ["resize", vm!, operation.size];
      title = `Grow ${vm} disk to ${operation.size}`;
      break;
    case "remove":
      args = ["delete", vm!];
      title = `Remove ${vm}`;
      break;
    case "build": {
      if (operation.variant !== "plain" && operation.variant !== "cachyos") throw new OmpError("Choose Arch or CachyOS.");
      if ([...jobs.values()].some(job => job.state === "running" && !job.name)) throw new OmpError("A Ryoku ISO build is already running.");
      const status = await buildStatus(source);
      if (!status.available || !status.directory) throw new OmpError(status.reason ?? "The Ryoku checkout is unavailable.");
      if (process.getuid?.() !== 0) await localCommand("sudo", ["-n", "true"]).catch(() => {
        throw new OmpError("The local ISO builder needs non-interactive permission to run mkarchiso.");
      });
      const folder = join(isoDirectory, jobId);
      build = { directory: status.directory, out: join(folder, "out") };
      await mkdir(build.out, { recursive: true, mode: 0o700 });
      env = { ...process.env, RYOKU_VARIANT: operation.variant, RYOKU_ISO_WORKTREE: "1",
        RYOKU_ISO_STAGE: join(folder, "stage"), RYOKU_ISO_WORK: join(folder, "work"), RYOKU_ISO_OUT: build.out };
      args = [join(build.directory, "installation", "iso", "build.sh")];
      title = operation.variant === "plain" ? "Build Ryoku ISO" : "Build Ryoku CachyOS ISO";
      break;
    }
    default: throw new OmpError("Choose a Ryoport action.");
  }
  reserveMachine(vm);
  if (action === "build" && ryoportBuildBusy()) throw new OmpError("A Ryoku ISO build is already running.");
  const job: RyoportJob = { id: jobId, name: vm, title, state: "running", stage: action === "start" ? "boot" : undefined };
  if (operation.action === "rename") renamedTargets.add(operation.newName);
  jobs.set(job.id, job);
  for (const [id, previous] of jobs) if (jobs.size > 28 && previous.state !== "running") jobs.delete(id);
  saveJobs();
  void runJob(job, args, build, env).catch(error => { append(job, String(error)); job.state = "error"; }).finally(() => {
    if (operation.action === "rename") renamedTargets.delete(operation.newName);
    saveJobs();
  });
  return { ryoportJob: job };
}

function ryoportBuildBusy() {
  return [...jobs.values()].some(job => job.state === "running" && !job.name);
}

export async function ryoportAvailable() {
  const host = await ryokuNative();
  return !!(host.shell && host.ryoport && await installed("ryovm"));
}

export async function ryoportRequest(request: RyoportRequest, enabled: boolean, source?: string): Promise<RyoportReply> {
  if (request.op === "ryoku-native") return { ryokuNative: await ryokuNative(request.look === true) };
  if (request.op === "ryoku-settings") {
    await openRyokuSettings(request.page, true);
    return {};
  }
  if (!enabled || !await ryoportAvailable()) throw new OmpError("Enable Ryoport in Ryoni Settings › Ryoku on a Ryoku desktop with Ryoport installed.");
  await loadJobs();
  switch (request.op) {
    case "ryoport-fleet": return fleet(source);
    case "ryoport-inventory": return { ryoportInventory: await ryoportInventory() };
    case "ryoport-preview": return { ryoportPreview: await previewTarget(request.action, request.name) };
    case "ryoport-confirm": return { ryoportResult: await confirmTarget(request.id) };
    case "ryoport-installers": return { ryoportInstallers: await installers() };
    case "ryoport-guest": return { ryoportGuest: await guestLogin(await nativeMachine(name(request.name))) };
    case "ryoport-open": await openRyoport(request.name === undefined ? undefined : name(request.name)); return {};
    case "ryoport-run": return startOperation(request, source);
    case "ryoport-screen": return { ryoportScreen: await machineScreen(name(request.name)) };
    case "ryoport-ports": {
      const ports = await json<{ host: string; guest: string }[] | null>(["portfwd", "list", name(request.name)]);
      return { ryoportPorts: (ports ?? []).map(row => ({ host: Number(row.host), guest: Number(row.guest) }))
        .filter(row => [row.host, row.guest].every(port => Number.isSafeInteger(port) && port >= 1 && port <= 65535)) };
    }
    case "ryoport-input": await machineInput(name(request.name), request); return {};
  }
}

export function ryoportTool(origin: () => Origin, enabled: () => boolean, source: () => string | undefined): HostTool {
  return {
    name: "ryoni_ryoport", label: "Ryoport", loadMode: "essential",
    description: "Use inventory for RyoSSH aliases and local containers. Use ping to check an SSH port or connect to launch a terminal with owner approval. Manage local Ryoport Quickemu VMs. Use help for workflows, inspect for the selected VM's login defaults, catalog for instant cloud images, and installers for OS installation media. Start is headless. Use guest-exec for isolated CLI and TUI work, screen for a visual frame, and jobs to check background operations. Owner approval applies to mutations and guest interaction.",
    parameters: { type: "object", required: ["action"], additionalProperties: false, properties: {
      action: { type: "string", enum: ["help", "inventory", "ping", "connect", "list", "inspect", "catalog", "installers", "jobs", "screen", "console", "key", "click", "guest-exec", "instant", "install", "import", "start", "stop", "edit", "rename", "resize", "remove", "build"] },
      name: { type: "string", description: "RyoSSH alias for ping/connect, existing VM name or a new name for instant/import" },
      os: { type: "string", description: "Catalog OS ID. For installers, omit to list OS families." },
      disposable: { type: "boolean", description: "For instant only. Discard disk writes from the first boot on shutdown. Default false." },
      release: { type: "string" }, edition: { type: "string" }, path: { type: "string" }, variant: { type: "string", enum: ["plain", "cachyos"] },
      field: { type: "string", enum: Object.keys(machineFields), description: "Machine setting for edit" },
      value: { type: "string", description: "New setting. Examples: cores=4, ram=4G, tpm=on, secureBoot=off, sshUser=ryoku, iso=/workspace/image.iso" },
      newName: { type: "string" }, size: { type: "string", description: "New disk size, such as 64G. Stopped guests and growth only." },
      command: { type: "string", description: "Shell command to run inside the guest over Ryoport SSH" },
      tty: { type: "boolean", description: "Allocate a guest terminal for a TUI" },
      stdin: { type: "string", description: "Optional scripted input sent to the guest command" },
      timeoutSeconds: { type: "integer", minimum: 1, maximum: 120 },
      key: { type: "string", description: "QEMU key or combination, such as ret, esc, f2 or ctrl-alt-delete" },
      x: { type: "number", minimum: 0, maximum: 1 }, y: { type: "number", minimum: 0, maximum: 1 },
    } },
    async run(input, signal) {
      signal.throwIfAborted();
      if (!enabled() || !await ryoportAvailable()) throw new OmpError("Ryoport integration is unavailable.");
      await loadJobs();
      const { action } = input;
      if (action === "help") return ryoportGuide;
      if (action === "inventory") {
        const inventory = await ryoportInventory();
        return JSON.stringify({ ...inventory, servers: inventory.servers.map(({ alias, port }) => ({ alias, port })),
          containers: inventory.containers.map(({ name, state, health, ports }) => ({ name, state, health, ports })) });
      }
      if (action === "ping" || action === "connect") {
        const plan = await targetPlan(action, input.name);
        await approveConversationAction({ action: "ryoport", origin: origin(), target: plan.name,
          detail: plan.description, ryoportCommand: plan.command.join(" ") }, signal);
        if (!enabled()) throw new OmpError("Ryoport integration has been turned off.");
        return JSON.stringify(await runTarget(plan, signal));
      }
      if (action === "list") return JSON.stringify(await machines());
      if (action === "catalog") return JSON.stringify(await catalog());
      if (action === "installers") {
        const rows = await installers();
        if (typeof input.os !== "string") return JSON.stringify([...new Map(rows.map(row => [row.os, { os: row.os, name: row.name }])).values()]);
        const selected = rows.filter(row => row.os === input.os && (typeof input.release !== "string" || row.release === input.release));
        if (typeof input.release === "string") return JSON.stringify(selected);
        return JSON.stringify([...new Set(selected.map(row => row.release))]);
      }
      if (action === "jobs") return JSON.stringify({ jobs: [...jobs.values()].slice(-8).map(({ log, ...job }) => ({ ...job, log: log?.slice(-500) })), build: await buildStatus(source()) });
      const vm = action === "build" || action === "install" ? undefined : name(input.name);
      if (action === "inspect") {
        const detail = await nativeMachine(vm!);
        return JSON.stringify({ name: detail.name, os: detail.os, running: detail.running, instant: detail.instant, installed: detail.installed,
          cores: detail.cores, ram: detail.ram, disk: detail.disk, tpm: detail.tpm, secureBoot: detail.secureboot, login: await guestLogin(detail) });
      }
      const from = origin();
      let operation: RyoportOperation | undefined;
      let command: GuestCommand | undefined;
      if (action === "instant" && typeof input.os === "string" && /^[a-z0-9][a-z0-9-]{0,31}$/i.test(input.os)) {
        operation = { action, name: vm!, os: input.os, disposable: input.disposable === true };
      }
      if (action === "install" && typeof input.os === "string" && typeof input.release === "string") {
        const edition = typeof input.edition === "string" && input.edition ? input.edition : undefined;
        if (!(await installers()).some(row => row.os === input.os && row.release === input.release && row.edition === edition)) {
          throw new OmpError("Choose a release and edition from the installer catalog.");
        }
        operation = { action, os: input.os, release: input.release, edition };
      }
      if (action === "import") operation = { action, name: vm!, path: await isoPath(input.path, from.cwd) };
      if (action === "start" || action === "stop" || action === "remove" || action === "console") operation = { action, name: vm! };
      if (action === "edit" && typeof input.field === "string" && Object.hasOwn(machineFields, input.field)) {
        const field = input.field as RyoportMachineField;
        operation = { action, name: vm!, field, value: await configValue(field, input.value, from.cwd) };
      }
      if (action === "rename") operation = { action, name: vm!, newName: name(input.newName) };
      if (action === "resize" && typeof input.size === "string" && capacity.test(input.size)) operation = { action, name: vm!, size: input.size };
      if (action === "guest-exec") command = guestCommand(input);
      if (action === "build" && (input.variant === "plain" || input.variant === "cachyos")) {
        const status = await buildStatus(source());
        if (!status.available) throw new OmpError(status.reason!);
        operation = { action, variant: input.variant };
      }
      if (!operation && !command && action !== "screen" && action !== "key" && action !== "click") throw new OmpError("Choose a supported Ryoport action.");
      const existing = vm && (!operation || !["instant", "import"].includes(operation.action)) ? await nativeMachine(vm) : undefined;
      if (existing?.running && typeof action === "string" && stopped.has(action)) throw new OmpError("Stop this machine before changing or removing it.");
      if (command && (!existing?.running || !existing.ssh)) throw new OmpError("Start the machine to use its guest SSH connection.");
      const identity = existing ? await machineIdentity(existing) : undefined;
      const detail = command ? `Run inside the guest${command.tty ? " with a terminal" : ""}\n${command.command}${command.input ? "\nIncludes scripted terminal input." : ""}` :
        operation?.action === "remove" ? "Permanently remove this VM, including its disk and snapshots." :
        operation?.action === "edit" ? `Set ${machineFields[operation.field]} to ${operation.value || "default"}` :
        operation?.action === "rename" ? `Rename the machine to ${operation.newName}` :
        operation?.action === "resize" ? `Grow the VM disk to ${operation.size}` :
        operation?.action === "install" ? `Download and prepare the ${[operation.os, operation.release, operation.edition].filter(Boolean).join(" ")} installer` :
        operation?.action === "import" ? `Import ${operation.path}` : operation?.action === "instant"
          ? `Create an instant ${operation.os} machine. ${operation.disposable ? "Disk writes from the first boot are discarded on shutdown." : "Disk changes survive restarts."}` :
        operation?.action === "build" ? `Build the local Ryoku ${operation.variant === "plain" ? "Arch" : "CachyOS"} ISO` :
        action === "screen" ? "Capture the guest screen and show it in Ryoni." :
        action === "console" ? "Open the native guest viewer." : `${action} in the Ryoport workspace`;
      const target = vm ?? (operation?.action === "install" ? "OS installer" : "Ryoku ISO");
      await approveConversationAction({ action: action === "screen" || action === "console" ? "ryoport-view" : "ryoport", origin: from, target, detail }, signal);
      if (!enabled()) throw new OmpError("Ryoport integration has been turned off.");
      if (command && existing) {
        const current = (await json<NativeMachine[] | null>(["list"]))?.find(row => row.name === vm);
        if (!current?.running || current.ssh !== existing.ssh || await machineIdentity(existing) !== identity) {
          throw new OmpError("The guest connection changed during approval. Inspect the machine before running the command again.");
        }
        return JSON.stringify(await runGuestCommand(existing, command, signal));
      }
      const current = identity && vm ? await nativeMachine(vm) : undefined;
      if (current && await machineIdentity(current) !== identity) throw new OmpError("The selected machine changed during approval. Inspect it before requesting this action again.");
      if (action === "screen") {
        const frame = await machineScreen(vm!);
        return { content: [{ type: "text", text: `${vm} · ${frame.width} × ${frame.height}` },
          { type: "image", mimeType: "image/png", data: frame.image }] };
      }
      if (operation) {
        const result = await startOperation(operation, source(), from.cwd);
        return JSON.stringify(result.ryoportJob ?? { opened: vm });
      }
      if (action === "key" && typeof input.key === "string") await machineInput(vm!, { key: input.key });
      else if (action === "click" && typeof input.x === "number" && typeof input.y === "number") await machineInput(vm!, { x: input.x, y: input.y });
      else throw new OmpError("Choose a guest key or coordinates.");
      return `Sent input to ${vm}.`;
    },
  };
}
