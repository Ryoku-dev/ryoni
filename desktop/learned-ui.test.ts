// What Ryoni learned shows under the answer it came from: one line, or one fold for several.
import "./sidebar-dom-stub";
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { learnedByReply, learnedText, LearnedLine, useLearnedLines } from "./src/components/chat/learned-lines";
import { noteLike } from "./src/components/learned-skill";
import { markGone, type LearnedItem } from "./src/learning-api";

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
  assert.match(html, />Undone: Uses pnpm</, "and names what was taken back");
  assert.doesNotMatch(html, /<button/);
});

test("a note or skill that was deleted since says so and offers no View or Undo", () => {
  const skill = item({ id: "s", kind: "skill", action: "create", store: "skill", title: "post-style" }), note = item({ id: "n" });
  assert.deepEqual(markGone([skill, note], () => true, () => "- Uses pnpm\n"), [skill, note], "both are still saved");
  assert.equal(markGone([note], () => true, () => undefined)[0], note, "unknown is not gone");
  const gone = markGone([skill, note], () => false, () => "- Uses npm\n");
  const html = page(...gone);
  assert.match(html, />Removed a skill: post-style</);
  assert.match(html, />No longer in the notes: Uses pnpm</);
  assert.doesNotMatch(html, /<button/);
  assert.match(page(...markGone([note, item({ id: "m", title: "Answers in Spanish", after: "- Answers in Spanish" })], () => true, () => "- Uses pnpm")), /Remembered 1 thing</, "only what is left is counted");
});

test("a saved line shows no backticks", () => {
  assert.equal(learnedText(item({ title: "Run `npm test` first" })), "Remembered: Run npm test first");
});

test("deleting a skill names the note that keeps its rule", () => {
  const skill = { name: "post-style", description: "How posts are written", body: "1. Start posts with the weather.\n2. Never use exclamation marks in posts." };
  assert.equal(noteLike(skill, ["- Closed on Mondays\n- Never use `exclamation` marks in posts"]), "Never use exclamation marks in posts");
  assert.equal(noteLike(skill, ["- Closed on Mondays and Tuesdays", "- Uses pnpm"]), undefined);
});
