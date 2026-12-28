const widthKey = "ryoni.sidebar.width", closedKey = "ryoni.sidebar.closed";
const least = 220, most = 440, usual = 272;
const root = document.documentElement;

function read(key: string) { try { return localStorage.getItem(key); } catch { return null; } }
function save(key: string, value: string) { try { localStorage.setItem(key, value); } catch { /* Session only. */ } }
function setWidth(value: number, keep = true) {
  const width = Math.round(Math.min(most, Math.max(least, value)));
  const box = `${width}px`;
  // A step lands on the sidebar alone: on the root every step restyles the whole document.
  (document.querySelector<HTMLElement>(".sidebar") ?? root).style.setProperty("--sidebar-width", box);
  // Once settled the root carries it too, so a sidebar another view mounts later starts at the width the last drag left.
  if (keep) { root.style.setProperty("--sidebar-width", box); save(widthKey, String(width)); }
}

let moving: { start: number, base: number, x: number, frame: number } | null = null;
function flush() {
  if (!moving) return;
  moving.frame = 0;
  setWidth(moving.base + moving.x - moving.start, false);
}

setWidth(Number(read(widthKey)) || usual);
if (read(closedKey) === "true") root.dataset.sidebar = "closed";

/** A sidebar that covers the page is opened by its view. One beside the page folds away and stays folded. */
export function toggleSidebar(overlay: (open?: boolean) => void, open?: boolean) {
  const sidebar = document.querySelector<HTMLElement>(".sidebar");
  if (!sidebar) return;
  const closed = root.dataset.sidebar === "closed";
  if (getComputedStyle(sidebar).position === "fixed") { overlay(open ?? !sidebar.dataset.expanded); return; }
  if (open ?? closed) delete root.dataset.sidebar; else root.dataset.sidebar = "closed";
  save(closedKey, String(root.dataset.sidebar === "closed"));
}

export function SidebarResizer() {
  const width = () => document.querySelector(".sidebar")?.clientWidth ?? usual;
  return <div className="sidebar-resizer" role="separator" aria-orientation="vertical" aria-label="Resize sidebar" tabIndex={0}
    aria-valuemin={least} aria-valuemax={most} title="Drag to resize · Double-click to reset" onDoubleClick={() => setWidth(usual)}
    onKeyDown={event => {
      const step = event.key === "ArrowRight" ? 16 : event.key === "ArrowLeft" ? -16 : 0;
      if (!step) return;
      event.preventDefault();
      setWidth(width() + step);
    }}
    onPointerDown={event => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      // The width follows the travel from the press, so the grab offset inside the handle stays. One read serves the drag.
      moving = { start: event.clientX, base: event.currentTarget.parentElement!.getBoundingClientRect().width, x: event.clientX, frame: 0 };
      root.dataset.sidebarDrag = "";
    }}
    onPointerMove={event => {
      if (!moving || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
      moving.x = event.clientX;
      if (!moving.frame) moving.frame = requestAnimationFrame(flush);
    }}
    onLostPointerCapture={() => {
      if (moving?.frame) cancelAnimationFrame(moving.frame);
      // A press that never moved changes nothing.
      const last = moving && moving.x !== moving.start ? moving.base + moving.x - moving.start : null;
      moving = null;
      delete root.dataset.sidebarDrag;
      if (last !== null) setWidth(last);
    }} />;
}
