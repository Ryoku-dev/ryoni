// Run with node --test rail-hover-ui.test.mjs in an isolated virtual display.
// The chosen rail item keeps its fill under the pointer. A hover layer once replaced it, which left
// black ink on nothing: the Inbox then showed only its count badge.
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
  import { ActivityRail } from "./src/components/sidebar";
  import { TooltipProvider } from "./src/ui/tooltip";
  import "./src/styles.css";
  const root = document.documentElement;
  // Loud values, so a fill that goes missing cannot pass for the page behind it.
  root.style.setProperty("--selection", "rgb(206, 94, 50)");
  root.style.setProperty("--ink", "rgb(0, 0, 0)");
  root.style.setProperty("--state-hover", "rgba(255, 255, 255, 0.1)");
  createRoot(document.getElementById("root")).render(<TooltipProvider delay={0}>
    <ActivityRail activity="inbox" waiting={2} onSelect={() => {}} onSettings={() => {}} openDoctor={() => {}} />
  </TooltipProvider>);
`;

test("the chosen rail item stays filled while the pointer is on it", async t => {
  const home = await mkdtemp(join(tmpdir(), "rail-hover-"));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const entry = join(import.meta.dirname, "rail-hover-test-entry.tsx");
  await build({
    root: import.meta.dirname, logLevel: "error", define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "rail-hover-test", resolveId: id => id === entry ? entry : null, load: id => id === entry ? fixture : null }],
    build: { outDir: home, lib: { entry, name: "RailTest", formats: ["iife"], fileName: () => "render.js", cssFileName: "render" } },
  });
  await writeFile(join(home, "index.html"), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="render.css"><div id="root"></div><script src="render.js"></script>');
  await writeFile(join(home, "test.cjs"), `
    const { app, BrowserWindow } = require("electron");
    const { setTimeout: wait } = require("node:timers/promises");
    app.whenReady().then(async () => {
      const win = new BrowserWindow({ width: 600, height: 700, webPreferences: { backgroundThrottling: false } });
      const web = win.webContents;
      const read = fn => web.executeJavaScript("(" + fn.toString() + ")()");
      await win.loadFile(__dirname + "/index.html");
      await wait(400);
      const point = await read(() => {
        const box = document.querySelector('.rail-action[aria-current=page]').getBoundingClientRect();
        return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) };
      });
      const state = () => read(() => {
        const row = document.querySelector('.rail-action[aria-current=page]');
        return { hover: row.matches(":hover"), fill: getComputedStyle(row).backgroundColor };
      });
      web.sendInputEvent({ type: "mouseMove", x: 400, y: 400 });
      await wait(200);
      const away = await state();
      web.sendInputEvent({ type: "mouseMove", ...point });
      await wait(300);
      console.log(JSON.stringify({ away, on: await state() }));
      app.exit();
    }).catch(error => { console.error(error); app.exit(1); });
  `);
  const output = execFileSync("xvfb-run", ["-a", "-s", "-screen 0 1280x1024x24", electron, "--disable-gpu", "--ozone-platform=x11", join(home, "test.cjs")], {
    timeout: 90_000, env: { PATH: process.env.PATH, HOME: home, XDG_RUNTIME_DIR: home, MESA_SHADER_CACHE_DISABLE: "true" }, encoding: "utf8", stdio: "pipe",
  });
  const { away, on } = JSON.parse(output.trim().split("\n").at(-1));
  assert.deepEqual(away, { hover: false, fill: "rgb(206, 94, 50)" });
  assert.deepEqual(on, { hover: true, fill: "rgb(206, 94, 50)" }, "the hover layer must not replace the fill of the chosen item");
});
