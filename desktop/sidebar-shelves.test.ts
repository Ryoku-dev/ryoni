// The sidebar must account for every chat: the ones its project filter hides get a line, and a
// shelf that holds chats always shows its header and count.
import "./sidebar-dom-stub";
import { strict as assert } from "node:assert";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { OmpProjectSidebar } from "./src/components/projects/project-sidebar";
import type { OmpChat } from "./src/chat/chat-api";

const hour = 3_600_000, day = 24 * hour, now = Date.now();
const home = "/home/lena";
// The same nine chats the sandbox seed plus a tester leave behind.
const chat = (title: string, cwd: string, age: number, local = false): OmpChat => ({ id: `chat-${title.replace(/\W+/g, "-").toLowerCase()}`, title, cwd, updated: now - age, local });
const chats = [
  chat("Fix the sidebar focus trap", "/p/atlas", 2 * hour), chat("Nightly build notes", "/p/atlas", 5 * hour),
  chat("Rewrite the FAQ", "/p/beacon", 8 * hour), chat("Weekend errands", home, 3 * hour, true),
  chat("Trip budget for February", "/p/garden", 31 * day),
];
const render = (scope: string | null | undefined, states = {}, activity = {}, kind: "chat" | "code" = "code") => renderToStaticMarkup(createElement(OmpProjectSidebar, {
  kind, chats, drafts: {}, registered: ["/p/atlas", "/p/beacon", "/p/garden"], hidden: [], states, activity, autoSettleDays: 1,
  query: "", setQuery() {}, search: { current: null }, selected: "", scope, chooseScope() {}, chooseChat() {}, copyThread() {},
  organize: async () => true, removeChats() {}, refresh() {}, loading: false, creating: false, create() {}, addFolder() {},
  clone() {}, createProject() {}, hide() {}, open: false, close() {}, projectInfo: async () => undefined,
}));
const titles = (html: string) => [...html.matchAll(/omp-thread-title">([^<]*)</g)].map(match => match[1]);

test("a project filter says how many chats it hides and offers them", () => {
  const html = render("/p/atlas");
  assert.deepEqual(titles(html).sort(), ["Fix the sidebar focus trap", "Nightly build notes"].sort());
  assert.match(html, /3 chats in other projects/);
});

test("with every project shown nothing is hidden and the Settled shelf names its count", () => {
  const html = render(undefined);
  assert.equal(titles(html).length, 4, "four chats are active; the settled one sits on its shelf");
  assert.match(html, /<span>Settled<\/span><small>1<\/small>/);
  assert.doesNotMatch(html, /in other projects/);
});

test("a running chat keeps its place and shows a dot instead of opening a Working shelf", () => {
  const before = render("/p/atlas");
  const running = render("/p/atlas", {}, { "chat-nightly-build-notes": { working: true, changedAt: now } });
  assert.doesNotMatch(running, /<span>Working<\/span>/);
  assert.deepEqual(titles(running), titles(before), "no row moves when a run starts");
  assert.equal(running.match(/aria-label="Working"/g)?.length, 1, "the running chat shows a progress dot");
  assert.equal(before.match(/aria-label="Working"/g)?.length ?? 0, 0);
});

test("Chat lists earlier topics right under the current one, Code keeps Settled at the bottom", () => {
  const chat = render(null, {}, {}, "chat"), earlier = render(null, { "chat-weekend-errands": { settledAt: now } }, {}, "chat");
  assert.doesNotMatch(chat, /Earlier topics/);
  assert.ok(earlier.indexOf("Earlier topics") > 0 && earlier.indexOf("Earlier topics") < earlier.indexOf("omp-sidebar-dock"));
  const code = render(undefined);
  assert.ok(code.indexOf("<span>Settled") > code.indexOf("omp-sidebar-dock"));
});

test("a pinned chat leads the active list, keeps out of Settled and says it is pinned", () => {
  const pinned = render(undefined, { "chat-rewrite-the-faq": { pinnedAt: now }, "chat-trip-budget-for-february": { pinnedAt: now } });
  assert.deepEqual(titles(pinned).slice(0, 2), ["Rewrite the FAQ", "Trip budget for February"], "pinned first, newest of them on top");
  assert.equal(titles(pinned).length, 5, "a pinned old chat stays active");
  assert.equal(pinned.match(/aria-label="Pinned"/g)?.length, 2);
  assert.equal(titles(render(undefined))[0], "Fix the sidebar focus trap", "without pins the newest leads");
});
