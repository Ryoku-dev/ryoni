import { baseKeymap } from "prosemirror-commands";
import { history, redo, undo } from "prosemirror-history";
import { keymap } from "prosemirror-keymap";
import { Fragment } from "prosemirror-model";
import { EditorState, TextSelection, type Transaction } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { useImperativeHandle, useLayoutEffect, useRef, useState, type AriaAttributes, type Ref } from "react";
import { readDraftMedia, writeDraftMedia } from "./composer-media-recovery";
import { videoUri } from "../chat-images-api";
import { VideoPath } from "./chat-images";
import { Button } from "../ui/button";
import { Overlay } from "../ui/overlay";
import { composerContent, composerImages, composerPosition, composerSchema, composerText, newLine, pasteRanges, linkSelection, wrapSelection, type ComposerSelection, type DraftImage } from "./composer-document";
import { foldsPaste, pasteSummary } from "../pasted-text";
import "prosemirror-view/style/prosemirror.css";
import "./chat-composer-input.css";

export type ImageInsertion = (images: DraftImage[]) => void;
export interface ComposerInputHandle {
  focus: () => void;
  setSelectionRange: (start: number, end: number) => void;
  captureImages: () => ImageInsertion;
  captureText: () => (text?: string) => boolean;
  removeImages: (identity: string, ids: readonly string[]) => void;
}

type Anchor = { from: number; to: number };
type Draft = { state: EditorState; anchors: Set<Anchor>; recoveryKey?: string };
const plugins = [history({ depth: 24 }), keymap({ "Mod-z": undo, "Shift-Mod-z": redo, "Mod-y": redo,
  "Shift-Enter": (state, dispatch) => { dispatch?.(newLine(state).scrollIntoView()); return true; },
}), keymap(baseKeymap)];

function fileSize(size: number) {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function imageSource(image: DraftImage) { return `data:${image.mimeType};base64,${image.data}`; }

function currentSelection(view: EditorView) {
  const selection = view.dom.ownerDocument.getSelection();
  if (!selection?.anchorNode || !selection.focusNode || !view.dom.contains(selection.anchorNode) || !view.dom.contains(selection.focusNode)) return view.state.selection;
  const doc = view.state.doc;
  const position = (node: Node, offset: number) => Math.min(doc.content.size - 1, Math.max(1, view.posAtDOM(node, offset)));
  return TextSelection.create(doc, position(selection.anchorNode, selection.anchorOffset), position(selection.focusNode, selection.focusOffset));
}

function changedText(current: string, next: string) {
  let start = 0;
  while (start < current.length && start < next.length && current[start] === next[start]) start++;
  let end = current.length, nextEnd = next.length;
  while (end > start && nextEnd > start && current[end - 1] === next[nextEnd - 1]) { end--; nextEnd--; }
  return { start, end, text: next.slice(start, nextEnd) };
}

export function ChatComposerInput({ ref, ...props }: {
  ref: Ref<ComposerInputHandle>; identity: string; recoveryKey?: string; value: string; label: string; placeholder: string; readOnly?: boolean;
  onChange: (text: string) => void; onImages?: (images: DraftImage[]) => void; onCaret: (offset: number) => void;
  onFocus: (offset: number) => void; onBlur: () => void; onPaste: (event: ClipboardEvent, selection: ComposerSelection) => boolean;
  onKeyDown: (event: KeyboardEvent) => void; aria?: AriaAttributes;
}) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const drafts = useRef(new Map<string, Draft>());
  const active = useRef<Draft | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const [preview, setPreview] = useState<{ image: DraftImage; draft: Draft }>();
  const [pasted, setPasted] = useState<{ text: string; at: () => number | undefined; draft: Draft }>();
  // Ctrl+Shift+V pastes as plain text, however long it is.
  const plain = useRef(false);

  /** Takes a chip out of the draft, or turns it back into the text it holds. */
  function unfold({ at, draft, text }: NonNullable<typeof pasted>, keep: boolean) {
    const position = at();
    const node = position === undefined ? null : draft.state.doc.nodeAt(position);
    if (active.current === draft && node?.type.name === "paste" && node.attrs.text === text) {
      apply(draft, draft.state.tr.replaceWith(position!, position! + node.nodeSize, keep ? composerContent(text) : Fragment.empty));
    }
    setPasted(undefined);
    editor.current?.focus();
  }

  function apply(draft: Draft, transaction: Transaction, updateText = true) {
    const previous = draft.state.doc;
    for (const anchor of draft.anchors) {
      const collapsed = anchor.from === anchor.to;
      const start = transaction.mapping.map(anchor.from, collapsed && !transaction.getMeta("composerImageInsertion") ? -1 : 1);
      anchor.to = collapsed ? start : Math.max(start, transaction.mapping.map(anchor.to, -1));
      anchor.from = start;
    }
    draft.state = draft.state.apply(transaction);
    const { doc, selection } = draft.state;
    const visible = active.current === draft;
    if (visible) {
      editor.current?.updateState(draft.state);
      latest.current.onCaret(composerText(doc, selection.head).length);
    }
    if (!transaction.docChanged) return;
    const before = composerImages(previous), after = composerImages(doc);
    const imagesChanged = before.length !== after.length || before.some((image, index) => image.id !== after[index]?.id);
    if (draft.recoveryKey && (before.length || after.length)) {
      const positions: { id: string; offset: number }[] = [];
      doc.firstChild?.forEach((node, offset) => {
        if (node.type.name === "attachment") positions.push({ id: node.attrs.image.id, offset: composerText(doc, offset + 1).length });
      });
      writeDraftMedia(draft.recoveryKey, positions, imagesChanged ? after : undefined);
    }
    if (!visible) return;
    if (imagesChanged) latest.current.onImages?.(after);
    const text = composerText(doc);
    if (updateText && text !== composerText(previous)) latest.current.onChange(text);
  }

  function remove(draft: Draft, ids: readonly string[], remember: boolean) {
    const transaction = draft.state.tr;
    draft.state.doc.firstChild?.forEach((node, offset) => {
      if (node.type.name !== "attachment" || !ids.includes(node.attrs.image.id)) return;
      const position = transaction.mapping.map(offset + 1);
      transaction.delete(position, position + node.nodeSize);
    });
    if (transaction.docChanged) apply(draft, transaction.setMeta("addToHistory", remember));
  }

  useImperativeHandle(ref, () => ({
    focus: () => editor.current?.focus(),
    setSelectionRange(start, end) {
      const view = editor.current;
      if (!view) return;
      const { doc, tr } = view.state;
      view.dispatch(tr.setSelection(TextSelection.create(doc, composerPosition(doc, start), composerPosition(doc, end))));
    },
    captureImages() {
      const draft = active.current;
      if (!draft) return () => undefined;
      const view = editor.current;
      if (view?.hasFocus()) {
        const selection = currentSelection(view);
        if (!selection.eq(draft.state.selection)) apply(draft, draft.state.tr.setSelection(selection));
      }
      const { from, to } = draft.state.selection;
      const anchor = { from, to };
      draft.anchors.add(anchor);
      return images => {
        if (!draft.anchors.delete(anchor) || !images.length) return;
        const { state } = draft;
        const focused = active.current === draft;
        const atCaret = focused && state.selection.from === anchor.from && state.selection.to === anchor.to;
        const nodes = Fragment.fromArray(images.map(image => composerSchema.nodes.attachment.create({ image })));
        const transaction = state.tr.replaceWith(anchor.from, focused ? anchor.to : anchor.from, nodes).setMeta("composerImageInsertion", true);
        if (atCaret) transaction.setSelection(TextSelection.create(transaction.doc, anchor.from + nodes.size)).scrollIntoView();
        apply(draft, transaction);
      };
    },
    captureText() {
      const draft = active.current;
      if (!draft) return () => false;
      const view = editor.current;
      if (view?.hasFocus()) {
        const selection = currentSelection(view);
        if (!selection.eq(draft.state.selection)) apply(draft, draft.state.tr.setSelection(selection));
      }
      const { from, to } = draft.state.selection;
      const anchor = { from, to };
      draft.anchors.add(anchor);
      return text => {
        if (!draft.anchors.delete(anchor) || active.current !== draft || latest.current.readOnly || !text?.trim()) return false;
        const { doc, selection, tr } = draft.state;
        const atCaret = selection.from === anchor.from && selection.to === anchor.to;
        const before = doc.resolve(anchor.from).nodeBefore;
        const after = doc.resolve(anchor.to).nodeAfter;
        const prefix = before?.isText && /\S$/.test(before.text ?? "") ? " " : "";
        const suffix = after?.isText && /^[\p{L}\p{N}]/u.test(after.text ?? "") ? " " : "";
        const nodes = composerContent(prefix + text.trim().replace(/\r\n?/g, "\n") + suffix);
        const transaction = tr.replaceWith(anchor.from, anchor.to, nodes);
        if (atCaret) transaction.setSelection(TextSelection.create(transaction.doc, anchor.from + nodes.size)).scrollIntoView();
        apply(draft, transaction);
        return true;
      };
    },
    removeImages(identity, ids) {
      const draft = drafts.current.get(identity);
      if (draft && ids.length) remove(draft, ids, false);
    },
  }), []);

  useLayoutEffect(() => {
    if (!host.current) return;
    const element = host.current;
    const view = new EditorView(element, {
      state: EditorState.create({ schema: composerSchema, plugins }),
      dispatchTransaction(transaction) { if (active.current) apply(active.current, transaction); },
      handleKeyDown(_view, event) {
        plain.current = (event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "v";
        latest.current.onKeyDown(event);
        return event.defaultPrevented;
      },
      handleTextInput(view, _from, _to, text) {
        const wrapped = wrapSelection(view.state, text);
        if (wrapped) view.dispatch(wrapped);
        return !!wrapped;
      },
      handlePaste(view, event) {
        const { doc, selection } = view.state;
        if (latest.current.onPaste(event, { start: composerText(doc, selection.from).length, end: composerText(doc, selection.to).length })) return true;
        const text = event.clipboardData?.getData("text/plain").replace(/\r\n?/g, "\n");
        const linked = !plain.current && text ? linkSelection(view.state, text) : undefined;
        if (linked) { view.dispatch(linked.scrollIntoView()); return true; }
        const fold = !plain.current && !!text && foldsPaste(text);
        plain.current = false;
        if (text) view.dispatch(view.state.tr.replaceWith(selection.from, selection.to, fold
          ? Fragment.from(composerSchema.nodes.paste.create({ text: text.replace(/^\n+|\n+$/g, "") })) : composerContent(text)).scrollIntoView());
        return true;
      },
      handleDrop(_view, event, _slice, moved) {
        const data = event.dataTransfer;
        return !moved && !!data && (!!data.files.length || !!videoUri(data.getData("text/uri-list") || data.getData("text/plain")));
      },
      handleDOMEvents: {
        focus(view) { latest.current.onFocus(composerText(view.state.doc, view.state.selection.head).length); return false; },
        blur() { latest.current.onBlur(); return false; },
      },
      clipboardTextSerializer(slice) { return slice.content.textBetween(0, slice.content.size, "\n", node => node.attrs.image?.name ?? node.attrs.text ?? "\n"); },
      nodeViews: {
        paste(node, _view, getPos) {
          const text = node.attrs.text as string, { first, size } = pasteSummary(text);
          const dom = document.createElement("span");
          dom.className = "composer-inline-image composer-inline-paste";
          dom.contentEditable = "false";
          const button = document.createElement("button");
          button.type = "button";
          button.className = "composer-inline-image-open";
          button.title = "Read or edit this paste";
          button.setAttribute("aria-label", `Pasted text, ${size}: ${first}`);
          button.innerHTML = '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 1.75h5l3 3v9.5H4z"/><path d="M9 1.75v3h3M6.25 8.25h3.5M6.25 10.75h3.5"/></svg>';
          const name = document.createElement("span");
          name.className = "composer-inline-image-name";
          name.textContent = first || "Pasted text";
          const amount = document.createElement("small");
          amount.textContent = size;
          button.append(name, amount);
          button.addEventListener("mousedown", event => event.preventDefault());
          button.addEventListener("click", () => { if (active.current) setPasted({ text, at: getPos, draft: active.current }); });
          const drop = document.createElement("button");
          drop.type = "button";
          drop.className = "composer-inline-image-remove";
          drop.setAttribute("aria-label", "Remove this paste");
          drop.title = "Remove";
          drop.textContent = "×";
          drop.addEventListener("mousedown", event => event.preventDefault());
          drop.addEventListener("click", () => { if (active.current && !latest.current.readOnly) unfold({ text, at: getPos, draft: active.current }, false); });
          dom.append(button, drop);
          return { dom, stopEvent: event => event.target === drop || event.target === button || button.contains(event.target as Node & HTMLElement) };
        },
        attachment(node) {
          const image = node.attrs.image as DraftImage;
          const dom = document.createElement("span");
          dom.className = "composer-inline-image";
          dom.contentEditable = "false";
          const button = document.createElement("button");
          button.type = "button";
          button.className = "composer-inline-image-open";
          button.setAttribute("aria-label", `Preview ${image.name}, ${fileSize(image.size)}${image.mediaLabel ? `, ${image.mediaLabel}` : ""}`);
          const icon = document.createElement("img");
          icon.src = imageSource(image);
          icon.alt = "";
          const name = document.createElement("span");
          name.className = "composer-inline-image-name";
          name.textContent = image.name;
          const size = document.createElement("small");
          size.textContent = (image.videoPath ? "Video · " : image.mediaLabel ? "Frames · " : "") + fileSize(image.size);
          button.append(icon, name, size);
          button.addEventListener("mousedown", event => event.preventDefault());
          button.addEventListener("click", () => { if (active.current) setPreview({ image, draft: active.current }); });
          const drop = document.createElement("button");
          drop.type = "button";
          drop.className = "composer-inline-image-remove";
          drop.setAttribute("aria-label", `Remove ${image.name}`);
          drop.title = "Remove";
          drop.textContent = "×";
          drop.addEventListener("mousedown", event => event.preventDefault());
          drop.addEventListener("click", () => { if (active.current && !latest.current.readOnly) remove(active.current, [image.id], true); });
          dom.append(button, drop);
          return { dom, stopEvent: event => event.target === drop || event.target === button || button.contains(event.target as Node & HTMLElement) };
        },
      },
    });
    editor.current = view;
    return () => { editor.current = null; active.current = null; view.destroy(); };
  }, []);

  useLayoutEffect(() => {
    const view = editor.current;
    if (!view) return;
    let draft = drafts.current.get(props.identity);
    if (!draft) {
      const doc = composerSchema.nodes.doc.create(null, composerSchema.nodes.paragraph.create(null, composerContent(props.value)));
      draft = { state: EditorState.create({ doc, plugins }), anchors: new Set(), recoveryKey: props.recoveryKey };
      drafts.current.set(props.identity, draft);
      if (draft.recoveryKey) {
        const transaction = draft.state.tr;
        for (const { image, offset } of readDraftMedia(draft.recoveryKey)) {
          transaction.insert(transaction.mapping.map(composerPosition(doc, offset)), composerSchema.nodes.attachment.create({ image }));
        }
        if (transaction.docChanged) draft.state = draft.state.apply(transaction.setMeta("addToHistory", false));
      }
    }
    const switched = active.current !== draft;
    active.current = draft;
    const { doc, tr } = draft.state;
    const current = composerText(doc);
    if (current !== props.value) {
      let { start, end, text } = changedText(current, props.value);
      // A change that lands inside a folded paste replaces the whole chip, so its text is read again.
      for (const [from, to] of pasteRanges(doc)) {
        if (Math.max(start, from) < Math.min(end, to) || (start === end && start > from && start < to)) { start = Math.min(start, from); end = Math.max(end, to); }
      }
      text = props.value.slice(start, props.value.length - (current.length - end));
      apply(draft, tr.replaceWith(composerPosition(doc, start), composerPosition(doc, end), composerContent(text)).setMeta("addToHistory", false), false);
    } else if (switched) view.updateState(draft.state);
    if (switched) props.onImages?.(composerImages(draft.state.doc));
  }, [props.identity, props.recoveryKey, props.value]);

  useLayoutEffect(() => {
    const aria = Object.fromEntries(Object.entries(props.aria ?? {}).filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)]));
    editor.current?.setProps({ editable: () => !props.readOnly, attributes: state => ({
      ...aria, role: "textbox", "aria-multiline": "true", "aria-label": props.label,
      "aria-readonly": String(!!props.readOnly), "data-placeholder": props.placeholder,
      "data-empty": String(!state.doc.firstChild?.childCount),
    }) });
  });

  return <div className="composer-inline-input" ref={host} data-slot="textarea-control">
    {preview && <Overlay open title={preview.image.name} close={() => setPreview(undefined)} footer={<>
      <small>{[fileSize(preview.image.size), preview.image.mediaLabel].filter(Boolean).join(" · ")}</small>
      {!props.readOnly && <Button variant="outline" size="sm" onClick={() => { remove(preview.draft, [preview.image.id], true); setPreview(undefined); editor.current?.focus(); }}>{preview.image.mediaLabel ? "Remove video" : "Remove image"}</Button>}
    </>}><img className="chat-image-expanded" src={imageSource(preview.image)} alt={preview.image.name} />
      {preview.image.videoPath && <VideoPath path={preview.image.videoPath} />}</Overlay>}
    {pasted && <Overlay open title="Pasted text" close={() => setPasted(undefined)} footer={<>
      <small>{pasteSummary(pasted.text).size} · {pasted.text.length.toLocaleString()} characters</small>
      {!props.readOnly && <Button variant="ghost" size="sm" onClick={() => unfold(pasted, false)}>Remove</Button>}
      {!props.readOnly && <Button variant="outline" size="sm" onClick={() => unfold(pasted, true)}>Edit as text</Button>}
    </>}><pre className="pasted-text-full" tabIndex={0}>{pasted.text}</pre></Overlay>}
  </div>;
}
