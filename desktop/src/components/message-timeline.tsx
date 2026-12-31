import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import "./message-timeline.css";
import { typedText } from "../pasted-text";

export interface TimelineMessage { id: string; text: string; files?: readonly { name: string }[]; images?: readonly { name: string }[] }

const label = (message: TimelineMessage) => (typedText(message.text) || (message.text.trim() && "Pasted text")).replace(/\s+/g, " ").trim().slice(0, 170)
  || [...(message.images ?? []), ...(message.files ?? [])].map(file => file.name).join(", ") || "Attachment";
const optionId = (id?: string) => id && `turn-${id}`;

export function MessageTimeline({ messages, viewport, content, jump }: {
  messages: readonly TimelineMessage[]; viewport: RefObject<HTMLDivElement | null>; content: RefObject<HTMLDivElement | null>; jump: () => void;
}) {
  const [scrollable, setScrollable] = useState(false);
  const [active, setActive] = useState<number>();
  const [hovered, setHovered] = useState<number>();
  const [focused, setFocused] = useState(false);
  const jumpOffset = useRef<number | undefined>(undefined);
  const latest = useRef(messages);
  latest.current = messages;
  const count = messages.length;
  const position = Math.max(0, Math.min(count - 1, active ?? count - 1));
  const preview = hovered ?? (focused ? position : undefined);
  const message = preview === undefined ? undefined : messages[preview];

  function target(index: number) {
    const id = latest.current[index]?.id;
    const element = id && document.getElementById(`message-${id}`);
    return element && viewport.current?.contains(element) ? element : undefined;
  }

  useEffect(() => {
    const pane = viewport.current;
    const body = content.current;
    if (!pane || !body) return;
    const resize = new ResizeObserver(() => {
      const overflow = pane.scrollHeight > pane.clientHeight + 1;
      setScrollable(overflow);
      if (!overflow) {
        jumpOffset.current = undefined;
        setHovered(undefined);
        setFocused(false);
      }
    });
    resize.observe(body);
    resize.observe(pane);
    return () => resize.disconnect();
  }, [content, viewport]);

  useEffect(() => {
    const pane = viewport.current;
    if (!pane || !count || !scrollable) return;
    let frame = 0;
    function update() {
      frame = 0;
      if (!pane || pane.clientHeight === 0) return;
      if (jumpOffset.current !== undefined && Math.abs(pane.scrollTop - jumpOffset.current) < 2) return;
      jumpOffset.current = undefined;
      if (pane.scrollHeight - pane.scrollTop - pane.clientHeight < 24) { setActive(count - 1); return; }
      const edge = pane.getBoundingClientRect().top + Math.min(80, pane.clientHeight / 5);
      let first = 0, last = count - 1;
      while (first < last) {
        const middle = Math.floor((first + last + 1) / 2);
        const item = target(middle);
        if (item && item.getBoundingClientRect().top <= edge) first = middle;
        else last = middle - 1;
      }
      setActive(first);
    }
    function scroll() { if (!frame) frame = requestAnimationFrame(update); }
    pane.addEventListener("scroll", scroll, { passive: true });
    scroll();
    return () => { pane.removeEventListener("scroll", scroll); cancelAnimationFrame(frame); };
  }, [count, scrollable, viewport]);

  if (!count || !scrollable) return null;

  function pick(index: number) {
    const pane = viewport.current;
    const item = target(index);
    if (!pane || !item) return;
    jump();
    setActive(index);
    pane.scrollTo({ top: pane.scrollTop + item.getBoundingClientRect().top - pane.getBoundingClientRect().top - 12, behavior: "instant" });
    jumpOffset.current = pane.scrollTop;
  }

  function pointerIndex(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(count - 1, Math.round((event.clientY - rect.top - 5) / Math.max(1, rect.height - 10) * (count - 1))));
  }

  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    const delta: Record<string, number> = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1, PageUp: -10, PageDown: 10 };
    if (!(event.key in delta) && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    pick(event.key === "Home" ? 0 : event.key === "End" ? count - 1 : Math.max(0, Math.min(count - 1, position + delta[event.key])));
  }

  return <div className="message-timeline-dock" style={{ blockSize: `min(72%, ${Math.min(370, Math.max(24, count * 10))}px)` }}>
    <div className="message-timeline" data-keyboard={focused || undefined} role="listbox" tabIndex={0} aria-label="Your messages" aria-orientation="vertical"
      aria-activedescendant={optionId(messages[position]?.id)}
      onKeyDown={event => { setFocused(true); keyboard(event); }} onFocus={event => setFocused(event.currentTarget.matches(":focus-visible"))} onBlur={() => setFocused(false)}
      onPointerMove={event => {
        const index = pointerIndex(event);
        setHovered(index);
        if (event.currentTarget.hasPointerCapture(event.pointerId)) pick(index);
      }}
      onPointerLeave={() => setHovered(undefined)}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0) return;
        setFocused(false);
        event.currentTarget.setPointerCapture(event.pointerId);
        pick(pointerIndex(event));
      }}
      onPointerUp={event => { if (event.pointerType !== "mouse") setHovered(undefined); }}>
      <div className="message-timeline-ticks">
        {/* No tabindex on a dash: the strip keeps focus itself, as it did as a slider, and each
            dash only carries the turn's name for a reader. */}
        {messages.map((item, index) => <i key={item.id} id={optionId(item.id)} role="option" aria-selected={index === position}
          title={`Turn ${index + 1} of ${count}`}
          aria-label={`Turn ${index + 1} of ${count}: ${label(item)}`} data-current={index === position || undefined} data-preview={index === preview || undefined} />)}
      </div>
    </div>
    {message && <div role="tooltip" className="message-timeline-preview" style={{ insetBlockStart: `${count === 1 ? 50 : (preview! / (count - 1)) * 100}%` }}>
      {label(message)}
    </div>}
  </div>;
}
