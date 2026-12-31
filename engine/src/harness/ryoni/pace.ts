import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { readdirSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { record } from "../adapter";

// A turn that keeps probing is not a desktop: "which bar styles do I have" took 22 commands and six
// minutes, and Doctor took twenty minutes and about forty probes. Nothing is cut and no tool is
// stopped. Once the budget is passed, the next model call carries one line that asks for an answer.
// A bot on an assignment has nobody watching the clock, so it gets a wider budget.
// It is for questions only: it also stopped real work at every twelfth step, so a project chat, a
// build, a turn that changed a file and an owner who said to keep going never see it.
const budgets = { chat: { calls: 12, ms: 120_000 }, assigned: { calls: 40, ms: 600_000 } };
// Research is not probing, but a looping search turn still needs an end, so it has a wider budget of its own.
const researchBudgets = { chat: { calls: 40, ms: 600_000 }, assigned: { calls: 120, ms: 1_800_000 } };

export const paceLine = "You have made many tool calls without replying. If the owner asked a question, answer it now with what you know and name the one check you would run next. If the owner asked for work to be done, carry on until it is done; do not stop to ask whether to continue.";

/** The owner said not to stop: "don't stop", "keep going", "until it's done". Typos of "not" count. */
export const asksToKeepGoing = (text: string) =>
  /\b(?:do\s+n\w{1,2}|don['’]?t|never|without)\s+stop|\bkeep\s+(?:going|working|at\s+it)\b|\buntil\b[^.?!\n]{0,40}\b(?:done|finished|complete[d]?|works?|working|pass(?:es)?|fixed|ready)\b/i.test(text);

const work = /\b(?:add|build|change|check|clean|code|complete|convert|create|debug|design|do|draw|finish|fix(?:ed)?|generate|go through|implement|improve|install|make|migrate|move|optimi[sz]e|polish|port|program|redesign|refactor|remove|rename|repair|replace|research|review|rewrite|set up|solve|sort|test|translate|update|work(?:ing)? on|write)\b|\buntil\s+(?!(?:it|you|this|that|we|i)\b)[^.!\n]{2,40}\b(?:done|finished|complete[d]?|works?|pass(?:es)?|fixed|ready|migrated|converted|planned)\b/i;
const noStop = /\b(?:do\s+n\w{1,2}|don['’]?t|never|without)\s+stop(?:ping)?\b/gi;
// Said to Ryoni, so it opens its part of the sentence: "we keep working on Friday" and "who would never stop" do not.
const opens = "(?:^|[.,;!\\n]|\\s[-–—]|\\b(?:and|then|but|so))\\s*(?:(?:please|just|then|and|also|now|really|ok(?:ay)?)[\\s,]+)*";
const until = "(?:until|till|til|before|unless)\\b(?!\\s+(?:that|then)\\b)";
// "never stop" and "without stopping" are how people describe a pump or a gym, so they only count with an end.
const end = "(?:until|till|til)\\b";
const orders = new RegExp([
  `${opens}(?:do\\s+n\\w{1,2}|don['’]?t)\\s+stop(?:\\s+(?:working|going|now|halfway|early|for\\s+(?:me|questions?|anything)|to\\s+ask\\b[^.!?\\n]*))?(?=\\s*(?:$|[.,;!\\n]|(?:and|then)\\b)|\\s+${until})`,
  `${opens}(?:keep|continue|carry\\s+on)\\s+(?:going|working|at\\s+it|on\\s+it)\\b[^.!?\\n]{0,60}?\\b${until}`,
  `${opens}(?:do\\s+n\\w{1,2}|don['’]?t|never)\\s+(?:come|get|report)\\s+back\\b[^.!?\\n]{0,30}?\\b${until}`,
  `${opens}never\\s+stop(?:\\s+(?:working|going))?\\s+${end}`,
  `${opens}(?!it\\b|he\\b|she\\b|they\\b|the\\b|we\\b)\\w[^,.;!?\\n]*?(?<!\\b(?:runs?|running|plays?|playing|moves?|moving|rings?|loops?)\\s)\\bwithout\\s+(?:ever\\s+)?stopping\\s+${end}`,
].join("|"), "i");
// Where the owner's own text begins: "saying …", "change the heading to …", "translate: …", "write a note …".
const textKinds = "(?:texts?|slogans?|ads?|e-?mails?|notes?|letters?|messages?|tweets?|captions?|headings?|headlines?|titles?|names?|labels?|posters?|banners?|speech|quotes?)";
const theirText = new RegExp([
  `\\b(?:saying|says|that\\s+reads|telling|titled|labell?ed|called|named|with\\s+the\\s+(?:${textKinds}|words?|line))\\b[^.!?\\n]*`,
  `\\b(?:change|set|rename|replace|update)\\b[^,.!?\\n]*?\\b(?:${textKinds}|buttons?|words?|songs?)\\b[^,.!?\\n]*?\\b(?:to|with|as)\\b[^.!?\\n]*`,
  `\\b(?:translate|say|reply|answer|tell|write)\\b[^.!?\\n:]*:[^\\n]*`,
  `\\b(?:write|draft|compose|make|design|create|add)\\s+(?:(?:me|us|him|her|them)\\s+)?(?:an?|the|my|our|this|some)\\s+(?:\\w+\\s+)?${textKinds}\\b(?!\\s+\\w+(?:er|or)s?\\b)[^\\n]*`,
].join("|"), "gi");
// A thing that plays or runs is what does not stop: "make the music loop, don't stop".
const runs = /\b(?:videos?|music|songs?|clips?|players?|servers?|timers?|alarms?|clocks?|fans?|lamps?|robots?|animations?|streams?|sounds?)\b[^.!?\n]*\b(?:plays?|loops?|runs?|rings?|repeats?|spins?|blinks?|moves?)\b[^.!?\n]*/gi;
/** What the owner wants written or built is not an order to Ryoni. */
const ownWords = (text: string) => text.replace(/"[^"\n]*"|“[^”\n]*”|„[^“”\n]*[“”]|«[^»\n]*»|`[^`\n]*`/g, " it ").replace(theirText, " ").replace(runs, " ");
/** The owner asks for work and tells Ryoni not to stop, so the message is a goal. A question never is, nor is "don't stop the server".
 *  Narrower than asksToKeepGoing: a goal goes on by itself and spends, the other only drops a reminder. */
export const startsGoal = (text: string) => {
  const said = text.trim(), order = ownWords(said);
  return !said.startsWith("/") && !/\?(?:\s|$)/.test(said) && !/^(?:how|what|why|which|when|where|who|is|are|can|could|does|do you|did|should|would|will|explain)\b/i.test(said)
    && !/(?<!don['’]?t\s|not\s|without\s)\b(?:wait|hold on|hold off)\b/i.test(said)
    && !/\b(?:story|stories|poems?|songs?|lyrics|jokes?|novel)\b/i.test(said)
    && orders.test(order) && work.test(order.replace(noStop, " "));
};
/** Nothing but the word to go on: it picks a paused goal up again. */
export const resumesGoal = (text: string) => /^(?:(?:ok(?:ay)?|yes|yeah|please|now|just|and)[\s,.]+)*(?:keep\s+(?:going|working|at\s+it)|go\s+on|carry\s+on|continue|resume|proceed|do(?:\s+not|n['’]?t)\s+stop)(?:\s+(?:with\s+)?(?:it|this|the\s+goal|working|please|until\s+(?:it['’]?s|it\s+is|you['’]?re|you\s+are)?\s*(?:all\s+)?(?:done|finished)))*[\s.!]*$/i.test(text.trim());

/** What the owner's words do to the goal of a chat. A new instruction beats an old goal that stands still. */
export function goalAction(text: string, status?: "active" | "paused" | "budget-limited"): "create" | "resume" | undefined {
  if (status === "active") return;
  return startsGoal(text) ? "create" : status && resumesGoal(text) ? "resume" : undefined;
}
const no = "(?:(?:no|nah|ok(?:ay)?|please|actually|then|well|sorry|just)[\\s,.]+)*";
const dropped = new RegExp(`^${no}(?:never\\s?mind|forget\\s+(?:about\\s+)?(?:it|that|this|the\\s+goal)|(?:cancel|drop|scrap|abandon|clear|end)\\s+(?:it|that|this|the\\s+goal)|cancel|leave\\s+it)(?:[\\s,.!]+(?:never\\s?mind|forget\\s+(?:about\\s+)?it|cancel\\s+it|leave\\s+it|thanks?(?:\\s+you)?|please|it['’]?s\\s+(?:ok(?:ay)?|fine)|i(?:['’]?ll|\\s+will|\\s+can)\\s+do\\s+(?:it|that)\\s+(?:myself|later)))*[\\s.!]*$`, "i");
const held = new RegExp(`^${no}(?:never\\s?mind|forget\\s+(?:it|that)|stop(?!\\s+(?:using|the|at|when|with|by|on)\\b)|pause|not\\s+(?:now|yet|today)|later|hold\\s+(?:on|off)|wait(?!\\s*,)|don['’]?t(?=[\\s.!]*$))\\b(?!['’])`, "i");
/** The answer to a goal that waits can be a no: "never mind" ends the goal, "stop" or "not now" leaves it where it stands. */
export const refusesGoal = (text: string): "drop" | "hold" | undefined => dropped.test(text.trim()) ? "drop" : held.test(text.trim()) || /^no\W*$/i.test(text.trim()) ? "hold" : undefined;

// Reading the web is how a news or price question gets answered, not probing, so it counts against its own budget.
const research = /^(?:web_|show_)/;

/** `project` is a chat that works in the owner's project: reading many files there is the work. */
export function createPace(assigned: boolean, now = () => Date.now(), project = false) {
  const budget = assigned ? budgets.assigned : budgets.chat;
  const wide = assigned ? researchBudgets.assigned : researchBudgets.chat;
  let started = now(), calls = 0, reads = 0, told = false, working = project;
  return {
    /** A new owner message: the count and the clock start again. `work` is a message that asks for work, not an answer. */
    turn(work = false) { started = now(); calls = 0; reads = 0; told = false; working = project || work; },
    step(tool = "") {
      if (tool === "edit" || tool === "write" || tool === "hikari_game_settings" || tool === "hikari_prefix_plan" || tool === "hikari_mods_plan" || tool === "hikari_game_action" || tool === "hikari_app_action")
        working = true;
      if (research.test(tool)) reads += 1; else calls += 1;
    },
    /** The line for the next model call, once per turn, or "" inside the budget. */
    line() {
      const spent = now() - started;
      const probing = calls > 0 && (calls >= budget.calls || spent >= budget.ms);
      const reading = reads > 0 && (reads >= wide.calls || spent >= wide.ms);
      if (told || working || !(probing || reading)) return "";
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

/** Models read "." to look around. The tool fails on a folder, and that failure stood in red above a good answer. */
function folderListing(path: unknown, cwd: string): ToolResult | undefined {
  if (typeof path !== "string") return;
  try {
    const names = readdirSync(resolve(cwd, path.replace(/^@/, "")), { withFileTypes: true }).map(item => item.name + (item.isDirectory() ? "/" : "")).sort();
    const more = names.length > 200 ? `\n(${names.length - 200} more)` : "";
    return { content: [{ type: "text", text: `${path} is a folder. It holds:\n${names.slice(0, 200).join("\n") || "(nothing)"}${more}` }], details: undefined };
  } catch { return; }
}

/** Repeats of the same command or file read in one turn come back as the earlier answer, with a note. */
export function repeatsOnce(tools: ToolDefinition[], seen: Map<string, ToolResult>, cwd: string): ToolDefinition[] {
  return tools.map(tool => {
    if (!tool.name.startsWith("bash") && !tool.name.startsWith("read")) return tool;
    const ran = tool.execute;
    const execute: ToolDefinition["execute"] = async (id, params, signal, onUpdate, ctx) => {
      const key = repeatKey(tool.name, record(params), cwd);
      const earlier = key ? seen.get(key) : undefined;
      if (earlier) return { ...earlier, content: [...earlier.content, { type: "text", text: again }] };
      const result = tool.name === "read" && folderListing(record(params).path, cwd) || await ran(id, params, signal, onUpdate, ctx);
      if (key) seen.set(key, result);
      return result;
    };
    return { ...tool, execute };
  });
}
