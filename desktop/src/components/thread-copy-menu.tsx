import {
  CheckIcon as Check, CaretRightIcon as ChevronRight, CopyIcon as Copy, HashIcon as Hash,
  LinkSimpleIcon as Link2, MarkdownLogoIcon,
} from "@phosphor-icons/react";
import { DropdownMenu as Menu } from "radix-ui";
import { useState } from "react";
import { ryoniChatLink, type RyoniChatLink } from "../chat-links-api";
import { Button } from "../ui/button";
import "./thread-menu.css";

type CopyThread = (value: string, label: string) => void;

function CopyItems({ thread, copy, markdown }: { thread: RyoniChatLink; copy: CopyThread; markdown?: () => string }) {
  return <>
    <Menu.Item onSelect={() => copy(thread.id, "Thread ID")}><Hash /> Thread ID</Menu.Item>
    <Menu.Item onSelect={() => copy(ryoniChatLink(thread), "Thread link")}><Link2 /> Thread link</Menu.Item>
    {markdown && <Menu.Item onSelect={() => copy(markdown(), "Conversation")}><MarkdownLogoIcon /> Conversation as Markdown</Menu.Item>}
  </>;
}

export function ThreadCopySubmenu({ thread, copy }: { thread: RyoniChatLink; copy: CopyThread }) {
  return <Menu.Sub>
    <Menu.SubTrigger><Copy /> Copy <ChevronRight className="omp-thread-menu-arrow" /></Menu.SubTrigger>
    <Menu.Portal><Menu.SubContent className="omp-thread-menu" sideOffset={4} alignOffset={-3} collisionPadding={8}>
      <CopyItems thread={thread} copy={copy} />
    </Menu.SubContent></Menu.Portal>
  </Menu.Sub>;
}

export function ThreadCopyMenu({ thread, copy, markdown }: { thread: RyoniChatLink; copy?: CopyThread; markdown?: () => string }) {
  const [copied, setCopied] = useState("");
  async function copyLocally(value: string, label: string) {
    const success = await window.ryoni?.copyText(value);
    setCopied(success ? `${label} copied.` : "Could not copy this thread reference.");
  }
  return <Menu.Root modal={false} onOpenChange={open => { if (open) setCopied(""); }}>
    <Menu.Trigger asChild><Button size="icon-sm" variant="ghost-muted" aria-label="Copy thread reference" title={copied || (markdown ? "Copy this conversation or a reference to it" : "Copy thread reference")}>
      {copied.endsWith("copied.") ? <Check /> : <Copy />}
    </Button></Menu.Trigger>
    <Menu.Portal><Menu.Content align="end" sideOffset={5} collisionPadding={8} className="omp-thread-menu">
      <CopyItems thread={thread} copy={copy ?? copyLocally} markdown={markdown} />
    </Menu.Content></Menu.Portal>
    <span className="sr-only" role="status">{copied}</span>
  </Menu.Root>;
}
