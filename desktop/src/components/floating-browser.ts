import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";

type Position = { top: number; left: number; width: number };
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));

export function useFloatingBrowser() {
  const panel = useRef<HTMLElement>(null);
  const [position, setPosition] = useState<Position>();
  const drag = useRef<{ x: number; y: number; px: number; py: number; resize: boolean; start: Position; next?: Position; frame: number } | undefined>(undefined);
  const active = !!position;
  const placed = useRef(false);
  function fit(next: Position) {
    const element = panel.current;
    const parent = element?.parentElement;
    if (!element || !parent) return;
    const width = clamp(next.width, Math.min(275, parent.clientWidth - 16), Math.min(800, parent.clientWidth - 16));
    const height = element.offsetHeight;
    const composer = parent.querySelector(".composer-footer")?.getBoundingClientRect();
    const bounds = parent.getBoundingClientRect();
    const top = placed.current ? next.top : (composer?.top ?? bounds.bottom) - bounds.top - height - 14;
    const fitted = { width, top: clamp(top, 8, parent.clientHeight - height - 8), left: clamp(next.left, 8, parent.clientWidth - width - 8) };
    const held = drag.current;
    // A drag keeps the rect on the panel and lets React join when it ends, so the tabs render once instead of every step.
    if (held) {
      held.next = fitted;
      element.style.left = `${fitted.left}px`;
      element.style.top = `${fitted.top}px`;
      element.style.width = `${fitted.width}px`;
      return;
    }
    setPosition(old => old && old.width === width && old.top === fitted.top && old.left === fitted.left ? old : fitted);
  }
  useLayoutEffect(() => {
    const element = panel.current;
    const parent = element?.parentElement;
    if (!active || !element || !parent) return;
    // A narrow page can be taller than it is wide. Follow its actual frame until the user places it.
    // Nothing the observer watches moves while the pointer holds the panel, and re-fitting mid-drag costs a second layout in the frame.
    const align = () => { if (!drag.current) fit({ width: element.offsetWidth, left: element.offsetLeft, top: element.offsetTop }); };
    const observer = new ResizeObserver(align);
    observer.observe(parent);
    observer.observe(element);
    const composer = parent.querySelector(".composer-footer");
    if (composer) observer.observe(composer);
    align();
    return () => observer.disconnect();
  }, [active]);

  function move() {
    const held = drag.current;
    if (!held) return;
    held.frame = 0;
    const dx = held.px - held.x, dy = held.py - held.y;
    fit(held.resize ? { ...held.start, width: held.start.width + dx }
      : { ...held.start, left: held.start.left + dx, top: held.start.top + dy });
  }

  function pointer(resize: boolean) {
    return {
      onPointerDown(event: PointerEvent<HTMLDivElement>) {
        if (event.button !== 0 || !position) return;
        placed.current = true;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { x: event.clientX, y: event.clientY, px: event.clientX, py: event.clientY, resize, start: position, frame: 0 };
      },
      onPointerMove(event: PointerEvent<HTMLDivElement>) {
        const held = drag.current;
        if (!event.currentTarget.hasPointerCapture(event.pointerId) || !held) return;
        held.px = event.clientX;
        held.py = event.clientY;
        // Pointer events arrive faster than frames; one step of the panel per frame is all a drag can show.
        if (!held.frame) held.frame = requestAnimationFrame(move);
      },
      onLostPointerCapture() {
        const held = drag.current;
        if (held?.frame) cancelAnimationFrame(held.frame);
        move();
        drag.current = undefined;
        if (held?.next) setPosition(held.next);
      },
    };
  }
  return { panel, active, style: drag.current?.next ?? position, handle: pointer(false), resize: pointer(true),
    toggle() {
      const parent = panel.current?.parentElement;
      if (!parent || active) { setPosition(undefined); return; }
      const width = clamp((parent.clientWidth - 760) / 2 - 24, 300, 430);
      placed.current = false;
      setPosition({ width, top: 8, left: parent.clientWidth - width - 16 });
    } };
}
