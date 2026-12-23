// Run with node --test ember-picker-ui.test.mjs. The Ember sign-in row in Ryoni's model menu, in Electron.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import electron from "electron";
import { build } from "vite";

const fixture = `
  import { createRoot } from "react-dom/client";
  import { ModelPicker } from "./src/components/chat/model-picker";
  import "./src/styles.css";
  window.actions = [];
  window.ryoni = { openDocumentLink: async url => { window.actions.push(["open", url]); } };
  const pool = ["auto", "free", "paid"].map(id => ({ provider: "pool", id, name: "Ryoni " + id }));
  const ember = { provider: "ember", id: "ember", name: "Ryoku Ember" };
  const states = {
    out: { connections: ["pool"], models: pool },
    on: { connections: ["pool", "ember"], models: [...pool, ember] },
    country: { connections: ["pool"], models: pool, emberNote: "Ember isn't available in your country yet." },
  };
  const root = createRoot(document.getElementById("root"));
  window.show = mode => {
    const state = states[mode];
    const call = async action => action.op === "omp-model-picker" ? { ompModelPicker: { rows: state.models, total: state.models.length } }
      : { defaultHarness: "ryoni", harnesses: [{ id: "ryoni", installed: true, enabled: true, checkedAt: 0, ...state }] };
    root.render(<ModelPicker key={mode} call={call} inline open setOpen={() => {}} forHarness="ryoni"
      onPick={async row => { window.actions.push(["pick", row.provider + "/" + row.id]); return true; }} />);
  };
  window.show("out");
`;

test("people without Ember see one quiet Ryoku Ember row that opens the account page and selects nothing", async t => {
  const home = await mkdtemp(join(tmpdir(), "ryoni-ember-picker-"));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 3 }));
  const entry = join(import.meta.dirname, "ember-picker-test-entry.tsx");
  await build({
    root: import.meta.dirname, logLevel: "error", define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "ember-picker-test", resolveId: id => id === entry ? entry : null, load: id => id === entry ? fixture : null }],
    build: { outDir: home, lib: { entry, name: "EmberPickerTest", formats: ["iife"], fileName: () => "render.js", cssFileName: "render" } },
  });
  await writeFile(join(home, "index.html"), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="render.css"><div id="root"></div><script src="render.js"></script>');
  await writeFile(join(home, "test.cjs"), `
    const { app, BrowserWindow } = require("electron");
    app.whenReady().then(async () => {
      const win = new BrowserWindow({ width: 520, height: 560, webPreferences: { backgroundThrottling: false } });
      await win.loadFile(__dirname + "/index.html");
      const run = fn => win.webContents.executeJavaScript("(" + fn.toString() + ")()");
      console.log(JSON.stringify(await run(async () => {
        const wait = () => new Promise(resolve => setTimeout(resolve, 25));
        const until = async check => {
          for (let i = 0; i < 150; ++i) { const value = check(); if (value) return value; await wait(); }
          return undefined;
        };
        const rows = () => [...document.querySelectorAll(".omp-popup-option")];
        const emberRows = () => rows().filter(row => /Ryoku Ember/.test(row.innerText));
        await until(() => rows().length >= 3);
        const row = await until(() => emberRows()[0]);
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
        const out = { one: emberRows().length, note: /Sign in to use/.test(row?.innerText ?? ""), tabbable, focused,
          quiet: background === "rgba(0, 0, 0, 0)", actions: window.actions.slice() };
        window.show("on");
        await until(() => rows().length >= 3);
        await wait(); await wait();
        const on = document.querySelectorAll(".omp-ember-signin").length;
        window.show("country");
        await until(() => rows().length >= 3);
        await wait(); await wait();
        return { ...out, on, country: emberRows().length };
      })));
      app.exit();
    }).catch(error => { console.error(error); app.exit(1); });
  `);
  const output = execFileSync("xvfb-run", ["-a", electron, "--disable-gpu", "--ozone-platform=x11", join(home, "test.cjs")], {
    env: { PATH: process.env.PATH, HOME: home, XDG_RUNTIME_DIR: home }, timeout: 60_000, encoding: "utf8", stdio: "pipe",
  });
  assert.deepEqual(JSON.parse(output.trim().split("\n").pop()), {
    one: 1, note: true, tabbable: true, focused: true, quiet: true,
    actions: [["open", "https://ai.ryoku.dev/pricing"]], on: 0, country: 0,
  });
});
