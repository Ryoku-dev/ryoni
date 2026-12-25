import { Fragment, Schema, type Node } from "prosemirror-model";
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
