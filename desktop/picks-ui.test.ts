// Render the pick cards once, offline, to see what a card looks like before its picture arrives.
import { strict as assert } from "node:assert";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PickCards } from "./src/components/chat/picks";
import { ShownContext } from "./src/components/shown-media";
import type { OmpActivity, OmpPick } from "./src/chat/transcript-api";

const picture = { id: "a".repeat(64), mimeType: "image/png" as const, name: "Pick image" };
const icon = { id: "b".repeat(64), mimeType: "image/png" as const, name: "Site icon" };
const markup = (picks: OmpPick[]) => {
  const row: OmpActivity = { id: "picks", name: "show_picks", kind: "tool", state: "complete", summary: "Boards", picks };
  return renderToStaticMarkup(createElement(ShownContext.Provider, { value: { browse() {}, async call() { return undefined; } } },
    createElement(PickCards, { row })));
};
const cards = (picks: OmpPick[]) => markup(picks).split(/(?=<li class="omp-pick[" ])/u).slice(1);

test("if one pick has a picture, every pick gets a well from the first paint", () => {
  const [well, placeholder] = cards([
    { name: "Keychron C2 Pro", why: "Hot swappable.", url: "https://93.184.216.34/board", image: picture, price: 74.5, priceSource: "93.184.216.34" },
    { name: "Royal Kludge RK84", why: "Cheap and hot swappable.", url: "https://93.184.216.35/board", favicon: icon, price: 39, priceSource: "model" },
  ]);
  assert.doesNotMatch(well, /omp-pick-compact/u, "a pick with a picture is not the short row");

  assert.match(well, /class="omp-pick-shot"/u, "the well is drawn while the cached picture is still loading");
  assert.match(well, /aria-hidden="true"/u, "and holds a placeholder until it arrives");
  assert.doesNotMatch(well, /omp-source-mark/u, "so a card with a picture never loads the site icon");
  assert.match(well, />Listed on 93\.184\.216\.34/u, "a page price names its host without a mouse hover");
  assert.doesNotMatch(placeholder, /omp-pick-compact/u, "a missing picture does not leave a hole");
  assert.match(placeholder, /class="omp-pick-shot"/u, "the placeholder shares the picture's well");
  assert.match(placeholder, /class="omp-source-mark"/u);
  assert.match(placeholder, />93\.184\.216\.35</u);
  assert.match(placeholder, /about 39\.00/u);
  assert.match(placeholder, /not checked/u);
});

test("only a product card says its price is not listed", () => {
  const [product, article] = cards([
    { name: "Sony WH-1000XM5", why: "Good noise cancelling.", url: "https://93.184.216.34/xm5", product: true },
    { name: "Best headphones 2026", why: "A review.", url: "https://93.184.216.35/best" },
  ]);
  assert.match(product, /Price not listed/u);
  assert.doesNotMatch(article, /Price not listed/u, "an article card has no price line at all");
});

test("a set with no pictures uses compact rows", () => {
  const [first, second] = cards([
    { name: "Keychron C2 Pro", why: "Hot swappable.", url: "https://example.org/c2" },
    { name: "Royal Kludge RK84", why: "A compact layout.", url: "https://example.org/rk84" },
  ]);
  for (const card of [first, second]) {
    assert.match(card, /omp-pick-compact/u);
    assert.doesNotMatch(card, /omp-pick-shot/u);
    assert.match(card, /class="omp-pick-top"/u);
  }
});

test("a set with only model prices has one price note after the cards", () => {
  const html = markup([
    { name: "First", why: "Wired.", price: 50, priceSource: "model" },
    { name: "Second", why: "Wireless.", price: 70, priceSource: "model" },
    { name: "Third", why: "No price." },
  ]);
  assert.match(html, /about 50\.00/u);
  assert.match(html, /about 70\.00/u);
  assert.match(html, /<\/ul><[^>]+>Prices from the model, not checked on the store</u);
  assert.equal(html.match(/not checked/gu)?.length, 1);
});

test("pick buttons describe the price, provenance and unchecked warning", () => {
  const [checked, unchecked] = cards([
    { name: "Checked", url: "https://example.org/checked", why: "Reason one", price: 10, priceSource: "example.org" },
    { name: "Estimate", url: "https://example.org/estimate", why: "Reason two", price: 20, priceSource: "model" },
  ]);
  function facts(html: string) {
    const ids = /aria-describedby="([^"]+)"/u.exec(html)?.[1].split(" ");
    assert.ok(ids?.length, "the pick button describes its facts");
    return ids.map(id => html.split(`id="${id}"`)[1]?.split(/<\/(?:span|small)>/u)[0]).join(" ");
  }
  assert.match(facts(checked), /10\.00.*Listed on example.org/u);
  assert.doesNotMatch(facts(checked), /not checked/u);
  assert.match(facts(unchecked), /about 20\.00.*not checked/u);
  assert.doesNotMatch(unchecked, /Prices from the model/u);
});

test("pick names and reasons wrap without moving the site mark", () => {
  const pickStyles = readFileSync("src/components/chat/picks.css", "utf8");
  assert.match(pickStyles, /\.omp-pick-top small\s*\{[^}]*margin-inline-start:\s*0/u);
  for (const part of ["name", "why"]) assert.match(pickStyles, new RegExp(`\\.omp-pick\\b[^{}]*\\.omp-pick-${part}\\s*\\{[^}]*white-space:\\s*normal`));
});

test("an article pick says it comes from an article with no price, and when that was written", () => {
  const html = markup([{ name: "Best keyboards", why: "Named in the list.", url: "https://93.184.216.34/a", article: true, pageDate: "2024-12" },
    { name: "Other list", why: "Also named.", url: "https://93.184.216.35/b", article: true }]);
  assert.match(html, /From the article, no price, updated Dec 2024/u);
  assert.match(html, /From the article, no price</u, "an undated one still says what it is");
  assert.doesNotMatch(html, /Price not listed|just now|Just read/u);
});
