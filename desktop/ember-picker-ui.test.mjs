// Run with node --test ember-picker-ui.test.mjs. Ryoni's Ember row in the model menu, in Electron:
// what each account state says, and what its press does.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import electron from "electron";
import { build } from "vite";

const fixture = `
  import { createRoot } from "react-dom/client";
  import { ModelPicker } from "./src/components/chat/model-picker";
  import "./src/styles.css";
  window.actions = [];
  window.asks = [];
  window.ryoni = {
    openDocumentLink: async url => { window.actions.push(["open", url]); },
    oniHelper: async action => { window.actions.push(["ryoku", action]); return window.noRyoku ? { error: "no Ryoku" } : {}; },
  };
  const pool = ["auto", "free", "paid"].map(id => ({ provider: "pool", id, name: "Ryoni " + id }));
  const ember = { provider: "ember", id: "ember", name: "Ryoku Ember" };
  const states = {
    out: { connections: ["pool"], models: pool },
    on: { connections: ["pool", "ember"], models: [...pool, ember] },
    country: { connections: ["pool"], models: pool, emberNote: "Ember isn't available in your country yet." },
  };
  const offers = { out: "signed-out", noplan: "no-plan", ready: "ready", off: "off", unknown: "unknown", fail: "ready" };
  const root = createRoot(document.getElementById("root"));
  window.show = (mode, withSettings) => {
    const state = states[mode] ?? states.out;
    const list = { defaultHarness: "ryoni", harnesses: [{ id: "ryoni", installed: true, enabled: true, checkedAt: 0, ...state }] };
    const call = async action => {
      if (action.op === "ember-offer") {
        if (mode === "race") return new Promise(answer => window.asks.push(offer => answer({ emberOffer: offer })));
        if (mode === "slow") return new Promise(() => {});
        if (mode === "gone") throw new Error("no engine");
        if (action.take) {
          if (mode === "fail") throw new Error("no engine");
          return { emberOffer: "ready", defaultHarness: "ryoni",
            harnesses: [{ id: "ryoni", installed: true, enabled: true, checkedAt: 0, ...states.on }] };
        }
        return { emberOffer: window.signedIn ? "ready" : offers[mode] };
      }
      if (action.op === "omp-model-picker") return { ompModelPicker: { rows: state.models, total: state.models.length } };
      return list;
    };
    root.render(<ModelPicker key={mode + (withSettings ? ":settings" : "")} call={call} inline open setOpen={() => {}} forHarness="ryoni"
      {...{ [withSettings || "none"]: () => { window.actions.push(["settings"]); } }}
      onPick={async row => { window.actions.push(["pick", row.provider + "/" + row.id]); return true; }} />);
  };
  window.show("out");
`;

const home = await mkdtemp(join(tmpdir(), "ryoni-ember-picker-"));
after(() => rm(home, { recursive: true, force: true, maxRetries: 3 }));
const entry = join(import.meta.dirname, "ember-picker-test-entry.tsx");
await build({
  root: import.meta.dirname, logLevel: "error", define: { "process.env.NODE_ENV": '"production"' },
  plugins: [{ name: "ember-picker-test", resolveId: id => id === entry ? entry : null, load: id => id === entry ? fixture : null }],
  build: { outDir: home, lib: { entry, name: "EmberPickerTest", formats: ["iife"], fileName: () => "render.js", cssFileName: "render" } },
});
await writeFile(join(home, "index.html"), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="render.css"><div id="root"></div><script src="render.js"></script>');

const openPage = async page => {
  await writeFile(join(home, "test.cjs"), `
    const { app, BrowserWindow } = require("electron");
    app.whenReady().then(async () => {
      const win = new BrowserWindow({ width: 520, height: 560, webPreferences: { backgroundThrottling: false } });
      await win.loadFile(__dirname + "/index.html");
      const run = fn => win.webContents.executeJavaScript("(" + fn.toString() + ")()");
      console.log(JSON.stringify(await run(${page.toString()})));
      app.exit();
    }).catch(error => { console.error(error); app.exit(1); });
  `);
  const output = execFileSync("xvfb-run", ["-a", electron, "--disable-gpu", "--ozone-platform=x11", join(home, "test.cjs")], {
    env: { PATH: process.env.PATH, HOME: home, XDG_RUNTIME_DIR: home }, timeout: 120_000, encoding: "utf8", stdio: "pipe",
  });
  return JSON.parse(output.trim().split("\n").pop());
};

const signInPage = async () => {
  const wait = () => new Promise(resolve => setTimeout(resolve, 25));
  const until = async check => {
    for (let i = 0; i < 150; ++i) { const value = check(); if (value) return value; await wait(); }
    return undefined;
  };
  const rows = () => [...document.querySelectorAll(".omp-popup-option")];
  const emberRows = () => rows().filter(row => /Ryoku Ember/.test(row.innerText));
  await until(() => rows().length >= 3);
  const row = await until(() => emberRows().find(el => /Sign in, or see the Ember plan/.test(el.innerText)));
  // read before the focus below, which fades a background in
  const background = row && getComputedStyle(row).backgroundColor;
  // The row is a native button with a tab stop, so Tab reaches it; focus it directly here
  document.querySelector('input[aria-label="Search models"]').focus();
  let tabbable = false;
  for (const el of document.querySelectorAll("button, input")) if (el === row && el.tabIndex >= 0 && !el.disabled) tabbable = true;
  row?.focus();
  const focused = document.activeElement === row;
  row?.click();
  await wait();
  const out = { one: emberRows().length, note: /Sign in, or see the Ember plan/.test(row?.innerText ?? ""), tabbable, focused,
    quiet: background === "rgba(0, 0, 0, 0)", actions: window.actions.slice() };
  window.show("on");
  await until(() => rows().length >= 3);
  await wait(); await wait();
  const on = document.querySelectorAll(".omp-ember-signin").length;
  window.show("country");
  await until(() => rows().length >= 3);
  await wait(); await wait();
  return { ...out, on, country: emberRows().length };
};

test("people without Ember see one quiet Ryoku Ember row that opens the account page and selects nothing", async () => {
  assert.deepEqual(await openPage(signInPage), {
    one: 1, note: true, tabbable: true, focused: true, quiet: true,
    actions: [["ryoku", "ember-account"]], on: 0, country: 0,
  });
});

const statesPage = async () => {
  const wait = () => new Promise(resolve => setTimeout(resolve, 25));
  const until = async check => {
    for (let i = 0; i < 200; ++i) { const value = check(); if (value) return value; await wait(); }
    return undefined;
  };
  const row = () => document.querySelector(".omp-ember-signin");
  const probe = async (mode, want, tag, withSettings, press) => {
    window.actions.length = 0;
    window.show(mode, withSettings);
    await wait(); await wait();
    const at = await until(() => { const el = row(); return el && el.tagName === tag && el.innerText.includes(want) ? el : undefined; });
    if (!at) return { missed: want };
    const seen = { tag: at.tagName, name: at.getAttribute("aria-label"), arrow: !!at.querySelector("svg"), disabled: at.disabled ?? null };
    at.click();
    if (press) await until(() => window.actions.length > 0);
    await wait(); await wait();
    return { ...seen, actions: window.actions.slice() };
  };
  const out = {};
  out.signedOut = await probe("out", "Sign in, or see the Ember plan", "BUTTON", false, true);
  window.signedIn = true;
  window.dispatchEvent(new Event("focus"));
  out.signedIn = !!(await until(() => row()?.innerText.includes("Comes with your plan")));
  window.signedIn = false;
  window.noRyoku = true;
  out.signedOutNoRyoku = await probe("off", "Off. Turn it on in Settings", "DIV", false, false)
    && await probe("out", "Sign in, or see the Ember plan", "BUTTON", false, true);
  out.noPlan = await probe("noplan", "Needs the Ryoku Ember plan", "BUTTON", false, true);
  out.ready = await probe("ready", "Comes with your plan", "BUTTON", false, true);
  out.off = await probe("off", "Off. Turn it on in Settings", "DIV", false, false);
  // the chat's menu knows the page only for this row, a bot's menu has a button for it as well
  out.offSettings = await probe("off", "Off. Turn it on in Settings", "BUTTON", "modelSettings", true);
  out.offBot = await probe("off", "Off. Turn it on in Settings", "BUTTON", "ryoniProviders", true);
  out.unknown = await probe("unknown", "What Ember gives you", "BUTTON", false, true);
  out.gone = await probe("gone", "What Ember gives you", "BUTTON", false, true);
  window.actions.length = 0;
  window.show("fail");
  await wait(); await wait();
  const pressable = await until(() => { const el = row(); return el && el.innerText.includes("Comes with your plan") ? el : undefined; });
  pressable?.click();
  out.pressFailed = { said: !!(await until(() => row() && /Could not reach Ryoni's engine\. Try again\./.test(row().innerText))),
    actions: window.actions.slice() };
  // back at the window the old problem is gone
  window.dispatchEvent(new Event("focus"));
  out.problemGone = !!(await until(() => row()?.innerText.includes("Comes with your plan")));
  window.show("race");
  await until(() => window.asks.length === 1);
  window.dispatchEvent(new Event("focus"));
  await until(() => window.asks.length === 2);
  window.asks[1]("ready"); await wait(); await wait();
  window.asks[0]("signed-out"); await wait(); await wait();
  out.newestCounts = row()?.innerText.includes("Comes with your plan");
  window.actions.length = 0;
  window.show("slow");
  await wait(); await wait();
  const slow = await until(() => { const el = row(); return el && el.tagName === "BUTTON" && el.innerText.includes("Checking") ? el : undefined; });
  const checking = slow ? { tag: slow.tagName, name: slow.getAttribute("aria-label"), arrow: !!slow.querySelector("svg"), disabled: slow.disabled ?? null }
    : { missed: "Checking" };
  slow?.click();
  await wait(); await wait();
  return { ...out, checking: { ...checking, actions: window.actions.slice() } };
};

test("each account state says its words, and its press opens the page, turns Ember on, or does nothing", async () => {
  const page = "https://ai.ryoku.dev/pricing";
  assert.deepEqual(await openPage(statesPage), {
    signedOut: { tag: "BUTTON", name: "Ryoku Ember: Sign in, or see the Ember plan", arrow: true, disabled: false, actions: [["ryoku", "ember-account"]] },
    signedIn: true,
    signedOutNoRyoku: { tag: "BUTTON", name: "Ryoku Ember: Sign in, or see the Ember plan", arrow: true, disabled: false,
      actions: [["ryoku", "ember-account"], ["open", page]] },
    noPlan: { tag: "BUTTON", name: "Ryoku Ember: Needs the Ryoku Ember plan", arrow: true, disabled: false, actions: [["open", page]] },
    ready: { tag: "BUTTON", name: "Ryoku Ember: Comes with your plan", arrow: false, disabled: false, actions: [["pick", "ember/ember"]] },
    off: { tag: "DIV", name: null, arrow: false, disabled: null, actions: [] },
    offSettings: { tag: "BUTTON", name: "Ryoku Ember: Off. Turn it on in Settings › Models", arrow: false, disabled: false, actions: [["settings"]] },
    offBot: { tag: "BUTTON", name: "Ryoku Ember: Off. Turn it on in Settings › Models", arrow: false, disabled: false, actions: [["settings"]] },
    unknown: { tag: "BUTTON", name: "Ryoku Ember: What Ember gives you", arrow: true, disabled: false, actions: [["open", page]] },
    gone: { tag: "BUTTON", name: "Ryoku Ember: What Ember gives you", arrow: true, disabled: false, actions: [["open", page]] },
    pressFailed: { said: true, actions: [] }, problemGone: true, newestCounts: true,
    checking: { tag: "BUTTON", name: "Ryoku Ember: Checking…", arrow: false, disabled: true, actions: [] },
  });
});
