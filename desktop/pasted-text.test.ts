// A long paste is one chip in the draft and in the sent message, and still the whole text for the model.
import { strict as assert } from "node:assert";
import test from "node:test";
import { EditorState, TextSelection } from "prosemirror-state";
import { composerContent, composerPosition, composerSchema, composerText, linkSelection, newLine, pasteRanges, wrapSelection } from "./src/components/composer-document";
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

// The caret stands at the end of the text unless a range is given as text offsets.
function typing(text: string, start = text.length, end = start) {
  const doc = draft(text);
  return EditorState.create({ doc, selection: TextSelection.create(doc, composerPosition(doc, start), composerPosition(doc, end)) });
}
const after = (state: EditorState, typed?: string) => {
  const next = state.apply(typed ? wrapSelection(state, typed)! : newLine(state));
  return [composerText(next.doc), composerText(next.doc, next.selection.from).length, composerText(next.doc, next.selection.to).length] as const;
};

test("a new line carries a list on, an empty item ends it, and code stays as typed", () => {
  assert.equal(after(typing("- milk"))[0], "- milk\n- ");
  assert.equal(after(typing("notes\n  * eggs"))[0], "notes\n  * eggs\n  * ");
  assert.equal(after(typing("9. nine"))[0], "9. nine\n10. ");
  assert.equal(after(typing("1) one"))[0], "1) one\n2) ");
  assert.equal(after(typing("- milk\n- "))[0], "- milk\n", "an empty item ends the list");
  assert.equal(after(typing("plain"))[0], "plain\n");
  assert.equal(after(typing("```sh\n- not a list"))[0], "```sh\n- not a list\n", "inside a code block");
  assert.equal(after(typing("```\nx\n```\n- back"))[0], "```\nx\n```\n- back\n- ", "after the block closed");
  assert.equal(after(typing("- milk and eggs", 6))[0], "- milk\n-  and eggs", "in the middle of an item");
});

test("a backtick or a star typed over a selection wraps it", () => {
  assert.deepEqual(after(typing("run npm test now", 4, 12), "`"), ["run `npm test` now", 5, 13]);
  const bold = typing("run npm test now", 4, 12);
  const once = bold.apply(wrapSelection(bold, "*")!);
  assert.equal(composerText(once.apply(wrapSelection(once, "*")!).doc), "run **npm test** now", "the second star makes it bold");
  assert.equal(after(typing("a\nb\nc", 0, 5), "`")[0], "```\na\nb\nc\n```", "several lines become a code block");
  assert.equal(wrapSelection(typing("a\nb", 0, 3), "*"), undefined, "a star over several lines types a star");
  assert.equal(wrapSelection(typing("abc"), "`"), undefined, "nothing selected");
  assert.equal(wrapSelection(typing("abc", 0, 3), "x"), undefined);
});

test("a web address pasted over selected words links them, and anything else pastes as usual", () => {
  const picked = typing("see the docs first", 8, 12);
  const linked = picked.apply(linkSelection(picked, " https://example.org/docs?a=1\n")!);
  assert.equal(composerText(linked.doc), "see the [docs](https://example.org/docs?a=1) first");
  assert.equal(linkSelection(picked, "not an address"), undefined);
  assert.equal(linkSelection(picked, "https://example.org and more"), undefined);
  assert.equal(linkSelection(typing("see the docs first"), "https://example.org"), undefined, "nothing selected");
  assert.equal(linkSelection(typing("go to http://old.example now", 6, 24), "https://example.org"), undefined, "an address over an address replaces it");
  assert.equal(linkSelection(typing("an [odd] name", 3, 8), "https://example.org"), undefined, "brackets would break the link");
  assert.equal(linkSelection(typing("one\ntwo", 0, 7), "https://example.org"), undefined, "several lines");
});
