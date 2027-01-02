import { reducedMotion } from "../../lib/use-camera";
import type { BotCharacter } from "../../bot-characters";
import { paintOni, stillFrame } from "./paint";

// Room around the box for a jump, as a share of it. bot-portrait.css gives the canvas the same share.
const room = .45;
const secondsPerLoop = 6, busySpeed = 2, framesPerSecond = 12;
/** Below this many pixels nobody sees the drawing move, so CSS bounces the still picture instead. */
const smallest = 72;
/** An idle oni plays this many loops, then stands still until the pointer reaches it. */
const idleLoops = 2;

interface Live { canvas: HTMLCanvasElement; character: BotCharacter; busy: boolean; size: number; seen: boolean; begun?: number; resting: boolean }
const all = new Set<Live>();
let frame = 0, painted = 0;

function tick(now: number) {
  frame = 0;
  if (now - painted < 1000 / framesPerSecond - 4) return wake();
  painted = now;
  if (reducedMotion()) return void setTimeout(wake, 1000);
  for (const live of all) {
    if (!live.seen || !live.size || live.resting) continue;
    const loops = (now - (live.begun ??= now)) / 1000 / secondsPerLoop * (live.busy ? busySpeed : 1);
    if (!live.busy && loops >= idleLoops) { live.resting = true; live.begun = undefined; }
    draw(live, live.resting ? stillFrame : (stillFrame + loops) % 1);
  }
  wake();
}
function wake() {
  if (!frame && [...all].some(live => live.seen && live.size && !live.resting)) frame = requestAnimationFrame(tick);
}

function draw({ canvas, character, size, busy }: Live, loop: number) {
  const box = Math.round(size * devicePixelRatio), margin = Math.round(box * room), width = box + margin * 2;
  if (canvas.width !== width) canvas.width = canvas.height = width;
  paintOni(canvas.getContext("2d")!, character, loop, box, margin, busy);
  // the picture underneath shows until there is a frame to take over from it
  canvas.dataset.painted = "";
}

/** Brings the oni on this canvas to life. Returns what stops it. */
export function play(canvas: HTMLCanvasElement, character: BotCharacter, busy: boolean) {
  const live: Live = { canvas, character, busy, size: 0, seen: false, resting: false }, box = canvas.parentElement!;
  const seen = new IntersectionObserver(([entry]) => { live.seen = entry.isIntersecting; wake(); });
  const sized = new ResizeObserver(() => {
    live.size = box.clientWidth < smallest ? 0 : box.clientWidth;
    if (!live.size) delete canvas.dataset.painted;
    else if (live.resting) draw(live, stillFrame);
    wake();
  });
  const again = () => { live.resting = false; wake(); };
  all.add(live); seen.observe(box); sized.observe(box); box.addEventListener("pointerenter", again);
  return () => { all.delete(live); seen.disconnect(); sized.disconnect(); box.removeEventListener("pointerenter", again); };
}
