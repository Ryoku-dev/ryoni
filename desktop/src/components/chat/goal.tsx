import { PauseIcon as Pause, PlayIcon as Play, CrosshairIcon as Target, XIcon as X } from "@phosphor-icons/react";
import { useState, type Ref } from "react";
import type { OmpGoal } from "../../chat/chat-api";
import { Button } from "../../ui/button";
import { withoutTools } from "../../lib/tool-phrase";
import { retryPhrase } from "../live-turn-status";

/** What the goal is doing, in a few words. `asking` is a question or approval open in the chat. */
export function goalState(goal: OmpGoal, asking = false, now = Date.now()) {
  if (goal.status === "budget-limited") return "Budget reached";
  if (goal.waiting || asking) return "Waiting for you";
  if (goal.status === "paused") return "Paused";
  if (goal.retryAt && goal.retryAt > now) return retryPhrase(goal.retryAt, now);
  return goal.round ? `Working · round ${goal.round}` : "Working";
}

const words = (text: string) => text.toLowerCase().match(/[\p{L}\d]{4,}/gu) ?? [];
/** The model ends its turn with what it needs, so the row does not repeat the answer right above it. */
function repeats(reason: string, said = "") {
  const known = new Set(words(said)), own = words(reason);
  return !!own.length && own.filter(word => known.has(word)).length / own.length >= .6;
}

/** The goal of this chat, right above the message box for as long as there is one. */
export function GoalRow({ goal, said, asking, disabled, action }: {
  goal: OmpGoal; said?: string; asking: boolean; disabled: boolean; action: (action: "pause" | "resume" | "drop") => void;
}) {
  const [full, setFull] = useState(false);
  const active = goal.status === "active", state = goalState(goal, asking);
  const reason = goal.reason && withoutTools(goal.reason);
  return <section className="omp-goal-row" aria-label="Goal" data-waiting={goal.waiting || asking || undefined}>
    <Target size={14} aria-hidden="true" />
    <button type="button" className="omp-goal-text" aria-expanded={full} title={full ? "Show one line" : "Show the whole goal"} onClick={() => setFull(!full)}>{goal.objective}</button>
    <small role="status">{state}</small>
    {active && !!goal.retryAt && goal.retryAt > Date.now() && <Button type="button" size="xs" variant="ghost-muted" disabled={disabled} onClick={() => action("resume")}>Try now</Button>}
    {active ? <Button type="button" size="icon-xs" variant="ghost-muted" disabled={disabled} aria-label="Pause goal" title="Pause goal" onClick={() => action("pause")}><Pause /></Button>
      : <Button type="button" size="icon-xs" variant="ghost-muted" disabled={disabled} aria-label="Resume goal" title="Resume goal" onClick={() => action("resume")}><Play /></Button>}
    <Button type="button" size="icon-xs" variant="ghost-muted" disabled={disabled} aria-label="Clear goal" title="Clear goal" onClick={() => action("drop")}><X /></Button>
    {reason && (full || !goal.waiting || !repeats(reason, said)) && <p>{reason}</p>}
    {goal.tokenBudget !== undefined && (full || goal.status === "budget-limited") && <p>{goal.tokensUsed.toLocaleString()} of {goal.tokenBudget.toLocaleString()} tokens used</p>}
  </section>;
}

export function OmpGoalBar({ goal, busy, action, anchor }: {
  goal: OmpGoal;
  busy: boolean;
  action: (action: "pause" | "resume" | "drop" | "work") => void;
  anchor: Ref<HTMLElement>;
}) {
  const [full, setFull] = useState(false);
  const active = goal.status === "active", own = goal.round !== undefined;
  const status = own ? goalState(goal) : goal.status === "budget-limited" ? "Budget reached" : active ? "Active" : "Paused";
  return <section className="omp-detail-section" aria-label="Conversation goal" ref={anchor} tabIndex={-1}>
    <header className="omp-detail-heading">
      <Target size={14} aria-hidden="true" /><h3>Goal</h3>
      <small className="omp-detail-state" data-active={active || undefined}>{status}</small>
      <div className="omp-detail-actions">
        {active ? <Button size="icon-xs" variant="ghost-muted" aria-label="Pause goal" title="Pause goal" onClick={() => action("pause")}><Pause /></Button>
          : (own || goal.status === "paused") && <Button size="icon-xs" variant="ghost-muted" aria-label="Resume goal" title="Resume goal" onClick={() => action("resume")}><Play /></Button>}
        <Button size="icon-xs" variant="ghost-muted" aria-label="Clear goal" title="Clear goal" onClick={() => action("drop")}><X /></Button>
      </div>
    </header>
    <button className="omp-detail-objective" type="button" aria-expanded={full} onClick={() => setFull(!full)}>{goal.objective}</button>
    {goal.tokenBudget !== undefined && <p className="omp-detail-budget">
      <progress aria-label="Goal token budget used" value={Math.min(goal.tokensUsed, goal.tokenBudget)} max={goal.tokenBudget} />
      <span>{goal.tokensUsed.toLocaleString()} / {goal.tokenBudget.toLocaleString()} tokens</span>
    </p>}
    {active && !busy && !own && <Button size="xs" variant="ghost-muted" onClick={() => action("work")}><Play /> Continue goal</Button>}
  </section>;
}
