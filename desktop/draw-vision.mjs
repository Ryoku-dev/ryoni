// Draws vision/art: one sheet per oni with its body, its faces and the pointers, from src/ui/jelly.
//   node draw-vision.mjs        (needs xvfb-run, or DISPLAY set to a private X server)
// vision/overlay/art.go reads the cells in this order.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import electron from "electron";
import { buildSync } from "esbuild";

const home = mkdtempSync(join(tmpdir(), "ryoni-vision-")), root = import.meta.dirname, out = join(root, "../vision/art");
try {
  buildSync({
    stdin: { resolveDir: root, loader: "ts", contents: `
      import { characterIds } from "./src/bot-characters";
      import { visionSheet } from "./src/ui/jelly/sheet";
      Object.assign(window, { pictures: Object.fromEntries(characterIds.map(id => [id, visionSheet(id).toDataURL("image/webp", .94).split(",")[1]])) });` },
    bundle: true, outfile: join(home, "art.js"),
  });
  writeFileSync(join(home, "index.html"), `<script src="art.js"></script>`);
  writeFileSync(join(home, "main.cjs"), `const { app, BrowserWindow } = require("electron");
    app.whenReady().then(async () => {
      const win = new BrowserWindow({ show: false });
      await win.loadFile(__dirname + "/index.html");
      require("node:fs").writeFileSync(__dirname + "/pictures.json", await win.webContents.executeJavaScript("JSON.stringify(pictures)"));
      app.exit();
    }).catch(error => { console.error(error); app.exit(1); });`);
  const run = [electron, "--disable-gpu", "--ozone-platform=x11", join(home, "main.cjs")], own = process.env.VISION_DISPLAY;
  execFileSync(...(own ? [run[0], run.slice(1)] : ["xvfb-run", ["-a", ...run]]), { stdio: ["ignore", "ignore", "inherit"], env: { PATH: process.env.PATH, HOME: home, XDG_RUNTIME_DIR: home, ...(own ? { DISPLAY: own } : {}) } });
  const { default: pictures } = await import(join(home, "pictures.json"), { with: { type: "json" } });
  mkdirSync(out, { recursive: true });
  for (const [id, data] of Object.entries(pictures)) writeFileSync(join(out, `${id}.webp`), Buffer.from(data, "base64"));
} finally { rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
