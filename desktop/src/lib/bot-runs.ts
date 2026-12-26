import { botSchedules, type BotTimers } from "./bot-groups";
import { toolPhrase } from "./tool-phrase";
import { botAccess, controllerBotId, settingsBotId, type Bot, type Permission, type Thread, type Workspace } from "../model";

export interface RunAccess { shell: boolean; web: boolean; screen: "off" | "read" | "ask"; asks: boolean }

/**
 * `engine/src/bot-kit.ts` hands each run its tools; the renderer cannot import it, so this restates
 * the same switches in owner words. bot-tree.test.ts reads the real kit for every permission and run
 * kind and fails if a word here stops matching a grant, so the two cannot drift apart.
 */
export const chatAccess = (permission: Permission, desktop = false): RunAccess => ({
  shell: permission !== "read-only", web: true,
  // The engine only gives desktop tools while the owner has the desktop connected, and a read-only
  // chat is refused every change, so it may look but never touch.
  screen: !desktop ? "off" : permission === "read-only" ? "read" : "ask",
  // A bot on ask approval answers for each command with a card the owner has to press.
  asks: permission === "ask",
});

export const routineAccess = (permission: Permission): RunAccess => ({
  shell: permission === "full", web: true, screen: "off", asks: false,
});

const can = (access: RunAccess) => [
  access.shell ? (access.asks ? "asks before each command" : "runs commands") : "reads files",
  access.web ? "searches the web" : "",
].filter(Boolean).join(" and ");

const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const screenWords = (screen: RunAccess["screen"]) => screen === "off" ? ""
  : screen === "read" ? " It can look at the screen, not change it." : " Screen control asks first.";

/** What a chat with this bot can use, in one plain line. */
export function chatWords(permission: Permission, desktop = false) {
  const access = chatAccess(permission, desktop);
  return `Chat: ${can(access)}.${screenWords(access.screen)}`;
}

/** What a routine run can use. Nobody is there to answer it, so the screen is off. */
export function routineWords(permission: Permission) {
  const access = routineAccess(permission);
  return `Routine: runs on its own. ${cap(can(access))}, never the screen.`;
}

/**
 * Controller's run is `controller` in bot-kit: no shell, no web, no screen. It plans and hands the
 * steps out through the team tools, so it cannot be described by what a chat is allowed to touch.
 */
export const controllerUse = "plans the steps and hands them to the team";
export const controllerWords = () => `Controller: ${controllerUse}.`;
/** The Settings bot's run is `app` in bot-kit: the tools of Ryoku Settings and nothing else. */
export const settingsUse = "asks before each change";
/** Bots whose tools no permission changes, in owner words. */
const fixedUse = (bot: Bot) => bot.id === controllerBotId ? { use: controllerUse, words: controllerWords() }
  : bot.id === settingsBotId ? { use: settingsUse, words: `Finds settings and ${settingsUse}.` } : undefined;

/** The engine builds a direct chat's kit from the chat's own permission when it has one. */
const chatPermission = (bot: Bot, chat?: Thread): Permission => chat?.permission ?? botAccess(bot);

/**
 * The engine gives desktop tools only while the connection is on and the Ryoku agent is live, and
 * the renderer cannot see the second half. ponytail: say nothing about the screen until it can.
 */
export const desktopOn = (_ws: Workspace) => false;

const week = 604_800_000;
const soon = new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });
const dated = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
/** A run further off than a week is a date: a bare weekday reads as the coming one. */
export const nextWords = (at: number, now = Date.now()) => `next ${(at - now < week ? soon : dated).format(at)}`;

export function runWords(bot: Bot, run: "chat" | "routine", desktop = false) {
  const fixed = fixedUse(bot);
  if (fixed) return fixed.words;
  const permission = botAccess(bot);
  return run === "routine" ? routineWords(permission) : chatWords(permission, desktop);
}

/**
 * The bot chat header in one compact line: what this chat can use, then how often the bot works on
 * its own. `title` carries the full sentence for both run types and the same schedule tail.
 */
export function runNote(ws: Workspace, bot: Bot, chat?: Thread, timers: BotTimers = {}) {
  const fixed = fixedUse(bot);
  // One set for both halves: the routines the scheduler is allowed to start. Timers, goal work and
  // taken-back tasks are something else, and Controller runs none of them.
  const rows = botSchedules(ws, timers).filter(row => row.kind === "routine" && row.botId === bot.id);
  const own = rows.length ? `${rows.length} ${rows.length === 1 ? "routine" : "routines"}` : "";
  const next = rows.find(row => !row.paused && row.nextAt);
  // The scheduler skips every routine of a paused bot, so a next time here would be a promise it
  // cannot keep. The count stays: the routines exist, they just wait for the owner.
  const state = bot.paused ? "paused" : next?.nextAt ? nextWords(next.nextAt) : "";
  const note = [own, state].filter(Boolean).join(", ");
  const access = chatPermission(bot, chat);
  const desktop = desktopOn(ws);
  // A routine is not this chat: it keeps the permission saved on the bot.
  const words = fixed ? fixed.words : `${chatWords(access, desktop)} ${routineWords(botAccess(bot))}`;
  return {
    use: fixed ? fixed.use : can(chatAccess(access, desktop)),
    note,
    title: `${words}${note ? ` ${note}.` : ""}`,
  };
}

/**
 * What a routine came back with: the tools it really used, and the ones it was never given.
 * A run that reports no tool is not a failure, it answered from what it already knew.
 */
export function runResult(bot: Bot, activities: { kind?: string; name?: string; state?: string }[] = []) {
  const used = [...new Set(activities.filter(row => row.kind === "tool" && row.state === "complete" && row.name)
    .map(row => toolPhrase(row.name!, undefined, false)).map(word => word.charAt(0).toLowerCase() + word.slice(1)))];
  // The phrases are already past tense, so no "Used" in front. An errored step is said, not hidden.
  const failed = activities.some(row => row.kind === "tool" && row.state === "error");
  const access = routineAccess(botAccess(bot));
  const blocked = [!access.shell && (botAccess(bot) === "ask" ? "no commands, it asks first and nobody is there to answer" : "no commands, this bot reads only"),
    access.screen === "off" && "no screen control, nobody is there to answer"].filter(Boolean).join("; ");
  return [used.length ? cap(`${used.slice(0, 3).join(", ")}${used.length > 3 ? ", more" : ""}`) : "", failed ? "A step failed" : "", `Runs alone: ${blocked}.`].filter(Boolean).join(". ");
}

/** One sentence for the automation form: a bot that is not Full cannot run commands on its own. */
export function routineLimit(bot: Bot) {
  const permission = botAccess(bot);
  if (permission === "full") return "";
  return permission === "ask"
    ? "This bot asks before each command and nobody is there to answer, so scheduled runs can only read files and search the web."
    : "This bot reads only, so scheduled runs can only read files and search the web.";
}

/** A routine's answer lands in the same thread as the owner's messages, so it says where it came from. */
export const scheduleMark = (name?: string) => name ? `From schedule: ${name}` : "From schedule";

/** Run now also carries its routine's name, but it did not come from the schedule. */
export function runMark(run?: string, routine?: string) {
  if (run === "scheduled") return scheduleMark(routine);
  return routine ? `Run now: ${routine}` : null;
}

/** A greyed-out Run now needs the reason beside it, not a tooltip nobody opens. */
export const pausedRunWords = (name: string) => `${name} is paused. Resume it to run this now.`;
