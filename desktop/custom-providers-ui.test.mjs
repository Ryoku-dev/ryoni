// Run with node --test custom-providers-ui.test.mjs. No real endpoints, keys or display.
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
  import { CustomProviders } from "./src/harness/custom-providers";
  import "./src/styles.css";
  window.actions = [];
  const entries = [{ id: "custom.old", name: "Old server", key: false, models: 1, source: "ryoni", custom: true, baseUrl: "https://old.example/v1", connected: true }];
  const row = { id: "ryoni", installed: true, enabled: true, checkedAt: 0, connections: ["custom.old"],
    models: [{ provider: "custom.old", id: "old-model", context: 8192, image: true }] };
  const call = async action => {
    if (action.op === "harness-fetch-models") {
      window.actions.push(action);
      if (action.baseUrl !== "https://api.example.com/v1") throw Error("Wrong URL");
      if (action.apiKey !== "fixture-only") throw Error("Missing key");
      return { fetchedModels: ["model-a", "model-b"] };
    }
    return {};
  };
  const change = async action => { window.actions.push(action); return true; };
  createRoot(document.getElementById("root")).render(
    <CustomProviders entries={entries} row={row} busy={false} change={change} call={call} refresh={() => window.actions.push({ op: "refresh" })} />);
`;

test("custom server form fetches models live, saves by URL and keeps the saved key on edit", async t => {
  const home = await mkdtemp(join(tmpdir(), "ryoni-custom-ui-"));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 3 }));
  const entry = join(import.meta.dirname, "custom-test-entry.tsx");
  await build({
    root: import.meta.dirname, logLevel: "error", define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "custom-ui-test", resolveId: id => id === entry ? entry : null, load: id => id === entry ? fixture : null }],
    build: { outDir: home, lib: { entry, name: "CustomTest", formats: ["iife"], fileName: () => "render.js", cssFileName: "render" } },
  });
  await writeFile(join(home, "index.html"), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="render.css"><div id="root"></div><script src="render.js"></script>');
  await writeFile(join(home, "test.cjs"), `
    const { app, BrowserWindow } = require("electron");
    app.whenReady().then(async () => {
      const win = new BrowserWindow({ width: 560, height: 760, webPreferences: { backgroundThrottling: false } });
      await win.loadFile(__dirname + "/index.html");
      const run = fn => win.webContents.executeJavaScript("(" + fn.toString() + ")()");
      console.log(JSON.stringify(await run(async () => {
        const until = async check => {
          for (let i = 0; i < 150; ++i) {
            const value = check();
            if (value) return value;
            await new Promise(resolve => setTimeout(resolve, 20));
          }
          throw Error("Timed out waiting for " + check);
        };
        const button = label => [...document.querySelectorAll("button")].find(b => b.textContent.trim() === label);
        const type = (input, value) => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value);
          input.dispatchEvent(new Event("input", { bubbles: true }));
        };
        await until(() => document.querySelector('form[aria-label="Add a custom server"]'));
        const url = document.querySelector('input[type="url"]');
        const key = document.querySelector('input[type="password"]');
        const models = document.querySelector('input[placeholder="model-a, model-b"]');
        type(url, "https://api.example.com/v1");
        type(key, "fixture-only");
        (await until(() => button("Fetch models") && !button("Fetch models").disabled && button("Fetch models"))).click();
        await until(() => models.value === "model-a, model-b");
        const fetched = window.actions.find(a => a.op === "harness-fetch-models");
        type(document.querySelector('input[placeholder="My server"]'), "Example");
        document.querySelector('input[type="checkbox"]').click();
        await new Promise(resolve => setTimeout(resolve, 50));
        button("Add provider").click();
        const added = await until(() => window.actions.find(a => a.op === "harness-connect" && a.provider === "custom.example"));
        // editing the saved provider prefills its models and context, and sends no key
        button("Edit").click();
        await until(() => document.querySelector('form[aria-label="Edit custom provider"]') && models.value === "old-model");
        const context = document.querySelector('input[type="number"]').value;
        button("Save changes").click();
        const edited = await until(() => window.actions.find(a => a.op === "harness-connect" && a.provider === "custom.old"));
        button("Delete").click();
        (await until(() => button("Delete provider"))).click();
        const removed = await until(() => window.actions.find(a => a.op === "harness-disconnect"));
        return {
          fetch: fetched.baseUrl === "https://api.example.com/v1" && fetched.apiKey === "fixture-only",
          added: added.name === "Example" && added.baseUrl === "https://api.example.com/v1" && added.apiKey === "fixture-only"
            && JSON.stringify(added.models) === JSON.stringify(["model-a", "model-b"]) && added.contextWindow === 32768 && added.image === true,
          edited: context === "8192" && edited.apiKey === undefined && edited.image === true && JSON.stringify(edited.models) === JSON.stringify(["old-model"]),
          removed: removed.provider === "custom.old",
          refreshed: window.actions.filter(a => a.op === "refresh").length >= 2,
        };
      })));
      app.exit();
    }).catch(error => { console.error(error); app.exit(1); });
  `);
  const output = execFileSync("xvfb-run", ["-a", electron, "--disable-gpu", "--ozone-platform=x11", join(home, "test.cjs")], {
    env: { PATH: process.env.PATH, HOME: home, XDG_RUNTIME_DIR: home }, timeout: 60_000, encoding: "utf8", stdio: "pipe",
  });
  assert.deepEqual(JSON.parse(output.trim()), { fetch: true, added: true, edited: true, removed: true, refreshed: true });
});
