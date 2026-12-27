import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PageCard, PageCards } from "./src/components/chat/page-card";
import { WorkedFor } from "./src/components/chat/transcript";
import { readWhen } from "./src/lib/relative-time";
import { pageGroup, pageLabel } from "./src/lib/page-cards";
import { citedSources, citesIn, linksOwnAnswer, readSources, unreadOutlets } from "./src/lib/answer-sources";
import { uniqueShots } from "./src/lib/page-cards";
import { SourceSeen, SourceSnippet } from "./src/components/chat/source-facts";
import { opensPanel } from "./src/lib/visual-open";
import { foldTurns, labelsForActivity, stays } from "./src/lib/turn-fold";
import { actionPhrase, toolPhrase } from "./src/lib/tool-phrase";
import { LiveTurnStatus, describe as liveDetail } from "./src/components/live-turn-status";
import { OmpAnswerBody, SourceList } from "./src/components/chat/transcript";
import { ShownContext } from "./src/components/shown-media";
import type { OmpActivity, OmpPage, OmpSource } from "./src/chat/transcript-api";

const read = (id: string, page: Partial<OmpPage> = {}): OmpActivity => ({ id, name: "web_read", kind: "tool", state: "complete",
  page: { url: `https://93.184.216.34/${id}`, title: `Page ${id}`, ...page } });
const picks: OmpActivity = { id: "picks", name: "show_picks", kind: "tool", state: "complete",
  picks: [{ name: "Keychron V3", why: "Hot swappable under the budget." }] };

test("a finished read keeps its page card on screen", () => {
  assert.equal(stays(read("board")), true, "the card is what the owner came for");
  assert.equal(stays({ id: "bare", name: "web_read", kind: "tool", state: "complete" }), false, "a read with no card folds away");
  assert.equal(stays({ id: "broke", name: "web_read", kind: "tool", state: "error" }), true, "a failed read still shows");
  assert.equal(stays(read("blocked", { blocked: true })), true, "a blocked page keeps its card so the owner can open it");
});

test("a blocked card reports the refusal and shows its host once, without read time", () => {
  const row = read("blocked", { title: "93.184.216.34", blocked: true, blockedReason: "HTTP 429", readAt: new Date().toISOString() });
  const html = renderToStaticMarkup(createElement(PageCard, { row }));
  assert.match(html, />Blocked</u, "the card names the blocked state");
  assert.match(html, /HTTP 429/u, "the card gives the reason");
  assert.equal(html.match(/93\.184\.216\.34/gu)?.length, 1, "the host is shown once");
  assert.doesNotMatch(html, /Just read/u, "a refusal is not a completed read");
});

test("the reads of one turn sit together, open unless picks take the space", () => {
  const other: OmpActivity = { id: "shell", name: "bash", kind: "tool", state: "complete" };
  const group = pageGroup([read("a"), other, read("b"), picks]);
  assert.deepEqual(group.rows.map(row => row.id), ["a", "b"]);
  assert.deepEqual(group.rest.map(row => row.id), ["shell", "picks"], "the other steps stay where they were");
  assert.equal(group.open, false, "the picks are the answer, so the cards start folded");
  assert.equal(pageGroup([read("a"), read("b")]).open, true, "with no picks the cards are already open");
  assert.deepEqual(pageGroup([other]).rows, []);
});

test("a single read follows the fold rule when the turn has picks", () => {
  const { rows, open } = pageGroup([read("a"), picks]);
  const html = renderToStaticMarkup(createElement(PageCards, { rows, open }));
  assert.match(html, /<details class="omp-activity-group omp-pages">/u, "one read with picks starts folded");
  assert.match(html, /Read 1 page/u);
  assert.doesNotMatch(renderToStaticMarkup(createElement(PageCards, { rows, open: true })), /<details/u);
});

test("a page card reserves the picture well on the first paint", () => {
  const row = read("board", { image: { id: "a".repeat(64), mimeType: "image/png", name: "Board" } });
  assert.match(renderToStaticMarkup(createElement(PageCard, { row })), /class="omp-page-shot"/u,
    "the picture well is present before the image loads");
});

test("a date older than a week is not followed by ago", () => {
  const now = Date.parse("2026-12-21T12:00:00Z"), old = "2026-12-13T12:00:00Z";
  const date = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(Date.parse(old));
  assert.equal(readWhen(old, now), `Read ${date}`, "a calendar date is not a duration");
  assert.equal(readWhen("2026-12-20T12:00:00Z", now), "Read 1d ago");
});

test("the step row says how many pages were read", () => {
  assert.equal(pageLabel(1), "Read 1 page");
  assert.equal(pageLabel(3), "Read 3 pages");
});

test("searching, reading and picking in the chat never opens the side panel", () => {
  const step = (id: string, name: string, rest: Partial<OmpActivity> = {}): OmpActivity =>
    ({ id, name, kind: "tool", state: "running", ...rest }) as OmpActivity;
  const chat = [step("search", "web_search", { sources: [{ url: "https://93.184.216.34/a", title: "Boards" }] }),
    step("read", "web_read", { page: { url: "https://93.184.216.34/a", title: "Boards" } }),
    step("open", "web_browse", { summary: "open · https://93.184.216.34/a" }), step("opened", "web_browse", { summary: "open · https://93.184.216.34/a", state: "complete" }),
    step("walk", "web_browse", { summary: "click · e1-3" }), step("curl", "bash", { summary: "curl https://93.184.216.34/a", state: "complete" }),
    step("picks", "show_picks", { picks: [{ name: "Keychron V3", why: "Hot swappable." }] })];
  assert.equal(opensPanel(chat), undefined, "the work stays in the chat");
  assert.equal(opensPanel(undefined), undefined);
  assert.equal(opensPanel([]), undefined);
  assert.equal(opensPanel([step("images", "web_images", { summary: "open · steamdb.info", state: "complete" })]), undefined);
  assert.equal(opensPanel([step("name", "browser")]), undefined, "a row with no surface of its own opens nothing");
});

const browserStep = (summary?: string, state: OmpActivity["state"] = "running"): OmpActivity => ({
  id: "browser", name: "ryoni_browser", kind: "tool", visual: "browser", summary, state, startedAt: 1000,
});

test("the panel waits for the page, so it never opens on a bare link", () => {
  const opening = browserStep("open · steamdb.info"), complete = browserStep(opening.summary, "complete");
  assert.equal(opensPanel([opening]), undefined);
  assert.equal(opensPanel([complete]), complete);
  assert.equal(opensPanel([browserStep("new · steamdb.info", "complete")])?.id, "browser");
  assert.equal(opensPanel([{ ...opening, id: "parent", visual: undefined, children: [complete] }]), complete);
});

test("browser errors, hostless steps and non-opening pending steps never show the panel", () => {
  assert.equal(opensPanel([browserStep("open · steamdb.info", "error")]), undefined);
  assert.equal(opensPanel([browserStep("open · steamdb.info", "cancelled")]), undefined);
  for (const summary of [undefined, "open", "open · about:blank", "snapshot · steamdb.info", "tabs", "screenshot", "key", "open · https://example.org/path"]) {
    assert.equal(opensPanel([browserStep(summary)]), undefined);
    assert.equal(opensPanel([browserStep(summary, "complete")]), undefined);
  }
  assert.equal(opensPanel([browserStep("reload · steamdb.info")]), undefined);
  const screen = { ...browserStep(), id: "screen", name: "computer", visual: "computer" as const };
  assert.equal(opensPanel([screen]), screen);
});

test("a chat that waits for its model says only that, with no work clock", () => {
  const held = (props: object) => renderToStaticMarkup(createElement(LiveTurnStatus, { output: { busy: true, startedAt: Date.now() - 577_000, updatedAt: Date.now() - 577_000 }, ...props }));
  assert.match(held({}), /Working[^]*for 9m 37s[^]*No new output/);
  const dry = held({ retryAt: Date.now() + 600_000 });
  assert.match(dry, /Waiting for the model\. Trying again at \d/);
  assert.doesNotMatch(dry, /Working|No new output/);
  assert.doesNotMatch(dry, /Try now/, "a bot's chat has nothing to press");
  assert.match(held({ retryAt: Date.now() + 600_000, tryNow() {} }), /<button[^>]*>Try now<\/button>/);
});

test("the browser names the host in action and live status text", () => {
  assert.equal(actionPhrase("open · steamdb.info", true), "opening steamdb.info");
  assert.equal(actionPhrase("open · steamdb.info", false), "opened steamdb.info");
  const markup = renderToStaticMarkup(createElement(LiveTurnStatus, { output: { busy: true, streamActivity: [browserStep("open · steamdb.info")] } }));
  assert.match(markup, /Opening steamdb\.info<\/span>/u);
  assert.doesNotMatch(markup, /in the browser/u);
});

test("live status says Writing over a stale reasoning row, names the tool target, and never says Between updates", () => {
  const thinking: OmpActivity = { id: "t", kind: "reasoning", name: "thinking", state: "running" };
  assert.equal(liveDetail({ busy: true, stream: "Here is the plan", writing: true, updatedAt: 1, streamActivity: [thinking] }, 1), "Writing");
  // A later step reasons while the stream still holds the text of an earlier step.
  assert.equal(liveDetail({ busy: true, stream: "Here is the plan", writing: false, updatedAt: 1, streamActivity: [thinking] }, 1), "Thinking");
  assert.equal(liveDetail({ busy: true, streamActivity: [thinking] }, 1), "Thinking");
  const read: OmpActivity = { id: "r", kind: "tool", name: "read", state: "running", summary: "src/app.ts" };
  assert.equal(liveDetail({ busy: true, stream: "text", streamActivity: [read] }, 1), "Reading a file · src/app.ts");
  assert.equal(liveDetail({ busy: true, stream: "old text", updatedAt: 1 }, 8), "Waiting for the model");
});

test("the folded browser line counts unique sites and blocked sites, not steps", () => {
  const opened = browserStep("open · example.org", "complete");
  const reload = browserStep("reload · example.org", "complete");
  const blocked = { ...browserStep("open · steamdb.info", "error"), error: "steamdb.info blocked automated browsing." };
  assert.equal(labelsForActivity([opened, reload, browserStep("snapshot", "complete"), blocked]), "Visited 2 sites · 1 blocked");
  assert.equal(labelsForActivity([opened, reload]), "Visited 1 site");
  assert.equal(labelsForActivity([browserStep("open", "complete")]), "Used the browser");

  const [, work, visible] = foldTurns([
    { key: "asked", message: { id: "asked", role: "user", at: 100, text: "Open two pages" } },
    { key: "steps", activity: [opened, blocked] },
    { key: "answer", message: { id: "answer", role: "bot", at: 500, text: "One site blocked browsing." } },
  ]);
  assert.ok("worked" in work && "activity" in visible);
  assert.deepEqual(visible.activity, [blocked]);
  assert.deepEqual(work.browserRows, [blocked]);
  assert.equal(labelsForActivity([opened, ...work.browserRows], work.failed), "Visited 2 sites · 1 blocked");
});

test("a blocked-only turn shows a summary without folding the error", () => {
  const blocked = { ...browserStep("open · steamdb.info", "error"), error: "steamdb.info blocked automated browsing." };
  const [, work, visible] = foldTurns([
    { key: "asked", message: { id: "asked", role: "user", at: 100, text: "Open the page" } },
    { key: "step", activity: [blocked] },
    { key: "answer", message: { id: "answer", role: "bot", at: 500, text: "The site blocked browsing." } },
  ]);
  assert.ok("worked" in work && "activity" in visible);
  assert.deepEqual(visible.activity, [blocked]);
  assert.deepEqual(work.worked, []);
  const html = renderToStaticMarkup(createElement(WorkedFor, { ms: work.ms, items: work.browserRows, failed: work.failed, children: null }));
  assert.match(html, /Visited 1 site · 1 blocked/u);
  assert.doesNotMatch(html, /<details/u);
});

// A free model answered Lena's Firefox question with zero links, so every claim she would check sat
// behind a collapsed search row. The chips below come from the pages that turn already read.
const page = (host: string, title: string): OmpSource => ({ url: `https://${host}/${title.length}`, title });
const found: OmpActivity[] = [
  { id: "search", name: "web_search", kind: "tool", state: "complete",
    sources: [page("mozilla.org", "Firefox 145 release notes"), page("billiger.de", "Sennheiser Momentum 4 ab 169,90 EUR")] },
];

test("the pages a turn read are the only ones a chip may point at", () => {
  const sources = citedSources(found);
  assert.deepEqual(sources.map(s => s.title), ["Firefox 145 release notes", "Sennheiser Momentum 4 ab 169,90 EUR"]);
  assert.equal(citedSources([]).length, 0, "a turn that read nothing cites nothing");
  assert.deepEqual(citedSources([{ id: "broke", name: "web_search", kind: "tool", state: "error" }]), [], "a failed search has no pages");
  assert.deepEqual(citedSources([{ id: "pick", name: "show_picks", kind: "tool", state: "complete",
    picks: [{ name: "Keychron C2 Pro", why: "Hot swappable.", url: "https://93.184.216.34/board" }] }]).map(s => s.url),
  ["https://93.184.216.34/board"], "a pick card is a page the owner can check");
});

test("a paragraph names a source by its site or its title, and each is named once", () => {
  const sources = citedSources(found);
  assert.deepEqual(citesIn("The release notes on mozilla.org list the fixes.", sources, new Set()).map(s => s.url),
    [sources[0].url], "the site named in the sentence gets the chip");
  assert.deepEqual(citesIn("Firefox 145 came out on December 8, 2026.", sources, new Set()), [], "a claim with no site in it gets none");
  assert.deepEqual(citesIn("See the Firefox 145 release notes.", sources, new Set()).map(s => s.url), [sources[0].url],
    "naming the page's own title names the page");
  assert.deepEqual(citesIn("The board has a hot-swappable switch.", sources, new Set()), [], "words nobody put in a title match nothing");
  assert.deepEqual(citesIn("Firefox 145 release notes, again.", sources, new Set([sources[0].url])), [], "and a page cited once is not cited twice");
});

/** The words and tooltip of every link button in an answer, in order. */
const linkButtons = (html: string) => [...html.matchAll(/class="omp-inline-source"[^>]*title="([^"]*)"[^>]*>([^<]+)</gu)].map(hit => ({ tip: hit[1], label: hit[2] }));
const linkTargets = (html: string) => linkButtons(html).map(hit => hit.tip.split(" · ")[1]);

test("a link to a page this turn never read stays clickable and says it was not opened", () => {
  const sources = citedSources(found);
  const html = renderToStaticMarkup(createElement(ShownContext.Provider, { value: { browse() {}, async call() { return undefined; } } }, createElement(OmpAnswerBody, { sources,
    text: "See [the notes](https://mozilla.org/" + "Firefox 145 release notes".length + ") and [the rumour](https://example.net/unread)." })));
  assert.deepEqual(linkButtons(html), [
    { label: "the notes", tip: "Open in this chat’s browser · https://mozilla.org/25" },
    { label: "the rumour", tip: "Open in this chat’s browser · https://example.net/unread · Ryoni has not opened this page in this turn" },
  ], "a searched page is believed and an unread one is only doubted in its tooltip");
});

test("a link to this machine stays a link even when the turn read nothing", () => {
  const html = renderToStaticMarkup(createElement(ShownContext.Provider, { value: { browse() {}, async call() { return undefined; } } },
    createElement(OmpAnswerBody, { sources: [], text: "Open the [preview](http://127.0.0.1:5173/menu) or [docs](http://localhost:3000/). Not [this](http://127.0.0.1.evil.example/)." })));
  assert.match(html, /at 127\.0\.0\.1/u);
  assert.match(html, /at localhost/u);
  assert.doesNotMatch(html, /has not opened/u, "the dev server the bot started is the project's own page, never an invented one");
  assert.doesNotMatch(html, /evil\.example/u, "a host that only starts like a loopback address is still checked");
});

test("a turn that read nothing still links the web address it names", () => {
  const html = renderToStaticMarkup(createElement(OmpAnswerBody, { sources: [], text: "Buy [it](https://invented.example/x) now." }));
  assert.deepEqual(linkButtons(html), [{ label: "it", tip: "Open in your browser · https://invented.example/x · Ryoni has not opened this page in this turn" }],
    "the owner can read the page the answer sent them to, and the tooltip says Ryoni never did");
  assert.equal(html.replace(/<[^>]*>/gu, " ").replace(/\s+/gu, " ").trim(), "Buy it now.", "the caveat stays in the tooltip, never in the words");
});

test("a link that names one page among many opens that page", () => {
  const read = [{ url: "https://distrowatch.com/?newsid=13077", title: "DistroWatch Weekly, Issue 13077" }];
  const html = renderToStaticMarkup(createElement(ShownContext.Provider, { value: { browse() {}, async call() { return undefined; } } },
    createElement(OmpAnswerBody, { sources: read, text: "- [DistroWatch 13077](https://distrowatch.com/?newsid=13077)\n- [the video](https://www.youtube.com/watch?v=dQw4w9WgXcQ)\n- [the search](https://example.com/search?q=ryoni)" })));
  assert.deepEqual(linkTargets(html), ["https://distrowatch.com/?newsid=13077", "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "https://example.com/search?q=ryoni"],
    "a query is part of the page the answer named, so it is not thrown away");
  assert.deepEqual(linkButtons(html).map(hit => hit.tip), [
    "Open in this chat’s browser · https://distrowatch.com/?newsid=13077",
    "Open in this chat’s browser · https://www.youtube.com/watch?v=dQw4w9WgXcQ · Ryoni has not opened this page in this turn",
    "Open in this chat’s browser · https://example.com/search?q=ryoni · Ryoni has not opened this page in this turn",
  ], "the page this turn read is known by its query, and the two it never saw still say so");
});

test("a link whose query carries a credential opens the page alone", () => {
  const html = renderToStaticMarkup(createElement(ShownContext.Provider, { value: { browse() {}, async call() { return undefined; } } },
    createElement(OmpAnswerBody, { sources: [], text: "[reset](https://account.example/reset?token=abc12345) [file](https://cdn.example/f.zip?X-Amz-Credential=AKIAIOSFODNN7EXAMPLE) [callback](https://login.example/cb?code=xyz) [hidden](https://mail.example/next?go=%74oken%3Dabc12345) [cart](https://shop.example/cart?item=7)" })));
  assert.deepEqual(linkTargets(html), ["https://account.example/reset", "https://cdn.example/f.zip", "https://login.example/cb", "https://mail.example/next", "https://shop.example/cart?item=7"],
    "a named credential is cut, and a value hidden behind one encoding is still read as a credential");
});

test("a plain http page on the public web is a link and opens plainly", () => {
  const html = renderToStaticMarkup(createElement(ShownContext.Provider, { value: { browse() {}, async call() { return undefined; } } },
    createElement(OmpAnswerBody, { sources: [], text: "[news](http://example.org/news?d=3) [router](http://192.168.1.1/setup) [share](http://intranet.local/x) [dev](http://127.0.0.1:5173/menu?tab=2)" })));
  assert.deepEqual(linkTargets(html), ["http://example.org/news?d=3", "http://127.0.0.1:5173/menu?tab=2"],
    "a name on the public web opens over http, and a private address or a local name stays plain text");
});

test("every web link a reply lists opens its full address", () => {
  const html = renderToStaticMarkup(createElement(ShownContext.Provider, { value: { browse() {}, async call() { return undefined; } } },
    createElement(OmpAnswerBody, { sources: [], text: "- [ryoku.dev](https://ryoku.dev/)\n- [fosswire.org news](https://fosswire.org/news)" })));
  assert.deepEqual(linkButtons(html), [
    { label: "ryoku.dev", tip: "Open in this chat’s browser · https://ryoku.dev/ · Ryoni has not opened this page in this turn" },
    { label: "fosswire.org news", tip: "Open in this chat’s browser · https://fosswire.org/news · Ryoni has not opened this page in this turn" },
  ], "the labels the owner asked for are buttons on the full addresses behind them");
});

test("a chat with no browser opens a reply's link outside, with the copy beside it", () => {
  const html = renderToStaticMarkup(createElement(OmpAnswerBody, { sources: [], text: "Read [the guide](https://example.org/guide)." }));
  assert.deepEqual(linkButtons(html), [{ label: "the guide", tip: "Open in your browser · https://example.org/guide · Ryoni has not opened this page in this turn" }]);
  assert.match(html, /class="inline-link-copy"[^>]*aria-label="Copy link example\.org"/u, "copying the address is still one click away");
});

test("a saved bot reply keeps its chips and every link it holds", () => {
  const rows: OmpActivity[] = [...found, read("notes", { title: "Release notes", readAt: new Date().toISOString() })];
  const html = renderToStaticMarkup(createElement(OmpAnswerBody, { sources: citedSources(rows),
    text: "The release notes on 93.184.216.34 list the fixes.\n\n#12 · [Screenshot 1](https://github.com/user-attachments/assets/abc)" }));
  assert.match(html, /omp-citation/u, "the page the turn read is cited");
  assert.match(html, /class="omp-sources"/u);
  assert.deepEqual(linkButtons(html), [{ label: "Screenshot 1", tip: "Open in your browser · https://github.com/user-attachments/assets/abc · Ryoni has not opened this page in this turn" }],
    "a link a connector added, which no search row lists, stays a link");
});

test("an answer that already links its facts is left alone", () => {
  assert.equal(linksOwnAnswer("Firefox [145 shipped](https://mozilla.org/releases)."), true, "a markdown link is the model's own");
  assert.equal(linksOwnAnswer("Firefox 145 shipped on December 8, 2026."), false, "plain prose has none");
  assert.equal(linksOwnAnswer("Run `git log [main]` first."), false, "and bracketed text in code is not a link");
});

test("an answer with no links carries a numbered chip where it names a page", () => {
  const sources = citedSources(found);
  const answer = "Firefox 145 came out on December 8, 2026.\n\nThe release notes on mozilla.org list the fixes."
    + "\n\nFor the headphones, billiger.de had 169,90 EUR.";
  const html = renderToStaticMarkup(createElement(OmpAnswerBody, { text: answer, sources }));
  const chips = [...html.matchAll(/class="omp-citation"[^>]*?title="([^"]+)"[^>]*?>(\d+)</gu)].map(hit => `${hit[2]}:${hit[1]}`);
  assert.deepEqual(chips, ["1:Firefox 145 release notes · mozilla.org", "2:Sennheiser Momentum 4 ab 169,90 EUR · billiger.de"],
    "the chip sits on the paragraph that names the page, and says where it goes");
  assert.match(html, /Firefox 145 came out on December 8, 2026\.<\/p>/u, "a claim that names no page stays bare");
});

test("an answer that names no page still points at the pages it read", () => {
  const rows: OmpActivity[] = [...found, read("notes", { title: "Release notes", readAt: new Date().toISOString() })];
  const sources = citedSources(rows);
  const html = renderToStaticMarkup(createElement(OmpAnswerBody, { text: "Firefox 145 came out on December 8, 2026.", sources }));
  const chips = [...html.matchAll(/class="omp-citation"[^>]*?title="([^"]+)"/gu)].map(hit => hit[1]);
  assert.deepEqual(chips, ["Release notes · 93.184.216.34"], "only a page the agent read is offered, not every search result");
  assert.match(html, /class="omp-sources"/u);
  const bare = renderToStaticMarkup(createElement(OmpAnswerBody, { text: "Firefox 145 came out on December 8, 2026.", sources: citedSources(found) }));
  assert.doesNotMatch(bare, /omp-citation/u, "a search result nobody opened is not a source for a fact");
  const named = renderToStaticMarkup(createElement(OmpAnswerBody, { text: "See the release notes on 93.184.216.34.", sources }));
  assert.equal([...named.matchAll(/omp-citation"/gu)].length, 2, "a paragraph that names the page keeps its own chip, and the closing row lists the page again");
  assert.match(named, /omp-sources/u);
});

test("a page the agent opened after searching it still counts as read, and a prefetched result does not", () => {
  const url = "https://93.184.216.34/notes";
  const rows: OmpActivity[] = [
    { id: "s", name: "web_search", kind: "tool", state: "complete",
      sources: [{ url, title: "Release notes" }, { url: "https://93.184.216.35/x", title: "Prefetched", readAt: new Date().toISOString() }] },
    { id: "r", name: "web_read", kind: "tool", state: "complete", page: { url, title: "Release notes", readAt: new Date().toISOString() } },
  ];
  assert.deepEqual(readSources(citedSources(rows)).map(s => s.url), [url],
    "search first, read second keeps the read, and the engine's own prefetch is not the agent opening a page");
});

test("a news turn that only searched still closes with the pages the engine read", () => {
  const rows: OmpActivity[] = [{ id: "s", name: "web_search", kind: "tool", state: "complete", sources: [
    { url: "https://93.184.216.34/a", title: "Vote result", readAt: new Date().toISOString(), pageDate: "2026-12-17" },
    { url: "https://93.184.216.35/b", title: "Not read" }] }];
  assert.deepEqual(readSources(citedSources(rows)).map(s => s.url), ["https://93.184.216.34/a"],
    "with no page opened, the pages the search read stand in, and an unread result stays out");
  const card = renderToStaticMarkup(createElement(SourceSeen, { source: { url: "https://93.184.216.34/a", title: "Vote", pageDate: "2026-12-17", readAt: new Date().toISOString() } }));
  assert.match(card, /Dec 17, 2026/u, "a card shows the date the article states");
});

test("a list item or table cell that names a page carries the chip too", () => {
  const sources = citedSources(found);
  const answer = "Picks:\n\n- Firefox 145 release notes are on mozilla.org.\n- Nothing else to say.\n\n| Shop | Note |\n| --- | --- |\n| billiger.de | 169,90 EUR |";
  const html = renderToStaticMarkup(createElement(OmpAnswerBody, { text: answer, sources }));
  const chips = [...html.matchAll(/class="omp-citation"[^>]*?title="([^"]+)"/gu)].map(hit => hit[1]);
  assert.deepEqual(chips, ["Firefox 145 release notes · mozilla.org", "Sennheiser Momentum 4 ab 169,90 EUR · billiger.de"]);
  assert.match(html, /<li>Nothing else to say\.<\/li>/u, "an item that names nothing stays bare");
});

test("a host inside a longer word is not the site", () => {
  const sources: OmpSource[] = [{ url: "https://www.ign.com/articles/x", title: "A review" }];
  assert.deepEqual(citesIn("The design.com redesign shipped.", sources, new Set()), []);
  assert.deepEqual(citesIn("Read it on ign.community forums.", sources, new Set()), []);
  assert.equal(citesIn("Scores at www.ign.com and ign.com.", sources, new Set()).length, 1, "a host with www or a full stop still counts");
});

test("a model that linked its own facts keeps its answer untouched", () => {
  const answer = "Firefox [145 shipped](https://mozilla.org/releases/firefox-145/) on December 8.";
  const html = renderToStaticMarkup(createElement(OmpAnswerBody, { text: answer, sources: citedSources(found) }));
  assert.doesNotMatch(html, /omp-citation/u, "no chip next to a link the model wrote itself");
});

const shot = (id: string) => ({ id, mimeType: "image/png" as const, name: "Page image" });
const ago = new Date(Date.now() - 13 * 60_000).toISOString();

test("a card shows a price line only when its page sells something", () => {
  const notes = renderToStaticMarkup(createElement(SourceSeen, {
    source: { url: "https://www.mozilla.org/firefox/releases/145", title: "Firefox 145 release notes", image: shot("f".repeat(64)), readAt: ago },
  }));
  assert.doesNotMatch(notes, /No price listed/u, "a release note is not a listing, so it gets no price line");
  assert.match(notes, /Read 13m ago/u, "what it has instead is the day it was read");

  const shop = renderToStaticMarkup(createElement(SourceSeen, {
    source: { url: "https://www.billiger.de/baseproducts/80037-sony", title: "Sennheiser Momentum 4", image: shot("a".repeat(64)), listing: true, readAt: ago },
  }));
  assert.match(shop, /No price listed/u, "a shop page with no price says so, that is the useful line");

  const priced = renderToStaticMarkup(createElement(SourceSeen, {
    source: { url: "https://www.billiger.de/baseproducts/80037-sony", title: "Sennheiser Momentum 4", listing: true, price: 169.9, currency: "EUR", priceUrl: "https://www.billiger.de/baseproducts/80037-sony", readAt: ago },
  }));
  assert.match(priced, /Price on billiger\.de, page not dated, read 13m ago/u, "an undated page says so instead of passing the read time off as the price's age");
  const dated = renderToStaticMarkup(createElement(SourceSeen, {
    source: { url: "https://www.xda.example/best", title: "Best keyboards", price: 50, pageDate: "2024-12", readAt: new Date().toISOString() } }));
  assert.match(dated, /Price on xda\.example, page updated Dec 2024/u);
  assert.doesNotMatch(dated, /just now/u, "a 2024 price never reads as fresh");
  assert.doesNotMatch(renderToStaticMarkup(createElement(SourceSeen, { source: { url: "https://example.com/x", title: "x" } })), /omp-source-seen/u,
    "a page with nothing to say about it carries no line at all");
});

test("a snippet renders the markup the site wrote, not the asterisks", () => {
  const html = renderToStaticMarkup(createElement(SourceSnippet, { text: "we recommend the **Sony WH-CH720N** for `under 120 EUR`" }));
  assert.equal(html, "we recommend the <strong>Sony WH-CH720N</strong> for <code>under 120 EUR</code>");
  assert.equal(renderToStaticMarkup(createElement(SourceSnippet, { text: "A *quiet* clamp and 2*3 tiles" })),
    "A <em>quiet</em> clamp and 2*3 tiles", "a lone asterisk between digits stays a plain one");
});

test("two cards from one site with one banner show the picture once", () => {
  const banner = shot("c".repeat(64));
  const [first, second, third] = uniqueShots([
    { url: "https://www.mozilla.org/firefox/145", title: "Release notes", image: banner },
    { url: "https://www.mozilla.org/firefox/144", title: "Older notes", image: banner },
    { url: "https://www.mozilla.org/security", title: "Advisories", image: shot("d".repeat(64)) },
  ]);
  assert.equal(first.image?.id, banner.id, "the first card keeps the banner");
  assert.equal(second.image, undefined, "the second shows the same picture once, so it drops it");
  assert.equal(third.image?.id, "d".repeat(64), "a different picture is still its own");
});

test("a picture shown from an address is named in words the owner reads", () => {
  assert.equal(toolPhrase("show_image", undefined, false), "Showed a picture");
  assert.equal(toolPhrase("show_image", undefined, true), "Showing a picture");
});

const shownWith = (text: string, sources: OmpSource[]) => renderToStaticMarkup(createElement(ShownContext.Provider,
  { value: { browse() {}, async call() { return undefined; } } }, createElement(OmpAnswerBody, { text, sources })));

test("a bare address from a searched page is a link, and one nobody saw says so", () => {
  const sources = citedSources(found);
  const html = shownWith(`Read ${sources[0].url} and https://example.net/unread today.`, sources);
  assert.match(html, /<button[^>]*class="omp-inline-source"[^>]*>https:\/\/(?:<wbr\/>)?mozilla\.org\/(?:<wbr\/>)?25/u, "the searched page is a button");
  assert.match(html, /title="Open in this chat’s browser · https:\/\/mozilla\.org\/25"/u, "and is believed");
  assert.match(html, /title="[^"]*https:\/\/example\.net\/unread · Ryoni has not opened this page in this turn"/u, "the address nobody saw is a button too, and says it");
});

test("an answer naming outlets it never opened closes with the page it read and marks the others", () => {
  const rows: OmpActivity[] = [read("agg", { title: "Daily digest", readAt: new Date().toISOString() })];
  const html = shownWith("Reuters, BBC and CNN all report the vote.", citedSources(rows));
  const row = /<p class="omp-sources">.*?<\/p>/u.exec(html)?.[0] ?? "";
  assert.match(row, /omp-citation[^>]*title="Daily digest/u, "the page it read is in the row");
  assert.match(row, /Not read: Reuters, BBC, CNN/u);
  assert.doesNotMatch(row, /<a |<button[^>]*>(?:Reuters|BBC|CNN)/u, "the unread outlets carry no link");
});

test("a long source list shows three and counts the rest", () => {
  const many = Array.from({ length: 8 }, (_, n) => ({ url: `https://93.184.216.${n + 1}/p`, title: `Source ${n}` }));
  const html = renderToStaticMarkup(createElement(SourceList, { sources: many, cards: [], label: "Search" }));
  assert.equal([...html.matchAll(/class="source-actions omp-source-row"/gu)].length, 3);
  assert.match(html, /and 5 more/u);
  assert.doesNotMatch(renderToStaticMarkup(createElement(SourceList, { sources: many.slice(0, 3), cards: [], label: "Search" })), /more/u, "three fit");
});

test("a long address breaks after slashes and may wrap anywhere, only as a link", () => {
  const long = "https://93.184.216.34/" + "section/".repeat(15) + "page";
  const html = shownWith(`Read ${long} now.`, [{ url: long, title: "Long" }]);
  assert.match(html, /data-url="true"[^>]*>https:\/\/93\.184\.216\.34\/<wbr\/>section\/<wbr\/>section/u, "break points follow each slash");
  assert.match(readFileSync("src/components/chat/transcript.css", "utf8"), /\.omp-inline-source\[data-url\]\s*\{[^}]*overflow-wrap: anywhere/u);
  assert.doesNotMatch(shownWith("See [the notes](https://93.184.216.34/notes).", [{ url: "https://93.184.216.34/notes", title: "Notes" }]), /data-url/u, "named links wrap as before");
});

test("an outlet is read when its page was prefetched, and one with no page at all is listed", () => {
  const stamp = new Date().toISOString();
  const sources: OmpSource[] = [{ url: "https://www.bbc.com/news/a", title: "A", readAt: stamp }, { url: "https://www.cnbc.com/b", title: "B", readAt: stamp, opened: false }];
  assert.deepEqual(unreadOutlets("BBC and CNBC both report it.", sources), [], "a source with readAt and no opened flag is not listed");
  assert.deepEqual(unreadOutlets("USA Today, AP News, CBS News, Axios, The Hill and Barron's agree.", sources), ["AP", "USA Today", "CBS News", "Axios", "The Hill", "Barron's"]);
});

test("each chip in the closing row names its site, so no number stands bare", () => {
  const html = shownWith("Reuters reports the vote.", [{ url: "https://www.bbc.com/news/a", title: "A", opened: true }, { url: "https://www.cnbc.com/b", title: "B", opened: true }]);
  const row = /<p class="omp-sources">.*?<\/p>/u.exec(html)?.[0] ?? "";
  assert.match(row, />1 bbc\.com</u);
  assert.match(row, />2 cnbc\.com</u);
});

test("a school course or a bare CBS is not read as an outlet", () => {
  assert.deepEqual(unreadOutlets("AP Calculus is hard and CBS aired it.", []), []);
  assert.deepEqual(unreadOutlets("AP reports the vote, per AP.", []), ["AP"]);
});

test("a product word is not read as an outlet unless named as one", () => {
  assert.deepEqual(unreadOutlets("Wired headphones, a Guardian game, Forbes and Bloomberg", []), []);
  assert.deepEqual(unreadOutlets("The Guardian and Bloomberg News report it.", []), ["The Guardian", "Bloomberg"]);
});

test("the button that opens the rest of the sources says what it does", () => {
  const sources = Array.from({ length: 5 }, (_, n) => ({ url: `https://93.184.216.34/${n}`, title: `Page ${n}` }));
  const html = renderToStaticMarkup(createElement(SourceList, { sources, cards: [], label: "Web" }));
  assert.match(html, /aria-label="Show 2 more sources"/u);
});

test("a table wraps inside its bubble, so a narrow chat beside the side browser never cuts the Source column", () => {
  const css = readFileSync("src/components/chat/transcript.css", "utf8");
  assert.match(css, /\.omp-markdown-table\s*\{[^}]*min-width:\s*0/u, "the wrapper may shrink below its table and scroll");
  assert.match(css, /\.omp-inline-source\s*\{[^}]*overflow-wrap:\s*anywhere/u, "a long link in a cell breaks instead of widening the table");
  assert.match(css, /\.omp-markdown-table td code\s*\{[^}]*overflow-wrap:\s*anywhere/u, "and so does a long path");
  assert.match(css, /\.omp-markdown-table :is\(th, td\)\s*\{[^}]*overflow-wrap:\s*break-word/u, "a plain word is never cut in two");
});

test("a search card shows its whole picture, so a logo is not cropped", () => {
  assert.match(readFileSync("src/components/chat/transcript.css", "utf8"), /\.omp-source-thumb img\s*\{[^}]*object-fit:\s*contain/u);
});
