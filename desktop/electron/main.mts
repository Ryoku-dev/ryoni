import { captureSources } from "./capture-sources.mjs";
import { engineWait } from "./engine-wait.mjs";
import { registerUpdates } from "./runtime-updates.mjs";
import { registerDesktopUpdates } from "./desktop-updates.mjs";
import { mkdir, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { execFile, spawn } from "node:child_process";
import { request as httpRequest } from "node:http";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { app, nativeImage, BrowserWindow, clipboard, desktopCapturer, dialog, ipcMain, Notification, session, shell, type Session, type WebContents } from "electron";
import { parseLaunchLink, type RyoniLaunchTarget } from "./chat-links-api.mjs";
import { ryokuHere } from "./ryoku.mjs";
import { oniHelper, oniQuestionBody, renameOniChoice, updateOniOnStart, type OniReply } from "./oni-helper.mjs";
import { desktopRecovery } from "./recovery-store.mjs";
import { editWorkspace, revealFolder, workspaceEditors } from "./file-manager.mjs";
import { openResultFile } from "./result-file.mjs";
import { githubAssetUrl } from "./github-asset-url.mjs";
import { interactivePrompts } from "./ssh-prompts.mjs";
import { SshVoice } from "./ssh-voice.mjs";
import { SshFileTransfer } from "./ssh-file-transfer.mjs";
import { SshEnvironments } from "./ssh-environments.mjs";
import { clipboardVideo, sampleVideo, type VideoSource } from "./video-frames.mjs";
import { registerVoiceIpc } from "./voice.mjs";
import { keepShownFrames, registerShownMedia } from "./shown-media.mjs";
import { askUrl, registerVision, visionOn } from "./vision.mjs";

const directory = import.meta.dirname;
const index = fileURLToPath(new URL("../dist/index.html", import.meta.url));
const rendererUrl = pathToFileURL(index).href;

let window: BrowserWindow | null = null;
let restarting: Promise<void> | undefined;
let resumeEngine: (() => void) | undefined;
function pauseForRestart(pause: boolean) {
  if (pause) restarting = new Promise(resolve => { resumeEngine = resolve; });
  else {
    resumeEngine?.();
    resumeEngine = undefined;
    restarting = undefined;
  }
  vision.sync();
}
let selected = getTarget(process.argv);
const checkoutLauncher = fileURLToPath(new URL("../../bin/ryoku-ryoni-engine", import.meta.url));
const launcher = process.env.RYONI_ENGINE_LAUNCHER || checkoutLauncher;
const watchers = new Map<string, { key: number; cancel: () => void }>();

// Asking the launcher once for the socket lets every later request skip starting a process.
let engineSocket: Promise<string | undefined> | undefined;
function localSocket() {
  return engineSocket ??= new Promise(resolve => {
    execFile(launcher, ["ssh-ensure"], { timeout: 12_000 }, (_error, stdout) => {
      const path = (() => { try { return JSON.parse(/^RYONI_SSH (.+)$/m.exec(stdout)?.[1] ?? "").socket; } catch { return undefined; } })();
      if (typeof path !== "string") engineSocket = undefined;
      resolve(typeof path === "string" ? path : undefined);
    });
  });
}

/** Undefined means nothing was sent, so the launcher can start the engine and take the request. */
function directRequest<T>(socketPath: string | undefined, body: string, timeout: number) {
  return new Promise<T | undefined>((resolve, reject) => {
    if (!socketPath) { resolve(undefined); return; }
    const client = httpRequest({ socketPath, method: "POST", path: "/rpc", timeout,
      headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) } }, response => {
      const parts: Buffer[] = [];
      response.on("data", part => parts.push(part));
      response.on("error", reject);
      response.on("end", () => {
        try {
          const reply = JSON.parse(Buffer.concat(parts).toString("utf8"));
          if (response.statusCode === 200) resolve(reply);
          else reject(new Error(String(reply.error || "Ryoni could not complete the request.").slice(0, 500)));
        } catch { reject(new Error("Ryoni returned an incomplete response.")); }
      });
    });
    client.on("timeout", () => client.destroy(new Error("Ryoni did not respond.")));
    client.on("error", error => {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (["ENOENT", "ECONNREFUSED"].includes(code)) { engineSocket = undefined; resolve(undefined); }
      // The engine went away with the request open. Node's own words for it are "socket hang up".
      else reject(code === "ECONNRESET" || code === "EPIPE" ? new Error("Ryoni restarted in the middle of this. Try again.") : error);
    });
    client.end(body);
  });
}

function watchEngine(sender: WebContents, channel: string, key: number, args: string[], localInput?: () => Promise<string | undefined>) {
  if (restarting) { sender.send(channel, key, undefined); return; }
  watchers.get(channel)?.cancel();
  let stop = () => {};
  const watcher = { key, cancel: () => stop() };
  watchers.set(channel, watcher);
  function forward(value?: unknown) {
    if (watchers.get(channel) === watcher && !sender.isDestroyed()) sender.send(channel, key, value);
  }
  function finish() {
    forward();
    if (watchers.get(channel) === watcher) watchers.delete(channel);
  }
  void Promise.all([ssh.socket(), localInput?.()]).then(([socket, input]) => {
    if (watchers.get(channel) !== watcher || sender.isDestroyed()) return;
    if (localInput && (!input || ssh.active)) { finish(); return; }
    const child = spawn(launcher, args, { stdio: ["pipe", "pipe", "ignore"], env: launchEnvironment(socket) });
    child.stdin.on("error", () => {}).end(input);
    const lines = createInterface({ input: child.stdout });
    stop = () => { lines.close(); child.kill(); };
    lines.on("line", line => {
      try { forward(JSON.parse(line)); } catch { watcher.cancel(); }
    });
    child.on("error", finish);
    child.once("close", finish);
  }, finish);
}

function unwatchEngine(channel: string, key: unknown) {
  const watcher = watchers.get(channel);
  if (watcher?.key !== key) return;
  watchers.delete(channel);
  watcher?.cancel();
}

app.setName("Ryoni");
app.setDesktopName("ryoku-ryoni.desktop");
app.commandLine.appendSwitch("class", "ryoku-ryoni");
// Electron does not notice AT-SPI on Linux, so Oni would find this window
// empty. Build the tree, which costs some speed, only while Oni Vision is on.
// Wayland gives an app global shortcuts only through the portal.
app.commandLine.appendSwitch("enable-features", "GlobalShortcutsPortal");

app.setPath("userData", join(process.env.XDG_STATE_HOME || join(homedir(), ".local/state"), "ryoku", "ryoni-desktop"));
// A driver that cannot bring up Electron's GPU process takes the whole app with it:
// "GPU process isn't usable. Goodbye." leaves its last frame on screen, so a window that died looks
// like a window that ignored a click. One such death writes the marker below, and the next start
// runs without the graphics card rather than dying again.
const softwareMarker = join(app.getPath("userData"), "no-gpu");
if (existsSync(softwareMarker)) app.commandLine.appendSwitch("disable-gpu");
app.on("child-process-gone", (_event, details) => {
  if (details.type !== "GPU" || details.reason === "clean-exit") return;
  void writeFile(softwareMarker, `${details.reason}\n`).catch(() => {});
});
const ssh = new SshEnvironments(app.getPath("userData"), launcher);
const sshPrompts = interactivePrompts(prompt => window?.webContents.send("ryoni:ssh-prompt", prompt));
let remoteFolder: { id: number; resolve: (path?: string) => void } | undefined;
let nextFolder = 0;

function chooseRemoteFolder(sender: WebContents, path?: string, readOnly = false, kind: "folder" | "iso" = "folder") {
  remoteFolder?.resolve();
  return new Promise<string | undefined>(resolve => {
    const id = ++nextFolder;
    remoteFolder = { id, resolve };
    sender.send("ryoni:remote-folder", { id, path, readOnly, kind });
  });
}

function launchEnvironment(socket?: string) {
  return socket ? { ...process.env, RYONI_TUNNEL_SOCKET: socket } : process.env;
}


function getId(args: string[], flag: string) {
  const id = args.find(arg => arg.startsWith(flag))?.slice(flag.length) ?? "";
  return /^[a-z0-9:-]{1,90}$/i.test(id) ? id : "";
}

function getTarget(args: string[]): RyoniLaunchTarget | undefined {
  if (args.includes("--oni-helper-settings")) return { kind: "view", view: "oni-helper-settings" };
  const link = args.find(arg => /^ryoni:\/\//i.test(arg));
  if (link) return parseLaunchLink(link);
  const botId = getId(args, "--bot=");
  if (botId) return { kind: "bot", botId, id: getId(args, "--thread=") };
}

function presentTarget(target?: RyoniLaunchTarget) {
  if (target) {
    selected = target;
    window?.webContents.send("ryoni:target", target);
  }
  // Ryoni may have been started only for the ask box.
  if (!window && app.isReady()) openWindow();
  if (window?.isMinimized()) window.restore();
  window?.focus();
}

/** The commands people bind in their compositor. */
function visionCommand(args: string[]) {
  if (args.includes("--oni-vision-stop")) vision.stop();
  else if (args.includes("--oni-vision-talk")) vision.talk();
  else if (args.includes("--oni-vision-talked")) vision.talked();
  else if (args.includes("--oni-vision-live")) vision.live();
  else if (args.includes("--oni-vision")) vision.toggle();
  else return false;
  return true;
}

// Keep the workspace capability out of renderer replies and agent tool arguments.
const vaultOwners = new Map<string, string>();
let unlockedWorkspace: { id?: string; socket?: string } | undefined;

type EngineReply = { ryokuResultFile?: boolean; resultFilePath?: string;  computerSettings?: { enabled?: boolean }; vision?: { settings: { enabled: boolean; speak: boolean; keys: { ask: string; stop: string } } }; ompBrowserUrl?: string; ompAuthFlow?: { browserUrl?: string }; botAppFlow?: { browserUrl?: string };
  botFileImport?: { imported: string[]; skipped: string[] }; botFileError?: string; vault?: { status?: string } };

// "here" asks this computer's engine even while the window shows another environment.
async function engine(request: { op?: string; [key: string]: unknown }, scope?: { id?: string; socket?: string; here?: true }) {
  // A renderer refresh during the handoff must not respawn the old engine.
  if (restarting) await restarting;
  const environment = scope ? scope.id : ssh.active;
  const remote = !!environment;
  if (remote && request?.op === "ryoku-result-file") throw new Error("Open This computer to hand files to desktop apps.");
  if (request?.op?.startsWith("computer-") || request?.op?.startsWith("vision-")) {
    if (remote && request.op !== "computer-status") throw new Error("Oni Vision works on the computer in front of you. Open This computer.");
    const stopping = request.op === "computer-control" && (request.action === "pause" || request.action === "cancel");
    if ((request.op === "computer-task" || request.op === "computer-control") && !stopping && !visionOn()) throw new Error("Turn on Oni Vision first.");
  }
  if (request?.op === "agent-vault" || request?.op?.startsWith("bot-apps-") || request?.op === "conversation-approval") {
    const key = environment ?? "";
    const vaultOwner = vaultOwners.get(key) ?? randomUUID();
    vaultOwners.set(key, vaultOwner);
    request = { ...request, vaultOwner };
  }
  const input = JSON.stringify(remote && request?.op === "init" ? { op: "get" } : request);
  if (!input || input.length > 12 * 1024 * 1024 || !request?.op || request.op === "stop") {
    throw new Error("Invalid workspace request.");
  }
  const timeout = engineWait(request.op, request.action);
  const socket = remote ? scope?.socket ?? await ssh.socket() : undefined;
  if (!scope?.here && environment !== ssh.active || remote && !socket) throw new Error("The workspace changed. Retry in the current environment.");
  const handled = (reply: EngineReply) => {
    if (reply.computerSettings) reply.computerSettings.enabled = !remote && visionOn();
    if (request.op === "vision-settings-set" && reply.vision) vision.changed(reply.vision.settings);
    if (request.op === "agent-vault" && reply.vault && environment === ssh.active) {
      unlockedWorkspace = reply.vault.status === "open" ? { id: environment, socket } : undefined;
    }
    return reply;
  };
  const direct = await directRequest<EngineReply>(socket ?? await localSocket(), input, timeout);
  if (direct) return handled(direct);
  return new Promise<EngineReply>((resolve, reject) => {
    const child = execFile(launcher, ["rpc"], { timeout, maxBuffer: 16 * 1024 * 1024, env: launchEnvironment(socket) }, (error, stdout, stderr) => {
      if (error) { reject(new Error(stderr.trim().slice(0, 500) || "Ryoni is unavailable.")); return; }
      try {
        resolve(handled(JSON.parse(stdout)));
      } catch { reject(new Error("Ryoni returned an incomplete response.")); }
    });
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(input);
  });
}

async function lockWorkspace() {
  const workspace = unlockedWorkspace;
  if (!workspace) return;
  unlockedWorkspace = undefined;
  // The engine outlives its window. If the workspace is offline, the engine's idle timeout still applies.
  await Promise.race([engine({ op: "agent-vault", request: { action: "lock" } }, workspace).catch(() => undefined), delay(1500)]);
  vaultOwners.delete(workspace.id ?? "");
}

const vision = registerVision({
  rendererUrl, launcher, preload: join(directory, "preload.cjs"),
  engine: request => engine(request, { here: true }),
  open: () => presentTarget(parseLaunchLink("ryoni://vision")),
  restarting: () => !!restarting,
});

// Both windows share one session, so one pair of handlers answers for them.
function guard(session: Session) {
  const page = (contents: WebContents | null, url?: string) => !!contents &&
    (contents === window?.webContents && url === rendererUrl || contents === vision.contents() && url === askUrl);
  session.setPermissionCheckHandler((contents, permission, origin, details) =>
    // A notification check names only the origin. This session loads no other page.
    permission === "notifications" ? (!contents || contents === window?.webContents) && origin.startsWith("file://") :
    String(permission) === "display-capture" ? contents === window?.webContents && details.isMainFrame && details.requestingUrl === rendererUrl :
    permission === "media" && details.mediaType === "audio" && details.isMainFrame && page(contents, details.requestingUrl));
  session.setPermissionRequestHandler((contents, permission, callback, details) => {
    const display = permission === "display-capture" ||
      (permission === "media" && "mediaTypes" in details && details.mediaTypes?.length === 0);
    const microphone = permission === "media" && "mediaTypes" in details &&
      details.mediaTypes?.length === 1 && details.mediaTypes[0] === "audio";
    const main = contents === window?.webContents && details.requestingUrl === rendererUrl;
    callback(details.isMainFrame && (microphone ? page(contents, details.requestingUrl) : main && (display || permission === "notifications")));
  });
}

async function openProviderPage(value?: string) {
  if (!value || value.length > 8192) return false;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return false;
    await shell.openExternal(url.href);
    return true;
  } catch { return false; }
}

function openWindow() {
  window = new BrowserWindow({
    title: "Ryoni",
    icon: join(directory, "../../ryoni.png"),
    width: 1180,
    height: 750,
    minWidth: 540,
    minHeight: 440,
    backgroundColor: "#050506",
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(directory, "preload.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", event => event.preventDefault());
  // A renderer that dies (out of memory, a GPU reset) leaves the window blank with no way back.
  // Bring the view up again instead of waiting for the owner to restart the app.
  window.webContents.on("render-process-gone", (_event, details) => {
    if (details.reason === "clean-exit") return;
    console.error(`Ryoni's window stopped (${details.reason}). Reloading it.`);
    setImmediate(() => { if (window && !window.isDestroyed()) window.reload(); });
  });
  keepShownFrames(window);
  window.webContents.session.setDisplayMediaRequestHandler((request, callback) => {
    const parent = window;
    if (!parent || request.frame?.url !== rendererUrl || !request.userGesture || !request.videoRequested || request.audioRequested) {
      callback({});
      return;
    }
    async function choose(owner: BrowserWindow) {
      const x11 = process.platform === "linux" && !!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY &&
        process.env.XDG_SESSION_TYPE !== "wayland";
      const sources = await captureSources(types => desktopCapturer.getSources({
        types, thumbnailSize: { width: 0, height: 0 },
      }), x11);
      if (!sources.length || owner.isDestroyed()) return;
      if (sources.length === 1 && !x11) return sources[0];
      const choices = sources.slice(0, 12);
      const { response } = await dialog.showMessageBox(owner, { title: "Share desktop with Ryoni", type: "question",
        message: "Choose a window or display", detail: "Ryoni will show a local live preview in this chat.",
        buttons: ["Cancel", ...choices.map(source => source.name.slice(0, 70))], defaultId: 0, cancelId: 0, noLink: true });
      if (response > 0) return choices[response - 1];
    }
    void choose(parent).catch(() => undefined).then(source => { callback(source ? { video: source } : {}); }).catch(() => undefined);
  });
  window.once("ready-to-show", () => window?.show());
  window.on("closed", () => {
    for (const watcher of watchers.values()) watcher.cancel();
    watchers.clear();
    window = null;
    vision.mainClosed();
  });
  void window.loadFile(index);
}

// A Ryoni that is open gets the command through the lock. A task outlives the window, so with none open the engine is told.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else if (process.argv.includes("--oni-vision-stop")) {
  execFile(launcher, ["vision-stop"], { timeout: 12_000 }, () => app.quit());
} else if (process.argv.includes("--oni-vision-talked")) {
  // the Ryoni that was listening is gone
  app.quit();
} else {
  app.on("second-instance", (_event, args) => { if (!visionCommand(args)) presentTarget(getTarget(args)); });
  app.on("open-url", (event, value) => {
    const target = parseLaunchLink(value);
    if (target || value === "ryoni://open") { event.preventDefault(); presentTarget(target); }
  });

  ipcMain.on("ryoni:desktop-recovery", (event, key: unknown, value?: unknown) => {
    event.returnValue = event.senderFrame?.url === rendererUrl ? desktopRecovery(key, value, ssh.active) : false;
  });
  ipcMain.on("ryoni:current-environment", event => {
    event.returnValue = event.senderFrame?.url === rendererUrl ? ssh.current ?? null : null;
  });
  ipcMain.handle("ryoni:environment", async (event, action: unknown, value: unknown) => {
    if (event.senderFrame?.url !== rendererUrl || typeof action !== "string") throw new Error("The workspace request was denied.");
    const before = ssh.active;
    if ((action === "local" && before) || (action === "connect" && before !== value)) await lockWorkspace();
    const result = await ssh.action(action, value, action === "test" || action === "connect" ? sshPrompts.ask : undefined);
    if (before !== ssh.active) {
      for (const watcher of watchers.values()) watcher.cancel();
      watchers.clear();
      remoteFolder?.resolve();
      remoteFolder = undefined;
      selected = undefined;
      setImmediate(() => window?.webContents.reload());
    }
    return result;
  });
  ipcMain.on("ryoni:ssh-answer", (event, id: unknown, answer: unknown) => {
    if (event.senderFrame?.url !== rendererUrl || event.senderFrame.parent || typeof id !== "string") return;
    if (answer === null || typeof answer === "string" && answer.length <= 4096 && !/[\r\n\0]/.test(answer)) sshPrompts.answer(id, answer);
  });
  ipcMain.handle("ryoni:ssh-identity", async event => {
    if (event.senderFrame?.url !== rendererUrl || !window) return;
    const result = await dialog.showOpenDialog(window, {
      title: "Choose SSH private key", defaultPath: join(homedir(), ".ssh"), properties: ["openFile", "showHiddenFiles"],
    });
    return result.canceled ? undefined : result.filePaths[0];
  });
  ipcMain.handle("ryoni:remote-folders", (event, path: unknown, kind: unknown) => {
    if (event.senderFrame?.url !== rendererUrl || (path !== undefined && typeof path !== "string")) return;
    return ssh.folders(path, kind === "iso");
  });
  ipcMain.on("ryoni:remote-folder-result", (event, id: unknown, path: unknown) => {
    if (event.senderFrame?.url !== rendererUrl || id !== remoteFolder?.id || !remoteFolder) return;
    remoteFolder.resolve(typeof path === "string" && path.length <= 4096 && isAbsolute(path) ? path : undefined);
    remoteFolder = undefined;
  });
  ipcMain.handle("ryoni:initial-target", event => event.senderFrame?.url === rendererUrl ? selected : undefined);
  let oniUpdate: Promise<OniReply> | undefined;
  ipcMain.handle("ryoni:oni-helper", async (event, action: unknown, patch: unknown) => {
    if (event.senderFrame?.url !== rendererUrl || event.senderFrame.parent) throw new Error("Oni Helper request denied.");
    // The start-up update answers for itself: its sentence and the newer-helper flag
    // ride on every read until a later install or update ends them.
    await oniUpdate;
    return oniHelper(action, patch);
  });
  ipcMain.on("ryoni:watch-oni-question", (event, request: unknown, key: unknown) => {
    if (event.senderFrame?.url !== rendererUrl || event.senderFrame.parent || typeof key !== "number" || !Number.isSafeInteger(key)) return;
    if (ssh.active) { event.sender.send("ryoni:oni-answer", key, undefined); return; }
    watchEngine(event.sender, "ryoni:oni-answer", key, ["oni-helper"], async () =>
      oniQuestionBody(request, (await oniHelper("preferences")).preferences));
  });
  ipcMain.on("ryoni:unwatch-oni-question", (event, key: unknown) => {
    if (event.senderFrame?.url === rendererUrl && !event.senderFrame.parent) unwatchEngine("ryoni:oni-answer", key);
  });
  // Prowl for the terminal is the Ryoku app "prowl"; Ryoni's own copy needs nothing installed
  ipcMain.handle("ryoni:terminal-prowl", async (event, action: unknown) => {
    if (event.senderFrame?.url !== rendererUrl || event.senderFrame.parent || (action !== "status" && action !== "install")) throw new Error("Prowl request denied.");
    const ryokuHost = ryokuHere() && existsSync("/usr/bin/pkexec") && existsSync("/usr/bin/ryoku-host");
    if (action === "install" && ryokuHost) await new Promise<void>((resolve, reject) =>
      execFile("/usr/bin/pkexec", ["/usr/bin/ryoku-host", "apps", "ryoku", "install", "prowl"], { maxBuffer: 4 << 20 }, error => error ? reject(new Error("Prowl did not install.")) : resolve()));
    return { installed: existsSync("/usr/bin/prowl"), ryokuHost };
  });
  ipcMain.handle("ryoni:engine", async (event, request: { op?: string }) => {
    if (vision.may(event, request)) return engine(request, { here: true });
    if (event.senderFrame?.url !== rendererUrl || ["omp-chat-export", "bot-file-import", "background-release", "background-check"].includes(request?.op ?? "")) throw new Error("The workspace request was denied.");
    const reply = await engine(request);
    // Without Ryoku's apps the engine names the file it checked. Only this process opens it or sees the path.
    if (reply.resultFilePath) {
      reply.ryokuResultFile = await openResultFile(shell, reply.resultFilePath, "action" in request && request.action).catch(() => false);
      delete reply.resultFilePath;
    }
    // The system browser gets the sign-in link directly through open-connector-link.
    if (reply.botAppFlow) delete reply.botAppFlow.browserUrl;
    return reply;
  });

  ipcMain.on("ryoni:watch-omp-chat", (event, chatId: unknown, key: unknown, kind: unknown) => {
    if (event.senderFrame?.url !== rendererUrl || typeof chatId !== "string" || !/^[a-z0-9][a-z0-9-]{5,89}$/i.test(chatId)
      || typeof key !== "number" || !Number.isSafeInteger(key)) return;
    watchEngine(event.sender, "ryoni:omp-live", key, ["watch-chat", chatId, ...(kind === "bot" ? ["bot"] : [])]);
  });

  ipcMain.on("ryoni:unwatch-omp-chat", (event, key: unknown) => {
    if (event.senderFrame?.url === rendererUrl) unwatchEngine("ryoni:omp-live", key);
  });
  ipcMain.on("ryoni:watch-workspace", (event, _id: unknown, key: unknown) => {
    if (event.senderFrame?.url === rendererUrl && typeof key === "number" && Number.isSafeInteger(key)) watchEngine(event.sender, "ryoni:workspace-live", key, ["watch-workspace"]);
  });
  ipcMain.on("ryoni:unwatch-workspace", (event, key: unknown) => {
    if (event.senderFrame?.url === rendererUrl) unwatchEngine("ryoni:workspace-live", key);
  });
  ipcMain.on("ryoni:watch-ryoku-look", (event, _id: unknown, key: unknown) => {
    if (event.senderFrame?.url === rendererUrl && !event.senderFrame.parent && typeof key === "number" && Number.isSafeInteger(key))
      watchEngine(event.sender, "ryoni:ryoku-look-live", key, ["watch-ryoku-look"]);
  });
  ipcMain.on("ryoni:unwatch-ryoku-look", (event, key: unknown) => {
    if (event.senderFrame?.url === rendererUrl && !event.senderFrame.parent) unwatchEngine("ryoni:ryoku-look-live", key);
  });
  ipcMain.on("ryoni:watch-computer", (event, _id: unknown, key: unknown) => {
    if (event.senderFrame?.url === rendererUrl && !ssh.active && typeof key === "number" && Number.isSafeInteger(key))
      watchEngine(event.sender, "ryoni:computer-live", key, ["watch-computer"]);
  });
  ipcMain.on("ryoni:unwatch-computer", (event, key: unknown) => {
    if (event.senderFrame?.url === rendererUrl) unwatchEngine("ryoni:computer-live", key);
  });
  ipcMain.on("ryoni:watch-visual", (event, scope: unknown, key: unknown) => {
    if (event.senderFrame?.url !== rendererUrl || typeof scope !== "string" || !/^(omp|bot)-[a-z0-9:-]{1,90}$/i.test(scope) ||
      typeof key !== "number" || !Number.isSafeInteger(key)) return;
    watchEngine(event.sender, "ryoni:visual-live", key, ["watch-visual", scope]);
  });
  ipcMain.on("ryoni:unwatch-visual", (event, key: unknown) => {
    if (event.senderFrame?.url === rendererUrl) unwatchEngine("ryoni:visual-live", key);
  });
  ipcMain.on("ryoni:watch-machine", (event, name: unknown, key: unknown) => {
    if (event.senderFrame?.url !== rendererUrl || typeof name !== "string" || !/^[a-z0-9][a-z0-9_.-]{0,62}$/i.test(name) ||
      typeof key !== "number" || !Number.isSafeInteger(key)) return;
    watchEngine(event.sender, "ryoni:machine-live", key, ["watch-machine", name]);
  });
  ipcMain.on("ryoni:watch-terminal", (event, id: unknown, key: unknown) => {
    if (event.senderFrame?.url !== rendererUrl || typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id) ||
      typeof key !== "number" || !Number.isSafeInteger(key)) return;
    watchEngine(event.sender, "ryoni:terminal-live", key, ["watch-terminal", id]);
  });
  ipcMain.on("ryoni:unwatch-terminal", (event, key: unknown) => {
    if (event.senderFrame?.url === rendererUrl) unwatchEngine("ryoni:terminal-live", key);
  });
  ipcMain.on("ryoni:unwatch-machine", (event, key: unknown) => {
    if (event.senderFrame?.url === rendererUrl) unwatchEngine("ryoni:machine-live", key);
  });

  const savedScreenshots = new Set<string>();
  ipcMain.handle("ryoni:save-browser-shot", async (event, data: unknown) => {
    if (event.senderFrame?.url !== rendererUrl || typeof data !== "string" || data.length > 12_000_000 || !data.startsWith("/9j/")) return;
    const image = nativeImage.createFromBuffer(Buffer.from(data, "base64"));
    if (image.isEmpty()) return;
    const directory = join(app.getPath("pictures"), "Ryoni");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const file = join(directory, "Browser-" + new Date().toISOString().replace(/[:.]/g, "-") + "-" + randomUUID().slice(0, 6) + ".png");
    await writeFile(file, image.toPNG(), { mode: 0o600, flag: "wx" });
    if (savedScreenshots.size >= 100) savedScreenshots.delete(savedScreenshots.values().next().value!);
    savedScreenshots.add(file);
    return file;
  });
  ipcMain.handle("ryoni:reveal-browser-shot", (event, file: unknown) => {
    if (event.senderFrame?.url !== rendererUrl || typeof file !== "string" || !savedScreenshots.has(file)) return false;
    shell.showItemInFolder(file);
    return true;
  });

  // A code block from a reply, saved where the owner says. The dialog asks before it replaces a file.
  ipcMain.handle("ryoni:save-text", async (event, name: unknown, text: unknown) => {
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (event.senderFrame?.url !== rendererUrl || !owner || typeof name !== "string" || typeof text !== "string" || text.length > 8_000_000) return false;
    const file = basename(name).replace(/[\\/:*?"<>|\p{Cc}]+/gu, " ").replace(/^[.\s]+/, "").trim().slice(0, 100) || "code.txt";
    const result = await dialog.showSaveDialog(owner, { title: "Save code", defaultPath: join(app.getPath("downloads"), file) });
    if (result.canceled || !result.filePath) return false;
    await writeFile(result.filePath, text);
    return true;
  });

  ipcMain.handle("ryoni:copy-text", (event, text: unknown) => {
    if (event.senderFrame?.url !== rendererUrl || typeof text !== "string" || text.length > 100_000) return false;
    clipboard.writeText(text);
    return true;
  });

  ipcMain.handle("ryoni:clipboard-image", event => {
    if (event.senderFrame?.url !== rendererUrl) return;
    const image = clipboard.readImage();
    if (image.isEmpty()) return;
    const { width, height } = image.getSize();
    const largest = Math.max(width, height);
    return (largest > 1920 ? image.resize(width >= height ? { width: 1920 } : { height: 1920 }) : image).toPNG();
  });
  ipcMain.handle("ryoni:video-frames", async (event, source: VideoSource | string | null) => {
    if (event.senderFrame?.url !== rendererUrl) return;
    const environment = ssh.active;
    const video = source === null ? await clipboardVideo([
      clipboard.readBuffer("x-special/gnome-copied-files").toString(),
      clipboard.readBuffer("text/uri-list").toString(),
    ]) : typeof source === "string" ? await clipboardVideo([source]) : source;
    if (!video) return;
    const result = await sampleVideo(video, environment ? undefined : join(app.getPath("userData"), "videos"));
    if (environment === ssh.active) return result;
  });

  ipcMain.handle("ryoni:open-document-link", async (event, value: unknown) => {
    if (event.senderFrame?.url !== rendererUrl || typeof value !== "string" || value.length > 3000) return false;
    try {
      const url = new URL(value);
      if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return false;
      await shell.openExternal(url.href);
      return true;
    } catch { return false; }
  });

  ipcMain.handle("ryoni:open-github-page", async (event, value: unknown) => {
    if (event.senderFrame?.url !== rendererUrl || typeof value !== "string" || value.length > 3000) return false;
    try {
      const target = new URL(value);
      const isGitHub = target.protocol === "https:" && target.hostname === "github.com"
        && !target.port && !target.username && !target.password;
      if (!isGitHub && !githubAssetUrl(value)) return false;
      await shell.openExternal(target.href);
      return true;
    } catch { return false; }
  });

  ipcMain.handle("ryoni:workspace-editors", async event =>
    event.senderFrame?.url === rendererUrl && !ssh.active ? workspaceEditors() : []);
  ipcMain.handle("ryoni:edit-workspace", async (event, name: unknown, value: unknown) => {
    if (event.senderFrame?.url !== rendererUrl || ssh.active || typeof name !== "string" ||
      typeof value !== "string" || value.length > 4096 || !isAbsolute(value)) return false;
    return editWorkspace(name, value);
  });

  ipcMain.handle("ryoni:reveal-workspace", async (event, value: unknown) => {
    if (event.senderFrame?.url !== rendererUrl || typeof value !== "string" || value.length > 4096 || !isAbsolute(value)) return false;
    if (ssh.active) { await chooseRemoteFolder(event.sender, value, true); return true; }
    return revealFolder(value);
  });

  ipcMain.handle("ryoni:open-workspace-port", async (event, port: unknown) => {
    if (event.senderFrame?.url !== rendererUrl || typeof port !== "number" || !Number.isSafeInteger(port) || port < 1 || port > 65535) return false;
    try { await shell.openExternal(`http://127.0.0.1:${await ssh.forwardPort(port)}/`); return true; }
    catch { return false; }
  });

  ipcMain.handle("ryoni:open-auth-link", async (event, flowId: unknown) => {
    if (event.senderFrame?.url !== rendererUrl || typeof flowId !== "string" || flowId.length > 100) return false;
    const { ompAuthFlow } = await engine({ op: "omp-auth-status", flowId });
    return openProviderPage(ompAuthFlow?.browserUrl);
  });

  ipcMain.handle("ryoni:open-connector-link", async (event, botId: unknown, flowId: unknown) => {
    if (event.senderFrame?.url !== rendererUrl || botId !== undefined && (typeof botId !== "string" || botId.length > 90) ||
      typeof flowId !== "string" || flowId.length > 90) return false;
    const { botAppFlow } = await engine({ op: "bot-apps-status", botId, flowId });
    return openProviderPage(botAppFlow?.browserUrl);
  });

  ipcMain.handle("ryoni:open-omp-link", async (event, chatId: unknown, dialogId: unknown) => {
    if (event.senderFrame?.url !== rendererUrl || typeof chatId !== "string" || typeof dialogId !== "string"
      || chatId.length > 100 || dialogId.length > 180) return false;
    const { ompBrowserUrl } = await engine({ op: "omp-dialog-link", chatId, dialogId });
    return openProviderPage(ompBrowserUrl);
  });

  ipcMain.handle("ryoni:select-omp-directory", async (event, purpose: unknown) => {
    if (event.senderFrame?.url !== rendererUrl || !window) return undefined;
    if (ssh.active) return chooseRemoteFolder(event.sender);
    const result = await dialog.showOpenDialog(window, {
      title: purpose === "ryoku-source" ? "Choose the Ryoku source checkout" : "Choose a folder for the conversation", properties: ["openDirectory"],
    });
    if (!result.canceled) return result.filePaths[0];
  });

  ipcMain.handle("ryoni:select-iso", async event => {
    if (event.senderFrame?.url !== rendererUrl || !window) return;
    if (ssh.active) return chooseRemoteFolder(event.sender, undefined, false, "iso");
    const result = await dialog.showOpenDialog(window, { title: "Choose a bootable ISO", properties: ["openFile"],
      filters: [{ name: "Disk image", extensions: ["iso"] }] });
    if (!result.canceled) return result.filePaths[0];
  });

  ipcMain.handle("ryoni:import-bot-files", async (event, botId: unknown) => {
    if (event.senderFrame?.url !== rendererUrl || !window || typeof botId !== "string" || !/^[a-z0-9:-]{1,90}$/i.test(botId)) return;
    const id = ssh.active;
    const result = await dialog.showOpenDialog(window, {
      title: id ? "Upload files to remote bot workspace" : "Import files to bot workspace", properties: ["openFile", "multiSelections"],
    });
    if (result.canceled || !result.filePaths.length) return;
    if (id !== ssh.active) throw new Error("The workspace changed while choosing files.");
    if (!id) return engine({ op: "bot-file-import", botId, sources: result.filePaths }, { id });
    if (result.filePaths.length > 24) throw new Error("Choose up to 24 files to upload.");
    const session = await ssh.connection();
    if (!session || id !== ssh.active) throw new Error("The SSH workspace changed.");
    return SshFileTransfer.withStage(session, async files => {
      const sources: string[] = [], skipped: string[] = [];
      for (const local of result.filePaths) {
        try { sources.push(await files.upload(local)); }
        catch { skipped.push(basename(local)); }
      }
      if (!sources.length) return { botFileImport: { imported: [], skipped } };
      const response = await engine({ op: "bot-file-import", botId, sources }, { id, socket: session.socket });
      if (response.botFileImport) response.botFileImport.skipped.push(...skipped);
      return response;
    });
  });

  ipcMain.handle("ryoni:background-runtime", (event, action: unknown) => {
    if (event.senderFrame?.url !== rendererUrl || (action !== "status" && action !== "enable" && action !== "disable")) return;
    return new Promise((resolve, reject) => {
      execFile(launcher, ["background", action], { timeout: 26_000, maxBuffer: 6000 }, (error, stdout, stderr) => {
        if (error) { reject(new Error(stderr.trim().slice(0, 270) || "The background service could not be changed.")); return; }
        try { resolve(JSON.parse(stdout)); } catch { reject(new Error("The service status was unavailable.")); }
      });
    });
  });

  ipcMain.handle("ryoni:export-omp-chat", async (event, chatId: unknown) => {
    if (event.senderFrame?.url !== rendererUrl || !window || typeof chatId !== "string" || chatId.length > 100) return false;
    const id = ssh.active;
    const result = await dialog.showSaveDialog(window, {
      title: "Export conversation", defaultPath: "OMP conversation.html",
      filters: [{ name: "HTML document", extensions: ["html"] }, { name: "Markdown document", extensions: ["md"] }],
    });
    if (result.canceled || !result.filePath) return undefined;
    const markdown = result.filePath.toLowerCase().endsWith(".md");
    const outputPath = markdown || result.filePath.toLowerCase().endsWith(".html") ? result.filePath : `${result.filePath}.html`;
    if (id !== ssh.active) throw new Error("The workspace changed while choosing the export location.");
    if (!id) await engine({ op: "omp-chat-export", chatId, outputPath }, { id });
    else {
      const session = await ssh.connection();
      if (!session || id !== ssh.active) throw new Error("The SSH workspace changed.");
      await SshFileTransfer.withStage(session, async files => {
        const name = markdown ? "conversation.md" : "conversation.html";
        await engine({ op: "omp-chat-export", chatId, outputPath: files.path(name) }, { id, socket: session.socket });
        await files.download(name, outputPath);
      });
    }
    return true;
  });

  const fresh = existsSync(join(app.getPath("userData"), "use-ryoni-profile")) || !existsSync(join(app.getPath("userData"), "../ryoni-engine/workspace.json"));
  ipcMain.on("ryoni:welcome", event => {
    event.returnValue = event.senderFrame?.url === rendererUrl && fresh && !selected;
  });
  void app.whenReady().then(() => {
    oniUpdate = updateOniOnStart().catch(() => ({ error: "Oni Helper did not update." }))
      .then(async done => { await renameOniChoice().catch(() => undefined); return done; });
    void oniUpdate.then(({ notice }) => {
      if (notice && Notification.isSupported()) new Notification({ title: "Ryoni", body: notice }).show();
    });
    registerUpdates(rendererUrl);
    registerDesktopUpdates(rendererUrl, () => window, lockWorkspace, pauseForRestart);
    registerVoiceIpc(rendererUrl, new SshVoice(ssh), askUrl);
    registerShownMedia(rendererUrl, () => ssh.active ? ssh.socket() : localSocket(), () => window);
    guard(session.defaultSession);
    vision.start();
    if (!visionCommand(process.argv)) openWindow();
  });
  app.on("before-quit", event => {
    if (!unlockedWorkspace) return;
    event.preventDefault();
    void lockWorkspace().then(() => app.quit());
  });
  app.on("will-quit", () => { vision.quit(); sshPrompts.close(); ssh.dispose(); });
  app.on("window-all-closed", () => app.quit());
}
