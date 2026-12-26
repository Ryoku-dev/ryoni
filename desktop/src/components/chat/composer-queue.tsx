import { ArrowBendUpRightIcon, LightningIcon, CaretDownIcon, CheckIcon, PencilSimpleIcon, QueueIcon, XIcon } from "@phosphor-icons/react";
import { DropdownMenu as Menu } from "radix-ui";
import type { OmpChatDetail } from "../../chat/chat-api";
import { Tooltip } from "../../ui/tooltip";
import { Button } from "../../ui/button";
import "../thread-menu.css";
import "./composer-queue.css";

export type OmpQueueMode = "follow_up" | "steer";
type QueuedMessage = NonNullable<OmpChatDetail["queuedMessages"]>[number];

const modes = {
  follow_up: { label: "Queue", detail: "Send after this turn", Icon: QueueIcon },
  steer: { label: "Steer", detail: "Guide the current turn after its next tool call", Icon: ArrowBendUpRightIcon },
};

export function OmpQueueSend({ mode, change, send, force, canSend, pending, later }: {
  mode: OmpQueueMode; change: (mode: OmpQueueMode) => void; send: () => void; force: () => void; canSend: boolean; pending: boolean;
  /** The draft holds pictures or mentions, which cannot go mid-reply: it is sent when the reply ends. */
  later?: boolean;
}) {
  const { label, Icon } = later ? { label: "After reply", Icon: QueueIcon } : modes[mode];
  return <div className="omp-queue-send" role="group" aria-label="Send while a reply is running">
    <Button type="button" size="sm" variant="secondary" disabled={pending || !canSend} onClick={send}><Icon />{label}</Button>
    <Menu.Root modal={false}>
      <Menu.Trigger asChild><Button type="button" size="icon-sm" variant="secondary" disabled={pending} aria-label="Message timing"><CaretDownIcon /></Button></Menu.Trigger>
      <Menu.Portal><Menu.Content side="top" align="end" sideOffset={7} collisionPadding={8} className="omp-thread-menu omp-queue-menu">
        <Menu.RadioGroup value={mode} onValueChange={value => change(value as OmpQueueMode)}>
          {Object.entries(modes).map(([value, option]) => <Menu.RadioItem key={value} value={value}>
            <option.Icon />
            <span><strong>{option.label}</strong><small>{option.detail}</small></span>
            <kbd>{value === mode ? "Enter" : "Alt+Enter"}</kbd>
            <Menu.ItemIndicator><CheckIcon /></Menu.ItemIndicator>
          </Menu.RadioItem>)}
        </Menu.RadioGroup>
        <Menu.Separator />
        <Menu.Item className="omp-force-steer-menu" disabled={!canSend || later} onSelect={force}>
          <LightningIcon /><span><strong>Force steer</strong><small>Interrupt the reply and send this message now</small></span>
        </Menu.Item>
      </Menu.Content></Menu.Portal>
    </Menu.Root>
  </div>;
}

export function OmpQueueList({ messages, pending, remove, edit, force }: {
  messages: QueuedMessage[]; pending: boolean; remove: (text: string, type: QueuedMessage["type"]) => void; force?: () => void;
  /** Takes the message out of the queue and back into the composer. */
  edit: (text: string, type: QueuedMessage["type"]) => void;
}) {
  return <div className="omp-queue-panel">
    {force && <header><span>Pending messages</span><Button size="xs" type="button" variant="ghost-muted" disabled={pending}
      aria-label="Force steer queued messages" title="Interrupt the reply and deliver pending messages" onClick={force}><LightningIcon />Force steer</Button></header>}
    <ul className="omp-queue-list" aria-label="Queued messages">
    {messages.map(({ text, type }, index) => {
      const steering = type === "steering";
      return <li key={`${type}-${index}`}>
        <span className="omp-queue-kind">{steering ? <ArrowBendUpRightIcon /> : <QueueIcon />}{steering ? "Steering" : "Next turn"}</span>
        <Tooltip label={text} target={<span className="omp-queue-text">{text}</span>} />
        <span className="omp-queue-actions">
          <Button size="icon-xs" type="button" variant="ghost-muted" disabled={pending} aria-label={`Edit queued message ${index + 1}`} title="Edit"
            onClick={() => edit(text, type)}><PencilSimpleIcon /></Button>
          <Button size="icon-xs" type="button" variant="ghost-muted" disabled={pending} aria-label={`Remove queued message ${index + 1}`}
            onClick={() => remove(text, type)}><XIcon /></Button>
        </span>
      </li>;
    })}
    </ul>
  </div>;
}
