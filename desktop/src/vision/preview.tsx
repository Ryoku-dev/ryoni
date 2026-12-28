import { useEffect, useLayoutEffect, useRef } from "react";
import type { BotCharacter } from "../bot-characters";
import { reducedMotion } from "../lib/use-camera";
import { visionCell } from "../ui/jelly/sheet";
import type { Face } from "../ui/jelly/paint";
import type { VisionSettings } from "../vision-api";
import "./preview.css";

// Every number that moves or places something is vision/overlay/scene.go's. Change it there first.
const glows: Record<BotCharacter, string> = {
  crown: "#6a6cff", cloud: "#6cc4ee", brain: "#a55cff", rocket: "#ff8a2a", sprout: "#22c99a", chat: "#ff5cb0",
  barbell: "#3f83ff", star: "#ffab24", bunny: "#ff9fc4", magnifier: "#c8713f", mug: "#f7c545", "witch-hat": "#ff4a52",
  book: "#8a6cff", shield: "#2cc4c4", ghost: "#b8a6ff", lightbulb: "#f4d90c", camera: "#ff9468", bull: "#c455b0",
  "paint-brush": "#a2dc2c", controller: "#3cc45c", palette: "#ff4f7c", cat: "#6474e6", egg: "#ff7a66", "watering-can": "#3cc8ea",
};
const faces: Face[] = ["idle", "blink", "work", "think", "happy"];
const { PI, sin, cos, min, max, hypot } = Math;
const clamp = (v: number, low: number, high: number) => max(low, min(high, v));
const font = (px: number) => `600 ${px}px "IBM Plex Sans Variable", sans-serif`;

/** One task, told over and over: two fields and a button. */
type Target = "from" | "to" | "search";
const steps: { at: number; on: Target; label: string; text?: string }[] = [
  { at: .5, on: "from", label: "Clicking From" },
  { at: 1.3, on: "from", label: "Typing Lisbon", text: "Lisbon" },
  { at: 2.7, on: "to", label: "Clicking To" },
  { at: 3.5, on: "to", label: "Typing Porto", text: "Porto" },
  { at: 4.9, on: "search", label: "Pressing Search" },
];
const done = 6.2, rest = 8.4, loop = 9.6;
/** The moment shown when nothing may move. */
const stillAt = 5.45;

type Point = [number, number];
type Spring = { x: number; v: number };
const spring = (x = 0): Spring => ({ x, v: 0 });
function pull(s: Spring, target: number, k: number, c: number, dt: number) {
  for (; dt > 0; dt -= 1 / 240) {
    const h = min(dt, 1 / 240);
    s.v += (k * (target - s.x) - c * s.v) * h;
    s.x += s.v * h;
  }
}

function newScene() {
  return {
    now: 0, clock: 0, step: 0, state: "working" as "working" | "done" | "idle", stateAt: 0, acted: 0, label: "", action: "", awake: false,
    tip: [0, 0] as Point, flight: undefined as { from: Point; bend: Point; to: Point; start: number; length: number } | undefined,
    angle: 0, tilt: spring(), press: spring(), show: spring(), squash: spring(), bx: spring(), by: spring(), gazeX: spring(), gazeY: spring(),
    labelIn: spring(), glow: spring(), blinkAt: 2, frame: undefined as { x: number; y: number; w: number; h: number; at: number } | undefined,
    drops: [] as { at: Point; born: number }[], ripples: [] as { at: Point; born: number }[],
    sparks: [] as { at: Point; v: Point; born: number; size: number; white: boolean }[],
    typed: { from: "", to: "" }, found: false, pressed: false,
  };
}
type Scene = ReturnType<typeof newScene>;
type Look = { settings: VisionSettings; size: number; width: number; height: number; still: boolean; targets: Record<Target, DOMRect> };

const bodySide = (size: number) => 52 * size * 208 / 168;
const arrowSide = (look: Look) => (look.settings.pointer === "tail" ? 40 : 42) * look.size;

/** Where the oni floats from the pointer's tip; near an edge it changes sides. */
function offset(scene: Scene, { settings, size, width, height }: Look): Point {
  let [x, y] = settings.pointer === "tail" ? [46, 42] : [37, 38];
  x *= size; y *= size;
  if (scene.tip[0] + x + 36 * size > width) x *= -.9;
  if (scene.tip[1] + y + 36 * size > height) y *= -.9;
  return [x, y];
}

function act(scene: Scene, look: Look, { on, label, text }: (typeof steps)[number]) {
  const box = look.targets[on];
  const to: Point = [box.x + box.width * (on === "search" ? .5 : .74), box.y + box.height * .55];
  if (!scene.awake) {
    scene.tip = [look.width / 2 + 40, look.height - 56];
    const [x, y] = offset(scene, look);
    scene.bx = spring(scene.tip[0] + x); scene.by = spring(scene.tip[1] + y);
    scene.awake = true;
  }
  scene.acted = scene.now; scene.label = label; scene.action = text ? "type" : "click";
  const dx = to[0] - scene.tip[0], dy = to[1] - scene.tip[1], far = hypot(dx, dy);
  if (far > 1.5) {
    let up: Point = [dy / far, -dx / far];
    if (up[1] > 0 || up[1] === 0 && up[0] < 0) up = [-up[0], -up[1]];
    const bow = min(far * .2, 110), length = look.still ? .001 : clamp(.13 + far / 3400, .15, .4) * { slow: 1.7, normal: 1, fast: .62 }[look.settings.pointerSpeed];
    scene.flight = { from: scene.tip, to, bend: [(scene.tip[0] + to[0]) / 2 + up[0] * bow, (scene.tip[1] + to[1]) / 2 + up[1] * bow], start: scene.now, length };
  }
  if (!text) scene.ripples.push({ at: to, born: scene.flight ? scene.flight.start + scene.flight.length : scene.now });
  scene.frame = { x: box.x, y: box.y, w: box.width, h: box.height, at: scene.now };
}

function burst(scene: Scene) {
  for (let i = 0; i < 14; i++) {
    const a = i / 14 * PI * 2 + Math.random() * .4, v = 90 + Math.random() * 130;
    scene.sparks.push({ at: [scene.bx.x, scene.by.x], v: [cos(a) * v, sin(a) * v - 60], born: scene.now, size: 2.2 + Math.random() * 2.6, white: i % 3 === 0 });
  }
}

const face = (scene: Scene): Face => scene.state === "done" ? "happy" : scene.state === "idle" ? "idle" : scene.awake && scene.now - scene.acted < 1.1 ? "work" : "think";

function advance(scene: Scene, look: Look, dt: number) {
  const { settings, still } = look;
  scene.now += dt; scene.clock += dt;
  if (scene.clock >= loop) {
    scene.clock -= loop; scene.step = 0; scene.state = "working"; scene.typed = { from: "", to: "" }; scene.found = false;
  }
  while (scene.step < steps.length && scene.clock >= steps[scene.step].at) act(scene, look, steps[scene.step++]);
  for (const step of steps) if (step.text && scene.clock >= step.at) {
    scene.typed[step.on as "from" | "to"] = step.text.slice(0, Math.floor((scene.clock - step.at) / .13) + 1);
  }
  if (scene.state === "working" && scene.clock >= done) {
    scene.state = "done"; scene.stateAt = scene.now; scene.frame = undefined; scene.squash.v -= 9; scene.found = true;
    if (!still) burst(scene);
  }
  if (scene.state === "done" && scene.clock >= rest) { scene.state = "idle"; scene.label = ""; }

  pull(scene.show, scene.awake ? 1 : 0, 260, 26, dt);
  if (scene.flight) {
    const f = scene.flight, u = clamp((scene.now - f.start) / f.length, 0, 1), e = u * u * u * (u * (u * 6 - 15) + 10);
    const at = (i: 0 | 1) => f.from[i] * (1 - e) ** 2 + f.bend[i] * 2 * e * (1 - e) + f.to[i] * e * e;
    const way = (i: 0 | 1) => (f.bend[i] - f.from[i]) * (1 - e) + (f.to[i] - f.bend[i]) * e;
    scene.tip = [at(0), at(1)]; scene.angle = Math.atan2(way(1), way(0));
    if (!still) {
      const away = (scene.angle + PI * 15 / 4) % (PI * 2) - PI;
      pull(scene.tilt, clamp(away, -.6, .6) * sin(PI * u), 900, 50, dt);
      const last = scene.drops.at(-1);
      if (settings.trail && settings.pointer !== "tail" && (!last || hypot(last.at[0] - scene.tip[0], last.at[1] - scene.tip[1]) > 9)) {
        scene.drops.push({ at: [scene.tip[0] + 9 * look.size, scene.tip[1] + 11 * look.size], born: scene.now });
      }
    }
    if (u >= 1) {
      scene.flight = undefined;
      if (scene.action === "click") { scene.press.v = -9; scene.squash.v -= 3.2; scene.pressed = scene.step === steps.length; }
    }
  } else pull(scene.tilt, 0, 420, 30, dt);
  if (scene.clock > steps[steps.length - 1].at + .65) scene.pressed = false;
  pull(scene.press, 0, 700, 34, dt);

  const [ox, oy] = offset(scene, look);
  if (still) { scene.bx = spring(scene.tip[0] + ox); scene.by = spring(scene.tip[1] + oy); scene.show = spring(1); }
  else { pull(scene.bx, scene.tip[0] + ox, 120, 15.8, dt); pull(scene.by, scene.tip[1] + oy, 120, 15.8, dt); }
  pull(scene.squash, 0, 260, 13, dt);

  let gx = 0, gy = 0;
  const feels = face(scene);
  if (feels === "work") {
    const dx = scene.tip[0] - scene.bx.x, dy = scene.tip[1] - scene.by.x, far = hypot(dx, dy);
    if (far > 1) { gx = dx / far * 2.6; gy = dy / far * 2.2; }
  } else if (feels === "idle") { gx = 1.8 * sin(scene.now * .7); gy = .8 * sin(scene.now * .43); }
  pull(scene.gazeX, gx, 180, 22, dt); pull(scene.gazeY, gy, 180, 22, dt);
  if (scene.now > scene.blinkAt + .13) scene.blinkAt = scene.now + 2.4 + Math.random() * 3.4;

  const labelled = settings.labels && !!scene.label && scene.state === "working" && scene.now - scene.acted < 6;
  if (still) { scene.labelIn = spring(labelled ? 1 : 0); scene.glow = spring(settings.glow && scene.state === "working" ? 1 : 0); }
  pull(scene.labelIn, labelled ? 1 : 0, 300, 30, dt);
  pull(scene.glow, settings.glow && scene.state === "working" ? 1 : 0, 30, 11, dt);

  scene.drops = scene.drops.filter(d => scene.now - d.born <= .42);
  scene.ripples = scene.ripples.filter(r => scene.now - r.born <= .75);
  scene.sparks = scene.sparks.filter(p => scene.now - p.born <= .9);
  for (const p of scene.sparks) {
    p.v = [p.v[0] * (1 - 1.6 * dt), (p.v[1] + 420 * dt) * (1 - 1.6 * dt)];
    p.at = [p.at[0] + p.v[0] * dt, p.at[1] + p.v[1] * dt];
  }
}

type Art = Record<Face | "arrow", HTMLCanvasElement>;
function paintArt({ mascot, pointer }: VisionSettings, size: number, ratio: number) {
  const id = mascot || "crown", body = Math.ceil(bodySide(size) * ratio * 1.15);
  const art = Object.fromEntries(faces.map(name => [name, visionCell(id, name, body)])) as Art;
  return { ...art, body: visionCell(id, "body", body), arrow: visionCell(id, pointer, Math.ceil(42 * size * ratio * 1.15)) };
}

function sprite(x: CanvasRenderingContext2D, image: HTMLCanvasElement, at: Point, anchor: Point, side: number, turn: number, alpha: number, along = 0, stretch = 0) {
  x.save(); x.globalAlpha = clamp(alpha, 0, 1); x.translate(...at);
  x.rotate(along); x.scale(1 + stretch, 1 / (1 + stretch)); x.rotate(turn - along);
  x.drawImage(image, -anchor[0] * side, -anchor[1] * side, side, side);
  x.restore();
}
function dot(x: CanvasRenderingContext2D, at: Point, r: number, fill: string, alpha: number) {
  x.globalAlpha = clamp(alpha, 0, 1); x.fillStyle = fill; x.beginPath(); x.arc(...at, max(r, 0), 0, PI * 2); x.fill();
}
function line(x: CanvasRenderingContext2D, path: () => void, width: number, colour: string, alpha: number) {
  x.globalAlpha = clamp(alpha, 0, 1); x.strokeStyle = colour; x.lineWidth = width; x.beginPath(); path(); x.stroke();
}

/** The oni's tail, from the spade to its back, hanging a little. */
function tail(x: CanvasRenderingContext2D, scene: Scene, look: Look) {
  const a = PI / 4 + scene.tilt.x, axis: Point = [cos(a), sin(a)], size = look.size;
  const start: Point = [scene.tip[0] + axis[0] * arrowSide(look) * .62, scene.tip[1] + axis[1] * arrowSide(look) * .62];
  const way: Point = [scene.bx.x - start[0], scene.by.x - start[1]], length = hypot(...way);
  const end: Point = [scene.bx.x, scene.by.x + bodySide(size) * .16];
  const one: Point = [start[0] + axis[0] * length * .45, start[1] + axis[1] * length * .45];
  const two: Point = [end[0] - way[1] * .42 - way[0] * .1, end[1] + way[0] * .42 - way[1] * .1 + length * .12];
  const points = Array.from({ length: 25 }, (_, i): Point => {
    const t = i / 24, k = 1 - t, wag = look.still ? 0 : sin(scene.now * 3.1 - t * 4) * 1.6 * sin(PI * t);
    const at = (j: 0 | 1) => start[j] * k ** 3 + one[j] * 3 * k * k * t + two[j] * 3 * k * t * t + end[j] * t ** 3;
    return [at(0) - axis[1] * wag, at(1) + axis[0] * wag];
  });
  const wide = (i: number) => (3.4 + 2.4 * i / 24) * size;
  const stroke = (grow: (i: number) => number, fill: string | CanvasGradient, alpha: number, shift = 0, from = 0, upTo = 24) => {
    x.globalAlpha = alpha * clamp(scene.show.x, 0, 1); x.fillStyle = fill; x.beginPath();
    for (let i = from; i <= upTo; i++) dotPath(x, [points[i][0] - shift * .5 * size, points[i][1] - shift * .9 * size], grow(i) / 2);
    for (let i = from; i < upTo; i++) quad(x, points[i], points[i + 1], grow(i) / 2, grow(i + 1) / 2, shift * size);
    x.fill();
  };
  const red = x.createLinearGradient(...points[0], ...points[24]);
  red.addColorStop(0, "#ff3450"); red.addColorStop(1, "#a80f45");
  stroke(i => wide(i) + 2.2, "#0d0514", .34);
  stroke(wide, red, 1);
  stroke(i => wide(i) * .26, "#ffc9b8", .85, 1, 1, 21);
}
const dotPath = (x: CanvasRenderingContext2D, at: Point, r: number) => { x.moveTo(at[0] + r, at[1]); x.arc(...at, r, 0, PI * 2); };
function quad(x: CanvasRenderingContext2D, a: Point, b: Point, ra: number, rb: number, shift: number) {
  const dx = b[0] - a[0], dy = b[1] - a[1], d = hypot(dx, dy) || 1, nx = -dy / d, ny = dx / d, sx = shift * .5, sy = shift * .9;
  x.moveTo(a[0] + nx * ra - sx, a[1] + ny * ra - sy); x.lineTo(a[0] - nx * ra - sx, a[1] - ny * ra - sy);
  x.lineTo(b[0] - nx * rb - sx, b[1] - ny * rb - sy); x.lineTo(b[0] + nx * rb - sx, b[1] + ny * rb - sy); x.closePath();
}

function oni(x: CanvasRenderingContext2D, scene: Scene, look: Look, art: ReturnType<typeof paintArt>) {
  const calm = look.still ? 0 : sin(scene.now * 2.6), v: Point = [scene.bx.v, scene.by.v], fast = clamp(hypot(...v) / 3600, 0, .24);
  const side = bodySide(look.size) * (.5 + .5 * clamp(scene.show.x, 0, 1.15)), alpha = scene.show.x * 1.4;
  let feels = face(scene);
  const squash = clamp(scene.squash.x, -.22, .3);
  let turn = clamp(v[0] / 3800, -.34, .34) + scene.tilt.x * .15;
  if (feels === "think" && !look.still) turn += .055 * sin(scene.now * 1.9);
  const at: Point = [scene.bx.x, scene.by.x + side * .33 - 1.3 * calm - max(0, -scene.squash.x) * 26];
  const along = fast > .03 ? Math.atan2(v[1], v[0]) : PI / 2, stretch = fast > .03 ? fast : .018 * calm - squash * .9;
  sprite(x, art.body, at, [.5, .83], side, turn, alpha, along, stretch);
  if (feels !== "happy" && scene.now > scene.blinkAt && !look.still) feels = "blink";
  sprite(x, art[feels], [at[0] + scene.gazeX.x * side / 70, at[1] + scene.gazeY.x * side / 70], [.5, .83], side, turn, alpha, along, stretch);
  // three dots rise while it thinks and there is no label to read
  if ((feels === "think" || feels === "blink") && scene.state === "working" && !look.still && scene.labelIn.x <= .3) {
    for (let i = 0; i < 3; i++) {
      const t = (scene.now * 1.5 - i * .28 + 3) % 1.4, up = max(0, sin(PI * clamp(t, 0, 1))), r = (1.5 + .75 * i) * side / 64 * (.75 + .45 * up);
      const q: Point = [scene.bx.x + side * .34 + i * 6.2 * side / 64, scene.by.x - side * .36 - i * 4.6 * side / 64 - up * 2.4];
      dot(x, q, r + 1.1, "#0f0d1f", .55); dot(x, q, r, "#ffffff", 1);
    }
  }
}

function paint(x: CanvasRenderingContext2D, scene: Scene, look: Look, art: ReturnType<typeof paintArt>, ratio: number, dark: boolean) {
  const { settings, size, width, height, still } = look, glow = glows[settings.mascot || "crown"];
  x.setTransform(ratio, 0, 0, ratio, 0, 0); x.clearRect(0, 0, width, height); x.lineCap = x.lineJoin = "round";

  if (scene.glow.x > .02) {
    const level = scene.glow.x * (still ? 1 : .82 + .18 * sin(scene.now * 1.7)) * .62;
    for (const [from, to, box] of [
      [[0, 0], [0, 30], [0, 0, width, 30]], [[0, height], [0, height - 30], [0, height - 30, width, 30]],
      [[0, 0], [30, 0], [0, 0, 30, height]], [[width, 0], [width - 30, 0], [width - 30, 0, 30, height]],
    ] as [Point, Point, [number, number, number, number]][]) {
      const fade = x.createLinearGradient(...from, ...to);
      for (const [stop, strength] of [[0, 1], [.25, .5], [.5, .19], [.75, .036], [1, 0]]) fade.addColorStop(stop, glow + Math.round(clamp(strength * level, 0, 1) * 255).toString(16).padStart(2, "0"));
      x.globalAlpha = 1; x.fillStyle = fade; x.fillRect(...box);
    }
  }
  if (!settings.show) return;
  if (scene.frame) {
    const t = scene.now - scene.frame.at, alpha = clamp(t / .14, 0, 1) * clamp((1.5 - t) / .35, 0, 1);
    const grow = 5 + 9 * (1 - clamp(t / .22, 0, 1)) ** 3, { x: fx, y: fy, w, h } = scene.frame;
    if (alpha > 0) {
      const rim = () => x.roundRect(fx - grow, fy - grow, w + 2 * grow, h + 2 * grow, min(11, min(w, h) / 2 + grow));
      x.save(); x.shadowColor = glow; x.shadowBlur = 9 * ratio; line(x, rim, 4, glow, .75 * alpha); x.restore();
      line(x, rim, 4.6, "#0d0a1a", .32 * alpha);
      line(x, rim, 2.6, glow, alpha); line(x, rim, 1, "#ffffff", .45 * alpha);
    }
  }
  for (const r of scene.ripples) {
    const t = (scene.now - r.born) / .6;
    if (t <= 0 || t >= 1) continue;
    const reach = (7 + 29 * (1 - (1 - t) ** 3)) * size;
    line(x, () => x.arc(...r.at, reach + 2, 0, PI * 2), 4.4 * (1 - t) + .4, "#0d0a1a", .28 * (1 - t));
    line(x, () => x.arc(...r.at, reach, 0, PI * 2), 3.4 * (1 - t) + .6, glow, 1 - t);
  }
  for (const d of scene.drops) {
    const t = (scene.now - d.born) / .42, at: Point = [d.at[0], d.at[1] + t * t * 6];
    dot(x, at, (4.4 * (1 - t) + .6) * size, glow, .62 * (1 - t));
    dot(x, [at[0] - size * (1 - t), at[1] - 1.2 * size * (1 - t)], 1.3 * (1 - t) * size, "#ffffff", .7 * (1 - t));
  }
  const withOni = !!settings.mascot && scene.show.x > .02;
  if (withOni && settings.pointer === "tail") tail(x, scene, look);
  if (withOni) oni(x, scene, look, art);
  for (const p of scene.sparks) {
    const t = (scene.now - p.born) / .9, r = p.size * size * (1 - t * t);
    dot(x, p.at, r + .8, "#0d0a1a", .25 * (1 - t)); dot(x, p.at, r, p.white ? "#ffffff" : glow, 1 - t * t);
  }
  if (scene.awake) {
    const big = arrowSide(look) * (1 + clamp(scene.press.x, -.3, .1)) * (.6 + .4 * clamp(scene.show.x, 0, 1.1));
    sprite(x, art.arrow, scene.tip, [44 / 300, 44 / 300], big, scene.tilt.x, scene.show.x);
  }
  if (scene.labelIn.x > .02 && scene.label) {
    const px = 12.5 * Math.sqrt(size), mid: Point = [scene.bx.x, scene.by.x], side = bodySide(size) * (settings.mascot ? .42 : .2);
    x.font = font(px);
    const w = x.measureText(scene.label).width + 20, h = Math.round(px * 1.3) + 9, seen = clamp(scene.labelIn.x, 0, 1);
    let left = mid[0] + side;
    if (left + w + 10 > width) left = mid[0] - side - w;
    left = clamp(left, 6, max(6, width - w - 6)) - (1 - seen) * 6;
    const top = clamp(mid[1] - h / 2 + 4, 6, max(6, height - h - 6));
    x.save(); x.globalAlpha = seen; x.shadowColor = "#05050f57"; x.shadowBlur = 8 * ratio; x.shadowOffsetY = 3 * ratio;
    x.fillStyle = dark ? "#14121cf2" : "#fdfcfff5"; x.beginPath(); x.roundRect(left, top, w, h, h / 2); x.fill(); x.restore();
    line(x, () => x.roundRect(left - .5, top - .5, w + 1, h + 1, h / 2), 1, dark ? "#ffffff" : "#14102a", .13 * seen);
    x.globalAlpha = seen; x.fillStyle = dark ? "#f7f5fb" : "#17151f"; x.textBaseline = "middle"; x.fillText(scene.label, left + 10, top + h / 2 + .5);
  }
  x.globalAlpha = 1;
}

export function VisionPreview({ settings, className }: { settings: VisionSettings; className?: string }) {
  const stage = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null);
  const latest = useRef(settings), redraw = useRef(() => {});
  latest.current = settings;

  // layout: a frame between the page leaving and a plain cleanup would draw on a canvas that is gone
  useLayoutEffect(() => {
    const host = stage.current!, x = canvas.current!.getContext("2d")!;
    const part = (name: string) => host.querySelector<HTMLElement>(`[data-part="${name}"]`)!;
    let scene = newScene(), art: ReturnType<typeof paintArt> | undefined, artFor = "", frame = 0, last = 0, seen = true;

    function view(still: boolean): Look {
      const origin = host.getBoundingClientRect();
      const box = (name: Target) => {
        const r = part(name).getBoundingClientRect();
        return new DOMRect(r.x - origin.x - host.clientLeft, r.y - origin.y - host.clientTop, r.width, r.height);
      };
      const size = { small: .8, normal: 1, large: 1.35 }[latest.current.size];
      return { settings: latest.current, size, still, width: host.clientWidth, height: host.clientHeight, targets: { from: box("from"), to: box("to"), search: box("search") } };
    }
    function show(look: Look) {
      const ratio = devicePixelRatio, { mascot, pointer, size } = look.settings;
      const key = `${mascot}|${pointer}|${size}|${ratio}`;
      if (artFor !== key) { art = paintArt(look.settings, look.size, ratio); artFor = key; }
      const width = Math.round(look.width * ratio), height = Math.round(look.height * ratio), sheet = canvas.current!;
      if (sheet.width !== width || sheet.height !== height) Object.assign(sheet, { width, height });
      paint(x, scene, look, art!, ratio, document.documentElement.classList.contains("dark"));
      for (const name of ["from", "to"] as const) {
        const field = part(name);
        if (field.textContent !== scene.typed[name]) field.textContent = scene.typed[name];
        field.toggleAttribute("data-typing", !look.still && scene.action === "type" && scene.label.endsWith(name === "from" ? "Lisbon" : "Porto") && scene.state === "working");
      }
      part("search").toggleAttribute("data-pressed", scene.pressed);
      part("found").toggleAttribute("data-shown", scene.found);
    }
    function tick(now: number) {
      const look = view(false);
      advance(scene, look, min((now - (last || now)) / 1000, .05));
      last = now;
      show(look);
      frame = requestAnimationFrame(tick);
    }
    function run() {
      cancelAnimationFrame(frame);
      frame = last = 0;
      if (!seen || document.hidden || !host.clientWidth) return;
      if (!reducedMotion()) { frame = requestAnimationFrame(tick); return; }
      scene = newScene();
      const look = view(true);
      while (scene.clock < stillAt) advance(scene, look, 1 / 60);
      scene.blinkAt = scene.now + 9; scene.pressed = false;
      show(look);
    }
    redraw.current = () => { if (reducedMotion()) run(); };

    const near = new IntersectionObserver(([entry]) => { if (entry.isIntersecting !== seen) { seen = entry.isIntersecting; run(); } });
    const sized = new ResizeObserver(() => { if (reducedMotion() || !frame) run(); });
    // the theme and Ryoku's reduced motion are both written on the root
    const root = new MutationObserver(run);
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    near.observe(host); sized.observe(host); root.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-ryoku-reduced-motion"] });
    motion.addEventListener("change", run); document.addEventListener("visibilitychange", run);
    run();
    return () => {
      cancelAnimationFrame(frame); near.disconnect(); sized.disconnect(); root.disconnect();
      motion.removeEventListener("change", run); document.removeEventListener("visibilitychange", run);
    };
  }, []);
  useEffect(() => { redraw.current(); }, [settings]);

  return <div ref={stage} className={className ? `vision-preview ${className}` : "vision-preview"} role="img"
    aria-label={`Preview of Oni filling in a short form${!settings.show ? ", without showing itself" : settings.mascot ? "" : " with the pointer alone"}`}>
    <div className="vision-preview-window">
      <div className="vision-preview-bar"><span>Trains</span><i /><i /><i /></div>
      <div className="vision-preview-form">
        <span>From</span><span className="vision-preview-field" data-part="from" />
        <span>To</span><span className="vision-preview-field" data-part="to" />
        <small data-part="found">3 trains today</small><span className="vision-preview-button" data-part="search">Search</span>
      </div>
    </div>
    <canvas ref={canvas} aria-hidden="true" />
  </div>;
}
