import type { OmpActivityState } from "../chat/transcript-api";
import { isRyokuPage, ryokuPages } from "../integrations/ryoku/ryoku-native-api";

type Phrase = [live: string, done: string];

const tools: Record<string, Phrase> = {
  ryoni_ask_owner: ["Asking for your input", "Asked for your input"], ryoni_tasks: ["Checking assignments", "Checked assignments"],
  ryoni_bots: ["Managing bots", "Managed bots"], ryoni_automations: ["Managing bot automations", "Managed bot automations"],
  ryoni_workspace: ["Looking at your workspace", "Looked at your workspace"],
  ryoni_teams: ["Managing teams", "Managed teams"], ryoni_memory: ["Checking memory", "Checked memory"],
  ryoni_goal: ["Checking the goal", "Checked the goal"],
  ryoni_github_open: ["Opening GitHub", "Opened GitHub"], ryoni_connector_access: ["Changing connector access", "Changed connector access"], ryoni_ryoport: ["Using Ryoport", "Used Ryoport"],
  ryoni_ryoku: ["Using Ryoku desktop controls", "Used Ryoku desktop controls"], ryoni_prowl: ["Searching the code", "Searched the code"],
  ryoni_show: ["Showing a result", "Showed a result"], ryoni_secret: ["Asking for a secret", "Asked for a secret"],
  ryoni_doctor: ["Checking Ryoku", "Checked Ryoku"], ryoni_inspect_conversation: ["Reading another chat", "Read another chat"],
  ryoni_create_conversation: ["Creating a chat", "Created a chat"], ryoni_manage_conversation: ["Changing another chat", "Changed another chat"],
  ryoni_connected_apps: ["Checking connected apps", "Checked connected apps"], ryoni_remember: ["Saving a note", "Saved a note"],
  web_search: ["Searching the web", "Searched the web"], show_picks: ["Showing the picks", "Showed the picks"], web_fetch: ["Reading a web page", "Read a web page"],
  web_images: ["Finding pictures", "Found pictures"], show_image: ["Showing a picture", "Showed a picture"],
  web_read: ["Reading a page", "Read a page"], web_browse: ["Browsing a page", "Browsed a page"],
  load: ["Loading context", "Loaded context"], ryoni_browser: ["Using the browser", "Used the browser"], browser: ["Using the browser", "Used the browser"],
  settings_find: ["Looking in Settings", "Looked in Settings"], settings_plan: ["Planning a change", "Planned a change"], settings_show: ["Finding the page", "Found the page"],
  review_downloads_storage: ["Reviewing Downloads", "Reviewed Downloads"],
  ls: ["Running ls", "Ran ls"], bash: ["Running a command", "Ran a command"], read: ["Reading a file", "Read a file"],
  edit: ["Editing a file", "Edited a file"], write: ["Writing a file", "Wrote a file"],
  grep: ["Searching files", "Searched files"], find: ["Finding files", "Found files"],
  todo: ["Updating tasks", "Updated tasks"], task: ["Launching a subagent", "Launched a subagent"],
  spawn_agent: ["Launching a subagent", "Launched a subagent"], ask: ["Asking for input", "Asked for input"],
};

const memorySteps: Record<string, Phrase> = {
  remember: ["Saving to memory", "Saved to memory"], forget: ["Removing from memory", "Removed from memory"],
};

/** Steps whose title says it all: the summary is a bare word or was private. */
export const titleOnly = new Set(["ryoni_secret", "ryoni_memory"]);

const surfaces: Record<string, Phrase> = {
  browser: ["Using the browser", "Used the browser"], computer: ["Using the desktop", "Used the desktop"],
  machine: ["Using the machine", "Used the machine"],
};

/** The one-word actions a browser or desktop step reports, in the tense the row needs. */
const actions: Record<string, Phrase> = {
  click: ["clicking", "clicked"], open: ["opening", "opened"], new: ["opening", "opened"],
  navigate: ["opening", "opened"], reload: ["reloading", "reloaded"], back: ["going back", "went back"],
  forward: ["going forward", "went forward"], scroll: ["scrolling", "scrolled"], type: ["typing", "typed"],
  key: ["pressing a key", "pressed a key"], select: ["switching tabs", "switched tabs"], close: ["closing", "closed"],
  screenshot: ["capturing the page", "captured the page"], snapshot: ["reading the page", "read the page"],
  tabs: ["listing tabs", "listed tabs"], viewport: ["resizing the page", "resized the page"],
  take: ["taking control", "took control"], release: ["giving control back", "gave control back"],
  stop: ["stopping", "stopped"],
};

const actionWord = /^(?:[a-z][a-z0-9_-]{1,15})$/i;

/** True when a row's summary is the action it took rather than the file, path or query it acted on. */
export function reportsAnAction(name: string, visual?: string) {
  return !!visual || name === "ryoni_ryoku" || name === "ryoni_ryoport" || name === "ryoni_bots"
    || name === "ryoni_automations" || name === "ryoni_doctor";
}

export function actionHost(summary?: string) {
  const [, host, extra] = summary?.split(" · ") ?? [];
  return !extra && host && /^(?:[a-z\d][a-z\d.-]*|\[[a-f\d:.]+\])$/i.test(host) ? host : undefined;
}

/** A single browser or desktop action in words, or "" when it is not one we can phrase. */
export function actionPhrase(summary: string | undefined, live: boolean) {
  const word = summary?.split(" · ", 1)[0];
  const known = word && actionWord.test(word) && Object.hasOwn(actions, word.toLowerCase()) ? actions[word.toLowerCase()] : undefined;
  const host = actionHost(summary);
  return known ? `${known[live ? 0 : 1]}${host ? ` ${host}` : ""}` : "";
}

/** A step the owner stopped before it ran. Its tool name would claim work that never happened. */
export const stopped = "Stopped, did not run";

/**
 * The verb of a command row. The command itself sits next to it, so "a command" only gets in the
 * way of the part that matters when the row runs out of room.
 */
export function commandPhrase(live: boolean, command?: string, state?: OmpActivityState, started = false) {
  if (state === "cancelled") return started ? "Stopped" : stopped;
  return command ? (live ? "Running" : "Ran") : toolPhrase("bash", undefined, live);
}

const commandKinds: [RegExp, string][] = [
  [/^(?:find|fd|ls|tree|grep|rg|locate|du)$/, "Looking through files"],
  [/^(?:cat|head|tail|less|wc|sed|awk|jq|diff)$/, "Reading files"],
  [/^(?:git|gh)$/, "Working with Git"], [/^(?:curl|wget)$/, "Getting something from the web"],
  [/^(?:mkdir|cp|mv|rm|touch|ln|tar|zip|unzip)$/, "Organising files"],
];

/** A running command in words, for a card the owner glances at. The command itself stays in the conversation. */
export function commandWords(command = "") {
  const run = command.replace(/^\s*(?:cd\s+[^;&|]+(?:&&|;)\s*|\w+=\S*\s+|(?:sudo|timeout\s+\S+|env)\s+)*/, "");
  if (/^(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test|npx\s+(?:vitest|jest)|pytest|(?:cargo|go)\s+test|node\s+--test)/.test(run)) return "Running the tests";
  const program = run.split(/\s/, 1)[0].split("/").pop() ?? "";
  return commandKinds.find(([names]) => names.test(program))?.[1] ?? toolPhrase("bash");
}

/** A command that ran and gave an exit code says so quietly; red is only for a tool that could not run. */
export function commandExit(name: string, state: OmpActivityState, exit?: number) {
  return name === "bash" && exit !== undefined && exit !== 0 && state !== "running" && state !== "cancelled" ? `exit ${exit}` : "";
}

/** What a tool is doing, in words. `live` keeps the present tense a running step reads in; `action` tells saving a note from reading them. */
export function toolPhrase(name: string, visual?: string, live = true, action = "") {
  const step = live ? 0 : 1;
  if (name === "ryoni_memory" && Object.hasOwn(memorySteps, action)) return memorySteps[action][step];
  if (visual && surfaces[visual]) return surfaces[visual][step];
  return tools[name]?.[step] ?? `${live ? "Using" : "Used"} ${name.replaceAll("_", " ")}`;
}

const verbs: Record<string, string> = { bash: "run", write: "write", edit: "edit" };
const verbFor = (name: string) => verbs[name] ?? `use ${name.replaceAll("_", " ")}`;

/** A step the owner said no to never happened, so it must not read in the past tense. */
export const deniedPhrase = (name: string) => `Did not ${verbFor(name)}${name === "write" || name === "edit" ? " a file" : name === "bash" ? " a command" : ""}`;

/** A step held for approval has not started: no "Running" and no spinner. */
export const waitingPhrase = (name: string) => `Waiting to ${verbFor(name)}`;

/** A denied step is its own row: the owner's no, with what was not done beside it. */
export const deniedTitle = "Denied by you";

const doctorSteps: Record<string, Phrase> = {
  check: ["Checking the system", "Checked the system"], findings: ["Reading the last check", "Read the last check"],
  evidence: ["Reading the evidence", "Read the evidence"], repair: ["Repairing", "Repaired"],
  settings: ["Opening Settings", "Opened Settings"],
};

/** The row title for a Doctor step. Its summary is "action id", and the bare action read as nonsense. */
export function doctorTitle(summary: string | undefined, live: boolean) {
  const word = summary?.split(" ", 1)[0] ?? "";
  return Object.hasOwn(doctorSteps, word) ? doctorSteps[word][live ? 0 : 1] : toolPhrase("ryoni_doctor", undefined, live);
}

/** What a Doctor step acted on, in words: a Settings page by its name, a finding id like boot-images as "boot images". */
export function doctorTarget(summary?: string) {
  const [action, ...rest] = summary?.split(" ") ?? [];
  const target = rest.join(" ");
  if (action === "settings" && isRyokuPage(target)) return ryokuPages[target];
  return target.replaceAll("-", " ");
}

/** A refusal from the sandbox or a missing path says nothing to the owner. The raw text stays behind the row's chevron. */
export function failureReason(name: string, error?: string) {
  if (!error) return undefined;
  if (name === "ryoni_doctor" && /sandbox|may only read|ENOENT|EACCES|EPERM|no such file/i.test(error)) return "Doctor could not run here";
  const invalid = /^Validation failed for tool "?([\w-]+)"?/i.exec(error);
  if (invalid) return invalid[1] === "ryoni_workspace" ? "Could not read the workspace" : "Could not run that step";
  return undefined;
}

const fileSteps = new Set(["read", "edit", "write"]);

/**
 * A file step's path for its row: relative to the project, and when still long, cut from the front
 * so the folder next to the file name survives. The row's title keeps the full path.
 */
export function stepPath(name: string, summary: string | undefined, cwd?: string, room = 44) {
  if (!summary || !fileSteps.has(name) || /\s/.test(summary)) return summary ?? "";
  const root = cwd?.replace(/\/+$/, "");
  const path = root && summary.startsWith(`${root}/`) ? summary.slice(root.length + 1) : summary;
  if (path.length <= room) return path;
  const parts = path.split("/");
  let tail = parts.pop() ?? path;
  while (parts.length && tail.length + parts.at(-1)!.length + 1 <= room - 2) tail = `${parts.pop()}/${tail}`;
  return parts.length ? `…/${tail}` : tail;
}

/** A reason a model wrote for the owner, without the names of its tools: "declined via ryoni_secret" reads "declined". */
export const withoutTools = (text: string) => text.replace(/\s*(?:\b(?:via|using|with|through|by calling)\s+)?`?\bryoni_[a-z_]+\b`?/g, "").replace(/\(\s+/g, "(").trim();

/** The error text worth showing under a row. A bare "Validation failed for tool x:" header says nothing. */
export function failureDetail(error?: string) {
  return error && !/^Validation failed for tool [^\n]*?:?\s*$/i.test(error.trim()) ? error : undefined;
}
