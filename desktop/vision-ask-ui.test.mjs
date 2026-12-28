// Run with node --test vision-ask-ui.test.mjs. The real main process and ask page against a stand-in
// engine socket, on a virtual display. RYONI_CAPTURE=/folder keeps screenshots of the ask box.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import tailwind from "@tailwindcss/vite";
import electron from "electron";
import { build } from "vite";

const run = promisify(execFile);
const desktop = import.meta.dirname;

/** Just enough of the engine: the settings file, one task and its live stream. */
async function standIn(home) {
  const state = { task: null, theme: "dark", requests: [], settings: {
    enabled: true, mode: "drive", drive: true, mascot: "crown", speak: true, agreed: ["ember"],
    keys: { ask: "Super+Alt+O", stop: "Super+Alt+Pause" },
  } };
  const viewers = new Set();
  const save = () => writeFile(join(home, "computer-settings.json"), JSON.stringify(state.settings));
  const push = task => { state.task = task; for (const view of viewers) view.write(JSON.stringify(task) + "\n"); };
  const vision = () => ({ settings: state.settings, models: { route: ["ember/ember"], automatic: null, connected: true, off: state.off }, newRecipients: state.settings.agreed.length ? [] : ["ember"], ryoku: false, ryokuOff: false });
  const base = { id: "t1", plan: [], reply: "", model: "ember/ember", steps: 1, ms: 100 };
  async function answer(request) {
    state.requests.push(request);
    if (request.op === "get") return { workspace: { theme: state.theme, preferences: {} } };
    if (request.op === "vision-settings") return { vision: vision() };
    if (request.op === "vision-settings-set") {
      Object.assign(state.settings, request.patch);
      await save();
      return { vision: vision() };
    }
    if (request.op === "computer-task") {
      if (!request.expected) push({ ...base, state: "working", goal: request.text, title: "Opening Files", detail: "Opening Files" });
      return { computerTask: state.task };
    }
    if (request.op === "computer-control") {
      if (state.task) push({ ...state.task, state: request.action === "pause" ? "paused" : "working", question: undefined, approve: undefined });
      return { computerTask: state.task };
    }
    return {};
  }
  const server = createServer((request, response) => {
    if (request.url === "/computer-live") {
      viewers.add(response);
      response.on("close", () => viewers.delete(response));
      response.write(JSON.stringify(state.task) + "\n");
      return;
    }
    if (request.url === "/test") {
      let body = "";
      request.on("data", part => { body += part; });
      request.on("end", async () => {
        const change = JSON.parse(body || "{}");
        if (change.task) push({ ...base, ...change.task });
        if (change.set) Object.assign(state, change.set);
        response.end(JSON.stringify({ requests: state.requests, watching: viewers.size }));
      });
      return;
    }
    let body = "";
    request.on("data", part => { body += part; });
    request.on("end", async () => response.end(JSON.stringify(await answer(JSON.parse(body)))));
  });
  const socket = join(home, "engine.sock");
  await new Promise(resolve => server.listen(socket, resolve));
  await save();
  return { socket, state, server, save };
}

/** A copy of Ryoni with the compiled main process, the ask page and an empty main window. */
async function stage(t) {
  const root = await mkdtemp(join(tmpdir(), "ryoni-ask-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const app = join(root, "app"), home = join(root, "engine");
  for (const folder of [app, home, join(root, "bin"), join(root, "config"), join(root, "rt")]) await mkdir(folder, { recursive: true, mode: 0o700 });
  execFileSync(process.execPath, [join(desktop, "node_modules/typescript/bin/tsc"), "-p", join(desktop, "tsconfig.electron.json"), "--outDir", join(app, "dist-electron")], { cwd: desktop });
  await build({
    root: desktop, configFile: false, base: "./", logLevel: "error", plugins: [tailwind()], resolve: { alias: { "~": join(desktop, "src") } },
    define: { "process.env.NODE_ENV": '"production"' },
    build: { outDir: join(app, "dist"), rollupOptions: { input: join(desktop, "ask.html") } },
  });
  await writeFile(join(app, "dist/index.html"), "<!doctype html><title>Ryoni</title><body>Ryoni</body>");
  const launcher = join(root, "bin/engine");
  await writeFile(launcher, `#!${process.execPath}
    const http = require("node:http");
    const socket = process.env.STAND_IN, command = process.argv[2];
    if (command === "ssh-ensure") console.log("RYONI_SSH " + JSON.stringify({ socket }));
    else if (command === "watch-computer") http.get({ socketPath: socket, path: "/computer-live" }, reply => reply.pipe(process.stdout));
    else if (command === "vision-stop") http.request({ socketPath: socket, method: "POST" }, reply => reply.resume()).end(JSON.stringify({ op: "computer-control", action: "pause" }));
    else process.exit(1);`);
  await chmod(launcher, 0o755);
  const engine = await standIn(home);
  t.after(() => { engine.server.closeAllConnections(); engine.server.close(); });
  const env = {
    // Nothing of this computer's own on PATH, so it is Ryoku only when the test says so.
    PATH: join(root, "bin"), HOME: root, XDG_RUNTIME_DIR: join(root, "rt"),
    XDG_CONFIG_HOME: join(root, "config"), XDG_STATE_HOME: join(root, "state"), RYONI_ENGINE_HOME: home,
    RYONI_ENGINE_LAUNCHER: launcher, STAND_IN: engine.socket, MESA_SHADER_CACHE_DISABLE: "true",
    ...(process.env.RYONI_CAPTURE ? { RYONI_CAPTURE: process.env.RYONI_CAPTURE } : {}),
  };
  async function start(script, args = []) {
    await writeFile(join(app, "package.json"), JSON.stringify({ name: "ryoku-ryoni", version: "0.0.0", type: "module", main: "drive.mjs" }));
    await writeFile(join(app, "drive.mjs"), driver(script));
    const assignments = Object.entries(env).map(([name, value]) => `${name}=${value}`);
    // xvfb-run names the display; everything else is replaced.
    const { stdout } = await run("xvfb-run", ["-a", "sh", "-c", 'exec /usr/bin/env -i DISPLAY="$DISPLAY" XAUTHORITY="$XAUTHORITY" "$@"', "sh", ...assignments, electron, "--disable-gpu", "--ozone-platform=x11", "--use-fake-device-for-media-stream", app, ...args],
      { timeout: 90_000, maxBuffer: 1 << 22 });
    const line = stdout.split("\n").find(line => line.startsWith("RESULT "));
    return line && JSON.parse(line.slice(7));
  }
  return { root, engine, start, env };
}

const driver = script => `
  import "./dist-electron/main.mjs";
  import { spawn } from "node:child_process";
  import { mkdirSync, writeFileSync } from "node:fs";
  import { request } from "node:http";
  import { setTimeout as wait } from "node:timers/promises";
  import { app, BrowserWindow, globalShortcut, ipcMain } from "electron";

  const result = {};
  const done = () => console.log("RESULT " + JSON.stringify(result));
  const all = () => BrowserWindow.getAllWindows();
  const box = () => all().find(win => win.getTitle() === "Oni Vision");
  const main = () => all().find(win => win.getTitle() === "Ryoni");
  const js = (win, code) => win.webContents.executeJavaScript(code);
  async function until(what, check) {
    for (let i = 0; i < 400; i++) {
      const value = await check();
      if (value) return value;
      await wait(20);
    }
    throw new Error("Timed out: " + what);
  }
  const engine = (change = {}) => new Promise((resolve, reject) => {
    const client = request({ socketPath: process.env.STAND_IN, method: "POST", path: "/test" }, reply => {
      let body = "";
      reply.on("data", part => { body += part; });
      reply.on("end", () => resolve(JSON.parse(body)));
    });
    client.on("error", reject);
    client.end(JSON.stringify(change));
  });
  const asked = async op => (await engine()).requests.filter(r => r.op === op);
  // The command a compositor binds: a second Ryoni that hands its arguments to this one.
  const command = (...args) => new Promise(resolve => spawn(process.execPath, ["--disable-gpu", "--ozone-platform=x11", app.getAppPath(), ...args], { stdio: "ignore" }).on("close", resolve));
  const text = () => js(box(), "document.body.innerText");
  const complaints = [];
  app.on("web-contents-created", (_event, contents) => contents.on("console-message", event => { if (event.level === "error") complaints.push(event.message); }));
  const click = label => js(box(), "(() => { const b = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === " + JSON.stringify(label) + "); b?.click(); return !!b; })()");
  const key = keyCode => { for (const type of ["keyDown", "char", "keyUp"]) if (type !== "char" || keyCode === "Enter") box().webContents.sendInputEvent({ type, keyCode: keyCode === "Enter" && type === "char" ? "\\r" : keyCode }); };
  async function shot(name) {
    if (!process.env.RYONI_CAPTURE) return;
    mkdirSync(process.env.RYONI_CAPTURE, { recursive: true });
    await wait(350);
    writeFileSync(process.env.RYONI_CAPTURE + "/" + name + ".png", (await box().webContents.capturePage()).toPNG());
  }

  app.whenReady().then(async () => {
    ${script}
  }).catch(error => { result.error = String(error.stack || error); done(); app.exit(1); });
`;

test("the ask box asks, steers, speaks and follows the switch", async t => {
  const { engine, start } = await stage(t);
  const result = await start(`
    await until("the main window", () => main()?.webContents.getURL().endsWith("index.html") && !main().webContents.isLoading());
    result.keys = await js(main(), "window.ryoni.visionKeys()");
    result.registered = globalShortcut.isRegistered("Super+Alt+O");
    result.accessibility = app.accessibilitySupportEnabled;

    let pressed = 0;
    app.on("second-instance", () => { pressed = Date.now(); });
    await command("--oni-vision");
    await until("the box", () => box()?.isVisible());
    await until("its mode", async () => (await text()).includes("Drive"));
    const preferences = box().webContents.getLastWebPreferences();
    result.box = { width: box().getContentSize()[0], height: box().getContentSize()[1], sandbox: preferences.sandbox, isolated: preferences.contextIsolation,
      node: preferences.nodeIntegration, resizable: box().isResizable() };
    result.focused = await until("the field", () => js(box(), "document.activeElement?.getAttribute('aria-label')"));
    result.denied = await js(box(), \`Promise.all([{ op: "omp-chat-search", query: "a" }, { op: "vision-settings-set", patch: { enabled: true } }]
      .map(request => window.ryoni.engine(request).then(() => "allowed", () => "denied")))\`);
    result.voice = await js(box(), "Promise.all([window.ryoni.speechAvailable().then(() => 'allowed', () => 'denied'), window.ryoni.voiceCloudKey('openai', null, false).then(() => 'allowed', () => 'denied')])");
    await shot("ask-idle-dark");

    await command("--oni-vision");
    await until("toggled away", () => !box().isVisible());
    let shown = 0;
    box().once("show", () => { shown = Date.now(); });
    await command("--oni-vision");
    await until("back again", () => shown);
    result.reopen = shown - pressed;

    await click("Drive");
    await until("the modes", async () => (await text()).includes("Dry run"));
    await shot("ask-modes-dark");
    result.tall = await until("room for the modes", () => box().getContentSize()[1] > result.box.height + 100);
    await js(box(), "[...document.querySelectorAll('.vision-ask-modes label')][1].click()");
    await until("the mode saved", async () => (await asked("vision-settings-set")).length);
    await js(box(), "document.querySelector('.vision-ask-field input').focus()");
    key("Escape");
    await until("modes closed or box closed", async () => !box().isVisible() || !(await text()).includes("Dry run"));
    if (!box().isVisible()) { await command("--oni-vision"); await until("open", () => box().isVisible()); }

    ipcMain.removeHandler("ryoni:speech-available");
    ipcMain.handle("ryoni:speech-available", () => true);
    const spoken = [];
    ipcMain.removeHandler("ryoni:speech-wave");
    ipcMain.handle("ryoni:speech-wave", (_event, _id, words) => { spoken.push(words); });
    // The page asked about speech before the stand-in was in place.
    box().webContents.reload();
    await until("reloaded", async () => !box().webContents.isLoading() && (await text()).includes("Background"));
    await js(box(), "document.querySelector('input').focus()");
    await box().webContents.insertText("Find the biggest file in Downloads");
    await shot("ask-typed-dark");
    key("Enter");
    await until("started", async () => (await asked("computer-task")).length);
    result.start = (await asked("computer-task"))[0];
    await until("closed after start", () => !box().isVisible());

    await command("--oni-vision");
    await until("the task", async () => box().isVisible() && (await text()).includes("Working"));
    await shot("ask-working-dark");
    await js(box(), "document.querySelector('input').focus()");
    await box().webContents.insertText("Only videos");
    key("Enter");
    await until("steered", async () => (await asked("computer-task")).length > 1);
    result.steer = (await asked("computer-task"))[1];
    await click("Pause");
    await until("paused", async () => (await text()).includes("Paused"));
    result.paused = (await asked("computer-control"))[0];
    await shot("ask-paused-dark");

    await engine({ task: { state: "paused", goal: "Tidy Downloads", question: "Delete the three old installers in Downloads?", approve: true } });
    await until("the question", async () => (await text()).includes("Yes, go on"));
    await shot("ask-question-dark");
    await until("asked aloud", () => spoken.length);
    await click("Yes, go on");
    await until("answered", async () => (await asked("computer-control")).length > 1);
    result.yes = (await asked("computer-control"))[1];

    await command("--oni-vision-stop");
    await until("stopped by the command", async () => (await asked("computer-control")).length > 2);
    result.stopped = (await asked("computer-control"))[2];
    result.stillOpen = box().isVisible();

    await engine({ task: { state: "done", goal: "Tidy Downloads", reply: "The biggest file is holiday.mkv, 4.2 GB." } });
    await until("the answer", async () => (await text()).includes("4.2 GB"));
    await shot("ask-done-dark");
    result.spoken = [...await until("the answer aloud", () => spoken.length > 1 && spoken)];
    await engine({ set: { theme: "light" } });
    key("Escape");
    await until("Esc closes", () => !box().isVisible());
    await command("--oni-vision");
    await until("light", async () => box().isVisible() && !(await js(box(), "document.documentElement.classList.contains('dark')")));
    result.toldOnce = !(await text()).includes("4.2 GB");
    await shot("ask-idle-light");
    // Dictation is turned on in Ryoni's window; the box hears of it and shows the microphone.
    await js(main(), "localStorage.setItem('ryoni.voice.v1', JSON.stringify({ enabled: true, device: 'auto', shortcut: 'toggle' }))");
    result.mic = await until("the microphone", () => js(box(), "document.querySelector('.voice-control button')?.getAttribute('aria-label')"));
    await shot("ask-mic-light");
    // The box has its own microphone permission, and Enter while it records sends what was said.
    ipcMain.removeHandler("ryoni:voice-transcribe");
    ipcMain.handle("ryoni:voice-transcribe", () => "Open the file manager");
    await js(box(), "document.querySelector('input').focus()");
    await js(box(), "document.querySelector('.voice-control button').click()");
    await until("recording", () => js(box(), "!!document.querySelector('[aria-label=\\"Finish recording\\"]')"));
    await wait(600);
    await shot("ask-recording-light");
    const before = (await asked("computer-task")).length;
    key("Enter");
    await until("dictated task", async () => (await asked("computer-task")).length > before);
    result.dictated = (await asked("computer-task")).at(-1).text;
    await until("closed after dictating", () => !box().isVisible());
    await command("--oni-vision");
    await until("open again", () => box().isVisible());

    await engine({ task: { state: "working", goal: "Rename the screenshots in Pictures by the date they were taken", detail: "Reading 214 files" } });
    await until("working again", async () => (await text()).includes("214"));
    await shot("ask-working-light");
    await engine({ task: { state: "paused", goal: "Send the report", question: "The mail is ready with report.pdf attached. Press Send if it looks right.", hand: true } });
    await until("left to the owner", async () => (await text()).includes("I did it"));
    await shot("ask-hand-light");
    await engine({ task: { state: "done", goal: "Send the report", reply: "Sent." } });

    // the virtual display has no window manager, so nobody else tells the box that it lost the focus
    main().focus(); box().emit("blur");
    await until("losing focus closes it", () => !box().isVisible());

    await js(main(), "window.ryoni.engine({ op: 'vision-settings-set', patch: { enabled: false, keys: { ask: '', stop: '' } } })");
    result.off = { accessibility: app.accessibilitySupportEnabled, registered: globalShortcut.isRegistered("Super+Alt+O"),
      keys: await js(main(), "window.ryoni.visionKeys()"),
      task: await js(main(), "window.ryoni.engine({ op: 'computer-task', text: 'x' }).then(() => 'ran', error => error.message)"),
      pause: await js(main(), "window.ryoni.engine({ op: 'computer-control', action: 'pause' }).then(() => 'passed', error => error.message)") };
    await command("--oni-vision");
    await wait(300);
    result.off.box = !!box()?.isVisible();
    await js(main(), "window.ryoni.engine({ op: 'vision-settings-set', patch: { enabled: true } })");
    result.onAgain = app.accessibilitySupportEnabled;

    // Who gets the screen is said in Ryoni, not here.
    const agree = who => js(main(), "window.ryoni.engine({ op: 'vision-settings-set', patch: { agreed: " + JSON.stringify(who) + " } })");
    await agree([]);
    await command("--oni-vision");
    await until("sent to Ryoni", async () => box() && !box().isVisible() && (await asked("vision-settings")).length);
    await wait(300);
    result.newProvider = { box: box().isVisible() };
    await agree(["ember"]);

    await command("--oni-vision");
    await until("open once more", () => box().isVisible());
    await wait(200);
    result.complaints = complaints.filter(line => !line.includes("request was denied"));
    box().hide();
    done();
    // A hidden box must not keep Ryoni running.
    main().close();
  `);

  assert.equal(result.error, undefined);
  assert.equal(result.keys.ask, "ok");
  assert.match(result.keys.stop, /cannot be a shortcut/);
  assert.equal(result.registered, true);
  assert.equal(result.accessibility, true);
  assert.deepEqual({ ...result.box, height: undefined }, { width: 640, height: undefined, sandbox: true, isolated: true, node: false, resizable: false });
  assert.equal(result.focused, "What should Oni do?");
  assert.deepEqual(result.denied, ["denied", "denied"]);
  assert.deepEqual(result.voice, ["allowed", "denied"]);
  // Measured from the moment the running Ryoni hears the command.
  assert.ok(result.reopen < 150, `reopened in ${result.reopen} ms`);
  assert.equal(result.tall, true);
  assert.deepEqual(result.start, { op: "computer-task", text: "Find the biggest file in Downloads", wait: 0, expected: null, reviewedModels: ["ember/ember"], mode: "background" });
  assert.deepEqual(result.steer, { op: "computer-task", text: "Only videos", expected: { id: "t1", state: "working" }, wait: 0 });
  assert.deepEqual(result.paused, { op: "computer-control", action: "pause", expected: { id: "t1", state: "working" } });
  assert.equal(result.yes.action, "yes");
  assert.equal(result.yes.question, "Delete the three old installers in Downloads?");
  assert.deepEqual(result.stopped, { op: "computer-control", action: "pause" });
  assert.equal(result.stillOpen, true);
  assert.deepEqual(result.spoken, ["Delete the three old installers in Downloads?", "The biggest file is holiday.mkv, 4.2 GB."]);
  assert.equal(result.toldOnce, true);
  assert.equal(result.mic, "Dictate");
  assert.equal(result.dictated, "Open the file manager");
  assert.equal(result.newProvider.box, false);
  assert.deepEqual(result.complaints, []);
  assert.deepEqual(result.off, { accessibility: false, registered: false, keys: { ask: "", stop: "", talk: "" }, task: result.off.task, pause: "passed", box: false });
  assert.match(result.off.task, /Turn on Oni Vision first\./);
  assert.equal(result.onAgain, true);
  assert.ok(engine.state.requests.length);
});

test("with Ryoni Paid empty the ask box sends nothing", async t => {
  const { engine, start } = await stage(t);
  engine.state.off = "paid";
  const result = await start(`
    await until("the main window", () => main()?.webContents.getURL().endsWith("index.html") && !main().webContents.isLoading());
    await command("--oni-vision");
    await until("the box read who is asked", async () => box() && (await asked("vision-settings")).length && (await text()).includes("Drive"));
    await js(box(), "document.querySelector('input').focus()");
    await box().webContents.insertText("Find the biggest file in Downloads");
    result.words = await until("the words", () => js(box(), "document.querySelector('input').value"));
    const go = "document.querySelector('button[type=submit]')";
    result.disabled = await js(box(), go + ".disabled");
    key("Enter");
    await js(box(), go + ".click()");
    await wait(500);
    result.kept = await js(box(), "document.querySelector('input').value");
    result.sent = await asked("computer-task");
    done(); app.exit(0);`);
  assert.equal(result.error, undefined);
  assert.deepEqual(result, { words: "Find the biggest file in Downloads", disabled: true, kept: "Find the biggest file in Downloads", sent: [] });
});

test("on Ryoku the keys go into Ryoku's own shortcuts, and a refusal is said", async t => {
  const { root, engine, start } = await stage(t);
  engine.state.settings.keys = { ask: "Super+Alt+O", stop: "Super+Alt+/", talk: "" };
  await engine.save();
  const log = join(root, "hub.log");
  await writeFile(join(root, "bin/ryoku-shell"), "#!/bin/sh\n", { mode: 0o755 });
  await writeFile(join(root, "bin/ryoku-hub"), `#!/bin/sh
    if [ "$1" = dictation ]; then
      [ "$2" = remove ] && : > '${root}/removed-'"$3"
      [ -e '${root}/removed-tiny' ] && has=false || has=true
      echo '{"model":"","models":[{"id":"tiny","label":"Tiny","installed":'$has',"path":"/none"}]}'; exit
    fi
    printf '%s|' "$@" >> '${log}'; echo >> '${log}'
    case "$3 $4" in
      "add Super + Q") echo "keybind: Super + Q is already used by Close window" >&2; exit 1;;
      "add Super + F9") echo "no compositor" >&2; exit 1;;
    esac`, { mode: 0o755 });
  for (const name of ["ryoku-dictate", "ffmpeg"]) await writeFile(join(root, "bin", name), "#!/bin/sh\n", { mode: 0o755 });
  const result = await start(`
    await until("the main window", () => main()?.webContents.getURL().endsWith("index.html") && !main().webContents.isLoading());
    const remove = id => js(main(), "window.ryoni.voiceRemove(" + JSON.stringify(id) + ").then(s => s.models.map(m => m.installed), e => e.message)");
    result.removed = [await remove("../tiny"), await remove("tiny"), await remove("tiny")];
    const keys = () => js(main(), "window.ryoni.visionKeys()");
    const set = next => js(main(), "window.ryoni.engine({ op: 'vision-settings-set', patch: { keys: " + JSON.stringify(next) + " } })").then(keys);
    result.first = await keys();
    result.twice = globalShortcut.isRegistered("Super+Alt+O");
    result.traded = await set({ ask: "Super+Alt+/", stop: "Super+Alt+O", talk: "" });
    result.refused = await set({ ask: "Super+Q", stop: "", talk: "" });
    result.fallback = await set({ ask: "Super+F9", stop: "", talk: "" });
    result.own = globalShortcut.isRegistered("Super+F9");
    done();
    app.exit();
  `);
  assert.equal(result.error, undefined);
  assert.deepEqual(result.first, { ask: "ok", stop: "ok", talk: "" });
  assert.match(result.removed[0], /not on this computer/);
  assert.deepEqual(result.removed[1], [false]);
  assert.match(result.removed[2], /not on this computer/);
  assert.equal(result.twice, false, "one press must not open and close the box");
  assert.deepEqual(result.traded, { ask: "ok", stop: "ok", talk: "" });
  assert.match(result.refused.ask, /already uses these keys for “Close window”/);
  assert.deepEqual([result.fallback.ask, result.own], ["ok", true], "a Ryoku that cannot bind leaves it to the app");
  const line = (verb, keys, command) => `desktop|keybind|${verb}|${keys}|${command}|`;
  const ask = "ryoni --oni-vision", stop = "ryoni --oni-vision-stop";
  assert.deepEqual((await readFile(log, "utf8")).trim().split("\n"), [
    line("add", "Super + Alt + O", ask), line("add", "Super + Alt + slash", stop),
    line("remove", "Super + Alt + O", ask), line("remove", "Super + Alt + slash", stop),
    line("add", "Super + Alt + slash", ask), line("add", "Super + Alt + O", stop),
    line("remove", "Super + Alt + slash", ask), line("remove", "Super + Alt + O", stop), line("add", "Super + Q", ask),
    line("remove", "Super + Q", ask), line("add", "Super + F9", ask)]);
});

test("the talk command listens, sends once, and never leaves the microphone open", async t => {
  const { engine, start } = await stage(t);
  engine.state.settings.speak = false;
  engine.state.settings.keys.talk = "Super+Alt+T";
  await engine.save();
  const result = await start(`
    await until("the main window", () => main()?.webContents.getURL().endsWith("index.html") && !main().webContents.isLoading());
    result.registered = globalShortcut.isRegistered("Super+Alt+T");
    ipcMain.removeHandler("ryoni:voice-transcribe");
    ipcMain.handle("ryoni:voice-transcribe", () => "Open the file manager");
    const talk = () => command("--oni-vision-talk");
    const listening = () => js(box(), "!!document.querySelector('[aria-label=\\"Finish recording\\"]')");
    const idle = () => js(box(), "!!document.querySelector('[aria-label=\\"Dictate\\"]')");
    // Every stream the page opens is kept, and "slow" holds the next one until the test lets it through.
    const watch = () => js(box(), \`(() => {
      const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      window.streams = [];
      navigator.mediaDevices.getUserMedia = async options => {
        if (window.missing) throw new DOMException("none", "NotFoundError");
        if (window.slow) await new Promise(go => { window.go = go; });
        const stream = await real(options);
        window.streams.push(stream);
        return stream;
      };
    })()\`);
    const open = () => js(box(), "window.streams.flatMap(s => s.getTracks()).filter(t => t.readyState === 'live').length");
    const opened = () => js(box(), "window.streams.length");
    const hidden = () => until("hidden", () => !box().isVisible());

    await talk();
    await until("not set up", async () => box()?.isVisible() && (await text()).includes("Dictation is not set up"));
    result.unset = await js(box(), "!!document.querySelector('.voice-control')");
    box().webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
    await hidden();

    await js(main(), "localStorage.setItem('ryoni.voice.v1', JSON.stringify({ enabled: true, device: 'auto', shortcut: 'toggle' }))");
    await until("dictation on", idle);
    await watch();

    // Pressed twice before the microphone has opened.
    await js(box(), "window.slow = true");
    await talk();
    await until("opening", async () => (await text()).includes("Opening mic"));
    await talk();
    await wait(200);
    await js(box(), "window.slow = false; window.go()");
    await until("given up", idle);
    result.early = { opened: await opened(), open: await open(), tasks: (await asked("computer-task")).length, shown: box().isVisible() };

    // Closing the box stops the microphone.
    await talk();
    await until("recording", listening);
    result.recording = await open();
    main().focus(); box().emit("blur");
    await hidden();
    await until("closed microphone", async () => !(await open()));

    await talk();
    await until("recording again", async () => box().isVisible() && await listening());
    await wait(600);
    await talk();
    await until("sent", async () => (await asked("computer-task")).length);
    await hidden();
    await wait(300);
    result.sent = (await asked("computer-task")).map(r => r.text);
    result.after = await open();

    // A held key: letting go sends, and letting go with nothing recording does nothing.
    const before = (await asked("computer-task")).length;
    await engine({ task: { id: "t1", state: "done", goal: "x", reply: "Done." } });
    await talk();
    await until("recording while held", async () => box().isVisible() && await listening());
    await wait(600);
    await command("--oni-vision-talked");
    await until("sent on letting go", async () => (await asked("computer-task")).length > before);
    await hidden();
    await command("--oni-vision-talked");
    await wait(300);
    result.held = { sent: (await asked("computer-task")).length - before, open: await open(), shown: box().isVisible() };

    // No microphone: the box says so.
    await js(box(), "window.missing = true");
    await talk();
    await until("no microphone", async () => (await text()).includes("microphone is unavailable"));
    box().hide();

    // Two presses before a new box has loaded take each other back.
    box().destroy();
    await until("gone", () => !box());
    app.emit("second-instance", {}, ["--oni-vision-talk"]);
    app.emit("second-instance", {}, ["--oni-vision-talk"]);
    await until("the new box", async () => box()?.isVisible() && await idle());
    await wait(500);
    result.twice = await idle();
    done();
    app.exit();
  `);

  assert.equal(result.error, undefined);
  assert.equal(result.registered, true);
  assert.equal(result.unset, false);
  assert.deepEqual(result.early, { opened: 1, open: 0, tasks: 0, shown: true });
  assert.equal(result.recording, 1);
  assert.deepEqual(result.sent, ["Open the file manager"]);
  assert.equal(result.after, 0);
  assert.deepEqual(result.held, { sent: 1, open: 0, shown: false });
  assert.equal(result.twice, true);

  // Started by the command itself, with no Ryoni open, it listens at once.
  const cold = await start(`
    await until("listening", () => box()?.isVisible() && js(box(), "!!document.querySelector('[aria-label=\\"Finish recording\\"]')"));
    result.windows = all().map(win => win.getTitle());
    done();
    app.exit();`, ["--oni-vision-talk"]);
  assert.deepEqual(cold, { windows: ["Oni Vision"] });
});

test("the command line opens only the box, stops a task with no window open, and keeps what Ryoku had allowed", async t => {
  const { root, engine, start } = await stage(t);
  const report = `
    await wait(600);
    result.windows = all().map(win => win.getTitle());
    result.accessibility = app.accessibilitySupportEnabled;
    done();
    app.exit();`;
  // No window at all, and it leaves by itself.
  assert.equal(await start(report, ["--oni-vision-stop"]), undefined);
  assert.deepEqual(engine.state.requests, [{ op: "computer-control", action: "pause" }]);

  const only = await start(`
    await until("the box alone", () => box()?.isVisible());
    result.windows = all().map(win => win.getTitle());
    done();
    app.exit();`, ["--oni-vision"]);
  assert.deepEqual(only.windows, ["Oni Vision"]);

  delete engine.state.settings.enabled;
  engine.state.settings.speak = false;
  await engine.save();
  assert.equal((await start(report)).accessibility, false);
  await writeFile(join(root, "bin/ryoku-shell"), "#!/bin/sh\n", { mode: 0o755 });
  await mkdir(join(root, "config/ryoku"), { recursive: true });
  await writeFile(join(root, "config/ryoku/agent.conf"), "computer_use = true\n");
  assert.equal((await start(report)).accessibility, true);
});

test("the launcher passes Oni Vision's commands on", async t => {
  const root = await mkdtemp(join(tmpdir(), "ryoni-launch-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const folder of ["bin", "electron"]) await mkdir(join(root, folder));
  for (const file of ["ryoku-ryoni", "runtime.sh"]) await writeFile(join(root, "bin", file), await readFile(join(desktop, "../bin", file)), { mode: 0o755 });
  await writeFile(join(root, "electron/electron"), "#!/bin/sh\nshift\necho \"$@\"\n", { mode: 0o755 });
  for (const argument of ["--oni-vision", "--oni-vision-stop", "--oni-vision-talk", "ryoni://vision"]) {
    const { stdout } = await run(join(root, "bin/ryoku-ryoni"), [argument], { env: { PATH: "/usr/bin:/bin", HOME: root, RYONI_ENGINE_HOME: root } });
    assert.equal(stdout.trim(), argument);
  }
});
