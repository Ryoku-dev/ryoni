import { CircleNotchIcon, HandPalmIcon, HourglassIcon } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import type { OmpLiveState } from "../chat/chat-api";
import type { OmpActivity } from "../chat/transcript-api";
import { formatTime } from "../model";
import { actionHost, actionPhrase, reportsAnAction, titleOnly, toolPhrase } from "../lib/tool-phrase";
import { Button } from "../ui/button";
import "./live-turn-status.css";

export function elapsed(seconds: number) {
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return `${Math.floor(seconds / 3600)}h ${Math.floor(seconds / 60) % 60}m`;
}

function activeRows(rows: readonly OmpActivity[]): OmpActivity[] {
  return rows.flatMap(row => {
    const children = activeRows(row.children ?? []);
    return row.state === "running" ? [row, ...children] : children;
  });
}

/** A tool's own target (file, command, query) after its phrase, kept to one short line. */
function withTarget(phrase: string, tool: OmpActivity) {
  const target = titleOnly.has(tool.name) ? "" : tool.summary?.replace(/\s+/g, " ").trim() ?? "";
  return target ? `${phrase} · ${target.length > 60 ? `${target.slice(0, 59)}…` : target}` : phrase;
}

/** What the turn is doing right now, in one short line. */
export function describe(output: OmpLiveState, quiet: number) {
  const rows = activeRows(output.streamActivity ?? []);
  const agents = rows.filter(row => row.kind === "subagent");
  if (agents.length) return `${agents.length} ${agents.length === 1 ? "subagent" : "subagents"} running`;
  const tool = rows.filter(row => row.kind === "tool").at(-1);
  if (tool) {
    // A step names its own action, so the line says what is happening now, not just which tool.
    const action = reportsAnAction(tool.name, tool.visual) ? actionPhrase(tool.summary, true) : "";
    if (!action) return withTarget(toolPhrase(tool.name, tool.visual, true, tool.summary), tool);
    const label = action.charAt(0).toUpperCase() + action.slice(1);
    return actionHost(tool.summary) ? label : `${label} in the ${tool.visual === "computer" ? "desktop" : "browser"}`;
  }
  // Text being written beats a reasoning row still marked running. The stream keeps earlier steps'
  // text, so only the engine's writing flag says text is arriving now.
  if (output.writing && quiet < 5) return "Writing";
  if (rows.some(row => row.kind === "reasoning")) return "Thinking";
  if (quiet >= 15) return "Waiting for the next update";
  if (output.status) return output.status;
  if (!output.stream && !output.streamThinking && !output.streamActivity?.length) return "Waiting for model output";
  return "Waiting for the model";
}

/** A pause does not count down: a time for a long wait, a word for a short one. */
export const retryPhrase = (at: number, now: number) => at - now < 60_000 ? "Trying again soon" : `Trying again at ${formatTime(at)}`;

/** `retryAt` is when a chat that waits for its model goes on by itself. Nothing works until then, so no clock runs. */
export function LiveTurnStatus({ output, waiting, retryAt = output.retryAt, tryNow }: { output: OmpLiveState; waiting?: "approval" | "input"; retryAt?: number; tryNow?: () => void }) {
  const [firstSeen] = useState(Date.now);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const startedAt = output.startedAt ?? firstSeen;
  const quiet = Math.max(0, Math.floor((now - (output.updatedAt ?? startedAt)) / 1000));
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  const label = waiting === "approval" ? "Waiting for approval" : waiting === "input" ? "Waiting for your input" : "Working";
  const detail = waiting ? "" : describe(output, quiet);
  if (!waiting && retryAt && retryAt > now) return <div className="live-turn-status" data-held>
    <HourglassIcon size={14} aria-hidden="true" />
    <div role="status" aria-live="polite" className="live-turn-copy">{`Waiting for the model. ${retryPhrase(retryAt, now)}`}</div>
    {tryNow && <Button type="button" size="xs" variant="ghost-muted" onClick={tryNow}>Try now</Button>}
  </div>;
  const Icon = waiting ? HandPalmIcon : CircleNotchIcon;
  return <div className="live-turn-status" data-waiting={!!waiting || undefined}>
    <Icon size={14} aria-hidden="true" />
    <div role="status" aria-live="polite" className="live-turn-copy">
      <strong className={waiting ? undefined : "text-live"}>{label}{!waiting && <span aria-hidden="true"> for {elapsed(seconds)}</span>}</strong>
      {detail && <span>{detail}</span>}
    </div>
    <div className="live-turn-times">
      {quiet >= 15 && !waiting && <span className="live-turn-idle">No new output for {elapsed(quiet)}</span>}
      {waiting && <span className="live-turn-clock" aria-label={`Elapsed time ${elapsed(seconds)}`}>{elapsed(seconds)}</span>}
    </div>
  </div>;
}
