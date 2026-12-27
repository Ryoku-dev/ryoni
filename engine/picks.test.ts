import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { OmpPick } from "../desktop/src/chat/transcript-api";
import type { ListedPick } from "./src/harness/ryoni/picks";
import type { ReadFacts } from "./src/harness/ryoni/web";
import { webTestHome } from "./web-test-home";

webTestHome();
const { applyTranscriptEvent } = await import("./src/chat/transcript");
const { rememberSecret } = await import("./src/secret-mask");
const { showPicksTool } = await import("./src/harness/ryoni/picks");
const { factsFor, listingKey, webSearchTool, PageRegistry } = await import("./src/harness/ryoni/web");

// Offline fixtures use literal public addresses, so no page or picture read needs a DNS answer.
const png = new Uint8Array(Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), Buffer.alloc(64, 1)]));
const html = (body: string) => new Response(body, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
const shopPage = `<html><head>
<meta property="og:image" content="/board.png">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Keychron C2 Pro",
 "offers":{"@type":"Offer","price":"74.50","priceCurrency":"USD"}}</script>
</head><body></body></html>`;
/** A page with a price and no picture at all. */
const plainPage = '<html><head><meta property="og:price:amount" content="1200">'
  + '<meta property="og:price:currency" content="jpy"></head><body></body></html>';
/** A page with a site icon and no listing picture at all. */
const iconPage = '<html><head><link rel="icon" type="image/png" href="/i.png">'
  + '<meta property="og:site_name" content="Keychron"></head><body></body></html>';
/** A round-up: it prices several boards, so none of its prices is any one pick's price. */
const articlePage = `<html><head><meta property="og:image" content="/roundup.png"><script type="application/ld+json">{"@context":"https://schema.org","@graph":[
 {"@type":"Product","name":"Keychron C2 Pro","offers":{"@type":"Offer","price":"74.50","priceCurrency":"USD"}},
 {"@type":"Product","name":"Royal Kludge RK84","offers":{"@type":"Offer","price":"89.00","priceCurrency":"USD"}}]
 }</script></head><body></body></html>`;
const searchResults = `<div class="result results_links results_links_deep web-result ">
  <h2 class="result__title"><a class="result__a" href="https://93.184.216.34/board">Keychron C2 Pro</a></h2>
</div>`;
const twoResults = `<div class="result results_links results_links_deep web-result ">
  <h2 class="result__title"><a class="result__a" href="https://93.184.216.40/icon">Keychron C2 Pro</a></h2>
</div>
<div class="result results_links results_links_deep web-result ">
  <h2 class="result__title"><a class="result__a" href="https://93.184.216.41/page">Another board</a></h2>
</div>`;

const shop = async (url: URL) => url.hostname === "www.bing.com" ? html("") : url.pathname.endsWith(".png")
  ? new Response(new Uint8Array([...png, Number(url.hostname.split(".").at(-1))]), { headers: { "content-type": "image/png" } })
  : url.pathname === "/plain" ? html(plainPage)
    : url.pathname === "/article" ? html(articlePage)
      : url.pathname === "/icon" || url.pathname === "/page" ? html(iconPage) : html(shopPage);

type Tool = ReturnType<typeof showPicksTool>;
type ToolRun = { content: { type: string; text?: string }[]; details?: Record<string, unknown> };
const run = (input: unknown, using: Tool, signal = new AbortController().signal) =>
  using.execute("call-1", input as never, signal, undefined, undefined as never) as Promise<ToolRun>;
const body = (value: ToolRun) => value.content.flatMap(part => part.text ?? []).join("\n");
const shown = (value: ToolRun) => JSON.parse(JSON.stringify(value.details ?? {})) as { title: string; picks: ListedPick[] };
const pick = (rest: Record<string, unknown> = {}) => ({ name: "Keychron C2 Pro",
  url: "https://93.184.216.34/board", why: "Hot swappable and wireless under the budget.", ...rest });

/** The pages this run pretends web_search handed the model. show_picks reads no other address. */
function listed(...urls: string[]) {
  const pages = new PageRegistry();
  pages.listed(urls);
  return pages;
}
const boards = () => listed("https://93.184.216.34/board", "https://93.184.216.35/board",
  "https://93.184.216.36/plain", "https://93.184.216.37/plain", "https://93.184.216.36/board");

/** Replace fetch for one test. Nothing here reaches the network. */
function serve(t: TestContext, route: (url: string) => Response) {
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = (async (input: string | URL | Request) =>
    route(String(input instanceof Request ? input.url : input))) as unknown as typeof fetch;
}

const reply = (n: number, title: string) => `Showing ${n} picks for “${title}”. Each card already shows its name, price and reason, so write two or three sentences that compare them. Do not list the picks again and do not repeat their prices.`;

test("the tool copy says what the user will actually see", async () => {
  // Cards only appear for listings with a picture or a price, so the description must not promise them always.
  assert.match(webSearchTool().description, /lists the sources under the search step/u);
  assert.doesNotMatch(webSearchTool().description, /shows the results to the user as cards/u);
  assert.match(showPicksTool().description, /instead of listing them again/u);
  const shape = showPicksTool().parameters as unknown as { properties: { items: { items: { properties: { url: { description: string } } } } } };
  assert.match(shape.properties.items.items.properties.url.description, /exactly as web_search or web_read returned it/u,
    "the gate is useless if the model writes its own link");
});

test("a pick keeps its price, badge and the picture its page gave, and no rating of the model's own", async () => {
  const result = await run({ title: "  Mechanical\nkeyboards under $100 ", items: [
    pick({ price: "74.504", currency: "usd", rating: 4.44, badge: "  Best value " }),
    pick({ name: "Royal Kludge RK84", url: "https://93.184.216.35/board", price: 0, currency: "USDD", rating: 6 }),
  ] }, showPicksTool(shop, new Map(), listed("https://93.184.216.34/board", "https://93.184.216.35/board")));
  assert.equal(shown(result).title, "Mechanical keyboards under $100");
  assert.equal(body(result), reply(2, "Mechanical keyboards under $100"));
  const [first, second] = shown(result).picks;
  const { image, priceSource, readAt, ...facts } = first;
  assert.deepEqual(facts, { name: "Keychron C2 Pro", url: "https://93.184.216.34/board",
    why: "Hot swappable and wireless under the budget.", product: true, price: 74.5, currency: "USD", badge: "Best value" });
  assert.equal(priceSource, "93.184.216.34");
  assert.match(String(readAt), /^\d{4}-\d{2}-\d{2}T/u, "and says when the page was read");
  assert.match(image!.id, /^[a-f0-9]{64}$/u);
  assert.equal(image!.mimeType, "image/png");
  assert.equal(image!.name, "Pick image for 93.184.216.34");
  assert.deepEqual({ ...second, image: undefined }, { name: "Royal Kludge RK84", url: "https://93.184.216.35/board",
    why: "Hot swappable and wireless under the budget.", product: true, price: 74.5, currency: "USD", priceSource: "93.184.216.35",
    readAt: second.readAt, image: undefined },
    "a price of zero and a four letter currency are dropped, and the page’s own price fills the gap");
  assert.ok(second.image && second.image.id !== image!.id, "different page pictures are not changed");
});

test("a card shows stars only when its own page gives them", async () => {
  const rated = (stars: string) => `<html><head><script type="application/ld+json">{"@type":"Product","name":"Mixer","offers":{"@type":"Offer","price":"99","priceCurrency":"USD"},
    "aggregateRating":{"@type":"AggregateRating","ratingValue":"${stars}","reviewCount":"12"}}</script></head><body></body></html>`;
  const roundup = `<html><head><script type="application/ld+json">{"@graph":[{"@type":"Product","name":"Mixer","offers":{"@type":"Offer","price":"99"}},
    {"@type":"Product","name":"Other mixer","aggregateRating":{"@type":"AggregateRating","ratingValue":"4.9"}}]}</script></head><body></body></html>`;
  const request = async (url: URL) => url.pathname === "/rated" ? html(rated("4.2")) : url.pathname === "/roundup" ? html(roundup) : shop(url);
  const pages = listed("https://93.184.216.34/rated", "https://93.184.216.35/board", "https://93.184.216.36/roundup");
  const items = [pick({ name: "Mixer", url: "https://93.184.216.34/rated", rating: 4.9 }), pick({ url: "https://93.184.216.35/board", rating: 4.5 }),
    pick({ name: "Mixer", url: "https://93.184.216.36/roundup", rating: 4.5 }), pick({ name: "Never read", url: "https://93.184.216.77/x", rating: 4.1 })];
  const seen: ReadFacts = new Map(), tool = showPicksTool(request, seen, pages);
  const stars = [4.2, undefined, undefined, undefined];
  assert.deepEqual(shown(await run({ title: "Mixers", items }, tool)).picks.map(row => row.rating), stars,
    "not for a page without one, a list of several products or a page nobody read");
  assert.deepEqual(shown(await run({ title: "Mixers", items }, tool)).picks.map(row => row.rating), stars, "a page read before gives the same stars");
  assert.doesNotMatch(JSON.stringify(tool.parameters), /"rating"/u, "the model is not asked for one");
});

test("a pick with no price takes the one its page lists", async () => {
  const pages = listed("https://93.184.216.36/plain", "https://93.184.216.37/plain");
  const result = await run({ title: "Ramen in Shinjuku", items: [
    pick({ name: "Fuunji", url: "https://93.184.216.36/plain" }), pick({ name: "Nagi", url: "https://93.184.216.37/plain" }),
  ] }, showPicksTool(shop, new Map(), pages));
  assert.deepEqual(shown(result).picks.map(row => [row.price, row.currency, row.image]),
    [[1200, "JPY", undefined], [1200, "JPY", undefined]], "no picture and still a card");
  const given = await run({ title: "Ramen in Shinjuku", items: [
    pick({ name: "Fuunji", url: "https://93.184.216.36/plain", price: 950, currency: "JPY" }),
    pick({ name: "Nagi", url: "https://93.184.216.37/plain" }),
  ] }, showPicksTool(shop, new Map(), pages));
  assert.deepEqual([shown(given).picks[0].price, shown(given).picks[0].priceSource], [950, "model"],
    "a price on a page that names no product does not overwrite the one the model gave");
});

test("a price on the card says where it came from", async () => {
  const reads: string[] = [];
  const request = async (url: URL) => { reads.push(url.href); return shop(url); };
  const result = await run({ title: "Boards", items: [
    pick({ price: 950, currency: "usd" }),                                    // page has 74.50 USD
    pick({ name: "Fuunji", url: "https://93.184.216.36/plain" }),              // page only
    pick({ name: "Zoom", url: "https://93.184.216.77/board", price: 39 }),      // never read
    pick({ name: "No price", url: "https://93.184.216.78/plain" }),            // none anywhere
  ] }, showPicksTool(request, new Map(), listed("https://93.184.216.34/board", "https://93.184.216.36/plain")));
  assert.deepEqual(shown(result).picks.map(row => [row.price, row.currency, row.priceSource]), [
    [74.5, "USD", "93.184.216.34"], [1200, "JPY", "93.184.216.36"], [39, undefined, "model"], [undefined, undefined, undefined],
  ], "a page price carries its host and a model-only price says it was not checked");
});

test("every pick gets its own three second budget, and one slow page does not fail the rest", async t => {
  const budgets: number[] = [];
  const timeout = t.mock.method(AbortSignal, "timeout", (ms: number) => {
    budgets.push(ms);
    return AbortSignal.abort(new DOMException("Timed out", "TimeoutError"));
  });
  const result = await run({ title: "Boards", items: [pick(), pick({ url: "https://93.184.216.35/board" })] },
    showPicksTool(shop, new Map(), listed("https://93.184.216.34/board", "https://93.184.216.35/board")));
  assert.deepEqual(budgets.slice(1), [3_000, 3_000], "one page-read deadline per pick");
  assert.ok(budgets[0] < 4_000, "page reads and picture searches have a shared outer deadline");
  assert.equal(timeout.mock.callCount(), 3);
  assert.deepEqual(shown(result).picks.map(row => [row.image, row.price]), [[undefined, undefined], [undefined, undefined]],
    "a page that runs out of time leaves its card standing");
  assert.equal(body(result), reply(2, "Boards"));
});

test("the picks are read at the same time", async () => {
  let live = 0, peak = 0;
  const slow = async (url: URL) => {
    live += 1;
    peak = Math.max(peak, live);
    await new Promise(resolve => setTimeout(resolve, 40));
    live -= 1;
    return shop(url);
  };
  const result = await run({ title: "Three boards", items: [pick(),
    pick({ url: "https://93.184.216.35/board" }), pick({ url: "https://93.184.216.36/board" })] },
    showPicksTool(slow, new Map(), listed("https://93.184.216.34/board", "https://93.184.216.35/board", "https://93.184.216.36/board")));
  assert.equal(shown(result).picks.length, 3);
  assert.equal(peak, 3, "all three pages are open at once");
});

test("a pick whose page the search never named may search only Bing by name", async () => {
  const reads: string[] = [];
  const request = async (url: URL) => { reads.push(url.href); return shop(url); };
  const result = await run({ title: "Boards", items: [
    pick({ price: 61, currency: "usd", rating: 4.3, badge: "Best value" }),
    pick({ name: "Royal Kludge RK84", url: "https://93.184.216.99/board", price: 39, why: "Cheap and hot swappable." }),
  ] }, showPicksTool(request, new Map(), listed()));
  assert.deepEqual(reads.map(at => [new URL(at).hostname, new URL(at).searchParams.get("q")]),
    [["www.bing.com", "Keychron C2 Pro"], ["www.bing.com", "Royal Kludge RK84"]], "no unlisted page is fetched");
  assert.deepEqual(shown(result).picks.map(row => [row.name, row.url, row.price, row.currency, row.rating, row.badge, row.image]),
    [["Keychron C2 Pro", "https://93.184.216.34/board", 61, "USD", undefined, "Best value", undefined],
      ["Royal Kludge RK84", "https://93.184.216.99/board", 39, undefined, undefined, undefined, undefined]],
    "the card is built from the model's own fields, picture and all");
});

test("an ordinary product slug is kept as a link and read", async () => {
  // Words that end in -ask-, -desk- or -flask- used to read as an OpenAI key and dropped the whole pick.
  const urls = ["https://example.com/standing-desk-electric-height-adjustable",
    "https://example.com/hydro-flask-wide-mouth-32oz", "https://example.com/office-task-chair-ergonomic",
    "https://www.ikea.com/us/en/p/bekant-desk-white-s19006323/", "https://example.com/sk-hynix-platinum-p41-2tb",
    "https://example.com/sk-ii-facial-treatment-essence", new URL("https://ja.wikipedia.org/wiki/キーボード").href,
    new URL("https://ru.wikipedia.org/wiki/Клавиатура").href];
  const reads: string[] = [];
  const request = async (href: URL) => { reads.push(href.href); return shop(href); };
  const result = await run({ title: "Desks and chairs", items: urls.map((url, index) => pick({ name: `Pick ${index}`, url, price: 40 + index })) },
    showPicksTool(request, new Map(), listed(...urls)));
  assert.deepEqual(shown(result).picks.map(row => row.url), urls, "every slug stays on the list");
  for (const url of urls) assert.ok(reads.some(at => at.startsWith(url.replace(/\/$/u, ""))), `${url} is read for its picture`);
});

test("a page this chat already read gives a pick its picture", async () => {
  const pages = new PageRegistry();
  pages.note("https://93.184.216.34/board");
  const reads: string[] = [];
  const request = async (url: URL) => { reads.push(url.href); return shop(url); };
  const result = await run({ title: "Boards", items: [pick(), pick({ name: "RK84", url: "https://93.184.216.35/board" })] },
    showPicksTool(request, new Map(), pages));
  assert.ok(reads.includes("https://93.184.216.34/board"), "a page web_read opened is one the card may fetch");
  assert.ok(shown(result).picks[0].image, "and it comes back with its picture");
  assert.deepEqual(reads.filter(at => at.includes("93.184.216.35")), [], "a page nobody named is still left alone");
});

test("a pick link holding a credential is dropped and never fetched", async () => {
  rememberSecret("hunter2isharedvalue");
  for (const url of ["https://93.184.216.34/board?token=sk-abcdefghijkl",
    "https://93.184.216.34/board?next=https://evil.example/p?password=secret12345678",
    "https://93.184.216.34/board?ref=hunter2isharedvalue"]) {
    const reads: string[] = [];
    const request = async (href: URL) => { reads.push(href.href); return shop(href); };
    const result = await run({ title: "Boards", items: [pick({ url }),
      pick({ name: "RK84", url: "https://93.184.216.35/board" }), pick({ name: "Zoom", url: "https://93.184.216.36/plain" })] },
      showPicksTool(request, new Map(), listed(url, "https://93.184.216.35/board", "https://93.184.216.36/plain")));
    assert.deepEqual(shown(result).picks.map(row => row.url), ["https://93.184.216.35/board", "https://93.184.216.36/plain"], url);
    assert.deepEqual(reads.filter(at => at.includes("93.184.216.34")), [], `${url} is never fetched`);
  }
});

test("a pick whose link only names an ordinary parameter stays and is fetched", async () => {
  for (const url of ["https://93.184.216.34/board?code=1234", "https://93.184.216.34/board?key=a-minor",
    "https://93.184.216.34/board?area_code=91"]) {
    const reads: string[] = [];
    const request = async (href: URL) => { reads.push(href.href); return shop(href); };
    const result = await run({ title: "Boards", items: [pick({ url }),
      pick({ name: "Royal Kludge RK84", url: "https://93.184.216.35/board" })] },
      showPicksTool(request, new Map(), listed(url, "https://93.184.216.35/board")));
    assert.deepEqual(shown(result).picks.map(row => row.url), [url, "https://93.184.216.35/board"], `${url} is a page`);
    assert.ok(reads.includes(url), `${url} is fetched`);
  }
});

test("picks that share one article keep the prices the model gave", async () => {
  const reads: string[] = [];
  const request = async (url: URL) => { reads.push(url.href); return shop(url); };
  const article = "https://93.184.216.60/article";
  const shared = await run({ title: "Boards", items: [
    pick({ name: "Keychron C2 Pro", url: article, price: 74, currency: "usd" }),
    pick({ name: "Royal Kludge RK84", url: article, price: 89, currency: "usd" }),
  ] }, showPicksTool(request, new Map(), listed(article)));
  assert.deepEqual(shown(shared).picks.map(row => [row.price, row.priceSource]), [[74, "model"], [89, "model"]],
    "two picks citing one round-up: the page prices neither of them");
  const named = await run({ title: "Boards", items: [
    pick({ name: "Royal Kludge RK84", url: article, price: 99 }),
    pick({ name: "Keychron C2 Pro", url: "https://93.184.216.34/board", price: 120 }),
  ] }, showPicksTool(request, new Map(), listed(article, "https://93.184.216.34/board")));
  assert.deepEqual(shown(named).picks.map(row => [row.price, row.priceSource]), [[99, "model"], [74.5, "93.184.216.34"]],
    "a round-up about another board does not price this one, and a product page still does");
});

test("unpriced picks sharing a round-up inherit neither its price nor its picture", async () => {
  const url = "https://93.184.216.60/article";
  const seen: ReadFacts = new Map();
  for (const cache of [new Map(), seen]) {
    if (cache === seen) {
      await run({ title: "Boards", items: [pick({ url }), pick({ url: "https://93.184.216.61/board" })] },
        showPicksTool(shop, seen, listed(url)));
    }
    const result = await run({ title: "Boards", items: [pick({ url }), pick({ url, name: "Royal Kludge RK84" })] },
      showPicksTool(shop, cache, listed(url)));
    assert.deepEqual(shown(result).picks.map(row => [row.price, row.priceSource, row.image]),
      [[undefined, undefined, undefined], [undefined, undefined, undefined]], "a shared article provides no product facts");
  }
});

test("different listed queries keep their own picture and price", async () => {
  const base = "https://93.184.216.34/item", alpha = `${base}?id=1`, beta = `${base}?id=2`;
  const reads: string[] = [];
  const request = async (url: URL) => {
    reads.push(url.href);
    return url.pathname === "/item"
      ? html(shopPage.replace("74.50", url.searchParams.get("id") === "1" ? "10" : "20")
        .replace("board.png", `board${url.searchParams.get("id")}.png`))
      : new Response(new Uint8Array([...png, url.pathname === "/board1.png" ? 1 : 2]), { headers: { "content-type": "image/png" } });
  };
  const pages = listed(alpha, beta);
  const result = await run({ title: "Boards", items: [pick({ name: "Alpha", url: alpha }), pick({ name: "Beta", url: beta })] },
    showPicksTool(request, new Map(), pages));
  assert.deepEqual(reads.filter(url => url.startsWith(base)), [alpha, beta], "both listed variants are fetched at their own addresses");
  assert.ok(pages.exact(alpha) && pages.exact(beta));
  const [a, b] = shown(result).picks;
  assert.deepEqual([a.price, b.price], [10, 20]);
  assert.ok(a.image && b.image && a.image.id !== b.image.id);
});

test("an unlisted query never borrows a listed sibling", async () => {
  const base = "https://93.184.216.34/item", reads: string[] = [];
  const request = async (url: URL) => { reads.push(url.href); return shop(url); };
  const result = await run({ title: "Boards", items: [pick({ url: `${base}?id=3`, price: 30 }), pick({ url: "https://93.184.216.35/board" })] },
    showPicksTool(request, new Map(), listed(`${base}?id=1`, `${base}?id=2`)));
  const gamma = shown(result).picks[0];
  assert.deepEqual([gamma.price, gamma.priceSource, gamma.image], [30, "model", undefined], "an unlisted variant keeps just the model's price");
  assert.ok(reads.every(at => new URL(at).hostname === "www.bing.com"), "image searches do not visit the unlisted variant");
});

test("a pick is read only at the address the search returned", async () => {
  const reads: string[] = [];
  const request = async (url: URL) => { reads.push(url.href); return shop(url); };
  const exact = "https://93.184.216.34/board?variant=4045", other = "https://93.184.216.35/board";
  const result = await run({ title: "Boards", items: [pick({ url: exact }),
    pick({ name: "RK84", url: `${other}?ref=partner&utm=x#reviews` })] }, showPicksTool(request, new Map(), listed(exact, other)));
  assert.equal(shown(result).picks.length, 2);
  assert.ok(reads.includes(exact), `the search's own address is fetched, got ${reads.join(" ")}`);
  assert.ok(!reads.includes(other), "a rewritten link is not the search result");
  assert.deepEqual(reads.filter(at => at.includes("ref=partner") || at.includes("#") || at.includes("variant=1")), [],
    "what the model added to a link never reaches the request");
});

test("a pick only points at a public http or https page", async () => {
  const pages = boards();
  for (const url of ["http://127.0.0.1/board", "http://10.0.0.5/", "http://169.254.169.254/latest", "http://nas.local/b",
    "http://printer.internal/", "file:///etc/passwd", "gopher://93.184.216.34/", "data:text/html,x",
    "https://user:pass@93.184.216.34/board", "93.184.216.34/board", "", "https://"]) {
    await assert.rejects(run({ title: "Boards", items: [pick({ url }), pick({ url })] }, showPicksTool(shop, new Map(), pages)),
      /public http or https link/u, url);
  }
  const mixed = await run({ title: "Boards", items: [pick(), pick({ url: "http://10.0.0.5/x" }),
    pick({ url: "http://93.184.216.35/board" })] }, showPicksTool(shop, new Map(), pages));
  assert.deepEqual(shown(mixed).picks.map(row => row.url), ["https://93.184.216.34/board", "http://93.184.216.35/board"],
    "a private address drops that pick, and a plain http page is still allowed");
});

test("the list needs a title and two complete picks, and stops at eight", async () => {
  const pages = boards();
  await assert.rejects(run({ items: [pick(), pick()] }, showPicksTool(shop, new Map(), pages)), /short title/u);
  await assert.rejects(run({ title: "Boards", items: [pick()] }, showPicksTool(shop, new Map(), pages)), /2 to 8 picks/u);
  await assert.rejects(run({ title: "Boards", items: [pick(), { name: "No reason", url: "https://93.184.216.35/b" },
    pick({ why: "The password: hunter2 board" }), pick({ name: "   " })] }, showPicksTool(shop, new Map(), pages)),
    /2 to 8 picks/u, "a pick with no reason, one whose reason holds a credential and one with no name are all refused");
  const many = Array.from({ length: 12 }, (_, index) => pick({ name: `Board ${index}`, url: `https://93.184.216.3${index % 6}/b${index}` }));
  assert.equal(shown(await run({ title: "Boards", items: many }, showPicksTool(shop, new Map(), pages))).picks.length, 8, "the cap holds");
});

test("a pick reuses the picture an earlier search in this session already fetched", async t => {
  const seen: ReadFacts = new Map(), pages = new PageRegistry();
  const reads: string[] = [];
  const request = async (url: URL) => { reads.push(url.href); return shop(url); };
  serve(t, address => address.startsWith("https://html.duckduckgo.com") ? html(searchResults) : new Response("no", { status: 404 }));
  await run({ query: "mechanical keyboards" }, webSearchTool(request, seen, pages));
  assert.deepEqual([...seen.keys()], [listingKey("https://93.184.216.34/board")], "the search remembered the page");
  assert.equal(pages.readable("https://93.184.216.34/board"), "https://93.184.216.34/board", "and the address it handed out");
  assert.equal(listingKey("https://93.184.216.34/board#reviews"), listingKey("https://93.184.216.34/board"),
    "a fragment is not a different resource");
  reads.length = 0;
  const result = await run({ title: "Boards", items: [pick({ url: "https://93.184.216.34/board#reviews", price: 950, currency: "usd" }),
    pick({ url: "https://93.184.216.99/board" })] }, showPicksTool(request, seen, pages));
  const [reused, quiet] = shown(result).picks;
  assert.deepEqual(reads.filter(url => url.includes("93.184.216.34")), [], "a page the search read is not read again");
  assert.equal(reused.image?.id, factsFor(seen, "https://93.184.216.34/board").image?.id);
  assert.deepEqual([reused.price, reused.currency, reused.priceSource], [74.5, "USD", "93.184.216.34"],
    "and the price that same read found wins, with the page that listed it");
  assert.deepEqual(reads.filter(url => url.includes("93.184.216.99")), [], "a page the search never named is left alone");
  assert.equal(quiet.image, undefined, "and its card stands without a picture");
  assert.equal(seen.size, 1, "only the searched page is remembered");
});

test("a pick with no picture carries the site icon the search already cached", async t => {
  const seen: ReadFacts = new Map(), pages = new PageRegistry();
  const reads: string[] = [];
  const request = async (url: URL) => { reads.push(url.href); return shop(url); };
  serve(t, address => address.startsWith("https://html.duckduckgo.com") ? html(twoResults) : new Response("no", { status: 404 }));
  await run({ query: "mechanical keyboards" }, webSearchTool(request, seen, pages));
  reads.length = 0;
  const result = await run({ title: "Boards", items: [
    pick({ name: "Keychron C2 Pro", url: "https://93.184.216.40/icon" }),
    pick({ name: "Perixx PER610", url: "https://93.184.216.40/deep/page", price: 21 }),
    pick({ name: "Royal Kludge RK84", url: "https://93.184.216.42/deep/page", price: 39 }),
  ] }, showPicksTool(request, seen, pages));
  const [read, sameSite, otherHost] = shown(result).picks;
  assert.equal(read.image, undefined, "a page with no og:image leaves the card without a picture");
  assert.ok(read.favicon, "but it keeps the icon of its site");
  assert.equal(sameSite.favicon?.id, read.favicon?.id, "a second page on that host has the same mark");
  assert.equal(otherHost.favicon, undefined, "a host nobody cached an icon for has no mark to show");
  assert.equal(otherHost.price, 39, "and its card still stands on the model's own fields");
});

const picture = (id: string, source = `https://maker.example/${id}`, original = `https://cdn.example/${id}.png`, title = "Alpha Board and Beta Board") =>
  `<a class="iusc" m="${JSON.stringify({ t: title, purl: source, murl: original,
    turl: `https://th.bing.com/th/id/${id}` }).replaceAll('"', "&quot;")}"></a>`;
const pictureBytes = (tag: number) => new Response(new Uint8Array([...png, tag]), { headers: { "content-type": "image/png" } });

test("picks drop a shared image, keep a unique one and never restore a duplicate or use stock or ad pictures", async () => {
  const a = "https://93.184.216.34/alpha", b = "https://93.184.216.35/beta", c = "https://93.184.216.36/gamma";
  const queries: string[] = [], thumbs: string[] = [];
  const request = async (url: URL) => {
    if (url.hostname === "www.bing.com") {
      const name = url.searchParams.get("q")!;
      queries.push(name);
      if (name === "Gamma Board") assert.fail("a pick that keeps its own picture should not search");
      return html(picture("unrelated", undefined, undefined, "A house in summer") + picture("stock", "https://images.shutterstock.com/board")
        + picture("ad", "https://www.googleadservices.com/click")
        + picture("stock-cdn", undefined, "https://media.gettyimages.com/board.png")
        + picture("banner-resized", undefined, "https://93.184.216.34/shared.png")
        + picture("banner") + picture("gamma")
        + picture("fallback", undefined, "https://cdn.example/shared-product.png")
        + picture(name === "Alpha Board" ? "alpha-own" : "beta-own", undefined, "https://cdn.example/shared-product.png")
        + picture(name === "Alpha Board" ? "alpha-safe" : "beta-safe"));
    }
    if (url.hostname === "th.bing.com") {
      const tile = url.pathname.split("/").at(-1)!;
      thumbs.push(tile);
      if (tile === "banner") return new Response(png, { headers: { "content-type": "image/png" } });
      return pictureBytes(tile === "gamma" ? 81 : tile === "fallback" ? 82 : tile === "alpha-safe" ? 83 : 84);
    }
    if (url.pathname === "/gamma.png") return pictureBytes(81);
    if (url.pathname === "/shared.png") return new Response(png, { headers: { "content-type": "image/png" } });
    return html(`<meta property="product:price:amount" content="5"><meta property="og:image" content="/${url.pathname === "/gamma" ? "gamma" : "shared"}.png">`);
  };
  const result = await run({ title: "Boards", items: [pick({ name: "Alpha Board", url: a }),
    pick({ name: "Beta Board", url: b }), pick({ name: "Gamma Board", url: c })] },
  showPicksTool(request, new Map(), listed(a, b, c)));
  const ids = shown(result).picks.map(row => row.image?.id);
  assert.equal(new Set(ids).size, 3, "all picks have different pictures, not the shared banner");
  assert.ok(ids.every(Boolean));
  assert.deepEqual(queries.sort(), ["Alpha Board", "Beta Board"]);
  assert.ok(thumbs.includes("alpha-safe") || thumbs.includes("beta-safe"), "one pick skips the other's chosen original");
  assert.ok(thumbs.every(name => !/^(?:stock|ad|banner-resized|unrelated)/u.test(name)), "stock, ad and known originals are filtered before fetching thumbnails");
});

test("eight fallback lookups share one deadline shorter than four seconds", async t => {
  const timeouts: number[] = [], deadline = new AbortController();
  const actualTimeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    timeouts.push(ms);
    return ms < 4000 ? deadline.signal : actualTimeout(ms);
  });
  const signals: AbortSignal[] = [], queries: string[] = [];
  const request = (url: URL, signal: AbortSignal) => {
    assert.equal(url.hostname, "www.bing.com");
    signals.push(signal);
    queries.push(url.searchParams.get("q")!);
    if (signals.length === 8) queueMicrotask(() => deadline.abort());
    return new Promise<Response>((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  };
  const items = Array.from({ length: 10 }, (_, index) => pick({ name: `Board ${index}`, url: `https://maker.example/${index}` }));
  const result = await run({ title: "Boards", items }, showPicksTool(request));
  assert.deepEqual(queries, items.slice(0, 8).map(item => item.name), "only eight searches run, and all eight start before any finishes");
  assert.equal(timeouts.length, 1, "all fallback searches share one deadline");
  assert.ok(timeouts[0] < 4000);
  assert.ok(signals.every(signal => signal.aborted));
  assert.ok(shown(result).picks.every(row => row.image === undefined), "timed-out lookups leave their cards standing");
});

test("the transcript keeps what a pick card needs, up to eight picks", () => {
  const detail: Parameters<typeof applyTranscriptEvent>[0] = {};
  const many = Array.from({ length: 12 }, (_, index): Record<string, unknown> => ({
    name: `Board ${index}`, url: index === 1 ? "http://127.0.0.1/b" : `https://93.184.216.34/b${index}`,
    why: `Reason ${index}`, price: 10 + index, currency: "usd", rating: index === 2 ? 7 : 4.65, badge: "Best value",
    image: index === 0 ? { id: "a".repeat(64), mimeType: "image/png", name: "Pick image" } : { id: "not-a-ref", mimeType: "image/svg+xml", name: "bad" },
    ...(index === 0 ? { priceSource: "93.184.216.34", readAt: "2026-12-20T09:00:00.000Z" } : {}),
    ...(index === 1 ? { priceSource: "model", readAt: "yesterday" } : {}),
  }));
  applyTranscriptEvent(detail, { type: "tool_execution_end", toolCallId: "call_picks|fc_picks", toolName: "show_picks",
    result: { content: [], details: { title: "Mechanical keyboards under $100", picks: many } } });
  const activity = detail.streamActivity![0];
  assert.equal(activity.name, "show_picks");
  assert.equal(activity.summary, "Mechanical keyboards under $100");
  assert.equal(activity.picks!.length, 8, "the cap holds");
  const first: OmpPick = activity.picks![0];
  assert.deepEqual(first, { name: "Board 0", why: "Reason 0", url: "https://93.184.216.34/b0", price: 10, currency: "USD",
    rating: 4.7, badge: "Best value", image: { id: "a".repeat(64), mimeType: "image/png", name: "Pick image" },
    priceSource: "93.184.216.34", readAt: "2026-12-20T09:00:00.000Z" }, "the card keeps where and when its price came from");
  assert.equal(activity.picks![1].readAt, undefined, "a time that is not a time is dropped, as on a page card");
  assert.equal(activity.picks![1].url, undefined, "a loopback page is not one the chat may open, but its card stays");
  assert.equal(activity.picks![1].image, undefined, "a reference that is not a cached chat image is dropped");
  assert.equal(activity.picks![3].image, undefined, "every pick had the same unusable reference");
  assert.equal(activity.picks![2].rating, undefined, "a score above five is not one out of five");
  applyTranscriptEvent(detail, { type: "tool_execution_end", toolCallId: "call_thin|fc_thin", toolName: "show_picks",
    result: { content: [], details: { picks: [{ name: "No reason", url: "https://93.184.216.34/x" }, { name: "", why: "Something" }] } } });
  assert.equal(detail.streamActivity![1].picks, undefined, "a card needs a name and a reason");
  applyTranscriptEvent(detail, { type: "tool_execution_start", toolCallId: "call_live|fc_live", toolName: "show_picks",
    args: { title: "Ramen in Shinjuku", items: [] } });
  const live = detail.streamActivity!.find(row => row.id === "call_live|fc_live")!;
  assert.equal(live.summary, "Ramen in Shinjuku", "the title is known before the pictures are");
  assert.equal(live.picks, undefined, "the cards wait for the result");
  applyTranscriptEvent(detail, { type: "tool_execution_end", toolCallId: "call_src|fc_src", toolName: "show_picks",
    result: { content: [], details: { title: "Boards", picks: [
      { name: "A", why: "Reason", url: "https://93.184.216.34/a", price: 61, priceSource: "model",
        favicon: { id: "b".repeat(64), mimeType: "image/png", name: "Site icon" } },
      { name: "B", why: "Reason", url: "https://93.184.216.34/b", price: 61, priceSource: "https://evil.example/x?y=1",
        favicon: { id: "not-a-ref", mimeType: "image/svg+xml", name: "bad" } },
      { name: "C", why: "Reason", url: "https://93.184.216.34/c", price: 61, priceSource: "has spaces and words" },
    ] } } });
  assert.deepEqual(detail.streamActivity!.find(row => row.id === "call_src|fc_src")!.picks!.map(row => row.priceSource),
    ["model", "evil.example", undefined], "a card carries only the word model or a bare host");
  const marks = detail.streamActivity!.find(row => row.id === "call_src|fc_src")!.picks!;
  assert.deepEqual(marks[0].favicon, { id: "b".repeat(64), mimeType: "image/png", name: "Site icon" });
  assert.equal(marks[1].favicon, undefined, "a reference that is not a cached chat image is dropped");
});

test("derived picks take the product's own name and survive the priced filter", async () => {
  const { pricedOnly } = await import("./src/harness/ryoni/derived-picks");
  const titled = (name: string, url: string) => ({ name, url, why: "Noise cancelling for the money.", fromPage: true });
  const result = await run({ title: "From the pages I read", items: [
    titled("Buy Keychron | Shop - Free delivery", "https://93.184.216.34/board"),
    titled("Buy again | Shop", "https://93.184.216.35/board"),
  ] }, showPicksTool(shop, new Map(), listed("https://93.184.216.34/board", "https://93.184.216.35/board")));
  const kept = pricedOnly(shown(result) as unknown as Record<string, unknown>);
  assert.deepEqual((kept?.picks as unknown as ListedPick[]).map(card => card.name), ["Keychron C2 Pro", "Keychron C2 Pro"],
    "product pages that price one product name the card, and the cards pass the filter");
});

test("a pick with no readable page borrows the picture of the search card for the same product", async () => {
  const seen: ReadFacts = new Map();
  const image = { id: "c".repeat(64), mimeType: "image/png" as const, name: "Search result image" };
  seen.set(listingKey("https://93.184.216.50/board"), { image, product: "Keychron C2 Pro Wireless", products: 1, host: "93.184.216.50" });
  const result = await run({ title: "Boards", items: [pick({ url: "https://93.184.216.99/board" }),
    pick({ name: "Other board", url: "https://93.184.216.98/board" })] }, showPicksTool(shop, seen, new PageRegistry()));
  const [same, other] = shown(result).picks;
  assert.equal(same.image?.id, image.id, "the same product takes the picture the search already cached");
  assert.equal(other.image, undefined, "another product does not");
});

test("a pick whose page is rented out or sold out gets no card while two others remain", async () => {
  const rented = `<html><script type="application/ld+json">{"@type":"Product","name":"Keychron C2 Pro","offers":{"@type":"Offer","price":"74.50","priceCurrency":"USD"}}</script><body>Schon vermietet</body></html>`;
  const route = async (url: URL) => url.pathname === "/gone" ? html(rented) : shop(url);
  const result = await run({ title: "Boards", items: [pick(), pick({ url: "https://93.184.216.35/board" }), pick({ url: "https://93.184.216.36/gone" })] },
    showPicksTool(route, new Map(), listed("https://93.184.216.34/board", "https://93.184.216.35/board", "https://93.184.216.36/gone")));
  assert.deepEqual(shown(result).picks.map(card => card.url), ["https://93.184.216.34/board", "https://93.184.216.35/board"]);
});

test("a shoe page with one size out of stock keeps its pick", async () => {
  const shoe = `<html><script type="application/ld+json">{"@type":"Product","name":"Keychron C2 Pro","offers":[{"@type":"Offer","price":"74.50","priceCurrency":"USD","availability":"https://schema.org/InStock"},{"@type":"Offer","price":"74.50","priceCurrency":"USD","availability":"https://schema.org/OutOfStock"}]}</script><body>Over 2,000 already sold this month!</body></html>`;
  const route = async (url: URL) => url.pathname === "/shoe" ? html(shoe) : shop(url);
  const result = await run({ title: "Boards", items: [pick(), pick({ url: "https://93.184.216.35/board" }), pick({ url: "https://93.184.216.36/shoe" })] },
    showPicksTool(route, new Map(), listed("https://93.184.216.34/board", "https://93.184.216.35/board", "https://93.184.216.36/shoe")));
  assert.deepEqual(shown(result).picks.map(card => card.url), ["https://93.184.216.34/board", "https://93.184.216.35/board", "https://93.184.216.36/shoe"]);
});

test("a round-up's banner is not the picture of a pick it names", async () => {
  const url = "https://93.184.216.60/article";
  const result = await run({ title: "Boards", items: [pick({ url }), pick({ url: "https://93.184.216.36/plain", name: "Plain board" })] },
    showPicksTool(shop, new Map(), listed(url, "https://93.184.216.36/plain")));
  assert.equal(shown(result).picks[0].image, undefined, "a page that lists several products shows its own banner, not this product");
});

test("one shoe in several sizes keeps its picture", async () => {
  // A ProductGroup and its hasVariant Products are one thing for sale, not a round-up of several.
  const sizes = `<html><head><meta property="og:image" content="/shoe.png"><script type="application/ld+json">{"@context":"https://schema.org","@type":"ProductGroup","name":"Keychron C2 Pro",
   "hasVariant":[{"@type":"Product","name":"Keychron C2 Pro 42","offers":{"@type":"Offer","price":"74.50","priceCurrency":"USD"}},
   {"@type":"Product","name":"Keychron C2 Pro 43","offers":{"@type":"Offer","price":"74.50","priceCurrency":"USD"}}]}</script></head><body></body></html>`;
  const route = async (url: URL) => url.pathname === "/sizes" ? html(sizes) : shop(url);
  const url = "https://93.184.216.61/sizes";
  const result = await run({ title: "Boards", items: [pick({ url }), pick({ url: "https://93.184.216.36/plain", name: "Plain board" })] },
    showPicksTool(route, new Map(), listed(url, "https://93.184.216.36/plain")));
  assert.ok(shown(result).picks[0].image, "a product page with sizes shows its own picture");
});
