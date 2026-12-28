// Run with node --test vision-settings-ui.test.mjs. Starts its own xvfb-run and Electron, over a stand-in engine.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runFixture } from "./electron-fixture.mjs";

const fixture = `
  import { createRoot } from "react-dom/client";
  import { AppSettings } from "./src/components/app-settings";
  import { SpeechProvider } from "./src/components/read-aloud";
  import { initialWorkspace } from "./src/fixtures";
  import { settingsSections } from "./src/lib/settings-pages";
  import { visionViewOf } from "./src/vision/settings";
  import { TooltipProvider } from "./src/ui/tooltip";
  import "@fontsource-variable/ibm-plex-sans";
  import "./src/styles.css";
  const settings = { enabled: true, mode: "drive", drive: true, pace: "normal", model: "", mascot: "crown", pointer: "tail", size: "normal",
    pointerSpeed: "normal", trail: true, glow: true, labels: true, idle: true, follow: false, draw: true, seeDrawings: true, seeOni: false, show: true,
    press: "owner", countdown: 0, tolerance: "standard", privateApp: "", hideManagers: true, remember: true, history: true, speak: false,
    keys: { ask: "", stop: "", talk: "", live: "" }, agreed: ["ember"] };
  const s = window.__s = { settings, sent: [], refuse: "",
    memory: [{ id: "1", kind: "preference", text: "I prefer dark mode", at: 1 }, { id: "2", kind: "task", text: "Sort the Downloads folder by type -> Done, 41 files moved.", at: 2 }],
    notes: [{ app: "thunderbird", name: "Thunderbird", notes: [{ id: "n", text: "Sign emails with just my first name" }] }] };
  const vision = () => ({ settings: structuredClone(s.settings), models: { route: s.route ?? ["ember/ember", "anthropic/claude-sonnet-5"], automatic: { provider: "ember", id: "ember" }, connected: true, off: s.paid ? "paid" : s.free ? "free" : s.emberOff ? "ember" : undefined, ...(s.readers ? { readers: s.readers } : {}) },
    newRecipients: ["anthropic"], ryokuOff: false, ryoku: false });
  const check = { desktop: "niri", backend: "wayland", parts: ["screen", "pointer", "keyboard", "controls", "windows", "stop", "overlay", "follow", "words"]
    .map(id => id === "follow" ? { id, ok: false, why: "niri does not say where your pointer is." } : { id, ok: true }) };
  const engine = async request => {
    s.sent.push(request);
    if (request.op === "vision-settings") return { vision: vision() };
    if (request.op === "vision-settings-set") {
      if (s.refuse) throw new Error("Error invoking remote method 'ryoni:engine': Error: " + s.refuse);
      Object.assign(s.settings, request.patch);
      if (!s.settings.drive && s.settings.mode === "drive") s.settings.mode = "background";
      return { vision: vision() };
    }
    if (request.op === "vision-check") return { visionCheck: check };
    if (request.op === "vision-apps") return { visionApps: [{ id: "firefox", name: "Firefox" }, { id: "thunderbird", name: "Thunderbird" }, { id: "org.gnome.Nautilus", name: "Files" }] };
    if (request.op === "vision-memory") return { visionMemory: s.memory };
    if (request.op === "vision-memory-remove") return { visionMemory: s.memory = request.id ? s.memory.filter(m => m.id !== request.id) : [] };
    if (request.op === "vision-notes") return { visionNotes: s.notes };
    if (request.op === "vision-notes-add") return { visionNotes: s.notes = [...s.notes, { app: request.app, name: request.name, notes: [{ id: "m", text: request.text }] }] };
    return {};
  };
  const known = { engine, speechAvailable: async () => !!s.reader,
    voiceStatus: async () => ({ ready: true, models: [{ id: "tiny", label: "Tiny", installed: !s.removed }] }),
    voiceRemove: async id => { s.removed = id; return { ready: false, models: [{ id: "tiny", label: "Tiny", installed: false }] }; }, visionKeys: async () => ({ ask: "ok", stop: "", talk: "Ryoku already uses these keys." }), copyText: async text => { s.copied = text; return true; }, runtime: async () => ({ version: "0.9.0" }) };
  window.ryoni = new Proxy(known, { get: (bridge, key) => bridge[key] ?? (String(key).startsWith("on") ? () => () => {} : () => new Promise(() => {})) });
  const models = [{ provider: "ember", id: "ember", name: "Ryoku Ember" }];
  const call = async () => ({ harnesses: [{ id: "ryoni", enabled: true, installed: true, connections: ["ember"], models }], providers: [], ompModelPicker: { rows: models, total: 1 } });
  window.__rows = settingsSections.find(page => page.id === "vision").rows.map(([row]) => [row, visionViewOf(row)]);
  const query = new URLSearchParams(location.search);
  if (!query.has("light")) document.documentElement.classList.add("dark");
  const root = createRoot(document.getElementById("root"));
  const render = scope => root.render(<TooltipProvider delay={0}><SpeechProvider scope={scope} notice={() => {}}>
    <AppSettings workspace={{ ...initialWorkspace(), preferences: {} }} close={() => { s.closed = true; }} change={() => {}} call={call}
      welcome={() => {}} credentialsChanged={() => {}} initialSection="vision" />
  </SpeechProvider></TooltipProvider>);
  render("start");
  window.__installReader = () => { s.reader = true; render("installed"); };
`;

// The page-side helpers every step uses.
const helpers = `
  window.wait = ms => new Promise(done => setTimeout(done, ms));
  window.one = selector => document.querySelector(selector);
  window.tab = async name => { [...document.querySelectorAll(".vision-settings [role=tab]")].find(t => t.textContent === name)
    .dispatchEvent(new MouseEvent("mousedown", { button: 0, bubbles: true })); await wait(150); };
  window.row = key => one('[data-setting="' + key + '"]');
  window.press = (element, keys) => element.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...keys }));
  window.button = (inside, words) => [...inside.querySelectorAll("button")].find(b => b.textContent.trim() === words);
  true;
`;

test("Oni Vision settings save at once, hold every row the search names, and put a refused control back", async t => {
  const result = await runFixture(t, { name: "vision-settings", fixture, script: `
    await wait(600);
    await web.executeJavaScript(${JSON.stringify(helpers)});
    done(await web.executeJavaScript(\`(async () => {
      const out = {};
      const found = {};
      for (const [view, name] of [["general", "General"], ["look", "Look"], ["safety", "Safety and privacy"], ["memory", "Memory"]]) {
        await tab(name);
        for (const element of document.querySelectorAll('[data-setting^="vision-"]')) found[element.dataset.setting] = view;
      }
      out.missing = window.__rows.filter(([key, view]) => found[key] !== view);

      await tab("Look");
      one("#vision-trail").click(); await wait(50);
      out.saved = window.__s.sent.at(-1).patch;
      window.__s.refuse = "That is not a value for glow.";
      one("#vision-glow").click(); await wait(100);
      out.refused = { on: one("#vision-glow").getAttribute("aria-checked"), why: row("vision-glow").querySelector("[role=alert]")?.textContent };
      window.__s.refuse = "";
      out.follow = { off: one("#vision-follow").disabled, why: row("vision-follow").textContent };

      await tab("General");
      one("#vision-drive").click(); await wait(100);
      const drive = one('input[name="vision-mode"][value="drive"]');
      out.drive = { off: drive.disabled, why: drive.closest("label").textContent, mode: one('input[name="vision-mode"]:checked').value };

      const speak = () => ({ off: one("#vision-speak").disabled, words: row("vision-speak").textContent });
      out.mute = speak();
      window.__installReader(); await wait(100);
      out.reads = speak();

      const ask = () => row("vision-key-ask").querySelector("button");
      ask().click(); await wait(50);
      press(ask(), { key: "Escape", code: "Escape" }); await wait(100);
      out.escape = { closed: !!window.__s.closed, open: !!row("vision-key-ask") };
      ask().click(); await wait(50);
      press(ask(), { key: "Meta", code: "MetaLeft", metaKey: true });
      press(ask(), { key: "o", code: "KeyO", metaKey: true, altKey: true }); await wait(100);
      out.keys = { sent: window.__s.sent.at(-1).patch, shown: ask().textContent };
      out.talk = row("vision-key-talk").textContent + [...document.querySelectorAll(".vision-commands code")].map(code => code.textContent);

      out.works = !row("vision-key-ask").querySelector("[role=alert]");
      const talk = row("vision-key-talk").querySelector("button");
      talk.click(); await wait(50);
      press(talk, { key: "q", code: "KeyQ", metaKey: true }); await wait(150);
      out.deadKey = row("vision-key-talk").querySelector("[role=alert]")?.textContent;

      await tab("Memory");
      button(row("vision-remember").parentElement, "Delete all").click(); await wait(100);
      out.beforeConfirm = window.__s.memory.length;
      button(one(".settings-confirm-popup"), "Delete all").click(); await wait(100);
      out.afterConfirm = window.__s.memory.length;

      const search = one('input[aria-label="Search settings"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(search, "private mode");
      search.dispatchEvent(new Event("input", { bubbles: true })); await wait(100);
      button(one(".settings-search-results"), "What Oni sees").click(); await wait(200);
      out.search = { tab: one(".vision-settings [role=tab][data-state=active]").textContent, pulsed: row("vision-private")?.classList.contains("settings-search-target-pulse") };

      const nav = name => { const b = [...document.querySelectorAll("nav button, aside button, [role=tab]")].find(b => b.textContent.trim() === name);
        b.dispatchEvent(new MouseEvent("mousedown", { button: 0, bubbles: true })); b.click(); };
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(search, "");
      search.dispatchEvent(new Event("input", { bubbles: true })); await wait(100);
      nav("Voice"); await wait(300);
      button(one('[data-model="tiny"]'), "Remove").click(); await wait(100);
      out.asksFirst = !window.__s.removed;
      button(one(".settings-confirm-popup"), "Remove").click(); await wait(200);
      out.model = { removed: window.__s.removed, gone: !one('[data-model="tiny"]') };
      nav("Oni Vision"); await wait(300);

      window.__s.emberOff = true;
      await tab("Look");
      one("#vision-trail").click(); await wait(100);
      await tab("Safety and privacy");
      out.emberOff = row("vision-recipients").textContent;
      // the same state for Ryoni Paid with no paid provider on, with the sentence about Ryoni Settings
      window.__s.emberOff = false; window.__s.paid = true;
      await tab("Look");
      one("#vision-trail").click(); await wait(100);
      await tab("Safety and privacy");
      out.paid = row("vision-recipients").textContent;
      // Ryoni Free with none on: the third reason, the same shape.
      window.__s.paid = false; window.__s.free = true;
      await tab("Look");
      one("#vision-trail").click(); await wait(100);
      await tab("Safety and privacy");
      out.free = row("vision-recipients").textContent;
      // and the row when the pool names are told: all words only, and both kinds in both orders
      window.__s.free = false; window.__s.route = ["pool/paid", "ember/ember"];
      const told = (list) => { window.__s.readers = list; };
      told([{ key: "pool/paid", name: "OpenAI", picture: false }, { key: "pool/paid", name: "Anthropic", picture: false }]);
      await tab("Look");
      one("#vision-trail").click(); await wait(100);
      await tab("Safety and privacy");
      out.quiet = row("vision-recipients").textContent;
      told([{ key: "pool/paid", name: "OpenAI", picture: false }, { key: "pool/paid", name: "Anthropic", picture: true }]);
      await tab("Look");
      one("#vision-trail").click(); await wait(100);
      await tab("Safety and privacy");
      out.firstQuiet = row("vision-recipients").textContent;
      told([{ key: "pool/paid", name: "Anthropic", picture: true }, { key: "pool/paid", name: "OpenAI", picture: false }]);
      await tab("Look");
      one("#vision-trail").click(); await wait(100);
      await tab("Safety and privacy");
      out.firstPicture = row("vision-recipients").textContent;
      out.agreedNote = row("vision-recipients").parentElement.textContent;
      button(row("vision-recipients"), "Ask me again").click(); await wait(100);
      out.nobodyNote = row("vision-recipients").parentElement.textContent;
      return out;
    })()\`));` });

  assert.deepEqual(result.missing, [], "every row the search names is on the tab it is sent to");
  assert.deepEqual(result.saved, { trail: false });
  assert.deepEqual(result.refused, { on: "true", why: "That is not a value for glow." });
  assert.equal(result.follow.off, true);
  assert.match(result.follow.why, /niri does not say/);
  assert.equal(result.drive.off, true);
  assert.match(result.drive.why, /Let Oni use the mouse and keyboard/);
  assert.equal(result.drive.mode, "background", "the mode the engine saved is the one shown");
  assert.equal(result.mute.off, true, "a switch that could not make a sound is not offered");
  assert.match(result.mute.words, /Install espeak-ng/);
  assert.equal(result.reads.off, false);
  assert.doesNotMatch(result.reads.words, /Install/);
  assert.deepEqual(result.escape, { closed: false, open: true }, "Escape while recording leaves Settings open");
  assert.deepEqual(result.keys.sent, { keys: { ask: "Super+Alt+O", stop: "", talk: "", live: "" } });
  assert.equal(result.asksFirst, true);
  assert.deepEqual(result.model, { removed: "tiny", gone: true });
  assert.equal(result.works, true);
  assert.equal(result.deadKey, "Ryoku already uses these keys.", "a saved key that cannot work says so");
  assert.equal(result.keys.shown, "Super + Alt + O");
  assert.match(result.talk, /^Talk to Oni.*ryoni --oni-vision-talk/);
  assert.equal(result.beforeConfirm, 2, "nothing goes before the confirm");
  assert.equal(result.afterConfirm, 0);
  assert.deepEqual(result.search, { tab: "Safety and privacy", pulsed: true });
  assert.match(result.emberOff, /Ryoku Ember is off\. Turn it on in Settings › Models/);
  assert.doesNotMatch(result.emberOff, /Go to/);
  assert.match(result.paid, /Ryoni Paid has no paid provider on\. Add one in Ryoni Settings, or choose another model for computer use\./);
  assert.doesNotMatch(result.paid, /Go to|Ryoku Ember|Turn it on in Settings/);
  assert.match(result.free, /Ryoni Free has no free provider on\. Add one in Ryoni Settings, or choose another model for computer use\./);
  assert.doesNotMatch(result.free, /Go to|Ryoku Ember|paid provider/);
  assert.match(result.quiet, /Go to Ryoku Ember while Oni works, with the text of the app in use\./);
  assert.match(result.quiet, /OpenAI and Anthropic get no picture, only the text of the app Oni works in and the titles of your open windows\./, "the reader names are what the row speaks");
  assert.match(result.firstQuiet, /Go to Anthropic and Ryoku Ember while Oni works, with the text of the app in use\./, "a reader that gets a picture joins the names it goes to");
  assert.match(result.firstQuiet, /OpenAI gets no picture, only the text/);
  assert.equal(result.firstPicture, result.firstQuiet, "the row speaks both kinds whichever one is asked first");
  assert.match(result.agreedNote, /New since you agreed: /);
  assert.match(result.nobodyNote, /You have not been asked yet\./);
  assert.doesNotMatch(result.nobodyNote, /New since you agreed/, "nothing is new to someone who agreed to nothing");
});
