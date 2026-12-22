// Run with node --test inbox-ui.test.mjs in an isolated virtual display.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runFixture } from "./electron-fixture.mjs";

const fixture = `
  import { createRoot } from "react-dom/client";
  import { Inbox } from "./src/components/inbox";
  import { TooltipProvider } from "./src/ui/tooltip";
  import "./src/styles.css";
  const noop = () => {};
  const task = (id, status) => ({ id, botId: "bot", title: "Task " + id, detail: "", status });
  const workspace = {
    bots: [], threads: [], teams: [], tasks: [task("review", "review"), task("broke", "review")],
    runs: [{ id: "run", botId: "bot", taskId: "broke", threadId: "t", at: 1, failed: true }],
    goals: [{ id: "goal", title: "A goal", status: "paused", reason: "Out of budget" }],
  };
  const approval = { id: "ask", action: "tool", origin: { id: "chat", title: "A chat", kind: "project" }, target: "Run a command", detail: "ls" };
  createRoot(document.getElementById("root")).render(<TooltipProvider delay={0}>
    <Inbox workspace={workspace} active={[]} approvals={[approval]} chats={[{ id: "waiting", title: "Waiting" }]} call={async () => undefined}
      approved={noop} openTask={noop} openGoal={noop} openThread={noop} start={noop} finish={noop} dismiss={noop} /></TooltipProvider>);
`;

test("an inbox row asks for one decision: only the answer is accent, and no action wears an icon", async t => {
  const buttons = await runFixture(t, { name: "inbox", fixture, script: `
    await wait(400);
    done(await read(() => [...document.querySelectorAll(".inbox-actions")].flatMap(row => [...row.querySelectorAll("button")].map(b => ({ variant: b.dataset.variant, text: b.textContent.trim(), icon: !!b.querySelector("svg"), row: [...document.querySelectorAll(".inbox-actions")].indexOf(row) })))));` });
  const solid = {};
  for (const button of buttons) if (button.variant === "default") solid[button.row] = (solid[button.row] ?? 0) + 1;
  assert.ok(Object.keys(solid).length >= 4, "every row has a solid main action");
  assert.ok(Object.values(solid).every(count => count === 1), "one solid button per row");
  assert.ok(buttons.every(button => button.variant !== "outline"), "no outline weight left in the inbox");
  assert.ok(buttons.filter(button => button.variant === "default").some(button => button.text === "Allow once"));
  assert.deepEqual(buttons.filter(button => button.icon).map(button => button.text), [], "Retry and Done carry no icon");
  assert.ok(buttons.some(button => button.text === "Done") && buttons.some(button => button.text === "Retry"));
});

test("the sign-in card keeps one solid button", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("./src/components/provider-connections.tsx", import.meta.url), "utf8");
  assert.match(source, /variant=\{flow\?\.browserUrl \? "ghost-muted" : "default"\}.*>\{flow \? "Try again"/);
});
