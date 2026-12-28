import { useRef, useState, type RefObject } from "react";
import { environmentStorageKey } from "../ssh-environment-api";

const defaultShare = 46;
const key = () => environmentStorageKey("ryoni.visual.split");
function readShare() {
  try {
    const value = Number(localStorage.getItem(key()));
    if (value >= 15 && value <= 85) return value;
  } catch { /* Keep the divider usable without local storage. */ }
  return defaultShare;
}

const shape = (share: number) => `clamp(320px, ${share}%, 100% - 360px)`;

export function useVisualSplit(panel: RefObject<HTMLElement | null>, surface = false) {
  const [share, setShare] = useState(readShare);
  const [dragging, setDragging] = useState(false);
  const moving = useRef<{ node: HTMLElement, start: number, base: number, width: number, x: number, value: number, frame: number } | null>(null);

  function limit(percent: number, width: number) {
    const minimum = Math.max(15, 100 * 320 / width);
    const maximum = Math.min(85, 100 * (1 - 360 / width));
    return Math.max(minimum, Math.min(maximum, percent));
  }

  function change(percent: number, persist = true) {
    const width = panel.current?.parentElement?.clientWidth;
    if (!width) return;
    const value = limit(percent, width);
    setShare(value);
    if (persist) {
      try { localStorage.setItem(key(), String(value)); } catch { /* Session only. */ }
    }
  }

  // The panel wears the mark itself. React hears of a drag only with a page view in the panel: a text tab would rebuild its body.
  function hold(on: boolean) {
    panel.current?.toggleAttribute("data-resizing", on);
    setDragging(on && surface);
  }

  function release() {
    const drag = moving.current;
    if (!drag) return;
    // The last move may not have had its frame yet, so it is drawn now.
    cancelAnimationFrame(drag.frame);
    flush();
    moving.current = null;
    hold(false);
    // A press that never moved changes nothing.
    if (drag.x !== drag.start) change(drag.value);
  }

  // A drag writes the width to the panel every frame and leaves React alone until it ends, so the tabs keep their last render.
  function flush() {
    const drag = moving.current;
    if (!drag || !panel.current) return;
    drag.frame = 0;
    drag.value = limit(drag.base + 100 * (drag.start - drag.x) / drag.width, drag.width);
    panel.current.style.flexBasis = shape(drag.value);
    drag.node.setAttribute("aria-valuenow", String(Math.round(drag.value)));
  }

  const live = moving.current?.value ?? share;
  const divider = <div className="visual-split" role="separator" aria-orientation="vertical"
    aria-label="Resize visual workspace" tabIndex={0} aria-valuenow={Math.round(live)}
    aria-valuemin={15} aria-valuemax={85} title="Drag to resize · Double-click to reset"
    onDoubleClick={() => change(defaultShare)}
    onKeyDown={event => {
      const step = event.shiftKey ? 10 : 2;
      if (event.key === "ArrowLeft") change(share + step);
      else if (event.key === "ArrowRight") change(share - step);
      else if (event.key === "Home") change(15);
      else if (event.key === "End") change(85);
      else if (event.key === "Enter") change(defaultShare);
      else return;
      event.preventDefault();
    }}
    onPointerDown={event => {
      if (event.button !== 0 || !panel.current) return;
      const width = panel.current.parentElement?.clientWidth;
      if (!width) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      hold(true);
      // The width follows the travel from the press, so the grab offset inside the handle stays.
      const base = limit(share, width);
      moving.current = { node: event.currentTarget, start: event.clientX, base, width, x: event.clientX, value: base, frame: 0 };
      // Maximising takes the divider out mid-drag, and then only the window hears the button come up.
      const end = () => { removeEventListener("pointerup", end); removeEventListener("pointercancel", end); release(); };
      addEventListener("pointerup", end);
      addEventListener("pointercancel", end);
    }}
    onPointerMove={event => {
      const drag = moving.current;
      if (!drag || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
      drag.x = event.clientX;
      if (!drag.frame) drag.frame = requestAnimationFrame(flush);
    }}
    onLostPointerCapture={release} />;
  return { divider, dragging, basis: shape(live) };
}
