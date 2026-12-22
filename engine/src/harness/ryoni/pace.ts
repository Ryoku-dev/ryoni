import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { statSync } from "node:fs";
import { resolve } from "node:path";
import { record } from "../adapter";

// A turn that keeps probing is not a desktop: "which bar styles do I have" took 22 commands and six
// minutes, and Doctor took twenty minutes and about forty probes. Nothing is cut and no tool is
// stopped. Once the budget is passed, the next model call carries one line that asks for an answer.
// A bot on an assignment has nobody watching the clock, so it gets a wider budget.
const budgets = { chat: { calls: 12, ms: 120_000 }, assigned: { calls: 40, ms: 600_000 } };

export const paceLine = "You have made many tool calls without replying. Answer with what you know so far, name the one check you would run next, and ask the owner whether to keep going.";

// Reading the web is how a news or price question gets answered, not probing, so it is not counted.
const research = /^(?:web_|show_)/;

export function createPace(assigned: boolean, now = () => Date.now()) {
  const budget = assigned ? budgets.assigned : budgets.chat;
  let started = now(), calls = 0, told = false;
  return {
    /** A new owner message: the count and the clock start again. */
    turn() { started = now(); calls = 0; told = false; },
    step(tool = "") { if (!research.test(tool)) calls += 1; },
    /** The line for the next model call, once per turn, or "" inside the budget. */
    line() {
      if (told || !calls || (calls < budget.calls && now() - started < budget.ms)) return "";
      told = true;
      return paceLine;
    },
  };
}

type ToolResult = Awaited<ReturnType<ToolDefinition["execute"]>>;
// A command that only looks. Anything else (a setter, an install, a redirect, a substitution) runs
// every time, and clears what was remembered, because it may have changed the answer.
const looks = /^(?:cat|ls|grep|rg|head|tail|wc|stat|file|which|pwd|df|du|uname|id|whoami|find|journalctl|readlink|realpath|basename|dirname|test|\[)$/;
const looksAt = /^(?:ryoku(?:-shell|-hub)?|systemctl|pacman|hyprctl|niri)$/;
const readWord = /^(?:list|status|get|show|info|is-active|is-enabled|is-failed|cat|version|monitors|workspaces|clients|activewindow|devices|-Q\w*|--version)$/;
export function readOnlyCommand(command: string) {
  if (/[>`]|\$\(|<\(|(?:^|\s)-(?:delete|exec|execdir|ok|okdir|fprint0?|fprintf|fls)\b|(?:^|\s)--pre\b/.test(command)) return false;
  return command.split(/&&|\|\||[;|]/).every(part => {
    const [first = "", ...rest] = part.trim().split(/\s+/);
    return looks.test(first) || (looksAt.test(first) && rest.some(word => readWord.test(word)) && !rest.some(word => /^(?:set|apply|restart|start|stop|enable|disable|reload|dispatch|keyword|next|prev|previous|remove|delete|rm|add|install|uninstall|toggle|cycle|switch|kill|mask|unmask|edit|exec|import|clear|reset|update|upgrade|sync|create|new|run|--now|-S\w*|-R\w*|-U)$/.test(word)));
  });
}

/** A call that only looks, so repeating it changes nothing. An edit or any other tool runs again. */
export function repeatKey(name: string, args: Record<string, unknown>, cwd = ".") {
  if (name === "bash" && typeof args.command === "string") return readOnlyCommand(args.command) ? `bash ${args.command}` : undefined;
  if (name === "read" && typeof args.path === "string") {
    // The file's stamp is part of the key, so a file that changed under the turn is read again.
    try {
      const { mtimeMs, size } = statSync(resolve(cwd, args.path.replace(/^@/, "")));
      return `read ${args.path} ${args.offset ?? ""} ${args.limit ?? ""} ${mtimeMs} ${size}`;
    } catch { return undefined; }
  }
  return undefined;
}

const again = "\n\n[Ryoni: this ran earlier in this turn and gave that answer. Nothing ran again.]";

/** Repeats of the same command or file read in one turn come back as the earlier answer, with a note. */
export function repeatsOnce(tools: ToolDefinition[], seen: Map<string, ToolResult>, cwd: string): ToolDefinition[] {
  return tools.map(tool => {
    if (!tool.name.startsWith("bash") && !tool.name.startsWith("read")) return tool;
    const ran = tool.execute;
    const execute: ToolDefinition["execute"] = async (id, params, signal, onUpdate, ctx) => {
      const key = repeatKey(tool.name, record(params), cwd);
      const earlier = key ? seen.get(key) : undefined;
      if (earlier) return { ...earlier, content: [...earlier.content, { type: "text", text: again }] };
      const result = await ran(id, params, signal, onUpdate, ctx);
      if (key) seen.set(key, result);
      return result;
    };
    return { ...tool, execute };
  });
}
