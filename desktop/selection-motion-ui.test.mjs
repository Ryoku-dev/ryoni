// Run with node --test selection-motion-ui.test.mjs in an isolated virtual display.
// The moving selection marker: never taller than the row it marks, never over a word it is not marking.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import electron from "electron";
import { build } from "vite";

const fixture = `
  import { useState } from "react";
  import { createRoot } from "react-dom/client";
  import { ActivityRail } from "./src/components/sidebar";
  import { AppSettings } from "./src/components/app-settings";
  import { TooltipProvider } from "./src/ui/tooltip";
  import "./src/styles.css";
  const call = async () => ({});
  const workspace = { preferences: { sharedModel: { harness: "ryoni", provider: "pool", model: "auto" } }, bots: [], theme: "dark", hiddenOmpProjects: [] };
  function Harness() {
    const [activity, setActivity] = useState("chats");
    return <TooltipProvider delay={0}>
      <ActivityRail activity={activity} waiting={0} onSelect={setActivity} onSettings={() => {}} openDoctor={() => {}} />
      <AppSettings workspace={workspace} call={call} close={() => {}} welcome={() => {}} credentialsChanged={() => {}}
        change={() => workspace} initialSection="models" />
    </TooltipProvider>;
  }
  createRoot(document.getElementById("root")).render(<Harness />);
`;

// The marker's own box against the row it marks, sampled every frame of the travel.
const watch = String.raw`
  async (click, ms) => {
    const box = el => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height, width: r.width }; };
    const read = () => {
      const track = document.querySelector(window.__track);
      const marker = track.querySelector(".selection-marker");
      const row = track.querySelector(window.__row);
      if (!row || marker.hidden) return null;
      return { marker: box(marker), row: box(row), track: box(track),
        words: [...track.querySelectorAll(window.__words)].map(node => box(node)) };
    };
    const seen = [];
    click();
    const until = performance.now() + ms;
    while (performance.now() < until) {
      const now = read();
      if (now) seen.push(now);
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    return { seen, hidden: document.querySelector(window.__track + " .selection-marker").hidden,
      travel: document.querySelector(window.__track).hasAttribute("data-travel") };
  }
`;

test("the moving selection stays inside the row it marks", async t => {
  const home = await mkdtemp(join(tmpdir(), "selection-motion-"));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const entry = join(import.meta.dirname, "selection-motion-test-entry.tsx");
  await build({
    root: import.meta.dirname, logLevel: "error", define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "selection-motion-test", resolveId: id => id === entry ? entry : null, load: id => id === entry ? fixture : null }],
    build: { outDir: home, lib: { entry, name: "SelectionTest", formats: ["iife"], fileName: () => "render.js", cssFileName: "render" } },
  });
  await writeFile(join(home, "index.html"), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="render.css"><div id="root"></div><script src="render.js"></script>');
  await writeFile(join(home, "test.cjs"), `
    const { app, BrowserWindow } = require("electron");
    const { setTimeout: wait } = require("node:timers/promises");
    const { mkdirSync, writeFileSync } = require("node:fs");
    const capture = ${JSON.stringify(process.env.RYONI_CAPTURE ?? "")};
    const watch = ${JSON.stringify(watch)};
    app.whenReady().then(async () => {
      const win = new BrowserWindow({ width: 1200, height: 1000, webPreferences: { backgroundThrottling: false } });
      const web = win.webContents;
      const read = (fn, ...args) => web.executeJavaScript("(" + fn.toString() + ")(" + args.map(a => JSON.stringify(a)).join(",") + ")");
      await win.loadFile(__dirname + "/index.html");
      await wait(400);
      const run = (track, row, words, selector, label, mousedown) => web.executeJavaScript(
        \`window.__track=\${JSON.stringify(track)};window.__row=\${JSON.stringify(row)};window.__words=\${JSON.stringify(words)};\` +
        "(" + watch + ")(() => { const el = document.querySelector(" + JSON.stringify(selector) + ");" +
        (mousedown ? "el.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));" : "el.click();") + " }, " + label + ")");
      // The rail: Chats -> Inbox is a neighbour step, Chats -> Schedule jumps over two rows.
      const rail = await run(".activity-sections", ".rail-action[aria-current=page]", ".rail-action span", '.rail-action[aria-label="Inbox"]', 700);
      await read(() => document.querySelector('.rail-action[aria-label="Chats"]').click());
      await wait(500);
      const far = await run(".activity-sections", ".rail-action[aria-current=page]", ".rail-action span", '.rail-action[aria-label="Schedule"]', 700);
      // The Settings nav: Models -> Oni Helper crosses the group heading above it.
      const nav = await run(".settings-navigation-list", '[data-slot=tabs-trigger][data-state=active]', ".settings-navigation-group",
        '.settings-navigation-list [aria-label="Oni Helper"]', 700, true);
      if (capture) {
        mkdirSync(capture, { recursive: true });
        for (const [name, selector] of [["inbox", '.rail-action[aria-label="Inbox"]'], ["bots", '.rail-action[aria-label="Bots"]']]) {
          await read(row => document.querySelector(row).click(), selector);
          await wait(95);
          writeFileSync(capture + "/marker-rail-" + name + ".png", (await web.capturePage()).toPNG());
          await wait(400);
        }
        await read(() => document.querySelector('.settings-navigation-list [aria-label="Voice"]').dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true })));
        await wait(95);
        writeFileSync(capture + "/marker-nav-voice.png", (await web.capturePage()).toPNG());
        await wait(400);
      }
      // A layout change mid-travel must not leave the marker painted on the old measure.
      await read(() => document.querySelector('.settings-navigation-list [aria-label="Browser and computer"]').dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true })));
      await wait(40);
      win.setContentSize(1200, 1010);
      await wait(100);
      const resized = await read(() => {
        const track = document.querySelector(".settings-navigation-list");
        return { hidden: track.querySelector(".selection-marker").hidden, travel: track.hasAttribute("data-travel"),
          row: track.querySelector('[data-slot=tabs-trigger][data-state=active]').getBoundingClientRect().height };
      });
      console.log(JSON.stringify({ rail, far, nav, resized }));
      app.exit();
    }).catch(error => { console.error(error); app.exit(1); });
  `);
  const output = execFileSync("xvfb-run", ["-a", "-s", "-screen 0 1280x1024x24", electron, "--disable-gpu", "--ozone-platform=x11", join(home, "test.cjs")], {
    timeout: 90_000, env: { PATH: process.env.PATH, HOME: home, XDG_RUNTIME_DIR: home, MESA_SHADER_CACHE_DISABLE: "true" }, encoding: "utf8", stdio: "pipe",
  });
  const { rail, far, nav, resized } = JSON.parse(output.trim().split("\n").at(-1));
  assert.equal(resized.row, 34, "the taller nav rows arrived with the resize");
  const overlap = (a, b) => a.top < b.bottom - 1 && b.top < a.bottom - 1 && a.left < b.right - 1 && b.left < a.right - 1;

  for (const [name, run] of [["rail", rail], ["far rail", far], ["settings nav", nav]]) {
    assert.ok(run.seen.length > 2, `${name}: the marker was never on screen`);
    for (const frame of run.seen) {
      assert.ok(frame.marker.height <= frame.row.height + .5,
        `${name}: the marker painted ${frame.marker.height.toFixed(1)}px over a ${frame.row.height.toFixed(1)}px row`);
      assert.ok(frame.marker.top >= frame.track.top - .5 && frame.marker.bottom <= frame.track.bottom + .5, `${name}: the marker left the list`);
    }
    assert.equal(run.hidden, true, `${name}: the marker is still painted after the travel`);
    assert.equal(run.travel, false, `${name}: the row kept its selection paint to itself`);
  }
  // A neighbour step may pass over the row it is leaving; a jump over others may not hide their words.
  for (const frame of far.seen) assert.ok(!frame.words.some(word => overlap(frame.marker, word) && word.top > frame.row.bottom + 1
    || overlap(frame.marker, word) && word.bottom < frame.row.top - 1), "the rail marker covered a label it is not marking");
  for (const frame of nav.seen) assert.ok(!frame.words.some(word => overlap(frame.marker, word)), "the nav marker covered the group heading");

  assert.deepEqual({ hidden: resized.hidden, travel: resized.travel }, { hidden: true, travel: false }, "a resize mid-travel ends the travel on the stale measure");
});
