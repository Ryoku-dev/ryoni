import { strict as assert } from "node:assert";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentBrowserProgress, AgentBrowserState, agentBrowserWork, browserPageAddress } from "./src/components/visual-agent-state";
import type { OmpActivity } from "./src/chat/transcript-api";
import { agentReads, opensForReading, panelReads, readAddress } from "./src/lib/agent-reading";
import type { VisualBrowserReply, VisualBrowserState } from "./src/visual-browser-api";

const url = "https://steamdb.info/app/367520/screenshots/";
const running: OmpActivity = { id: "open", kind: "tool", name: "ryoni_browser", visual: "browser", state: "running", summary: "open · steamdb.info" };
const controls = { retry: () => {}, takeControl: () => {}, close: () => {} };
const render = (props: Partial<Parameters<typeof AgentBrowserState>[0]> = {}) =>
  renderToStaticMarkup(createElement(AgentBrowserState, { ...controls, ...props }));

const errors: { problem: NonNullable<VisualBrowserReply["problem"]>; sentence: string; action?: string }[] = [
  { problem: { reason: "The page did not respond.", url }, sentence: "The page did not respond.", action: "Try again" },
  { problem: { kind: "blocked", reason: "Blocked", url }, sentence: "steamdb.info blocked the agent. Take control to continue, or close.", action: "Take control" },
  { problem: { kind: "missing", reason: "Visual Browser needs Chromium. Install Chromium or set RYONI_CHROMIUM.", url }, sentence: "Visual Browser needs Chromium. Install Chromium or set RYONI_CHROMIUM." },
  { problem: { kind: "closed", reason: "Chromium stopped unexpectedly.", url }, sentence: "The browser closed. Open it again to continue.", action: "Start again" },
];

for (const { problem, sentence, action } of errors) {
  test(`the ${problem.kind ?? "failed open"} state says what happened and how to recover`, () => {
    const html = render({ problem, framed: problem.kind === "blocked" });
    assert.ok(html.includes(`<strong role="alert">${sentence}</strong>`));
    assert.match(html, /<button[^>]*>Close<\/button>/u);
    if (action) assert.ok(html.includes(`>${action}</button>`));
    else assert.doesNotMatch(html, /Try again|Take control|Start again/u);
    assert.doesNotMatch(html, /Browse with your agent|role="progressbar"/u);
  });
}

test("only a running agent step shows progress; an older frame gets a chip", () => {
  const work = agentBrowserWork(running, undefined, false);
  assert.deepEqual(work, { label: "Opening steamdb.info…", host: "steamdb.info" });
  assert.match(render({ work }), /<strong>Opening steamdb\.info…<\/strong>/u);
  assert.match(render({ work, framed: true }), /data-placement="chip"/u);
  assert.match(renderToStaticMarkup(createElement(AgentBrowserProgress, { work })), /role="progressbar"/u);
  const complete = { ...running, state: "complete" } as const;
  const idle = agentBrowserWork(complete, undefined, false);
  assert.equal(renderToStaticMarkup(createElement(AgentBrowserProgress, { work: idle })), "");
  assert.doesNotMatch(render({ agent: complete, userOpened: true }), /Browse with your agent/u);
  assert.equal(agentBrowserWork({ ...running, summary: "snapshot" }, undefined, false), undefined);
  assert.deepEqual(agentBrowserWork(undefined, { action: "new", url }, false), work);
});

test("only a user-opened empty panel shows the invitation", () => {
  assert.match(render({ userOpened: true }), /<strong>Browse with your agent<\/strong>/u);
  assert.doesNotMatch(render({ userOpened: false }), /Browse with your agent/u);
});

test("about:blank has no viewable address, even with a frame payload", () => {
  const state: VisualBrowserState = { active: "tab", tabs: [{ id: "tab", url: "about:blank", title: "New tab" }],
    viewport: "fit", control: "user", width: 1280, height: 800, revision: 1, frame: "stale" };
  assert.equal(browserPageAddress(state), "");
  assert.equal(browserPageAddress({ ...state, tabs: [{ ...state.tabs[0], url }] }), url);
  const html = render({ blank: true, userOpened: true });
  assert.match(html, /<strong>New tab\. Enter an address above\.<\/strong>/u);
  assert.doesNotMatch(html, /<img|Browse with your agent/u);
});

const read = (id: string, address: string, extra: Partial<OmpActivity> = {}): OmpActivity => ({ id, kind: "tool", name: "web_read", state: "complete", summary: address,
  page: { url: address, title: `Title of ${id}`, site: new URL(address).hostname }, ...extra });

test("the pages of a turn are listed in order, whatever row they sit in", () => {
  const rows: OmpActivity[] = [read("one", "https://mozilla.org/firefox/notes"),
    { id: "search", kind: "tool", name: "web_search", state: "complete" },
    { id: "task", kind: "subagent", name: "task", state: "complete", children: [read("two", "https://example.com/two")] },
    { id: "pics", kind: "tool", name: "web_images", state: "complete", summary: "a game", gallery: [{ title: "a", page: "https://example.com/p", thumb: { id: "a".repeat(64), mimeType: "image/png", bytes: 1, name: "a" } as never }] }];
  assert.deepEqual(agentReads(rows).map(row => row.id), ["one", "two"], "searching alone is not a page read, and pictures are drawn in the chat");
  assert.equal(opensForReading(rows), undefined, "a quick read draws nothing in the browser, so it does not open the panel");
  assert.equal(opensForReading([]), undefined);
  assert.equal(readAddress(rows[0]), "https://mozilla.org/firefox/notes");
  const step = (summary: string): OmpActivity => ({ id: summary, kind: "tool", name: "web_browse", state: "complete", summary });
  assert.deepEqual(agentReads([step("open · https://example.com/x"), step("click · e3")]).map(row => row.id), ["open · https://example.com/x"], "only a step that opened a page");
  assert.equal(opensForReading([rows[0], step("open · https://example.com/x")])?.id, "open · https://example.com/x", "a browse step still opens it");
});

test("a read with no title is listed by its page, not by the bare domain twice", () => {
  const bare = (id: string, address: string) => read(id, address, { page: undefined });
  const html = renderToStaticMarkup(createElement(AgentBrowserState, { ...controls,
    reads: [bare("a", "https://example.com/guide/start"), bare("b", "https://example.com/guide/end")] }));
  assert.match(html, />example\.com\/guide\/start</u);
  assert.match(html, />example\.com\/guide\/end</u);
});

test("the panel shows the page the agent read, marks it, and keeps the turn's pages to step back through", () => {
  const reads = [read("one", "https://mozilla.org/firefox/notes"), read("two", "https://example.com/two")];
  const html = renderToStaticMarkup(createElement(AgentBrowserState, { ...controls, reads }));
  assert.doesNotMatch(html, /Browse with your agent|Open a page here/u, "the empty invitation does not show while pages were read");
  assert.match(html, /Read by the agent/u);
  assert.match(html, /Title of two/u, "the newest page is in front");
  assert.match(html, /aria-label="Pages the agent read"/u);
  assert.match(html, /Title of one/u, "and the first is one step back");
});

test("a read that failed says why in one line, and a running one says it is reading", () => {
  const failed = read("bad", "https://example.com/bad", { state: "error", page: undefined, error: "example.com answered 403." });
  assert.match(renderToStaticMarkup(createElement(AgentBrowserState, { ...controls, reads: [failed] })), /example\.com answered 403\./u);
  const going = read("go", "https://example.com/go", { state: "running", page: undefined });
  assert.match(renderToStaticMarkup(createElement(AgentBrowserState, { ...controls, reads: [going] })), /Reading example\.com/u);
});

test("while the agent works with nothing read yet, the panel does not invite the owner to browse", () => {
  const html = renderToStaticMarkup(createElement(AgentBrowserState, { ...controls, userOpened: true, busy: true }));
  assert.doesNotMatch(html, /Browse with your agent|Open a page here/u);
  assert.match(html, /The agent is working/u);
});

test("a panel the owner opened shows no read from an earlier turn, and a live turn still shows its own", () => {
  const old = [{ activity: [read("old", "https://mozilla.org/firefox/notes")] }];
  assert.deepEqual(panelReads(undefined, old, true), [], "the owner browses, so the invitation shows");
  assert.deepEqual(panelReads([], old, false).map(row => row.id), ["old"], "an agent-opened panel keeps the last answer's pages");
  assert.deepEqual(panelReads([read("now", "https://example.com/now")], old, true).map(row => row.id), ["now"], "this turn's reads always show");
});

test("a picture search stays in the chat: it opens no panel and draws no second grid", () => {
  const thumb = { id: "a".repeat(64), mimeType: "image/png", bytes: 1, name: "a" } as never;
  const pics: OmpActivity = { id: "pics", kind: "tool", name: "web_images", state: "complete", summary: "a game",
    gallery: [{ title: "Cover art", page: "https://example.com/p", thumb }] };
  assert.equal(opensForReading([pics]), undefined);
  assert.deepEqual(agentReads([{ ...pics, state: "running", gallery: undefined }]), [], "a search that found nothing opens nothing");
  const html = renderToStaticMarkup(createElement(AgentBrowserState, { ...controls, reads: agentReads([pics]) }));
  assert.doesNotMatch(html, /Cover art/u);
});
