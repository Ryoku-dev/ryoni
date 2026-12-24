import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { ChatImageRef } from "../../../../desktop/src/chat-images-api";
import { credentialInLink } from "../../../../desktop/src/chat/transcript-api";
import { maskSecrets, secretLike } from "../../secret-mask";
import { list, record, text } from "../adapter";
import { findPickImage } from "./images";
import { readTarget } from "./read";
import {
  amount, assetUrl, currencyCode, enrichTimeout, factsFor, listingImage, listingKey, pageFacts, publicUrl, readPage,
  rememberRead, requestPage, PageRegistry, type PageFact, type PageRequest, type ReadFacts,
} from "./web";

// Search answers are mostly articles, so the model names the actual products here and Ryoni draws
// them as cards over the answer. Read prices and page pictures only from known pages, so an
// arbitrary link cannot make the engine fetch it. A pick without a picture can search by name.
export interface ListedPick {
  name: string;
  url: string;
  why: string;
  price?: number;
  /** Where the price came from: "model" for one nobody checked, otherwise the page's host. */
  priceSource?: string;
  /** When that page was read, ISO 8601. A price goes stale, so the card says how old it is. */
  readAt?: string;
  /** The date the price's page states for itself, YYYY-MM or YYYY-MM-DD. Not when we looked. */
  pageDate?: string;
  /** Drawn from an article that names the pick, not from a shop listing. */
  article?: boolean;
  currency?: string;
  rating?: number;
  /** The page behind this card prices a product, so a missing price is worth saying. */
  product?: boolean;
  badge?: string;
  image?: ChatImageRef;
  /** The site's own icon, when an earlier search in this session cached one for that host. */
  favicon?: ChatImageRef;
}

const fewestPicks = 2, mostPicks = 8, pictureBudget = 3750;

/** Short card copy. Text that reads like a credential is refused instead of shipped half masked. */
function words(value: unknown, limit: number) {
  if (typeof value !== "string" || value.length > 2000) return "";
  const line = value.replace(/[\p{Cc}\p{Cf}]+/gu, " ").replace(/\s+/gu, " ").trim();
  if (!line || maskSecrets(line) !== line || secretLike.test(line)) return "";
  return line.length > limit ? `${line.slice(0, limit - 1).trimEnd()}…` : line;
}

/**
 * Search answers are mostly articles. A first offer from a page with several products belongs on
 * the card only if it names this pick.
 */
const named = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/gu, " ").trim();
function sameName(pick: ListedPick, facts: PageFact) {
  const mine = named(pick.name), theirs = facts.product ? named(facts.product) : "";
  return !!theirs && !!mine && (theirs.includes(mine) || mine.includes(theirs));
}
const matchesProduct = (pick: ListedPick, facts: PageFact) => facts.products === 1 || sameName(pick, facts);

const isProduct = (facts: PageFact) => facts.price !== undefined || (facts.products ?? 0) > 0;
const usePage = (pick: ListedPick, facts: PageFact) => (facts.products ?? 0) <= 1 || matchesProduct(pick, facts);
// A page that lists several products shows its own banner, which belongs to none of them.
const usePicture = (facts: PageFact) => (facts.products ?? 0) <= 1;
const usePrice = (pick: ListedPick, facts: PageFact) => pick.price === undefined || matchesProduct(pick, facts);

/** Move a price the page itself listed onto the card, and say which host listed it. */
function takePrice(pick: ListedPick, facts: PageFact) {
  if (facts.price === undefined) return;
  pick.price = facts.price;
  pick.priceSource = facts.host;
  if (facts.readAt) pick.readAt = facts.readAt;
  if (facts.pageDate) pick.pageDate = facts.pageDate;
  const currency = currencyCode(facts.currency);
  if (currency) pick.currency = currency; else delete pick.currency;
}

/** Stars come off the pick's own page or not at all. On a page with several products they may be another one's. */
function takeRating(pick: ListedPick, facts: PageFact) {
  if (facts.rating !== undefined && usePicture(facts)) pick.rating = facts.rating;
}

/** Picks the harness drew from search results, whose name is only a result title. */
const titled = new WeakSet<ListedPick>();
const nameFromPage = (pick: ListedPick, facts: PageFact) => {
  const name = titled.has(pick) && facts.products === 1 && facts.product ? words(facts.product, 120) : "";
  if (name) pick.name = name;
};

export function showPicksTool(request: PageRequest = requestPage, seen: ReadFacts = new Map(),
  pages = new PageRegistry()): ToolDefinition {
  return {
    name: "show_picks", label: "Show picks",
    description: "Show the products or places you recommend as cards above your answer, with price, rating, reason and picture. Read-only. The user reads the cards, so your answer should compare them in two or three sentences instead of listing them again.",
    parameters: { type: "object", required: ["title", "items"], properties: {
      title: { type: "string", minLength: 3, maxLength: 90, description: "Short heading for the cards, e.g. “Mechanical keyboards under $100”." },
      items: { type: "array", minItems: 2, maxItems: 8, description: "The picks, best first.", items: {
        type: "object", required: ["name", "url", "why"], properties: {
          name: { type: "string", minLength: 1, maxLength: 120, description: "Product or place name." },
          url: { type: "string", minLength: 8, maxLength: 2000, description: "The page for this pick, exactly as web_search or web_read returned it. Ryoni only reads prices from known pages and can find missing pictures by name." },
          price: { type: "number", exclusiveMinimum: 0, maximum: 1000000000, description: "What it costs, when you know it." },
          currency: { type: "string", pattern: "^[A-Za-z]{3}$", description: "ISO 4217 code for the price, e.g. USD." },
          why: { type: "string", minLength: 4, maxLength: 220, description: "One short sentence on why this one made the list. No star rating: Ryoni adds the one its page gives." },
          badge: { type: "string", maxLength: 28, description: "A short label, e.g. “Best value”." },
        } } },
    } },
    async execute(_id, input, signal) {
      const stop = signal ?? new AbortController().signal;
      stop.throwIfAborted();
      const { title, items } = record(input);
      const heading = words(title, 90);
      if (!heading) throw new Error("Give the picks a short title.");
      const found: ListedPick[] = list(items).slice(0, mostPicks).flatMap(item => {
        const row = record(item), name = words(row.name, 120), why = words(row.why, 220), badge = words(row.badge, 28);
        const link = typeof row.url === "string" ? publicUrl(row.url.trim()) : undefined;
        const cost = amount(row.price);
        if (!name || !why || !link || !readTarget(link.href) || credentialInLink(link)) return [];
        const made: ListedPick = { name, url: link.href, why,
          ...(badge && { badge }),
          ...(cost !== undefined && { price: cost, priceSource: "model", ...(currencyCode(row.currency) && { currency: currencyCode(row.currency) }) }) };
        if (row.fromPage === true) titled.add(made);
        return [made];
      });
      if (found.length < fewestPicks) throw new Error("Give 2 to 8 picks, each with a name, a public http or https link and one reason.");
      const rows = found.map(pick => ({ pick, at: listingKey(pick.url) }));
      const cited = new Map<string, number>();
      for (const { at } of rows) cited.set(at, (cited.get(at) ?? 0) + 1);
      const gone = new Set<ListedPick>();
      const budget = AbortSignal.any([stop, AbortSignal.timeout(pictureBudget)]);
      const used = { ids: new Set<string>(), originals: new Set<string>() };
      await Promise.all(rows.map(async ({ pick, at }) => {
        const known = factsFor(seen, at);
        if (known.unavailable) gone.add(pick);
        if (known.favicon) pick.favicon = known.favicon;
        if ((cited.get(at) ?? 0) > 1) return;
        if (usePage(pick, known)) {
          if (isProduct(known)) pick.product = true;
          nameFromPage(pick, known);
          if (known.pageDate) pick.pageDate = known.pageDate;
          if (known.image && usePicture(known)) {
            pick.image = known.image;
            if (known.imageUrl) used.originals.add(listingKey(known.imageUrl));
          }
          if (usePrice(pick, known)) takePrice(pick, known);
          takeRating(pick, known);
        }
        // A picture and a price are all a card reads a page for.
        const read = pages.readable(pick.url);
        if (!read || (pick.image && pick.price !== undefined)) return;
        // Leave part of the shared budget for picture search when a shop is slow.
        const per = AbortSignal.any([budget, AbortSignal.timeout(enrichTimeout)]);
        try {
          const page = await readPage(request, read, per);
          if (!page || !("html" in page)) return;
          const facts = pageFacts(page.html);
          // A price read off the page is the one to show. The model's is a memory of one.
          if (facts.unavailable) gone.add(pick);
          const cost = amount(facts.price), known: PageFact = { host: page.url.hostname, readAt: new Date().toISOString(), ...(facts.unavailable && { unavailable: true }), ...(facts.pageDate && { pageDate: facts.pageDate }),
            ...(facts.products !== undefined && { products: facts.products }), ...(facts.product && { product: facts.product }), ...(facts.rating !== undefined && { rating: facts.rating }) };
          if (cost !== undefined) { known.price = cost; const currency = currencyCode(facts.currency); if (currency) known.currency = currency; }
          if (usePage(pick, known)) {
            if (isProduct(known)) pick.product = true;
            nameFromPage(pick, known);
            if (known.pageDate) pick.pageDate = known.pageDate;
            const image = !usePicture(known) ? undefined : await listingImage(request, facts.image, page.url, `Pick image for ${page.url.hostname}`, per).catch(() => undefined);
            if (image) {
              pick.image = image;
              known.image = image;
              known.imageUrl = assetUrl(facts.image, page.url);
              if (known.imageUrl) used.originals.add(listingKey(known.imageUrl));
            }
            if (usePrice(pick, known)) takePrice(pick, known);
            takeRating(pick, known);
          }
          rememberRead(seen, at, known);
        } catch { /* A page that will not answer leaves this card without a picture. */ }
      }));
      stop.throwIfAborted();
      // A rented or sold out page gets no card, unless that would leave too few to compare.
      if (found.length - gone.size >= fewestPicks) for (let at = found.length; at--;) if (gone.has(found[at])) found.splice(at, 1);
      // A search card for the same product already cached a picture, even when this pick's own page was not read.
      for (const pick of found) {
        if (pick.image) continue;
        const twin = [...seen.values()].find(facts => facts.image && facts.products === 1 && sameName(pick, facts)
          && !found.some(other => other.image?.id === facts.image?.id));
        if (twin?.image) pick.image = twin.image;
      }
      const shared = new Set<string>();
      for (const pick of found) {
        if (!pick.image) continue;
        if (used.ids.has(pick.image.id)) shared.add(pick.image.id);
        used.ids.add(pick.image.id);
      }
      for (const pick of found) if (pick.image && shared.has(pick.image.id)) delete pick.image;
      if (!budget.aborted) await Promise.all(found.map(async pick => {
        if (pick.image) return;
        const image = await findPickImage(request, pick.name, budget, used).catch(() => undefined);
        if (image) pick.image = image;
      }));
      stop.throwIfAborted();
      return {
        content: text(`Showing ${found.length} picks for “${heading}”. Each card already shows its name, price and reason, so write two or three sentences that compare them. Do not list the picks again and do not repeat their prices.`),
        details: { title: heading, picks: found },
      };
    },
  };
}
