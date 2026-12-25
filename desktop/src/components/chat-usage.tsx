import { Popover } from "@base-ui/react/popover";
import { CoinsIcon as Coins } from "@phosphor-icons/react";
import type { ChatUsage } from "../usage-api";
import "./chat-usage.css";

const tokens = new Intl.NumberFormat();

function price(value: number) {
  if (value > 0 && value < .0001) return "<$0.0001";
  return new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", maximumFractionDigits: value < .01 ? 4 : 2 }).format(value);
}

export function ChatUsageBadge({ usage }: { usage?: ChatUsage }) {
  const totals = usage?.totals;
  const amount = totals ? price(totals.cost) : "—";
  // A free chat has no cost to show, so the chip keeps the coin and drops "$0.00".
  const free = !!totals && totals.cost === 0;
  const current = usage?.contextTokens === undefined ? "Unavailable" : `${tokens.format(usage.contextTokens)}${usage.contextLimit ? ` / ${tokens.format(usage.contextLimit)}` : ""}`;
  // How full the model's context is, always in view: a long coding chat should not reach its limit by surprise.
  const used = usage?.contextTokens !== undefined && usage.contextLimit ? Math.min(100, Math.round(usage.contextTokens / usage.contextLimit * 100)) : undefined;
  const label = [totals && !free ? `Recorded cost ${amount}` : "", used === undefined ? "" : `Context ${used}% used`].filter(Boolean).join(". ");
  // Hover still previews it, but a chip that reads as a button must also answer a click or Enter.
  return <Popover.Root>
    <Popover.Trigger openOnHover className="chat-usage-badge" aria-label={label ? `Conversation usage. ${label}` : "Conversation usage"}>
      <Coins size={13} />{free ? null : <span>{amount}</span>}
      {used !== undefined && <><i className="chat-usage-ring" data-level={used >= 90 ? "full" : used >= 75 ? "high" : undefined}
        style={{ "--used": `${used}%` } as React.CSSProperties} aria-hidden="true" /><span>{used}%</span></>}
    </Popover.Trigger>
    <Popover.Portal><Popover.Positioner className="chat-usage-positioner" side="bottom" align="start" sideOffset={6} collisionPadding={10}>
      <Popover.Popup className="chat-usage-popover" aria-label="Conversation usage">
        <strong>Conversation usage</strong>
        <dl>
          <div><dt>Recorded cost</dt><dd>{totals ? amount : "Unavailable"}</dd></div>
          <div><dt>Context tokens</dt><dd>{current}{used === undefined ? "" : ` (${used}%)`}</dd></div>
          <div><dt>Before last compaction</dt><dd>{usage?.beforeCompaction === undefined ? "—" : tokens.format(usage.beforeCompaction)}</dd></div>
          <div className="chat-usage-total"><dt>Total tokens</dt><dd>{totals ? tokens.format(totals.tokens) : "Unavailable"}</dd></div>
          {totals && <>
            <div><dt>Input / output</dt><dd>{tokens.format(totals.input)} / {tokens.format(totals.output)}</dd></div>
            <div><dt>Cache read / write</dt><dd>{tokens.format(totals.cacheRead)} / {tokens.format(totals.cacheWrite)}</dd></div>
          </>}
        </dl>
      </Popover.Popup>
    </Popover.Positioner></Popover.Portal>
  </Popover.Root>;
}
