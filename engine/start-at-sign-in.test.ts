import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import os, { tmpdir } from "node:os";
import { createServer } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { beforeEach, mock, test } from "node:test";

// A person's own engine in a home of its own, with a systemctl that only writes down what it is asked.
const root = await mkdtemp(join(tmpdir(), "ryoni-start-"));
const home = join(root, ".local/state/ryoku/ryoni-engine"), bin = join(root, "bin"), enabled = join(root, "enabled"), log = join(root, "log");
process.on("exit", () => rmSync(root, { recursive: true, force: true }));
Object.assign(process.env, { HOME: join(root, "tests"), PATH: bin, RYONI_ENGINE_HOME: home, XDG_RUNTIME_DIR: root, RYONI_RUNTIME_UNIT: "/opt/ryoni/units/ryoni-runtime.service" });
let account = root;
mock.method(os, "userInfo", () => ({ homedir: account }));
syncBuiltinESMExports();
mkdirSync(bin);
function systemd(works = true) {
  writeFileSync(join(bin, "systemctl"), `#!/bin/sh
echo "$*" >>${log}
case "$2" in
  show-environment) exit ${works ? 0 : 1};;
  is-enabled) [ -e ${enabled} ] && echo enabled || exit 1;;
  is-active) exit 3;;
  enable) : >${enabled};;
  disable) /bin/rm -f ${enabled};;
esac
`, { mode: 0o755 });
}

const { openStore } = await import("./src/store");
const { botAutomationTools, saveAutomation, toggleAutomation } = await import("./src/bot-automation");
const { backgroundRuntime, dismissStartNotice, setStartAtSignIn, startNotice } = await import("./src/background-runtime");
const { runHome, socketPath } = await import("./src/paths");
const { newBot, newRoutine } = await import("../desktop/src/model");
const store = await openStore();
const bot = { ...newBot(), name: "Morning reader", permission: "full" as const };
await store.write(({ workspace }) => ({ workspace: { ...workspace, bots: [...workspace.bots, bot] }, result: undefined }));
const save = (paused = false) => saveAutomation(store, { op: "automation-save", title: "Mail", prompt: "Read the mail.",
  automation: { ...newRoutine(bot.id), cadence: "Weekdays", time: "07:00", paused } });
const changes = () => existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(line => /^--user (enable|disable) /.test(line)) : [];

beforeEach(() => {
  account = root;
  for (const file of [enabled, log, join(home, "start-at-sign-in-chosen"), join(home, "start-at-sign-in-told")]) rmSync(file, { force: true });
  dismissStartNotice();
  systemd();
});

test("the first schedule turns on Start at sign-in, says so, and leaves this session's engine alone", async () => {
  await save();
  assert.deepEqual(changes(), ["--user enable /opt/ryoni/units/ryoni-runtime.service"]);
  assert.equal(startNotice(), "on");
  dismissStartNotice();
  await save();
  assert.equal(changes().length, 1);
  assert.equal(startNotice(), undefined, "once it is on there is nothing more to say");
});

test("schedules saved together are told about once, and none of them hides the line", async () => {
  await Promise.all([save(), save(), save()]);
  assert.equal(startNotice(), "on");
  await save();
  assert.deepEqual([changes().length, startNotice()], [1, "on"]);
});

test("a paused schedule waits for the day it is turned on", async () => {
  const id = await save(true);
  assert.deepEqual([changes(), startNotice()], [[], undefined]);
  await toggleAutomation(store, id, false);
  assert.equal(startNotice(), "on");
  dismissStartNotice();
  await toggleAutomation(store, id, true);
  assert.equal(startNotice(), undefined);
});

test("Undo turns it off and it stays off", async () => {
  await save();
  await setStartAtSignIn(false);
  assert.equal(existsSync(enabled), false);
  assert.equal(startNotice(), undefined);
  await save();
  assert.equal(existsSync(enabled), false);
  assert.equal(startNotice(), undefined, "the owner was told once; saving again does not tell them again");
  await setStartAtSignIn(true);
  assert.deepEqual([existsSync(enabled), startNotice()], [true, undefined]);
});

test("the switch in Settings is a choice too", async () => {
  writeFileSync(enabled, "");
  // Settings runs beside the engine, so it asks the engine to put a line that is no longer true away.
  const asked: string[] = [], engine = createServer((request, response) => request.on("data", data => asked.push(String(data))).on("end", () => response.end("{}")));
  mkdirSync(runHome, { recursive: true });
  await new Promise<void>(ready => engine.listen(socketPath, ready));
  await backgroundRuntime("disable");
  await new Promise(done => engine.close(done));
  assert.deepEqual(asked, ['{"op":"start-at-sign-in"}']);
  await save();
  assert.deepEqual([existsSync(enabled), startNotice()], [false, "off"]);
});

test("a bot that makes a schedule in a chat does the same and can say so", async () => {
  const tool = botAutomationTools(store, () => ({ id: "thread", kind: "bot", title: "Chat", botId: bot.id, fullAccess: true })).find(row => row.name === "ryoni_automations")!;
  const input = { action: "create", title: "Mail", prompt: "Read the mail.", cadence: "Weekdays", time: "07:00" };
  const reply = JSON.parse(String(await tool.run(input, new AbortController().signal)));
  assert.equal(reply.status, "scheduled");
  assert.match(reply.startAtSignIn, /now starts when you sign in/);
  assert.equal(startNotice(), "on");
});

test("without systemd the schedule is saved and the truth is told once", async () => {
  for (const missing of [() => systemd(false), () => rmSync(join(bin, "systemctl"))]) {
    rmSync(join(home, "start-at-sign-in-chosen"), { force: true });
    missing();
    assert.ok(await save());
    await save();
    assert.equal(startNotice(), "unavailable");
    dismissStartNotice();
    await save();
    assert.equal(startNotice(), undefined);
  }
  assert.deepEqual(changes(), []);
});

test("an engine with a home of its own never touches this account's service", async () => {
  account = "/home/someone";
  await save();
  assert.deepEqual([changes(), startNotice()], [[], "unavailable"]);
});
