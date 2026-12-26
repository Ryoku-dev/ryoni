import { Popover } from "@base-ui/react/popover";
import { ListChecksIcon } from "@phosphor-icons/react";
import { Button } from "../../ui/button";
import { HarnessMark } from "../../ui/harness-mark";
import { missingThere, runningIn } from "../../harness/harness-labels";
import type { HarnessId } from "../../harness/harness-api";
import "./chat-kinds.css";

/** A chat on another agent says so, once, quietly. The popover says what is missing there. */
export function AgentLabel({ harness }: { harness: HarnessId }) {
  const label = runningIn(harness);
  if (!label) return null;
  return <Popover.Root>
    <Popover.Trigger className="agent-label" aria-label={`${label}. What is different here`}>
      <HarnessMark harness={harness} size={12} /><span>{label}</span>
    </Popover.Trigger>
    <Popover.Portal><Popover.Positioner className="agent-label-positioner" side="bottom" align="start" sideOffset={6} collisionPadding={10}>
      <Popover.Popup className="agent-label-popover" aria-label={label}>
        <strong>{label}</strong>
        <p>{missingThere(harness)}</p>
      </Popover.Popup>
    </Popover.Positioner></Popover.Portal>
  </Popover.Root>;
}

export function PlanToggle({ on, change, disabled }: { on: boolean; change: (on: boolean) => void; disabled?: boolean }) {
  return <Button type="button" size="xs" variant={on ? "secondary" : "ghost-muted"} className="plan-toggle" aria-label="Plan first" aria-pressed={on} disabled={disabled}
    title="Plan first: Ryoni reads and plans, and changes nothing until you press Start building" onClick={() => change(!on)}>
    <ListChecksIcon /><span>Plan first</span>
  </Button>;
}

export function PlanBanner({ start, busy }: { start: () => void; busy: boolean }) {
  return <div className="omp-plan-banner" role="status">
    <ListChecksIcon aria-hidden="true" />
    <span><strong>Plan first.</strong> Ryoni reads and plans. It cannot change files, and it asks before any command.</span>
    <Button size="compact" disabled={busy} onClick={start}>Start building</Button>
  </div>;
}
