import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultRyokuPreferences, followsDesktop, ryokuChipReason, nativePollMs, ryokuSettingsLabel, ryokuSettingsLink } from "./src/integrations/ryoku/ryoku-native-api.ts";

test("launch links pick views or saved conversations, never message text", async () => {
  const { parseLaunchLink } = await import("./electron/chat-links-api.mts");
  assert.deepEqual(parseLaunchLink("ryoni://view/ryoku-settings"), { kind: "view", view: "ryoku-settings" });
  assert.deepEqual(parseLaunchLink("ryoni://view/new-chat"), { kind: "view", view: "new-chat" });
  for (const suffix of ["?text=hello", "#text=hello", "/hello", "?message=hello", "#prompt=hello%20world"]) {
    for (const link of ["ryoni://view/new-chat", "ryoni://view/ryoku-settings", "ryoni://bot/doctor/thread"]) {
      assert.equal(parseLaunchLink(link + suffix), undefined);
    }
  }
  assert.deepEqual(parseLaunchLink("ryoni://bot/doctor/thread#prompt=message-id"), { kind: "bot", botId: "doctor", id: "thread", prompt: "message-id" });
});

test("Ryoni follows the desktop's style unless the person turned it off", () => {
  assert.equal(followsDesktop(undefined), true);
  assert.equal(followsDesktop({}), true);
  assert.equal(followsDesktop({ machines: true }), true);
  assert.equal(followsDesktop(defaultRyokuPreferences), true);
  assert.equal(followsDesktop({ native: false }), false);
  // Settings saves the whole group, so a stored off survives the defaults laid under it
  assert.equal(followsDesktop({ ...defaultRyokuPreferences, ...{ native: false, machines: true } }), false);
});

test("a Ryoku desktop has its companion switched on before anyone touches Settings", () => {
  assert.deepEqual(defaultRyokuPreferences, { native: true, machines: true, agentDesktop: true });
});

test("chat settings buttons only accept exact page IDs", () => {
  assert.equal(ryokuSettingsLink("ryoku-settings:displays"), "displays");
  assert.equal(ryokuSettingsLink("ryoku-settings:ryostore"), "ryostore");
  for (const url of ["ryoku-settings:toString", "ryoku-settings:%73tyle", "ryoku-settings:style?text=x", "ryoni://view/style"]) {
    assert.equal(ryokuSettingsLink(url), undefined);
  }
});

test("every Ryoku settings chip is named Open and the page's own name", () => {
  assert.equal(ryokuSettingsLabel("displays"), "Open Displays");
  assert.equal(ryokuSettingsLabel("voice-typing"), "Open Voice and typing");
  assert.equal(ryokuSettingsLabel("ryoku-apps"), "Open Ryoku apps");
});

test("the accent and colours have a page of their own, so an accent request does not open Style", async () => {
  assert.equal(ryokuSettingsLink("ryoku-settings:wallpaper-colours"), "wallpaper-colours");
  assert.equal(ryokuSettingsLabel("wallpaper-colours"), "Open Wallpaper & colours");
});

test("a chat chip says why it cannot open a page when no desktop session answers", () => {
  assert.match(ryokuChipReason("displays", false)!, /Open a Ryoku desktop session/);
  assert.equal(ryokuChipReason("displays", true), undefined);
  assert.equal(ryokuChipReason("displays", undefined), undefined, "no verdict yet is not a no");
  assert.equal(ryokuChipReason("ryostore", false), undefined, "the Store opens without a session");
});

test("Ryoku look polling is only an 18-second fallback", () => {
  assert.equal(nativePollMs, 18_000);
});

test("pop-up lists do not fade over the page", async () => {
  const { readFile } = await import("node:fs/promises");
  const css = await readFile(new URL("./src/components/projects/projects.css", import.meta.url), "utf8");
  const popover = css.split("\n").filter(line => line.includes(".omp-project-popover"));
  assert.ok(popover.length > 0);
  assert.ok(!popover.some(line => /opacity/.test(line)), "the project list stays solid:\n" + popover.join("\n"));
});

test("the home pane slides in only when motion is allowed", async () => {
  const { readFile } = await import("node:fs/promises");
  const css = await readFile("src/motion.css", "utf8");
  const guarded = css.slice(css.indexOf("@media (prefers-reduced-motion: no-preference)"));
  assert.match(guarded, /\.home-pane \{ animation: ryoni-pane-in/);
  assert.doesNotMatch(css.slice(0, css.indexOf("@media (prefers-reduced-motion: no-preference)")), /home-pane/);
});

test("a tab panel a reader tabs onto shows where focus is", async () => {
  const { readFileSync } = await import("node:fs");
  // Radix panels take Tab so the arrow keys can scroll them; hiding the ring fails WCAG 2.4.7.
  for (const file of ["src/styles.css", "src/integrations/ryoku/ryoku-native.css"]) {
    const css = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.doesNotMatch(css, /(tabpanel|tabs-content)[^{}]*\):focus-visible\s*\{\s*outline:\s*none/, file + " removes the panel focus ring");
  }
});
