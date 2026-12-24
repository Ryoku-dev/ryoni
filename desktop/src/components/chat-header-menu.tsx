import {
  ArchiveIcon, ArrowsClockwiseIcon, ArrowsInLineVerticalIcon, BroomIcon, CaretDownIcon, ClockCounterClockwiseIcon, CopyIcon, ExportIcon, GitForkIcon, PencilSimpleIcon, TrashIcon,
} from "@phosphor-icons/react";
import { DropdownMenu as Menu } from "radix-ui";
import { ThreadCopySubmenu } from "./thread-copy-menu";
import "./thread-menu.css";

export type ChatHeaderAction = "/rename" | "/tree" | "/fork" | "/copy" | "/export" | "/clear" | "/restart" | "/compact";

export function ChatHeaderMenu({ title, chatId, ready, started, settled, busy, run, settle, remove, copy, own, removeBlocker, shorten }: {
  /** Ryoni's own harness can shorten what it remembers of a chat. */
  shorten?: boolean;
  title: string; chatId: string; ready: boolean; started: boolean; settled: boolean; busy: boolean; own: boolean; removeBlocker?: string;
  run: (action: ChatHeaderAction) => void; settle: () => void; remove: () => void;
  copy: (value: string, label: string) => void;
}) {
  return <Menu.Root modal={false}>
    <Menu.Trigger asChild><button type="button" className="chat-title" aria-label={`Actions for ${title}`}><h1>{title}</h1><CaretDownIcon size={11} /></button></Menu.Trigger>
    <Menu.Portal><Menu.Content align="start" sideOffset={5} collisionPadding={8} className="omp-thread-menu">
      <Menu.Item disabled={!ready} onSelect={() => requestAnimationFrame(() => run("/rename"))}><PencilSimpleIcon /> Rename</Menu.Item>
      <Menu.Item disabled={!ready} onSelect={() => requestAnimationFrame(() => run("/tree"))}><ClockCounterClockwiseIcon /> Conversation history</Menu.Item>
      <Menu.Item disabled={!ready || !started} onSelect={() => run("/fork")}><GitForkIcon /> Fork chat</Menu.Item>
      <Menu.Separator />
      <Menu.Item disabled={!started} onSelect={() => requestAnimationFrame(() => run("/copy"))}><CopyIcon /> Copy a reply…</Menu.Item>
      <ThreadCopySubmenu thread={{ kind: "omp", id: chatId }} copy={copy} />
      <Menu.Item disabled={!started} onSelect={() => run("/export")}><ExportIcon /> Export chat</Menu.Item>
      <Menu.Separator />
      <Menu.Item onSelect={() => run("/restart")}><ArrowsClockwiseIcon /> Reconnect</Menu.Item>
      {shorten && <Menu.Item disabled={!ready || !started || busy} onSelect={() => run("/compact")}><ArrowsInLineVerticalIcon /> Shorten this chat</Menu.Item>}
      <Menu.Item disabled={!ready || !started} onSelect={() => requestAnimationFrame(() => run("/clear"))}><BroomIcon /> Clear context…</Menu.Item>
      <Menu.Separator />
      <Menu.Item disabled={busy || settled} onSelect={settle}>{settled ? <><ArchiveIcon /> Settled</> : <><ArchiveIcon /> Settle chat</>}</Menu.Item>
      <Menu.Item data-destructive="" disabled={!!removeBlocker} onSelect={() => requestAnimationFrame(remove)}>
        <TrashIcon />{own ? "Delete chat" : "Remove chat"}{removeBlocker ? <em>{removeBlocker}</em> : "…"}
      </Menu.Item>
    </Menu.Content></Menu.Portal>
  </Menu.Root>;
}
