// Run with node --test harness-ui.test.mjs. Everything runs against a temporary, in-memory catalog.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { build } from "vite";
import electron from "electron";

const fixture = `
  import { createRoot } from "react-dom/client";
  import { AppSettings } from "./src/components/app-settings";
  import { useNewChat } from "./src/components/chat/new-chat";
  import { TooltipProvider } from "./src/ui/tooltip";
  import "./src/styles.css";
  const profiles = new Map();
  window.actions = [];
  const local = { machine: { cpu: "", ram: { total: 16e9, free: 8e9 }, gpus: [], disk: { total: 1e12, free: 5e11 }, reserve: 0 }, models: [], jobs: [], engines: ["llama", "strata"].map(id => ({ id, installed: false, running: false })),
    settings: { folder: "/tmp/models", folders: [], reserve: 0, idle: 10, loaded: 1, serve: false, hasToken: false } };
  const call = async action => {
    const { op, provider, id, model } = action;
    if (op === "local") return { local };
    if (op === "harness-connect") {
      if (provider === "local" && action.contextWindow !== 8192) throw Error("Missing context window");
      profiles.set(provider, { provider, id: model ?? "demo" });
      window.actions.push([op, id, provider, action.apiKey === "test-only", action.baseUrl ?? null]);
    }
    if (op === "harness-disconnect") { profiles.delete(provider); window.actions.push([op, id, provider]); }
    if (op === "harness-catalog") return { catalog: [["openai", "OpenAI", true], ["local", "Local server", false]]
      .map(([id, name, key]) => ({ id, name, key, models: 3, source: "pi", connected: profiles.has(id), subscription: id === "openai" ? "ChatGPT" : undefined })) };
    if (op === "omp-chat-new") window.actions.push([op, action.harness, model.provider, model.id]);
    if (op === "omp-model-picker") return { ompModelPicker: { rows: action.harness === "ryoni" ? [...profiles.values()] : [], total: profiles.size } };
    const snapshot = { defaultHarness: "omp", harnesses: ["omp", "ryoni", "pi"].map(id => ({
      id, installed: true, enabled: true, connections: [...profiles.keys()], models: id === "ryoni" ? [...profiles.values()].reverse() : []
    })) };
    if (op === "harnesses" && action.refresh) await new Promise(resolve => { window.finishRefresh = resolve; });
    return snapshot;
  };
  function Screen() {
    window.draft = useNewChat(call, true);
    return <TooltipProvider><AppSettings initialSection="providers" call={call} close={() => {}}
      workspace={{preferences: {sharedModel: {provider: "auto", model: ""}}, bots: [], theme: "dark"}} /></TooltipProvider>;
  }
  createRoot(document.getElementById("root")).render(<Screen />);
`;

test("Ryoni connections update the draft without changing OMP, exposing a key or falling back after removal", async t => {
  const home = await mkdtemp(join(tmpdir(), "ryoni-harness-ui-"));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 3 }));
  const entry = join(import.meta.dirname, "harness-ui-test-entry.tsx");
  await build({
    root: import.meta.dirname, logLevel: "error", define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "harness-test", resolveId: id => id === entry ? entry : null, load: id => id === entry ? fixture : null }],
    build: { outDir: home, lib: { entry, name: "HarnessTest", formats: ["iife"], fileName: () => "render.js", cssFileName: "render" } },
  });
  await writeFile(join(home, "index.html"), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="render.css"><div id="root"></div><script src="render.js"></script>');
  await writeFile(join(home, "test.cjs"), `
    const { app, BrowserWindow } = require("electron");
    app.whenReady().then(async () => {
      const win = new BrowserWindow({ width: 510, height: 740, webPreferences: { backgroundThrottling: false } });
      await win.loadFile(__dirname + "/index.html");
      const run = fn => win.webContents.executeJavaScript("(" + fn.toString() + ")()");
      const result = await run(async () => {
        const until = async check => {
          for (let i = 0; i < 100; ++i) {
            const value = check();
            if (value) return value;
            await new Promise(resolve => setTimeout(resolve, 25));
          }
          throw Error("Timed out waiting for " + check);
        };
        const find = selector => until(() => document.querySelector(selector)).catch(() => { throw Error("Missing " + selector); });
        const submit = () => document.querySelector(".provider-connect form").requestSubmit();
        const tile = name => until(() => [...document.querySelectorAll(".provider-tile")].find(el => el.querySelector("strong")?.textContent === name));
        const door = name => until(() => [...document.querySelectorAll(".provider-doors [role=radio]")].find(el => el.querySelector("strong")?.textContent === name));
        // a provider with both a plan and a key shows only the one its door is for
        (await door("A plan you pay for")).click();
        (await tile("OpenAI")).click();
        const plan = await find(".provider-connect");
        if (plan.querySelector('[name="apiKey"]') || !plan.innerText.includes("Sign in")) throw Error("The plan door offered a key field");
        (await door("API key")).click();
        await until(() => !document.querySelector(".provider-connect"));
        (await tile("OpenAI")).click();
        if ((await find(".provider-connect")).innerText.includes("Sign in")) throw Error("The key door offered a plan sign-in");
        const key = await find('[name="apiKey"][type="password"]');
        const initial = draft.harness;
        draft.choose("ryoni");
        await until(() => draft.missingModel);
        key.value = "test-only";
        submit();
        await until(() => draft.ready);
        finishRefresh();
        await new Promise(resolve => setTimeout(resolve, 100));
        if (!draft.ready) throw Error("An old refresh hid the newly connected model");
        const cleared = !key.value && !document.body.innerText.includes("test-only") && !JSON.stringify(sessionStorage).includes("test-only");
        await draft.start();
        (await find(".provider-catalog .pool-note .pool-link")).click();
        (await until(() => [...document.querySelectorAll(".local [role=tab]")].find(el => el.textContent === "Engine and settings"))).dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
        (await find('[name="model"]')).value = "example:8b";
        const context = await find('[name="contextWindow"]');
        if (context.value !== "32768") throw Error("Unexpected default context window");
        context.value = "8192";
        document.querySelector(".local-server form").requestSubmit();
        await until(() => draft.harnesses.find(row => row.id === "ryoni").models.length === 2);
        if (draft.model.provider !== "openai") throw Error("A new provider took over the draft");
        draft.pick({ provider: "local", id: "example:8b" });
        await until(() => draft.model.id === "example:8b");
        await draft.start();
        const page = document.querySelector(".settings-page-scroll");
        const fits = page.scrollWidth <= page.clientWidth;
        (await find('.ryoni-connections [data-variant="ghost-destructive"]:enabled')).click();
        (await find('.settings-confirm-popup [data-variant="destructive"]')).click();
        await until(() => draft.missingModel);
        (await find('[role="tab"][aria-label="Other agents"]')).dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
        const addAgent = (await find('.acp-agents .settings-section-heading p')).textContent;
        (await find('[aria-label^="Model for Ryoni:"]')).click();
        const model = await find('.omp-popup-option:not(:disabled):not(.omp-ember-signin) strong');
        const rail = [...document.querySelectorAll(".harness-rail [aria-pressed]")].map(el => el.ariaLabel);
        return { initial, cleared, fits, ready: draft.ready, rail, available: model.textContent, actions, addAgent };
      });
      console.log(JSON.stringify(result));
      app.exit();
    }).catch(error => { console.error(error); app.exit(1); });
  `);
  const output = execFileSync("xvfb-run", ["-a", electron, "--disable-gpu", "--ozone-platform=x11", join(home, "test.cjs")], {
    env: { PATH: process.env.PATH, HOME: home, XDG_RUNTIME_DIR: home }, timeout: 20_000, encoding: "utf8", stdio: "pipe",
  });
  const { addAgent, ...result } = JSON.parse(output.trim());
  assert.match(addAgent, /^Click Add agent.*find it under ACP agents/);
  assert.deepEqual(result, { initial: "omp", cleared: true, fits: true, ready: false, rail: [], available: "demo", actions: [
    ["harness-connect", "ryoni", "openai", true, null], ["omp-chat-new", "ryoni", "openai", "demo"],
    ["harness-connect", "ryoni", "local", false, "http://127.0.0.1:11434/v1"], ["omp-chat-new", "ryoni", "local", "example:8b"],
    ["harness-disconnect", "ryoni", "local"],
  ] });
});
