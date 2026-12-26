import type { BotCharacter } from "../../bot-characters";
import type { VisionPointer } from "../../vision-api";
import { paintPart, type Face } from "./paint";
import { paintPointer } from "./pointer";

/** The cells of a sheet, left to right. vision/overlay/art.go has the same list. */
export const faces: Face[] = ["idle", "blink", "listen", "think", "work", "happy", "worry", "sleep"];
export const pointers: VisionPointer[] = ["tail", "jelly", "glass", "classic"];
export const cell = 208;
/** The standing oni fills a cell but for this much on every side: room for its shadow. */
export const cellMargin = 20;

const canvas = (width: number, height: number) => Object.assign(document.createElement("canvas"), { width, height }).getContext("2d")!;

/** One cell as a picture: the body, a face to lay over it, or a pointer. The shadow keeps pale ones readable on white. */
export function visionCell(id: BotCharacter, part: "body" | Face | VisionPointer, side = cell) {
  const drawn = canvas(side, side), out = canvas(side, side), k = side / cell;
  if ((pointers as string[]).includes(part)) paintPointer(drawn, part as VisionPointer, id, side);
  else paintPart(drawn, id, part as "body" | Face, side - 2 * cellMargin * k, cellMargin * k);
  if (part === "body" || (pointers as string[]).includes(part)) { out.shadowColor = "rgba(8,6,20,.5)"; out.shadowBlur = 11 * k; out.shadowOffsetY = 4 * k; }
  out.drawImage(drawn.canvas, 0, 0);
  return out.canvas;
}

export function visionSheet(id: BotCharacter) {
  const parts = ["body" as const, ...faces, ...pointers], sheet = canvas(cell * parts.length, cell);
  parts.forEach((part, i) => sheet.drawImage(visionCell(id, part), i * cell, 0));
  return sheet.canvas;
}
