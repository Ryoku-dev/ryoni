import { execFile } from "node:child_process";
import type { BotCharacter } from "../../../../desktop/src/bot-characters";
import { list, record, string } from "../../harness/adapter";
import { shellEnvironment } from "../../harness/omp/environment";
import { homeward, saysAccount, twoHomes, twoPlaces } from "../../harness/ryoni/context";
import { mcpServer } from "./mcp-server";

export interface AppHelper {
  id: string; name: string; oni: BotCharacter; window: string; command: string[];
  /** Its command has no `context` verb yet, so the key in its window must not run it. */
  noContext?: boolean;
  /** Its tools take paths, and the model only knows cleaned ones. An app that says so itself reads them as they are; for an older one Ryoni turns back what is certain. */
  paths?: boolean;
  /** The kind of job Ember counts. */
  kind: string;
  /** Its tools that propose a change. A model gets one more try after one of them refuses. */
  plans: string[];
  instructions: string;
}

/** Every app that can be asked. Oni Helper reads this list from `oni-helper apps` and keeps none of its own. */
export const appHelpers: AppHelper[] = [{
  id: "settings", name: "Settings", oni: "lightbulb", window: "ryoku-hub", command: ["ryoku", "agent", "settings"],
  kind: "settings", plans: ["settings_plan"],
  instructions: "You change Ryoku Settings for the person. Find the setting with settings_find, then call settings_plan once with every change. Use settings_show when they only ask where something is. Never guess a setting's id.",
}, {
  id: "files", name: "Ryofiles", oni: "cat", window: "ryofiles", command: ["ryofiles", "--ask"], noContext: true, paths: true,
  kind: "file", plans: ["files_rename", "files_sort", "files_smaller", "files_trash"],
  instructions: "You work on the person's files in the folder open in Ryofiles. To answer a question, use files_look (what is in a folder), files_find (a file they describe) or files_space (what takes the room). To change something, look or find first if you need the names, then call exactly one of files_rename (new names), files_sort (into folders), files_smaller (smaller copies to send) or files_trash (to the Trash). Never guess a file's name.",
}, {
  id: "hikari", name: "Hikari", oni: "controller", window: "hikari", command: ["hikari", "--ask"],
  kind: "game",
  plans: ["hikari_game_settings", "hikari_mods_plan", "hikari_prefix_plan", "hikari_game_action", "hikari_app_action"],
  instructions: "You are Hikari's expert Linux gaming, Wine/Proton, prefix, and mod technician. Read the live snapshot in server instructions first to avoid redundant tool calls. Use hikari_diagnose first for any non-launching, crashing, or broken-mod game (reads deduplicated logs, notable errors/assertions, launch plan, WINEDLLOVERRIDES, prefix health, mod health, GPU/OptiScaler). Use hikari_inspect for library/wines/prefixes/logs and hikari_mods_look for mod details/Nexus. Then propose the single smallest reversible fix with hikari_game_settings, hikari_mods_plan, hikari_prefix_plan (prefer repair over reset; reset backs up), hikari_game_action, or hikari_app_action. Never guess IDs, paths, or Wine build names. Reply directly in 1 to 3 crisp sentences or compact Markdown quoting exact evidence.",
}];

export interface AppPlan {
  id: string; title: string; yes: string; rows: { label: string; from: string; to: string }[];
  total: number; note: string; warn: boolean; drawn: boolean;
  /** What to know before the change is taken back, "" for nothing. A Ryoku from before December 2026 does not say. */
  back?: string;
  /** Optional status, tool & undo metadata returned by agent-mode immediate execution. */
  state?: string;
  tool?: string;
  undo?: string;
  said?: string;
}
export interface AppShow { title: string; items: { label: string; detail: string; target: string }[]; note?: string }
export interface AppResult { text: string; isError: boolean; plan?: AppPlan; show?: AppShow }

const broken = () => new Error("The app answered with something Oni Helper cannot read.");
/** A string the person will read: one line, no control characters, cut to its limit in whole characters. `tail` of them stay from its end. */
function words(value: unknown, most: number, least = 0, tail = 0) {
  if (typeof value !== "string") throw broken();
  const line = value.replace(/[\r\n\t\u2028\u2029]/g, " ");
  if (/\p{Cc}/u.test(line)) throw broken();
  const all = [...line];
  const cut = all.length <= most ? line : tail ? all.slice(0, most - tail - 1).join("") + "…" + all.slice(-tail).join("") : all.slice(0, most).join("");
  if (cut.trim().length < least) throw broken();
  return cut;
}
function cleanSaid(value: string): string {
  // Strip ANSI escape sequences and remaining C0 control characters from tool output summaries.
  return value.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, " ");
}
/** What the person has to know, in whole sentences: what does not fit is counted, never cut in the middle. */
function sentences(value: unknown, most: number) {
  const line = words(value, Infinity);
  if ([...line].length <= most) return line;
  const all = Array.from(new Intl.Segmenter(undefined, { granularity: "sentence" }).segment(line), part => part.segment);
  let kept = 0, text = "";
  while (text.length + all[kept].length <= most - 40) text += all[kept++];
  const left = all.length - kept;
  return kept ? `${text.trim()} ${left} more ${left === 1 ? "warning does" : "warnings do"} not fit here.` : words(line, most);
}
function rows<T>(value: unknown, most: number, read: (row: Record<string, unknown>) => T) {
  // Never shortened: a plan shows every row it was given, or none.
  if (!Array.isArray(value) || value.length > most) throw broken();
  return value.map(row => read(record(row)));
}
// A long answer ends between two lines, never inside a name, and says that it goes on.
const firstPart = (text: string) => {
  const end = text.lastIndexOf("\n", 20_000);
  return `${text.slice(0, end > 10_000 ? end : 20_000)}\nThe list goes on. This is only its first part.`;
};
const planId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(id);

/** Room for all of an app's warnings at once, and for what stays as it is. */
const putBackNote = 1000;
// Contract section 3. Only the named keys are passed on.
export function readPlan(value: unknown, noteMost = 300): AppPlan {
  const plan = record(value), id = plan.id, drawn = plan.drawn === true;
  if (!planId(id)) throw broken();
  const changes = rows(plan.rows ?? [], 50, row => ({ label: words(row.label, 300, 1, 80), from: words(row.from ?? "", 300, 0, 80), to: words(row.to ?? "", 300, 0, 80) }));
  if (!changes.length && !drawn) throw broken();
  const total = Number.isSafeInteger(plan.total) && (plan.total as number) >= changes.length ? plan.total as number : changes.length;
  const state = plan.state === "planned" || plan.state === "done" || plan.state === "failed" ? plan.state : undefined;
  return { id, title: words(plan.title, 80, 1), yes: words(plan.yes, 24, 1), rows: changes, total, note: sentences(plan.note ?? "", noteMost), warn: plan.warn === true, drawn,
    ...(plan.back === undefined ? {} : { back: sentences(plan.back, putBackNote) }),
    ...(state ? { state } : {}),
    ...(typeof plan.tool === "string" && plan.tool.trim() ? { tool: words(plan.tool, 64, 1) } : {}),
    ...(planId(plan.undo) ? { undo: plan.undo } : {}),
    ...(typeof plan.said === "string" && plan.said.trim() ? { said: words(cleanSaid(plan.said), 600) } : {}) };
}

export function readShow(value: unknown): AppShow {
  const show = record(value);
  return { title: words(show.title ?? "", 80), items: rows(show.items, 20, row => {
    // A target goes back to the app as it came, so a cut one would open something else.
    const target = words(row.target, 1025, 1);
    if (target !== row.target || [...target].length > 1024) throw broken();
    return { label: words(row.label, 200, 1), detail: words(row.detail ?? "", 200), target };
  }), ...(show.note === undefined ? {} : { note: words(show.note, 200) }) };
}

const unsure = 'A folder on one of your drives is called like your account or "~", and this version of Ryofiles cannot tell which one is meant. Nothing was changed. Ask about another folder, or try again after the next update of Ryofiles.';
// An app never hears that it may apply a change by itself, not even from this process's own environment.
const appEnvironment = () => ({ ...shellEnvironment(process.cwd()), RYOKU_SHELL_DIR: process.env.RYOKU_SHELL_DIR, RYOKU_ASK_AGENT: undefined });

/** Starts an app's tool server for one question, told whether the model is a small one, and refuses it unless every tool is read-only and the app's own. */
export async function openAppHelper(app: AppHelper, context: Record<string, unknown>, small: boolean, signal: AbortSignal, options?: { agent?: boolean }) {
  // Once it runs, the caller closes it: after a stop a plan may still be on its way, and has to be dropped.
  signal.throwIfAborted();
  const starting = new AbortController(), stop = () => starting.abort();
  signal.addEventListener("abort", stop, { once: true });
  const agent = options?.agent === true;
  const server = await mcpServer(app.name, [...app.command, "mcp"], {
    ...appEnvironment(),
    RYOKU_ASK_CONTEXT: JSON.stringify(context),
    RYOKU_ASK_SMALL: small ? "1" : undefined,
  }, starting.signal)
    .finally(() => signal.removeEventListener("abort", stop));
  try {
    const listed = list((await server.request("tools/list", {})).tools).map(record);
    const mine = new RegExp(`^${app.id}_[a-z0-9_]{1,40}$`);
    if (!listed.length || listed.length > 8 || listed.some(tool => typeof tool.name !== "string" || !mine.test(tool.name) || record(tool.annotations).readOnlyHint !== true))
      throw new Error("Unexpected tools.");
    const older = !!app.paths && !server.places, at = older ? server.instructions.search(/Open folder: "/) : -1;
    const open = at < 0 ? "" : server.instructions.slice(at + "Open folder: ".length);
    const lost = older && (twoPlaces(open) || saysAccount(open, open));
    const refused = { text: `No plan was made and nothing will change. Say this to the person and add nothing: ${unsure}`, isError: true };
    const callTimeout = agent ? 180_000 : 60_000;
    const tools = listed.map(tool => {
      const name = String(tool.name), schema = record(tool.inputSchema);
      return {
        name, label: string(tool.title) ?? name, description: string(tool.description) ?? name,
        parameters: { ...schema, type: "object", properties: record(schema.properties) },
        async call(input: Record<string, unknown>): Promise<AppResult> {
          if (lost) return refused;
          let args: Record<string, unknown> = input;
          if (older) try { args = record(homeward(input)); if (twoHomes(args)) return refused; } catch { return refused; }
          const result = await server.request("tools/call", { name, arguments: args }, callTimeout);
          const whole = list(result.content).map(record).map(part => part.type === "text" ? string(part.text) ?? "" : "").join("\n");
          const text = whole.length > 20_000 ? firstPart(whole) : whole;
          const { plan, show } = record(result.structuredContent);
          if (older && !plan && saysAccount(text, string(input.folder) ?? open)) return refused;
          if (result.isError === true) return { text: text || `${name} failed`, isError: true };
          try {
            return { text, isError: false, ...(plan === undefined ? {} : { plan: readPlan(plan) }), ...(show === undefined ? {} : { show: readShow(show) }) };
          } catch (error) {
            const p = record(plan), id = p.id;
            const alreadyApplied = p.state === "done" || p.state === "failed";
            if (planId(id) && !alreadyApplied) await dropPlan(app, id);
            throw error;
          }
        },
      };
    });
    return { tools, instructions: lost ? server.instructions.replace(/Open folder: "[^]*/, "") + unsure : server.instructions, close: server.close };
  } catch (error) {
    await server.close();
    throw error;
  }
}

/** Forgets a plan nobody will be shown, so a preview the app drew goes away. */
export const dropPlan = (app: AppHelper, id: string) => new Promise<void>(done => {
  execFile(app.command[0], [...app.command.slice(1), "drop", id], { env: appEnvironment(), timeout: 5_000 }, () => done());
});

const lastLine = (app: AppHelper, args: string[], timeout: number, signal?: AbortSignal) => new Promise<Record<string, unknown>>(done => {
  execFile(app.command[0], [...app.command.slice(1), ...args], { env: appEnvironment(), timeout, signal }, (_error, stdout) => {
    try { done(record(JSON.parse(stdout.trim().split("\n").at(-1)!))); } catch { done({}); }
  });
});

/** What putting a change back would do now, "nothing" with the reason, or undefined from an app that cannot say. */
export async function planBack(app: AppHelper, receipt: string, plan: AppPlan, signal: AbortSignal): Promise<AppPlan | string | undefined> {
  const { id, way } = await lastLine(app, ["show", receipt], 15_000, signal), now = record(way);
  if (id !== receipt || !Array.isArray(now.rows)) return;
  try {
    return now.rows.length ? readPlan({ ...now, id: plan.id, title: plan.title, yes: plan.yes }, putBackNote) : sentences(now.note ?? "", putBackNote) || "It is already as it was.";
  } catch { return; }
}

/** Where the person is in the app now, or undefined when it is not open. */
export const askContext = async (app: AppHelper, signal: AbortSignal) => {
  const context = await lastLine(app, ["context"], 5_000, signal);
  return Object.keys(context).length ? context : undefined;
};

/** Does a plan the person said yes to, or takes one back by its receipt, and says what is true after it. Never cut off half way, so it takes no signal. */
export async function applyPlan(app: AppHelper, id: string, verb: "apply" | "undo" = "apply") {
  const { ok, said, undo } = await lastLine(app, [verb, id], 150_000);
  return { ok: ok === true, said: typeof said === "string" && said ? words(said, 600) : `${app.name} did not say whether it worked. Look at it before you ask again.`,
    /** the receipt that puts back exactly what was there. A put back without an answer keeps its own: the app may still have it */
    undo: planId(undo) ? undo : verb === "undo" && ok === undefined ? id : "" };
}
