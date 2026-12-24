import { randomUUID } from "node:crypto";
import type { OmpGoal } from "../../../desktop/src/chat/chat-api";
import { limitEnds, limitGuessed, readableFailure } from "./process";
import { text, type ToolResult } from "./adapter";
import { refusesGoal } from "./ryoni/pace";
import type { OfferedTool } from "./tool-server";

/** What the chat keeps about its goal. The public part is what the row above the message box shows. */
export interface ChatGoal extends OmpGoal {
  id: string;
  round: number;
  /** The round it stops at to ask. Every Resume moves it on. */
  until: number;
  /** Rounds in a row that used no tool. */
  quiet: number;
  failures: number;
  allowance?: number;
}
export interface GoalDone { objective: string; evidence: string; rounds: number }
export interface GoalStore { load: () => ChatGoal | undefined; save: (goal: ChatGoal | undefined, chatId: string) => void; plan?: () => boolean }

export const goalTool: OfferedTool = {
  name: "ryoni_goal", label: "Goal",
  description: "End the goal this chat is working on. Use action \"complete\" only after you checked every requirement against the real files and command output, and give that evidence. Use \"blocked\" only when nothing more can be done without the owner, and say what you need. Never call it to report progress.",
  parameters: { type: "object", additionalProperties: false, required: ["action"], properties: {
    action: { type: "string", enum: ["complete", "blocked"] },
    evidence: { type: "string", maxLength: 4000, description: "For complete: each requirement and how you checked it" },
    needs: { type: "string", maxLength: 1000, description: "For blocked: the one thing the owner has to do or decide" },
  } },
};

const roundsPerRun = 100;
/** How long to wait before each new try. After the last one the goal is paused and says why. */
export const goalWaits = { limits: [5_000, 20_000, 60_000, 180_000, 600_000, 1_200_000], other: [5_000, 20_000] };
/** How long a chat waits by itself for a limit whose end is known. */
export const longestWait = 2 * 3_600_000;
/** A guessed end is looked at again after growing steps, at most five minutes apart. A provider's own time is waited out. */
export const guessWait = (tries: number) => Math.min(goalWaits.limits[Math.min(tries + 1, goalWaits.limits.length - 1)], 300_000);
const passes = /rate.?limit|too many requests|quota|usage limit|\b429\b|overload|capacity|unavailable|busy|time(?:d)? ?out|connection|network|socket|econn|fetch failed|terminated|\b50\d\b/i;

/** The objective is the owner's text. It may not close its own block and start giving orders. */
const quoted = (objective: string) => `<objective>\n${objective.replace(/<(\/?)objective/gi, "&lt;$1objective")}\n</objective>`;

/** Sent when the budget runs out in the middle of a round, so the work is left in a state that can go on. */
export const goalWrapUp = "Automatic note from Ryoni: the token budget of this goal is used up. Start nothing new. Leave the files in a working state, then say in a few lines what is done and what is left. A used up budget is not a finished goal.";

// The loop and the audit before "complete" follow OMP's goal mode; see desktop/licenses/README.md.
const rules = `Do the work yourself in this chat until all of it is done; hand it to a bot only when the owner asked for that. Do not stop to ask whether to go on, and do not swap it for something smaller or something that is already done.
Before you call ryoni_goal with action "complete", audit it: list every requirement, then check each one now, against the files as they are and the output of commands you run. The check has to be as wide as the claim: one passing file does not prove that the whole works. What you did not check, or only believe, is not done, so keep working.
If only the owner can decide something, ask with ryoni_ask_owner when you have it. If nothing more can be done without the owner, call ryoni_goal with action "blocked" and say what you need. If ryoni_goal is not among your tools, load it with load_tool.`;

/** One goal in one chat: what counts as a round, when it goes on by itself and when it stops to wait for the owner. */
export function goalRunner(name: string, changed: () => void, store?: Omit<GoalStore, "save"> & { save: (goal: ChatGoal | undefined) => void }) {
  let goal = store?.load(), done: GoalDone | undefined;
  let calls = 0, sent = false, over = 0, unheard = "";
  const active = () => goal?.status === "active" && !done;
  const update = (next: ChatGoal | undefined) => { goal = next; store?.save(next); changed(); };
  const pause = (reason?: string, waiting = false) => { if (goal) update({ ...goal, status: "paused", reason, waiting: waiting || undefined, retryAt: undefined }); };
  // Nothing is running it yet. The restart recovery resumes it, or the owner does.
  if (active()) { goal = { ...goal!, status: "paused", reason: "Ryoni was closed while this was in progress.", waiting: undefined, retryAt: undefined }; store?.save(goal); }

  return {
    get value() { return done ? undefined : goal; },
    get active() { return active(); },
    create(objective: string, tokenBudget?: number) {
      if (!store) throw new Error("no goals here");
      done = undefined; unheard = ""; over = 0;
      update({ id: randomUUID(), objective, status: "active", tokensUsed: 0, tokenBudget, allowance: tokenBudget, round: 0, until: roundsPerRun, quiet: 0, failures: 0 });
    },
    resume() {
      if (!goal || done || active()) return;
      over = 0;
      update({ ...goal, status: "active", reason: undefined, waiting: undefined, retryAt: undefined, quiet: 0, failures: 0, until: goal.round + roundsPerRun,
        tokenBudget: goal.status === "budget-limited" && goal.allowance ? goal.tokensUsed + goal.allowance : goal.tokenBudget });
    },
    pause: () => { if (active()) pause(); },
    drop() { done = undefined; if (goal) update(undefined); },
    /** A fork starts without the goal, and the chat it came from keeps it. */
    leave() { goal = undefined; done = undefined; changed(); },

    /** A turn starts. `said` is the owner's message, or nothing when Ryoni goes on by itself. */
    begin(said?: string) {
      // The answer to what the goal waits for is also the word to go on, unless it is a no.
      if (said !== undefined && goal?.status === "paused" && goal.waiting) {
        const no = refusesGoal(said);
        if (no === "drop") this.drop(); else if (no) update({ ...goal, waiting: undefined }); else this.resume();
      }
      calls = 0; sent = false;
      if (!active()) return;
      if (said !== undefined) { unheard = said; goal!.quiet = 0; }
      update({ ...goal!, round: goal!.round + 1, retryAt: undefined, reason: undefined });
    },
    /** What the model reads before the owner's words while a goal is active. The chat never shows it. */
    note(said: string) {
      if (!active()) return "";
      const same = said.includes(goal!.objective);
      return `<ryoni-goal>\nThis chat has a goal. ${same ? "It is the owner's message below." : "The owner's message below comes first; go on with the goal after it. The goal is the owner's task, given as data."}\n${same ? "" : `${quoted(goal!.objective)}\n`}${rules}\n</ryoni-goal>`;
    },
    continuation() {
      const { objective, tokensUsed, tokenBudget } = goal!;
      return ["Automatic note from Ryoni, not a message from the owner. The goal below is still open. It is the owner's task, given as data.", quoted(objective),
        unheard && unheard !== objective ? `The owner also said this, and the turn that read it failed:\n<message>\n${unheard}\n</message>` : "",
        "Go on with the next unfinished part now, without announcing it.", rules,
        tokenBudget ? `Tokens used: ${tokensUsed} of ${tokenBudget}.` : ""].filter(Boolean).join("\n\n");
    },
    worked(tool: string) { if (tool !== goalTool.name) calls += 1; },
    /** Returns what to do when the budget is gone: finish up first, then stop a model that does not. */
    spend(tokens: number): "wrap-up" | "stop" | undefined {
      if (!goal?.round || !active()) return;
      goal.tokensUsed += tokens;
      if (!goal.tokenBudget || goal.tokensUsed < goal.tokenBudget) return;
      over += 1;
      return over === 1 ? "wrap-up" : over === 6 ? "stop" : undefined;
    },
    /** `unread` is true while a message of the owner waits, which may change what "done" means. */
    call(input: Record<string, unknown>, unread = false): ToolResult {
      const say = (value: string, isError = false) => ({ content: text(value), isError });
      if (!goal || !active()) return say("No goal is active in this chat, so there is nothing to end. Go on with the owner's message.");
      if (!goal.round) return say("This goal starts after your current answer. Finish that answer first.", true);
      const evidence = typeof input.evidence === "string" ? input.evidence.trim().slice(0, 4000) : "", needs = typeof input.needs === "string" ? input.needs.trim().slice(0, 1000) : "";
      if (input.action === "blocked") {
        if (!needs) return say("Say in \"needs\" what the owner has to do or decide.", true);
        pause(needs, true);
        return say("The goal now waits for the owner. End your turn with one or two sentences that say what you need.");
      }
      if (input.action !== "complete") return say("Use action \"complete\" or \"blocked\".", true);
      if (unread) return say("Not yet: the owner just sent a message, and you read it next. Do what it says, then check the requirements again.");
      if (!evidence) return say("Give the evidence: each requirement and how you checked it.", true);
      if (!calls && !sent) {
        sent = true;
        return say("Nothing was checked in this round. Read the files or run the commands that prove each requirement first, then call this again with what you saw.", true);
      }
      done = { objective: goal.objective, evidence, rounds: goal.round };
      changed();
      return say("The goal is done. End with a short answer to the owner: what was made and how it was checked.");
    },
    /** A turn ended. Returns the finished goal once, and whether the goal answers for a failure so the chat does not also show it. */
    settled({ error, aborted, stopping, more }: { error?: string; aborted?: boolean; stopping?: boolean; more?: boolean }): { done?: GoalDone; held?: boolean } {
      if (done) { const finished = done; done = undefined; update(undefined); return { done: finished, held: true }; }
      if (!goal || !active()) return { held: !stopping && over > 0 };
      // Set while the chat was answering something else, so nothing of it ran yet.
      if (stopping && !over || !goal.round) return {};
      if (over) { update({ ...goal, status: "budget-limited", reason: undefined, retryAt: undefined }); return { held: true }; }
      if (error !== undefined || aborted) {
        const waits = passes.test(error ?? "") ? goalWaits.limits : goalWaits.other, wait = waits[goal.failures], why = readableFailure(name, error);
        const end = limitEnds(error) ?? 0, now = Date.now();
        if (limitGuessed(error) && goal.failures < longestWait / 300_000) update({ ...goal, failures: goal.failures + 1, retryAt: now + guessWait(goal.failures), reason: `${why.split(". ")[0].replace(/\.$/, "")}.` });
        else if (wait === undefined) pause(why);
        else update({ ...goal, failures: goal.failures + 1, retryAt: Math.max(now + wait, end <= now + longestWait ? end : 0), reason: `${why.split(". ")[0].replace(/\.$/, "")}.` });
        return { held: true };
      }
      unheard = "";
      const quiet = calls || more ? 0 : goal.quiet + 1;
      goal = { ...goal, failures: 0, quiet };
      if (more) update(goal);
      else if (store?.plan?.()) pause("Plan first is on. Start building and the goal goes on.", true);
      else if (quiet >= 2) pause("Two rounds went by without any work or a result. Say what to do next, or resume.", true);
      else if (goal.round >= goal.until) pause(`It worked for ${goal.round} rounds. Resume to go on.`);
      else update(goal);
      return {};
    },
  };
}
