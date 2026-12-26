// Run with node --test omp-providers-ui.test.mjs. No real accounts, services or display.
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
  import { ProviderConnections } from "./src/components/provider-connections";
  import "./src/styles.css";
  let connected = false;
  window.fail = false;
  const call = async action => {
    if (window.fail) return;
    if (action.op === "omp-auth-key") {
      if (action.providerId !== "ollama-cloud" || action.apiKey !== "fixture-only") return;
      connected = true;
      return { ompAuthNotice: "API key saved." };
    }
    if (action.op === "omp-auth-import") return { ompAuthNotice: "Imported 2 providers from terminal OMP." };
    const cloud = { id: "ollama-cloud", name: "Ollama Cloud" };
    return {
      providers: [{ ...cloud, connected, modelCount: connected ? 3 : 0 }],
      ompAuthMethods: [{ ...cloud, kind: "key", available: true, authenticated: connected, credentialProvider: cloud.id }]
    };
  };
  createRoot(document.getElementById("root")).render(<ProviderConnections call={call}/>);
`;

async function render(t, source, script) {
  const home = await mkdtemp(join(tmpdir(), "ryoni-accounts-ui-"));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 3 }));
  const entry = join(import.meta.dirname, "accounts-test-entry.tsx");
  await build({
    root: import.meta.dirname, logLevel: "error", define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "accounts-ui-test", resolveId: id => id === entry ? entry : null, load: id => id === entry ? source : null }],
    build: { outDir: home, lib: { entry, name: "AccountsTest", formats: ["iife"], fileName: () => "render.js", cssFileName: "render" } },
  });
  await writeFile(join(home, "index.html"), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="render.css"><div id="root"></div><script src="render.js"></script>');
  await writeFile(join(home, "test.cjs"), `
    const { app, BrowserWindow } = require("electron");
    app.whenReady().then(async () => {
      const win = new BrowserWindow({ width: 440, height: 700, webPreferences: { backgroundThrottling: false } });
      await win.loadFile(__dirname + "/index.html");
      const run = fn => win.webContents.executeJavaScript("(" + fn.toString() + ")()");
      console.log(JSON.stringify(await run(${script})));
      app.exit();
    }).catch(error => { console.error(error); app.exit(1); });
  `);
  const output = execFileSync("xvfb-run", ["-a", electron, "--disable-gpu", "--ozone-platform=x11", join(home, "test.cjs")], {
    env: { PATH: process.env.PATH, HOME: home, XDG_RUNTIME_DIR: home }, timeout: 20_000, encoding: "utf8", stdio: "pipe",
  });
  return JSON.parse(output.trim());
}

test("empty OMP accounts goes straight to a private Ollama Cloud key form and distinguishes lookup failures", async t => {
  const result = await render(t, fixture, String.raw`async () => {
        const until = async check => {
          for (let i=0; i<100; ++i) {
            const value = check();
            if (value) return value;
            await new Promise(resolve => setTimeout(resolve, 20));
          }
          throw Error("Timed out waiting for " + check);
        };
        const button = label => [...document.querySelectorAll("button")].find(b => b.textContent === label);
        const refresh = () => document.querySelector('[aria-label="Refresh providers"]').click();
        await until(() => button("Connect Ollama Cloud"));
        window.fail = true;
        refresh();
        await until(() => document.querySelector('[role="alert"]'));
        const clear = !button("Connect Ollama Cloud");
        window.fail = false;
        refresh();
        (await until(() => button("Connect Ollama Cloud"))).click();
        const input = await until(() => document.querySelector('input[type="password"]'));
        const focus = await until(() => document.activeElement === input);
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "fixture-only");
        input.dispatchEvent(new Event("input", {bubbles:true}));
        (await until(() => !button("Save key").disabled && button("Save key"))).click();
        await until(() => document.body.innerText.includes("3 available models"));
        (await until(() => !button("Import").disabled && button("Import"))).click();
        const imported = !!await until(() => document.querySelector('[role="status"]')?.textContent.includes("Imported 2 providers"));
        return {imported, clear, focus, submitted: !input.value && !document.body.innerText.includes("fixture-only"), connected: !button("Connect Ollama Cloud")};
}`);
  assert.deepEqual(result, { imported: true, clear: true, focus: true, submitted: true, connected: true });
});

const missing = `
  import { createRoot } from "react-dom/client";
  import { ProviderConnections } from "./src/components/provider-connections";
  import "./src/styles.css";
  window.calls = [];
  const call = async action => {
    window.calls.push(action.op);
    if (action.op === "harnesses") return { defaultHarness: "ryoni", harnesses: [{ id: "omp", installed: !!window.ompHere, enabled: true, models: [] }] };
  };
  // Ryoni's own update puts OMP in place. The engine would refuse a "harness-install" for it.
  window.ryoni = { runtime: async action => { window.calls.push("runtime-" + action); window.ompHere = !window.updateFails; return { omp: window.ompHere ? "18.8.0" : undefined }; } };
  createRoot(document.getElementById("root")).render(<ProviderConnections call={call}/>);
`;

test("OMP accounts for a missing OMP offer the install and no account buttons or load error", async t => {
  const result = await render(t, missing, `async () => {
    for (let i = 0; i < 100 && !document.body.innerText.includes("OMP is not installed"); ++i) await new Promise(resolve => setTimeout(resolve, 20));
    const labels = [...document.querySelectorAll("button")].map(button => button.textContent.trim());
    return { text: document.body.innerText, labels, alert: !!document.querySelector('[role="alert"]'), asked: window.calls.filter(op => op.startsWith("omp-")) };
  }`);
  assert.match(result.text, /OMP is not installed/);
  assert.deepEqual(result.labels, ["Install"]);
  assert.equal(result.alert, false, "no load error");
  assert.deepEqual(result.asked, [], "no OMP account lookups");
});

test("Install for a missing OMP runs Ryoni's own update, never the engine's agent install", async t => {
  const result = await render(t, missing, `async () => {
    const until = async check => { for (let i = 0; i < 150; ++i) { const value = check(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 20)); } throw Error("Timed out waiting for " + check); };
    const install = () => [...document.querySelectorAll("button")].find(button => button.textContent.trim() === "Install");
    window.updateFails = true;
    (await until(install)).click();
    await until(() => document.body.innerText.includes("OMP did not install. Try again."));
    window.updateFails = false;
    (await until(() => !install().disabled && install())).click();
    await until(() => !document.body.innerText.includes("OMP is not installed"));
    return { calls: window.calls.filter(op => op === "harness-install" || op.startsWith("runtime-")) };
  }`);
  assert.deepEqual(result.calls, ["runtime-check", "runtime-check"]);
});

