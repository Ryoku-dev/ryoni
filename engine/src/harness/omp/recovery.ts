import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { engineHome } from "../../paths";

export interface InterruptedChat {
  goalId?: string;
  agents: string[];
  attempts: number;
  /** A plain turn was running. */
  turn?: boolean;
}
const journal = join(engineHome, "omp-active.json");
const overlay = join(engineHome, "omp-rpc.yml");
const active = new Map<string, InterruptedChat>();
const agentName = /^[\w.-]{1,180}$/;
let configured = false;
let shuttingDown = false;

/** Settings every Ryoni chat adds to OMP's own. Reading another chat asks through Ryoni, which knows what the owner shared, so OMP need not ask first. */
export function continuationConfig() {
  if (!configured) {
    mkdirSync(engineHome, { recursive: true, mode: 0o700 });
    writeFileSync(overlay + ".tmp", "goal:\n  continuationModes: [rpc]\ntools:\n  approval:\n    ryoni_inspect_conversation: allow\n", { mode: 0o600 });
    renameSync(overlay + ".tmp", overlay);
    configured = true;
  }
  return "--config=" + overlay;
}

function persist() {
  try {
    writeFileSync(journal + ".tmp", JSON.stringify(Object.fromEntries(active)), { mode: 0o600 });
    renameSync(journal + ".tmp", journal);
  } catch { console.warn("Ryoni could not save interrupted chat status."); }
}

// Record just ownership and live work. OMP owns the transcript, prompts, credentials and goal budget.
export function checkpoint(id: string, goalId: string | undefined, running: Iterable<string>, turn = false) {
  if (shuttingDown) return;
  const agents = Array.from(running).filter(name => agentName.test(name));
  const previous = active.get(id);
  if (!goalId && !agents.length && !turn) {
    if (!active.delete(id)) return;
  } else {
    if (goalId === previous?.goalId && previous?.agents.join(",") === agents.join(",") && turn === !!previous?.turn) return;
    active.set(id, { goalId, agents, attempts: previous?.attempts ?? 0, ...(turn && { turn }) });
  }
  persist();
}

export function stopCheckpoints() { shuttingDown = true; }

export function interruptedChats() {
  try {
    const data = JSON.parse(readFileSync(journal, "utf8")) as Record<string, InterruptedChat>;
    for (const [id, row] of Object.entries(data)) {
      if (!/^[a-z0-9-]{6,90}$/i.test(id) || !Array.isArray(row?.agents) || !Number.isInteger(row.attempts) || row.attempts >= 3) continue;
      const agents = row.agents.filter(name => typeof name === "string" && agentName.test(name));
      if (agents.length || typeof row.goalId === "string" || row.turn === true) active.set(id, { ...row, agents, attempts: row.attempts + 1 });
    }
    persist();
  } catch { /* A new profile has no interrupted work. */ }
  return [...active.entries()];
}

/** A plain turn is not started again by itself: a command could run twice. The chat says it was cut short. */
export const onlyTurn = (record: InterruptedChat) => !!record.turn && !record.goalId && !record.agents.length;

export function recoveryAction(record: InterruptedChat, goal: { id?: string; status: string } | undefined, busy: boolean) {
  if (busy) return;
  if (record.goalId) return goal?.id === record.goalId && goal.status === "paused" ? "resume" : undefined;
  if (!goal && record.agents.length) return "revive";
}

export function revivalContext(agents: string[]) {
  return "For the first turn after this restart only. Ryoni restarted during these OMP subagent runs: " + agents.map(id => "agent://" + id).join(", ") +
    ". Check their saved work and pending results first. For each unfinished assignment, use write to its agent:// address to revive it in place and continue from its checkpoint. Respect prior approvals and the current goal budget. Do not repeat completed changes or restart cancelled work.";
}
