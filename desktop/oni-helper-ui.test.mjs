// Run with node --test oni-helper-ui.test.mjs. No real account or desktop session.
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
  import { GearIcon } from "@phosphor-icons/react";
  import { SettingsPage } from "./src/components/settings-page";
  import { TabsContent } from "./src/ui/tabs";
  import { TooltipProvider } from "./src/ui/tooltip";
  import { OniHelperSettings } from "./src/components/oni-helper-settings";
  import "@fontsource-variable/ibm-plex-sans";
  import "./src/styles.css";
  import "./src/harness/harness-settings.css";
  const models = [
    ["openai", "GPT-5.4"], ["anthropic", "Claude Sonnet 4.6"], ["google", "Gemini 3 Pro"], ["local", "Qwen 3.5"],
    ["anthropic", "Claude Opus 4.6"], ["google", "Gemini 3 Flash"], ["openai", "GPT-5.4 mini"],
    ["anthropic", "Claude Sonnet 4.5"], ["openrouter", "Claude Sonnet 4.5"]
  ].map(([provider, name]) => ({ provider, name, id: name.toLowerCase().replaceAll(" ", "-"), thinking: ["low", "high"] }));
  const preferences = { enabled: true, browser: true, configured: true, harness: "omp", provider: "openai", model: "gpt-5.4" };
  window.ryoni = { currentEnvironment: () => null, oniHelper: async (action, patch) => {
    if (action === "configure") Object.assign(preferences, patch, { configured: true });
    if (action === "exclusions") return { exclusions: { sites: ["online-bank.example"], apps: ["Passwords"] } };
    if (action === "preferences") return { preferences: { ...preferences }, notice: "Oni Helper updated." };
    if (action === "integrations" || action === "repair") return {
      shortcut: { keys: "SUPER + ALT + Space", ready: action === "repair", available: true },
      browsers: [{ id: "zen", default: true, name: "Zen", registered: true, installed: true, gecko: true, state: "palette-only" },
        { id: "brave", name: "Brave", registered: false }, { id: "chromium", name: "Chromium", state: "ready", connected: true, registered: true, installed: true },
        { id: "firefox", name: "Firefox", gecko: true, registered: true, signed: true, automatic: true },
        { id: "librewolf", name: "LibreWolf", gecko: true, registered: true, signed: true }],
    };
    return { preferences: { ...preferences } };
  }};
  const call = async ({ query = "" }) => {
    const rows = models.filter(model => query.split(" ").every(word =>
      (model.provider + "/" + model.id + " " + model.name).toLowerCase().includes(word)));
    return {
      harnesses: ["pi", "omp", "codex"].map(id => ({ id, enabled: true, installed: true, models })),
      providers: [...new Set(models.map(model => model.provider))].map(id => ({ id, connected: true, modelCount: 1 })),
      ompModelPicker: { rows, total: rows.length }
    };
  };
  const section = { id: "oni-helper", label: "Oni Helper", description: "Ask about selected text without leaving the app you’re using.", icon: GearIcon };
  createRoot(document.getElementById("root")).render(<TooltipProvider>
    <SettingsPage title="Settings" selected={section.id} sections={[section]} change={() => {}} close={() => {}}>
      <TabsContent value={section.id} className="settings-fields"><OniHelperSettings call={call} navigate={() => {}} /></TabsContent>
    </SettingsPage>
  </TooltipProvider>);
`;

test("the model picker stays inside Settings and returns focus after a keyboard choice", async t => {
  const home = await mkdtemp(join(tmpdir(), "oni-picker-"));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const entry = join(import.meta.dirname, "oni-test-entry.tsx");
  await build({
    root: import.meta.dirname, logLevel: "error", define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "oni-test", resolveId: id => id === entry ? entry : null, load: id => id === entry ? fixture : null }],
    build: { outDir: home, lib: { entry, name: "OniTest", formats: ["iife"], fileName: () => "render.js", cssFileName: "render" } },
  });
  await writeFile(join(home, "index.html"), '<!doctype html><html class="dark"><meta charset="utf-8"><link rel="stylesheet" href="render.css"><div id="root"></div><script src="render.js"></script></html>');
  await writeFile(join(home, "test.cjs"), `
    const { app, BrowserWindow } = require("electron");
    app.whenReady().then(async () => {
      const win = new BrowserWindow({ width: 1080, height: 770, show: true, webPreferences: { backgroundThrottling: false } });
      await win.loadFile(__dirname + "/index.html");
      const run = fn => win.webContents.executeJavaScript("(" + fn.toString() + ")()");
      const press = keyCode => {
        win.webContents.sendInputEvent({ type: "keyDown", keyCode });
        win.webContents.sendInputEvent({ type: "keyUp", keyCode });
      };
      await run(async () => {
        window.wait = ms => new Promise(resolve => setTimeout(resolve, ms));
        window.getElement = async selector => {
          for (let i = 0; i < 100; ++i) {
            const el = document.querySelector(selector);
            if (el) return el;
            await wait(25);
          }
          throw Error("Timed out waiting for " + selector);
        };
        await getElement('[aria-label^="Model for Pi:"]');
        await document.fonts.ready;
        const shortcut = await getElement('[aria-label="Super plus Alt plus Space"]');
        if (shortcut.querySelectorAll("kbd").length !== 3) throw Error("Missing keys");
        const row = await getElement(".oni-browser");
        if (!row.textContent.includes("Open the Ryoku menu in Zen and turn on Help with selections") ||
            !document.querySelector(".oni-browser[data-live]")?.textContent.includes("Oni received a selection")) throw Error("Connection states");
        // A settings row is a two-column grid; a browser row has an icon, a label
        // and actions, and must not stack the buttons under the name.
        const box = row.getBoundingClientRect(), label = row.querySelector(".oni-browser-label").getBoundingClientRect();
        const actions = row.querySelector(".oni-browser-actions").getBoundingClientRect();
        if (label.left - box.left > 70) throw Error("Browser name is not beside its icon");
        if (actions.top >= label.bottom) throw Error("Browser actions fell below the name");
        // A browser the helper already sees is in the list the owner reads first,
        // and a system Gecko registered without the add-on gets Connect, never a
        // manual Open, because the root helper is what installs it.
        const more = document.querySelector(".oni-more-browsers");
        if (more?.textContent.includes("Zen")) throw Error("A browser the helper sees stayed under Connect a browser");
        const system = [...document.querySelectorAll(".oni-browser")].find(el => el.textContent.startsWith("Firefox"));
        if (!system?.querySelector('[aria-label="Connect Firefox"]') || system.querySelector('[aria-label^="Open Firefox"], [aria-label^="Disconnect Firefox"]'))
          throw Error("A system Gecko row offered the wrong action");
        if (!system.textContent.includes("no Ryoku extension")) throw Error("A system Gecko row did not say what is missing");
        // One action per state, and no palette claim the read never made.
        const seen = [...document.querySelectorAll(".oni-browser")].find(el => el.textContent.startsWith("Zen"));
        if (seen.querySelectorAll("button").length !== 1) throw Error("A seen row has more than one action");
        const wolf = [...document.querySelectorAll(".oni-browser")].find(el => el.textContent.startsWith("LibreWolf"));
        if (wolf.textContent.includes("Palette only")) throw Error("A row was called palette only without a state");
        // A manual browser that still needs the add-on: Open is its one primary
        // action, and Disconnect stays reachable in the quiet style.
        const wolfOpen = [...wolf.querySelectorAll("button")].find(el => el.getAttribute("aria-label") === "Open LibreWolf");
        const wolfOff = [...wolf.querySelectorAll("button")].find(el => el.getAttribute("aria-label") === "Disconnect LibreWolf");
        if (!wolfOpen || wolfOpen.dataset.variant !== "outline") throw Error("A manual row has no primary Open");
        if (!wolfOff || wolfOff.dataset.variant !== "ghost-muted") throw Error("A manual row's Disconnect is not the quiet control");
        // The settings page repeats the helper's own words, including what an
        // action sends on the click and how much of it is kept.
        const words = document.body.textContent;
        if (!words.includes("Nothing leaves this computer until you press Send or pick an action"))
          throw Error("Settings still promises a Send-only gate");
        if (!words.includes("the newest 500; older ones are dropped") || words.includes("remove it in Oni Helper"))
          throw Error("Retention copy is narrower than what the helper keeps");
        // expireLocked only runs on the next ask and the store holds 32 threads, so
        // an answer can wait in memory until the helper restarts. Say that.
        if (!words.includes("until Oni Helper restarts") || !words.includes("the newest 32"))
          throw Error("Retention copy still promises an idle sweep");
        // A notice between the groups lines up with the other pages' notes.
        const note = await getElement(".settings-fields > .oni-setup-note");
        if (getComputedStyle(note).paddingInlineStart !== "14px") throw Error("Setup note ignores the settings notice spacing");
        // The Uninstall confirm carries the promise once, in the destructive tone, at
        // the width every settings dialog uses.
        // It takes software off the computer, so every label says Uninstall.
        const uninstallRow = [...document.querySelectorAll("button")].find(el => el.getAttribute("aria-label") === "Uninstall Oni Helper");
        if (uninstallRow.textContent !== "Uninstall") throw Error("The row button does not say Uninstall");
        uninstallRow.click();
        const dialog = await getElement("[data-app-modal].settings-confirm-popup");
        if (!dialog.textContent.includes("Uninstall Oni Helper?")) throw Error("The confirm title does not say Uninstall");
        const repeated = [...document.querySelectorAll(".settings-row")]
          .find(el => el.textContent.includes("Uninstall Oni Helper")).querySelector("small").textContent.trim();
        if (dialog.querySelector(".overlay-body")?.textContent.trim()) throw Error("The Uninstall confirm repeats itself");
        if (dialog.textContent.includes(repeated)) throw Error("The confirm repeats the row's promise");
        if ([...dialog.querySelectorAll("button")].find(el => el.textContent === "Uninstall Oni Helper").dataset.variant !== "destructive")
          throw Error("Uninstall confirm is not destructive");
        if (dialog.getBoundingClientRect().width < 400) throw Error("Uninstall confirm is narrower than a settings dialog");
        dialog.querySelector('[aria-label="Close"]').click();
        await wait(80);
        const repair = [...document.querySelectorAll("button")].find(el => el.textContent === "Repair");
        repair.click();
        await wait(60);
        if (document.querySelector(".oni-shortcut h2").textContent.includes("unavailable")) throw Error("Repair failed");
        if (!document.querySelector('[aria-label="Connect Brave"]')) throw Error("Manual connection missing");
        // The approval step and the settings page repeat the composer's own words.
        const approval = [...document.querySelectorAll(".oni-browser")]
          .find(el => el.textContent.includes("approve installation"));
        if (!approval?.textContent.includes("Sends: your selected text · site name")) throw Error("Approval step is silent about the payload");
        const heading = document.getElementById("oni-default");
        if (!heading?.parentElement.textContent.includes("Sends: your question · your selected text · site name"))
          throw Error("Settings does not use the composer's words");
        if (![...document.querySelectorAll(".settings-subsection")].some(el => el.querySelector(".oni-keeps")))
          throw Error("Settings never says how long answers stay");
        if (!document.querySelector('[aria-label="Remove exclusion for online-bank.example"]')) throw Error("Excluded site has no remove button");
      });

      const sizes = [];
      for (const [width, height] of [[1080, 770], [690, 560], [480, 640], [1600, 900]]) {
        win.setContentSize(width, height);
        const bounds = await run(async () => {
          await wait(250);
          const harness = innerWidth === 1080 || innerWidth === 480 ? "OMP" : "Pi";
          const button = await getElement('[aria-label^="Model for ' + harness + ':"]');
          button.scrollIntoView({ block: "nearest" });
          button.focus();
          const modal = document.querySelector("[data-app-modal]");
          const nav = document.querySelector(".settings-navigation");
          const x = nav.getBoundingClientRect().x;
          const trigger = button.getBoundingClientRect();
          let maxShift = 0;
          const observe = () => {
            maxShift = Math.max(maxShift, Math.abs(nav.getBoundingClientRect().x - x));
            frame = requestAnimationFrame(observe);
          };
          let frame = requestAnimationFrame(observe);
          button.click();
          await getElement(".omp-popup-option:not(:disabled)");
          await wait(200);
          cancelAnimationFrame(frame);
          const box = modal.getBoundingClientRect();
          const popup = document.querySelector(".omp-model-popup");
          const menu = popup.getBoundingClientRect();
          return {
            width: innerWidth, maxShift, scroll: modal.scrollLeft,
            inside: menu.left >= box.left && menu.right <= box.right && menu.top >= box.top && menu.bottom <= box.bottom,
            clear: menu.bottom <= trigger.top || menu.top >= trigger.bottom,
            overflow: [...popup.querySelectorAll("div")].some(el => el.scrollWidth > el.clientWidth),
            focused: document.activeElement.matches('[aria-label="Search models"]')
          };
        });
        sizes.push(bounds);
        press("Escape");
        await run(() => getElement("body:not(:has(.omp-model-popup))"));
      }

      const rail = await run(async () => {
        (await getElement('[aria-label^="Model for OMP:"]')).click();
        await getElement('.harness-rail [aria-label="OMP"][aria-pressed="true"]');
        await getElement('.omp-popup-option[aria-current="true"]:not(:disabled)');
        const names = [...document.querySelectorAll(".harness-rail [aria-pressed]")].map(el => el.ariaLabel);
        document.querySelector('.harness-rail [aria-label="Pi"]').click();
        await getElement('.harness-rail [aria-label="Pi"][aria-pressed="true"]');
        await getElement(".omp-popup-option:not(:disabled)");
        (await getElement('[aria-label="Filter providers"]')).click();
        return names;
      });
      await run(async () => {
        await getElement('.choice-select-option');
        const provider = [...document.querySelectorAll(".choice-select-option")].find(el => el.innerText === "Anthropic");
        provider.click();
        await wait(200);
        (await getElement('[aria-label="Search models"]')).focus();
      });
      await win.webContents.insertText("sonnet");
      const providers = await run(async () => {
        await wait(280);
        await getElement(".omp-popup-option:not(:disabled)");
        return [...document.querySelectorAll(".omp-popup-option small")].map(el => el.textContent);
      });
      press("Down");
      press("Enter");
      const choice = await run(async () => {
        const selected = await getElement('.oni-choice[data-selected]:has([aria-label^="Model for Pi:"])');
        const button = await getElement('[aria-label^="Model for OMP:"][aria-expanded="false"]');
        await wait(200);
        return [selected.querySelector("strong").textContent, selected.querySelector("p").textContent, document.activeElement === button];
      });
      const visible = await run(async () => {
        await getElement("body:not(:has(.omp-model-popup))");
        (await getElement('[aria-label^="Model for Pi:"]')).click();
        const current = await getElement('.omp-popup-option[aria-current="true"]:not(:disabled)');
        await wait(200);
        const list = current.parentElement.getBoundingClientRect();
        const item = current.getBoundingClientRect();
        return item.top >= list.top && item.bottom <= list.bottom;
      });
      console.log(JSON.stringify({ sizes, rail, providers, choice, visible }));
      app.exit();
    }).catch(error => { console.error(error); app.exit(1); });
  `);
  const output = execFileSync("xvfb-run", ["-a", "-s", "-screen 0 1780x1080x24", electron, "--disable-gpu", "--ozone-platform=x11", join(home, "test.cjs")], {
    timeout: 25_000, env: { PATH: process.env.PATH, HOME: home, XDG_RUNTIME_DIR: home, MESA_SHADER_CACHE_DISABLE: "true" }, encoding: "utf8", stdio: "pipe",
  });
  const { sizes, rail, providers, choice, visible } = JSON.parse(output.trim());
  for (const { width, maxShift, scroll, inside, clear, overflow, focused } of sizes) {
    assert.equal(maxShift, 0, "Settings moved during opening at " + width);
    assert.equal(scroll, 0, "Settings scrolled horizontally at " + width);
    assert.ok(inside && clear, "Picker outside Settings or covering its trigger at " + width);
    assert.ok(!overflow && focused, "Picker overflowed or lost search focus at " + width);
  }
  assert.ok(visible, "Saved model below the fold should be visible on reopen");
  assert.deepEqual(rail, ["Pi", "OMP"]);
  assert.deepEqual(providers, ["Anthropic", "Anthropic"]);
  assert.deepEqual(choice, ["Pi", "Anthropic · claude-sonnet-4.5", true]);
});

// The first toggle-on: install shows progress, cannot run twice, and reports
// both a failure and a shortcut the installer could not add.
const installFixture = `
  import { createRoot } from "react-dom/client";
  import { GearIcon } from "@phosphor-icons/react";
  import { SettingsPage } from "./src/components/settings-page";
  import { TabsContent } from "./src/ui/tabs";
  import { TooltipProvider } from "./src/ui/tooltip";
  import { OniHelperSettings } from "./src/components/oni-helper-settings";
  import "./src/styles.css";
  import "./src/harness/harness-settings.css";
  const prefs = { enabled: true, browser: false, configured: true, harness: "ryoni", provider: "ember", model: "ember" };
  let state = { missing: true };
  window.__stale = true;
  window.__installs = 0;
  // What Ryoku's own read says the system browsers still hold, kept on the machine
  // across a re-opened page the way a policy file is.
  window.__left = [];
  let release;
  window.__release = () => release && release();
  window.ryoni = {
    currentEnvironment: () => null,
    oniHelper: async (action, patch) => {
      if (action === "preferences") return { ...state, needsUpdate: window.__stale };
      if (action === "exclusions") return { exclusions: { sites: [], apps: [] } };
      if (action === "system-status") return { left: window.__left.slice(), foreign: window.__foreign ?? [] };
      if (action === "kept-seen") window.__kept = window.__kept.filter(row => row.folder !== patch);
      if (action === "kept" || action === "kept-seen") return { kept: window.__kept ?? [] };
      if (action === "remove") {
        state = { missing: true };
        window.__left = ["firefox", "zen"];
        return { missing: true, left: ["firefox", "zen"],
          notice: "Oni Helper is off this account. Firefox still holds the Ryoku extension." };
      }
      if (action === "system-remove") {
        window.__left = window.__left.filter(id => id !== patch);
        return { notice: "Firefox no longer holds the Ryoku extension.", left: [] };
      }
      if (action === "install" || action === "start") {
        if (action === "install") window.__installs++;
        await new Promise(r => { release = r; });
        if (window.__installs === 1) return { error: "Oni Helper did not finish installing. Restart Ryoni and try again." };
        // Installed, but its service did not come up: the page must offer Start, not Install again.
        if (action === "install" && window.__installs === 2) return { error: "Oni Helper is installed but not running.", stopped: true };
        state = { preferences: prefs };
        return { preferences: prefs, notice: "Oni Helper did not add these shortcuts: SUPER + ALT + Space.", noticeRole: "attention" };
      }
      return {};
    }
  };
  const call = async () => ({ harnesses: [{ id: "ryoni", enabled: true, installed: true, models: [] }] });
  const section = { id: "oni-helper", label: "Oni Helper", description: "Ask about selected text.", icon: GearIcon };
  // Re-opening Settings is a fresh component over the same machine, so the leftover
  // rows have to come from the read and not from what a render remembered.
  window.__mount = () => {
    window.__root?.unmount();
    window.__root = createRoot(document.getElementById("root"));
    window.__root.render(<TooltipProvider>
      <SettingsPage title="Settings" selected={section.id} sections={[section]} change={() => {}} close={() => {}}>
        <TabsContent value={section.id} className="settings-fields"><OniHelperSettings call={call} navigate={() => {}} /></TabsContent>
      </SettingsPage>
    </TooltipProvider>);
  };
  window.__mount();
`;

test("install shows progress, runs once, and reports failures and skipped shortcuts", async t => {
  const home = await mkdtemp(join(tmpdir(), "oni-install-"));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const entry = join(import.meta.dirname, "oni-install-test-entry.tsx");
  await build({
    root: import.meta.dirname, logLevel: "error", define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "oni-install-test", resolveId: id => id === entry ? entry : null, load: id => id === entry ? installFixture : null }],
    build: { outDir: home, lib: { entry, name: "OniInstallTest", formats: ["iife"], fileName: () => "render.js", cssFileName: "render" } },
  });
  await writeFile(join(home, "index.html"), '<!doctype html><html class="dark"><meta charset="utf-8"><link rel="stylesheet" href="render.css"><div id="root"></div><script src="render.js"></script></html>');
  await writeFile(join(home, "test.cjs"), `
    const { app, BrowserWindow } = require("electron");
    app.whenReady().then(async () => {
      const win = new BrowserWindow({ width: 900, height: 700, show: true, webPreferences: { backgroundThrottling: false } });
      await win.loadFile(__dirname + "/index.html");
      const result = await win.webContents.executeJavaScript(\`(async () => {
        const wait = ms => new Promise(r => setTimeout(r, ms));
        const el = async sel => { for (let i = 0; i < 200; i++) { const e = document.querySelector(sel); if (e) return e; await wait(25); } throw Error("timeout " + sel); };
        const button = () => [...document.querySelectorAll(".oni-setup button")].find(b => /Install Oni Helper|Installing/.test(b.textContent));
        await el(".oni-setup");
        const firstPage = document.querySelector(".oni-setup").innerText;
        if (button().dataset.variant !== "default") throw Error("Install is not the primary button");
        button().click();
        await el(".oni-setup button[disabled]");
        const busyText = button().textContent;
        const spinner = !!document.querySelector(".oni-setup button svg.animate-spin");
        button().click();
        await wait(120);
        const calls = window.__installs;
        window.__release();
        const errorNote = await el(".oni-setup .oni-setup-note");
        if (errorNote.getAttribute("role") !== "alert" || errorNote.dataset.tone !== "error") throw Error("Install error needs the danger role");
        const errorText = errorNote.textContent;
        button().click();
        await el(".oni-setup button[disabled]");
        // This install moved something aside: told at once, in this and every later state of the page.
        window.__kept = [{ folder: "2026-12-26 14.05.11", path: "~/.local/share/oni-helper-kept/2026-12-26 14.05.11", files: ["shell.qml", "Answer.qml", "oni-helper"], more: 2 }];
        window.__release();
        const keptLine = (await el('[aria-label^="Dismiss the line"]')).closest(".settings-row").innerText;
        for (let i = 0; i < 80 && !/Start Oni Helper/.test(document.querySelector(".oni-setup")?.textContent ?? ""); i++) await wait(25);
        const stoppedPage = document.querySelector(".oni-setup")?.innerText ?? "";
        const startButton = [...document.querySelectorAll(".oni-setup button")].find(b => /Start Oni Helper/.test(b.textContent));
        if (!startButton) throw Error("A failed start left the page on Install: " + stoppedPage);
        if (document.querySelector(".oni-setup .oni-setup-note[data-tone=error]")) throw Error("Stopped is not an error to show in red");
        startButton.click();
        await el(".oni-setup button[disabled]");
        window.__release();
        await el("#oni-enabled");
        const notice = [...document.querySelectorAll('[role="status"]')].map(e => e.textContent).find(t => /did not add these shortcuts/.test(t)) || "";
        // With nothing excluded the group keeps the settings empty-row part, not a
        // bold row that reads like a setting.
        // Ryoni's copy is newer and the start update failed: the button is there.
        const update = [...document.querySelectorAll("button")].find(b => b.getAttribute("aria-label") === "Update Helper");
        if (!update) throw Error("A failed start update left no way to finish it");
        const staleRow = update.closest(".settings-row")?.textContent;
        const empty = await el(".settings-empty");
        const emptyStyle = getComputedStyle(empty);
        // Read the values now: the removal below replaces the node, and a live
        // style of a detached element answers with nothing.
        // Removal sits under a heading of its own, and the retention pair is said
        // once, outside the exclusions description.
        const removal = await el(".oni-removal");
        const removalHeading = removal.querySelector("h2")?.textContent;
        const removalInk = getComputedStyle(removal.querySelector("h2")).color;
        const otherInk = getComputedStyle(document.querySelector("#oni-exclusions")).color;
        const exclusionsBlock = [...document.querySelectorAll(".settings-subsection")]
          .find(el => el.querySelector("#oni-exclusions"));
        const exclusionsLine = exclusionsBlock?.querySelector(".settings-section-heading p")?.textContent || "";
        const keeps = [...document.querySelectorAll(".oni-keeps")].map(el => el.textContent);
        const emptyRow = { emptyText: empty.textContent, emptyRole: empty.getAttribute("role"),
          emptyInk: emptyStyle.color, emptyWeight: emptyStyle.fontWeight };
        // Every browser the uninstaller left behind is named, each with its verb.
        const removeButton = [...document.querySelectorAll("button")].find(b => b.getAttribute("aria-label") === "Uninstall Oni Helper");
        removeButton.click();
        const confirm = await el("[data-app-modal].settings-confirm-popup");
        [...confirm.querySelectorAll("button")].find(b => b.textContent === "Uninstall Oni Helper").click();
        await el('[aria-label="Take the Ryoku extension out of Firefox"]');
        const leftRows = [...document.querySelectorAll(".settings-row[data-tone=danger]")].map(r => r.textContent);
        // Re-opening the page is a fresh component: the rows have to come from the read.
        window.__mount();
        await wait(250);
        const again = { rows: [...document.querySelectorAll(".settings-row[data-tone=danger]")].map(r => r.textContent) };
        const take = await el('[aria-label="Take the Ryoku extension out of Firefox"]');
        take.click();
        for (let i = 0; i < 200 && document.querySelector('[aria-label="Take the Ryoku extension out of Firefox"]'); ++i) await wait(25);
        again.after = [...document.querySelectorAll(".settings-row[data-tone=danger]")].map(r => r.textContent);
        // A policy Ryoku did not write is a line with no button that prompts.
        window.__left = []; window.__foreign = [{ id: "zen", path: "/opt/zen/distribution/policies.json" }];
        window.__mount();
        await wait(250);
        const stray = { rows: [...document.querySelectorAll(".settings-row[data-tone=danger]")].map(r => r.textContent),
          button: !!document.querySelector('[aria-label="Take the Ryoku extension out of Zen"]') };
        const dismiss = await el('[aria-label^="Dismiss the line"]');
        dismiss.click();
        for (let i = 0; i < 80 && document.querySelector('[aria-label^="Dismiss the line"]'); i++) await wait(25);
        const kept = { line: keptLine, after: !!document.querySelector('[aria-label^="Dismiss the line"]') };
        return { kept, firstPage, busyText, spinner, calls, errorText, notice, staleRow, removalHeading, removalInk, otherInk, exclusionsLine, keeps, ...emptyRow, leftRows, again, stray };
      })()\`);
      console.log(JSON.stringify(result));
      app.exit();
    }).catch(error => { console.error(error); app.exit(1); });
  `);
  const output = execFileSync("xvfb-run", ["-a", "-s", "-screen 0 1280x900x24", electron, "--disable-gpu", "--ozone-platform=x11", join(home, "test.cjs")], {
    timeout: 25_000, env: { PATH: process.env.PATH, HOME: home, XDG_RUNTIME_DIR: home, MESA_SHADER_CACHE_DISABLE: "true" }, encoding: "utf8", stdio: "pipe",
  });
  const { kept, firstPage, busyText, spinner, calls, errorText, notice, staleRow, removalHeading, removalInk, otherInk, exclusionsLine, keeps,
    emptyText, emptyRole, emptyInk, emptyWeight, leftRows, again, stray } = JSON.parse(output.trim());
  assert.match(kept.line, /Oni Helper moved 5 files it did not recognise\s+shell\.qml, Answer\.qml, oni-helper and 2 more: now in ~\/\.local\/share\/oni-helper-kept\/2026-12-26 14\.05\.11\. Nothing was deleted\./);
  assert.equal(kept.after, false, "the line stayed after it was dismissed");
  // Before install the page says what the shortcut is, which browsers work and what Uninstall does.
  assert.match(firstPage, /Super \+ Alt \+ Space/, "the page does not name the shortcut");
  assert.match(firstPage, /Firefox.*Chromium|Chromium.*Firefox/s, "the page does not name the browsers");
  assert.match(firstPage, /Uninstall/, "the page does not say what Uninstall does");
  assert.match(busyText, /Installing/);
  assert.ok(spinner, "no spinner while installing");
  assert.equal(calls, 1, "install ran twice");
  assert.match(errorText, /^Oni Helper did not finish installing\. Restart Ryoni and try again\.$/);
  assert.match(notice, /did not add these shortcuts: SUPER \+ ALT \+ Space/);
  assert.match(staleRow ?? "", /Newer Oni Helper is ready/, "the row says what it offers");
  assert.equal(removalHeading, "Uninstall Oni Helper", "removal has no group of its own");
  assert.equal(removalInk, otherInk, "the removal heading reads like every other heading");
  assert.ok(!exclusionsLine.includes("Answers stay in memory"), "the exclusions line still carries the retention copy");
  assert.equal(keeps.length, 1, "the retention pair is said more than once");
  assert.equal(emptyText, "No exclusions.");
  assert.equal(emptyRole, "status");
  assert.equal(emptyWeight, "400", "an empty row is not a row label");
  assert.notEqual(emptyInk, "rgb(255, 255, 255)", "an empty row reads muted");
  // A leftover system policy is named browser by browser, and each row ends in a
  // control, not in a terminal command the owner has to type.
  assert.equal(leftRows.length, 2, "only one leftover browser was named");
  assert.ok(leftRows.some(line => line.includes("Firefox")), "Firefox is missing from the leftover rows");
  assert.ok(leftRows.some(line => line.includes("Zen")), "Zen is missing from the leftover rows");
  // Re-opening Settings reads Ryoku again: the rows are the machine's, not the last
  // notice's, and one browser answering does not drop the other.
  assert.match(again.rows.join(" "), /Firefox/, "the leftover row did not survive re-opening Settings");
  assert.match(again.rows.join(" "), /Zen/, "the other leftover was dropped by one browser answering");
  assert.deepEqual(again.after, [again.rows[1]], "a row stayed after the read said it was clear");
  assert.equal(stray.rows.length, 1);
  assert.match(stray.rows[0], /Zen.*Ryoku did not write.*policies\.json.*administrator/);
  assert.equal(stray.button, false, "a policy Ryoku cannot take back offered a password prompt");
});

const pollFixture = `
  import { createRoot } from "react-dom/client";
  import { GearIcon } from "@phosphor-icons/react";
  import { SettingsPage } from "./src/components/settings-page";
  import { TabsContent } from "./src/ui/tabs";
  import { TooltipProvider } from "./src/ui/tooltip";
  import { OniHelperSettings } from "./src/components/oni-helper-settings";
  import "./src/styles.css";
  import "./src/harness/harness-settings.css";
  const prefs = { enabled: true, browser: true, configured: true, harness: "ryoni", provider: "ember", model: "ember" };
  window.__reads = 0;
  window.__ready = false;
  window.__stopped = true;
  window.ryoni = {
    currentEnvironment: () => null,
    oniHelper: async action => {
      if (action === "preferences") return window.__stopped ? { error: "Oni Helper is installed but not running.", stopped: true } : { preferences: prefs };
      if (action === "start") return { error: "Oni Helper did not start. Press Start Oni Helper again, or restart Ryoni.", stopped: true };
      if (action === "exclusions") return { exclusions: { sites: [], apps: [] } };
      if (action === "integrations") { window.__reads++; return { shortcut: { keys: "SUPER + ALT + Space", ready: true, available: true },
        browsers: [{ id: "chromium", name: "Chromium", default: true, registered: true, installed: true,
          state: window.__ready ? "ready" : "awaiting-selection" }] }; }
      return {};
    }
  };
  const call = async () => ({ harnesses: [{ id: "ryoni", enabled: true, installed: true, models: [] }] });
  const section = { id: "oni-helper", label: "Oni Helper", description: "Ask about selected text.", icon: GearIcon };
  createRoot(document.getElementById("root")).render(<TooltipProvider>
    <SettingsPage title="Settings" selected={section.id} sections={[section]} change={() => {}} close={() => {}}>
      <TabsContent value={section.id} className="settings-fields"><OniHelperSettings call={call} navigate={() => {}} /></TabsContent>
    </SettingsPage>
  </TooltipProvider>);
`;

test("the page finds a started helper and a browser that connects, and says a start that failed", async t => {
  const home = await mkdtemp(join(tmpdir(), "oni-poll-"));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const entry = join(import.meta.dirname, "oni-poll-test-entry.tsx");
  await build({
    root: import.meta.dirname, logLevel: "error", define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "oni-poll-test", resolveId: id => id === entry ? entry : null, load: id => id === entry ? pollFixture : null }],
    build: { outDir: home, lib: { entry, name: "OniPollTest", formats: ["iife"], fileName: () => "render.js", cssFileName: "render" } },
  });
  await writeFile(join(home, "index.html"), '<!doctype html><html class="dark"><meta charset="utf-8"><link rel="stylesheet" href="render.css"><div id="root"></div><script src="render.js"></script></html>');
  await writeFile(join(home, "test.cjs"), `
    const { app, BrowserWindow } = require("electron");
    app.whenReady().then(async () => {
      const win = new BrowserWindow({ width: 900, height: 700, show: true, webPreferences: { backgroundThrottling: false } });
      await win.loadFile(__dirname + "/index.html");
      const result = await win.webContents.executeJavaScript(\`(async () => {
        const wait = ms => new Promise(r => setTimeout(r, ms));
        const el = async (sel, ms = 12000) => { for (let i = 0; i < ms / 25; i++) { const e = document.querySelector(sel); if (e) return e; await wait(25); } throw Error("timeout " + sel); };
        await el(".oni-setup");
        [...document.querySelectorAll(".oni-setup button")].find(b => /Start Oni Helper/.test(b.textContent)).click();
        const failure = (await el(".oni-setup .oni-setup-note[data-tone=error]")).textContent;
        // The service comes up later: the page finds it without a press.
        window.__stopped = false;
        await el("#oni-enabled");
        const rowText = async re => { for (let i = 0; i < 480; i++) { const t = document.querySelector(".oni-browser")?.textContent ?? ""; if (re.test(t)) return t; await wait(25); } return document.querySelector(".oni-browser")?.textContent ?? "none"; };
        const waiting = await rowText(/Waiting for a selection/);
        window.__ready = true;
        const ready = await rowText(/Ready\\\\./);
        const reads = window.__reads;
        await wait(7000);
        return { failure, waiting, ready, idle: window.__reads - reads };
      })()\`);
      console.log(JSON.stringify(result));
      app.exit();
    }).catch(error => { console.error(error); app.exit(1); });
  `);
  const output = execFileSync("xvfb-run", ["-a", "-s", "-screen 0 1280x900x24", electron, "--disable-gpu", "--ozone-platform=x11", join(home, "test.cjs")], {
    timeout: 60_000, env: { PATH: process.env.PATH, HOME: home, XDG_RUNTIME_DIR: home, MESA_SHADER_CACHE_DISABLE: "true" }, encoding: "utf8", stdio: "pipe",
  });
  const { failure, waiting, ready, idle } = JSON.parse(output.trim());
  assert.equal(failure, "Oni Helper did not start. Press Start Oni Helper again, or restart Ryoni.");
  assert.match(waiting, /Waiting for a selection/);
  assert.match(ready, /Ready\./, "the row stayed on Waiting after the browser connected");
  assert.equal(idle, 0, "a ready page kept reading");
});
