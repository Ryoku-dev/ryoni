import { RobotIcon, FileIcon, FolderIcon, ChatTeardropTextIcon } from "@phosphor-icons/react";
import { useLayoutEffect, useRef, useSyncExternalStore, type DragEvent, type PointerEvent as ReactPointerEvent } from "react";
import type { ComposerMentionOption } from "../composer-mentions-api";
import "./context-drag.css";

export const contextIcons = { bot: RobotIcon, chat: ChatTeardropTextIcon, folder: FolderIcon, file: FileIcon };
const threshold = 6;

type Ghost = { item: ComposerMentionOption; x: number; y: number; accepted: boolean };
let ghost: Ghost | undefined;
let cancelDrag: (() => void) | undefined;
const watchers = new Set<() => void>();
function show(next?: Ghost) {
  ghost = next;
  for (const watcher of watchers) watcher();
}

/** Adds a reference to the composer on screen. */
export function addContext(item: ComposerMentionOption) {
  window.dispatchEvent(new CustomEvent("ryoni:add-context", { detail: item }));
}

export const contextDragging = () => "contextDrag" in document.documentElement.dataset;

/** The one drop look: the composer that takes the drop covers itself with what will happen. */
function markDrop(conversation: Element | null, label?: string) {
  const composer = conversation?.querySelector<HTMLElement>(".composer-group");
  if (!composer) return;
  if (label) composer.dataset.drop = label;
  else delete composer.dataset.drop;
}

/** Pointer dragging after T3 Code's sidebar drag, MIT. See licenses/t3code-MIT.txt. */
export function startContextDrag(event: ReactPointerEvent, item: ComposerMentionOption) {
  if (event.button !== 0 || event.pointerType === "touch" || event.ctrlKey || event.metaKey || event.shiftKey) return;
  cancelDrag?.();
  const start = { x: event.clientX, y: event.clientY };
  const controller = new AbortController();
  const { signal } = controller;
  let active = false, target: Element | null = null;
  let opener: HTMLElement | null = null, openTimer = 0;

  function finish() {
    if (!active && signal.aborted) return;
    controller.abort();
    cancelDrag = undefined;
    window.clearTimeout(openTimer);
    markDrop(target);
    if (active) {
      delete document.documentElement.dataset.contextDrag;
      show();
      // The click that follows this release belongs to the drag, not to the row or whatever is under the pointer.
      const swallow = (click: MouseEvent) => { click.preventDefault(); click.stopPropagation(); };
      window.addEventListener("click", swallow, { capture: true, once: true });
      const release = () => window.setTimeout(() => window.removeEventListener("click", swallow, true), 0);
      if (held) window.addEventListener("pointerup", release, { capture: true, once: true });
      else release();
    }
    active = false;
  }
  let held = true;

  function move(pointer: PointerEvent) {
    if (!pointer.buttons) { held = false; finish(); return; }
    if (!active) {
      if (Math.hypot(pointer.clientX - start.x, pointer.clientY - start.y) < threshold) return;
      active = true;
      document.documentElement.dataset.contextDrag = "";
      window.getSelection()?.removeAllRanges();
    }
    pointer.preventDefault();
    const under = document.elementFromPoint(pointer.clientX, pointer.clientY);
    const conversation = under?.closest<HTMLElement>("[data-context-drop]") ?? null;
    const own = item.kind === "chat" && conversation?.dataset.contextDrop === item.id;
    const next = own ? null : conversation;
    if (next !== target) { markDrop(target); target = next; }
    markDrop(target, `Add “${item.label}” to this chat`);
    // Resting on a view in the rail opens it, so a bot chat can reach a project chat.
    const hovered = under?.closest<HTMLElement>("[data-drag-open]") ?? null;
    if (hovered !== opener) {
      opener = hovered;
      window.clearTimeout(openTimer);
      if (opener) openTimer = window.setTimeout(() => opener?.click(), 600);
    }
    show({ item, x: pointer.clientX, y: pointer.clientY, accepted: !!target });
  }

  document.addEventListener("pointermove", move, { signal, capture: true });
  document.addEventListener("pointerup", () => {
    const drop = active && target;
    held = false;
    finish();
    if (drop) addContext(item);
  }, { signal, capture: true });
  document.addEventListener("pointercancel", finish, { signal, capture: true });
  document.addEventListener("dragstart", drag => drag.preventDefault(), { signal, capture: true });
  document.addEventListener("keydown", key => {
    if (key.key !== "Escape" || !active) return;
    key.preventDefault();
    key.stopPropagation();
    finish();
  }, { signal, capture: true });
  window.addEventListener("blur", finish, { signal });
  window.addEventListener("resize", finish, { signal });
  cancelDrag = finish;
}

export function ContextDragGhost() {
  const drag = useSyncExternalStore(watcher => { watchers.add(watcher); return () => watchers.delete(watcher); }, () => ghost);
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!drag || !box.current) return;
    const { width, height } = box.current.getBoundingClientRect();
    const x = Math.min(drag.x + 12, window.innerWidth - width - 6), y = Math.min(drag.y + 10, window.innerHeight - height - 6);
    box.current.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }, [drag]);
  if (!drag) return null;
  const Icon = contextIcons[drag.item.kind];
  return <div className="context-ghost" ref={box} data-accepted={drag.accepted || undefined} aria-hidden="true"><Icon size={14} /><span>{drag.item.label}</span></div>;
}

/** Adds what a drop or a paste carries as references, and returns the files that cannot be one here. */
function takeReferences(data: DataTransfer, references: (file: File) => boolean) {
  const rest: File[] = [];
  const local = !window.ryoni?.currentEnvironment();
  for (const item of data.items) {
    const file = item.kind === "file" ? item.getAsFile() : null;
    if (!file) continue;
    const folder = !!item.webkitGetAsEntry()?.isDirectory;
    const path = local && (folder || references(file)) ? window.ryoni?.filePath(file) : undefined;
    if (path) addContext({ kind: folder ? "folder" : "file", id: path, label: file.name, detail: path });
    else rest.push(file);
  }
  return rest;
}

/** Files copied in a file manager and pasted go in as a drop of them does. Returns the files left over, or nothing when the paste carries no file. */
export function pastedFiles(event: ClipboardEvent, references: (file: File) => boolean) {
  return event.clipboardData?.files.length ? takeReferences(event.clipboardData, references) : undefined;
}

/** Files and folders from outside the app. `files` gets what cannot be a reference here. */
export function fileDrop({ enabled, references, take }: {
  enabled: boolean; references: (file: File) => boolean; take: (files: File[], data: DataTransfer) => void;
}) {
  const carriesFiles = (data: DataTransfer) => data.types.some(type => type === "Files" || type === "text/uri-list");
  return {
    onDragOver(event: DragEvent<HTMLElement>) {
      if (!carriesFiles(event.dataTransfer)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = enabled ? "copy" : "none";
      if (enabled) markDrop(event.currentTarget, "Drop files or folders to add them");
    },
    onDragLeave(event: DragEvent<HTMLElement>) {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) markDrop(event.currentTarget);
    },
    onDrop(event: DragEvent<HTMLElement>) {
      markDrop(event.currentTarget);
      if (!carriesFiles(event.dataTransfer)) return;
      event.preventDefault();
      if (!enabled) return;
      const rest = takeReferences(event.dataTransfer, references);
      if (rest.length || !event.dataTransfer.files.length) take(rest, event.dataTransfer);
    },
  };
}
