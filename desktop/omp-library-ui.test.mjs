// Run with node --test omp-library-ui.test.mjs in an isolated virtual display.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runFixture } from "./electron-fixture.mjs";

// The engine answers ompMissing when there is no omp binary; a failed request answers nothing.
const fixture = answer => `
  import { createRoot } from "react-dom/client";
  import { OmpSkillsPanel } from "./src/harness/omp/library";
  import { TooltipProvider } from "./src/ui/tooltip";
  import "./src/styles.css";
  createRoot(document.getElementById("root")).render(<TooltipProvider><div className="settings-fields">
    <OmpSkillsPanel call={async () => ${answer}} cwd="/tmp/ryoni-notes" /></div></TooltipProvider>);
`;
const script = `
  await wait(500);
  done(await read(() => ({ text: document.body.innerText, status: [...document.querySelectorAll("[role=status],[role=alert]")].map(el => el.textContent) })));`;

test("without OMP the Skills page says so and raises no error just for being opened", async t => {
  const page = await runFixture(t, { name: "omp-library", fixture: fixture("({ ompMissing: true })"), script });
  assert.match(page.text, /OMP is not installed/u);
  assert.doesNotMatch(page.text, /Could not update the OMP library/u);
  assert.deepEqual(page.status.filter(text => /Could not/u.test(text)), []);
});

test("a failed request on opening is an error, not a claim that OMP is missing", async t => {
  const page = await runFixture(t, { name: "omp-library-failed", fixture: fixture("undefined"), script });
  assert.doesNotMatch(page.text, /OMP is not installed/u);
  assert.match(page.text, /Could not update the OMP library/u);
});
