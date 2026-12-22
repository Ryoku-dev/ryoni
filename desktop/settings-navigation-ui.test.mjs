// Run with node --test settings-navigation-ui.test.mjs in an isolated virtual display.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import electron from "electron";
import { build } from "vite";

const fixture = `
  import { createRoot } from "react-dom/client";
  import { AppSettings } from "./src/components/app-settings";
  import { TooltipProvider } from "./src/ui/tooltip";
  import "./src/styles.css";
  // loadFile encodes the query, so a deep link like "general#privacy-keys" arrives escaped.
  const [section, mode] = decodeURIComponent(location.search.slice(1)).split("&");
  // "fail" answers the shared notes read with an error, the way a restarting engine does.
  const deletedAt = Date.now();
  let trash = [
    { id: "garden", title: "New conversation", draftPreview: "Plan the beds", cwd: "/workspace/garden", deletedAt, own: true },
    { id: "notes", title: "\ue000 Old notes", cwd: "/workspace/garden", deletedAt, own: false },
    { id: "recovery", title: "Recover this chat", cwd: "/workspace/garden", deletedAt, own: true, attention: true,
      canPurge: true, attentionReason: "A newer file now sits where this chat was. Restoring would replace it." },
  ];
  window.trashActions = [];
  const call = async request => {
    if (mode === "fail" && request.op === "shared-memory") throw new Error("down");
    if (request.op === "omp-chat-trash") return { ompTrash: trash };
    if (request.op === "omp-chat-show-trash") { window.trashActions.push(request); return {}; }
    if (request.op === "omp-chat-purge") {
      window.trashActions.push(request);
      return new Promise(resolve => { window.finishPurge = success => {
        if (success) trash = trash.filter(row => row.id !== request.chatId);
        resolve(success ? {} : { ompTrashError: "The trash entry was kept." });
      }; });
    }
    if (request.op === "omp-chat-restore") {
      window.trashActions.push(request);
      const ompRestored = trash.filter(row => request.chatIds.includes(row.id));
      trash = trash.filter(row => !request.chatIds.includes(row.id));
      return { ompRestored };
    }
    return new Promise(() => {});
  };
  createRoot(document.getElementById("root")).render(<TooltipProvider delay={0}>
    <AppSettings workspace={{preferences: { sharedModel: { harness: "ryoni", provider: "pool", model: "auto" } }, bots: [], theme: "dark", hiddenOmpProjects: ["/workspace/garden"]}} call={call} close={() => {}} project="/tmp/ryoni-notes" initialSection={section || undefined} />
  </TooltipProvider>);
`;

test("Settings keeps navigation light and opens search results and legacy links", async t => {
  const home = await mkdtemp(join(tmpdir(), "settings-nav-"));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const entry = join(import.meta.dirname, "settings-nav-test-entry.tsx");
  await build({
    root: import.meta.dirname, logLevel: "error", define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "settings-nav-test", resolveId: id => id === entry ? entry : null, load: id => id === entry ? fixture : null }],
    build: { outDir: home, lib: { entry, name: "SettingsTest", formats: ["iife"], fileName: () => "render.js", cssFileName: "render" } },
  });
  const capture = process.env.RYONI_CAPTURE;
  if (capture) await mkdir(capture, { recursive: true });
  await writeFile(join(home, "index.html"), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="render.css"><div id="root"></div><script src="render.js"></script>');
  await writeFile(join(home, "test.cjs"), `
    const { app, BrowserWindow } = require("electron");
    const { setTimeout: wait } = require("node:timers/promises");
    const { writeFileSync } = require("node:fs");
    const capture = ${JSON.stringify(capture ?? "")};
    app.whenReady().then(async () => {
      const win = new BrowserWindow({ width: 1200, height: 820, webPreferences: { backgroundThrottling: false } });
      const web = win.webContents;
      const read = fn => web.executeJavaScript("(" + fn.toString() + ")()");
      await win.loadFile(__dirname + "/index.html");
      const samples = [];
      for (const width of [1200, 640, 1200]) {
        web.sendInputEvent({ type: "mouseMove", x: 1, y: 1 });
        win.setContentSize(width, 820);
        await wait(300);
        if (width < 900) {
          // The icon rail is gone: the pages sit in one labelled select.
          samples.push(await read(() => ({ tabsHidden: !document.querySelector('[role="tab"][aria-label="Voice"]').getClientRects().length,
            select: document.querySelector('[aria-label="Settings page"]').getClientRects().length > 0 })));
          continue;
        }
        const point = await read(() => {
          const tab = document.querySelector('[role="tab"][aria-label="Voice"]');
          const rect = tab.getBoundingClientRect();
          return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
        });
        web.sendInputEvent({ type: "mouseMove", ...point });
        await wait(250);
        samples.push(await read(() => {
          const tab = document.querySelector('[role="tab"][aria-label="Voice"]');
          return {
            hovered: tab.matches(":hover"),
            label: tab.querySelector("span").getClientRects().length > 0,
            tooltip: document.querySelector('[role="tooltip"]')?.textContent ?? null,
            backdrop: getComputedStyle(document.querySelector(".settings-modal-backdrop")).backdropFilter
          };
        }));
      }
      await read(() => document.querySelector('input[aria-label="Search settings"]').focus());
      web.insertText("archive");
      await wait(100);
      const result = await read(() => document.querySelector('.settings-search-results [data-found]')?.textContent);
      web.sendInputEvent({ type: "keyDown", keyCode: "Enter" });
      await wait(150);
      const row = await read(() => {
        const el = document.querySelector('[data-setting="settle-chats"].settings-search-target-pulse');
        if (!el) return null;
        const box = el.getBoundingClientRect();
        const page = el.closest('.settings-page-scroll').getBoundingClientRect();
        const [description, control] = [el.firstElementChild, el.querySelector('[role=combobox]')].map(item => item.getBoundingClientRect());
        return { visible: box.top >= page.top && box.bottom <= page.bottom, title: document.querySelector('h1')?.textContent,
          grid: getComputedStyle(el).display, rightAligned: control.left >= description.right && Math.abs(control.right - box.right) < 20,
          contentWidth: control.width >= 160 && control.width < 220 };
      });
      await read(() => document.querySelector('[aria-label="Models"]').dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true })));
      await wait(400);
      const loading = await read(() => {
        const skeleton = document.querySelector('.settings-page-content .settings-skeleton');
        return skeleton && { label: skeleton.textContent.trim(), bars: skeleton.querySelectorAll('i').length,
          animations: skeleton.getAnimations({ subtree: true }).length };
      });
      const links = {};
      for (const id of ['pool', 'providers', 'harnesses', 'browser', 'vault', 'prowl', 'environments', 'credentials', 'omp', 'omp-memory', 'usage']) {
        await win.loadFile(__dirname + '/index.html', { search: id });
        await wait(250);
        links[id] = await read(() => {
          const section = document.querySelector('.settings-navigation [aria-selected=true]')?.ariaLabel;
          const subpage = document.querySelector('[aria-label="OMP pages"] [aria-selected=true]')?.textContent;
          return subpage ? section + ' / ' + subpage : section;
        });
      }
      // Opening OMP from the sidebar or the search keeps the sub-tab the owner left.
      await win.loadFile(__dirname + '/index.html');
      await wait(250);
      await read(() => document.querySelector('.settings-navigation [aria-label="OMP"]')
        ?.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true })));
      await wait(300);
      const first = await read(() => document.querySelector('[aria-label="OMP pages"] [aria-selected=true]')?.textContent);
      await read(() => [...document.querySelectorAll('[aria-label="OMP pages"] button')].find(b => b.textContent === 'Memory')
        ?.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true })));
      await wait(300);
      await read(() => document.querySelector('input[aria-label="Search settings"]').focus());
      web.insertText('accounts');
      await wait(150);
      web.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
      await wait(300);
      // first is the sub-tab the sidebar left behind, read on this side.
      const omp = { first, ...await read(() => ({
        section: document.querySelector('.settings-navigation [aria-selected=true]')?.ariaLabel,
        tab: document.querySelector('[aria-label="OMP pages"] [aria-selected=true]')?.textContent })) };
      // A row that sits in another sub-view of its own page still gets found.
      await win.loadFile(__dirname + '/index.html', { search: 'browser-computer' });
      await wait(250);
      await read(() => [...document.querySelectorAll('.browser-settings-nav button')].find(b => b.textContent.includes('Search and fetch'))?.click());
      await wait(200);
      const away = await read(() => !!document.querySelector('[data-setting="browser-viewport"]'));
      await read(() => document.querySelector('input[aria-label="Search settings"]').focus());
      web.insertText('viewport');
      await wait(150);
      web.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
      await wait(400);
      const viewport = { away, found: await read(() => !!document.querySelector('[data-setting="browser-viewport"].settings-search-target-pulse')) };
      // A jump up from the bottom of a long page leaves the row's own section title in sight.
      await win.loadFile(__dirname + '/index.html', { search: 'general' });
      await wait(300);
      await read(() => { const pane = document.querySelector('.settings-page-scroll'); pane.scrollTop = pane.scrollHeight; });
      await read(() => document.querySelector('input[aria-label="Search settings"]').focus());
      web.insertText('privacy');
      await wait(150);
      web.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
      await wait(400);
      const jumped = await read(() => {
        const pane = document.querySelector('.settings-page-scroll'), page = pane.getBoundingClientRect();
        const row = document.querySelector('.settings-search-target-pulse, [data-setting="privacy-access"]');
        const headings = [...pane.querySelectorAll('.settings-subtitle')].filter(h => row && h.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING);
        const heading = headings.at(-1), box = row?.getBoundingClientRect();
        return { row: !!row, scrolled: pane.scrollTop, inView: !!box && box.top >= page.top && box.bottom <= page.bottom,
          headingTop: heading ? Math.round(heading.getBoundingClientRect().top - page.top) : null };
      });
      // The access chip's link opens General and lands on the row that answers it.
      await win.loadFile(__dirname + '/index.html', { search: 'general#privacy-access' });
      await wait(300);
      const privacy = await read(() => {
        const el = document.querySelector('[data-setting="privacy-access"]');
        if (!el) return null;
        // The exact paths, modes and variables sit behind Details on their own row.
        document.querySelectorAll('.settings-fold summary').forEach(row => { row.parentElement.open = true; });
        const box = el.getBoundingClientRect(), page = el.closest('.settings-page-scroll').getBoundingClientRect();
        return { section: document.querySelector('.settings-navigation [aria-selected=true]')?.ariaLabel,
          inView: box.top >= page.top && box.bottom <= page.bottom,
          headingShown: (heading => !!heading && heading.getBoundingClientRect().top >= page.top)([...el.closest('.settings-page-content').querySelectorAll('.settings-subtitle')].filter(h => h.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING).at(-1)), pulsed: el.classList.contains('settings-search-target-pulse'),
          rows: [...document.querySelectorAll('[data-setting^="privacy-"]')].length, folds: document.querySelectorAll('.settings-fold').length,
          plain: [...document.querySelectorAll('[data-setting="privacy-network"] small, [data-setting="privacy-keys"] small')].map(row => row.textContent),
          text: el.closest('.settings-page-content').innerText };
      });
      // Activating a focused search result leaves focus inside the page.
      await win.loadFile(__dirname + '/index.html');
      await wait(250);
      await read(() => document.querySelector('input[aria-label="Search settings"]').focus());
      web.insertText('wrap');
      await wait(150);
      const pressed = await read(() => {
        const row = [...document.querySelectorAll('.settings-search-results button')].find(b => b.textContent.includes('Wrap code lines'));
        row?.focus();
        row?.click();
        return !!row;
      });
      await wait(250);
      const focused = { pressed, ...await read(() => ({
        inPage: !!document.activeElement?.closest?.('.settings-page-scroll'),
        pulsed: !!document.querySelector('[data-setting="wrap-code"].settings-search-target-pulse'),
      })) };
      // Notes that failed to read stay an error the owner can act on, not a loader.
      await win.loadFile(__dirname + '/index.html', { search: 'memory&fail' });
      await wait(300);
      const failed = await read(() => document.querySelector('.shared-notes [role=alert]')?.textContent ?? null);
      await read(() => [...document.querySelectorAll('.shared-notes-scope button')].at(-1)?.click());
      await wait(350);
      const notes = { failed, ...await read(() => ({
        alert: document.querySelector('.shared-notes [role=alert]')?.textContent ?? null,
        skeleton: !!document.querySelector('.settings-page-content .settings-skeleton'),
      })) };
      await win.loadFile(__dirname + '/index.html', { search: 'chat' });
      await wait(300);
      await read(() => document.querySelector('[data-setting="recently-deleted"] button').click());
      await wait(200);
      const trash = await read(() => document.querySelector('.omp-trash').innerText);
      await read(() => [...document.querySelectorAll('.omp-trash button')].find(b => b.textContent === 'Delete now').click());
      await wait(150);
      const prompt = await read(() => ({ text: document.querySelector('[role=alertdialog]')?.innerText,
        actions: window.trashActions.length, focus: document.activeElement?.innerText,
        onTop: !!document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest('[role=alertdialog]') }));
      const pending = prompt.actions === 0 && await read(() => {
        const dialog = [...document.querySelectorAll('[role=dialog], [role=alertdialog]')].at(-1);
        const button = dialog.querySelector('[data-variant="destructive"]');
        if (!button) return false;
        button.click();
        return true;
      });
      await wait(170);
      const disabled = pending && await read(() => [...document.querySelectorAll('.overlay-footer [data-variant="destructive"]')].at(-1)?.disabled);
      await read(() => window.finishPurge?.());
      await wait(170);
      const failedPurge = await read(() => document.querySelector('.overlay-content [role=alert]')?.innerText);
      await read(() => [...document.querySelectorAll('.overlay-footer button')].find(b => b.textContent === 'Cancel')?.click());
      await wait(120);
      const cancelledFocus = await read(() => [document.activeElement?.innerText, document.activeElement?.closest('li')?.innerText]);
      await read(() => [...document.querySelectorAll('.omp-trash button')].find(b => b.textContent === 'Show files')?.click());
      const shown = await read(() => window.trashActions.find(request => request.op === 'omp-chat-show-trash')?.chatId);
      const restoreVariants = await read(() => [...document.querySelectorAll('.omp-trash .row-actions button')].filter(b => b.textContent === 'Restore').map(b => b.dataset.variant));
      const deleteVariants = await read(() => [...document.querySelectorAll('.omp-trash .row-actions button')].filter(b => b.textContent === 'Delete now' || b.textContent === 'Remove').map(b => b.dataset.variant));
      const subtitles = await read(() => [...document.querySelectorAll('.settings-subtitle')].map(h => h.textContent));
      const multi = await read(() => {
        const boxes = [...document.querySelectorAll('.omp-trash input[type=checkbox]')];
        boxes.slice(0, 2).forEach(box => box.click());
        return !!boxes.length;
      });
      if (multi) {
        await read(() => [...document.querySelectorAll('.overlay-content button')].find(b => b.textContent === 'Restore selected').click());
        await wait(200);
      }
      const trashAfter = await read(() => ({ text: document.querySelector('.omp-trash')?.innerText,
        restored: window.trashActions.find(request => request.op === 'omp-chat-restore')?.chatIds,
        status: document.querySelector('.omp-trash-status')?.textContent }));
      await read(() => [...document.querySelectorAll('.omp-trash button')].find(b => b.textContent === 'Delete now')?.click());
      await wait(150);
      await read(() => document.querySelector('[role=alertdialog] [data-variant=destructive]')?.click());
      await wait(100);
      await read(() => window.finishPurge?.(true));
      await wait(200);
      const purged = await read(() => ({ focus: document.activeElement?.className, status: document.querySelector('.omp-trash-status')?.textContent }));
      if (capture) {
        win.setContentSize(1440, 900);
        for (const [name, palette] of Object.entries({ "ryoku-dark": [true, "#161514", "#ce5e32"], "wallpaper-light": [false, "#f9f9ff", "#415f91"] })) {
          await win.loadFile(__dirname + '/index.html', { search: 'chat' });
          await web.executeJavaScript('window.palette=' + JSON.stringify(palette));
          await read(() => {
            const root = document.documentElement, [dark, surface, accent] = window.palette;
            root.dataset.ryokuColours = "";
            root.classList.toggle("dark", dark);
            root.style.setProperty("--ryoku-surface", surface);
            root.style.setProperty("--ryoku-accent", accent);
            document.querySelector('[data-setting="recently-deleted"] button').click();
          });
          await wait(400);
          if (!await read(() => document.querySelector('.omp-trash')?.innerText.includes('Needs attention'))) throw Error('Attention row is missing');
          writeFileSync(capture + '/attention-' + name + '.png', (await web.capturePage()).toPNG());
          await read(() => [...[...document.querySelectorAll('.omp-trash li')].at(-1).querySelectorAll('.row-actions button')].find(b => b.textContent === 'Delete now' || b.textContent === 'Remove').click());
          await wait(350);
          if (!await read(() => document.querySelector('[role=alertdialog]')?.innerText.includes('Recover this chat'))) throw Error('Purge confirm is missing');
          writeFileSync(capture + '/purge-confirm-' + name + '.png', (await web.capturePage()).toPNG());
        }
      }
      console.log(JSON.stringify({ jumped, samples, result, row, loading, links, omp, viewport, privacy, focused, notes, trash, prompt, disabled, failedPurge, trashAfter, cancelledFocus, shown, purged, restoreVariants, deleteVariants, subtitles }));
      app.exit();
    }).catch(error => { console.error(error); app.exit(1); });
  `);
  const output = execFileSync("xvfb-run", ["-a", "-s", "-screen 0 1440x1024x24", electron, "--disable-gpu", "--ozone-platform=x11", join(home, "test.cjs")], {
    timeout: 45_000, env: { PATH: process.env.PATH, HOME: home, XDG_RUNTIME_DIR: home, MESA_SHADER_CACHE_DISABLE: "true" }, encoding: "utf8", stdio: "pipe",
  });
  // Assert the cost drivers directly. Wall-clock frame timings vary with machine load.
  const wide = { hovered: true, label: true, tooltip: null, backdrop: "none" };
  const { jumped, samples, result, row, loading, links, omp, viewport, privacy, focused, notes, trash, prompt, disabled, failedPurge, trashAfter,
    cancelledFocus, shown, purged, restoreVariants, deleteVariants, subtitles } = JSON.parse(output.trim());
  assert.deepEqual(samples, [wide, { tabsHidden: true, select: true }, wide]);
  assert.ok(restoreVariants.length > 1 && restoreVariants.every(variant => variant === "outline"), "a list of chats shows no column of solid Restore buttons: " + restoreVariants);
  assert.ok(deleteVariants.length && deleteVariants.every(variant => variant === "ghost-muted"), "Delete now is plain: " + deleteVariants);
  assert.ok(subtitles.includes("Chat history") && !subtitles.includes("Project history"), "the chat settings heading reads Chat history: " + subtitles);
  assert.equal(result, "Settle inactive chats");
  assert.deepEqual(row, { visible: true, title: "Chat", grid: "grid", rightAligned: true, contentWidth: true });
  assert.deepEqual(loading, { label: "Loading settings", bars: 6, animations: 0 });
  assert.deepEqual(links, { pool: "Models", providers: "Models", harnesses: "Other agents", browser: "Browser and computer",
    vault: "Secrets", prowl: "Code search", environments: "Remote machines", credentials: "OMP / Accounts",
    omp: "OMP / Settings", "omp-memory": "OMP / Memory", usage: "Usage" });
  // The legacy links above pick their OMP page; a normal visit keeps the last one.
  assert.deepEqual(omp, { first: "Accounts", section: "OMP", tab: "Memory" });
  assert.deepEqual(viewport, { away: false, found: true });
  assert.equal(privacy.section, "General", "the access chip opens General");
  assert.equal(privacy.inView, true, "and lands on the row that answers it");
  assert.equal(jumped.row, true, JSON.stringify(jumped));
  assert.ok(jumped.headingTop !== null && jumped.headingTop >= 0, "the section title is not scrolled under the page bar: " + JSON.stringify(jumped));
  assert.equal(privacy.headingShown, true, "the section title above the row stays below the page bar");
  assert.equal(privacy.pulsed, true, "marked, so the owner sees where they landed");
  assert.equal(privacy.rows, 3, "three rows a search can point at");
  assert.equal(privacy.folds, 2, "the storage row and the egress row each keep their detail behind Details");
  assert.deepEqual(privacy.plain, [
    "Saved only on this computer, never in the cloud.",
    "Ryoni sends your chat, and what the agent read, to the model providers it answers with. Web searches and update checks go out too; voice and connectors only once you turn them on.",
  ], "one plain sentence on each row");
  assert.match(privacy.text, /Keys folder/);
  assert.match(privacy.text, /Ryoni keeps them as plain files in one folder on this computer/);
  assert.match(privacy.text, /~\/\.local\/state\/ryoku\/ryoni-engine\/harness\/ryoni/);
  assert.match(privacy.text, /Files 600; a folder Ryoni makes is 700/);
  assert.match(privacy.text, /Update checks to GitHub/, "the egress row names the update check, not only the model and search");
  assert.match(privacy.text, /Read-only cannot change files/);
  assert.match(privacy.text, /Plain files, not an OS keyring/, "the keyring fact moved behind Details, not away");
  assert.match(privacy.text, /Desktop and screen changes/);
  assert.match(privacy.text, /DuckDuckGo, then Exa/);
  // Notes that failed to read stay an error the owner can act on, not a loader.
  assert.deepEqual(focused, { pressed: true, inPage: true, pulsed: true });
  assert.deepEqual(notes, { failed: "Could not read the shared notes.",
    alert: "Could not read the shared notes.", skeleton: false });
  assert.equal(prompt.actions, 0, "Delete now asks before contacting the engine");
  assert.match(prompt.text, /Delete “Plan the beds” for good\?\s+This cannot be undone\./);
  assert.equal(prompt.focus, "Cancel");
  assert.equal(prompt.onTop, true, "the permanent-delete prompt is painted above Recently deleted");
  assert.ok(disabled, "the pending confirmation cannot submit twice");
  assert.equal(failedPurge, "The trash entry was kept.");
  assert.match(trash, /Plan the beds/);
  assert.match(trash, /Old notes/);
  assert.match(trash, /Needs attention/);
  assert.doesNotMatch(trash, /\ue000/);
  assert.deepEqual(trashAfter.restored, ["garden", "notes"]);
  assert.match(trashAfter.text, /Recover this chat/);
  assert.match(trash, /Restoring would replace it/);
  assert.equal(shown, "recovery");
  assert.equal(cancelledFocus[0], "Delete now");
  assert.match(cancelledFocus[1], /Plan the beds/);
  assert.match(trashAfter.status, /hidden project/);
  assert.deepEqual(purged, { focus: "omp-trash-status", status: "Deleted “Recover this chat” for good." });
});
