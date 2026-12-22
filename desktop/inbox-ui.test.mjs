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
    done(await read(() => [...document.querySelectorAll(".inbox-actions button")].map(b => ({ variant: b.dataset.variant, text: b.textContent.trim(), icon: !!b.querySelector("svg") }))));` });
  assert.deepEqual(buttons.filter(button => button.variant === "default").map(button => button.text), ["Allow once"]);
  assert.deepEqual(buttons.filter(button => button.icon).map(button => button.text), [], "Retry and Done carry no icon");
  assert.ok(buttons.some(button => button.text === "Done") && buttons.some(button => button.text === "Retry"));
});
