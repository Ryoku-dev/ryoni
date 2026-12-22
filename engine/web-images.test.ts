import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import type { ChatImageRef } from "../desktop/src/chat-images-api";
import type { PageRequest } from "./src/harness/ryoni/web";
import { webTestHome } from "./web-test-home";

webTestHome();
const { savedChatImage } = await import("./src/chat-images");
const { factsFor, PageRegistry } = await import("./src/harness/ryoni/web");
const { fullImage, parseBingImages, showImageTool, webImagesTool } = await import("./src/harness/ryoni/images");

const source = (n: number) => `https://studio.example/game/${n}`;
const origin = (n: number) => `https://cdn.example/scene-${n}.jpg`;
const thumbUrl = (n: number) => `https://ts3.mm.bing.net/th?id=OIP.Scene${n}&pid=15.1`;
const quote = (value: string) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
function row(n: number, overrides: Record<string, unknown> = {}, dimensions = "expw=1920&amp;exph=1080") {
  const meta = { t: `\ue000Hollow Knight scene\ue001 ${n} <b>&amp; sky</b>`, purl: source(n), murl: origin(n), turl: thumbUrl(n), ...overrides };
  return `<div class="imgpt"><a class="iusc isv" href="/images/search?view=detailV2&amp;${dimensions}" m="${quote(JSON.stringify(meta))}"><img class="mimg"></a></div>`;
}
const rows = (start: number, count: number) => Array.from({ length: count }, (_, index) => row(start + index)).join("");
const html = (value: string) => new Response(value, { headers: { "content-type": "text/html; charset=utf-8" } });
const png = (n: number, bytes = 64) => new Uint8Array(Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(bytes - 8, n)]));
const image = (data: Uint8Array<ArrayBuffer>, mime = "image/png") => new Response(data, { headers: { "content-type": mime } });
const missing = () => new Response(null, { status: 404 });
const numberOf = (url: URL) => Number(url.searchParams.get("id")?.replace("OIP.Scene", ""));
type Picture = { title: string; page: string; site: string; width?: number; height?: number; thumb: ChatImageRef };
type Result = { content: { type: string; text?: string }[]; details: { query: string; provider: string; images: Picture[] } };
const body = (result: Result) => result.content.map(part => part.text).join("\n");
const run = (tool: ReturnType<typeof webImagesTool>, input: unknown = { query: "Hollow Knight" }, signal?: AbortSignal) =>
  tool.execute("call-images", input as never, signal, undefined, undefined as never) as Promise<Result>;

function fixture(markup: string, serve = (url: URL) => image(png(numberOf(url)))) {
  const calls: URL[] = [], accept: string[] = [];
  const request: PageRequest = async (url, _signal, type) => {
    calls.push(url);
    accept.push(type);
    return url.hostname === "www.bing.com" ? html(markup) : serve(url);
  };
  return { calls, accept, request };
}

test("Bing metadata gives a clean title and only public, credential-free, deduplicated results", () => {
  const found = parseBingImages(row(1) + row(2, { murl: origin(1) + "#same" })
    + row(3, { murl: `${origin(3)}?token=fixture` }) + row(4, { purl: "http://127.0.0.1/game" })
    + row(5, { turl: "https://ts3.mm.bing.net.example/fake" }) + row(6, { turl: "http://ts3.mm.bing.net/fake" })
    + row(7, { purl: "https://studio.example/game?%74oken=fixture" }) + row(8, {}, "expw=3.5&amp;exph=20001")
    + row(9, { t: 9 }) + '<a class="iusc" m="not-json"></a>' + row(10).replace("iusc isv", "not-iusc"));
  assert.deepEqual(found.map(({ title, page, site, width, height }) => [title, page, site, width, height]), [
    ["Hollow Knight scene 1 & sky", source(1), "studio.example", 1920, 1080], ["Hollow Knight scene 8 & sky", source(8), "studio.example", undefined, undefined],
  ]);
  assert.equal(parseBingImages(rows(1, 40), 100).length, 35, "the parser is capped even for callers that ask for more");
  assert.equal(parseBingImages(rows(1, 6), 2).length, 2);
});

test("the gallery only fetches Bing, caches thumbnails and lists their source pages", async () => {
  const { request, calls } = fixture(rows(11, 6));
  const seen = new Map(), pages = new PageRegistry();
  const result = await run(webImagesTool(request, seen, pages), { query: "  Hollow\n Knight  " });
  assert.deepEqual([...calls[0].searchParams], [["q", "Hollow Knight"], ["first", "0"], ["count", "35"], ["mmasync", "1"], ["adlt", "strict"]]);
  assert.deepEqual(calls.map(url => `${url.origin}${url.pathname}`), ["https://www.bing.com/images/async",
    ...Array(6).fill("https://ts3.mm.bing.net/th")]);
  assert.equal(result.details.query, "Hollow Knight");
  assert.equal(result.details.provider, "bing");
  assert.equal(result.details.images.length, 6);
  const { thumb, ...info } = result.details.images[0];
  assert.deepEqual(info, { title: "Hollow Knight scene 11 & sky", page: source(11), site: "studio.example", width: 1920, height: 1080 });
  assert.equal(await savedChatImage(thumb), Buffer.from(png(11)).toString("base64"));
  assert.ok(pages.exact(source(11)) && !pages.exact(thumbUrl(11)) && !pages.exact(origin(11)));
  assert.equal(factsFor(seen, source(11)).image?.id, thumb.id);
  assert.match(body(result), /Hollow Knight scene 11 & sky.*studio\.example.*1920×1080.*https:\/\/studio\.example\/game\/11/u);
  assert.doesNotMatch(body(result), /cdn\.example|mm\.bing\.net/u);
  assert.ok(result.content.every(part => part.type === "text"));
  assert.doesNotMatch(JSON.stringify(result.details), /cdn\.example|mm\.bing\.net/u);
});

test("an image search does not claim it rechecked a page's price", async () => {
  const seen = new Map([[source(18), { price: 10, host: "shop.example", readAt: "2026-12-01T00:00:00.000Z" }]]);
  const { request } = fixture(row(18, { t: "Captcha diagrams" }));
  const result = await run(webImagesTool(request, seen), { query: "captcha diagrams" });
  assert.equal(result.details.images.length, 1, "a challenge word in the search query does not make a wall");
  const { price, host, readAt, image: cached } = factsFor(seen, source(18));
  assert.deepEqual([price, host, readAt], [10, "shop.example", "2026-12-01T00:00:00.000Z"], "a thumbnail is not a fresh price read");
  assert.equal(cached?.id, result.details.images[0].thumb.id);
});

test("failed or redirected thumbnails are skipped, in order, without leaving Bing", async () => {
  const { request, calls } = fixture(rows(21, 10), url => {
    switch (numberOf(url)) {
      case 21: return missing();
      case 22: return image(png(22, 400 * 1024 + 1));
      case 23: return html("not a picture");
      case 24: return image(new Uint8Array(64));
      case 25: return Response.redirect("https://external.example/a.png");
      default: return image(png(numberOf(url)));
    }
  });
  const result = await run(webImagesTool(request), { query: "Hollow Knight", max: 2 });
  assert.deepEqual(result.details.images.map(pic => pic.page), [source(26), source(27)]);
  assert.deepEqual(calls.slice(1).map(numberOf), [21, 22, 23, 24, 25, 26, 27, 28, 29, 30]);
  assert.ok(calls.every(url => ["www.bing.com", "ts3.mm.bing.net"].includes(url.hostname)));
  const allMissing = fixture(rows(21, 4), missing);
  const empty = await run(webImagesTool(allMissing.request));
  assert.deepEqual(empty.details.images, []);
  assert.match(body(empty), /no .*pictures/iu);
});

test("the HTML budget exceeds 200 KB and the gallery and thumbnail batches are capped", async () => {
  let active = 0, peak = 0;
  const padded = " ".repeat(210 * 1024) + rows(40, 35) + " ".repeat(1024 * 1024) + row(90);
  const { request, calls } = fixture(padded, url => {
    const n = numberOf(url);
    return n < 50 ? missing() : image(png(n));
  });
  const delayed: PageRequest = async (...args) => {
    if (args[0].hostname === "www.bing.com") return request(...args);
    peak = Math.max(peak, ++active);
    try { await new Promise(resolve => setImmediate(resolve)); return await request(...args); }
    finally { active--; }
  };
  const result = await run(webImagesTool(delayed), { query: "game screenshots", max: 99 });
  assert.equal(result.details.images.length, 12);
  assert.equal(result.details.images[0].page, source(50));
  assert.equal(peak, 6);
  assert.equal(calls.length, 25, "no further batch after finding enough pictures");
  const cap = fixture(" ".repeat(1024 * 1024) + row(90));
  assert.deepEqual((await run(webImagesTool(cap.request))).details.images, [], "results past 1 MB are not read");
  assert.equal(cap.calls.length, 1);
});

test("Bing refusals and challenges do not trigger another host or a browser", async () => {
  for (const [response, reason] of [
    [new Response(null, { status: 403 }), /Bing answered 403/u],
    [html("<title>Just a moment...</title><body>Captcha: verify you are human</body>"), /Bing answered 200/u],
    [html('<iframe src="https://challenges.cloudflare.com/challenge"></iframe>'), /Bing answered 200/u],
    [Response.redirect("https://external.example/closed"), /Image search is unavailable/u],
  ] as const) {
    const contacted: string[] = [];
    const tool = webImagesTool(async url => { contacted.push(url.hostname); return response; });
    await assert.rejects(run(tool), error => reason.test(String(error)) && /do not open the browser/u.test(String(error)));
    assert.deepEqual(contacted, ["www.bing.com"]);
  }
});

test("unrelated Bing results cannot become gallery pictures", async () => {
  const { request, calls } = fixture(row(91, { t: "Seaside summer rentals" }) + row(92, { t: "Happy Winter Solstice" }) + row(93));
  const result = await run(webImagesTool(request), { query: "Real screenshots of the game Hollow Knight" });
  assert.deepEqual(result.details.images.map(pic => pic.page), [source(93)], "images unrelated to the named game stay out of the gallery");
  assert.deepEqual(calls.slice(1).map(numberOf), [93], "unrelated thumbs are not downloaded");
});

test("if a detailed search has no matching pictures, try its subject once", async () => {
  const queries: (string | null)[] = [];
  const tool = webImagesTool(async url => {
    if (url.hostname !== "www.bing.com") return image(png(94));
    const q = url.searchParams.get("q");
    queries.push(q);
    return html(q === "Hollow Knight" ? row(94) : row(95, { t: "Summer rentals" }));
  });
  const result = await run(tool, { query: "Hollow Knight game screenshots" });
  assert.deepEqual(queries, ["Hollow Knight game screenshots", "Hollow Knight"], "retry only the subject, on the same provider");
  assert.deepEqual(result.details.images.map(pic => pic.page), [source(94)]);
});

test("invalid and credential-shaped queries make no request", async () => {
  const tool = webImagesTool(async () => { assert.fail("invalid queries do not leave the engine"); });
  for (const query of ["a", "a".repeat(241), 123]) await assert.rejects(run(tool, { query }), /2 to 240 characters/u);
  await assert.rejects(run(tool, { query: "password=fixture" }), /Remove credentials/u);
});

test("full size uses only a registered original, checks every redirect and caches valid bytes", async () => {
  const { request } = fixture(row(101));
  const { thumb } = (await run(webImagesTool(request))).details.images[0];
  const contacted: string[] = [];
  const full = await fullImage({ ...thumb, name: "https://do-not-fetch.example/" }, async url => {
    contacted.push(url.href);
    return url.hostname === "cdn.example" ? Response.redirect("https://other-cdn.example/full.png") : image(png(101, 6 * 1024 * 1024));
  });
  assert.deepEqual(contacted, [origin(101), "https://other-cdn.example/full.png"]);
  assert.ok(full && full.id !== thumb.id);
  assert.equal(Buffer.from((await savedChatImage(full!))!, "base64").length, 6 * 1024 * 1024);
  for (const response of [html("not an image"), image(png(1, 6 * 1024 * 1024 + 1)),
    Response.redirect("http://10.0.0.1/full"), Response.redirect("https://cdn.example/full?%74oken=fixture")]) {
    const calls: string[] = [];
    assert.equal(await fullImage(thumb, async url => { calls.push(url.href); return response; }), undefined);
    assert.deepEqual(calls, [origin(101)]);
  }
  contacted.length = 0;
  const unexpected = async (url: URL) => { contacted.push(url.href); return missing(); };
  for (const ref of [{ ...thumb, id: "0".repeat(64) }, { ...thumb, id: thumb.id + "/not-a-ref" }]) {
    assert.equal(await fullImage(ref, unexpected), undefined);
  }
  assert.equal(await fullImage(thumb, unexpected, AbortSignal.abort()), undefined);
  assert.deepEqual(contacted, [], "unknown refs and cancelled fetches make no request");
});

/** A real local fixture server, so the bytes, the status and the headers are the genuine thing. */
async function fixtures(t: TestContext, routes: Record<string, { status: number; type: string; body?: Uint8Array | string }>) {
  const server = createServer((request, response) => {
    const row = routes[request.url ?? ""];
    if (!row) { response.writeHead(404).end("nothing"); return; }
    response.writeHead(row.status, { "content-type": row.type });
    response.end(row.body === undefined ? Buffer.alloc(0) : Buffer.from(row.body as never));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // The tool sees a public address; the transport reads it off the fixture server behind it.
  const request: PageRequest = async url => {
    const found = await fetch(origin + url.pathname, { redirect: "manual" });
    return new Response(await found.arrayBuffer(), { status: found.status, headers: { "content-type": found.headers.get("content-type") ?? "" } });
  };
  return request;
}

const picture = "https://93.184.216.34/board/red-square.png";

test("an image address the owner gave is fetched and shown", async t => {
  const request = await fixtures(t, { "/board/red-square.png": { status: 200, type: "image/png", body: Buffer.from(png(1, 4096)) } });
  const pages = new PageRegistry();
  pages.note(picture);
  const shown = await (showImageTool(request, pages).execute("call-one", { url: picture }, new AbortController().signal, undefined, undefined as never) as Promise<Result & { details: { images: Picture[] } }>);
  assert.equal(shown.details.images.length, 1, "one picture");
  assert.equal(shown.details.images[0].page, picture, "the card opens the address it came from");
  assert.equal(shown.details.images[0].title, "red-square.png", "and is named for the file");
  assert.match(shown.content.map(part => part.text ?? "").join(""), /shown|user/iu, "the model is told the owner already sees it");
  const { applyTranscriptEvent } = await import("./src/chat/transcript");
  const detail: { streamActivity?: { gallery?: unknown[] }[] } = { streamActivity: [] };
  applyTranscriptEvent(detail as never, { type: "tool_execution_end", toolCallId: "call-one", toolName: "show_image",
    result: { content: shown.content, details: shown.details } } as never);
  assert.equal(detail.streamActivity?.[0]?.gallery?.length, 1, "the transcript carries the picture, not a link");
});

test("a refused or unreadable address gets one line with the reason", async t => {
  const request = await fixtures(t, {
    "/board/locked.png": { status: 403, type: "text/html", body: "no" },
    "/board/gone.png": { status: 404, type: "image/png" },
    "/board/page.html": { status: 200, type: "text/html", body: "<h1>not a picture</h1>" },
  });
  const pages = new PageRegistry();
  const tool = showImageTool(request, pages);
  const lines: Record<string, string> = {};
  for (const path of ["/board/locked.png", "/board/gone.png", "/board/page.html"]) {
    const url = "https://93.184.216.34" + path;
    pages.note(url);
    const failed = await (tool.execute("call-x", { url }, new AbortController().signal, undefined, undefined as never) as Promise<unknown>)
      .then(() => undefined, (error: Error) => error);
    assert.ok(failed, `${path} must not answer as a shown picture`);
    assert.ok(failed.message.length < 160, `one line, got ${failed.message}`);
    lines[path] = failed.message;
  }
  assert.match(lines["/board/locked.png"], /403/u, "the refused file names the status it got");
  assert.match(lines["/board/gone.png"], /404/u, "a missing file says so");
  assert.match(lines["/board/page.html"], /not an image/iu, "and a page that is not a picture says that");
});

test("a local or private address is refused, with the reason, and never fetched", async t => {
  const request = await fixtures(t, { "/board/red-square.png": { status: 200, type: "image/png", body: Buffer.from(png(1, 4096)) } });
  let asked = 0;
  const counting: PageRequest = async (url, signal, accept) => { asked += 1; return request(url, signal, accept); };
  const pages = new PageRegistry();
  pages.note("http://127.0.0.1:9980/red-square.png");
  await assert.rejects(showImageTool(counting, pages).execute("call-local", { url: "http://127.0.0.1:9980/red-square.png" },
    new AbortController().signal, undefined, undefined as never) as Promise<unknown>, /local|private|not a public/iu);
  assert.equal(asked, 0, "the rule is followed, so no socket was opened for it");
});

test("a picture whose title lacks the asked name is dropped, even when it shares part of it", async () => {
  const { request } = fixture(row(81, { t: "Resident Evil 4 remake concept art" }) + row(82, { t: "Resident Evil film poster" })
    + row(83, { t: "Resident Evil Requiem screenshot" }));
  const result = await run(webImagesTool(request), { query: "Resident Evil Requiem 2026 game screenshots" });
  assert.deepEqual(result.details.images.map(pic => pic.page), [source(83)], "only the named game stays, and the year need not be in a title");
});

test("a lowercase descriptor in a three word query does not drop a picture of the place", async () => {
  const { request } = fixture(row(91, { t: "Tokyo skyline" }) + row(92, { t: "Osaka castle at night" }));
  const result = await run(webImagesTool(request), { query: "Tokyo skyline at night" });
  assert.deepEqual(result.details.images.map(pic => pic.page), [source(91)]);
});

test("a long product query keeps a picture titled with the product's name", async () => {
  const { request } = fixture(row(93, { t: "Sony WH-1000XM5 black" }) + row(94, { t: "Bose QuietComfort headphones" }));
  const result = await run(webImagesTool(request), { query: "Sony WH-1000XM5 black headphones product photo" });
  assert.deepEqual(result.details.images.map(pic => pic.page), [source(93)]);
});

test("a numbered title is kept apart from its neighbours, and one page and title gives one picture", async () => {
  const { request } = fixture(row(95, { t: "GTA 5 Online" }) + row(96, { t: "GTA 6 screenshot leak" })
    + row(97, { t: "GTA 6 screenshot leak", purl: source(96), murl: origin(197) }));
  const result = await run(webImagesTool(request), { query: "GTA 6 screenshots" });
  assert.deepEqual(result.details.images.map(pic => pic.page), [source(96)], "GTA 5 is dropped and the repeat is not shown twice");
});

test("two pictures on one gallery page with the same title are both kept when their sizes differ", () => {
  const found = parseBingImages(row(1, { t: "Gallery" }) + row(2, { t: "Gallery", purl: source(1) }, "expw=800&amp;exph=600"));
  assert.deepEqual(found.map(pic => pic.original), [origin(1), origin(2)]);
});
