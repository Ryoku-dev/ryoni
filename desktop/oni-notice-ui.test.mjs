// Run with node --test oni-notice-ui.test.mjs in an isolated virtual display. No real account or desktop session.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runFixture } from "./electron-fixture.mjs";

const fixture = `
  import { createRoot } from "react-dom/client";
  import { OniHelperSettings } from "./src/components/oni-helper-settings";
  import { TooltipProvider } from "./src/ui/tooltip";
  import "./src/styles.css";
  const sentence = "Restart Chromium to load Ryoku. Confirm the extension when prompted.";
  let connected = false;
  const browsers = () => [{ id: "chromium", name: "Chromium", default: true, registered: connected, pending: connected, installed: false }];
  window.ryoni = { currentEnvironment: () => null, oniHelper: async action => {
    if (action === "preferences") return { preferences: { enabled: true, browser: true, configured: true, harness: "omp", provider: "openai", model: "gpt-5.4" } };
    if (action === "browser-install") { connected = true; return { browsers: browsers(), notice: sentence }; }
    if (action === "exclusions") return { exclusions: { sites: [], apps: [] } };
    return { shortcut: { keys: "SUPER + ALT + Space", ready: true, available: true }, browsers: browsers() };
  } };
  createRoot(document.getElementById("root")).render(<TooltipProvider><div className="settings-fields">
    <OniHelperSettings call={async () => ({ harnesses: [], providers: [] })} navigate={() => {}} /></div></TooltipProvider>);
`;

test("after Connect the browser row says what to do once, with no repeat above it", async t => {
  const result = await runFixture(t, { name: "oni-notice", fixture, script: `
    await wait(600);
    await read(() => document.querySelector('[aria-label="Connect Chromium"]').click());
    await wait(500);
    done(await read(() => ({ times: document.body.innerText.split("Restart Chromium to load Ryoku").length - 1,
      row: !!document.querySelector(".oni-browser")?.innerText.includes("Restart Chromium") })));` });
  assert.deepEqual(result, { times: 1, row: true });
});
