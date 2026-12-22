// Run with node --test chat-access-ui.test.mjs in an isolated virtual display.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runFixture } from "./electron-fixture.mjs";

const fixture = `
  import { useState } from "react";
  import { createRoot } from "react-dom/client";
  import { ChatAccessMenu } from "./src/components/chat-access-menu";
  import { TooltipProvider } from "./src/ui/tooltip";
  import "./src/styles.css";
  // The chat disables the trigger while it saves the new access, the way a real change does.
  function Host() {
    const [value, setValue] = useState("ask"), [saving, setSaving] = useState(false);
    return <TooltipProvider delay={0}><ChatAccessMenu value={value} disabled={saving}
      change={next => { setSaving(true); setTimeout(() => { setValue(next); setSaving(false); }, 150); }} /></TooltipProvider>;
  }
  createRoot(document.getElementById("root")).render(<Host />);
`;

test("choosing an access level with Enter leaves focus on the menu's trigger", async t => {
  const result = await runFixture(t, { name: "chat-access", fixture, script: `
    await wait(300);
    await read(() => document.querySelector(".chat-access-trigger").focus());
    web.sendInputEvent({ type: "keyDown", keyCode: "Enter" });
    await wait(300);
    web.sendInputEvent({ type: "keyDown", keyCode: "Down" });
    web.sendInputEvent({ type: "keyDown", keyCode: "Enter" });
    await wait(700);
    done(await read(() => ({ menuClosed: !document.querySelector("[role=menu]"), trigger: document.activeElement?.classList.contains("chat-access-trigger") === true,
      active: document.activeElement?.tagName, label: document.querySelector(".chat-access-trigger")?.getAttribute("aria-label") })));` });
  assert.deepEqual(result, { menuClosed: true, trigger: true, active: "BUTTON", label: result.label });
  assert.doesNotMatch(result.label, /Access: Ask/, "the access really changed");
});
