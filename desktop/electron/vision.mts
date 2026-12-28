// Oni Vision's part of the main process: its on switch, the ask box, three shortcuts and spoken answers.
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { app, BrowserWindow, globalShortcut, ipcMain, screen, type IpcMainEvent, type IpcMainInvokeEvent } from "electron";
import { ryokuHere } from "./ryoku.mjs";

type Keys = { ask: string; stop: string; talk: string };
type Settings = { enabled?: unknown; speak?: unknown; keys?: Partial<Keys> };
type Task = { id?: string; state?: string; question?: string; reply?: string };

const page = fileURLToPath(new URL("../dist/ask.html", import.meta.url));
export const askUrl = pathToFileURL(page).href;

/** The engine's settings file, read here because the gates must answer before the engine runs. */
function saved(): Settings {
  const home = process.env.RYONI_ENGINE_HOME || join(process.env.XDG_STATE_HOME || join(homedir(), ".local/state"), "ryoku", "ryoni-engine");
  try { return JSON.parse(readFileSync(join(home, "computer-settings.json"), "utf8")) ?? {}; } catch { return {}; }
}

export function visionOn() {
  const { enabled } = saved();
  if (typeof enabled === "boolean") return enabled;
  // Whoever let Ryoku use this computer before Oni Vision had its own switch keeps that.
  if (!ryokuHere()) return false;
  try { return /^\s*computer_use\s*=\s*true\s*$/m.test(readFileSync(join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "ryoku", "agent.conf"), "utf8")); }
  catch { return false; }
}

const named: Record<string, string> = { Print: "PrintScreen", Minus: "-", Equal: "=", Comma: ",", Period: ".", Slash: "/", Backslash: "\\" };
const noShortcuts = "This desktop does not let apps take shortcuts. Bind the command below in its own settings.";

// Chromium reports success on Wayland whether or not the desktop will ever send the key.
async function deaf() {
  if (!process.env.WAYLAND_DISPLAY || app.commandLine.getSwitchValue("ozone-platform") === "x11") return false;
  // Their portals take the request and then leave the key to the compositor's own config.
  if (/hyprland|niri/i.test(process.env.XDG_CURRENT_DESKTOP ?? "")) return true;
  return new Promise<boolean>(resolve => execFile("dbus-send", ["--session", "--print-reply", "--dest=org.freedesktop.portal.Desktop",
    "/org/freedesktop/portal/desktop", "org.freedesktop.DBus.Properties.Get", "string:org.freedesktop.portal.GlobalShortcuts", "string:version"],
  { timeout: 4000 }, error => resolve(!!error)));
}

const commands: Keys = { ask: "ryoni --oni-vision", stop: "ryoni --oni-vision-stop", talk: "ryoni --oni-vision-talk" };
const which = ["ask", "stop", "talk"] as const;
const keysyms: Record<string, string> = { Space: "space", Enter: "Return", PageUp: "Page_Up", PageDown: "Page_Down", Plus: "plus",
  Minus: "minus", "-": "minus", Equal: "equal", "=": "equal", Comma: "comma", ",": "comma", Period: "period", ".": "period",
  Slash: "slash", "/": "slash", Backslash: "backslash", "\\": "backslash", ";": "semicolon", "'": "apostrophe",
  "[": "bracketleft", "]": "bracketright", "`": "grave" };

/** Ryoku binds the keys in whichever compositor runs, and they also start a closed Ryoni. Undefined when it cannot. */
async function ryokuKeys(before: Partial<Keys>, next: Partial<Keys>): Promise<Keys | undefined> {
  const hub = (verb: "add" | "remove", name: keyof Keys, wish: string) => new Promise<string>(resolve => execFile("ryoku-hub",
    ["desktop", "keybind", verb, wish.split("+").map(part => keysyms[part] ?? part).join(" + "), commands[name]],
    { timeout: 15_000 }, (error, _out, said) => resolve(error ? said || error.message : "")));
  // all the old ones first, so that two shortcuts can trade keys
  for (const name of which) if (before[name] && before[name] !== next[name]) await hub("remove", name, before[name]);
  const taken: Keys = { ask: "", stop: "", talk: "" };
  for (const name of which) {
    if (!next[name]) continue;
    const refused = await hub("add", name, next[name]);
    const owner = /is already used by (.+)/.exec(refused)?.[1];
    if (refused && !owner) return undefined;
    taken[name] = owner ? `Ryoku already uses these keys for “${owner.trim()}”. Choose other ones.` : "ok";
  }
  return taken;
}

const width = 640;
// Long enough that the next press is instant, short enough not to hold a renderer all day.
const keep = 5 * 60_000;

export function registerVision(host: {
  rendererUrl: string;
  preload: string;
  launcher: string;
  /** Always the engine of this computer, whatever environment the window shows. */
  engine(request: { op: string; [key: string]: unknown }): Promise<unknown>;
  /** Ryoni itself, on the Oni Vision page. */
  open(): void;
  restarting(): boolean;
}) {
  let box: BrowserWindow | undefined, ready = false, wanted = false, listen = false, say: string | undefined;
  let idle: NodeJS.Timeout | undefined, retry: NodeJS.Timeout | undefined;
  let holding: ChildProcess | undefined;
  let watcher: ChildProcess | undefined, task: Task | null | undefined, heard: string | undefined, fresh = true;
  let on = false, bound = "", quitting = false;
  let keys: Promise<Keys> = Promise.resolve({ ask: "", stop: "", talk: "" });

  const send = (value: object) => { if (box && ready && !box.isDestroyed()) box.webContents.send("ryoni:vision-ask", value); };
  const fromBox = (event: IpcMainEvent | IpcMainInvokeEvent) =>
    !!box && event.sender === box.webContents && event.senderFrame?.url === askUrl && !event.senderFrame.parent;
  const busy = () => task?.state === "working" || task?.state === "paused";

  // One watch of the running task, for the box and for speaking. It follows the switch.
  function sync() {
    clearTimeout(retry);
    const want = !quitting && !host.restarting() && visionOn() && (saved().speak === true || !!box);
    if (want === !!watcher) return;
    if (!want) {
      watcher!.kill();
      watcher = undefined;
      task = undefined;
      return;
    }
    const child = watcher = spawn(host.launcher, ["watch-computer"], { stdio: ["ignore", "pipe", "ignore"] });
    fresh = true;
    createInterface({ input: child.stdout! }).on("line", line => {
      try { if (watcher === child) update(JSON.parse(line)); } catch { child.kill(); }
    });
    const lost = () => {
      if (watcher !== child) return;
      watcher = undefined;
      update(undefined);
      retry = setTimeout(sync, 3000);
    };
    child.on("error", lost);
    child.once("close", lost);
  }

  function update(next?: Task | null) {
    task = next;
    send({ type: "task", task });
    if (next === undefined) return;
    const key = next ? `${next.id} ${next.state} ${next.question ?? ""}` : "";
    // What stood there before the watch began is not news.
    const first = fresh;
    fresh = false;
    if (key === heard) return;
    heard = key;
    if (first || saved().speak !== true) return;
    const text = next?.state === "done" ? next.reply : next?.state === "paused" ? next.question : undefined;
    if (text) speak(text);
  }

  // The ask page owns the read aloud player and the owner's voice, so a hidden one does the talking.
  function speak(text: string) {
    say = text.slice(0, 12_000);
    if (!box) create();
    else if (ready) { send({ type: "say", text: say }); say = undefined; }
    if (!box!.isVisible()) rest();
  }

  function create() {
    const win = box = new BrowserWindow({
      title: "Oni Vision", width, height: 132, useContentSize: true, show: false,
      frame: false, transparent: true, resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
      alwaysOnTop: true, skipTaskbar: true,
      // Hidden it must still count as visible, or it may not play speech.
      webPreferences: { preload: host.preload, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    });
    ready = false;
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", event => event.preventDefault());
    win.on("blur", hide);
    win.on("closed", () => {
      if (box !== win) return;
      box = undefined;
      ready = wanted = listen = false;
      clearTimeout(idle);
      sync();
    });
    void win.loadFile(page);
    sync();
  }

  function show() {
    const win = box!, area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    // Wayland places windows itself and ignores this.
    win.setPosition(Math.round(area.x + (area.width - width) / 2), Math.round(area.y + area.height / 4));
    send({ type: "task", task });
    send({ type: "open" });
    win.show();
    win.focus();
    if (listen) { listen = false; send({ type: "talk" }); }
  }

  function hide() {
    wanted = listen = false;
    if (!box?.isVisible()) return;
    box.hide();
    send({ type: "close" });
    rest();
  }

  // A running task keeps the box, so that its answer can still be spoken.
  function rest() {
    clearTimeout(idle);
    idle = setTimeout(() => {
      if (box?.isVisible()) return;
      if (busy()) rest();
      else box?.destroy();
    }, keep);
  }

  function toggle() {
    if (!app.isReady()) return;
    if (!visionOn()) { hide(); host.open(); return; }
    if (wanted || box?.isVisible()) { hide(); return; }
    open();
  }

  function open() {
    clearTimeout(idle);
    wanted = !ready;
    if (!box) create();
    else if (ready) show();
  }

  function talk() {
    if (!app.isReady()) return;
    if (!visionOn()) { hide(); host.open(); return; }
    if (box?.isVisible()) { send({ type: "talk" }); return; }
    // A second press while the box is still loading takes the first one back, so nothing records.
    listen = !listen;
    if (!wanted) open();
  }

  /** The held talk key was let go. A box that was still loading then goes on listening, as after a tap. */
  function talked() { if (box?.isVisible()) send({ type: "talked" }); }

  // bin/ryoku-ryoni does this for a key the compositor binds.
  function talkKey() {
    if (holding) return;
    talk();
    holding = execFile(process.env.RYONI_VISION || "oni-vision", ["held"], error => { holding = undefined; if (!error) talked(); });
  }

  function stop() {
    send({ type: "quiet" });
    void host.engine({ op: "computer-control", action: "pause" }).catch(() => undefined);
  }

  function bind(next: Partial<Keys> = {}) {
    const chosen = JSON.stringify([next.ask ?? "", next.stop ?? "", next.talk ?? ""]);
    // Registering again can make the desktop ask the owner again.
    if (chosen === bound) return;
    const [ask, stopping, talking] = JSON.parse(bound || "[]") as string[];
    bound = chosen;
    globalShortcut.unregisterAll();
    if (!ryokuHere()) { keys = own(next); return; }
    // one change at a time, and only the newest may fall back to the app's own keys
    keys = keys.then(() => ryokuKeys({ ask, stop: stopping, talk: talking }, next))
      .then(taken => taken ?? (bound === chosen ? own(next) : { ask: "", stop: "", talk: "" }));
  }

  function own(next: Partial<Keys>): Promise<Keys> {
    const one = (wish: string | undefined, press: () => void) => {
      if (!wish) return "";
      try {
        return globalShortcut.register(wish.split("+").map(part => named[part] ?? part).join("+"), press)
          ? "ok" : "Another app already uses these keys. Choose other ones.";
      } catch { return "These keys cannot be a shortcut. Choose other ones."; }
    };
    const taken = { ask: one(next.ask, toggle), stop: one(next.stop, stop), talk: one(next.talk, talkKey) };
    return deaf().then(deafened => deafened
      ? { ask: next.ask ? noShortcuts : "", stop: next.stop ? noShortcuts : "", talk: next.talk ? noShortcuts : "" } : taken);
  }

  ipcMain.handle("ryoni:vision-keys", event => {
    if (event.senderFrame?.url !== host.rendererUrl || event.senderFrame.parent) throw new Error("The workspace request was denied.");
    return keys;
  });
  // The page has subscribed, so nothing sent from here on is lost.
  ipcMain.handle("ryoni:vision-ask-ready", event => {
    if (!fromBox(event)) throw new Error("The workspace request was denied.");
    ready = true;
    if (wanted) { wanted = false; show(); }
    else send({ type: "task", task });
    if (say) { send({ type: "say", text: say }); say = undefined; }
  });
  ipcMain.on("ryoni:vision-ask-size", (event, height: unknown) => {
    if (fromBox(event) && typeof height === "number" && Number.isFinite(height))
      box!.setContentSize(width, Math.min(640, Math.max(96, Math.ceil(height))));
  });
  ipcMain.on("ryoni:vision-ask-close", event => { if (fromBox(event)) hide(); });
  ipcMain.on("ryoni:vision-open", event => { if (fromBox(event)) { hide(); host.open(); } });

  return {
    toggle,
    talk,
    talked,
    stop,
    sync,
    contents: () => box?.webContents,
    /** The box starts and steers a task and picks its mode. It reads the rest and changes nothing else. */
    may(event: IpcMainInvokeEvent, request: { op?: string; patch?: object }) {
      return fromBox(event) && (["get", "ryoku-native", "vision-settings", "computer-task", "computer-control", "computer-status"].includes(request?.op ?? "")
        || request?.op === "vision-settings-set" && Object.keys(request.patch ?? {}).join() === "mode");
    },
    start() {
      on = visionOn();
      if (on) app.setAccessibilitySupportEnabled(true);
      bind(saved().keys);
      sync();
    },
    changed(settings: Settings) {
      if (!!settings.enabled !== on) app.setAccessibilitySupportEnabled(on = !!settings.enabled);
      bind(settings.keys);
      sync();
    },
    /** A hidden box must not keep Ryoni running after its window is closed. */
    mainClosed() { if (box && !box.isVisible()) box.destroy(); },
    quit() { quitting = true; sync(); },
  };
}
