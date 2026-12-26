import { Fragment, Schema, type Node } from "prosemirror-model";
import { TextSelection, type EditorState } from "prosemirror-state";
import type { OmpImage } from "../chat-images-api";
import { pasteParts, wrapPaste } from "../pasted-text";

export type DraftImage = OmpImage & { id: string; size: number; mediaLabel?: string };
export type ComposerSelection = { start: number; end: number };

export const composerSchema = new Schema({ nodes: {
  doc: { content: "paragraph" },
  paragraph: { content: "inline*", parseDOM: [{ tag: "p" }], toDOM: () => ["p", 0] },
  text: { group: "inline" },
  hard_break: { inline: true, group: "inline", selectable: false, parseDOM: [{ tag: "br" }], toDOM: () => ["br"] },
  attachment: {
    inline: true, group: "inline", atom: true, attrs: { image: {} },
    toDOM: node => ["span", node.attrs.image.name],
  },
  // A long paste, folded into one chip. Its text is still part of the message.
  paste: { inline: true, group: "inline", atom: true, attrs: { text: {} }, toDOM: () => ["span", "Pasted text"] },
} });

function lines(text: string) {
  return text.split("\n").flatMap((line, index) => [
    ...(index ? [composerSchema.nodes.hard_break.create()] : []),
    ...(line ? [composerSchema.text(line)] : []),
  ]);
}

export function composerContent(text: string) {
  return Fragment.fromArray(pasteParts(text).flatMap(part =>
    typeof part === "string" ? lines(part) : [composerSchema.nodes.paste.create({ text: part.paste })]));
}

const leafText = (node: Node) => node.type.name === "hard_break" ? "\n" : node.type.name === "paste" ? wrapPaste(node.attrs.text) : "";

export function composerText(document: Node, end = document.content.size - 1) {
  return document.textBetween(1, end, "", leafText);
}

/** Where each folded paste sits in the text, so a change from outside can tell when it lands in one. */
export function pasteRanges(document: Node) {
  const ranges: [number, number][] = [];
  let at = 0;
  document.firstChild?.forEach(node => {
    const size = node.isText ? node.nodeSize : leafText(node).length;
    if (node.type.name === "paste") ranges.push([at, at + size]);
    at += size;
  });
  return ranges;
}

export function composerPosition(document: Node, offset: number) {
  let position = 1;
  let remaining = Math.max(0, offset);
  const paragraph = document.firstChild!;
  for (let index = 0; index < paragraph.childCount; index++) {
    const node = paragraph.child(index);
    if (remaining === 0 || (node.isText && remaining <= node.nodeSize)) return position + remaining;
    // An offset inside a folded paste lands after the chip: a chip has no inside to stand in.
    if (node.type.name === "paste") remaining = Math.max(0, remaining - leafText(node).length);
    else if (node.type.name !== "attachment") remaining -= node.nodeSize;
    position += node.nodeSize;
  }
  return position;
}

export function composerImages(document: Node) {
  const images: DraftImage[] = [];
  document.firstChild?.forEach(node => { if (node.type.name === "attachment") images.push(node.attrs.image as DraftImage); });
  return images;
}

const listItem = /^(\s*)(?:([-*+])|(\d{1,3})([.)]))\s+(.*)$/;

/** A new line in the draft: a list goes on with its next marker, an empty item ends the list, and code stays as typed. */
export function newLine(state: EditorState) {
  const { doc, selection } = state, { from, to } = selection;
  const before = composerText(doc, from).split("\n"), line = before.at(-1)!;
  const fenced = before.filter(text => /^\s*(?:```|~~~)/.test(text)).length % 2 === 1;
  const item = fenced ? null : listItem.exec(line);
  // An empty item ends the list, when its marker is the plain text right before the caret (no picture in between).
  if (item && !item[5] && doc.textBetween(Math.max(1, from - line.length), from, "", "\ufffc") === line) return state.tr.delete(from - line.length, to);
  const lead = item?.[5] ? `${item[1]}${item[2] ?? `${+item[3]! + 1}${item[4]}`} ` : "";
  const next = state.tr.replaceSelectionWith(composerSchema.nodes.hard_break.create());
  return lead ? next.insertText(lead) : next;
}

/** A web address pasted over selected words makes them a Markdown link. Other pastes replace the selection as usual. */
export function linkSelection(state: EditorState, pasted: string) {
  const { from, to } = state.selection, url = pasted.trim();
  if (from === to || !/^https?:\/\/\S+$/.test(url)) return;
  let plain = true;
  state.doc.nodesBetween(from, to, node => { if (node.isInline && !node.isText) plain = false; });
  const words = state.doc.textBetween(from, to);
  // An address over an address is a correction, and brackets in the words would break the link.
  if (!plain || !words.trim() || /^https?:\/\//.test(words.trim()) || /[\[\]]/.test(words)) return;
  return state.tr.insertText(`](${url})`, to).insertText("[", from);
}

/** A backtick or a star typed over a selection wraps it. Several lines in backticks become a code block. */
export function wrapSelection(state: EditorState, typed: string) {
  const { from, to } = state.selection;
  if (from === to || (typed !== "`" && typed !== "*")) return;
  let lines = false;
  state.doc.nodesBetween(from, to, node => { if (node.type.name === "hard_break") lines = true; });
  if (!lines) {
    const wrapped = state.tr.insertText(typed, to).insertText(typed, from);
    // The inside stays selected, so a second star makes it bold.
    return wrapped.setSelection(TextSelection.create(wrapped.doc, from + 1, to + 1));
  }
  if (typed !== "`") return;
  const fence = () => composerSchema.text("```"), line = () => composerSchema.nodes.hard_break.create();
  return state.tr.insert(to, [line(), fence()]).insert(from, [fence(), line()]);
}
