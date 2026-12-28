// Run with node --test ember-picker-late-ui.test.mjs. The model menu in Electron with a press on Ember that
// is answered late: what is chosen in the end, and who has the keyboard.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import electron from "electron";
import { build } from "vite";
const D = import.meta.dirname;
const fixture = `
  import { useState } from "react"; import { createRoot } from "react-dom/client";
  import { ModelPicker } from "./src/components/chat/model-picker"; import "./src/styles.css";
  window.ryoni = { openDocumentLink: async () => {} };
  const pool = ["auto", "free", "paid"].map(id => ({ provider: "pool", id, name: "Ryoni " + id }));
  const ryoni = more => ({ defaultHarness: "ryoni", harnesses: [{ id: "ryoni", installed: true, enabled: true, checkedAt: 0, connections: ["pool", ...more], models: [...pool, ...more.map(id => ({ provider: id, id, name: "Ryoku Ember" }))] }] });
  const call = async a => {
    if (a.op === "ember-offer") { if (!a.take) return { emberOffer: "ready" }; await new Promise(r => { window.answer = r; }); return { emberOffer: "ready", ...ryoni(["ember"]) }; }
    if (a.op === "omp-model-picker") return { ompModelPicker: { rows: pool, total: 3 } };
    return ryoni([]);
  };
  function Host() {
    const [open, setOpen] = useState(window.kind !== "settings"), [model, setModel] = useState(window.kind === "chat" ? { harness: "ryoni", provider: "pool", id: "auto", name: "Ryoni auto" } : undefined), [chat, setChat] = useState("one");
    window.setChat = setChat;
    return <div data-app-modal style={{ paddingTop: window.kind === "settings" ? 20 : 420 }}><textarea id="box" /><ModelPicker call={call} chatId={window.kind === "chat" ? chat : undefined} model={model} open={open} setOpen={o => { window.log.push("open " + o); setOpen(o); }}
      {...(window.kind === "settings" ? { settingsMenu: { initial: "ryoni", choices: ["ryoni"] }, placement: "bottom" } : window.kind === "draft" ? { forHarness: "ryoni" } : {})}
      onPick={async row => { window.log.push("pick " + row.provider + "/" + row.id + " for " + chat); setModel({ harness: "ryoni", provider: row.provider, id: row.id, name: row.name }); return true; }} /></div>;
  }
  const root = createRoot(document.getElementById("root")); let n = 0;
  window.start = kind => { window.kind = kind; window.log = []; window.answer = undefined; root.render(<Host key={++n} />); };
`;
const home = await mkdtemp(join(tmpdir(), "ryoni-ember-late-")), entry = join(D, "ember-late-test-entry.tsx");
after(() => rm(home, { recursive: true, force: true, maxRetries: 3 }));
await build({ root: D, logLevel: "error", define: { "process.env.NODE_ENV": '"production"' }, plugins: [{ name: "f", resolveId: id => id === entry ? entry : null, load: id => id === entry ? fixture : null }],
  build: { outDir: home, lib: { entry, name: "Late", formats: ["iife"], fileName: () => "render.js", cssFileName: "render" } } });
await writeFile(join(home, "index.html"), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="render.css"><div id="root"></div><script src="render.js"></script>');
const page = async () => {
  const wait = ms => new Promise(r => setTimeout(r, ms)), out = {};
  const until = async f => { for (let i = 0; i < 200; i++) { const v = f(); if (v) return v; await wait(25); } throw new Error("never: " + f + " " + JSON.stringify(out) + " log " + window.log + " BODY " + document.body.innerText.slice(0,400) + document.body.innerHTML.slice(0,600)); };
  const row = t => [...document.querySelectorAll(".omp-popup-option")].find(e => e.innerText.includes(t));
  const escape = () => { for (const at of [window, document.activeElement]) at.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); };
  for (const kind of ["draft", "chat", "settings"]) for (const what of ["another", "closed"]) {
    window.start(kind); await wait(100);
    if (kind === "settings") document.querySelector(".omp-model-trigger").click();
    (await until(() => row("Comes with your plan"))).click();
    await until(() => window.answer);
    if (what === "another") { await wait(50); row("Ryoni free").click(); }
    else { escape(); await until(() => !row("Ryoni")); document.getElementById("box").focus(); }
    await wait(100); window.answer(); await until(() => window.log.some(line => line.startsWith("pick ember"))); await wait(300);
    out[kind + ", " + what] = [window.log.filter(line => line.startsWith("pick")).join(), document.activeElement.id === "box"];
  }
  return out;
};
await writeFile(join(home, "t.cjs"), `const { app, BrowserWindow } = require("electron"); app.whenReady().then(async () => { const w = new BrowserWindow({ width: 620, height: 700, webPreferences: { backgroundThrottling: false } }); await w.loadFile(__dirname + "/index.html"); w.webContents.focus(); console.log(JSON.stringify(await w.webContents.executeJavaScript("(" + ${JSON.stringify(page.toString())} + ")()"))); app.exit(); }).catch(e => { console.error(e); app.exit(1); });`);

test("while Ember is being turned on no other model can be chosen, and a closed menu leaves the keyboard alone", () => {
  const said = execFileSync("xvfb-run", ["-a", electron, "--disable-gpu", "--ozone-platform=x11", join(home, "t.cjs")], {
    env: { PATH: process.env.PATH, HOME: home, XDG_RUNTIME_DIR: home }, timeout: 120_000, encoding: "utf8", stdio: "pipe" });
  const out = JSON.parse(said.trim().split("\n").pop());
  for (const kind of ["draft", "chat", "settings"]) {
    const picked = `pick ember/ember for one`;
    assert.equal(out[`${kind}, another`][0], picked, `${kind}: a newer choice is not possible, so none is undone`);
    assert.deepEqual(out[`${kind}, closed`], [picked, true], `${kind}: the keyboard stays in the message box`);
  }
});
