import type { BotCharacter } from "../../bot-characters";
import type { VisionPointer } from "../../vision-api";
import { cast, type Palette } from "./cast";
import { linear, radial, rim } from "./paint";
import { mix, type Point } from "./shapes";

type Canvas = CanvasRenderingContext2D;
/** Every pointer is drawn on a square this wide, with its tip here. The overlay needs the same two numbers. */
export const pointerField = 300;
export const pointerTip: Point = [44, 44];

// a polygon with round corners; the tip keeps the smallest one, so it still points
function rounded(points: Point[], radii: number[]) {
  const path = new Path2D(), n = points.length;
  const toward = (a: Point, b: Point, by: number): Point => { const k = by / Math.hypot(b[0] - a[0], b[1] - a[1]); return [mix(a[0], b[0], k), mix(a[1], b[1], k)]; };
  points.forEach((corner, i) => {
    const from = toward(corner, points[(i + n - 1) % n], radii[i]), to = toward(corner, points[(i + 1) % n], radii[i]);
    if (i) path.lineTo(...from); else path.moveTo(...from);
    path.quadraticCurveTo(...corner, ...to);
  });
  path.closePath();
  return path;
}

// a plump arrow: tip, right shoulder, notch, left shoulder
const arrow = () => rounded([[36, 36], [236, 112], [142, 142], [112, 236]], [16, 30, 22, 30]);
// the tip of an oni's tail: a spade that points up and to the left. The overlay draws the tail behind it.
function spade() {
  const path = new Path2D(), c = Math.SQRT1_2;
  path.addPath(new Path2D("M0 -4C5 -4 7 2 10 10C26 50 74 88 104 138C112 152 100 166 86 160C62 148 38 146 17 158L13 194Q0 202 -13 194L-17 158C-38 146 -62 148 -86 160C-100 166 -112 152 -104 138C-74 88 -26 50 -10 10C-7 2 -5 -4 0 -4Z"),
    new DOMMatrix([c, -c, c, c, 40, 40]));
  return path;
}

function jelly(x: Canvas, path: Path2D, [lit, body, deep, far]: Palette["body"], [warm, left, right, top]: Palette["light"]) {
  x.fillStyle = linear(x, 40, 40, 210, 210, [0, lit], [.45, body], [.82, deep], [1, far]); x.fill(path);
  x.save(); x.clip(path); x.fillStyle = radial(x, 165, 165, 0, 120, [0, `${warm}dd`], [.5, `${warm}55`], [1, `${warm}00`]); x.fillRect(0, 0, pointerField, pointerField); x.restore();
  rim(x, path, 14, 10, left, 12, .85); rim(x, path, -12, 6, right, 14, .8); rim(x, path, 0, -12, top, 10, .85);
  rim(x, path, -4, -4, "#f4fcff", 2.2, .95); rim(x, path, 4, 4, "#fff4ea", 2.2, 1);
}

/** One pointer, its tip at pointerTip of a square of pointerField. `size` is the side of the picture in pixels. */
export function paintPointer(x: Canvas, style: VisionPointer, id: BotCharacter, size: number) {
  const { palette } = cast[id], scale = size / pointerField, path = style === "tail" ? spade() : arrow();
  x.setTransform(1, 0, 0, 1, 0, 0); x.clearRect(0, 0, x.canvas.width, x.canvas.height); x.setTransform(scale, 0, 0, scale, 0, 0);
  if (style === "tail") {
    x.fillStyle = linear(x, 44, 44, 170, 170, [0, "#ff8f72"], [.4, "#ff3450"], [1, "#a80f45"]); x.fill(path);
    rim(x, path, -12, -8, "#7d0a45", 12, .75); rim(x, path, 7, 5, "#ffc2a8", 5, .9); rim(x, path, 3.5, 3, "#fff1e8", 2, 1);
  } else if (style === "jelly") jelly(x, path, palette.body, palette.light);
  else if (style === "glass") {
    x.fillStyle = linear(x, 40, 40, 200, 200, [0, "#ffffffd9"], [.5, "#dfe8ff8c"], [1, "#b9c6f0a6"]); x.fill(path);
    rim(x, path, 14, 10, "#ffffff", 12, .8); rim(x, path, -10, -8, palette.light[1], 14, .55);
    x.strokeStyle = "#ffffff"; x.lineWidth = 7; x.lineJoin = "round"; x.stroke(path);
  } else {
    x.fillStyle = "#131318"; x.fill(path); x.strokeStyle = "#ffffff"; x.lineWidth = 12; x.lineJoin = "round"; x.stroke(path);
  }
  if (style === "classic") return;
  // one wet highlight along the upper edge
  x.save(); x.clip(path); x.lineCap = "round"; x.lineWidth = 11; x.strokeStyle = linear(x, 60, 50, 170, 90, [0, "#ffffff"], [1, "#ffffff55"]);
  x.beginPath(); if (style === "tail") { x.moveTo(88, 60); x.quadraticCurveTo(132, 82, 186, 78); } else { x.moveTo(76, 64); x.lineTo(168, 99); } x.stroke(); x.restore();
}
