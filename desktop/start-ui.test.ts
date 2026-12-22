// First-run screens: what a new owner reads before they have sent anything.
import { strict as assert } from "node:assert";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NewChatArt } from "./src/components/chat/new-chat";
import { pickerRows } from "./src/components/chat/model-picker";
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
