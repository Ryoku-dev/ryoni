import { ArrowBendUpLeftIcon, ArrowClockwiseIcon, BrainIcon, PencilSimpleIcon, QuotesIcon, RobotIcon } from "@phosphor-icons/react";
import { Fragment, memo, type ReactNode } from "react";
import { ryoniChatLink, type RyoniChatLink } from "../chat-links-api";
import { formatTime } from "../model";
import { CopyControl, MessageCode } from "./chat/message-code";
import { MessageLink } from "./chat/message-link";
import { quoted } from "./chat-reading";
import { ReadReply } from "./read-aloud";
import { Button } from "../ui/button";
import "./chat-reading.css";

// Only explicit links and path:line references in prose, never text inside code or a quote.
const references = /((?<!\S)(?:(?:https?|ryoni):\/\/[^\s<>"']{1,2500}|[./\w-]{1,1024}\.[\w-]+(?::|#L)[1-9]\d{0,7})(?=[.,!?;:)]{0,3}(?:\s|$)))/gi;

const blockStart = /^(?:>(?: |$)| {0,3}(?:`{3,}|~{3,}))/m;
const quoteLine = /^>(?: |$)/;

// Keep prompts literal, including shell syntax and HTML. Only take quote markers outside code.
export const PromptText = memo(function PromptText({ text }: { text: string }) {
  if (!blockStart.test(text)) return <PromptLines text={text} />;
  const blocks: ReactNode[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length;) {
    const start = i;
    const fence = /^ {0,3}(`{3,}|~{3,})\s*([a-z0-9_+#.-]{0,30})(?:\s+.*)?$/i.exec(lines[i]);
    if (fence) {
      const end = new RegExp("^ {0,3}" + fence[1][0] + "{" + fence[1].length + ",}\\s*$");
      i++;
      while (i < lines.length && !end.test(lines[i])) i++;
      if (i < lines.length) {
        blocks.push(<MessageCode key={start} language={fence[2]} text={lines.slice(start + 1, i++).join("\n")} />);
      } else blocks.push(<p key={start}>{lines.slice(start).join("\n")}</p>);
    } else if (quoteLine.test(lines[i])) {
      while (i < lines.length && quoteLine.test(lines[i])) i++;
      blocks.push(<blockquote key={start} className="prompt-quote">{lines.slice(start, i).map(line => line.replace(quoteLine, "")).join("\n")}</blockquote>);
    } else {
      i++;
      while (i < lines.length && !blockStart.test(lines[i])) i++;
      const part = lines.slice(start, i).join("\n");
      if (part.trim()) blocks.push(<PromptLines key={start} text={part} />);
    }
  }
  return <div className="prompt-lines">{blocks}</div>;
});

function PromptLines({ text }: { text: string }) {
  return <p>{text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g).map((part, index) => {
    if (index % 2) return part.startsWith("`") ? <code key={index}>{part.slice(1, -1)}</code>
      : <strong key={index}>{part.slice(2, -2)}</strong>;
    return part.split(references).map((piece, at) => {
      if (at % 2 === 0) return piece;
      const link = piece.replace(/[.,!?;:)]{1,3}$/, "");
      return <Fragment key={at}><MessageLink href={link}>{link}</MessageLink>{piece.slice(link.length)}</Fragment>;
    });
  })}</p>;
}

type MessageAction = (text: string) => void;

function Remember({ remember, text }: { remember: MessageAction; text: string }) {
  return <Button type="button" size="icon-xs" variant="ghost-muted" title="Save to bot memory" aria-label="Save to bot memory"
    onClick={() => remember(text)}><BrainIcon /></Button>;
}

export function PromptActions({ at, text, reference, children, reuse, remember, edit }: {
  at: number; text: string; reference?: RyoniChatLink; children?: ReactNode; reuse?: MessageAction; remember?: MessageAction; edit?: MessageAction;
}) {
  return <div className="user-meta">
    {at > 0 && <time dateTime={new Date(at).toISOString()}>{formatTime(at)}</time>}
    {text && reuse && <Button type="button" size="icon-xs" variant="ghost-muted" aria-label="Reuse prompt" title="Add text to draft"
      onClick={() => reuse(text)}><ArrowBendUpLeftIcon /></Button>}
    {text && edit && <Button type="button" size="icon-xs" variant="ghost-muted" aria-label="Edit and resend" title="Edit and resend"
      onClick={() => edit(text)}><PencilSimpleIcon /></Button>}
    {text && <CopyControl value={text} label="Copy prompt" className="message-copy" />}
    {reference && <CopyControl value={ryoniChatLink(reference)} label="Copy prompt link" className="message-copy" link />}
    {text && remember && <Remember remember={remember} text={text} />}
    {children}
  </div>;
}

export function ReplyActions({ id, text, quote, remember, discuss, retry, children }: {
  id: string; text: string; quote: MessageAction; remember?: MessageAction; discuss?: MessageAction; retry?: () => void; children?: ReactNode;
}) {
  return <footer className="reply-meta">
    <CopyControl value={text} label="Copy reply" className="message-copy" />
    <Button type="button" size="icon-xs" variant="ghost-muted" aria-label="Quote reply" title={text.length > 4000 ? "Quote first 4,000 characters" : "Quote reply"}
      onClick={() => quote(quoted(text))}><QuotesIcon /></Button>
    {discuss && <Button type="button" size="icon-xs" variant="ghost-muted" aria-label="Discuss with a bot" title="Discuss with a bot or assign a task"
      onClick={() => discuss(text)}><RobotIcon /></Button>}
    {remember && <Remember remember={remember} text={text} />}
    {retry && <Button type="button" size="icon-xs" variant="ghost-muted" aria-label="Try again" title="Try again" onClick={retry}><ArrowClockwiseIcon /></Button>}
    <ReadReply id={id} text={text} />
    {children}
  </footer>;
}
