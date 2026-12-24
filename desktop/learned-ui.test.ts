// What Ryoni learned shows under the answer it came from: one line, or one fold for several.
import "./sidebar-dom-stub";
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { learnedByReply, learnedText, LearnedLine, useLearnedLines } from "./src/components/chat/learned-lines";
import type { LearnedItem } from "./src/learning-api";

const call = async () => undefined;
const messages = [
  { id: "u1", role: "user" as const, text: "Use pnpm here", at: 1000 }, { id: "b1", role: "bot" as const, text: "", at: 1100 },
  { id: "b2", role: "bot" as const, text: "Done.", at: 1200 }, { id: "b3", role: "bot" as const, text: "", at: 1250 },
  { id: "u2", role: "user" as const, text: "And ship it", at: 9000 },
];
const item = (over: Partial<LearnedItem> = {}): LearnedItem => ({ id: "one", at: 2000, kind: "memory", action: "add", store: "you", title: "Uses pnpm", after: "- Uses pnpm", ...over });
function View({ items }: { items: LearnedItem[] }) {
  const { lines } = useLearnedLines({ items, messages, call });
  return createElement("div", null, messages.map(message => createElement("section", { key: message.id, id: message.id }, lines(message.id))));
}
const page = (...items: LearnedItem[]) => renderToStaticMarkup(createElement(View, { items }));

test("an item belongs to the last answer of the turn before it", () => {
  assert.deepEqual([...learnedByReply([item()], messages).keys()], ["b2"], "the reply with words, not the empty step after it");
  assert.equal(learnedByReply([item({ at: 9500 })], messages).size, 0, "a turn still without an answer shows nothing yet");
  assert.equal(learnedByReply([item({ at: 500 })], messages).size, 0, "a turn above the loaded part has no place here");
});

test("one item is one line with Undo, and a skill can be opened", () => {
  const html = page(item());
  assert.match(html, /<section id="b2"><div class="learned-lines">/);
  assert.match(html, /Remembered: Uses pnpm/);
  assert.match(html, />Undo</);
  assert.doesNotMatch(html, />View</);
  assert.match(page(item({ kind: "skill", action: "create", store: "skill", title: "release-shop" })), /Learned a skill: release-shop.*>View<.*>Undo</);
});

test("several notes of one review fold, and a skill keeps its own line", () => {
  const two = [item(), item({ id: "two", title: "Answers in Spanish" })];
  const html = page(...two, item({ id: "three", kind: "journal", store: "journal", title: "2026-12-23 Added the export button" }), item({ id: "four", kind: "skill", action: "update", store: "skill", title: "release-shop" }));
  assert.match(html, /Remembered 3 things/);
  assert.doesNotMatch(html, /Uses pnpm/, "folded until asked");
  assert.match(html, /Updated a skill: release-shop/);
  assert.match(page(two[0], { ...two[1], action: "remove" }), /Changed 2 notes/);
  assert.equal(learnedText(item({ action: "remove" })), "Forgot: Uses pnpm");
  assert.equal(learnedText(item({ kind: "journal", store: "journal" })), "Wrote in the work journal: Uses pnpm");
});

test("inside a fold of saved notes the line does not repeat the word", () => {
  const html = (over = {}, folded = true) => renderToStaticMarkup(createElement(LearnedLine, { item: item(over), folded, call, undone() {} }));
  assert.match(html(), />Uses pnpm</);
  assert.match(html({ kind: "journal", store: "journal" }), />Work journal: Uses pnpm</);
  assert.match(html({}, false), />Remembered: Uses pnpm</);
});

test("the View dialog is not tied to another dialog of the chat", () => {
  const chats = readFileSync("src/components/chat/chats.tsx", "utf8");
  assert.ok(chats.indexOf("{learned.dialog}") < chats.indexOf("{dialog && <Overlay open"), "inside it, View would open nothing");
});

test("an undone line says so and offers nothing more", () => {
  const html = renderToStaticMarkup(createElement(LearnedLine, { item: item({ undone: true }), call, undone() {} }));
  assert.match(html, /data-undone="true"/);
  assert.match(html, />Undone</);
  assert.doesNotMatch(html, /<button/);
});
