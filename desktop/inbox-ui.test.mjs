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

test("an Inbox routine result is one row: Open is solid, Done is quiet and clears it", async t => {
  const result = await runFixture(t, { name: "inbox-result", fixture: `
    import { createRoot } from "react-dom/client";
    import { useState } from "react";
    import { Inbox } from "./src/components/inbox";
    import { TooltipProvider } from "./src/ui/tooltip";
    import "./src/styles.css";
    window.log = [];
    const thread = { id: "run-thread", botId: "bot", title: "Digest", messages: [{ id: "m", role: "bot", text: "Three things changed overnight.", at: 2 }] };
    function App() {
      const [runs, setRuns] = useState([{ id: "m", botId: "bot", taskId: "t", threadId: "run-thread", at: 2, inbox: true }]);
      const workspace = { bots: [], threads: [thread], teams: [], goals: [], routines: [], runs,
        tasks: [{ id: "t", botId: "bot", title: "Morning digest", detail: "", status: "review" }] };
      return <TooltipProvider delay={0}><Inbox workspace={workspace} active={[]} approvals={[]} chats={[]} call={async () => undefined}
        approved={() => {}} openTask={() => {}} openGoal={() => {}} openThread={id => window.log.push("open " + id)} start={() => {}} finish={() => {}}
        dismiss={run => setRuns(rows => rows.map(row => row.id === run.id ? { ...row, seen: true } : row))} /></TooltipProvider>;
    }
    createRoot(document.getElementById("root")).render(<App />);
  `, script: `
    await wait(400);
    const rows = () => read(() => [...document.querySelectorAll("li.inbox-row")].map(li => ({ title: li.querySelector("strong").textContent, text: li.textContent,
      buttons: [...li.querySelectorAll(".inbox-actions button")].map(b => ({ variant: b.dataset.variant, text: b.textContent.trim() })) })));
    const before = await rows();
    await read(() => [...document.querySelectorAll(".inbox-actions button")].find(b => b.textContent.trim() === "Open").click());
    const log = await read(() => window.log);
    await read(() => [...document.querySelectorAll(".inbox-actions button")].find(b => b.textContent.trim() === "Done").click());
    await wait(200);
    done({ before, log, after: await rows() });` });
  assert.equal(result.before.length, 1);
  assert.equal(result.before[0].title, "Morning digest");
  assert.match(result.before[0].text, /Three things changed overnight/);
  assert.deepEqual(result.before[0].buttons.map(b => [b.text, b.variant === "default"]), [["Done", false], ["Open", true]]);
  assert.deepEqual(result.log, ["open run-thread"], "Open goes to the run's own conversation");
  assert.deepEqual(result.after, [], "Done removes the row");
});

test("the sign-in card keeps one solid button", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("./src/components/provider-connections.tsx", import.meta.url), "utf8");
  assert.match(source, /variant=\{flow\?\.browserUrl \? "ghost-muted" : "default"\}.*>\{flow \? "Try again"/);
});
