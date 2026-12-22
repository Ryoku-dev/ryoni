// Run with node --test ryoku-native-ui.test.mjs in an isolated virtual display.
// RYONI_CAPTURE=<dir> also saves a picture of each palette there.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import electron from "electron";
import { build } from "vite";

const colours = (dark, surface, accent, design = "lithic") => ({ design, dark, reduceMotion: false, surface, accent });
const palettes = { lithic: colours(true, "#161514", "#ce5e32"), dark: colours(true, "#161514", "#ce5e32"), light: colours(false, "#f0eeec", "#ce5e32"),
  wallpaper: colours(false, "#f9f9ff", "#415f91", "material") };

const fixture = palettes => `
  import { useState } from "react";
  import { createRoot } from "react-dom/client";
  import { initialWorkspace } from "./src/fixtures";
  import { RyokuCompanionCard } from "./src/integrations/ryoku/ryoku-companion-card";
  import { AppSettings } from "./src/components/app-settings";
  import { OmpAnswerBody } from "./src/components/chat/transcript";
  import { TooltipProvider } from "./src/ui/tooltip";
  import { RyokuHost, useRyokuNative } from "./src/integrations/ryoku/use-ryoku-native";
  import "./src/styles.css";
  window.addEventListener("error", e => { window.__error = String(e.error?.stack ?? e.message); });
  const [mode, stored, savedVersion] = location.search.slice(1).split(",");
  const card = Boolean(savedVersion);
  const engine = async request => {
    if (request.op === "ryoku-agent-info") return call(request);
    if (request.op === "ryoku-settings") {
      if (stored === "refuses") throw new Error("Ryoku Settings did not open.");
      (window.openedHub ??= []).push(request.page);
    }
    return { ryokuNative: { shell: stored !== "no-shell", ryoport: mode !== "dark" && stored !== "no-ryoport" ? "1.0" : undefined, colours: request.look ? ${JSON.stringify(palettes)}[mode] : undefined } };
  };
  const call = async request => {
    if (request.op === "harnesses") return { harnesses: [{ id: "ryoni", connections: ["ember"], models: [] }] };
    if (request.op === "ryoku-agent-info" && mode !== "dark" && stored !== "no-agent") return { ryokuAgentInfo: { manifest: { version: 1, live: true, operations: [] } } };
    return {};
  };
  window.ryoni = new Proxy({ engine }, { get: (bridge, key) => bridge[key] ?? (String(key).startsWith("on") ? () => () => {} : () => new Promise(() => {})) });
  const preferences = { native: stored !== "off", machines: true, agentDesktop: true };
  function Harness() {
    const [workspace, setWorkspace] = useState(() => {
      const base = initialWorkspace();
      if (!card) return { ...base, preferences: { ryoku: preferences } };
      const legacy = { ...base, version: Number(savedVersion), preferences: { ryoku: { native: stored === "follow", machines: false, agentDesktop: false } } };
      return JSON.parse(sessionStorage.getItem("workspace") ?? JSON.stringify(legacy));
    });
    const host = useRyokuNative(workspace.preferences.ryoku, "dark");
    const save = edit => {
      const next = edit(workspace);
      const ryoku = next.preferences.ryoku;
      // The 0.4.0 normalizer wrote these booleans verbatim and kept additional top-level fields.
      next.preferences.ryoku = { native: ryoku.native === true, machines: ryoku.machines === true, agentDesktop: ryoku.agentDesktop === true };
      sessionStorage.setItem("workspace", JSON.stringify(next));
      setWorkspace(next);
    };
    return <RyokuHost.Provider value={host}><TooltipProvider delay={0}>
      <OmpAnswerBody text="[Open the keyboard page](ryoku-settings:keyboard) [Displays settings](ryoku-settings:displays) [Invalid command](ryoku-settings:terminal)" />
      {card && <RyokuCompanionCard workspace={workspace} change={save} call={call} />}
      {(!card || stored === "settings") && <AppSettings workspace={workspace}
        close={() => {}} change={card ? save : edit => { window.saved = edit({ preferences: { ryoku: preferences }, theme: "dark" }); }}
        call={call} welcome={() => {}} credentialsChanged={() => {}} initialSection={stored === "default" ? undefined : "ryoku"} />}
    </TooltipProvider></RyokuHost.Provider>;
  }
  createRoot(document.getElementById("root")).render(<Harness />);
`;

test("desktop control has one name on the Desktop page, Browser and computer and the command list", async () => {
  const browser = await readFile("src/components/browser-settings.tsx", "utf8");
  const agent = await readFile("src/integrations/ryoku/ryoku-agent-settings.tsx", "utf8");
  const catalog = await readFile("src/integrations/ryoku/ryoku-command-catalog.tsx", "utf8");
  assert.match(agent, /Agent desktop control/);
  assert.match(browser, /<span>Agent desktop control</);
  assert.doesNotMatch(browser, /Ryoku desktop control|Open Ryoku page/);
  assert.match(browser, /Open Desktop page/);
  assert.doesNotMatch(catalog, /Not available here/, "a count that is missing says why");
});

test("Ryoni wears the desktop's colours by default and its own when turned off", async t => {
  const home = await mkdtemp(join(tmpdir(), "ryoku-native-"));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 3 }));
  const entry = join(import.meta.dirname, "ryoku-native-test-entry.tsx");
  const source = fixture(palettes);
  await build({
    root: import.meta.dirname, logLevel: "error", define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "ryoku-native-test", resolveId: id => id === entry ? entry : null, load: id => id === entry ? source : null }],
    build: { outDir: home, lib: { entry, name: "RyokuNativeTest", formats: ["iife"], fileName: () => "render.js", cssFileName: "render" } },
  });
  const capture = process.env.RYONI_CAPTURE ?? "";
  if (capture) await mkdir(capture, { recursive: true });
  await writeFile(join(home, "index.html"), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="render.css"><div id="root"></div><script src="render.js"></script>');
  await writeFile(join(home, "test.cjs"), `
    const { app, BrowserWindow } = require("electron");
    const { writeFileSync } = require("node:fs");
    const { setTimeout: wait } = require("node:timers/promises");
    app.whenReady().then(async () => {
      const win = new BrowserWindow({ width: 1200, height: 820, webPreferences: { backgroundThrottling: false } });
      const web = win.webContents;
      const read = fn => web.executeJavaScript("(" + fn.toString() + ")()");
      const results = {};
      for (const name of ["dark", "light", "wallpaper", "dark,off"]) {
        await win.loadFile(__dirname + "/index.html", { search: name });
        await wait(600);
        results[name] = await read(() => {
          const button = document.querySelector('.settings-modal-popup [data-slot="button"]');
          if (!button) return { error: window.__error ?? "nothing rendered" };
          const status = document.querySelector('[aria-label="Ryoku status"]');
          const links = [...status.querySelectorAll('button')].filter(item => ['Open Style', 'Open Displays'].includes(item.textContent));
          const linksOff = links.map(item => item.disabled);
          const hub = links[0];
          links.slice(1).forEach(button => button.click());
          hub?.click();
          const answer = document.querySelector('.omp-native-response');
          const chatButtons = [...answer.querySelectorAll('button')].map(item => item.textContent);
          answer.querySelector('button')?.click();
          return {
            linksOff,
            linksReason: [...status.querySelectorAll('.settings-row')].find(row => row.querySelector('.row-actions'))?.querySelector('small')?.textContent,
            chatButtons,
            section: document.querySelector('h1')?.textContent,
            connected: status.textContent.includes('On. New chats open on Ryoku Ember'),
            control: document.querySelector('#ryoku-agent-desktop')?.getAttribute('aria-checked') === 'true',
            ryoport: document.querySelector('#ryoport-integration')?.getAttribute('aria-checked') ?? null,
            controlDisabled: document.querySelector('#ryoku-agent-desktop')?.disabled,
            ryoportDisabled: document.querySelector('#ryoport-integration')?.disabled,
            controlReason: document.querySelector('[data-setting="ryoku-desktop-control"] small')?.textContent,
            ryoportReason: document.querySelector('[data-setting="ryoport"] small')?.textContent,
            hub: window.openedHub,
            outlines: document.querySelectorAll('.settings-modal-popup [data-variant="outline"]').length,
            catalog: document.querySelector('.ryoku-command-catalog')?.open,
            catalogCount: document.querySelector('.ryoku-catalog-count')?.textContent,
            groupFill: getComputedStyle(document.querySelector('[data-slot="settings-group"]')).backgroundColor,
            pageFill: getComputedStyle(document.querySelector(".settings-modal-popup")).backgroundColor,
            colours: document.documentElement.dataset.ryokuColours ?? null,
            dark: document.documentElement.classList.contains("dark"),
            accent: getComputedStyle(document.documentElement).getPropertyValue("--ryoku-accent"),
            corner: getComputedStyle(button).borderTopLeftRadius,
            moves: getComputedStyle(button).transitionDuration,
          };
        });
        results[name].saved = await read(() => {
          document.querySelector('#ryoku-agent-desktop')?.click();
          return window.saved;
        });
        if (${JSON.stringify(capture)}) writeFileSync(${JSON.stringify(capture)} + "/settings-" + name.replace(",", "-") + ".png", (await web.capturePage()).toPNG());
      }
      // Settings opens on General even on a Ryoku desktop, and the dialog holds the keyboard.
      await win.loadFile(__dirname + "/index.html", { search: "light,default" });
      await wait(500);
      results.opening = await read(() => ({ page: document.querySelector('h1')?.textContent, focus: !!document.activeElement?.closest('.settings-modal-popup') }));
      // At 760px the Ember card keeps its whole line and its whole button.
      await win.loadFile(__dirname + "/index.html", { search: "light" });
      win.setSize(760, 820);
      await wait(700);
      results.narrow = await read(() => {
        const row = document.querySelector('[aria-label="Ryoku status"] .settings-row'), text = row.querySelector('span'), button = row.querySelector('button');
        const clipped = [text, button, ...row.querySelectorAll('small')].filter(el => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1).map(el => el.textContent);
        return { clipped, inside: button.getBoundingClientRect().right <= row.getBoundingClientRect().right + 1 };
      });
      win.setSize(1280, 900);
      // No Ryoport here: the reason a page did not open used to be drawn inside its card, so the press looked dead.
      await win.loadFile(__dirname + "/index.html", { search: "light,refuses" });
      await wait(500);
      await read(() => [...document.querySelectorAll('[aria-label="Ryoku status"] button')].find(b => b.textContent === "Open Style")?.click());
      await wait(150);
      results.refused = await read(() => document.querySelector('[aria-label="Ryoku status"] [role="alert"]')?.textContent);
      // With the desktop's colours on, light or dark is the desktop's too: the search finds the one row there is.
      await win.loadFile(__dirname + "/index.html", { search: "dark" });
      await wait(500);
      results.inputRing = await read(() => { const input = document.querySelector('input[aria-label="Search settings"]'); input.focus();
        const css = getComputedStyle(input.closest('.settings-search-field')); return { style: css.outlineStyle, width: css.outlineWidth }; });
      web.insertText("accent");
      await wait(150);
      results.followOutlines = await read(() => document.querySelectorAll('.settings-modal-popup [data-variant="outline"]').length);
      results.follow = { result: await read(() => document.querySelector(".settings-search-results [data-found]")?.textContent) };
      await read(() => [...document.querySelectorAll(".settings-search-results button")].find(b => b.textContent.includes("Colors"))?.click());
      await wait(250);
      Object.assign(results.follow, await read(() => {
        const row = document.querySelector('[data-setting="ryoku-colors"]');
        return { pulsed: !!row?.classList.contains("settings-search-target-pulse"), line: row?.innerText ?? "",
          cleared: document.querySelector('input[aria-label="Search settings"]').value,
          picker: !!document.querySelector('[aria-label="Color mode"]'), page: document.querySelector("h1")?.textContent };
      }));
      // The list opens on the row's own key, then the second name is Ryoni.
      await read(() => document.querySelector('[data-setting="ryoku-colors"] [aria-label="Colors"]').focus());
      for (const keyCode of ["Down", "Down", "Return"]) {
        for (const type of keyCode === "Return" ? ["keyDown", "char", "keyUp"] : ["keyDown", "keyUp"]) web.sendInputEvent({ type, keyCode });
        await wait(250);
      }
      results.unfollow = await read(() => window.saved?.preferences?.ryoku?.native);
      for (const [name, query, answer, shot] of [
        ["accept", "light,host,1", "Turn on"], ["decline", "light,host,2", "Not now"], ["elsewhere", "dark,no-shell,2"],
        ["unavailable", "dark,host,2"], ["machinesOnly", "light,no-agent,2", "Turn on"], ["desktopOnly", "light,no-ryoport,2", "Turn on"],
        ["settings", "light,settings,2"],
        ["cardLight", "wallpaper,follow,1", undefined, "card-light"], ["cardDark", "lithic,follow,1", undefined, "card-dark"],
      ]) {
        await win.loadFile(__dirname + "/index.html", { search: query });
        // A shot has to wait for the desktop's colours, which the native status reader reports after its first poll.
        await wait(shot ? 1600 : 400);
        const card = '[aria-label="Connect chats to Ryoku"]';
        const inspect = () => document.querySelector('[aria-label="Connect chats to Ryoku"]')?.textContent;
        const before = await read(inspect);
        const seen = await read(() => getComputedStyle(document.documentElement).getPropertyValue("--ryoku-accent"));
        if (shot && ${JSON.stringify(capture)}) writeFileSync(${JSON.stringify(capture)} + "/" + shot + ".png", (await web.capturePage()).toPNG());
        if (name === "settings") await read(() => document.querySelector("#ryoport-integration")?.click());
        if (answer) await web.executeJavaScript("[...document.querySelectorAll(" + JSON.stringify(card + " button") + ")].find(button => button.textContent === " + JSON.stringify(answer) + ")?.click()");
        await wait(100);
        const saved = await read(() => JSON.parse(sessionStorage.getItem("workspace")));
        await win.loadFile(__dirname + "/index.html", { search: query });
        await wait(400);
        results[name] = { before, after: await read(inspect), accent: seen,
          saved: saved && [saved.ryokuDefaults, saved.ryokuInvite, saved.preferences.ryoku] };
        await read(() => sessionStorage.clear());
      }
      // The offer is one slim line, and the explanation is a disclosure a keyboard can open.
      await win.loadFile(__dirname + "/index.html", { search: "light,host,1" });
      const seen = async fn => { for (let i = 0; i < 40; i++) { if (await read(fn)) return true; await wait(100); } return false; };
      results.offerShown = await seen(() => !!document.querySelector('[aria-label="Connect chats to Ryoku"]'));
      results.offer = await read(() => {
        const card = document.querySelector('[aria-label="Connect chats to Ryoku"]');
        if (!card) return { missing: document.body.innerText.slice(0, 200) };
        const summary = card.querySelector("details summary");
        summary?.focus();
        return { ring: summary && getComputedStyle(summary).outlineStyle, line: card.querySelector(".companion-offer-line")?.textContent, px: Math.round(card.getBoundingClientRect().height),
          folded: card.innerText.includes("Full access"), focused: document.activeElement === summary };
      });
      await read(() => document.querySelector('[aria-label="Connect chats to Ryoku"] details summary')?.click());
      await wait(120);
      results.offerOpened = await read(() => {
        const card = document.querySelector('[aria-label="Connect chats to Ryoku"]');
        return { open: !!card?.querySelector("details")?.open, shown: card?.innerText.includes("Full access") };
      });
      results.weak = await read(() => {
        const root = document.documentElement, probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
        const paint = (over, name) => { probe.fillStyle = getComputedStyle(root).getPropertyValue("--" + name); if (over) probe.fillRect(0, 0, 1, 1);
          else { probe.clearRect(0, 0, 1, 1); probe.fillRect(0, 0, 1, 1); } return [...probe.getImageData(0, 0, 1, 1).data].slice(0, 3); };
        const light = rgb => rgb.map(part => part / 255).map(part => part <= .04045 ? part / 12.92 : ((part + .055) / 1.055) ** 2.4).reduce((sum, part, i) => sum + part * [.2126, .7152, .0722][i], 0);
        const ratio = (a, b) => { const [low, high] = [light(a), light(b)].sort((x, y) => x - y); return (high + .05) / (low + .05); };
        const weak = [];
        const check = where => {
          const need = (ink, ground, least, over) => { const under = over ? (paint(false, over), paint(true, ground)) : paint(false, ground);
            const got = ratio(paint(false, ink), under); if (got < least) weak.push(where + " " + ink + " on " + ground + " " + got.toFixed(2)); };
          for (const ground of ["paper", "rail", "surface", "raised"]) { need("ink", ground, 7); need("muted", ground, 4.5); need("focus", ground, 3); }
          for (const ground of ["paper", "rail", "surface"]) { need("subtle", ground, 4.5); need("signal", ground, 4.5); }
          need("signal", "signal-wash", 4.5, "surface");
          need("on-action", "action", 4.5);
        };
        for (const dark of [true, false]) {
          root.classList.toggle("dark", dark);
          delete root.dataset.ryokuColours;
          check((dark ? "dark" : "light") + " own");
          root.dataset.ryokuColours = "";
          for (let hue = 0; hue < 360; hue += 30) for (const strength of [0, 45, 100]) for (const tone of [10, 45, 60, 80, 95]) {
            const colour = (h, s, l) => { probe.fillStyle = "hsl(" + h + " " + s + "% " + l + "%)"; return probe.fillStyle; };
            root.style.setProperty("--ryoku-surface", colour(hue, strength, dark ? 8 : 96));
            root.style.setProperty("--ryoku-accent", colour(hue, strength, tone));
            check([dark ? "dark" : "light", hue, strength, tone].join(" "));
          }
        }
        return weak;
      });
      console.log(JSON.stringify(results));
      app.exit();
    }).catch(error => { console.error(error); app.exit(1); });
  `);
  const output = execFileSync("xvfb-run", ["-a", "-s", "-screen 0 1280x900x24", electron, "--disable-gpu", "--disable-dev-shm-usage", "--ozone-platform=x11", join(home, "test.cjs")], {
    timeout: 60_000, env: { PATH: process.env.PATH, HOME: home, XDG_RUNTIME_DIR: home }, encoding: "utf8", stdio: "pipe",
  });
  const results = JSON.parse(output.trim().split("\n").at(-1));
  const { section, connected, hub, chatButtons } = results.dark;
  // With no desktop session the Settings buttons and the chat chips are off and say why, so the press is never a dead end.
  assert.deepEqual({ section, connected, hub, chatButtons }, { section: "Desktop", connected: true, hub: undefined, chatButtons: ["Open Keyboard", "Open Displays"] });
  assert.deepEqual(results.opening, { page: "General", focus: true });
  assert.deepEqual(results.narrow, { clipped: [], inside: true });
  assert.deepEqual(results.dark.linksOff, [true, true]);
  assert.match(results.dark.linksReason, /Ryoku desktop session/);
  assert.deepEqual(results.light.linksOff, [false, false]);
  assert.deepEqual(results.light.hub, ["displays", "style", "keyboard"]);
  // The colours are the desktop's. The shape is Ryoni's, the same with them and without.
  assert.deepEqual(["dark", "light", "wallpaper", "dark,off"].map(name => [results[name].colours, results[name].dark, results[name].accent]),
    [["", true, "#ce5e32"], ["", false, "#ce5e32"], ["", false, "#415f91"], [null, true, ""]]);
  for (const name of ["light", "wallpaper", "dark,off"]) {
    assert.deepEqual([results[name].corner, results[name].moves], [results.dark.corner, results.dark.moves], `${name} keeps Ryoni's own button`);
  }
  assert.equal(results.dark.control, false, "unavailable desktop control looks off");
  // Ryoport is not on this machine, so the Ryoku page has no dead switch for it and no word about it.
  assert.equal(results.dark.ryoport, null, "no Ryoport, no row");
  assert.equal(results.dark.ryoportReason, undefined);
  assert.equal(results.dark.controlDisabled, true);
  assert.equal(results.dark.catalog, false, "the command list waits behind its heading");
  assert.equal(results.dark.catalogCount, "Needs a Ryoku session", "a catalogue that did not load says why, not Checking forever");
  assert.equal(results.light.saved.ryokuDefaults, 1);
  assert.deepEqual(results.light.saved.preferences.ryoku, { native: true, machines: true, agentDesktop: false });
  assert.equal(results.light.control, true);
  assert.equal(results.light.catalogCount, "0 commands", "the summary counts what is inside");
  assert.equal(results.light.ryoport, "true");
  assert.match(results.light.ryoportReason, /Ryoport 1\.0/);
  assert.equal(results.light.controlDisabled, false);
  for (const name of ["accept", "decline"]) {
    assert.match(results[name].before ?? "",
      /look.*displays.*workspace number.*apps open on it.*no window titles.*read window titles.*ask to look at your screen.*saved SSH servers.*virtual machines and containers.*asks first.*Full access/i,
      "the card explains what the chat will get");
    assert.equal(results[name].after, undefined, `the ${name} choice survives reload`);
    const enabled = name === "accept";
    assert.deepEqual(results[name].saved, [1, 1, { native: true, machines: enabled, agentDesktop: enabled }]);
  }
  assert.equal(results.elsewhere.before, undefined, "the card is not shown without the Ryoku shell");
  assert.equal(results.unavailable.before, undefined, "the card is not shown when neither tool is available");
  assert.match(results.machinesOnly.before, /Turn on Ryoport\./);
  assert.doesNotMatch(results.machinesOnly.before, /desktop control|displays/);
  assert.deepEqual(results.machinesOnly.saved, [1, 1, { native: true, machines: true, agentDesktop: false }]);
  assert.match(results.desktopOnly.before, /Turn on desktop control\./);
  assert.doesNotMatch(results.desktopOnly.before, /Ryoport/);
  assert.ok(results.desktopOnly.before.includes(results.light.controlReason), "Settings and the desktop-only card explain the same disclosure");
  // Every path that offers the switch says what a chat may look at, and who has to ask first.
  const screens = "They can read window titles and ask to look at your screen when they need to.";
  const machines = "Chats can read your saved SSH servers (names and ports), virtual machines and containers when they need them.";
  const changes = "Every change asks first, unless the chat has Full access.";
  assert.ok(String(results.light.controlReason).includes(screens) && String(results.light.controlReason).includes(changes),
    "the desktop row names the screen and the change rule");
  assert.ok(String(results.light.ryoportReason).includes(machines) && String(results.light.ryoportReason).includes(changes),
    "the Ryoport row names the servers, machines and containers it reads");
  assert.ok(results.machinesOnly.before.includes(machines), "Settings and the Ryoport-only card explain the same disclosure");
  assert.deepEqual(results.desktopOnly.saved, [1, 1, { native: true, machines: false, agentDesktop: true }]);
  assert.ok(results.settings.before, "the card was offered before the Settings toggle");
  for (const [name, accent] of [["cardLight", "#415f91"], ["cardDark", "#ce5e32"]]) {
    assert.match(String(results[name].before), /Chats see your look, displays, workspace number and the apps open on it/, `${name} shows the desktop consent`);
    assert.equal(results[name].accent, accent, `${name} wears the desktop's accent`);
  }
  assert.equal(results.settings.after, undefined, "a Settings choice hides the companion card");
  assert.deepEqual(results.settings.saved, [1, 1, { native: true, machines: true, agentDesktop: false }]);
  // One line above the chat, and the whole consent is one key away.
  for (const name of Object.keys(results).filter(key => results[key]?.outlines !== undefined)) {
    assert.ok(results[name].outlines <= 1, `${name}: one amber outline at most on the page, found ${results[name].outlines}`);
  }
  assert.ok(results.followOutlines <= 1, "the followed-desktop row is not an amber button");
  assert.equal(results.offerShown, true, "the offer renders for a Ryoku desktop");
  assert.equal(results.offer.line, "Turn on desktop control and Ryoport.", "the offer names what it turns on");
  assert.ok(results.offer.px <= 34, `the offer stays one line, it measures ${results.offer.px}px`);
  assert.equal(results.offer.folded, false, "the explanation is folded away until the reader asks");
  assert.equal(results.offer.focused, true, "the disclosure takes keyboard focus");
  // One ring everywhere: the browser's own "auto" outline on a summary or a text field is not ours.
  assert.equal(results.offer.ring, "solid", "a focused summary draws the ring");
  assert.equal(results.inputRing.style, "solid", "a focused search field draws the ring");
  assert.deepEqual(results.offerOpened, { open: true, shown: true }, "opening it reads what a chat may look at");
  assert.equal(results.follow.result, "Colors");
  assert.equal(results.follow.page, "General");
  assert.equal(results.follow.pulsed, true, "clicking a result pulses its row, the same as Enter");
  assert.equal(results.follow.cleared, "", "the query clears once it lands");
  assert.equal(results.follow.picker, false, "the desktop's colours bring its light or dark, so there is no mode to pick");
  assert.match(results.follow.line, /Your desktop’s accent, light or dark as your desktop is\./);
  assert.equal(results.refused, "The desktop action could not open.", "a page that did not open says so beside its button");
  assert.equal(results.unfollow, false, "the row gives the owner the choice here");
  assert.deepEqual(results.weak, [], "text and rings stay readable whatever the wallpaper is");
});
