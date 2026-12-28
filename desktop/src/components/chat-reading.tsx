import { BrainIcon, CaretDownIcon, CaretUpIcon, ChatsCircleIcon, ChatTeardropTextIcon, QuotesIcon, RobotIcon, XIcon } from "@phosphor-icons/react";
import { createContext, lazy, Suspense, useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";
import { Button } from "../ui/button";
import type { ChatReading } from "../model";
import "./chat-reading.css";

const OniQuestion = lazy(() => import("./oni-question"));

export const defaultReading: ChatReading = {};
export const ReadingContext = createContext<ChatReading>(defaultReading);

export const quoteLimit = 4_000;
export const quoted = (text: string) => text.trim().slice(0, quoteLimit).split("\n").map(line => `> ${line}`.trimEnd()).join("\n");
/** Puts the quote on its own lines after what is already written. */
export const withQuote = (draft: string, quote: string) => `${draft.trim() ? `${draft.trimEnd()}\n\n` : ""}${quote}\n\n`;

/** Offers to quote the selected part of an answer. Sits in the same positioned box as the scrolling transcript. */
export function AnswerSelection({ scroll, quote, ask, remember, discuss, helperSettings }: { helperSettings: () => void; scroll: RefObject<HTMLElement | null>; quote: (text: string) => void; ask?: (text: string) => void; remember?: (text: string) => void; discuss?: (text: string) => void }) {
  const [oni, setOni] = useState("");
  const [local] = useState(() => !window.ryoni?.currentEnvironment());
  const [selected, setSelected] = useState<{ text: string; x: number; y: number }>();
  useEffect(() => {
    let held = false;
    function read() {
      const selection = document.getSelection(), pane = scroll.current;
      const range = selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : undefined;
      const inside = (node: Node) => (node instanceof Element ? node : node.parentElement)?.closest(".omp-native-response");
      const text = selection?.toString().trim();
      if (held || !range || !pane || !text || !pane.contains(range.commonAncestorContainer) || !inside(range.startContainer) || !inside(range.endContainer)) { setSelected(undefined); return; }
      const box = range.getBoundingClientRect(), frame = pane.getBoundingClientRect();
      if (box.bottom < frame.top || box.top > frame.bottom) { setSelected(undefined); return; }
      const above = box.top - frame.top > 44;
      const margin = Math.min(frame.width / 2, 160);
      setSelected({ text, x: Math.max(margin, Math.min(frame.width - margin, box.left + box.width / 2 - frame.left)),
        y: above ? box.top - frame.top - 38 : Math.min(frame.height - 40, box.bottom - frame.top + 8) });
    }
    const down = (event: PointerEvent) => { if (!(event.target as Element).closest?.(".answer-selection")) { held = true; setSelected(undefined); } };
    const up = () => { held = false; window.setTimeout(read, 0); };
    const pane = scroll.current;
    document.addEventListener("selectionchange", read);
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerup", up, true);
    document.addEventListener("pointercancel", up, true);
    window.addEventListener("resize", read);
    pane?.addEventListener("scroll", read, { passive: true });
    return () => {
      document.removeEventListener("selectionchange", read);
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointerup", up, true);
      document.removeEventListener("pointercancel", up, true);
      window.removeEventListener("resize", read);
      pane?.removeEventListener("scroll", read);
    };
  }, [scroll]);
  if (oni) return <Suspense fallback={null}>
    <OniQuestion text={oni} close={() => setOni("")} settings={helperSettings} insert={quote} />
  </Suspense>;
  if (!selected) return null;
  const run = (action: (text: string) => void, raw = false) => {
    document.getSelection()?.removeAllRanges();
    setSelected(undefined);
    action(raw ? selected.text : quoted(selected.text));
  };
  return <div className="answer-selection" role="toolbar" aria-label="Selected text" style={{ left: selected.x, top: selected.y }}
    onMouseDown={event => event.preventDefault()}>
    <Button type="button" size="xs" variant="ghost-muted" onClick={() => run(quote)}><QuotesIcon /> {selected.text.length > quoteLimit ? "Quote first 4,000" : "Quote"}</Button>
    {local && <Button type="button" size="xs" variant="ghost-muted" aria-label="Ask Oni about selection" title="Ask Oni about this selection"
      onClick={() => run(setOni, true)}><ChatTeardropTextIcon /> Oni</Button>}
    {remember && <Button type="button" size="xs" variant="ghost-muted" onClick={() => run(remember, true)}><BrainIcon /> Remember</Button>}
    {discuss && <Button type="button" size="icon-xs" variant="ghost-muted" title="Discuss with a bot or assign a task" aria-label="Discuss with a bot" onClick={() => run(discuss, true)}><RobotIcon /></Button>}
    {ask && <Button type="button" size="xs" variant="ghost-muted" onClick={() => run(ask)}><ChatsCircleIcon /> Ask in side chat</Button>}
  </div>;
}

function findRanges(root: HTMLElement, query: string) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const pieces: { node: Text; start: number }[] = [];
  let text = "", block: Element | null | undefined;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const parent = node.parentElement;
    if (!parent || parent.closest(".sr-only, .user-meta, .reply-meta")) continue;
    const next = parent.closest("p, li, pre, td, th, h1, h2, h3, h4, summary, div");
    if (next !== block) text += "\n";
    block = next;
    pieces.push({ node, start: text.length });
    text += node.data;
  }
  // Lowercasing can change the length of a few letters, so those texts are matched as written.
  const lower = text.toLowerCase(), haystack = lower.length === text.length ? lower : text, needle = haystack === lower ? query.toLowerCase() : query;
  const ranges: Range[] = [];
  let piece = 0;
  for (let at = haystack.indexOf(needle); at >= 0 && ranges.length < 2_000; at = haystack.indexOf(needle, at + needle.length)) {
    while (pieces[piece + 1] && pieces[piece + 1].start <= at) piece++;
    let last = piece;
    while (pieces[last + 1] && pieces[last + 1].start < at + needle.length) last++;
    const range = document.createRange();
    range.setStart(pieces[piece].node, at - pieces[piece].start);
    range.setEnd(pieces[last].node, at + needle.length - pieces[last].start);
    ranges.push(range);
  }
  return ranges;
}

export function FindInChat({ content, onJump }: { content: RefObject<HTMLElement | null>; onJump: () => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState({ at: 0, total: 0 });
  const input = useRef<HTMLInputElement>(null);
  const before = useRef<HTMLElement | null>(null);
  const pending = useRef(0);

  function search(term: string, at: number) {
    // A queued centre from the previous match must not land after this one.
    cancelAnimationFrame(pending.current);
    const ranges = term && content.current ? findRanges(content.current, term) : [];
    const index = ranges.length ? (at + ranges.length) % ranges.length : 0;
    setFound({ at: index, total: ranges.length });
    CSS.highlights.set("chat-find", new Highlight(...ranges));
    const current = ranges[index];
    if (!current) { CSS.highlights.delete("chat-find-current"); return; }
    CSS.highlights.set("chat-find-current", new Highlight(current));
    onJump();
    const parent = current.startContainer.parentElement;
    for (let fold = parent?.closest("details"); fold; fold = fold.parentElement?.closest("details")) fold.open = true;
    // A turn kept out of layout until it comes near has no box inside to aim at, so bring the turn in first
    // and centre the match once it is laid out.
    const turn = parent?.closest(".bot-message, .user-message") || parent;
    turn?.scrollIntoView({ block: "center", behavior: "instant" });
    if (parent && turn !== parent) pending.current = requestAnimationFrame(() => {
      // the turn only gets its inner boxes after a frame near the viewport, so give it one before aiming
      pending.current = requestAnimationFrame(() => parent.scrollIntoView({ block: "center", behavior: "instant" }));
    });
  }
  function close() {
    setOpen(false);
    before.current?.focus();
  }
  const shortcut = useEffectEvent((event: KeyboardEvent) => {
    if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== "f" || event.defaultPrevented
      || (event.target as Element | null)?.closest?.(".terminal-panel") || document.querySelector('[data-app-modal], [role="dialog"][aria-modal="true"]')) return;
    event.preventDefault();
    if (!open) before.current = document.activeElement as HTMLElement | null;
    setOpen(true);
    requestAnimationFrame(() => input.current?.select());
    if (query) search(query, found.at);
  });
  useEffect(() => {
    const receive = (event: KeyboardEvent) => shortcut(event);
    window.addEventListener("keydown", receive);
    return () => window.removeEventListener("keydown", receive);
  }, []);
  useEffect(() => {
    if (!open) return;
    return () => { CSS.highlights.delete("chat-find"); CSS.highlights.delete("chat-find-current"); };
  }, [open]);

  if (!open) return null;
  return <div className="chat-find" role="search">
    <input ref={input} autoFocus value={query} aria-label="Find in this chat" placeholder="Find in this chat" onChange={event => { setQuery(event.target.value); search(event.target.value, 0); }}
      onKeyDown={event => {
        if (event.key === "Enter") { event.preventDefault(); search(query, found.at + (event.shiftKey ? -1 : 1)); }
        else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); }
      }} />
    <small role="status">{query && (found.total ? `${found.at + 1} of ${found.total}` : "No matches")}</small>
    <Button type="button" size="icon-xs" variant="ghost-muted" aria-label="Previous match" title="Previous match" disabled={!found.total} onClick={() => search(query, found.at - 1)}><CaretUpIcon /></Button>
    <Button type="button" size="icon-xs" variant="ghost-muted" aria-label="Next match" title="Next match" disabled={!found.total} onClick={() => search(query, found.at + 1)}><CaretDownIcon /></Button>
    <Button type="button" size="icon-xs" variant="ghost-muted" aria-label="Close find" title="Close" onClick={close}><XIcon /></Button>
  </div>;
}
