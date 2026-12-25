import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";

export const freePort = (wanted: number) => new Promise<number>((resolve, reject) => {
  const probe = createServer();
  probe.once("error", () => { const any = createServer(); any.once("error", reject); any.listen(0, "127.0.0.1", () => { const { port } = any.address() as { port: number }; any.close(() => resolve(port)); }); });
  probe.listen(wanted, "127.0.0.1", () => probe.close(() => resolve(wanted)));
});

/** An engine that was killed leaves its server holding graphics memory: end the one started with `mark`, and only that one. */
export function endStale(pidFile: string, mark: string) {
  try {
    const pid = Number(readFileSync(pidFile, "utf8"));
    if (pid > 1 && ["cmdline", "environ"].some(name => readFileSync(`/proc/${pid}/${name}`, "utf8").split("\0").includes(mark))) process.kill(pid, "SIGTERM");
  } catch { /* nothing is left over */ }
  rmSync(pidFile, { force: true });
}

// A server must never outlive the program that owns it. It gets a signal it can act on, because both engines run
// each model in a program of its own and end those themselves.
const owned = new Set<ChildProcess>();
process.once("exit", () => { for (const child of owned) child.kill("SIGTERM"); });

/** Start a server of our own and wait until `health` answers. Undefined when it ended, was called off, or stayed silent for a minute.
 *  One that loads its model before it answers needs more `patience`. */
export async function launch(bin: string, args: string[], { env, logFile, pidFile, health, patience = 60_000, signal }: { env: NodeJS.ProcessEnv; logFile: string; pidFile: string; health: string; patience?: number; signal?: AbortSignal }) {
  const log = openSync(logFile, "w", 0o600), child = spawn(bin, args, { env, stdio: ["ignore", log, log] });
  closeSync(log);
  let ended = false;
  const over = () => { ended = true; owned.delete(child); };
  owned.add(child);
  child.once("exit", over);
  child.once("error", over);
  if (child.pid) writeFileSync(pidFile, String(child.pid), { mode: 0o600 });
  for (const until = Date.now() + patience; Date.now() < until && !ended && !signal?.aborted;) {
    if (await fetch(health, { signal: AbortSignal.timeout(2000) }).then(reply => reply.ok, () => false)) return child;
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  await end(child, pidFile);
}

export async function end(child: ChildProcess | undefined, pidFile: string) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>(resolve => {
    const force = setTimeout(() => child.kill("SIGKILL"), 5000);
    child.once("exit", () => { clearTimeout(force); resolve(); });
    child.kill("SIGTERM");
  });
  rmSync(pidFile, { force: true });
}
