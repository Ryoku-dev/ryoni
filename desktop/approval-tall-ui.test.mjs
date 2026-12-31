// A very long ask: the answer buttons stay on screen and the whole text can be scrolled to (issue 20).
// Run with node --test approval-tall-ui.test.mjs in an isolated virtual display.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { runFixture } from "./electron-fixture.mjs";

const view = body => `
  import { createRoot } from "react-dom/client";
  import { ConversationApprovalNotice } from "./src/components/conversation-approval";
  import { Inbox } from "./src/components/inbox";
  import { OmpDialogView } from "./src/components/chat/dialog";
  import { TooltipProvider } from "./src/ui/tooltip";
  import "./src/styles.css";
  import "./src/components/chat/chats.css";
  const noop = () => {};
  const script = Array.from({ length: 900 }, (_, i) => "echo step " + i + " of the game launcher").join("\\n") + "\\necho LAST-LINE";
  const write = "Allow tool: write\\nArguments: " + JSON.stringify({ path: "/home/a/launch.sh", content: script });
  const bash = "Allow tool: bash\\nArguments: " + script;
  const ask = detail => ({ id: "ask", action: "tool", target: "Lena", origin: { id: "t", title: "Lena › Game", kind: "bot" }, detail });
  const page = children => createRoot(document.getElementById("root")).render(<TooltipProvider delay={0}>{children}</TooltipProvider>);
  ${body}
`;

// Every card in turn: is the yes button on screen as it opens, and does the last line come into view by scrolling?
const measure = name => `
  await wait(600);
  const before = await read(() => {
    const yes = [...document.querySelectorAll("button")].find(b => /^(Allow once|Approve)$/.test(b.textContent.trim()));
    const box = yes?.getBoundingClientRect();
    return { yes: !!box && box.top >= 0 && box.bottom <= innerHeight, bottom: box && Math.round(box.bottom), height: innerHeight,
      pageScrolls: document.scrollingElement.scrollHeight > innerHeight };
  });
  const shot = (await web.capturePage()).toPNG().toString("base64");
  const after = await read(() => {
    const scroll = [...document.querySelectorAll("*")].filter(el => el.scrollHeight > el.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(el).overflowY));
    const holds = scroll.filter(el => el.textContent.includes("LAST-LINE"));
    for (const el of holds) el.scrollTop = el.scrollHeight;
    const last = [...document.querySelectorAll("code, .conversation-approval-detail, .omp-dialog-description, .omp-dialog-title h3")].find(el => el.textContent.includes("LAST-LINE"));
    const range = document.createRange(), node = last.lastChild;
    range.setStart(node, node.textContent.indexOf("LAST-LINE")); range.setEnd(node, node.textContent.length);
    const line = range.getBoundingClientRect(), inner = holds.at(-1)?.getBoundingClientRect();
    return { boxes: holds.length, seen: !!inner && line.top >= inner.top - 1 && line.bottom <= inner.bottom + 1 && line.bottom <= innerHeight };
  });
  const end = (await web.capturePage()).toPNG().toString("base64");
  done({ name: "${name}", before, after, shot, end });
`;

const cases = {
  "bot-chat-write": `page(<div style={{ height: "100vh", display: "flex", flexDirection: "column" }}><div style={{ flex: 1, minHeight: 0 }} />
    <div className="composer-footer"><ConversationApprovalNotice inline approval={ask(write)} count={1} call={async () => undefined} onApproved={noop} /><div style={{ height: 96 }} /></div></div>);`,
  "bot-chat-command": `page(<div style={{ height: "100vh", display: "flex", flexDirection: "column" }}><div style={{ flex: 1, minHeight: 0 }} />
    <div className="composer-footer"><ConversationApprovalNotice inline approval={ask(bash)} count={1} call={async () => undefined} onApproved={noop} /><div style={{ height: 96 }} /></div></div>);`,
  "inbox-write": `page(<div style={{ height: "100vh" }}><Inbox workspace={{ bots: [], threads: [], teams: [], tasks: [], runs: [], goals: [] }} active={[]} approvals={[ask(write)]} chats={[]}
    call={async () => undefined} approved={noop} openTask={noop} openGoal={noop} openThread={noop} start={noop} finish={noop} dismiss={noop} /></div>);`,
  "chat-dialog": `page(<div style={{ height: "100vh", display: "flex", flexDirection: "column", justifyContent: "flex-end" }}><div className="omp-active-dialog">
    <OmpDialogView ryoni dialog={{ id: "d", kind: "select", approval: true, title: "Allow tool: write", text: write.slice(write.indexOf("\\n") + 1), options: ["Approve Once", "Approve for This Chat", "Deny"] }}
      answer={async () => undefined} openLink={noop} /></div></div>);`,
  // OMP puts the whole ask in the title and sends no message.
  "omp-dialog": `page(<div style={{ height: "100vh", display: "flex", flexDirection: "column", justifyContent: "flex-end" }}><div className="omp-active-dialog">
    <OmpDialogView dialog={{ id: "d", kind: "select", approval: true, title: "Allow tool: bash\\nCommand: " + script, options: ["Approve", "Deny"] }}
      answer={async () => undefined} openLink={noop} /></div></div>);`,
};

for (const [name, body] of Object.entries(cases)) test(`a very long ask leaves Allow on screen: ${name}`, async t => {
  // 1366×768 is the screen of the report.
  const result = await runFixture(t, { name: "approval-tall", width: 1366, height: 768, fixture: view(body), script: measure(name) });
  if (process.env.RYONI_CAPTURE) for (const [part, png] of [["open", result.shot], ["end", result.end]])
    await writeFile(join(process.env.RYONI_CAPTURE, `${name}-${part}.png`), Buffer.from(png, "base64"));
  assert.ok(result.before.yes, "Allow is on screen: " + JSON.stringify(result.before));
  assert.ok(result.after.boxes && result.after.seen, "the last line can be scrolled to: " + JSON.stringify(result.after));
});
