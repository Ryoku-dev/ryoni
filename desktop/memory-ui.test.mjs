// Run with node --test memory-ui.test.mjs in an isolated virtual display.
// The Memory page saves on blur, keeps the owner's words when the engine wrote meanwhile, and undoes in place.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runFixture } from "./electron-fixture.mjs";

const fixture = `
  import { createRoot } from "react-dom/client";
  import { MemorySettings } from "./src/components/memory-settings";
  import { WorkspaceModal } from "./src/ui/workspace-modal";
  import { TooltipProvider } from "./src/ui/tooltip";
  import "./src/styles.css";
  window.saves = [];
  window.notes = "- Uses pnpm";
  let items = [{ id: "a", at: Date.now(), kind: "memory", action: "add", store: "you", title: "Uses pnpm", after: "- Uses pnpm" },
    { id: "b", at: Date.now() - 1, kind: "memory", action: "add", store: "you", title: "Edited since", after: "- Edited since" }];
  const skills = [{ name: "release-shop", scope: "project", cwd: "/w/shop", description: "Use when releasing the shop", uses: 3, usedAt: Date.now(), at: 1 }];
  const state = extra => ({ learning: { on: true, items, skills }, ...extra });
  const call = async request => {
    if (request.op === "shared-memory") return { sharedMemory: [{ text: window.notes }] };
    if (request.op === "shared-memory-save") {
      window.saves.push(request);
      const stale = request.expected !== undefined && request.expected !== window.notes;
      if (!stale) window.notes = request.text.trim();
      return { sharedMemory: [{ text: window.notes }], ...(stale ? { sharedMemoryError: "This text changed while you were editing." } : {}) };
    }
    if (request.op === "learning-notes") return { learningNotes: [{ store: "chat", text: "" }] };
    if (request.op === "learning-undo") {
      if (request.id === "b") return state({ learningError: "It was edited since, so there is nothing to undo." });
      items = items.map(item => item.id === request.id ? { ...item, undone: true } : item);
    }
    return state(request.op === "learning-skill-read" ? { learningSkill: { ...skills[0], body: "1. Build it." } } : {});
  };
  createRoot(document.getElementById("root")).render(<TooltipProvider delay={0}>
    <WorkspaceModal label="Settings" close={() => { window.closed = true; }} onKeyDown={() => {}}><button id="away">Away</button>
      <div className="settings-page" style={{ overflow: "auto" }}><MemorySettings call={call} project="/w/shop" bots={[]} /></div></WorkspaceModal></TooltipProvider>);
`;

test("Memory saves on blur, stops at a newer text, and undoes in place", async t => {
  const seen = await runFixture(t, { fixture, name: "memory", script: `
    await wait(300);
    const field = "document.querySelector('textarea[aria-label=\\"About you\\"]')";
    const type = async text => { await web.executeJavaScript(field + ".focus();" + field + ".setSelectionRange(9999, 9999)"); web.insertText(text); await wait(60); };
    const leave = async () => { await read(() => document.getElementById("away").focus()); await wait(120); };
    const press = async name => { await web.executeJavaScript("[...document.querySelectorAll('button')].find(b => b.textContent === " + JSON.stringify(name) + ").click()"); await wait(150); };
    await type(", never yarn"); await leave();
    const saved = await read(() => ({ notes: window.notes, count: window.saves.length, status: document.querySelector(".memory-note-foot").textContent }));
    await read(() => { window.notes += "\\n- Speaks Spanish"; });
    await type("!"); await leave();
    const conflict = await read(() => ({ notes: window.notes, alert: document.querySelector(".document-conflict")?.textContent, mine: document.querySelector("textarea").value }));
    await press("Keep mine");
    const kept = await read(() => ({ notes: window.notes, conflict: !!document.querySelector(".document-conflict") }));
    await press("Undo");
    const undone = await read(() => document.querySelector(".memory-change").textContent);
    await press("Undo");
    const refused = await read(() => document.querySelectorAll(".memory-change")[1].querySelector("[role=alert]").textContent);
    const rows = await read(() => document.querySelector("[data-setting=learned-skills]").textContent);
    await press("Open");
    const opened = await read(() => document.querySelector(".learned-skill")?.textContent);
    web.sendInputEvent({ type: "keyDown", keyCode: "Escape" }); web.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
    await wait(400);
    const escaped = await read(() => ({ skill: !!document.querySelector(".learned-skill"), settings: !!document.querySelector(".settings-page"), closed: !!window.closed }));
    done({ opened, escaped, rows, saved, conflict, kept, undone, refused });
  ` });
  assert.deepEqual(seen.saved, { notes: "- Uses pnpm, never yarn", count: 1, status: "Saved" });
  assert.equal(seen.conflict.notes, "- Uses pnpm, never yarn\n- Speaks Spanish", "the newer text was not written over");
  assert.match(seen.conflict.alert, /changed while you were editing.*Speaks Spanish.*Use the saved text.*Keep mine/s);
  assert.equal(seen.conflict.mine, "- Uses pnpm, never yarn!");
  assert.deepEqual(seen.kept, { notes: "- Uses pnpm, never yarn!", conflict: false });
  assert.match(seen.undone, /Uses pnpm.*Undone/);
  assert.match(seen.refused, /edited since/);
  assert.match(seen.opened, /Build it/);
  assert.deepEqual(seen.escaped, { skill: false, settings: true, closed: false }, "Escape closes the skill, not Settings under it");
  assert.match(seen.rows, /release-shop.*shop · Used 3 times, last just now/);
});
