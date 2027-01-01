import { BrainIcon, CaretDownIcon, CaretUpIcon, ChatsCircleIcon, ChatTeardropTextIcon, QuotesIcon, RobotIcon, XIcon } from "@phosphor-icons/react";
import { createContext, lazy, Suspense, useEffect, useEffectEvent, useRef, useState, useSyncExternalStore, type RefObject } from "react";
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

type AnswerSelectionState = { text: string; x: number; y: number } | undefined;

/**
 * The card's state sits at module scope with its listeners, because one view can have two cards
 * mounted at once — a chat view that mounts the newer one without unmounting the older. The
 * listeners above keep only the newest effect's handlers, so a per-instance state would leave the
 * other card painted for a selection that is long gone and could never be dismissed. Every mounted
 * card reads this one value instead, so a press, a copy or Escape takes all of them away.
 *
 * A card can also outlive its own React tree: a view that is re-rendered or replaced leaves the
 * element in the document, where nothing ever updates it again — the owner measures one stale card
 * per selection, all of them painted. So the state hides every stray card in the document as it
 * changes; the cards that are still rendered put themselves back when they render, and a cleared
 * selection leaves none showing.
 */
let answerSelection: AnswerSelectionState;
const answerSelectionSubscribers = new Set<() => void>();
function hideStrayAnswerSelection(keep: Element | null) {
  for (const node of document.querySelectorAll(".answer-selection")) if (node !== keep) (node as HTMLElement).hidden = true;
}
function setAnswerSelection(next: AnswerSelectionState) {
  if (next?.text === answerSelection?.text && next?.x === answerSelection?.x && next?.y === answerSelection?.y) return;
  answerSelection = next;
  hideStrayAnswerSelection(null);
  for (const notify of answerSelectionSubscribers) notify();
}
const subscribeAnswerSelection = (notify: () => void) => { answerSelectionSubscribers.add(notify); return () => { answerSelectionSubscribers.delete(notify); }; };
const readAnswerSelection = () => answerSelection;

// One listener per target/type is enough: a superseded effect must replace its predecessor,
// or a remounting chat view accumulates listeners that each pin their render scope.
const answerSelectionListeners = new WeakMap<EventTarget, Map<string, EventListenerOrEventListenerObject>>();
function addAnswerSelectionListener(target: EventTarget, type: string, handler: EventListener, options: boolean | AddEventListenerOptions) {
  const capture = typeof options === "boolean" ? options : options.capture === true;
  const key = `${type}:${capture ? 1 : 0}`;
  const listeners = answerSelectionListeners.get(target) ?? new Map<string, EventListenerOrEventListenerObject>();
  answerSelectionListeners.set(target, listeners);
  const previous = listeners.get(key);
  if (previous) target.removeEventListener(type, previous, capture);
  listeners.set(key, handler);
  target.addEventListener(type, handler, options);
}
function removeAnswerSelectionListener(target: EventTarget, type: string, handler: EventListener, options: boolean | AddEventListenerOptions) {
  const capture = typeof options === "boolean" ? options : options.capture === true;
  const key = `${type}:${capture ? 1 : 0}`;
  const listeners = answerSelectionListeners.get(target);
  if (listeners?.get(key) !== handler) return;
  target.removeEventListener(type, handler, capture);
  listeners.delete(key);
}

/**
 * Lives at module scope on purpose: the effect below is a render-scope closure in the
 * chat view, and a listener closure created inside it would pin that render's whole
 * props scope (including threads/messages) for as long as the listener lives.
 */
function attachAnswerSelection(scroll: RefObject<HTMLElement | null>, setSelected: (next: AnswerSelectionState) => void) {
  // The card belongs to a selection the owner is still working with. A press anywhere else takes it
  // away at once, and only a press that could have drawn a selection offers it again — a drag, or the
  // repeat press of a double or triple click. A selection event is not enough on its own: a click on
  // a control leaves the document selection alive, and the view can re-apply one mid-press, so
  // re-reading on every release or on every selection change pinned the card to a selection the owner
  // had already left behind. Copying, Escape and leaving the window end the request as well.
  let press: { x: number; y: number; drawn: boolean } | undefined;
  let last: { at: number; x: number; y: number } | undefined;
  // A selection change is delivered a frame late, so the app re-applying the selection under a press
  // arrives after that press has ended. Those late changes are ignored for a moment after a press
  // that drew nothing; the press that did draw re-reads the selection itself.
  let quiet = 0;
  function read() {
    if (press || performance.now() < quiet) { setSelected(undefined); return; }
    const selection = document.getSelection(), pane = scroll.current;
    const range = selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : undefined;
    const inside = (node: Node) => (node instanceof Element ? node : node.parentElement)?.closest(".omp-native-response");
    const text = selection?.toString().trim();
    if (!range || !pane || !text || !pane.contains(range.commonAncestorContainer) || !inside(range.startContainer) || !inside(range.endContainer)) { setSelected(undefined); return; }
    const box = range.getBoundingClientRect(), frame = pane.getBoundingClientRect();
    if (box.bottom < frame.top || box.top > frame.bottom) { setSelected(undefined); return; }
    const above = box.top - frame.top > 44;
    const margin = Math.min(frame.width / 2, 160);
    setSelected({ text, x: Math.max(margin, Math.min(frame.width - margin, box.left + box.width / 2 - frame.left)),
      y: above ? box.top - frame.top - 38 : Math.min(frame.height - 40, box.bottom - frame.top + 8) });
  }
  /**
   * Only this press can be the one that drew something: a plain click cannot, however the selection
   * moves under it. The second and third presses of a double or triple click take a word or a line,
   * and they are counted here rather than read from `detail`, which a synthetic press does not set.
   */
  const down = (event: PointerEvent) => {
    if ((event.target as Element).closest?.(".answer-selection")) return;
    const repeat = !!last && event.timeStamp - last.at < 500 && Math.abs(event.clientX - last.x) + Math.abs(event.clientY - last.y) < 5;
    last = { at: event.timeStamp, x: event.clientX, y: event.clientY };
    press = { x: event.clientX, y: event.clientY, drawn: repeat };
    setSelected(undefined);
  };
  const move = (event: PointerEvent) => {
    if (press && !press.drawn && Math.abs(event.clientX - press.x) + Math.abs(event.clientY - press.y) > 4) press.drawn = true;
  };
  const up = () => {
    const drawn = press?.drawn === true;
    press = undefined;
    quiet = drawn ? 0 : performance.now() + 250;
    if (drawn) window.setTimeout(read, 0);
  };
  const away = () => { press = undefined; quiet = performance.now() + 250; setSelected(undefined); };
  const key = (event: KeyboardEvent) => { if (event.key === "Escape") away(); };
  const pane = scroll.current;
  addAnswerSelectionListener(document, "selectionchange", read, false);
  addAnswerSelectionListener(document, "pointerdown", down as EventListener, true);
  addAnswerSelectionListener(document, "pointermove", move as EventListener, true);
  addAnswerSelectionListener(document, "pointerup", up as EventListener, true);
  addAnswerSelectionListener(document, "pointercancel", up as EventListener, true);
  addAnswerSelectionListener(document, "copy", away as EventListener, true);
  addAnswerSelectionListener(document, "cut", away as EventListener, true);
  addAnswerSelectionListener(document, "keydown", key as EventListener, true);
  addAnswerSelectionListener(window, "blur", away, false);
  addAnswerSelectionListener(window, "resize", read, false);
  if (pane) addAnswerSelectionListener(pane, "scroll", read, { passive: true });
  return () => {
    removeAnswerSelectionListener(document, "selectionchange", read, false);
    removeAnswerSelectionListener(document, "pointerdown", down as EventListener, true);
    removeAnswerSelectionListener(document, "pointermove", move as EventListener, true);
    removeAnswerSelectionListener(document, "pointerup", up as EventListener, true);
    removeAnswerSelectionListener(document, "pointercancel", up as EventListener, true);
    removeAnswerSelectionListener(document, "copy", away as EventListener, true);
    removeAnswerSelectionListener(document, "cut", away as EventListener, true);
    removeAnswerSelectionListener(document, "keydown", key as EventListener, true);
    removeAnswerSelectionListener(window, "blur", away, false);
    removeAnswerSelectionListener(window, "resize", read, false);
    if (pane) removeAnswerSelectionListener(pane, "scroll", read, { passive: true });
  };
}

/** Keeps the listeners in a child whose own scope holds only the pane ref and the setter. */
function AnswerSelectionListeners({ scroll, setSelected }: { scroll: RefObject<HTMLElement | null>; setSelected: (next: AnswerSelectionState) => void }) {
  const target = useRef(scroll);
  target.current = scroll;
  const setter = useRef(setSelected);
  setter.current = setSelected;
  useEffect(() => attachAnswerSelection(
    { get current() { return target.current.current; } } as RefObject<HTMLElement | null>,
    value => setter.current(value)
  ), []);
  return null;
}

/** Offers to quote the selected part of an answer. Sits in the same positioned box as the scrolling transcript. */
export function AnswerSelection({ scroll, quote, ask, remember, discuss, helperSettings }: { helperSettings: () => void; scroll: RefObject<HTMLElement | null>; quote: (text: string) => void; ask?: (text: string) => void; remember?: (text: string) => void; discuss?: (text: string) => void }) {
  const [oni, setOni] = useState("");
  const [local] = useState(() => !window.ryoni?.currentEnvironment());
  // One value for every mounted card: see the note beside the store above.
  const selected = useSyncExternalStore(subscribeAnswerSelection, readAnswerSelection, readAnswerSelection);
  const setSelected = setAnswerSelection;
  const listeners = <AnswerSelectionListeners scroll={scroll} setSelected={setSelected} />;
  const card = useRef<HTMLDivElement | null>(null);
  // A card left behind by a view that no longer renders cannot be reached through React, so the
  // state hides it; this puts the card that is really being rendered back on screen.
  useEffect(() => {
    const node = card.current;
    if (!node) return;
    node.hidden = false;
    hideStrayAnswerSelection(node);
  }, [selected]);
  if (oni) return <>{listeners}<Suspense fallback={null}>
    <OniQuestion text={oni} close={() => setOni("")} settings={helperSettings} insert={quote} />
  </Suspense></>;
  if (!selected) return listeners;
  const run = (action: (text: string) => void, raw = false) => {
    document.getSelection()?.removeAllRanges();
    setSelected(undefined);
    action(raw ? selected.text : quoted(selected.text));
  };
  return <>{listeners}<div ref={card} className="answer-selection" role="toolbar" aria-label="Selected text" style={{ left: selected.x, top: selected.y }}
    onMouseDown={event => event.preventDefault()}>
    <Button type="button" size="xs" variant="ghost-muted" onClick={() => run(quote)}><QuotesIcon /> {selected.text.length > quoteLimit ? "Quote first 4,000" : "Quote"}</Button>
    {local && <Button type="button" size="xs" variant="ghost-muted" aria-label="Ask Oni about selection" title="Ask Oni about this selection"
      onClick={() => run(setOni, true)}><ChatTeardropTextIcon /> Oni</Button>}
    {remember && <Button type="button" size="xs" variant="ghost-muted" onClick={() => run(remember, true)}><BrainIcon /> Remember</Button>}
    {discuss && <Button type="button" size="icon-xs" variant="ghost-muted" title="Discuss with a bot or assign a task" aria-label="Discuss with a bot" onClick={() => run(discuss, true)}><RobotIcon /></Button>}
    {ask && <Button type="button" size="xs" variant="ghost-muted" onClick={() => run(ask)}><ChatsCircleIcon /> Ask in side chat</Button>}
  </div></>;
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