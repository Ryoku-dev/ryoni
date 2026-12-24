import { lookup } from "node:dns/promises";
import { get as getHttp } from "node:http";
import { get as getHttps } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { Readable } from "node:stream";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { ChatImageMimeType, ChatImageRef } from "../../../../desktop/src/chat-images-api";
import { cacheListingImage, chatImageReference, type ChatImageBlock } from "../../chat-images";
import { maskSecrets, secretLike } from "../../secret-mask";
import { list, record, text } from "../adapter";

// Keyless search for the built-in harness. DuckDuckGo's HTML endpoint answers first and Exa's
// public MCP endpoint covers a bot check or an empty page. Result pages are read again only to
// add a site name, a price and locally cached images, so the renderer never hotlinks a host
// the user did not choose to visit.
const agent = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const duckDuckGo = "https://html.duckduckgo.com/html/";
const exaEndpoint = "https://mcp.exa.ai/mcp?tools=web_search_exa";
export const searchTimeout = 10_000;
/** One page read and the pictures it points at. Search results and show_picks share this budget. */
export const enrichTimeout = 3_000;
export const searchBytes = 1024 * 1024;
const pageBytes = 200 * 1024, thumbBytes = 400 * 1024, iconBytes = 50 * 1024;
const mostResults = 10, enrichedResults = 6, mostFacts = 60, mostPages = 200;

export interface WebSource {
  url: string;
  title: string;
  snippet?: string;
  /** og:site_name, when the page gave one. */
  site?: string;
  price?: number;
  currency?: string;
  rating?: number;
  /** When this page was last read, ISO 8601. Prices go stale, so the card says when it was checked. */
  readAt?: string;
  /** The date the page states for itself, YYYY-MM or YYYY-MM-DD. */
  pageDate?: string;
  /** The page prices a product, so its card may talk about a price. Release notes do not. */
  listing?: boolean;
  /** The page a price was read off, which is not always the address the search returned. */
  priceUrl?: string;
  /** Cached in the engine. The renderer shows these, never the remote URL. */
  image?: ChatImageRef;
  favicon?: ChatImageRef;
}

function codePoint(value: number) {
  try { return String.fromCodePoint(value); } catch { return " "; }
}

const named = new Map(Object.entries({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”" }));

export function decodeEntities(value: string) {
  return value.replace(/&#x([0-9a-f]{1,6});?|&#(\d{1,7});?|&([a-z]{2,10});/giu, (_all, hex: string, digits: string, name: string) =>
    hex ? codePoint(parseInt(hex, 16)) : digits ? codePoint(Number(digits)) : named.get(name.toLowerCase()) ?? _all);
}

/** Markup to one line. URLs go because the transcript reads a long token as a secret. */
export function plainText(value: string, limit = 300) {
  const text = decodeEntities(value.replace(/<[^>]*>/gu, ""))
    .replace(/https?:\/\/\S+/giu, " ")
    .replace(/\s+/gu, " ").trim();
  return text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text;
}

/** A search snippet quotes a page's markdown, and "## 162.0 Notes" reads as noise there. */
const snippetText = (value: string) => plainText(value.replace(/^[ \t]*#{1,6}[ \t]+/gmu, ""));

export function attribute(tag: string, name: string) {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>"']+))`, "i").exec(tag);
  const value = match?.[1] ?? match?.[2] ?? match?.[3];
  return value?.trim() || undefined;
}

/** DuckDuckGo wraps organic links in a /l/?uddg= redirect. Ads stay wrapped and are skipped. */
export function searchTargetUrl(href?: string) {
  if (!href) return undefined;
  try {
    const link = new URL(href.replaceAll("&amp;", "&"), duckDuckGo);
    const target = /(?:^|\.)duckduckgo\.com$/.test(link.hostname) && link.pathname === "/l/" ? link.searchParams.get("uddg") : undefined;
    return publicUrl(target ?? link.href)?.href;
  } catch { return undefined; }
}

// Shop pages leak button text into a title ("open price modal"). Such a label is never a name.
export const uiLabel = (value: string) => value.length <= 40
  && (/\b(?:modal|popup|popover|overlay)\b/iu.test(value) || /^(?:open|close|show|hide|toggle|skip to|add to cart|sign in|log in|menu|search)\b/u.test(value));
const resultTitle = (title: string, url: string) => uiLabel(title) ? new URL(url).hostname.replace(/^www\./u, "") : title;

export function parseDuckDuckGo(html: string, limit: number): WebSource[] {
  const found: WebSource[] = [], seen = new Set<string>();
  for (const block of html.split(/<div\s+class="result[\s"]/).slice(1)) {
    if (found.length >= limit) break;
    if (/^[^>]*\bresult--ad\b/.test(block)) continue;
    const anchor = /<a\b([^>]*\bresult__a\b[^>]*)>([\s\S]*?)<\/a>/i.exec(block);
    const url = searchTargetUrl(anchor ? attribute(anchor[1], "href") : undefined);
    const title = anchor ? plainText(anchor[2], 180) : "";
    if (!url || !title || seen.has(url)) continue;
    const snippet = /<(?:a|div|td)\b[^>]*\bresult__snippet\b[^>]*>([\s\S]*?)<\/(?:a|div|td)>/i.exec(block);
    found.push({ url, title: resultTitle(title, url), ...(snippet?.[1] && { snippet: snippetText(snippet[1]) || undefined }) });
    seen.add(url);
  }
  return found;
}

/** Exa's basic MCP tool answers one "Title: … URL: … Highlights: …" block per result. */
export function parseExa(payload: string, limit: number): WebSource[] {
  const found: WebSource[] = [], seen = new Set<string>();
  for (const block of payload.split(/(?=^Title: )/m)) {
    if (found.length >= limit) break;
    const url = publicUrl(/^URL:\s*(\S+)\s*$/m.exec(block)?.[1] ?? "")?.href;
    const title = plainText(/^Title:\s*(.+)\s*$/m.exec(block)?.[1] ?? "", 180);
    if (!url || !title || seen.has(url)) continue;
    const snippet = snippetText((block.split(/\n(?:Text|Highlights):\s*/)[1] ?? "").replace(/\n---\s*$/, ""));
    found.push({ url, title: resultTitle(title, url), ...(snippet && { snippet }) });
    seen.add(url);
  }
  return found;
}

export function privateAddress(ip: string) {
  if (isIP(ip) === 4) {
    const [a, b, c] = ip.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && (b === 168 || b === 0)) || (a === 198 && (b === 18 || b === 19 || b === 51 && c === 100))
      || (a === 203 && b === 0 && c === 113);
  }
  return isIP(ip) !== 6 || !/^[23][\da-f]{3}:/i.test(ip) || /^(?:2002:|2001:(?:0|db8):)/i.test(ip);
}

export function publicUrl(value: string, base?: URL) {
  let url: URL;
  try { url = new URL(value, base); } catch { return; }
  const host = url.hostname.replace(/^\[|\]$/gu, "").replace(/\.$/, "");
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port || !host
    || /(?:^|\.)(?:localhost|local|internal)$/i.test(host) || (isIP(host) ? privateAddress(host) : !host.includes("."))) return;
  return url;
}

// Validate the DNS answers in the socket's lookup hook. A separate preflight lookup
// would let the HTTP client resolve a different address when it opens the socket.
const publicLookup: LookupFunction = (host, options, done) => {
  void lookup(host, { all: true, family: options.family }).then(addresses => {
    if (!addresses.length || addresses.some(({ address }) => privateAddress(address))) {
      done(new Error("Not a public address"), "", 0);
    } else if (options.all) done(null, addresses);
    else done(null, addresses[0].address, addresses[0].family);
  }, error => done(error, "", 0));
};

export type PageRequest = (url: URL, signal: AbortSignal, accept: string) => Promise<Response>;
export const requestPage: PageRequest = (url, signal, accept) => new Promise((resolve, reject) => {
  const get = url.protocol === "https:" ? getHttps : getHttp;
  get(url, { agent: false, signal, lookup: publicLookup,
    headers: { accept, "accept-language": "en", "accept-encoding": "identity", "user-agent": agent } }, message => {
    const status = message.statusCode ?? 502;
    const headers = new Headers();
    for (const name of ["location", "content-type"]) {
      const value = message.headers[name];
      if (typeof value === "string") headers.set(name, value);
    }
    const body = status === 200 ? Readable.toWeb(message) as BodyInit : null;
    if (!body) message.destroy();
    resolve(new Response(body, { status, headers }));
  }).on("error", reject);
});

async function readBody(response: Response, bytes: number) {
  const reader = response.body?.getReader();
  if (!reader) return { data: Buffer.alloc(0), overflow: false };
  const blocks: Uint8Array[] = [];
  let size = 0, overflow = false;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > bytes) {
        blocks.push(chunk.value.subarray(0, bytes - (size - chunk.value.byteLength)));
        overflow = true;
        break;
      }
      blocks.push(chunk.value);
    }
  } finally { await reader.cancel().catch(() => undefined); }
  return { data: Buffer.concat(blocks), overflow };
}

/** One read that ends on a page, on the answer a site refused with, or on nothing at all. */
type Fetched = { response: Response; url: URL; refused?: undefined } | { refused: number; url: URL };

/** A page read: its markup and where it landed, or the status a site answered instead. */
export type PageResult = { html: string; url: URL; refused?: undefined } | { refused: number; url: URL };

async function safeFetch(request: PageRequest, href: string, signal: AbortSignal, accept = "text/html,application/xhtml+xml",
  allows?: (url: URL) => boolean): Promise<Fetched | undefined> {
  let target = publicUrl(href);
  for (let hop = 0; target && hop < 4 && (!allows || allows(target)); hop++) {
    signal.throwIfAborted();
    const response = await request(target, signal, accept);
    if (response.status === 200) return { response, url: target };
    await response.body?.cancel().catch(() => undefined);
    const location = response.headers.get("location");
    if (response.status < 300 || response.status >= 400 || !location) return { refused: response.status, url: target };
    target = publicUrl(location, target);
  }
}

const imageTypes: [ChatImageMimeType, (data: Buffer) => boolean][] = [
  ["image/png", data => data.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))],
  ["image/jpeg", data => data.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"))],
  ["image/gif", data => /^GIF8[79]a$/u.test(data.toString("ascii", 0, 6))],
  ["image/webp", data => data.toString("ascii", 0, 4) === "RIFF" && data.toString("ascii", 8, 12) === "WEBP"],
];

/** Why one image address did not become a picture the chat can show. */
export type ImageRead = { image?: ChatImageRef; refused?: number; type?: string };

/**
 * One image read: the bytes are checked before they are cached, and whatever comes back says why not.
 * The chat image cache is the only way an image reaches the renderer, so SVG and ICO cannot use it.
 */
export async function fetchImage(request: PageRequest, href: string | undefined, bytes: number, label: string, signal: AbortSignal,
  allows?: (url: URL) => boolean): Promise<ImageRead> {
  if (!href) return {};
  const page = await safeFetch(request, href, signal, "image/webp,image/png,image/jpeg,image/gif", allows);
  if (!page) return {};
  if (page.refused !== undefined) return { refused: page.refused };
  const type = page.response.headers.get("content-type") ?? "";
  if (!/^image\//i.test(type)) {
    await page.response.body?.cancel().catch(() => undefined);
    return { type: type || "no content type" };
  }
  const { data, overflow } = await readBody(page.response, bytes);
  const mimeType = !overflow && data.length > 24 ? imageTypes.find(([, matches]) => matches(data))?.[0] : undefined;
  if (!mimeType) return { type: type || "an unreadable file" };
  signal.throwIfAborted();
  const block: ChatImageBlock = { type: "image", mimeType, data: data.toString("base64") };
  const ref = chatImageReference(block, label);
  await cacheListingImage(block, ref);
  return { image: ref };
}

/** The chat image cache is the only way an image reaches the renderer. SVG and ICO cannot use it. */
export async function cachedImage(request: PageRequest, href: string | undefined, bytes: number, label: string, signal: AbortSignal,
  allows?: (url: URL) => boolean) {
  return (await fetchImage(request, href, bytes, label, signal, allows)).image;
}

/**
 * The tags of one name in a page, read with a bounded scan instead of a pattern like `<meta\b[^>]*>`,
 * which costs quadratic time on markup that never closes a tag and worse for a JSON-LD body. This runs
 * synchronously on the engine's event loop, where no timeout can interrupt it. A tag is taken whole or
 * skipped, so a page costs about its own size however a host writes it.
 */
const tagBytes = 2_048, mostTags = 400, mostJson = 8;

const nameAt = (html: string, at: number, name: string) => html.slice(at, at + name.length).toLowerCase() === name;

export function* tags(html: string, name: string): Generator<{ tag: string; after: number }> {
  const open = `<${name}`;
  let at = html.indexOf("<"), taken = 0;
  while (at >= 0 && taken < mostTags) {
    const start = at;
    // Most brackets open some other tag, so the first letter is tried before the whole name.
    if (html.charAt(at + 1).toLowerCase() !== name.charAt(0) || !nameAt(html, start, open)
      || /\w/u.test(html.charAt(start + open.length))) { at = html.indexOf("<", at + 1); continue; }
    const close = html.indexOf(">", start);
    if (close < 0) return;                                    // no tag after this one is closed either
    at = close + 1;
    // A tag longer than the cap is markup no reader can use, so it is skipped and never cut in half.
    if (at - start <= tagBytes) {
      taken += 1;
      yield { tag: html.slice(start, at), after: at };
    }
  }
}

/** Where the next `</name>` begins at or after `from`, or -1 when the block is never closed. */
function closingTag(html: string, name: string, from: number) {
  for (let at = html.indexOf("</", from); at >= 0; at = html.indexOf("</", at + 1))
    if (nameAt(html, at + 2, name) && /[\s>]/u.test(html.charAt(at + 2 + name.length))) return at;
  return -1;
}

/** The bodies of a page's JSON-LD blocks, a few per page and each one bounded by the page itself. */
function* jsonLd(html: string): Generator<string> {
  let taken = 0;
  for (const { tag, after } of tags(html, "script")) {
    if ((attribute(tag, "type") ?? "").toLowerCase() !== "application/ld+json") continue;
    const stop = closingTag(html, "script", after);
    if (stop < 0) return;
    if (++taken > mostJson) return;
    yield html.slice(after, stop);
  }
}

export function metaContent(html: string, keys: string[]) {
  for (const { tag } of tags(html, "meta")) {
    const key = (attribute(tag, "property") ?? attribute(tag, "name") ?? attribute(tag, "itemprop") ?? "").toLowerCase();
    if (keys.includes(key)) { const content = attribute(tag, "content"); if (content) return content; }
  }
  return undefined;
}

function iconLink(html: string) {
  let fallback: string | undefined;
  for (const { tag } of tags(html, "link")) {
    const rel = (attribute(tag, "rel") ?? "").toLowerCase(), href = attribute(tag, "href");
    if (!href || !/(?:^|\s)(?:shortcut icon|icon|apple-touch-icon)(?:\s|$)/u.test(rel)) continue;
    const type = (attribute(tag, "type") ?? "").toLowerCase();
    if (type.includes("svg")) continue;
    fallback ??= href;
    if (type === "image/png" || /\.png(?:[?#]|$)/iu.test(href)) return href;
  }
  return fallback;
}

function* nodes(value: unknown, depth = 0): Generator<Record<string, unknown>> {
  if (depth > 6) return;
  if (Array.isArray(value)) { for (const item of value.slice(0, 40)) yield* nodes(item, depth + 1); return; }
  if (!value || typeof value !== "object") return;
  const node = record(value);
  yield node;
  for (const key of Object.keys(node).slice(0, 30)) yield* nodes(node[key], depth + 1);
}

const typed = (node: Record<string, unknown>, pattern: RegExp) =>
  [node["@type"]].flat(3).some(value => typeof value === "string" && pattern.test(value));

// "ab 500" or "from 500" is a teaser for the cheapest option, not what this page sells for.
const teaser = /^\s*(?:ab|from|starting|à partir|desde|da)\b/iu;
export const amount = (value: unknown) => {
  if (typeof value === "string" && teaser.test(value)) return undefined;
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number.parseFloat(value.replace(/[^\d.+-]/gu, "")) : NaN;
  return Number.isFinite(parsed) && parsed > 0 && parsed < 1e9 ? Math.round(parsed * 100) / 100 : undefined;
};

export const currencyCode = (value: unknown) => {
  const code = typeof value === "string" ? value.trim().toUpperCase() : "";
  return /^[A-Z]{3}$/u.test(code) ? code : undefined;
};

/**
 * schema.org Product, Offer and AggregateRating, wherever they sit in the JSON-LD graph.
 * `products` and `product` say how many things a page prices and what the first one is called, which is
 * how a pick card tells a product page from an article that happens to mention one.
 */
export function productFacts(html: string) {
  const facts: { price?: number; currency?: string; rating?: number; products?: number; product?: string; unavailable?: boolean } = {};
  let walked = 0, priced = 0, offers = 0, goneOffers = 0;
  // A ProductGroup's hasVariant Products are its sizes or colours: one thing for sale, counted once.
  const variants = new WeakSet<object>();
  // One sold out size on a shoe page, or one dead product in a round-up, leaves the page worth a card.
  const done = () => {
    if (priced) facts.products = Math.min(priced, 9);
    if (priced <= 1 && offers && goneOffers === offers) facts.unavailable = true;
    return facts;
  };
  for (const json of jsonLd(html)) {
    let value: unknown;
    try { value = JSON.parse(json.trim()); } catch { continue; }
    for (const node of nodes(value)) {
      if (++walked > 4000) return done();
      if (typed(node, /ProductGroup/iu)) for (const variant of [node.hasVariant].flat()) if (variant && typeof variant === "object") variants.add(variant);
      if (typed(node, /Product/iu) && !variants.has(node)) {
        priced += 1;
        if (!facts.product && typeof node.name === "string") facts.product = plainText(node.name, 160);
      }
      if (facts.price === undefined && typed(node, /Offer|Product/iu)) {
        // A lowPrice with no price is the cheapest option's teaser, like "ab 500".
        const offer = record(node.price);
        const price = amount(node.price) ?? amount(offer.price ?? offer.value);
        const currency = currencyCode(node.priceCurrency ?? offer.priceCurrency ?? offer.currency);
        if (price !== undefined) { facts.price = price; if (currency) facts.currency = currency; }
      }
      if (typeof node.availability === "string") { offers += 1; if (gone.test(node.availability)) goneOffers += 1; }
      if (facts.rating === undefined && typed(node, /Rating/iu)) {
        const rating = amount(node.ratingValue), best = amount(node.bestRating) ?? 5;
        if (rating !== undefined && rating <= best) facts.rating = Math.round(rating / best * 50) / 10;
      }
      // A page with two priced products and a rating has already said all a pick card needs.
      if (priced > 1 && facts.price !== undefined && facts.rating !== undefined) return done();
    }
  }
  return done();
}

// A page that says the thing is rented out, sold out or discontinued has nothing to offer a card.
const gone = /sold\s?out|out\s?of\s?stock|discontinued|unavailable/iu;
const rentedText = /\b(?:schon|bereits) vermietet\b|\balready rented\b|\bnot available anymore\b/iu;

const genericImage = /(?:^|[/_.-])(?:stock|placeholder|default|dummy|logo|mascot|brand|avatar|favicon|banner|sprite|blank)(?:[/_.-]|$)/iu;

const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const isoDate = /^(\d{4})-(\d{2})(?:-(\d{2}))?/u;

/** The dateModified of the page's Product node, else the first date any JSON-LD block gives. */
function ldDate(html: string) {
  let first: string | undefined;
  for (const raw of jsonLd(html)) {
    const nodes: unknown[] = [];
    try { nodes.push(JSON.parse(raw)); } catch { continue; }
    for (let i = 0; i < nodes.length && i < 500; i++) {
      const node = nodes[i];
      if (Array.isArray(node)) nodes.push(...node);
      else if (node && typeof node === "object") {
        const item = node as Record<string, unknown>;
        if (item["@graph"]) nodes.push(item["@graph"]);
        const date = [item.dateModified, item.datePublished].find(value => typeof value === "string" && isoDate.test(value)) as string | undefined;
        if (date && [item["@type"]].flat().includes("Product") && item.dateModified === date) return date;
        first ??= date;
      }
    }
  }
  return first;
}

/** A date a page states in its own markup or text, as YYYY-MM or YYYY-MM-DD. A price is only as old as this. */
export function pageDate(html: string) {
  const meta = metaContent(html, ["article:modified_time", "og:updated_time", "article:published_time", "datemodified", "datepublished", "date", "pubdate"]);
  // Each source falls through when its value is not a date, so a bad meta tag never hides a good one below it.
  for (const value of [meta, ldDate(html)]) {
    const stamp = isoDate.exec(value ?? "");
    if (stamp && +stamp[2] >= 1 && +stamp[2] <= 12) return stamp[3] ? stamp[0] : `${stamp[1]}-${stamp[2]}`;
  }
  // Read the raw markup, not plainText: a 200 KB page of unclosed tags must stay quick.
  const gap = "(?:\\s|:|on|<[^>]{0,200}>)*";
  const said = new RegExp(`\\b(?:updated|modified)${gap}(?:(\\d{1,2})\\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?(?:\\s+(\\d{1,2})(?:st|nd|rd|th)?,?)?\\s+(\\d{4})\\b`, "iu").exec(html.slice(0, 300_000));
  if (!said) return undefined;
  const month = String(months.indexOf(said[2].toLowerCase()) + 1).padStart(2, "0"), day = said[1] ?? said[3];
  return day ? `${said[4]}-${month}-${day.padStart(2, "0")}` : `${said[4]}-${month}`;
}

/** Everything one page read can add to a result: the listing facts and where its pictures are. */
export function pageFacts(html: string) {
  const facts: { pageDate?: string; price?: number; currency?: string; rating?: number; products?: number; product?: string; site?: string; image?: string; icon?: string; unavailable?: boolean } = { ...productFacts(html) };
  const stock = metaContent(html, ["product:availability", "og:availability"]);
  if ((facts.products ?? 0) <= 1 && ((stock && gone.test(stock)) || rentedText.test(html.slice(0, 300_000)))) facts.unavailable = true;
  const price = amount(metaContent(html, ["product:price:amount", "og:price:amount"]));
  if (price !== undefined) {
    facts.price = price;
    facts.currency = currencyCode(metaContent(html, ["product:price:currency", "og:price:currency"]));
  }
  const site = plainText(metaContent(html, ["og:site_name", "application-name"]) ?? "", 60);
  const dated = pageDate(html);
  if (dated) facts.pageDate = dated;
  const image = metaContent(html, ["og:image:secure_url", "og:image", "twitter:image"]);
  const icon = iconLink(html);
  if (site) facts.site = site;
  // A stock or placeholder file never says what a card is about. Cards come only from priced product pages.
  if (image && !genericImage.test(image)) facts.image = image;
  if (icon) facts.icon = icon;
  return facts;
}

export function assetUrl(value: string | undefined, base: URL) {
  try { return value ? new URL(value.replaceAll("&amp;", "&"), base).href : undefined; }
  catch { return undefined; }
}

/**
 * One HTML read and the address it ended on, or the status a site answered with. Search results,
 * show_picks and web_read all need the same answer, and a 403 or a 429 is not the same news as silence.
 */
export async function readPage(request: PageRequest, href: string, signal: AbortSignal, bytes = pageBytes,
  allows?: (url: URL) => boolean): Promise<PageResult | undefined> {
  const page = await safeFetch(request, href, signal, undefined, allows);
  if (!page) return;
  if (page.refused !== undefined) return { refused: page.refused, url: page.url };
  if (!/^(?:text\/html|application\/xhtml\+xml)\b/i.test(page.response.headers.get("content-type") ?? "")) {
    await page.response.body?.cancel().catch(() => undefined);
    return;
  }
  const { data } = await readBody(page.response, bytes);
  return { html: data.toString("utf8"), url: page.url };
}

/** A listing picture, cached in the engine. The renderer never hotlinks the host. */
export const listingImage = (request: PageRequest, href: string | undefined, base: URL, label: string, signal: AbortSignal,
  allows?: (url: URL) => boolean) => cachedImage(request, assetUrl(href, base), thumbBytes, label, signal, allows);

export const siteIcon = (request: PageRequest, href: string | undefined, base: URL, label: string, signal: AbortSignal) =>
  cachedImage(request, assetUrl(href, base) ?? `https://${base.hostname}/favicon.ico`, iconBytes, label, signal);

/** What one page read told this chat. A price without a host is a price nobody checked. */
export interface PageFact {
  image?: ChatImageRef;
  imageUrl?: string;
  favicon?: ChatImageRef;
  price?: number;
  currency?: string;
  /** Out of five, as the page's own data states it. */
  rating?: number;
  /** The host of the page a price was read off. */
  host?: string;
  readAt?: string;
  /** The date the page itself states, YYYY-MM or YYYY-MM-DD. readAt is only when we looked. */
  pageDate?: string;
  /** How many products the page prices, and what the first one is called. */
  products?: number;
  product?: string;
  /** The page says the offer is rented out, sold out or discontinued. */
  unavailable?: boolean;
}

/** Everything this chat's page reads found, by listing key. One cache for searches, picks and reads. */
export type ReadFacts = Map<string, PageFact>;

export function listingKey(value: string) {
  try { const url = new URL(value); url.hash = ""; return url.href; } catch { return value; }
}

const iconKey = (value: string) => { try { return `icon:${new URL(value).origin}`; } catch { return undefined; } };

function keep(facts: ReadFacts, key: string, add: PageFact) {
  const filled = Object.fromEntries(Object.entries(add).filter(([, value]) => value !== undefined)) as PageFact;
  const next = { ...facts.get(key), ...filled };
  if (add.image && !add.imageUrl && add.image.id !== facts.get(key)?.image?.id) delete next.imageUrl;
  facts.set(key, next);
  if (facts.size > mostFacts) facts.delete(facts.keys().next().value!);
}

/** Add what a page just gave to what this chat knows about it, and about its site. */
export function rememberRead(facts: ReadFacts, url: string, add: PageFact) {
  keep(facts, listingKey(url), add);
  // A site icon is the site's, so a page nobody read still gets a mark on its card.
  const origin = add.favicon && iconKey(url);
  if (origin) keep(facts, origin, { favicon: add.favicon });
}

/** What this chat knows about one page, with its site's icon as the only thing a bare host can give. */
export function factsFor(facts: ReadFacts, url: string): PageFact {
  const origin = iconKey(url), favicon = origin ? facts.get(origin)?.favicon : undefined;
  return { ...(favicon && { favicon }), ...facts.get(listingKey(url)) };
}

/**
 * The pages this chat may open without being asked again: what web_search handed the model, what the
 * owner typed, and what a read or a browse already opened. All lookups keep the query: a different
 * query can change the resource or carry new data, so it needs its own approval.
 */
export class PageRegistry {
  private readonly found = new Set<string>();
  /** Whole addresses the owner named or this chat already opened. */
  private readonly opened = new Set<string>();

  /** A public address with nothing a fragment can hide. Anything else is not a page this chat knows. */
  private address(value: unknown) {
    if (typeof value !== "string" || value.length > 2000) return undefined;
    const url = publicUrl(value.trim());
    if (!url) return undefined;
    url.hash = "";
    return url.href;
  }

  note(value: unknown) {
    const href = this.address(value);
    if (!href) return;
    this.opened.delete(href);
    this.opened.add(href);
    while (this.opened.size > mostPages) this.opened.delete(this.opened.keys().next().value!);
  }

  listed(urls: string[]) {
    for (const url of urls) {
      const href = this.address(url);
      if (!href) continue;
      this.found.delete(href);
      this.found.add(href);
    }
    while (this.found.size > mostPages) this.found.delete(this.found.keys().next().value!);
  }

  /** Only what the owner typed names a page. Model text, chat history and tool output never do. */
  named(text: unknown) {
    if (typeof text !== "string" || text.length > 200_000) return;
    for (const { 0: found } of text.matchAll(/https?:\/\/[^\s<>"'`)\]},;]+/giu)) this.note(found);
  }

  readable(url: unknown) {
    const href = this.address(url);
    return href && (this.opened.has(href) || this.found.has(href)) ? href : undefined;
  }

  exact(url: unknown) { return !!this.readable(url); }
}

async function enrichSources(request: PageRequest, found: WebSource[], stop: AbortSignal, seen: ReadFacts) {
  await Promise.all(found.slice(0, enrichedResults).map(async source => {
    const signal = AbortSignal.any([stop, AbortSignal.timeout(enrichTimeout)]);
    try {
      const page = await readPage(request, source.url, signal);
      if (!page || !("html" in page)) return;
      const host = page.url.hostname, facts = pageFacts(page.html);
      source.readAt = new Date().toISOString();
      if (facts.pageDate) source.pageDate = facts.pageDate;
      // Only a page that offers something to buy has any business showing a price line.
      if ((facts.products ?? 0) > 0 || facts.price !== undefined) source.listing = true;
      if (facts.site) source.site = facts.site;
      if (facts.price !== undefined) { source.price = facts.price; source.priceUrl = page.url.href; }
      if (facts.currency) source.currency = facts.currency;
      if (facts.rating !== undefined) source.rating = facts.rating;
      // Whatever the search learned is what a pick card may use without reading the page a second time.
      const known: PageFact = { readAt: source.readAt, host, ...(facts.unavailable && { unavailable: true }), ...(facts.pageDate && { pageDate: facts.pageDate }), ...(facts.products !== undefined && { products: facts.products }),
        ...(facts.product && { product: facts.product }), ...(facts.rating !== undefined && { rating: facts.rating }) };
      if (source.price !== undefined) { known.price = source.price; if (source.currency) known.currency = source.currency; }
      await Promise.all([
        listingImage(request, facts.image, page.url, `Search result image for ${host}`, signal)
          .then(image => {
            if (image) { source.image = image; known.image = image; known.imageUrl = assetUrl(facts.image, page.url); }
          }).catch(() => undefined),
        siteIcon(request, facts.icon, page.url, `Site icon for ${host}`, signal)
          .then(favicon => { if (favicon) { source.favicon = favicon; known.favicon = favicon; } }).catch(() => undefined),
      ]);
      rememberRead(seen, source.url, known);
      // A listing that forwarded asks for the page it lands on as well, since that is the one it read.
      if (listingKey(page.url.href) !== listingKey(source.url)) rememberRead(seen, page.url.href, known);
    } catch { /* A missing thumbnail or price never fails the search. */ }
  }));
}

/**
 * DuckDuckGo's `kl` is a country-language pair (de-de, us-en, fr-fr), and it is the only region knob its
 * HTML endpoint has. Fill the half the model left out from the other, and send nothing for a market this
 * table does not know: an unknown code reads as a plain worldwide search, which beats a wrong market.
 */
const byCountry: Record<string, string> = { de: "de", at: "de", ch: "de", be: "nl", nl: "nl", fr: "fr", lu: "fr",
  it: "it", es: "es", pt: "pt", ie: "en", gb: "en", uk: "en", us: "en", ca: "en", au: "en", nz: "en", in: "en",
  se: "sv", no: "no", dk: "da", fi: "fi", pl: "pl", cz: "cs", sk: "sk", hu: "hu", ro: "ro", bg: "bg", gr: "el",
  tr: "tr", ru: "ru", ua: "uk", jp: "jp", kr: "kr", cn: "zh", tw: "tzh", hk: "tzh", mx: "es", ar: "es", br: "pt" };
const byLanguage: Record<string, string> = { de: "de", nl: "nl", fr: "fr", it: "it", es: "es", pt: "pt", en: "us",
  sv: "se", no: "no", nb: "no", da: "dk", fi: "fi", pl: "pl", cs: "cz", sk: "sk", hu: "hu", ro: "ro", bg: "bg",
  el: "gr", tr: "tr", ru: "ru", uk: "ua", ja: "jp", ko: "kr", zh: "cn" };

export function locale(region?: unknown, language?: unknown) {
  const code = (value: unknown) => (typeof value === "string" ? value.trim().toLowerCase() : "");
  const cc = code(region) === "gb" ? "uk" : code(region);
  const lang = code(language);
  const known = (value: string, table: Record<string, string>) => /^[a-z]{2}$/u.test(value) && Object.hasOwn(table, value) ? value : undefined;
  const country = known(cc, byCountry), spoken = known(lang, byLanguage);
  // A language the country does not use is a mistake, so the country's own language wins.
  if (country) return `${country}-${byCountry[country]}`;
  return spoken ? `${byLanguage[spoken]}-${byCountry[byLanguage[spoken]]}` : undefined;
}

async function searchDuckDuckGo(query: string, limit: number, signal: AbortSignal, region?: string) {
  const response = await fetch(duckDuckGo, {
    method: "POST", redirect: "error", body: new URLSearchParams({ q: query, ...(region && { kl: region }) }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(searchTimeout)]),
    headers: { accept: "text/html", "accept-language": "en", "content-type": "application/x-www-form-urlencoded", "user-agent": agent },
  });
  if (!response.ok) { await response.body?.cancel().catch(() => undefined); throw new Error(`DuckDuckGo answered ${response.status}.`); }
  const { data } = await readBody(response, searchBytes);
  const html = data.toString("utf8");
  // The bot check answers 200 with a challenge instead of results.
  if (/anomaly-modal__box|challenge-form|id="challenge"/i.test(html)) throw new Error("DuckDuckGo asked for a human check.");
  return parseDuckDuckGo(html, limit);
}

function exaPayload(body: string) {
  for (const line of [...body.split("\n").filter(row => row.startsWith("data:")).map(row => row.slice(5).trim()), body.trim()]) {
    let value: unknown;
    try { value = JSON.parse(line); } catch { continue; }
    const reply = record(value), result = record(reply.result);
    if (reply.error) throw new Error("Exa could not run this search.");
    if (result.isError === true || record(result._meta)["ai.exa/rateLimited"] === true) throw new Error("Exa's free search is busy.");
    const part = list(result.content).map(record).find(item => item.type === "text" && typeof item.text === "string");
    if (typeof part?.text === "string" && part.text.trim()) return part.text;
  }
  return undefined;
}

async function searchExa(query: string, limit: number, signal: AbortSignal, market?: string) {
  const response = await fetch(exaEndpoint, {
    method: "POST", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(searchTimeout)]),
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "web_search_exa",
      arguments: { query, numResults: limit, ...(market && { objective: market }) } } }),
    headers: { accept: "application/json, text/event-stream", "content-type": "application/json", "user-agent": agent },
  });
  if (!response.ok) { await response.body?.cancel().catch(() => undefined); throw new Error(`Exa answered ${response.status}.`); }
  const { data } = await readBody(response, searchBytes);
  const payload = exaPayload(data.toString("utf8"));
  if (!payload) throw new Error("Exa returned nothing to read.");
  return parseExa(payload, limit);
}

/** The market in words, for the one search backend that takes a sentence instead of a code. */
function marketName(region?: unknown, language?: unknown) {
  const cc = typeof region === "string" ? region.trim().toLowerCase() : "";
  const lang = typeof language === "string" ? language.trim().toLowerCase() : "";
  const country = { de: "Germany", at: "Austria", ch: "Switzerland", be: "Belgium", nl: "Netherlands", fr: "France",
    lu: "Luxembourg", it: "Italy", es: "Spain", pt: "Portugal", ie: "Ireland", gb: "the United Kingdom", uk: "the United Kingdom",
    us: "the United States", ca: "Canada", au: "Australia", nz: "New Zealand", in: "India", se: "Sweden", no: "Norway",
    dk: "Denmark", fi: "Finland", pl: "Poland", cz: "Czechia", sk: "Slovakia", hu: "Hungary", ro: "Romania", bg: "Bulgaria",
    gr: "Greece", tr: "Turkey", ru: "Russia", ua: "Ukraine", jp: "Japan", kr: "South Korea", cn: "China", tw: "Taiwan",
    hk: "Hong Kong", mx: "Mexico", ar: "Argentina", br: "Brazil" }[cc === "gb" ? "uk" : cc];
  const spoken = { de: "German", nl: "Dutch", fr: "French", it: "Italian", es: "Spanish", pt: "Portuguese", en: "English",
    sv: "Swedish", no: "Norwegian", nb: "Norwegian", da: "Danish", fi: "Finnish", pl: "Polish", cs: "Czech", sk: "Slovak",
    hu: "Hungarian", ro: "Romanian", bg: "Bulgarian", el: "Greek", tr: "Turkish", ru: "Russian", uk: "Ukrainian", ja: "Japanese",
    ko: "Korean", zh: "Chinese" }[lang];
  if (!country && !spoken) return undefined;
  return [country && `Rank pages written for ${country} first.`, spoken && `Write in ${spoken}.`,
    "Drop pages about other countries, currencies or markets."].filter(Boolean).join(" ");
}

async function search(query: string, limit: number, signal: AbortSignal, region?: string, market?: string) {
  let first = "";
  try {
    const results = await searchDuckDuckGo(query, limit, signal, region);
    if (results.length) return { provider: "duckduckgo" as const, results };
  } catch (error) {
    if (signal.aborted) throw new Error("The search was interrupted.");
    first = error instanceof Error ? error.message : String(error);
  }
  try {
    return { provider: "exa" as const, results: await searchExa(query, limit, signal, market) };
  } catch (error) {
    if (signal.aborted) throw new Error("The search was interrupted.");
    const second = error instanceof Error ? error.message : String(error);
    throw new Error([first, second].filter(Boolean).join(" ") || "The web search failed.");
  }
}

const price = (source: WebSource) => source.price === undefined ? undefined
  : `${source.price.toFixed(2)} ${source.currency ?? "(currency not listed)"}`;

export function searchWords(query: unknown) {
  const words = typeof query === "string" ? query.replace(/\s+/gu, " ").trim() : "";
  if (words.length < 2 || words.length > 240) throw new Error("Use 2 to 240 characters for the search.");
  if (maskSecrets(words) !== words || secretLike.test(words)) throw new Error("Remove credentials from the search query.");
  return words;
}

export function webSearchTool(request = requestPage, seen: ReadFacts = new Map(), pages = new PageRegistry()): ToolDefinition {
  return {
    name: "web_search", label: "Search the web",
    description: "Search the web for current facts, products, prices and places. Returns a numbered list of titles, URLs, snippets and any price found. Read-only. Ryoni lists the sources under the search step, and shows results that have a picture or a price as cards. Cite the sources you rely on instead of pasting long link lists. For pictures of something, use web_images.",
    parameters: { type: "object", required: ["query"], properties: {
      query: { type: "string", minLength: 2, maxLength: 240, description: "What to look for, in words a search engine understands." },
      max: { type: "integer", minimum: 1, maximum: 10, description: "How many results to return. Defaults to 8." },
      region: { type: "string", pattern: "^[A-Za-z]{2}$", description: "Two-letter country the offer must be for, e.g. DE, FR, US. Set it when the question names a country, a currency or a shipping place." },
      language: { type: "string", pattern: "^[A-Za-z]{2}$", description: "Two-letter language to search in, e.g. de, en. Set it when the question names one, or a currency that fixes one." },
    } },
    async execute(_id, input, signal) {
      const { query, max, region, language } = record(input);
      const words = searchWords(query);
      const stop = signal ?? new AbortController().signal;
      stop.throwIfAborted();
      const limit = Math.min(mostResults, Math.max(1, Math.trunc(Number(max) || 8)));
      // Exa has no region, so the market goes to it as its one ranking option.
      const market = locale(region, language);
      const where = marketName(region, language);
      const { provider, results } = await search(words, limit, stop, market, where);
      const response = { provider, searchQueries: [words], sources: results };
      // Whatever the model is shown here is the only thing show_picks may go on and read.
      pages.listed(results.map(source => source.url));
      if (!results.length) return { content: text(`No web results for “${words}”. Try different words.`), details: { response } };
      await enrichSources(request, results, stop, seen);
      stop.throwIfAborted();
      const listing = results.map((source, index) => [
        `${index + 1}. ${source.title}`, `   ${source.url}`,
        source.snippet && `   ${source.snippet}`,
        source.image && "   Has a picture.",
        (source.price !== undefined || source.rating) && `   ${[price(source), source.rating && `rating ${source.rating} of 5`]
          .filter(Boolean).join(" · ")}`,
      ].filter(Boolean).join("\n")).join("\n\n");
      return { content: text(listing), details: { response } };
    },
  };
}
