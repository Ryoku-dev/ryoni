import { controllerBotId, newThread, type Workspace } from "../../desktop/src/model";
import type { TeamGoal, TeamRequest, TeamTurn } from "../../desktop/src/team-api";
import type { OmpActivity } from "../../desktop/src/chat/transcript-api";
import type { UsageAllowance } from "../../desktop/src/usage-api";
import { agentReply } from "./agent";
import { botAutomationTools } from "./bot-automation";
import { cancelBotLive, startBotLive } from "./bot-live";
import { OmpError, type OmpFrame } from "./harness/omp/client";
import { usageFields } from "./harness/omp/usage/usage";
import { claimTurn, finishTurn } from "./team-dispatch";
import { budgetStop, controlGoal, createGoal } from "./team-goals";
import { teamPrompt } from "./team-prompts";
import { queueTeamChat, saveTeam, teamTool, type TeamStore } from "./worker-teams";
import { deleteTeam, expireTeams, keepTeam } from "./team-lifecycle";

/** Which tools ran and how they ended, so Controller can hold a report against it. */
export function toolReceipt(activity: OmpActivity[] = []) {
  const count = new Map<string, number>();
  for (const item of activity) count.set(`${item.name} · ${item.state}`, (count.get(`${item.name} · ${item.state}`) ?? 0) + 1);
  return [...count].slice(0, 12).map(([name, times]) => `${name} × ${times}`).join(", ");
}

export function checkAllowance(rows: UsageAllowance[], provider: string, reserve: number) {
  const blocked = rows.find(row => row.provider === provider && (!row.resetsAt || row.resetsAt > Date.now())
    && (row.remaining === 0 || (row.usedPercent !== undefined && row.usedPercent >= 100 - reserve)
      || (row.limit && row.remaining !== undefined && row.remaining / row.limit <= reserve / 100)));
  if (blocked) throw new OmpError(`${provider} · ${blocked.label} reached the ${reserve}% reserve. Resume after the allowance resets or change limits.`);
}

export function measure(frame: OmpFrame, usage: TeamGoal["usage"]) {
  if (frame.type !== "message_end") return;
  const message = frame.message as { role?: string; usage?: { cost?: { total?: number } | number; tokensMissing?: boolean } } | undefined;
  if (message?.role !== "assistant") return;
  const value = usageFields(message.usage);
  if (!value.tokens || message.usage?.tokensMissing) usage.missing = true;
  const cost = message.usage?.cost;
  if (typeof cost !== "number" && typeof cost?.total !== "number") usage.unpriced = true;
  usage.tokens += value.tokens;
  usage.dollars += value.cost;
}

export function openTeamRuntime(store: TeamStore, active: Set<string>, startTasks?: () => void) {
  async function run(turn: TeamTurn) {
    const live = startBotLive(turn.id);
    active.add(turn.id);
    let answer = "", error = "", receipt = "";
    const workers = new Set<string>();
    const ws = store.read().workspace;
    const team = ws.teams!.find(t => t.current?.id === turn.id)!;
    const goal = ws.goals?.find(g => g.id === turn.goalId);
    const usage: TeamGoal["usage"] = { turns: 0, tokens: 0, dollars: 0, ...goal?.usage };
    const startTokens = usage.tokens;
    const abort = new AbortController();
    const signal = AbortSignal.any([abort.signal, live.signal]);
    const checkTime = setInterval(() => {
      const latest = store.read().workspace.goals?.find(g => g.id === turn.goalId);
      if (latest && latest.dueAt <= Date.now()) abort.abort(new OmpError("The deadline has passed. Choose a new deadline to continue."));
    }, 1000);
    try {
      const bot = ws.bots.find(b => b.id === turn.botId);
      if (!bot || !team) throw new OmpError("A worker is missing from this team.");
      // Plan allowances came from OMP's own accounts. Ryoni bots keep the turn, token, dollar and deadline limits.
      const allowances: UsageAllowance[] = [];
      const beforePrompt = async (provider: string) => {
        if (!goal) return;
        const current = store.read().workspace.goals?.find(g => g.id === goal.id);
        if (!current || current.status !== "active") throw new OmpError("Goal paused.");
        const reason = budgetStop(current);
        if (reason) throw new OmpError(reason);
        checkAllowance(allowances, provider, current.reserve);
        usage.turns++;
      };
      const frame = (message: OmpFrame) => {
        live.frame(message);
        measure(message, usage);
        if (goal && message.type === "message_end" && (message.message as { stopReason?: string })?.stopReason === "toolUse") {
          const reason = budgetStop({ ...goal, turns: Infinity, usage });
          if (reason) abort.abort(new OmpError(reason));
        }
      };
      const thread = { ...newThread(bot.id), id: turn.id, title: goal?.title ?? team.name };
      const ownerChat = turn.kind === "chat" && turn.botId === controllerBotId;
      const origin = { kind: "bot" as const, botId: bot.id, title: team.name, id: turn.id, fullAccess: ownerChat && bot.permission === "full" };
      const roomTool = ownerChat ? () => [teamTool(store, origin), ...botAutomationTools(store, () => origin, id => workers.add(id), startTasks)] : undefined;
      const response = await agentReply(bot, ws.preferences.sharedModel, thread, teamPrompt(ws, team, turn, allowances), false, roomTool, undefined,
        { ...live, signal, frame }, false, turn.kind === "work", undefined,
        { context: "This is a shared Ryoni team turn. Follow the assignment contract. Never initiate unrelated work.", desktop: false, interactiveHost: false,
          automation: false, team: { web: turn.kind === "research" && !!goal?.web, beforePrompt } });
      signal.throwIfAborted();
      answer = response.text.slice(0, 64000);
      if (turn.kind === "work" || turn.kind === "research") {
        receipt = toolReceipt(live.completedActivity());
      }
    } catch (cause) {
      error = cause instanceof OmpError ? cause.message : "The model turn was interrupted. Check the assigned bot and retry.";
    } finally {
      clearInterval(checkTime);
      if (goal && usage.turns > goal.usage.turns && startTokens === usage.tokens) usage.missing = true;
      try {
        await store.write(({ workspace }) => ({ workspace: finishTurn(workspace, turn, answer, error, usage, receipt, [...workers]), result: undefined }));
      } finally {
        live.finish();
        active.delete(turn.id);
      }
    }
  }

  async function tick() {
    if (store.read().workspace.teams?.some(t => t.deleteAt && t.deleteAt <= Date.now() && !t.current && !t.replies.length)) {
      await store.write(({ workspace }) => {
        const next = expireTeams(workspace);
        return { workspace: next === workspace ? undefined : next, result: undefined };
      });
    }
    for (const team of store.read().workspace.teams ?? []) {
      if (team.current || (!team.replies.length && !store.read().workspace.goals?.some(g => g.teamId === team.id && g.status === "active"))) continue;
      const turn = await store.write(({ workspace }) => claimTurn(workspace, team.id));
      if (turn) void run(turn).catch(() => console.error("Could not save a team handoff."));
    }
  }

  async function recover() {
    await store.write(({ workspace }) => {
      let next: Workspace = workspace;
      for (const team of workspace.teams ?? []) {
        if (!team.current) continue;
        const usage = next.goals?.find(g => g.id === team.current?.goalId)?.usage;
        next = finishTurn(next, team.current, "", "A turn was interrupted. Check for partial work before retrying.",
          usage ? { ...usage, turns: usage.turns + 1, missing: true } : { turns: 0, tokens: 0, dollars: 0 });
      }
      return { workspace: next !== workspace ? next : undefined, result: undefined };
    });
  }

  async function handle(input: TeamRequest) {
    try {
      let stop: string | undefined;
      const output = await store.write<{ teamId?: string; goalId?: string }>(({ workspace }) => {
        switch (input.op) {
          case "team-save": return saveTeam(workspace, input);
          case "team-delete": return deleteTeam(workspace, input.teamId);
          case "team-keep": return keepTeam(workspace, input.teamId);
          case "team-send": return queueTeamChat(workspace, input);
          case "team-goal": return createGoal(workspace, input.brief);
          case "team-control": {
            const current = workspace.teams?.find(t => t.current?.goalId === input.id)?.current;
            if (current && (input.action === "resume" || input.action === "limits")) throw new OmpError("Pause and wait for the current turn to stop before changing limits or resuming.");
            if (current) stop = current.id;
            return controlGoal(workspace, input);
          }
        }
      });
      if (stop) cancelBotLive(stop);
      await tick();
      return output;
    } catch (cause) {
      if (cause instanceof OmpError) return { teamError: cause.message };
      throw cause;
    }
  }
  return { tick, recover, handle };
}
