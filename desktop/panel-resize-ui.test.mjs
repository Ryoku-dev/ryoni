// What one drag of a divider really costs: frame gaps, style/layout time and how often React
// rebuilt the panel. The limits are counts per frame, so a busy machine cannot fail this by chance.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import electron from "electron";
import { build } from "vite";

// The same scene the owner complains about: a long chat, the Changes tab on a 2000-line diff, then files.
const fixture = String.raw`
  import { initialWorkspace } from "./src/fixtures";
  import { newBot, newThread } from "./src/model";
  import { environmentStorageKey } from "./src/ssh-environment-api";

  const [scene, style] = location.search.slice(1).split(",");
  const now = Date.now(), model = { harness: "ryoni", provider: "pool", id: "auto", name: "Ryoni Auto" };
  const palette = (dark, surface, accent, design) => ({ design, dark, reduceMotion: !dark, surface, accent });
  window.looks = { "ryoku-dark": palette(true, "#161514", "#ce5e32", "lithic"), "ryoku-light": palette(false, "#f0eeec", "#ce5e32", "adwaita") };

  // 150 turns, each with a fence, a list and a table: the transcript a real chat grows into.
  const code = Array.from({ length: 18 }, (_, i) => "  const row" + i + " = register(" + "longIdentifier".repeat(8) + ");").join("\n");
  const table = "| Column one | Column two | Column three |\n| --- | --- | --- |\n"
    + Array.from({ length: 4 }, (_, i) => "| value " + i + " | " + "a description that wraps when it is narrow. ".repeat(2) + " | last " + i + " |").join("\n");
  const messages = Array.from({ length: 150 }, (_, i) => i % 3 === 0
    ? { role: "user", id: "u" + i, at: now - (150 - i) * 60000,
      text: "Check the resize of part " + i + " of " + "src/components/Module" + i + ".tsx:" + (i + 4) + " against the guide.\n\n- first point\n- second point" }
    : { role: "bot", id: "b" + i, at: now - (150 - i) * 60000 + 30000, model,
      text: "### Step " + i + "\n\nRoute the write to the one element that owns the measure.\n\n~~~ts\nfunction resize" + i + "() {\n" + code + "\n}\n~~~\n\n" + table
        + "\n\n- [x] keep the divider under the pointer\n- [ ] measure again" });

  // 20 files, 100 patch lines each: under the panel's 2400-line budget, so all of it is open.
  const changed = Array.from({ length: 20 }, (_, n) => ({
    path: "src/modules/module" + n + "/part" + n + ".ts", status: "modified", added: 33, removed: 34,
    patch: "@@ -1,67 +1,66 @@ " + "describe the hunk ".repeat(3) + "\n" + Array.from({ length: 100 }, (_, i) => i % 3 === 0
      ? "-old call(" + n + ", " + i + ")" : i % 3 === 1 ? "+new call(" + n + ", " + i + ") " + "pad".repeat(14) : " context line " + i + " of module " + n).join("\n"),
  }));
  const filePaths = Array.from({ length: 240 }, (_, i) => (i % 9 ? "part" + i + ".ts" : "src/modules/module" + (i % 20) + "/part" + i + ".tsx"));
  const fileText = Array.from({ length: 700 }, (_, i) => "export const row" + i + " = " + "value".repeat(6) + ";").join("\n");

  const chat = { id: "sample-chat", cwd: "/workspace/garden", title: "Resize measure", updated: now, harness: "ryoni", own: true, model };
  const bot = { ...newBot(), harness: "ryoni", provider: "pool", model: "auto", id: "scout", name: "Scout", character: "rocket", purpose: "Review changes.", jobTitle: "Code reviewer" };
  const thread = { ...newThread(bot.id), id: "bot-thread", title: chat.title, messages };
  const ws = initialWorkspace();
  ws.bots.push(bot); ws.threads.push(thread); ws.selectedBot = bot.id; ws.selectedThreads[bot.id] = thread.id;
  window.state = ws;
  window.actions = [];

  const canvas = document.createElement("canvas");
  canvas.width = 900; canvas.height = 650;
  const paint = canvas.getContext("2d");
  paint.fillStyle = "#f2f5fd"; paint.fillRect(0, 0, canvas.width, canvas.height);
  const browser = { active: "page", tabs: [{ id: "page", title: "Guide", url: "https://example.org/guide" }],
    width: canvas.width, height: canvas.height, viewport: "fit", revision: 1, control: "user", frame: canvas.toDataURL("image/jpeg").split(",")[1] };
  const tabs = [{ id: "diff", kind: "diff" }, { id: "files", kind: "files" }, { id: "browser", kind: "browser", ref: "page", title: "Guide" }];
  localStorage.setItem(environmentStorageKey("ryoni.right-panel.v1"),
    JSON.stringify({ "omp-sample-chat": { open: true, tabs, active: scene === "float" ? "browser" : scene } }));

  const engine = async request => {
    window.actions.push(request.op);
    // A poll that lands mid-drag would render the panel for a reason the drag has nothing to do with.
    if (window.hold) await new Promise(resolve => window.gated.push(resolve));
    const result = { revision: window.actions.length, workspace: window.state, active: [], conversationApprovals: [],
      ompChats: [chat], ompChat: { ...chat, messages, connected: true, commands: [] },
      botModel: model, harnesses: [{ id: "ryoni", installed: true, enabled: true, models: [model] }], botHome: "/workspace/scout" };
    if (request.op === "workspace-diff") result.workspaceDiff = { repository: true, scope: request.scope, branch: "main", unpushed: 3, added: 660, removed: 680, files: changed };
    if (request.op === "workspace-files") result.workspaceFiles = { files: filePaths };
    if (request.op === "workspace-file") result.workspaceFile = { path: request.path, text: fileText, size: fileText.length };
    if (request.op === "visual-browser-action") {
      // The browser page that sits over the panel is moved by a viewport action; the drag may not ask more than once a frame.
      if (request.action === "viewport") (window.__fits = window.__fits || []).push({ w: request.width, h: request.height });
      result.visualBrowser = { ...browser, revision: ++browser.revision };
    }
    if (request.op === "ryoku-native") result.ryokuNative = { shell: true, colours: window.looks[style] ?? window.looks["ryoku-dark"] };
    return result;
  };
  const recovery = new Map([["view", JSON.stringify({ activity: "omp", chat: chat.id })]]);
  window.ryoni = new Proxy({ currentEnvironment: () => undefined, isFirstLaunch: false, initialTarget: async () => undefined,
    desktopRecovery: (key, ...args) => args.length ? !!recovery.set(key, args[0]) : recovery.get(key),
    askOni: () => () => {}, oniHelper: async () => ({ preferences: { enabled: false } }),
    selectOmpDirectory: async () => "/workspace/garden", revealWorkspace: () => true, copyText: async () => true, engine,
    watchVisualBrowser: (scope, respond) => { respond({ visualBrowser: { ...browser } }); return () => {}; },
  }, { get: (obj, id) => obj[id] ?? (/^(watch|on)/.test(id) ? () => () => {} : async () => ({})) });
  window.gated = [];

  // --- the measuring probe: style writes, laid-out widths, component renders, frame gaps ---
  window.onerror = message => { window.__err = String(message); };
  window.__rc = {};
  const named = () => {
    const panel = document.getElementById("visual-workspace");
    return new Map([["root", document.documentElement], ["sidebar", document.querySelector(".sidebar")],
      ["panel", panel], ["divider", document.querySelector(".visual-split")]].filter(([, node]) => node));
  };
  const observe = () => {
    window.__mo?.disconnect(); window.__ro?.disconnect();
    const nodes = named(), panel = nodes.get("panel");
    window.__style = { root: 0, sidebar: 0, panel: 0, divider: 0 }; window.__log = [];
    // A batch counts once per node, and only when it moved a size-driving declaration: one step of a drag also nudges the panel's top.
    const size = text => ["--sidebar-width", "width", "flex-basis"].map(prop => (text.match(new RegExp("(?:^|;)\\s*" + prop + ":\\s*([^;]*)")) || ["", ""])[1]).join("|");
    const digest = rows => { const seen = new Set();
      for (const row of rows) { const name = [...nodes.keys()].find(key => nodes.get(key) === row.target);
        if (!name || seen.has(name)) continue;
        seen.add(name);
        if (size(row.oldValue || "") !== size(row.target.getAttribute("style") || "")) window.__style[name]++; } };
    window.__mo = new MutationObserver(digest);
    window.__flush = () => digest(window.__mo.takeRecords());
    for (const node of nodes.values()) window.__mo.observe(node, { attributes: true, attributeFilter: ["style"], attributeOldValue: true });
    window.__size = { sidebar: 0, panel: 0 };
    window.__ro = new ResizeObserver(rows => { for (const row of rows) { if (row.target === nodes.get("sidebar")) window.__size.sidebar = row.contentRect.width; else if (row.target === panel) window.__size.panel = row.contentRect.width; } });
    for (const key of ["sidebar", "panel"]) { const node = nodes.get(key); if (node) window.__ro.observe(node); }
  };
  window.__release = () => { window.hold = false; const waiting = window.gated.splice(0); for (const done of waiting) done(); };

  // The press has to be real for pointer capture to exist, so the harness learns the pointer id here.
  const box2 = sel => Math.round(document.querySelector(sel)?.getBoundingClientRect().width || 0);
  window.__arm = spec => {
    for (const key of Object.keys(window.__rc)) delete window.__rc[key];
    observe();
    window.__spec = spec;
    if (spec.hide) document.head.appendChild(Object.assign(document.createElement("style"), { textContent: spec.hide + " { display: none }" }));
    const node = document.querySelector(spec.el);
    const box = node.getBoundingClientRect();
    const area = (spec.parent ? document.querySelector(spec.parent) : node.parentElement).getBoundingClientRect();
    window.__place = { x: Math.round(box.left + spec.from), to: Math.round(box.left + spec.to), y: Math.round(box.top + (spec.dy ?? Math.min(140, box.height / 2))),
      left: area.left, right: area.right, width: area.width,
      side: box2(".sidebar"), panel: box2("#visual-workspace"), stage: box2(".visual-stage"), aria: node.getAttribute("aria-valuenow") };
    window.__fits = []; window.__err = ""; window.__lp = 0;
    document.addEventListener("lostpointercapture", event => { window.__lp++; window.__lpt = (window.__lpt || []).concat(String(event.target?.className)); }, true);
    window.__count = { files: document.querySelectorAll(".diff-file").length, lines: document.querySelectorAll(".diff-line").length,
      turns: document.querySelectorAll(".bot-message, .user-message").length, rows: document.querySelectorAll(".tree-row").length,
      tall: Math.round(document.querySelector(".panel-scroll")?.scrollHeight || 0),
      thread: Math.round(document.querySelector(".conversation-scroll")?.scrollHeight || 0) };
    const learn = event => { window.__pid = event.pointerId; node.removeEventListener("pointerdown", learn, true); };
    node.addEventListener("pointerdown", learn, true);
    return window.__place;
  };

  // Long content that skips its layout has to keep its place, its selection and its jump target.
  // Jump into the middle of a long chat and settle, so the probe reads content that has already been measured.
  window.__mark = () => {
    const pane = document.querySelector(".conversation-scroll");
    const turns = [...pane.querySelectorAll(".reading-thread > :is(.bot-message, .user-message)")];
    pane.scrollTop = Math.round(pane.scrollHeight * .35);
    const view = pane.getBoundingClientRect();
    window.__anchor = turns.find(turn => { const box = turn.getBoundingClientRect(); return box.bottom > view.top + 30 && box.top < view.bottom - 30; });
    return window.__where();
  };

  window.__where = () => {
    const pane = document.querySelector(".conversation-scroll");
    const view = pane.getBoundingClientRect();
    return { top: pane.scrollTop, height: pane.scrollHeight, wide: Math.round(document.querySelector(".reading-thread").getBoundingClientRect().width),
      anchor: Math.round(window.__anchor.getBoundingClientRect().top - view.top) };
  };

  window.__check = mark => {
    const pane = document.querySelector(".conversation-scroll");
    const turns = [...pane.querySelectorAll(".reading-thread > :is(.bot-message, .user-message)")];
    const view = pane.getBoundingClientRect();
    const held = window.__where().anchor - mark.anchor;
    const pick = (from, to) => {
      const range = document.createRange();
      range.setStart(from, 0); range.setEnd(to, 0);
      const sel = document.getSelection();
      sel.removeAllRanges(); sel.addRange(range);
      const length = sel.toString().trim().length;
      sel.removeAllRanges();
      return length;
    };
    const near = pick(turns[60], turns[62]), far = pick(turns[2], turns[20]);
    const last = turns[turns.length - 1];
    pane.scrollTop = 0;
    last.scrollIntoView({ block: "center", behavior: "instant" });
    const box = last.getBoundingClientRect();
    const jumped = box.top < view.bottom - 4 && box.bottom > view.top + 4;
    pane.scrollTop = mark.top;
    return { held, idle: mark.idle || 0, grew: pane.scrollHeight - mark.height - (mark.idleHeight || 0), wide: window.__where().wide - mark.wide, kept: pane.scrollTop === mark.top, near, far, jumped, height: pane.scrollHeight - mark.height,
      back: window.__where().anchor - mark.anchor };
  };

  window.__run = () => new Promise(resolve => {
    const spec = window.__spec, place = window.__place;
    const node = document.querySelector(spec.el), pid = window.__pid ?? 1;
    // Only what the drag itself renders counts: the page settles on its own before this.
    for (const key of Object.keys(window.__rc)) delete window.__rc[key];
    const captured = node.hasPointerCapture(pid);
    const frames = [], start = performance.now();
    let last = start, step = 0, x = place.x, aria = 0, renders = 0;
    const count = () => Object.values(window.__rc).reduce((total, value) => total + value, 0);
    const writes = () => Object.values(window.__style).reduce((total, value) => total + value, 0);
    const frame = at => {
      window.__flush();
      for (let i = 0; i < spec.perFrame && step < spec.steps; i++, step++) {
        x = place.x + (place.to - place.x) * (step / Math.max(1, spec.steps - 1));
        node.dispatchEvent(new PointerEvent("pointermove", { pointerId: pid, bubbles: true, cancelable: true, isPrimary: true, pointerType: "mouse", buttons: 1, clientX: x, clientY: place.y }));
        // Each real pointer event is its own task, so each gets its own look at what the drag wrote.
        window.__flush();
      }
      if (step === Math.round(spec.steps / 2)) aria = Number(node.getAttribute("aria-valuenow") ?? 0);
      frames.push({ dt: at - last, x, side: window.__size.sidebar, panel: window.__size.panel, writes: writes(), renders: count() });
      last = at;
      if (step < spec.steps) requestAnimationFrame(frame);
      else requestAnimationFrame(() => {
        const gaps = frames.map(row => row.dt).slice(1).sort((a, b) => a - b);
        const at = q => gaps.length ? gaps[Math.min(gaps.length - 1, Math.floor(q * gaps.length))] : 0;
        // Where the laid-out edge should have been if it followed the pointer, in the same frame.
        // The laid-out width is sampled before this frame's layout, so allow exactly one tick of lag.
        const want = row => spec.mode === "sidebar" ? Math.max(220, Math.min(440, row.x - place.left))
          : spec.mode === "split" ? place.right - row.x : place.panel + row.x - place.x + 1;
        const got = row => spec.mode === "sidebar" ? row.side : row.panel;
        const drift = frames.slice(1).map((row, i) => got(row) - want(frames[i]));
        resolve({ captured, ticks: frames.length, moves: step, end: x, area: Math.round(place.width), count: window.__count,
          // The real browser page sits over the panel, so it has to be told to move with every width the drag settles on.
          lag: drift.map(value => +value.toFixed(1)).filter((_, i) => i < 6 || i > frames.length - 4),
          hot: frames.slice(1).map((row, i) => [i + 1, row.writes - frames[i].writes]).filter(pair => pair[1] > 1),
          gap: { median: +at(.5).toFixed(2), p95: +at(.95).toFixed(2), worst: +(gaps.at(-1) ?? 0).toFixed(2),
            worstAt: gaps.length ? frames.slice(1).findIndex(row => row.dt === gaps.at(-1)) + 1 : 0 },
          writes: { ...window.__style, total: writes(), perFrameMax: Math.max(0, ...frames.slice(1).map((row, i) => row.writes - frames[i].writes)) },
          renders: { ...window.__rc }, rendersTotal: count() - renders,
          track: { error: +Math.max(0, ...drift.map(Math.abs)).toFixed(2), start: spec.mode === "sidebar" ? place.side : place.panel,
            end: box2(spec.mode === "sidebar" ? ".sidebar" : "#visual-workspace"), stage: box2(".visual-stage") },
          stage0: place.stage,
          aria: { start: place.aria, mid: aria, now: node.getAttribute("aria-valuenow") } });
      });
    };
    window.hold = true;
    requestAnimationFrame(frame);
  });

  void import("./src/main");
`;

// Count the renders of the panel contents: a re-render of a 2000-line diff is the cost this measures.
const counted = { "right-panel.tsx": ["RightPanel"], "diff-panel.tsx": ["DiffPanel"], "files-panel.tsx": ["FilesPanel"], "sidebar-frame.tsx": ["SidebarResizer"] };
const countRenders = () => ({
  name: "count-resize-renders",
  transform(code, id) {
    const names = counted[id.replace(/[?#].*$/, "").split(/[\\/]/).pop()];
    if (!names?.some(name => code.includes("export function " + name))) return null;
    return { code: code + names.filter(name => code.includes("export function " + name)).map(name =>
      "try { const counted = " + name + "; " + name + " = function (props) { window.__rc[" + JSON.stringify(name) +
      "] = (window.__rc[" + JSON.stringify(name) + "] || 0) + 1; return counted(props); }; } catch { /* Measuring aid only. */ }").join("\n"), map: null };
  },
});

const scenes = [
  { name: "sidebar over the diff", scene: "diff", el: ".sidebar-resizer", mode: "sidebar", from: 4, to: 172, steps: 165, perFrame: 3, check: true },
  { name: "panel divider over the diff", scene: "diff", el: ".visual-split", mode: "split", from: 4, to: -120, steps: 165, perFrame: 3 },
  { name: "panel divider over the files", scene: "files", el: ".visual-split", mode: "split", from: 4, to: -120, steps: 165, perFrame: 3 },
  { name: "sidebar over the files", scene: "files", el: ".sidebar-resizer", mode: "sidebar", from: 4, to: 172, steps: 165, perFrame: 3, check: true },
  { name: "floating browser corner", scene: "float", el: ".floating-resize", mode: "float", from: 8, to: 208, dy: 8, steps: 120, perFrame: 3,
    setup: { el: ".floating-handle", dx: -420 } },
];

// RESIZE_DIAG=1 adds runs that hide one part of the scene, to say which part pays for a frame.
if (process.env.RESIZE_DIAG) for (const part of [["chat hidden", ".conversation"], ["diff lines hidden", ".diff-code"]]) {
  scenes.push({ name: "diag: " + part[0], scene: "diff", el: ".visual-split", mode: "split", from: 4, to: -120, steps: 165, perFrame: 3, hide: part[1], diagnostic: true });
}

const run = process.env.RESIZE_SCENES ? scenes.filter(scene => process.env.RESIZE_SCENES.split(",").includes(scene.name)) : scenes;

test("a divider drag pays for one frame of work, not one per pointer event", async t => {
  const home = await mkdtemp(join(tmpdir(), "panel-resize-"));
  console.log("[drag] home " + home);
  if (!process.env.RESIZE_KEEP) t.after(() => rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const entry = join(import.meta.dirname, "panel-resize-test-entry.tsx");
  await build({
    root: import.meta.dirname, logLevel: "error", define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "panel-resize-test", resolveId: id => id === entry ? entry : null, load: id => id === entry ? fixture : null }, countRenders()],
    build: { outDir: home, lib: { entry, name: "ResizeTest", formats: ["iife"], fileName: () => "render.js", cssFileName: "render" } },
  });
  const looks = JSON.stringify({ "ryoku-dark": { design: "lithic", dark: true, reduceMotion: false, surface: "#161514", accent: "#ce5e32" } });
  await writeFile(join(home, "index.html"), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="render.css">'
    + "<div id=\"root\"></div><script>location.search.length||(location.search=\"diff\");window.looks=" + looks + ";"
    + "for (const key of Object.keys(localStorage)) { if (key.endsWith('ryoni.visual.split')) localStorage.setItem(key, '46');"
    + " else if (key.endsWith('ryoni.sidebar.width')) localStorage.removeItem(key); }"
    + "</script><script src=\"render.js\"></script>");
  await writeFile(join(home, "test.cjs"), `
    const { app, BrowserWindow } = require("electron");
    const { appendFileSync } = require("node:fs");
    const { setTimeout: wait } = require("node:timers/promises");
    const scenes = ${JSON.stringify(run)};
    const step = (...parts) => console.error("[drag] " + parts.join(" "));
    app.whenReady().then(async () => {
      const win = new BrowserWindow({ width: 1900, height: 1040, webPreferences: { backgroundThrottling: false } });
      const web = win.webContents;
      const send = (method, params) => web.debugger.sendCommand(method, params);
      // The debug target only exists once the page is there, so attach on the first load.
      const open = async url => { if (web.debugger.isAttached()) web.debugger.detach(); await win.loadURL(url); await wait(200); web.debugger.attach("1.3"); await send("Performance.enable"); };
      const read = (fn, ...args) => web.executeJavaScript("(" + fn.toString() + ")(" + args.map(a => JSON.stringify(a)).join(",") + ")");
      const metrics = async () => Object.fromEntries((await send("Performance.getMetrics")).metrics.map(row => [row.name, row.value]));
      // A floating panel sits against the window edge, so move it away first to give its corner room.
      async function nudge(sel, dx) {
        const at = await read(s => { const r = document.querySelector(s).getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; }, sel);
        await send("Input.dispatchMouseEvent", { type: "mousePressed", x: at.x, y: at.y, button: "left", clickCount: 1, buttons: 1 });
        for (let i = 1; i <= 20; i++) {
          await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x + dx * i / 20, y: at.y, button: "left", buttons: 1 });
          await wait(16);
        }
        await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: at.x + dx, y: at.y, button: "left", buttons: 0 });
        await wait(150);
      }
      setTimeout(() => { step("watchdog"); process.exit(2); }, 200_000).unref();
      const out = [];
      const record = row => { out.push(row); appendFileSync(process.env.RESIZE_OUT || "/dev/null", JSON.stringify(row) + "\\n"); step("done", row.name); };
      for (const spec of scenes) {
        step("load", spec.scene);
        await open("file://" + __dirname + "/index.html?" + spec.scene + ",ryoku-dark");
        await wait(900);
        if (spec.scene === "float") await read(() => document.querySelector('[aria-label="Float over chat"]').click());
        if (spec.scene === "files") {
          // The tree opens at the project root, so wait for a leaf row before reaching for it.
          for (let i = 0; i < 60 && !(await read(() => !!document.querySelector('.tree-row[title$=".ts"]'))); i++) await wait(50);
          await read(() => document.querySelector('.tree-row[title$=".ts"]').click());
        }
        await wait(900);
        if (spec.setup) await nudge(spec.setup.el, spec.setup.dx);
        const seen = await read(() => ({ files: document.querySelectorAll(".diff-file").length, rows: document.querySelectorAll(".tree-row").length,
          lines: document.querySelectorAll(".diff-line").length, float: !!document.querySelector(".floating-resize") }));
        // Late font swaps change every text box: settle the page before reading its positions.
        for (let at = 0; at < 60 && (await read(() => document.fonts.status)) !== "loaded"; at++) await wait(50);
        await wait(400);
        step("arm", spec.el);
        const before = await metrics();
        const armed = await web.executeJavaScript("__arm(" + JSON.stringify(spec) + ")");
        let probe = "";
        const safely = async (fn, ...args) => { try { return await read(fn, ...args); } catch (error) { probe = await read(() => window.__err || String(error && error.message)); return null; } };
        const mark = spec.check ? await safely(() => window.__mark()) : null;
        if (mark) {
          await wait(250);
          Object.assign(mark, await safely(() => window.__where()));
          // The fixture keeps measuring its own text for a while, so say what standing still costs before blaming the drag.
          await wait(950);
          const rest = await safely(() => window.__where());
          mark.idle = rest.anchor - mark.anchor;
          mark.idleHeight = rest.height - mark.height;
          mark.anchor = rest.anchor;
        }
        await send("Input.dispatchMouseEvent", { type: "mousePressed", x: armed.x, y: armed.y, button: "left", clickCount: 1, buttons: 1 });
        await wait(40);
        const drag = await Promise.race([web.executeJavaScript("__run()"), wait(70_000).then(() => ({ stuck: true }))]);
        const after = await metrics();
        await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: drag.end || armed.x, y: armed.y, button: "left", buttons: 0 });
        // The drag ends with one React commit: watch the frames right after the pointer lets go.
        const settle = await read(() => new Promise(done => {
          const gaps = []; let last = performance.now(), n = 0;
          const tick = at => { gaps.push(at - last); last = at; if (++n < 40) requestAnimationFrame(tick); else done(gaps.slice(1).sort((a, b) => a - b)); };
          requestAnimationFrame(tick);
        }));
        const fits = await read(() => window.__fits || []);
        const lost = await read(() => [window.__lp, window.__lpt]);
        await web.executeJavaScript("__release()");
        const chat = mark ? await safely(m => window.__check(m), mark) : null;
        if (drag.stuck) { record({ name: spec.name, scene: spec.scene, error: "the drag never finished: no frames were painted" }); continue; }
        const cost = ["ScriptDuration", "RecalcStyleDuration", "LayoutDuration"].map(name => ({ name, ms: +((after[name] - before[name]) * 1000).toFixed(1) }));
        record({ name: spec.name, scene: spec.scene, lost, ...seen, ...drag, chat, probe, fits,
          settle: { p95: +((settle[Math.floor(settle.length * .95)] ?? 0)).toFixed(1), worst: +(settle.at(-1) ?? 0).toFixed(1) },
          ms: Object.fromEntries(cost.map(row => [row.name, row.ms])),
          perFrame: Object.fromEntries(cost.map(row => [row.name, +(row.ms / Math.max(1, drag.ticks)).toFixed(2)])),
          busy: +(cost.reduce((total, row) => total + row.ms, 0) / Math.max(1, drag.ticks)).toFixed(2) });
      }
      console.log(JSON.stringify(out));
      app.exit();
    }).catch(error => { console.error(error); app.exit(1); });
  `);
  const log = join(home, "res.jsonl");
  let rows = [];
  try {
    const output = execFileSync("xvfb-run", ["-a", "-s", "-screen 0 1920x1080x24", electron, "--disable-gpu", "--disable-dev-shm-usage", "--ozone-platform=x11", join(home, "test.cjs")], {
      timeout: 220_000, env: { PATH: process.env.PATH, HOME: home, XDG_RUNTIME_DIR: home, RESIZE_OUT: log, MESA_SHADER_CACHE_DISABLE: "true" }, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"],
    });
    rows = JSON.parse(output.trim().split("\n").at(-1));
  } catch (error) {
    console.error(String(error.stderr || error).split("\n").slice(-24).join("\n"));
    rows = readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
    if (!rows.length) throw error;
  }
  console.log(JSON.stringify(rows, null, 1));

  for (const row of rows) {
    if (row.name.startsWith("diag:")) continue;   // a diagnostic run only answers what part of the scene costs a frame
    assert.ok(!row.error, row.name + ": " + row.error);
    assert.ok(row.captured, row.name + ": the drag never got pointer capture");
    assert.ok(row.ticks >= 20, row.name + ": only " + row.ticks + " frames of drag were sampled");
    assert.ok(Math.abs(row.track.end - row.track.start) > 60, row.name + ": the width did not move");
    // The harness moves the pointer one step a frame; a write held to the frame is seen about two steps behind the pointer.
    const slack = Math.max(8, 2 * Math.abs(row.track.end - row.track.start) / row.ticks);
    assert.ok(row.track.error <= slack, row.name + ": the content drifted " + row.track.error + "px away from the pointer");
    assert.ok(row.writes.perFrameMax <= 1, row.name + ": " + row.writes.perFrameMax + " width writes in one frame");
    assert.ok(row.writes.total <= row.ticks + 2, row.name + ": " + row.writes.total + " width writes over " + row.ticks + " frames");
    for (const [component, times] of Object.entries(row.renders)) {
      assert.ok(times <= 3, row.name + ": React rebuilt " + component + " " + times + " times in a " + row.ticks + "-frame drag");
    }
    if (row.aria.start !== null) assert.notEqual(row.aria.mid, row.aria.start, row.name + ": aria-valuenow never followed the drag");
    // The browser page over the panel has to end up where the drag left it, and must not be asked more than once a frame.
    assert.ok(row.fits.length <= row.ticks, row.name + ": the page over the panel was resized " + row.fits.length + " times over " + row.ticks + " frames");
    if (row.scene === "float") {
      // The page over the panel is sized from the stage box, so that box has to keep up with the drag.
      assert.ok(row.track.stage - row.stage0 > 60, row.name + ": the view over the panel grew only " + (row.track.stage - row.stage0) + "px");
    }
    if (row.chat) {
      // What the drag moved, past what the same wait with no drag moved. Turns hold the box they were last
      // given, so the width fallback in styles.css has to stay near the height of an average turn.
      const creep = row.chat.held - row.chat.idle;
      assert.ok(Math.abs(creep) < 8, row.name + ": the chat slid " + creep + "px more than the same wait with no drag (" + row.chat.held + " vs idle " + row.chat.idle + ")");
      assert.ok(row.chat.kept, row.name + ": the chat lost its scroll position");
      assert.ok(row.chat.near > 20, row.name + ": selecting across turns on screen picked " + row.chat.near + " characters");
      assert.ok(row.chat.jumped, row.name + ": jumping to the last turn did not bring it into view");
      assert.ok(row.chat.height > -3000 && row.chat.height < 9000, row.name + ": the transcript height moved " + row.chat.height + "px, the scene is not stable");
      assert.ok(Math.abs(row.chat.grew) < 900, row.name + ": the drag alone grew the transcript " + row.chat.grew + "px, so turns off screen are being laid out");
    }
  }
});
