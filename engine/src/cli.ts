import { spawn } from "node:child_process";
import { access, mkdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { handoffPath, lockPath, runHome, socketPath } from "./paths";
import { engineRequest, streamComputer, streamMachine, streamOmpChat, streamRyokuLook, streamTerminal, streamVisualBrowser, streamWorkspace } from "./transport";
import { backgroundRuntime, recordSupervisor, supervisorStarting } from "./background-runtime";
import { oniHelper } from "./oni-helper";
import type { EngineRequest } from "../../desktop/src/engine-api";

const disconnected = (error: unknown) => ["ENOENT", "ECONNREFUSED"].includes((error as NodeJS.ErrnoException).code ?? "");
const serverEntry = fileURLToPath(new URL("./server.mjs", import.meta.url));

// A caller inside a user service, such as the desktop shell, would keep the engine in that service:
// its memory counts there and a restart of the service stops it. A scope of its own prevents both.
async function ownScope() {
  const runtime = process.env.XDG_RUNTIME_DIR;
  if (!runtime || !await access(join(runtime, "bus")).then(() => true, () => false)) return [];
  const cgroup = await readFile("/proc/self/cgroup", "utf8").catch(() => "");
  return /\/user@\d+\.service\/.*\.service(\/|$)/m.test(cgroup) ? ["systemd-run", "--user", "--scope", "--collect", "--quiet"] : [];
}

// Send the actual request on the first connection. A separate readiness
// probe can succeed on an engine that retires before the next connection.
async function connect(action: EngineRequest = { op: "get" }) {
  try { return await engineRequest(action); }
  catch (error) { if (!disconnected(error)) throw error; }
  if (process.env.RYONI_TUNNEL_SOCKET) throw new Error("The SSH workspace channel is disconnected.");
  await mkdir(runHome, { recursive: true, mode: 0o700 });
  const start = async () => {
    const handoff = await stat(handoffPath).catch(() => undefined);
    if (handoff && Date.now() - handoff.mtimeMs <= 30_000 || await supervisorStarting()) return;
    const [command, ...args] = [...await ownScope(), "flock", "-n", "-o", lockPath, process.execPath, serverEntry];
    const worker = spawn(command, args, { detached: true, stdio: "ignore" });
    worker.on("error", () => undefined);
    worker.unref();
  };
  for (let attempt = 0; attempt < 45; attempt++) {
    // an engine that just stepped aside for an update holds the lock a moment after its socket goes
    if (attempt % 8 === 0) await start();
    try { return await engineRequest(action); }
    catch (error) { if (!disconnected(error)) throw error; }
    await wait(120);
  }
  throw new Error("Ryoni could not start its local service.");
}

try {
  const command = process.argv[2] ?? "get";
  if (command === "oni-helper") {
    await oniHelper();
  } else if (command === "serve") {
    await mkdir(runHome, { recursive: true, mode: 0o700 });
    await recordSupervisor();
    await new Promise<void>((resolve, reject) => {
      const server = spawn("flock", ["-n", "-E", "75", "-o", lockPath, process.execPath, serverEntry], { stdio: "inherit" });
      server.on("error", reject);
      server.once("exit", (code, signal) => { process.exitCode = code ?? (signal === "SIGTERM" ? 0 : 1); resolve(); });
    });
  } else if (command === "background") {
    process.stdout.write(JSON.stringify(await backgroundRuntime(process.argv[3])));
  } else if (command === "stop") {
    await engineRequest({ op: "stop" }).catch(error => { if (!disconnected(error)) throw error; });
  } else if (command === "vision-stop") {
    // no engine running means no task to stop
    await engineRequest({ op: "computer-control", action: "pause" }).catch(error => { if (!disconnected(error)) throw error; });
  } else if (command === "get" || command === "ensure") {
    const snapshot = await connect();
    if (command === "get") process.stdout.write(JSON.stringify(snapshot));
  } else if (command === "ssh-ensure") {
    await connect();
    process.stdout.write("RYONI_SSH " + JSON.stringify({ socket: socketPath }) + "\n");
  } else if (command === "rpc") {
    let input = "";
    for await (const chunk of process.stdin) input += chunk;
    const action = JSON.parse(input) as EngineRequest;
    process.stdout.write(JSON.stringify(await connect(action)));
  } else if (command === "watch-workspace") {
    await connect();
    await streamWorkspace();
  } else if (command === "watch-chat") {
    const id = process.argv[3];
    if (typeof id !== "string" || !/^[a-z0-9][a-z0-9-]{5,89}$/i.test(id)) throw new Error("Choose an OMP conversation.");
    await connect();
    await streamOmpChat(id, process.argv[4] === "bot");
  } else if (command === "watch-ryoku-look") {
    await connect();
    await streamRyokuLook();
  } else if (command === "watch-computer") {
    await connect();
    await streamComputer();
  } else if (command === "watch-visual") {
    const scope = process.argv[3];
    if (!/^(omp|bot)-[a-z0-9:-]{1,90}$/i.test(scope ?? "")) throw new Error("Choose a conversation.");
    await connect();
    await streamVisualBrowser(scope);
  } else if (command === "watch-machine") {
    const name = process.argv[3];
    if (!/^[a-z0-9][a-z0-9_.-]{0,62}$/i.test(name ?? "")) throw new Error("Choose a local machine.");
    await connect();
    await streamMachine(name);
  } else if (command === "watch-terminal") {
    const id = process.argv[3];
    if (!/^[a-f0-9-]{36}$/.test(id ?? "")) throw new Error("Choose a terminal.");
    await connect();
    await streamTerminal(id);
  } else throw new Error("Unknown Ryoni command.");
} catch (error) {
  console.error(error instanceof Error ? error.message : "Ryoni could not complete the request.");
  process.exitCode = 1;
}
