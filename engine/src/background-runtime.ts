import { execFile } from "node:child_process";
import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { userInfo } from "node:os";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { setTimeout as wait } from "node:timers/promises";
import type { StartNotice } from "../../desktop/src/bot-automation-api";
import { engineRequest } from "./transport";
import { engineHome, handoffPath, runHome, supervisorPath } from "./paths";

const exec = promisify(execFile);
const unit = "ryoni-runtime.service";
const systemctl = (...args: string[]) => exec("systemctl", ["--user", ...args], { encoding: "utf8", timeout: 12_000 });
const absent = (error: unknown) => ["ENOENT", "ECONNREFUSED"].includes((error as NodeJS.ErrnoException).code ?? "");

const unitName = /^[a-z0-9][a-z0-9_.@-]{0,100}\.service$/i;

export async function recordSupervisor() {
  const supervisor = process.env.RYONI_SYSTEMD_UNIT;
  if (supervisor && unitName.test(supervisor)) await writeFile(supervisorPath, supervisor, { mode: 0o600 });
}

/** The unit starts the engine of this account's own home, never one started on another folder. */
const accountEngine = () => engineHome === join(userInfo().homedir, ".local/state", "ryoku", "ryoni-engine");

export async function supervisorStarting() {
  const supervisor = await readFile(supervisorPath, "utf8").catch(() => accountEngine() ? unit : "");
  if (!unitName.test(supervisor)) return false;
  const state = await systemctl("show", supervisor, "--property=ActiveState", "--value").then(result => result.stdout.trim(), () => "");
  return ["active", "activating", "reloading", "deactivating"].includes(state);
}

async function backgroundStatus() {
  const [manager, enabled, running] = await Promise.all([
    systemctl("show-environment").then(() => true, () => false),
    systemctl("is-enabled", unit).then(({ stdout }) => /^enabled/.test(stdout), () => false),
    systemctl("is-active", unit).then(() => true, () => false),
  ]);
  return { available: manager, enabled, running };
}

function unitFile() {
  const file = process.env.RYONI_RUNTIME_UNIT;
  if (!file || !isAbsolute(file)) throw new Error("The Ryoni service file could not be found.");
  return file;
}

// Present once Start at sign-in was turned on or off here, by the person or by their first
// schedule. From then on it only changes when they change it.
const chosenPath = join(engineHome, "start-at-sign-in-chosen");
const choose = () => writeFile(chosenPath, "", { mode: 0o600 });
// The line about it is said once. After that a schedule saved later stays quiet.
const toldPath = join(engineHome, "start-at-sign-in-told");

let notice: StartNotice | undefined;
export const startNotice = () => notice;
export function dismissStartNotice() { notice = undefined; }

/** For the next sign-in only. This session's engine and its work carry on untouched. */
export async function setStartAtSignIn(on: boolean) {
  if (!accountEngine()) throw new Error("This copy of Ryoni cannot start at sign-in.");
  await (on ? systemctl("enable", unitFile()) : systemctl("disable", unit))
    .catch(() => { throw new Error("Could not change Start at sign-in."); });
  await choose();
  notice = undefined;
}

let checking = Promise.resolve();
/** A schedule only runs while the engine does, so the first one keeps Ryoni running from sign-in on. */
export const startWithSchedules = () => checking = checking.then(checkStart);

async function checkStart() {
  const status = accountEngine() ? await backgroundStatus() : { available: false, enabled: false };
  // A second schedule leaves a line nobody has answered yet.
  if (status.enabled) { if (notice !== "on") notice = undefined; return; }
  const chosen = await access(chosenPath).then(() => true, () => false);
  if (!status.available) {
    if (!chosen) notice = "unavailable";
    await choose().catch(() => undefined);
  } else {
    const turnedOn = !chosen && await setStartAtSignIn(true).then(() => true, () => false);
    if (turnedOn || !await access(toldPath).then(() => true, () => false)) notice = turnedOn ? "on" : "off";
  }
  if (notice) await writeFile(toldPath, "", { mode: 0o600 }).catch(() => undefined);
}

async function releaseRuntime() {
  try { await engineRequest({ op: "background-release" }); }
  catch (error) { if (!absent(error)) throw error; return; }
  for (let attempt = 0; attempt < 60; attempt++) {
    await wait(100);
    try { await engineRequest({ op: "get" }); }
    catch (error) { if (absent(error)) return; throw error; }
  }
  throw new Error("The current engine has not stopped. Try switching on the service again.");
}

export async function backgroundRuntime(action?: string) {
  if (action === "check-update") {
    await engineRequest({ op: "background-check" }).catch(error => { if (!absent(error)) throw error; });
    return true;
  }
  if (action === "finish-update") {
    const status = await backgroundStatus();
    await mkdir(runHome, { recursive: true, mode: 0o700 });
    await writeFile(handoffPath, "", { flag: "wx", mode: 0o600 });
    try {
      // A new task might have started while the package manager was running.
      await releaseRuntime();
      if (status.running) {
        await systemctl("daemon-reload");
        await systemctl("restart", unit);
      }
      return true;
    } finally { await rm(handoffPath, { force: true }); }
  }
  if (action === "status") return backgroundStatus();
  if (action !== "enable" && action !== "disable") throw new Error("Choose a background service action.");
  const status = await backgroundStatus();
  if (!status.available) throw new Error("The systemd user manager is unavailable on this device.");
  if (action === "disable") {
    if (status.enabled) await systemctl("disable", unit);
    await choose();
    await engineRequest({ op: "start-at-sign-in" }).catch(() => undefined);
    return backgroundStatus();
  }
  const file = unitFile();
  await mkdir(runHome, { recursive: true, mode: 0o700 });
  await writeFile(handoffPath, "", { flag: "wx", mode: 0o600 }).catch(() => { throw new Error("A background service change is already in progress."); });
  try {
    if (!status.running) await releaseRuntime();
    try { await systemctl("enable", "--now", file); }
    catch { throw new Error("Could not enable the Ryoni user service."); }
    await choose();
    for (let attempt = 0; attempt < 50; attempt++) {
      try { await engineRequest({ op: "get" }); return await backgroundStatus(); }
      catch (error) { if (!absent(error)) throw error; }
      await wait(100);
    }
    throw new Error("The service is installed. Ryoni is still waiting for its engine to start.");
  } finally { await rm(handoffPath, { force: true }); }
}
