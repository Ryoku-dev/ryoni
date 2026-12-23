// Run with node --test oni-page-ui.test.mjs. Starts its own xvfb-run and Electron; no real helper.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { build } from "vite";
import electron from "electron";

// One page over a stub helper. window.__s is the machine: tests flip it from the page.
const fixture = `
  import { createRoot } from "react-dom/client";
  import { GearIcon } from "@phosphor-icons/react";
  import { SettingsPage } from "./src/components/settings-page";
  import { TabsContent } from "./src/ui/tabs";
  import { TooltipProvider } from "./src/ui/tooltip";
  import { OniHelperSettings } from "./src/components/oni-helper-settings";
  import "@fontsource-variable/ibm-plex-sans";
  import "./src/styles.css";
  import "./src/harness/harness-settings.css";
  const s = window.__s = { stopped: false, missing: false, configured: false, reads: 0,
    firefox: { id: "firefox", name: "Firefox", gecko: true, registered: false, automatic: true },
    chromium: { id: "chromium", name: "Chromium", default: true, registered: true, installed: true, connected: true, state: "ready" } };
  const answer = extra => ({ shortcut: { keys: "SUPER + ALT + Space", ready: true, available: true }, browsers: [s.chromium, s.firefox], ...extra });
  window.ryoni = { currentEnvironment: () => null, oniHelper: async (action, arg) => {
    if (action === "preferences") return s.missing ? { missing: true } : s.stopped ? { error: "Oni Helper is installed but not running.", stopped: true }
      : { preferences: { enabled: true, browser: true, configured: s.configured, harness: "pi", provider: s.provider ?? "openai", model: s.model ?? "gpt-5.4" } };
    if (action === "exclusions") return { exclusions: { sites: [], apps: [] } };
    if (action === "integrations") { s.reads++; return answer(); }
    if (action === "browser-install") { Object.assign(s.firefox, { registered: true, installed: true, automatic: false, state: "palette-only" });
      return answer({ notice: "Firefox is connected. Restart it to finish." }); }
    if (action === "browser-remove") { Object.assign(s.chromium, { registered: false, installed: false, connected: false, state: undefined });
      return answer({ notice: "Chromium is disconnected." }); }
    if (action === "configure") { Object.assign(s, { configured: true }); return { preferences: { enabled: true, browser: true, configured: true, ...arg } }; }
    return {};
  }};
  const models = [["openai", "GPT-5.4"], ["anthropic", "Claude Sonnet 4.6"]].map(([provider, name]) => ({ provider, name, id: name.toLowerCase().replaceAll(" ", "-"), thinking: ["low"] }));
  const call = async ({ query = "" }) => ({
    harnesses: ["ryoni", "pi", "omp"].map(id => ({ id, enabled: true, installed: id !== "omp", models })),
    providers: [{ id: "openai", connected: true, modelCount: 1 }],
    ompModelPicker: { rows: models.filter(m => (m.provider + m.id).includes(query.replace(/\\W/g, ""))), total: models.length } });
  const section = { id: "oni-helper", label: "Oni Helper", description: "Ask about selected text.", icon: GearIcon };
  createRoot(document.getElementById("root")).render(<TooltipProvider>
    <SettingsPage title="Settings" selected={section.id} sections={[section]} change={() => {}} close={() => {}}>
      <TabsContent value={section.id} className="settings-fields"><OniHelperSettings call={call} navigate={() => {}} /></TabsContent>
    </SettingsPage>
  </TooltipProvider>);
`;

// Runs body (an async function source) in the page and returns what it returns.
async function inPage(t, body, { width = 1100, height = 640, dark = true, look = "", screen = "1440x900" } = {}) {
  const home = await mkdtemp(join(tmpdir(), "oni-page-"));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const entry = join(import.meta.dirname, "oni-page-test-entry.tsx");
  await build({
    root: import.meta.dirname, logLevel: "error", define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "oni-page-test", resolveId: id => id === entry ? entry : null, load: id => id === entry ? fixture : null }],
    build: { outDir: home, lib: { entry, name: "OniPageTest", formats: ["iife"], fileName: () => "render.js", cssFileName: "render" } },
  });
  await writeFile(join(home, "index.html"), `<!doctype html><html class="${dark ? "dark" : ""}" ${look}><meta charset="utf-8"><link rel="stylesheet" href="render.css"><div id="root"></div><script src="render.js"></script></html>`);
  await writeFile(join(home, "test.cjs"), `
    const { app, BrowserWindow } = require("electron");
    app.whenReady().then(async () => {
      const win = new BrowserWindow({ width: ${width}, height: ${height}, show: true, webPreferences: { backgroundThrottling: false } });
      await win.loadFile(__dirname + "/index.html");
      const out = await win.webContents.executeJavaScript(\`(async () => {
        const wait = ms => new Promise(r => setTimeout(r, ms));
        const el = async (sel, ms = 8000) => { for (let i = 0; i < ms / 25; i++) { const e = document.querySelector(sel); if (e) return e; await wait(25); } throw Error("timeout " + sel); };
        const byLabel = label => document.querySelector('[aria-label="' + label + '"]');
        const press = async label => { const b = await el('[aria-label="' + label + '"]'); b.focus(); b.click(); };
        await el("#oni-enabled");
        try { return JSON.stringify(await (${body})({ wait, el, byLabel, press })); } catch (error) { return JSON.stringify({ failed: String(error) }); }
      })()\`);
      console.log(out);
      app.exit();
    }).catch(error => { console.error(error); app.exit(1); });
  `);
  const output = execFileSync("xvfb-run", ["-a", "-s", `-screen 0 ${screen}x24 -nolisten tcp`, electron, "--disable-gpu", "--ozone-platform=x11", join(home, "test.cjs")], {
    timeout: 120_000, env: { PATH: process.env.PATH, HOME: home, XDG_RUNTIME_DIR: home, MESA_SHADER_CACHE_DISABLE: "true" }, encoding: "utf8", stdio: "pipe",
  });
  const result = JSON.parse(output.trim().split("\n").pop());
  assert.ok(!result.failed, result.failed);
  return result;
}

test("a helper that stops while the page is open sends it to the Start view", async t => {
  const r = await inPage(t, `async ({ wait, el }) => {
    // A focused window is how the owner comes back to the page.
    document.hasFocus = () => true;
    window.__s.stopped = true;
    window.dispatchEvent(new Event("focus"));
    const start = await el(".oni-setup button");
    return { title: document.querySelector("#oni-setup-title").textContent, button: start.textContent };
  }`);
  assert.equal(r.title, "Oni Helper is installed");
  assert.match(r.button, /Start Oni Helper/);
});

test("a helper that stops is noticed without a focus event too", async t => {
  const r = await inPage(t, `async ({ wait, el }) => {
    window.__s.stopped = true;
    const start = await el(".oni-setup button", 40000);
    return { button: start.textContent };
  }`);
  assert.match(r.button, /Start Oni Helper/);
});

test("a browser sentence sits under the browser it is about", async t => {
  const r = await inPage(t, `async ({ wait, el, press }) => {
    await press("Connect Firefox");
    await wait(600);
    const row = [...document.querySelectorAll(".oni-browser")].find(e => e.textContent.startsWith("Firefox"));
    const note = [...document.querySelectorAll(".oni-setup-note")].find(e => e.textContent.includes("Firefox is connected"));
    const heading = document.querySelector("#oni-extension").getBoundingClientRect();
    const n = note?.getBoundingClientRect(), rr = row.getBoundingClientRect();
    return { found: !!note, belowHeading: !!n && n.top > heading.bottom, belowRow: !!n && n.top >= rr.bottom - 1,
      near: !!n && n.top - rr.bottom < 40, role: note?.getAttribute("role") };
  }`);
  assert.ok(r.found, "no sentence after Connect");
  assert.ok(r.belowHeading, "the sentence floats above the browser heading");
  assert.ok(r.belowRow && r.near, "the sentence is not under its own row");
});

test("Connect, Disconnect and the model picker leave the scroll where it was", async t => {
  const r = await inPage(t, `async ({ wait, el, press, byLabel }) => {
    const pane = document.querySelector(".settings-page-scroll");
    const at = [];
    const hold = async (name, act, where = () => { pane.scrollTop = 220; }) => {
      where(); await wait(150);
      const before = pane.scrollTop;
      await act(); await wait(900);
      at.push({ name, before, after: pane.scrollTop, max: pane.scrollHeight - pane.clientHeight });
    };
    await hold("connect", () => press("Connect Firefox"));
    await hold("disconnect", async () => { await press("Disconnect Chromium"); await wait(200);
      [...document.querySelectorAll(".oni-browser button")].find(b => b.textContent === "Disconnect" && b.closest(".oni-browser").textContent.startsWith("Chromium")).click(); });
    const trigger = () => [...document.querySelectorAll("button")].find(b => b.textContent === "Choose model");
    await hold("picker", async () => {
      const open = trigger(); open.focus();
      open.click(); await wait(500);
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    }, () => trigger().scrollIntoView({ block: "center" }));
    return at;
  }`);
  for (const row of r) assert.equal(row.after, row.before, `${row.name} moved the page from ${row.before} to ${row.after} (max ${row.max})`);
});

// configured=false means ONI_HELPER_MODEL or a broken saved target; the harness the
// helper reports then is a placeholder, so the page must not name it as the answerer.
test("before a model is chosen the page names no placeholder answerer", async t => {
  const r = await inPage(t, `async ({ el }) => ({ text: (await el("#oni-default")).closest("section").textContent })`);
  assert.doesNotMatch(r.text, /answers with/);
});

test("a model chosen in the Oni popup shows on the page at the next focus", async t => {
  const r = await inPage(t, `async ({ wait, el }) => {
    Object.assign(window.__s, { configured: true });
    document.hasFocus = () => true;
    window.dispatchEvent(new Event("focus")); await wait(500);
    const before = (await el("#oni-default")).closest("section").textContent;
    Object.assign(window.__s, { provider: "anthropic", model: "claude-sonnet-4.6" });
    window.dispatchEvent(new Event("focus")); await wait(800);
    return { before, after: document.querySelector("#oni-default").closest("section").textContent };
  }`);
  assert.match(r.before, /gpt-5\.4|GPT-5\.4/i);
  assert.match(r.after, /claude/i, "the row still shows the old model");
});

test("the model picker opens under its button", async t => {
  const r = await inPage(t, `async ({ wait, el }) => {
    const open = [...document.querySelectorAll("button")].find(b => b.textContent === "Choose model");
    // Mid-window there is room on both sides, so only the chosen side decides.
    const pane = document.querySelector(".settings-page-scroll");
    open.scrollIntoView({ block: "start" }); pane.scrollTop -= 100; await wait(200);
    const a = open.getBoundingClientRect();
    open.click();
    await el(".omp-model-popup"); await wait(400);
    const p = document.querySelector(".omp-model-popup").getBoundingClientRect();
    return { trigger: { top: a.top, bottom: a.bottom, left: a.left, right: a.right }, pop: { top: p.top, bottom: p.bottom, left: p.left, right: p.right } };
  }`, { width: 1300, height: 1400, screen: "1440x1500" });
  const { trigger, pop } = r;
  assert.ok(pop.top >= trigger.bottom - 2 && pop.top - trigger.bottom < 24, `the picker is not under its button: ${JSON.stringify(r)}`);
  assert.ok(Math.abs(pop.right - trigger.right) < 6, `the picker is not aligned to its button: ${JSON.stringify(r)}`);
});

test("the polish bundle: ink heading, plain status, short retention line", async t => {
  const r = await inPage(t, `async ({ wait, el }) => {
    const ink = e => getComputedStyle(e).color;
    const removal = [...document.querySelectorAll("h2")].find(h => h.textContent === "Uninstall Oni Helper"), other = document.querySelector("#oni-default");
    const status = [...document.querySelectorAll(".oni-choice p")].find(p => p.textContent.startsWith("Not installed"));
    return { removal: ink(removal), other: ink(other), keeps: document.querySelector(".oni-keeps")?.textContent ?? "",
      weight: status ? getComputedStyle(status).fontWeight : "missing" };
  }`);
  assert.equal(r.removal, r.other, "the removal heading is not in ink");
  assert.ok(r.keeps.length < 220, "the retention paragraph is still long: " + r.keeps.length);
  // Oni Helper has no way to remove one kept text: never promise one.
  assert.match(r.keeps, /the newest 500; older ones are dropped/, "it does not say what happens past 500");
  assert.doesNotMatch(r.keeps, /remove it/, "it promises a removal Oni Helper does not offer");
  assert.equal(r.weight, "400", "the Not installed line is bold");
});

test("a stopped page offers Start with a play icon, and a missing one names both shortcuts", async t => {
  const stopped = await inPage(t, `async ({ el }) => {
    document.hasFocus = () => true; window.__s.stopped = true; window.dispatchEvent(new Event("focus"));
    const button = await el(".oni-setup button");
    return { svg: button.querySelector("svg")?.innerHTML ?? "" };
  }`);
  assert.ok(stopped.svg && !stopped.svg.includes("M224,144v64"), "Start still carries the download arrow");
  const missing = await inPage(t, `async ({ el }) => {
    document.hasFocus = () => true; window.__s.missing = true; window.dispatchEvent(new Event("focus"));
    return { text: (await el(".oni-setup")).textContent };
  }`);
  assert.match(missing.text, /Super \+ Alt \+ Space/);
  assert.match(missing.text, /Super \+ Shift \+ O/);
});
