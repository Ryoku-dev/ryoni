// A new Chat topic can pick another installed agent: the hook keeps the choice, and the
// composer really shows the harness menu. Both run in an isolated Electron profile.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runFixture } from "./electron-fixture.mjs";

const shots = process.env.RYONI_SHOTS ?? "";

const harnessApi = `
const row = (id, enabled, models) => ({ id, installed: true, enabled, connections: [], models });
const snapshot = () => ({ defaultHarness: "omp", harnesses: [
  row("ryoni", true, [{ provider: "pool", id: "default", name: "Default" }]),
  row("omp", true, []),
  row("opencode", !window.off, [{ provider: "opencode", id: "big-pickle", name: "Big Pickle" }]),
] });
`;

const until = `const until = async fn => { for (let at = 0; at < 80; at++) { if (await read(fn)) return true; await wait(50); } return false; };`;

test("useNewChat runs a Chat topic on the chosen agent", async t => {
  const fixture = `
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { useNewChat } from "./src/components/chat/new-chat";
import { useHarnesses } from "./src/harness/use-harnesses";
${harnessApi}
window.log = [];
const call = async (action) => {
  if (action.op === "omp-chat-new") { window.log.push({ op: action.op, harness: action.harness, model: action.model ?? null }); return { ompNewChat: { id: "made", local: true, harness: action.harness } }; }
  if (action.op === "omp-model-picker") return { ompModelPicker: { rows: [], total: 0 } };
  return snapshot();
};
function Draft() {
  const found = useHarnesses(call, true);
  window.refresh = () => found.request({ op: "harnesses", refresh: true });
  window.draft = useNewChat(call, true, { kind: "chat" });
  return createElement("div");
}
window.mount = () => {
  (window.roots ??= []).splice(0).forEach(r => r.unmount());
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  (window.roots ??= []).push(root);
  root.render(createElement(Draft));
};
window.mount();
`;
  const script = `
    ${until}
    const got = {};
    got.load = await until(() => window.draft?.harnesses?.length === 3);
    got.startsOn = await read(() => window.draft.harness);
    await read(() => window.draft.choose("opencode"));
    got.chosen = await until(() => window.draft.harness === "opencode");
    got.agentModel = await read(() => window.draft.model?.id ?? null);
    await read(() => window.draft.start());
    got.started = await until(() => window.log.length === 1);
    got.newHarness = await read(() => window.log[0].harness);
    got.newModel = await read(() => window.log[0].model);
    await read(() => window.mount());
    got.remountKeeps = await until(() => window.draft.harness === "opencode");
    await read(() => { window.off = true; });
    await read(() => window.refresh());
    got.offFallsBack = await until(() => window.draft.harness === "ryoni");
    await read(() => { localStorage.clear(); window.off = false; });
    await read(() => window.refresh());
    await until(() => window.draft?.harnesses?.find(r => r.id === "opencode")?.enabled === true);
    await read(() => window.mount());
    got.freshDefault = await until(() => window.draft?.harness === "ryoni") && await read(() => window.draft.harness);
    done(got);
  `;
  const got = await runFixture(t, { fixture, script, name: "chat-agent-hook" });
  assert.deepEqual(got, {
    load: true, startsOn: "ryoni", chosen: true, agentModel: "big-pickle",
    started: true, newHarness: "opencode", newModel: null, remountKeeps: true,
    offFallsBack: true, freshDefault: "ryoni",
  }, "the chat draft picks, keeps and falls back on agents; the request carries no ryoni model");
});

test("a new Chat topic shows the harness menu and starts on OpenCode", async t => {
  const fixture = `
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { OmpChatsView } from "./src/components/chat/chats";
import { TooltipProvider } from "./src/ui/tooltip";
import { initialWorkspace } from "./src/fixtures";
import "./src/styles.css";
${harnessApi}
const noop = () => {};
const bots = { workspace: initialWorkspace(), working: [], approvals: [], openMap: noop, openTask: noop,
  openBot: noop, openThread: noop, openTeam: noop, newChat: noop, discuss: noop, newGoal: noop,
  openWork: noop, openTeams: noop, createBot: noop, search: noop };
const actions = [];
const call = async (action) => {
  if (action.op === "omp-chats") return { ompChats: [] };
  if (action.op === "omp-chat-new") {
    actions.push({ op: action.op, harness: action.harness, model: action.model ?? null });
    window.log = actions;
    return { ompNewChat: { id: "oc-1", title: "New conversation", local: true, updated: 1, harness: action.harness } };
  }
  if (action.op === "omp-model-picker") return { ompModelPicker: { rows: [], total: 0 } };
  return snapshot();
};
const host = document.createElement("div");
document.body.append(host);
let root;
window.log = [];
function render(selected) {
  (root ??= createRoot(host)).render(createElement(TooltipProvider, null, createElement(OmpChatsView, {
    kind: "chat", call, selected, select: render, newChat: !selected, newChatStarted: noop,
    clearLinkedChat: noop, onProject: noop, onSettings: noop, schedule: noop, bots,
    waitingForApproval: false, asked: [], onApproved: noop,
  })));
}
render("");
`;
  const script = `
    const { writeFileSync } = require("node:fs"); const { join } = require("node:path");
    const shots = ${JSON.stringify(shots)};
    ${until}
    const got = {};
    got.menuShown = await until(() => !!document.querySelector(".omp-composer .new-chat-harness"));
    got.trigger = await read(() => document.querySelector(".new-chat-harness")?.textContent ?? null);
    // A cold xvfb window commits its first frame only after a state change; fill the draft once.
    await read(() => [...document.querySelectorAll(".new-chat-welcome button")].find(b => b.textContent.includes("Help me write a short email"))?.click());
    await until(() => !!document.querySelector(".omp-composer button[type=submit]"));
    await wait(500); // let the commit settle before the menu opens on top of it
    await read(() => document.querySelector(".new-chat-harness")?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerType: "mouse" })));
    got.menuOpens = await until(() => !!document.querySelector(".new-chat-harness-menu [role=menuitem]"));
    if (shots) {
      let png = null;
      for (let at = 0; at < 16; at++) { // the first painted frame lands late in a cold xvfb window; a blank one is a few KB
        win.setContentSize(1200 - at % 2 * 20, 820);
        await wait(450);
        png = (await web.capturePage()).toPNG();
        if (png.length > 100_000) break;
      }
      writeFileSync(join(shots, "chat-agent-menu.png"), png);
    }
    got.items = await read(() => [...document.querySelectorAll(".new-chat-harness-menu [role=menuitem]")].map(el => el.textContent.trim()));
    await read(() => [...document.querySelectorAll(".new-chat-harness-menu [role=menuitem]")].find(el => el.textContent.trim() === "OpenCode")?.click());
    got.chosen = await until(() => document.querySelector(".new-chat-harness")?.textContent.includes("OpenCode"));
    await win.setContentSize(600, 800);
    await wait(500);
    got.narrow = await read(() => {
      const b = document.querySelector(".new-chat-harness")?.getBoundingClientRect();
      if (!b) return false;
      const s = document.querySelector(".omp-composer button[type=submit]")?.getBoundingClientRect();
      const c = document.querySelector(".omp-composer").getBoundingClientRect();
      return document.documentElement.scrollWidth <= 600 && b.width > 20 && b.left >= c.left - 1 && b.right <= c.right + 1
        && (!s || !(s.left < b.right - 1 && b.left < s.right - 1 && s.top < b.bottom - 1 && b.top < s.bottom - 1));
    });
    if (shots) writeFileSync(join(shots, "chat-agent-narrow.png"), (await web.capturePage()).toPNG());
    await win.setContentSize(1200, 820);
    await wait(300);
    await read(() => [...document.querySelectorAll(".new-chat-welcome button")].find(b => b.textContent.includes("Help me write a short email"))?.click());
    got.typed = await until(() => !!document.querySelector(".omp-composer button[type=submit]"));
    await read(() => document.querySelector(".omp-composer button[type=submit]")?.click());
    got.started = await until(() => window.log.length === 1);
    got.newHarness = await read(() => window.log[0]?.harness ?? null);
    got.newModel = await read(() => window.log[0] && "model" in window.log[0] ? window.log[0].model : "absent");
    got.headerLabel = await until(() => document.querySelector(".agent-label")?.textContent.includes("OpenCode"));
    done(got);
  `;
  const got = await runFixture(t, { fixture, script, name: "chat-agent-view" });
  assert.equal(got.menuShown, true, "the composer of a new Chat topic shows the harness menu");
  assert.equal(got.trigger, "Ryoni", "the chat starts on Ryoni");
  assert.equal(got.menuOpens, true, "the menu opens");
  assert.ok(got.items.includes("OpenCode") && got.items.some(row => row.startsWith("Ryoni")), "the menu lists installed agents: " + JSON.stringify(got.items));
  assert.equal(got.chosen, true, "choosing OpenCode in the menu works");
  assert.equal(got.narrow, true, "at 600 px nothing is cut off and the menu does not overlap Send");
  assert.equal(got.typed, true);
  assert.equal(got.started, true);
  assert.equal(got.newHarness, "opencode", "the new topic runs on OpenCode");
  assert.equal(got.newModel, null, "no Ryoni model is sent to OpenCode");  assert.equal(got.headerLabel, true, "the header says which agent runs the chat");
});

test("a reply link opens its page where the panel has no chat browser", async t => {
  const fixture = `
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { OmpAnswerBody } from "./src/components/chat/transcript";
window.opened = [];
window.ryoni = { openDocumentLink: async url => { window.opened.push(url); return true; }, copyText: async value => { window.copied = value; return true; } };
const host = document.createElement("div");
document.body.append(host);
createRoot(host).render(createElement(OmpAnswerBody, { sources: [], text: "Read [the guide](https://example.org/guide?page=2#chapter-3) there." }));
`;
  const script = `
    ${until}
    const got = {};
    got.load = await until(() => !!document.querySelector(".omp-inline-source"));
    got.tip = await read(() => document.querySelector(".omp-inline-source")?.title ?? null);
    await read(() => document.querySelector(".omp-inline-source").click());
    got.opened = await read(() => window.opened);
    got.words = await read(() => document.querySelector(".message-content")?.textContent ?? null);
    got.copied = await until(() => !!document.querySelector(".inline-link-copy"));
    await read(() => document.querySelector(".inline-link-copy").click());
    got.copyLabel = await read(() => document.querySelector(".inline-link-copy")?.getAttribute("aria-label") ?? null);
    await until(() => window.copied ?? null);
    got.copied = await read(() => window.copied);
    done(got);
  `;
  const got = await runFixture(t, { fixture, script, name: "reply-link" });
  assert.equal(got.load, true, "the answer draws its link as a button");
  assert.equal(got.tip, "Open in your browser · https://example.org/guide?page=2#chapter-3 · Ryoni has not opened this page in this turn",
    "a page the turn never read is clickable and says so in the tooltip");
  assert.deepEqual(got.opened, ["https://example.org/guide?page=2#chapter-3"], "clicking it opens the whole address the reply wrote");
  assert.equal(got.copied, "https://example.org/guide?page=2#chapter-3", "the copy beside it copies that same address");
  assert.equal(got.copyLabel, "Copy link example.org", "and the copy sits beside it");
  assert.equal(got.words, "Read the guide there.", "nothing is added to the words");
});
