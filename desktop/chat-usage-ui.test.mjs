// Run with node --test chat-usage-ui.test.mjs in an isolated virtual display.
// The cost chip is a button: Enter and a click must open its detail, not only hovering.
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
  import { ChatUsageBadge } from "./src/components/chat-usage";
  import "./src/styles.css";
  const usage = { totals: { cost: 0, tokens: 10, input: 6, output: 4, cacheRead: 0, cacheWrite: 0 }, contextTokens: 10 };
  createRoot(document.getElementById("root")).render(<div style={{ padding: 40 }}><ChatUsageBadge usage={usage} /></div>);
`;

test("the cost chip opens its detail on Enter and on click", async t => {
  const home = await mkdtemp(join(tmpdir(), "chat-usage-"));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const entry = join(import.meta.dirname, "chat-usage-test-entry.tsx");
  await build({
    root: import.meta.dirname, logLevel: "error", define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "chat-usage-test", resolveId: id => id === entry ? entry : null, load: id => id === entry ? fixture : null }],
    build: { outDir: home, lib: { entry, name: "UsageTest", formats: ["iife"], fileName: () => "render.js", cssFileName: "render" } },
  });
  await writeFile(join(home, "index.html"), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="render.css"><div id="root"></div><script src="render.js"></script>');
  await writeFile(join(home, "test.cjs"), `
    const { app, BrowserWindow } = require("electron");
    const { setTimeout: wait } = require("node:timers/promises");
    app.whenReady().then(async () => {
      const win = new BrowserWindow({ width: 600, height: 500, webPreferences: { backgroundThrottling: false } });
      const web = win.webContents;
      const read = fn => web.executeJavaScript("(" + fn.toString() + ")()");
      const open = () => read(() => !!document.querySelector(".chat-usage-popover"));
      await win.loadFile(__dirname + "/index.html");
      await wait(400);
      const out = {};
      web.focus();
      await read(() => document.querySelector(".chat-usage-badge").focus());
      web.sendInputEvent({ type: "keyDown", keyCode: "Enter" });
      web.sendInputEvent({ type: "char", keyCode: "Enter" });
      web.sendInputEvent({ type: "keyUp", keyCode: "Enter" });
      await wait(400);
      out.enter = await open();
      web.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
      web.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
      await wait(400);
      out.closed = !(await open());
      const box = await read(() => { const b = document.querySelector(".chat-usage-badge").getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; });
      web.sendInputEvent({ type: "mouseMove", ...box });
      web.sendInputEvent({ type: "mouseDown", ...box, button: "left", clickCount: 1 });
      web.sendInputEvent({ type: "mouseUp", ...box, button: "left", clickCount: 1 });
      await wait(900);
      out.click = await open();
      console.log(JSON.stringify(out));
      app.exit();
    }).catch(error => { console.error(error); app.exit(1); });
  `);
  const output = execFileSync("xvfb-run", ["-a", "-s", "-screen 0 1280x1024x24", electron, "--disable-gpu", "--ozone-platform=x11", join(home, "test.cjs")], {
    timeout: 90_000, env: { PATH: process.env.PATH, HOME: home, XDG_RUNTIME_DIR: home, MESA_SHADER_CACHE_DISABLE: "true" }, encoding: "utf8", stdio: "pipe",
  });
  assert.deepEqual(JSON.parse(output.trim().split("\n").at(-1)), { enter: true, closed: true, click: true });
});
