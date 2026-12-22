import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { OmpActivity, OmpSource } from "../desktop/src/chat/transcript-api";
import type { WebSource } from "./src/harness/ryoni/web";
import { webTestHome } from "./web-test-home";

const home = webTestHome();
const { ompSourceUrl } = await import("../desktop/src/chat/transcript-api");
const { applyTranscriptEvent } = await import("./src/chat/transcript");
const { trimImageCache } = await import("./src/chat-images");
const { engineHome } = await import("./src/paths");
const { amount, locale, pageFacts, parseDuckDuckGo, parseExa, plainText, privateAddress, publicUrl, webSearchTool, PageRegistry } = await import("./src/harness/ryoni/web");
assert.equal(engineHome, home, "engine modules resolve their home after the test sets it");

// A real DuckDuckGo HTML answer: one ad, one direct link and one wrapped in the uddg redirect.
const ddgPage = `<div id="links" class="results">
  <div class="result results_links results_links_deep result--ad ">
    <h2 class="result__title"><a rel="nofollow" class="result__a" href="https://duckduckgo.com/y.js?ad_domain=shop.example&amp;rut=9f">Buy keyboards now</a></h2>
    <a class="result__snippet" href="https://duckduckgo.com/y.js?ad_domain=shop.example">An advert.</a>
  </div>
  <div class="result results_links results_links_deep web-result ">
    <h2 class="result__title"><a rel="nofollow" class="result__a" href="https://www.tomshardware.com/best-picks/best-budget-mechanical-keyboards">Best Budget Mechanical Keyboards &amp; Picks Under $100</a></h2>
    <div class="result__extras"><a class="result__url" href="https://www.tomshardware.com/best-picks">www.tomshardware.com/best-picks</a></div>
    <a class="result__snippet" href="https://www.tomshardware.com/best-picks/best-budget-mechanical-keyboards">There are plenty of budget <b>mechanical</b> keyboards for less than $<b>100</b>. Full guide: https://www.tomshardware.com/best-picks/long-path</a>
  </div>
  <div class="result results_links results_links_deep web-result ">
    <h2 class="result__title"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.keychron.com%2Fpages%2Fc2-pro&amp;rut=1">Keychron C2 Pro</a></h2>
    <div class="result__snippet">Hot&#8209;swappable &amp; wireless.</div>
  </div>
</div>`;

const exaPayload = `Title: Best budget mechanical keyboards\nURL: https://93.184.216.34/best-picks\nPublished: 2023-08-31T17:18:04.000Z\nAuthor: Matt Safford\nHighlights:\nThe Keychron C2 Pro often starts below $55.\n\n---\nTitle: Keychron C2 Pro\nURL: https://93.184.216.35/c2-pro\nText: A full size board with a knob.\n\n---\n`;

// Offline fixtures use literal public addresses, so no enrichment needs a DNS answer.
const searchPage = (target: string, second: string) => `<div class="result results_links results_links_deep web-result ">
  <h2 class="result__title"><a class="result__a" href="${target}">Best budget keyboards</a></h2>
  <a class="result__snippet" href="${target}">Ten tested picks.</a>
</div>
<div class="result results_links results_links_deep web-result ">
  <h2 class="result__title"><a class="result__a" href="${second}">Another board</a></h2>
</div>`;

const productPage = `<html><head>
<meta property="og:site_name" content="Keychron">
<meta property="og:image" content="https://93.184.216.34/thumb.png">
<link rel="icon" type="image/svg+xml" href="/icon.svg">
<link rel="icon" type="image/png" href="/icon-32.png">
<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"Product","name":"Keychron C2 Pro",
 "offers":{"@type":"Offer","price":"89.99","priceCurrency":"USD"},
 "aggregateRating":{"@type":"AggregateRating","ratingValue":"4.6","reviewCount":"312"}}]}</script>
</head><body></body></html>`;

const png = new Uint8Array(Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), Buffer.alloc(64, 1)]));
const icon = new Uint8Array(Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), Buffer.alloc(40, 7)]));
const page = (body: string) => new Response(body, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
const missing = () => new Response("no", { status: 404 });

const tool = webSearchTool(async () => missing());
type ToolRun = { content: { type: string; text?: string }[]; details?: Record<string, unknown> };
const run = (input: unknown, signal: AbortSignal, using = tool) =>
  using.execute("call-1", input as never, signal, undefined, undefined as never) as Promise<ToolRun>;
const answer = (value: ToolRun) => JSON.parse(JSON.stringify(value.details ?? {})) as {
  response: { provider: string; searchQueries: string[]; sources: WebSource[] }
};
const body = (value: ToolRun) => value.content.flatMap(part => part.text ?? []).join("\n");

/** Replace fetch for one test. Nothing here reaches the network. */
function serve(t: TestContext, route: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const real = globalThis.fetch, calls: string[] = [];
  t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    calls.push(url);
    return route(url, init);
  }) as unknown as typeof fetch;
  return calls;
}

test("outbound sockets are refused before they resolve a name", () => {
  const socket = new Socket();
  socket.on("error", () => undefined);
  try {
    assert.throws(() => socket.connect({ host: "external.invalid", port: 443,
      lookup: (_host, _options, callback) => callback(Object.assign(new Error("fixture DNS only"), { code: "ENOTFOUND" }), "", 4) }),
    /outbound network is disabled/u, "the fixtures refuse outbound connects before DNS");
  } finally { socket.destroy(); }
});

test("DuckDuckGo's HTML gives the target URL, the title and a snippet without markup", () => {
  const found = parseDuckDuckGo(ddgPage, 8);
  assert.deepEqual(found.map(row => row.url), ["https://www.tomshardware.com/best-picks/best-budget-mechanical-keyboards",
    "https://www.keychron.com/pages/c2-pro"], "the ad and its click tracker are skipped and uddg= is unwrapped");
  assert.equal(found[0].title, "Best Budget Mechanical Keyboards & Picks Under $100");
  assert.equal(found[0].snippet, "There are plenty of budget mechanical keyboards for less than $100. Full guide:");
  assert.equal(found[1].snippet, "Hot‑swappable & wireless.");
  assert.equal(parseDuckDuckGo(ddgPage, 1).length, 1, "max is honored");
  assert.deepEqual(parseDuckDuckGo('<div class="no-results__message">Nothing</div>', 8), []);
});

test("Exa's MCP text gives the same fields", () => {
  const found = parseExa(exaPayload, 8);
  assert.deepEqual(found.map(row => row.url), ["https://93.184.216.34/best-picks", "https://93.184.216.35/c2-pro"]);
  assert.equal(found[0].title, "Best budget mechanical keyboards");
  assert.equal(found[0].snippet, "The Keychron C2 Pro often starts below $55.");
  assert.equal(found[1].snippet, "A full size board with a knob.");
  assert.deepEqual(parseExa("no results here", 8), []);
});

test("a snippet drops markdown heading marks from the page it quotes", () => {
  const found = parseExa("Title: Firefox releases\nURL: https://93.184.216.34/ff\nHighlights: ## 162.0 Firefox Release Notes\n\n### Fixed\nA crash.\n---\n", 8);
  assert.equal(found[0].snippet, "162.0 Firefox Release Notes Fixed A crash.");
  assert.equal(plainText("Costs C# 12 and #1 pick"), "Costs C# 12 and #1 pick", "a hash inside a word or number stays");
});

test("a page picture is dropped when it is a stock or placeholder file", () => {
  const og = (src: string) => `<meta property="og:image" content="${src}">`;
  const product = '<script type="application/ld+json">{"@type":"Product","name":"X","offers":{"@type":"Offer","price":9}}</script>';
  assert.equal(pageFacts(product + og("https://93.184.216.34/img/placeholder.png")).image, undefined);
  assert.equal(pageFacts(product + og("https://93.184.216.34/default-og.jpg")).image, undefined);
  assert.equal(pageFacts(product + og("https://93.184.216.34/x/headphone.jpg")).image, "https://93.184.216.34/x/headphone.jpg");
});

test("a shop page keeps its picture when it has no structured price", () => {
  assert.equal(pageFacts('<title>Shop</title><meta property="og:image" content="https://93.184.216.34/x/headphone.jpg">').image,
    "https://93.184.216.34/x/headphone.jpg");
});

test("a result page gives its site name, product price, rating and icon", () => {
  assert.deepEqual(pageFacts(productPage), {
    price: 89.99, currency: "USD", rating: 4.6, products: 1, product: "Keychron C2 Pro", site: "Keychron",
    image: "https://93.184.216.34/thumb.png", icon: "/icon-32.png",
  }, "a PNG icon wins over the SVG one, and the price comes out of the JSON-LD graph");
  assert.deepEqual(pageFacts('<script type="application/ld+json">{"@type":"Product","offers":{"@type":"Offer","lowPrice":12,"priceCurrency":"eur"}}</script>'),
    { products: 1 }, "a lowPrice with no price is a teaser for the cheapest option");
  assert.deepEqual(pageFacts('<meta property="og:price:amount" content="49.99"><meta property="og:price:currency" content="GBP">'),
    { price: 49.99, currency: "GBP" }, "a meta price names no product");
  const roundup = '<script type="application/ld+json">' + '{"@type":"ItemList","itemListElement":['
    + '{"@type":"Product","name":"One","offers":{"@type":"Offer","price":10}},'
    + '{"@type":"Product","name":"Two","offers":{"@type":"Offer","price":20}}]}</script>';
  assert.deepEqual(pageFacts(roundup), { price: 10, products: 2, product: "One" }, "a round-up says how many it prices");
  assert.deepEqual(pageFacts("<html><body>no structured data</body></html>"), {});
  assert.deepEqual(pageFacts('<script type="application/ld+json">{broken</script>'), {});
});

// A page an author never closed. Every tag is read whole or skipped, with a cap per tag and per page.
const floodBytes = 200 * 1024;
const flood = (tag: string) => tag.repeat(Math.ceil(floodBytes / tag.length)).slice(0, floodBytes);

test("a page that never closes a tag is read within a short time bound", () => {
  for (const tag of ['<script type="application/ld+json" ', "<meta ", "<link "]) {
    const started = performance.now();
    assert.deepEqual(pageFacts(flood(tag)), {}, `a page of only ${tag.trim()} lists no price`);
    const took = performance.now() - started;
    assert.ok(took < 200, `pageFacts took ${took.toFixed(0)} ms on a 200 KB page of ${tag.trim()}`);
  }
});

test("a crafted page still gives up its facts, and a tag nobody can read is skipped", () => {
  const long = `<meta property="og:site_name" content="${"k".repeat(30_000)}">`;
  const started = performance.now();
  assert.deepEqual(pageFacts(flood(long) + productPage), { price: 89.99, currency: "USD", rating: 4.6, products: 1,
    product: "Keychron C2 Pro", site: "Keychron", image: "https://93.184.216.34/thumb.png", icon: "/icon-32.png" },
    "the oversized tags are skipped and the rest still reads");
  assert.ok(performance.now() - started < 200, "a page of tags over the cap is skipped, not scanned");
  const padded = `<script type="application/ld+json" data-a="${"z".repeat(1200)}">`
    + '{"@type":"Product","offers":{"@type":"Offer","price":"89.99","priceCurrency":"USD"}}</script>';
  assert.deepEqual(pageFacts(padded), { price: 89.99, currency: "USD", products: 1 }, "a long attribute inside one tag is still read");
});

test("a page is only read on a public http or https address", async () => {
  for (const address of ["127.0.0.1", "10.0.0.5", "0.0.0.0", "192.168.1.1", "172.16.0.1", "169.254.169.254", "100.64.0.1", "224.0.0.1"]) {
    assert.equal(privateAddress(address), true, address);
    assert.equal(await publicUrl(`http://${address}/latest`), undefined, address);
  }
  for (const address of ["::1", "::", "fc00::1", "fe80::1", "::ffff:127.0.0.1"]) assert.equal(privateAddress(address), true, address);
  for (const address of ["93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946"]) assert.equal(privateAddress(address), false, address);
  for (const href of ["http://localhost/x", "http://printer.local/", "http://nas.internal/", "http://user:pass@93.184.216.34/",
    "file:///etc/passwd", "gopher://93.184.216.34/", "data:text/html,x", "93.184.216.34/x", ""]) {
    assert.equal(await publicUrl(href), undefined, href);
  }
  assert.equal((await publicUrl("https://93.184.216.34/keys?a=1#top"))?.href, "https://93.184.216.34/keys?a=1#top");
  assert.equal(publicUrl("/thumb.png", new URL("https://93.184.216.34/keys"))?.href, "https://93.184.216.34/thumb.png");
});

test("a search that stops is abandoned instead of retried on the second backend", async t => {
  const stop = new AbortController();
  // The stub never answers, so only an abort can end it: the same path the ten second timeout takes.
  const calls = serve(t, (_url, init) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new Error("This operation was aborted")), { once: true });
  }));
  const started = Date.now();
  const pending = run({ query: "slow keyboards" }, stop.signal);
  stop.abort();
  await assert.rejects(pending, /interrupted/u);
  assert.deepEqual(calls, ["https://html.duckduckgo.com/html/"]);
  assert.ok(Date.now() - started < 2000, "the ten second timeout is not waited out");
  await assert.rejects(run({ query: "slow keyboards" }, stop.signal), /aborted|interrupted/iu);
  await assert.rejects(run({ query: "" }, new AbortController().signal), /2 to 240 characters/u);
});

test("a bot check or an empty page falls through to Exa", async t => {
  const exa = `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: exaPayload }] } })}\n\n`;
  const bodies: string[] = [];
  serve(t, (url, init) => {
    bodies.push(String(init?.body ?? ""));
    if (url.startsWith("https://html.duckduckgo.com")) return page('<div class="anomaly-modal__box">Are you a human?</div>');
    if (url.startsWith("https://mcp.exa.ai")) return new Response(exa, { status: 200, headers: { "content-type": "text/event-stream" } });
    return missing();
  });
  const result = await run({ query: "mechanical keyboards", max: 3 }, new AbortController().signal);
  const { response } = answer(result);
  assert.equal(response.provider, "exa");
  assert.deepEqual(response.searchQueries, ["mechanical keyboards"]);
  assert.deepEqual(response.sources.map(row => row.url), ["https://93.184.216.34/best-picks", "https://93.184.216.35/c2-pro"]);
  assert.match(bodies[0], /q=mechanical\+keyboards/);
  assert.match(bodies[1], /"name":"web_search_exa"/);
  assert.match(body(result), /^1\. Best budget mechanical keyboards\n {3}https:\/\/93\.184\.216\.34\/best-picks/mu);
});

test("a provider timeout falls back without cancelling the search", async t => {
  const timeout = t.mock.method(AbortSignal, "timeout", (ms: number) => {
    assert.equal(ms, 10_000);
    return AbortSignal.abort(new DOMException("Timed out", "TimeoutError"));
  });
  const states: string[] = [];
  serve(t, (url, init) => {
    states.push(new URL(url).hostname);
    init?.signal?.throwIfAborted();
    throw new Error("The timeout was not applied");
  });
  await assert.rejects(run({ query: "slow search" }, new AbortController().signal), /Timed out Timed out/);
  assert.deepEqual(states, ["html.duckduckgo.com", "mcp.exa.ai"]);
  assert.equal(timeout.mock.callCount(), 2);
});

test("Exa's rate limit is reported instead of answered as an empty search", async t => {
  serve(t, (url) => url.startsWith("https://html.duckduckgo.com") ? page("<div id=\"challenge-form\"></div>")
    : new Response(`data: ${JSON.stringify({ result: { _meta: { "ai.exa/rateLimited": true } } })}`, { status: 200 }));
  await assert.rejects(run({ query: "keyboards" }, new AbortController().signal), /Exa's free search is busy/u);
});

test("a price names the page it was read off and the moment it was read", async t => {
  serve(t, url => url.startsWith("https://html.duckduckgo.com")
    ? page(searchPage("https://93.184.216.34/keys", "https://93.184.216.35/other")) : missing());
  const before = Date.now();
  // The listed address forwards to the page that actually carries the offer.
  const priced = webSearchTool(async url => /\/keys$/.test(url.pathname)
    ? new Response(null, { status: 302, headers: { location: "https://93.184.216.35/c2-pro" } })
    : /\/c2-pro$/.test(url.pathname) ? page(productPage) : missing());
  const { response } = answer(await run({ query: "mechanical keyboards" }, new AbortController().signal, priced));
  const [first, second] = response.sources;
  assert.equal(first.price, 89.99);
  assert.equal(first.priceUrl, "https://93.184.216.35/c2-pro", "the page that gave the price, not the one the search returned");
  assert.ok(first.readAt && /^\d{4}-\d{2}-\d{2}T/.test(first.readAt), `an ISO time, got ${first.readAt}`);
  assert.ok(Date.parse(first.readAt) >= before && Date.parse(first.readAt) <= Date.now(), "read during this search");
  assert.equal(second.readAt, undefined, "a page that could not be read claims nothing");
  assert.equal(second.priceUrl, undefined);
});

test("the results carry a locally cached thumbnail and icon, and survive enrichment that fails", async t => {
  serve(t, url => url.startsWith("https://html.duckduckgo.com")
    ? page(searchPage("https://93.184.216.34/keys", "https://93.184.216.35/other")) : missing());
  const calls: string[] = [];
  const enrich = webSearchTool(async url => {
    calls.push(url.href);
    if (url.pathname === "/keys") return page(productPage);
    if (url.pathname === "/thumb.png") return new Response(png, { headers: { "content-type": "image/png" } });
    if (url.pathname === "/icon-32.png") return new Response(icon, { headers: { "content-type": "image/png" } });
    return Response.redirect("http://127.0.0.1/");
  });
  const result = await run({ query: "mechanical keyboards" }, new AbortController().signal, enrich);
  const { response } = answer(result);
  const [first, second] = response.sources;
  assert.equal(response.provider, "duckduckgo");
  assert.deepEqual({ price: first.price, currency: first.currency, rating: first.rating, site: first.site },
    { price: 89.99, currency: "USD", rating: 4.6, site: "Keychron" });
  assert.match(first.image!.id, /^[a-f0-9]{64}$/u);
  assert.equal(first.image!.mimeType, "image/png");
  assert.match(first.favicon!.id, /^[a-f0-9]{64}$/u);
  assert.notEqual(first.image!.id, first.favicon!.id);
  assert.deepEqual(second, { url: "https://93.184.216.35/other", title: "Another board" },
    "a page that redirects to a private address leaves its result untouched");
  assert.ok(!calls.some(url => url.includes("127.0.0.1") || url.includes("icon.svg")));
  const cache = join(engineHome, "listing-images");
  for (const [ref, size] of [[first.image!, png.byteLength], [first.favicon!, icon.byteLength]] as const) {
    const saved = await stat(join(cache, `${ref.id}.png`));
    assert.equal(saved.size, size);
    assert.equal(saved.mode & 0o777, 0o600);
  }
  await assert.rejects(stat(join(engineHome, "chat-images", `${first.image!.id}.png`)), { code: "ENOENT" },
    "a search picture is not written where the chat's own attachments live");
  assert.match(body(result), /89\.99 USD · rating 4\.6 of 5/u);
  const [pictured, bare] = body(result).split("\n\n");
  assert.match(pictured, /Has a picture/u, "the model knows this result has a picture");
  assert.doesNotMatch(bare, /Has a picture/u, "no picture is claimed for the blocked result");
  assert.match(bare, /^2\. Another board$/mu);
  assert.match(enrich.description, /For pictures of something, use web_images\./u);
});

test("a search with nothing to enrich still answers", async t => {
  const empty = `data: ${JSON.stringify({ result: { content: [{ type: "text", text: "No results found." }] } })}`;
  serve(t, url => url.startsWith("https://html.duckduckgo.com") ? page('<div class="no-results__message">No results</div>')
    : new Response(empty, { status: 200, headers: { "content-type": "text/event-stream" } }));
  const result = await run({ query: "a thing nobody wrote about" }, new AbortController().signal);
  assert.equal(body(result), "No web results for “a thing nobody wrote about”. Try different words.");
  assert.deepEqual(answer(result).response.sources, []);
});

test("a long article slug keeps its link, a long token does not", () => {
  const slug = "https://www.tomshardware.com/reviews/wobkey-rainv-75-review-the-best-100-mechanical-keyboard-2000130445";
  assert.equal(ompSourceUrl(slug), slug, "words joined by hyphens, with a trailing id, are an article");
  const titled = "https://example.org/blog/Best-Mechanical-Keyboards-Under-One-Hundred-Dollars-For-Desktop-Use-2025";
  assert.equal(ompSourceUrl(titled), titled, "a title-case slug is still an article");
  const underscored = "https://example.org/blog/under_score_slug_joined_with_underscores_and_running_past_the_sixty_five_mark";
  assert.equal(ompSourceUrl(underscored), underscored);
  const article = "https://www.tomshardware.com/features/" +
    "how-to-choose-the-best-mechanical-keyboard-for-a-small-desk-and-what-to-avoid-in-2026";
  assert.equal(ompSourceUrl(article), article, "a long path of short words is still an article");
  for (const token of ["https://example.org/u/" + "a".repeat(80), "https://example.org/u/" + "word".repeat(20),
    "https://example.org/u/" + "0123456789abcdef".repeat(5), "https://example.org/u/" + "a1b2-c3d4-e5f6-".repeat(5),
    "https://example.org/u/" + "aB3-xC4-yD5-".repeat(6),
    // A short random part after slug words is a token on its own, whatever the rest of the segment says.
    "https://example.org/reviews/best-budget-mechanical-keyboards-aB3dE4fG5hI6jK7lM8nP9q",
    "https://example.org/u/" + "aB3dE4fG5hI6jK7lM8nO0pQ2rS4tU6vW8xY0zA2bC4d",
    "https://example.org/u/" + "0123456789abcdef".repeat(4)]) {
    assert.equal(ompSourceUrl(token), undefined, `${token} reads as a credential`);
  }
});

test("international and product slugs stay visible", () => {
  for (const path of ["ja.wikipedia.org/wiki/キーボード", "ru.wikipedia.org/wiki/Клавиатура", "zh.wikipedia.org/wiki/机械键盘",
    "example.org/blog/Donaudampfschifffahrtsgesellschaft", "example.org/sk-hynix-platinum-p41-2tb",
    "example.org/sk-ii-facial-treatment-essence", "example.org/standing-desk-electric-height-adjustable",
    "example.org/hydro-flask-wide-mouth-32oz", "example.org/office-task-chair-ergonomic", "example.org/bekant-desk-white-s19006323"]) {
    const url = `https://${path}`;
    assert.equal(ompSourceUrl(url), new URL(url).href, `keeps ${path}`);
  }
});

test("random base64url path tokens are hidden even with separators", () => {
  let caught = 0;
  for (let i = 0; i < 20_000; i++) {
    if (!ompSourceUrl(`https://example.org/u/${randomBytes(32).toString("base64url")}`)) caught++;
  }
  assert.ok(caught >= 19_900, `caught ${caught}/20000 base64url path tokens`);
});

test("a picture cache is capped, oldest first, and never reaches the chat's own attachments", async t => {
  const dir = await mkdtemp(join(tmpdir(), "ryoni-cache-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const names = ["a", "b", "c", "d", "e"];
  for (const [index, name] of names.entries()) {
    const file = join(dir, `${name}.png`);
    await writeFile(file, Buffer.alloc(300));
    const when = new Date(1_700_000_000_000 + index * 60_000);
    await utimes(file, when, when);
  }
  await trimImageCache(dir, 900, 3);
  assert.deepEqual((await readdir(dir)).sort(), ["c.png", "d.png", "e.png"], "the oldest files go until both caps hold");
  await trimImageCache(join(dir, "never-created"), 1, 1), "a cache that does not exist yet is not an error";
});

test("the transcript keeps what a listing needs, up to twelve sources", () => {
  const detail: Parameters<typeof applyTranscriptEvent>[0] = {};
  const many = Array.from({ length: 20 }, (_, index): Record<string, unknown> => ({
    url: `https://93.184.216.34/r${index}`, title: `Result ${index}`, snippet: `Snippet ${index}`, site: "Keychron",
    price: 10 + index, currency: "usd", rating: 4.65,
    ...(index === 0 ? { readAt: "2026-12-20T09:00:00.000Z", priceUrl: "https://93.184.216.35/deal" } : {}),
    ...(index === 1 ? { readAt: "yesterday", priceUrl: "http://127.0.0.1/deal" } : {}),
    image: index === 0 ? { id: "a".repeat(64), mimeType: "image/png", name: "thumb" } : { id: "not-a-ref", mimeType: "image/svg+xml", name: "bad" },
  }));
  applyTranscriptEvent(detail, { type: "tool_execution_end", toolCallId: "call_web|fc_web", toolName: "web_search",
    result: { content: [], details: { response: { provider: "duckduckgo", searchQueries: ["keyboards"], sources: many } } } });
  const activity = detail.streamActivity![0];
  assert.equal(activity.summary, "keyboards");
  assert.equal(activity.sources!.length, 12, "the cap holds");
  const first: OmpSource = activity.sources![0];
  assert.deepEqual(first, { url: "https://93.184.216.34/r0", title: "Result 0", snippet: "Snippet 0", site: "Keychron",
    price: 10, currency: "USD", rating: 4.7, readAt: "2026-12-20T09:00:00.000Z", priceUrl: "https://93.184.216.35/deal",
    image: { id: "a".repeat(64), mimeType: "image/png", name: "thumb" } });
  assert.equal(activity.sources![1].readAt, undefined, "a time that is not a time is dropped");
  assert.equal(activity.sources![1].priceUrl, undefined, "so is a page the chat must not link to");
  assert.equal(activity.sources![1].image, undefined, "a reference that is not a cached chat image is dropped");
  const long = "word ".repeat(90);
  applyTranscriptEvent(detail, { type: "tool_execution_end", toolCallId: "call_long|fc_long", toolName: "web_search",
    result: { content: [], details: { response: { provider: "exa", searchQueries: ["long"], sources: [{ url: "https://93.184.216.36/x", title: "T", snippet: long }] } } } });
  const snippet = detail.streamActivity![1].sources![0].snippet!;
  assert.ok(snippet.length <= 220 && snippet.endsWith("…"), `a snippet is cut to 220 characters, got ${snippet.length}`);
});

test("the region code fills the half the model left out and refuses a guess", () => {
  assert.equal(locale("DE", "de"), "de-de", "Germany in German");
  assert.equal(locale("de"), "de-de", "a country alone takes its own language");
  assert.equal(locale(undefined, "fr"), "fr-fr", "a language alone goes to the country that speaks it");
  assert.equal(locale("us"), "us-en");
  assert.equal(locale("gb", "en"), "uk-en", "DuckDuckGo spells the United Kingdom uk");
  assert.equal(locale("zz"), undefined, "an unknown country is no region at all");
  assert.equal(locale("de", "qq"), "de-de", "an unknown language falls back to the country's own");
  // DuckDuckGo spells these by country, not by the language the country speaks.
  for (const [region, language, kl] of [["jp", undefined, "jp-jp"], ["kr", undefined, "kr-kr"], ["no", undefined, "no-no"],
    ["tw", undefined, "tw-tzh"], ["hk", undefined, "hk-tzh"], [undefined, "ja", "jp-jp"], [undefined, "ko", "kr-kr"],
    [undefined, "nb", "no-no"], [undefined, "sv", "se-sv"], [undefined, "uk", "ua-uk"]] as const)
    assert.equal(locale(region, language), kl, `${region ?? language}`);
});

test("a search sends the region to DuckDuckGo and the market to Exa", async t => {
  const bodies: { url: string; body: string }[] = [];
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  const route = (html: (url: string) => Response) => {
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      bodies.push({ url, body: String(init?.body ?? "") });
      return html(url);
    }) as typeof fetch;
  };
  // DuckDuckGo answers, so only it is asked, and it is asked for the German market.
  route(url => new Response(url.startsWith("https://html.duckduckgo.com/") ? ddgPage : "", { status: url.startsWith("https://html") ? 200 : 404,
    headers: { "content-type": "text/html" } }));
  await run({ query: "best headphones under 200 euros", region: "DE", language: "de" }, new AbortController().signal);
  assert.match(bodies[0].body, /kl=de-de/u, "DuckDuckGo is asked for the German market");
  assert.match(bodies[0].body, /q=best\+headphones/u, "and for the words the model chose");

  // A DuckDuckGo challenge falls through to Exa, which has no region option but does take an objective.
  bodies.length = 0;
  route(url => url.startsWith("https://mcp.exa.ai/")
    ? new Response('data: {"result":{"content":[{"type":"text","text":"Title: Kopfhorer\\nURL: https://93.184.216.34/test\\n"}]}}',
      { status: 200, headers: { "content-type": "text/event-stream" } })
    : new Response('<div class="anomaly-modal__box">prove you are human</div>', { status: 200, headers: { "content-type": "text/html" } }));
  const fell = await run({ query: "beste kopfhorer unter 200 euro", region: "DE" }, new AbortController().signal);
  const exa = bodies.find(row => row.url.startsWith("https://mcp.exa.ai/"));
  assert.ok(exa, "the search fell through to Exa");
  assert.match(String(JSON.parse(exa!.body).params.arguments.objective), /German/u, "Exa is told which market should rank first");
  assert.match(answer(fell).response.sources[0].url, /93\.184\.216\.34/u, "and its results still come back");

  // Nobody named a market, so nothing extra goes out.
  bodies.length = 0;
  route(() => new Response(ddgPage, { status: 200, headers: { "content-type": "text/html" } }));
  await run({ query: "best headphones" }, new AbortController().signal);
  assert.ok(!bodies[0].body.includes("kl="), `a plain search sends no region: ${bodies[0].body}`);
});

test("a result page says whether it sells anything", async t => {
  const pages: Record<string, string> = {
    "https://93.184.216.34/board": '<html><head><script type="application/ld+json">'
      + JSON.stringify({ "@type": "Product", name: "Keychron C2 Pro", offers: { "@type": "Offer", price: "74.50", priceCurrency: "USD" } })
      + "</script></head><body>A keyboard.</body></html>",
    "https://93.184.216.35/notes": "<html><body><h1>Firefox 145</h1><p>Fixed a crash on exit.</p></body></html>",
  };
  const request = async (url: URL) => new Response(pages[url.href] ?? "<html></html>", { status: 200, headers: { "content-type": "text/html" } });
  serve(t, url => new Response(url.startsWith("https://html.duckduckgo.com/")
    ? '<div class="result"><a class="result__a" href="https://93.184.216.34/board">Board</a></div>'
      + '<div class="result"><a class="result__a" href="https://93.184.216.35/notes">Firefox 145 release notes</a>'
      + '<div class="result__snippet">We recommend the **Keychron C2 Pro**.</div></div>'
    : "", { status: 200, headers: { "content-type": "text/html" } }));
  const listed = answer(await run({ query: "board review", max: 2 }, new AbortController().signal, webSearchTool(request as never, new Map(), new PageRegistry())));
  const [board, notes] = listed.response.sources;
  assert.equal(board.listing, true, "a page that prices a product is a listing");
  assert.equal(notes.listing, undefined, "a release note is not one, so its card says nothing about a price");
  assert.match(String(notes.snippet), /\*\*Keychron C2 Pro\*\*/u, "the snippet keeps the site's own markup for the renderer");
  const { applyTranscriptEvent: apply } = await import("./src/chat/transcript");
  const detail: { streamActivity?: OmpActivity[] } = { streamActivity: [] };
  apply(detail as never, { type: "tool_execution_end", toolCallId: "s", toolName: "web_search", result: { content: [], details: { response: listed.response } } } as never);
  const kept = detail.streamActivity?.[0]?.sources ?? [];
  assert.equal(kept[0].listing, true, "the listing flag survives the transcript projection");
  assert.equal(kept[1].listing, undefined, "and a plain page stays unflagged");
});

test("a page's own date is kept apart from when it was read", () => {
  const page = (head: string, body = "") => `<html><head><title>x</title>${head}</head><body>${body}</body></html>`;
  assert.equal(pageFacts(page('<meta property="article:modified_time" content="2024-12-05T10:00:00Z">')).pageDate, "2024-12-05");
  assert.equal(pageFacts(page('<script type="application/ld+json">{"dateModified":"2025-03-01"}</script>')).pageDate, "2025-03-01");
  assert.equal(pageFacts(page("", "<p>Last updated: Dec 2024</p>")).pageDate, "2024-12", "the words a page prints count too");
  assert.equal(pageFacts(page("", "<p>Updated on December 12, 2024</p>")).pageDate, "2024-12-12");
  assert.equal(pageFacts(page("", "<p>Prices change often.</p>")).pageDate, undefined, "no date stated, none invented");
});

test("a site mascot or logo is never the hero picture of a page", () => {
  const og = (src: string) => `<html><head><meta property="og:image" content="${src}"></head></html>`;
  assert.equal(pageFacts(og("https://93.184.216.34/img/site-mascot.png")).image, undefined);
  assert.equal(pageFacts(og("https://93.184.216.34/brand/cat.png")).image, undefined);
  assert.equal(pageFacts(og("https://93.184.216.34/img/story-photo.jpg")).image, "https://93.184.216.34/img/story-photo.jpg");
});

test("a date is taken from the first source that gives a real one, and the Product node wins in JSON-LD", () => {
  const page = (head: string) => `<html><head>${head}</head><body></body></html>`;
  const ld = (json: unknown) => `<script type="application/ld+json">${JSON.stringify(json)}</script>`;
  assert.equal(pageFacts(page('<meta name="date" content="last week">' + ld({ dateModified: "2025-03-01" }))).pageDate, "2025-03-01", "a bad meta falls through");
  assert.equal(pageFacts(page(ld({ "@graph": [{ "@type": "Review", dateModified: "2020-01-01" }, { "@type": "Product", dateModified: "2025-06-02" }] }))).pageDate, "2025-06-02");
  assert.equal(pageFacts(page(ld({ dateModified: "soon" }))).pageDate, undefined);
});

test("a marketing 'from' price is not the page's price, and a rented or sold out page says so", () => {
  const ld = (offer: string) => `<script type="application/ld+json">{"@type":"Product","name":"Studio","offers":{"@type":"Offer",${offer}}}</script>`;
  assert.equal(pageFacts(ld('"price":"ab 500"')).price, undefined, "ab 500 is a teaser, not a price");
  assert.equal(pageFacts(ld('"price":"from 500"')).price, undefined);
  assert.equal(pageFacts(ld('"price":"500"')).price, 500);
  assert.equal(pageFacts(ld('"price":"500","availability":"https://schema.org/SoldOut"')).unavailable, true);
  assert.equal(pageFacts(`${ld('"price":"500"')}<body><p>Schon vermietet</p></body>`).unavailable, true);
  assert.equal(pageFacts(ld('"price":"500","availability":"https://schema.org/InStock"')).unavailable, undefined);
});

test("a search result titled with button text takes its host as the title", () => {
  const row = (title: string) => `<div class="result results_links web-result "><h2 class="result__title"><a class="result__a" href="https://93.184.216.34/p">${title}</a></h2></div>`;
  assert.equal(parseDuckDuckGo(row("open price modal"), 8)[0].title, "93.184.216.34");
  assert.equal(parseDuckDuckGo(row("Keychron C2 Pro"), 8)[0].title, "Keychron C2 Pro");
});

test("one sold out offer or a sales boast does not mark a page unavailable, and lowPrice is a teaser", () => {
  const ld = (body: string) => `<script type="application/ld+json">${body}</script>`;
  const shoe = ld('{"@type":"Product","name":"Runner","offers":[{"@type":"Offer","price":"90","availability":"https://schema.org/InStock"},{"@type":"Offer","price":"90","availability":"https://schema.org/OutOfStock"}]}');
  assert.equal(pageFacts(shoe).unavailable, undefined, "one size out of stock leaves the shoe on sale");
  const allGone = ld('{"@type":"Product","name":"Runner","offers":[{"@type":"Offer","price":"90","availability":"https://schema.org/OutOfStock"},{"@type":"Offer","price":"90","availability":"https://schema.org/SoldOut"}]}');
  assert.equal(pageFacts(allGone).unavailable, true, "every offer gone is gone");
  const roundup = ld('{"@type":"ItemList","itemListElement":[{"@type":"Product","name":"One","offers":{"@type":"Offer","price":10,"availability":"https://schema.org/Discontinued"}},{"@type":"Product","name":"Two","offers":{"@type":"Offer","price":20,"availability":"https://schema.org/InStock"}}]}');
  assert.equal(pageFacts(roundup).unavailable, undefined, "a list article with one discontinued product still lists the rest");
  assert.equal(pageFacts(`${ld('{"@type":"Product","name":"Mat","offers":{"@type":"Offer","price":"20"}}')}<body>Over 2,000 already sold this month!</body>`).unavailable, undefined);
  assert.equal(pageFacts(ld('{"@type":"Product","name":"Flat","offers":{"@type":"Offer","price":"900","availability":"RentalFlatUnavailable"}}')).unavailable, true);
  assert.equal(pageFacts(ld('{"@type":"Product","name":"Flat","offers":{"@type":"AggregateOffer","lowPrice":533,"priceCurrency":"EUR"}}')).price, undefined, "a numeric lowPrice is a teaser too");
  assert.equal(amount("CA$ 500"), 500, "CA$ is a currency, not 'circa'");
});
