// First-run screens: what a new owner reads before they have sent anything.
import { strict as assert } from "node:assert";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NewChatArt } from "./src/components/chat/new-chat";
import { pickerRows } from "./src/components/chat/model-picker";
import { poolReadiness } from "./src/components/model-pool";
import { AutoOffer, botStartModel } from "./src/components/model-fields";
import type { PoolMemberStatus } from "./src/harness/pool-api";
import type { OmpModelRow } from "./src/chat/chat-api";

test("a first new chat explains Ryoni on every desktop, and the empty-chat heading stays plain", () => {
  const first = renderToStaticMarkup(createElement(NewChatArt, { draft: () => {} }));
  assert.match(first, /Welcome to Ryoni/u);
  assert.match(first, /Free models are on[^<]*no key/iu, "says free models need no key");
  assert.match(first, /Full access/u, "says what Full access means");
  assert.match(first, /What look is my desktop using\?/u, "keeps the example prompts");
  assert.match(renderToStaticMarkup(createElement(NewChatArt, {})), /What are we working on\?/u);
  const chats = readFileSync("src/components/chat/chats.tsx", "utf8");
  assert.doesNotMatch(chats, /desktopWelcome/u, "the welcome is not limited to the Ryoku desktop");
});

const row = (provider: string, id: string): OmpModelRow => ({ provider, id, name: id } as OmpModelRow);
const catalog = [...["paid", "free", "auto"].map(id => row("pool", id)), ...Array.from({ length: 40 }, (_, n) => row(n % 2 ? "groq" : "openai", `model-${n}`))];

test("the Ryoni picker opens on Auto, Free and Paid, and All models or a search shows the rest", () => {
  const first = pickerRows(catalog, "ryoni", "", "", false);
  assert.deepEqual(first.map(item => item.id), ["auto", "free", "paid"], "three rows, Auto first");
  assert.equal(pickerRows(catalog, "ryoni", "", "", true).length, 43, "All models lists everything");
  assert.equal(pickerRows(catalog, "ryoni", "model-7", "", false).length, 43, "a search is never narrowed");
  assert.equal(pickerRows(catalog, "ryoni", "", "groq", false).length, 43, "a provider filter is never narrowed");
  assert.equal(pickerRows(catalog, "omp", "", "", false).length, 43, "other harnesses keep their list");
  assert.equal(pickerRows(catalog.slice(3), "ryoni", "", "", false).length, 40, "no pool rows: show what exists");
  const picker = readFileSync("src/components/chat/model-picker.tsx", "utf8");
  assert.match(picker, /listed\[cursor\]/u, "Enter picks from the rows on screen");
  assert.match(picker, />All models</u);
});

const member = (id: string, tier: "free" | "paid", state: PoolMemberStatus["state"], keyless?: boolean) => ({ id, name: id, tier, state, keyless } as PoolMemberStatus);

test("Settings > Models says Ryoni needs nothing when a free member is live, and the real problem when none is", () => {
  const ready = poolReadiness([member("a", "free", "ready", true), member("b", "paid", "no-key")]);
  assert.equal(ready.ready, true);
  assert.equal(ready.text, "Ryoni is ready. Free models are on. No key needed.");
  assert.equal(poolReadiness([member("a", "free", "ready", false)]).text, "Ryoni is ready. Free models are on.", "no promise about keys it cannot keep");
  assert.equal(poolReadiness([member("a", "free", "cooling")]).ready, false);
  assert.match(poolReadiness([member("a", "free", "cooling")]).text, /resting/u);
  assert.match(poolReadiness([member("a", "free", "rejected")]).text, /refused its key/u);
  const none = poolReadiness([member("a", "free", "off"), member("b", "paid", "ready")]);
  assert.equal(none.ready, false, "a live paid member does not make the free line true");
  assert.match(none.text, /No free model is answering/u);
});

test("a new bot follows the chat default, and the Auto button sits in its own sentence", () => {
  assert.deepEqual(botStartModel({ provider: "auto", model: "" }), { harness: "ryoni", provider: "pool", model: "auto" });
  assert.equal(botStartModel({ harness: "ryoni", provider: "pool", model: "default" }), undefined, "a real shared default is still inherited");
  const setup = { providers() {}, models() {} };
  const offer = renderToStaticMarkup(createElement(AutoOffer, { auto: true, choose() {}, setup }));
  assert.match(offer, /<span[^>]*role="status"[^>]*>.*Use Ryoni Auto.*<\/span>/u, "the button is inside the status sentence");
  assert.doesNotMatch(offer, /Choose model/u, "no Choose model when Auto is there");
  assert.match(renderToStaticMarkup(createElement(AutoOffer, { auto: false, choose() {}, setup })), /Choose model/u);
});
