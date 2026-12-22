// Shared by the polish UI tests: bundle a small React fixture, run a script against it in an
// isolated Electron profile on a virtual display, and return what the script printed as JSON.
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import electron from "electron";
import { build } from "vite";

export async function runFixture(t, { fixture, script, width = 1200, height = 820, name = "fixture" }) {
  const home = await mkdtemp(join(tmpdir(), `${name}-`));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const entry = join(import.meta.dirname, `${name}-entry.tsx`);
  await build({
    root: import.meta.dirname, logLevel: "error", define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name, resolveId: id => id === entry ? entry : null, load: id => id === entry ? fixture : null }],
    build: { outDir: home, lib: { entry, name: "Fixture", formats: ["iife"], fileName: () => "render.js", cssFileName: "render" } },
  });
  await writeFile(join(home, "index.html"), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="render.css"><div id="root"></div><script src="render.js"></script>');
  // The script body runs with win, web, read(fn), wait(ms) and a done(result) that prints the answer.
  await writeFile(join(home, "test.cjs"), `
    const { app, BrowserWindow } = require("electron");
    const { setTimeout: wait } = require("node:timers/promises");
    app.whenReady().then(async () => {
      const win = new BrowserWindow({ width: ${width}, height: ${height}, webPreferences: { backgroundThrottling: false } });
      const web = win.webContents;
      const read = fn => web.executeJavaScript("(" + fn.toString() + ")()");
      const done = result => { console.log(JSON.stringify(result)); app.exit(); };
      await win.loadFile(__dirname + "/index.html");
      ${script}
    }).catch(error => { console.error(error); app.exit(1); });
  `);
  const output = execFileSync("xvfb-run", ["-a", "-s", `-screen 0 ${width}x${height}x24 -nolisten tcp`, electron, "--disable-gpu", "--ozone-platform=x11", join(home, "test.cjs")], {
    timeout: 60_000, env: { PATH: process.env.PATH, HOME: home, XDG_RUNTIME_DIR: home, MESA_SHADER_CACHE_DISABLE: "true" }, encoding: "utf8", stdio: "pipe",
  });
  return JSON.parse(output.trim().split("\n").at(-1));
}
