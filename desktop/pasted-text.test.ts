// A long paste is one chip in the draft and in the sent message, and still the whole text for the model.
import { strict as assert } from "node:assert";
import test from "node:test";
import { composerContent, composerPosition, composerSchema, composerText, pasteRanges } from "./src/components/composer-document";
import { titleFromPrompt } from "./src/model";
import { foldsPaste, pasteParts, pasteSummary, typedText, wrapPaste } from "./src/pasted-text";

const log = Array.from({ length: 40 }, (_, index) => `line ${index + 1}`).join("\n");
const draft = (text: string) => composerSchema.nodes.doc.create(null, composerSchema.nodes.paragraph.create(null, composerContent(text)));

test("only a paste that would bury the draft folds", () => {
  assert.equal(foldsPaste("a short line"), false);
  assert.equal(foldsPaste(log), true);
  assert.equal(foldsPaste("x".repeat(1501)), true);
  assert.equal(foldsPaste(" \n".repeat(30)), false, "blank lines are not worth a chip");
  assert.equal(foldsPaste(log + "\n</pasted-text>"), false, "text that holds the tag stays as typed, so a chip cannot end early");
});

test("a message keeps its typed words and its pastes in order", () => {
  const sent = `Why does this fail?\n${wrapPaste(log)}\nand this one\n${wrapPaste("b\nc")}`;
  assert.deepEqual(pasteParts(sent), ["Why does this fail?\n", { paste: log }, "\nand this one\n", { paste: "b\nc" }]);
  assert.deepEqual(pasteParts("plain"), ["plain"]);
  assert.equal(typedText(sent), "Why does this fail?\n \nand this one");
  assert.deepEqual(pasteSummary(log), { first: "line 1", size: "40 lines" });
  assert.equal(pasteSummary("x".repeat(2000)).size, "2,000 characters");
});

test("the draft holds a chip and reads back as the same text", () => {
  const sent = `before ${wrapPaste(log)} after`;
  const doc = draft(sent);
  assert.equal(doc.firstChild!.childCount, 3, "typed text, one chip, typed text");
  assert.equal(composerText(doc), sent);
  const [[from, to]] = pasteRanges(doc);
  assert.equal(sent.slice(from, to), wrapPaste(log));
  assert.equal(composerPosition(doc, from), 8, "the caret before the chip");
  assert.equal(composerPosition(doc, from + 5), 9, "an offset inside the chip lands after it");
  assert.equal(composerPosition(doc, to), 9);
  assert.equal(composerPosition(doc, sent.length), doc.content.size - 1);
});

test("a chat is named after the typed words, not the paste", () => {
  assert.equal(titleFromPrompt(`${wrapPaste(log)}\nWhy does this fail?`), "Why does this fail");
  assert.equal(titleFromPrompt(wrapPaste(log)), "Pasted text");
});
