// Run with node --test delete-wording-ui.test.mjs. The wording checks read the source; the confirm check needs xvfb-run.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import electron from "electron";
import { build } from "vite";

const read = file => readFileSync(new URL("./src/" + file, import.meta.url), "utf8");
// Things the owner made are deleted. "Remove" stays for taking an entry out of a list.
const deleted = {
  "harness/omp/library.tsx": [">Delete</Button>", "Delete skill"],
  "components/provider-connections.tsx": [">Delete</Button>"],
  "components/cloud-voice-settings.tsx": [">Delete</Button>"],
  "harness/ryoni-connections.tsx": [">Delete</Button>"],
  "harness/custom-providers.tsx": [">Delete</Button>"],
  "components/model-pool.tsx": ["Delete key"],
  "components/browser-native-settings.tsx": [">Delete</Button>"],
  "components/agent-vault.tsx": ['"Delete " + source.name', "Delete credential"],
};

for (const [file, labels] of Object.entries(deleted)) test(`${file} says Delete for the owner's own things`, () => {
  const source = read(file);
  for (const label of labels) assert.ok(source.includes(label), label);
  assert.ok(!/>Remove<\/Button>|Remove skill|Remove key|Remove credential/.test(source), "no Remove button left");
});

test("a virtual machine is taken out of Ryoni, so its button says Remove machine", () => {
  const source = read("integrations/ryoku/machine-management.tsx");
  for (const label of ["Remove machine", "Remove ${machine.name}?"]) assert.ok(source.includes(label), label);
  assert.ok(!source.includes("Delete machine"));
});

test("a pool member is a list entry, so it says Remove, not Delete", () => {
  assert.match(read("components/model-pool.tsx"), /"Sign out" : "Remove"/);
});

test("Disconnect on its removal dialog is a destructive button, not the accent one", () => {
  assert.match(read("components/bot-connectors.tsx"), /<Button size="sm" variant="destructive"[^\n]*>Disconnect<\/Button>/);
});

// A saved key, sign-in or custom provider is gone for good, so each Delete asks once first.
const fixture = `
  import { createRoot } from "react-dom/client";
  import { SearchSettings } from "./src/components/browser-native-settings";
  import { CloudVoiceSettings } from "./src/components/cloud-voice-settings";
  import { ModelPool } from "./src/components/model-pool";
  import { CustomProviders } from "./src/harness/custom-providers";
  import { RyoniConnections } from "./src/harness/ryoni-connections";
  import "./src/styles.css";
  window.actions = [];
  const member = { id: "groq", name: "Groq", tier: "free", on: true, direct: false, gateway: true, keyed: true, models: [], available: [],
    state: "ready", today: { requests: 0, input: 0, output: 0, failures: 0, served: 0 } };
  // a paid member's Remove deletes its saved key too
  const paid = { ...member, id: "acme", name: "Acme", tier: "paid" };
  const pool = { running: true, order: ["groq", "acme"], members: [member, paid], log: [], totals: { requests: 0, rescued: 0, input: 0, output: 0, since: 0 } };
  const call = async action => {
    window.actions.push(action);
    if (action.op === "pool" || action.op === "pool-set") return { pool };
    if (action.op === "harnesses") return { harnesses: [{ id: "ryoni", installed: true, enabled: true, checkedAt: 0, connections: [], models: [] }] };
    if (action.op === "omp-auth-accounts") return { ompAuthAccounts: [{ credentialId: 7, provider: "brave", label: "Brave key", type: "api_key", active: true }] };
    if (action.op === "omp-auth-remove") return { ompAuthAccounts: [] };
    return {};
  };
  window.ryoni = { currentEnvironment: () => null,
    voiceCloudCredential: async () => ({ available: true, storage: "encrypted", canPersist: true }),
    voiceCloudModels: async () => [],
    voiceCloudKey: async (provider, key) => { window.actions.push({ op: "voice-key", provider, key }); return { available: false, storage: "none", canPersist: true }; },
  };
  const entries = [{ id: "custom.old", name: "Old server", key: true, models: 1, source: "ryoni", custom: true, baseUrl: "https://old.example/v1", connected: true }];
  const row = { id: "ryoni", installed: true, enabled: true, checkedAt: 0, connections: ["custom.old"], models: [{ provider: "custom.old", id: "old-model", context: 8192 }] };
  const mount = (id, node) => createRoot(document.getElementById(id)).render(node);
  mount("search", <SearchSettings call={call} catalog={{ settings: [] }} disabled={false} save={async () => true} />);
  mount("voice", <CloudVoiceSettings provider="openai" selectModel={() => {}} onReady={() => {}} />);
  mount("pool", <ModelPool call={call} />);
  mount("custom", <CustomProviders entries={entries} row={row} busy={false} change={async action => { window.actions.push(action); return true; }} call={call} refresh={() => {}} />);
  const keyEntry = { id: "acmekey", name: "Acme Key", key: true, models: 1, source: "ryoni", connected: true };
  mount("ryoni", <RyoniConnections entry={keyEntry} row={{ ...row, connections: ["acmekey"] }} busy={false}
    change={async action => { window.actions.push(action); return true; }} call={call} refresh={() => {}} />);
`;

test("each saved key, login and custom provider deletes only after a confirm", async t => {
  const home = await mkdtemp(join(tmpdir(), "ryoni-delete-ui-"));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 3 }));
  const entry = join(import.meta.dirname, "delete-confirm-entry.tsx");
  await build({
    root: import.meta.dirname, logLevel: "error", define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "delete-ui-test", resolveId: id => id === entry ? entry : null, load: id => id === entry ? fixture : null }],
    build: { outDir: home, lib: { entry, name: "DeleteTest", formats: ["iife"], fileName: () => "render.js", cssFileName: "render" } },
  });
  await writeFile(join(home, "index.html"), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="render.css">'
    + '<div id="search"></div><div id="voice"></div><div id="pool"></div><div id="custom"></div><div id="ryoni"></div><script src="render.js"></script>');
  await writeFile(join(home, "test.cjs"), `
    const { app, BrowserWindow } = require("electron");
    app.whenReady().then(async () => {
      const win = new BrowserWindow({ width: 900, height: 1400, webPreferences: { backgroundThrottling: false } });
      await win.loadFile(__dirname + "/index.html");
      const run = fn => win.webContents.executeJavaScript("(" + fn.toString() + ")()");
      console.log(JSON.stringify(await run(async () => {
        const until = async (check, what = check) => {
          for (let i = 0; i < 200; ++i) {
            const value = check();
            if (value) return value;
            await new Promise(resolve => setTimeout(resolve, 20));
          }
          throw Error("Timed out waiting for " + what);
        };
        const button = (root, label) => [...root.querySelectorAll("button")].find(b => b.textContent.trim() === label || b.getAttribute("aria-label") === label);
        const popup = () => document.querySelector(".settings-confirm-popup");
        const cases = {
          search: { open: ["Delete"], done: a => a.op === "omp-auth-remove" && a.credentialId === 7, name: "Brave key" },
          voice: { open: ["Delete"], done: a => a.op === "voice-key" && a.key === null, name: "OpenAI" },
          pool: { open: ["Open Groq", "Delete key"], done: a => a.op === "pool-set" && a.forget, name: "Groq" },
          custom: { open: ["Delete"], done: a => a.op === "harness-disconnect" && a.provider === "custom.old", name: "Old server" },
          paid: { root: "pool", open: ["Open Acme", "Remove"], close: "Close Acme", done: a => a.op === "harness-disconnect" && a.provider === "acme", name: "Acme" },
          ryoni: { open: ["Delete"], done: a => a.op === "harness-disconnect" && a.provider === "acmekey", name: "Acme Key" },
        };
        const results = {};
        for (const [id, item] of Object.entries(cases)) {
          const root = document.getElementById(item.root ?? id);
          const ask = async () => { for (const label of item.open) (await until(() => button(root, label) && !button(root, label).disabled && button(root, label), id + ": " + label)).click(); return until(popup); };
          let dialog = await ask();
          const early = window.actions.some(item.done);
          // Escape keeps it.
          dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
          await until(() => !popup());
          const afterEscape = window.actions.some(item.done);
          if (id === "pool") button(root, "Close Groq")?.click();
          if (item.close) button(root, item.close)?.click();
          dialog = await ask();
          const text = dialog.textContent;
          const confirm = [...dialog.querySelectorAll("button")].find(b => b.dataset.variant === "destructive");
          confirm.click();
          await until(() => window.actions.some(item.done));
          results[id] = { early, afterEscape, named: text.includes(item.name), final: text.includes("cannot be undone"), destructive: !!confirm };
        }
        return results;
      })));
      app.exit();
    }).catch(error => { console.error(error); app.exit(1); });
  `);
  const output = execFileSync("xvfb-run", ["-a", electron, "--disable-gpu", "--ozone-platform=x11", join(home, "test.cjs")], {
    env: { PATH: process.env.PATH, HOME: home, XDG_RUNTIME_DIR: home }, timeout: 60_000, encoding: "utf8", stdio: "pipe",
  });
  const results = JSON.parse(output.trim().split("\n").at(-1));
  const expected = { early: false, afterEscape: false, named: true, final: true, destructive: true };
  assert.deepEqual(results, { search: expected, voice: expected, pool: expected, custom: expected, paid: expected, ryoni: expected });
});

test("Oni Helper removal says Uninstall, since it takes software off the computer", () => {
  const source = read("components/oni-helper-settings.tsx");
  for (const label of ['aria-label="Uninstall Oni Helper"', ">Uninstall</Button>", 'title="Uninstall Oni Helper?"', '"Uninstalling…" : "Uninstall Oni Helper"', '<h2 id="oni-removal">Uninstall Oni Helper</h2>'])
    assert.ok(source.includes(label), label);
  assert.ok(!/Remove Oni Helper|"Removing…"/.test(source), "no Remove wording left");
});
