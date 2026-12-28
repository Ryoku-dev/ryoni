import type { ConversationApproval } from "../../../../desktop/src/conversation-tools-api";
import type { RyokuAgentAccess, RyokuAgentInfo, RyokuAgentManifest, RyokuCommandReference } from "../../../../desktop/src/integrations/ryoku/ryoku-agent-api";
import { ryokuPages, type RyokuColours } from "../../../../desktop/src/integrations/ryoku/ryoku-native-api";
import { approveConversationAction } from "../../conversation-approvals";
import { OmpError } from "../../harness/omp/client";
import type { HostTool } from "../../chat/host-tools";
import type { ScreenUse } from "../../bot-kit";
import { localCommand } from "../../commands";
import { cardNumber, secretName } from "../../computer-safety";
import { hideLookups, ownersOwn, withoutLookups } from "./computer";
import { ryokuHere, ryokuNative } from "./ryoku-native";

export function toolLadder(kit: { shell: boolean; web: boolean; screen: ScreenUse }): string {
  const steps = [
    "Ryoku: search with ryoni_ryoku and run a matching operation. For Ryotunes, pass one song or artist string to music.play. It opens the app, plays a match and checks playback.",
    kit.shell && "When search finds no operation, use bash or read a file. Super+K reference commands run with bash. Never type commands into a terminal window.",
    kit.web && "For the web: use web_search and read pages headless when possible.",
    kit.screen === "off" ? "Screen, pointer, ui and keyboard operations are off in runs nobody is watching. Report what you cannot do."
      : "Last: use screen, pointer, ui or keyboard only if nothing above works. First pass one line saying why as reason. Clicks and keys are the owner's." + (kit.screen === "ask" ? " Screen control asks the owner first." : ""),
  ].filter(Boolean).map((step, i) => `${i + 1}. ${step}`);
  return ["Pick the most direct way to do a task, in this order:", ...steps,
    "State gives exact window and workspace IDs. Preview desktop settings changes. Tell the user before requesting a desktop change and wait for their decision. If a change is denied or refused, explain why and do not try it another way. Only do the user's requested work."].join("\n");
}

export const ryokuSettingsContext = `Say nothing about Ryoku settings or buttons unless one blocks the requested work. Then offer the matching button in your reply with Markdown, for example [Open Displays](ryoku-settings:displays). Use only these page IDs: ${Object.keys(ryokuPages).join(", ")}. Never use these links to carry text or a command.`;

/** Sent with a turn when the desktop is there to look at but the owner has not connected it. */
export const ryokuDesktopOff = "Say nothing about desktop control, settings or buttons unless the request needs the desktop. Agent desktop control is off, so you cannot see or change the desktop. That stops only screen and pointer control: for theme, window or what-is-wrong questions, try read-only ryoku commands and commands that only read in the terminal (with approval) first. Never use the terminal to click, type or change the desktop or its settings while this is off. When the request needs the desktop, say so in one line and where the owner turns it on (Settings › Desktop). You have no tool to switch it on, so never promise to. Never describe a desktop action, shortcut or helper as something you can do, and give no shortcut or restart tip you have not verified. For what is wrong, point to Doctor next to Settings.";

/** Sent when the switch is on but the desktop service did not answer: there is nothing to turn on. */
export const ryokuDesktopDown = "Say nothing about desktop control unless the request needs the desktop. Agent desktop control is on, but the Ryoku desktop did not answer, so Ryoni cannot see it right now. When the request needs the desktop, say that in one line. Do not offer to turn anything on. Never describe a desktop action, shortcut or helper as something you can do.";
/** The off line for a run nobody watches: there is no one to ask, so it carries no offer. */
export const ryokuDesktopOffUnattended = "Say nothing about desktop control unless the task needs the desktop. Agent desktop control is off, so you cannot see or change the desktop. That stops only screen and pointer control: try read-only ryoku commands and commands that only read in the terminal first. Never use the terminal to click, type or change the desktop or its settings while this is off. When the task needs the desktop, report that in one line, and do not offer to turn it on or say where. Never describe a desktop action, shortcut or helper as something you can do, and give no shortcut or restart tip you have not verified.";
/** Sent when this machine has no desktop control to offer at all: there is no switch to name. */
export const ryokuDesktopUnavailable = "Say nothing about desktop control unless the request needs the desktop. Agent desktop control is unavailable on this machine, so you cannot see or change the desktop and there is no switch to turn on. Try read-only ryoku commands and commands that only read in the terminal first. Never use the terminal to click, type or change the desktop or its settings. When the request needs the desktop, say in one line that desktop control is unavailable on this machine, and name no switch. Never describe a desktop action, shortcut or helper as something you can do.";

/**
 * Whether the desktop could be reached if the owner allowed it. "off" is the case Ryoni used to
 * invent around: it listed selection shortcuts and the palette while nothing on the screen was visible.
 * "unreachable" is the switch on with the desktop service silent.
 */
export async function ryokuDesktopState(enabled: boolean) {
  // Settings shows "unavailable on this machine" when the service is missing, so the note must not name a switch.
  if (!enabled) return await ryokuAgentAvailable() ? "off" : "unavailable";
  return await ryokuAgentAvailable() ? "on" : "unreachable";
}

/** The one line a turn gets for the desktop state, or none. A run nobody watches is never asked to offer anything. */
export function ryokuDesktopNote(state: Awaited<ReturnType<typeof ryokuDesktopState>> | undefined, attended: boolean) {
  if (state === "unreachable") return ryokuDesktopDown;
  if (state === "unavailable") return ryokuDesktopUnavailable;
  return state === "off" ? attended ? ryokuDesktopOff : ryokuDesktopOffUnattended : undefined;
}

export const ryokuAgentContext = toolLadder({ shell: true, web: true, screen: "allow" });

const id = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/;
const sections = ["all", "windows", "workspaces", "outputs", "keyboard", "apps"];
const command = (args: string[], signal?: AbortSignal) => localCommand("ryoku", ["agent", ...args], 22_000, { signal });

export function isScreenControl(id: string) {
  return /^(pointer|ui|screen)\./.test(id) || ["keyboard.key", "keyboard.type", "terminal.type"].includes(id);
}

/**
 * A chat's click names a place or a number and its keys go wherever the focus is, so none can be told
 * from the press that sends, pays or deletes. That one is the owner's; a desktop task checks each step.
 */
export function leftToOwner(operation: string, args: string[]): string | undefined {
  if (/^(?:pointer\.(?:click|double-click|triple-click|middle-click|drag)|ui\.(?:click|action)|keyboard\.(?:key|type))$/.test(operation)) return "A click or a key from a chat can be the one that sends, pays or deletes, so the owner makes it. Fill fields with ui.set, then say what is ready and which button to press. For more than that, tell them to start a task under Desktop in the side panel. Do not retry it.";
  if (operation === "ui.set" && (args.some(cardNumber) || secretName(args[0]))) return "Card numbers, passwords and codes are the owner's to type. Ask them to fill it in.";
  if (operation !== "terminal.type") return ownersOwn({ operation, args });
  const [, text = "", then] = args;
  return text.trim().length < 2 || /Z[ZQ]/.test(text) || then !== "nothing" ? "What that runs or answers is the owner's to press, since what already stands on that line is not known. Type the command with nothing as the last argument, then ask them to read it and press Enter." : undefined;
}

const screenApps = "use apps on screen, last resort";
const groupLabels: Readonly<Record<string, string>> = {
  manager: "check system health in RyoManager", keyboard: "switch keyboard layouts",
  window: "arrange windows", workspace: "switch and organize workspaces",
  shell: "open the launcher, overview and Ryoku Settings", session: "lock or suspend",
  system: "check updates, restart or shut down", power: "manage power profiles",
  brightness: "adjust brightness", output: "manage displays", dock: "adjust the dock", audio: "adjust sound",
  appearance: "change desktop colors", wallpaper: "change the wallpaper",
  music: "play music in Ryotunes", store: "find and install apps in Ryostore", app: "open installed apps",
  network: "manage Wi-Fi and Bluetooth", notifications: "toggle Do Not Disturb",
  terminal: "use open terminals", ssh: "open saved SSH connections", vm: "manage virtual machines", containers: "list containers",
};

export function summarizeRyokuManifest(info: RyokuAgentManifest): string | undefined {
  if (!info.live) return;
  const counts = new Map<string, number>();
  for (const op of hideLookups(info.operations)) {
    if (typeof op?.id !== "string" || op.id.length > 64 || !id.test(op.id)) continue;
    const group = op.id.split(".", 1)[0];
    const label = isScreenControl(op.id) ? screenApps : Object.hasOwn(groupLabels, group) ? groupLabels[group] : undefined;
    if (!label) continue;
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  // Keep even the small groups: operation count does not measure how often a
  // user needs the action, and the whole list still fits in the prompt.
  const labels = [...counts].sort(([a, n], [b, m]) => Number(a === screenApps) - Number(b === screenApps) || m - n || a.localeCompare(b));
  if (!labels.length) return;
  const lines = ["Ryoku desktop control is on. Available actions by group (counts for context, not for the reply):"];
  for (let i = 0; i < labels.length; i += 4) lines.push(labels.slice(i, i + 4).map(([label, count]) => `${label} (${count})`).join("; ") + ".");
  lines.push("Check the live catalog for other actions before saying they are available.");
  return lines.join("\n");
}

type Catalog = { info: RyokuAgentManifest; summary?: string };
let cached: { expires: number; value: Promise<Catalog | undefined> } | undefined;
function catalog(refresh = false) {
  if (refresh || !cached || cached.expires <= Date.now()) {
    const entry = { expires: Number.POSITIVE_INFINITY, value: command(["manifest"]).then(output => {
      const result = JSON.parse(output) as RyokuAgentManifest;
      if (result?.version !== 1 || !Array.isArray(result.operations)) return;
      return { info: result, summary: summarizeRyokuManifest(result) };
    }).catch(() => undefined) };
    // The three seconds start when the desktop answers. Timing them from the
    // spawn let a slow manifest expire mid-call, so the caller that waited for
    // it paid for a second one before its first token.
    void entry.value.then(() => { entry.expires = Date.now() + 3000; });
    cached = entry;
  }
  return cached.value;
}

export async function ryokuAgentAvailable() {
  return await ryokuHere() && (await catalog())?.info.live === true;
}

/** Drop the cached desktop manifest, for a test that swapped the command on PATH. */
export function forgetRyokuManifest() { cached = undefined; }

export interface RyokuSessionState {
  focusedOutput?: unknown;
  outputs?: unknown;
  workspaces?: unknown;
  windows?: unknown;
}

const text = (value: unknown) => typeof value === "string" && /^[\w .@:+/\-]{1,48}$/.test(value) ? value : "";
const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : 0;

/**
 * One plain sentence about the desktop the owner is sitting on, so "what theme am I on" and
 * "make my bar smaller" work without a description. Window titles and workspace names stay out:
 * they carry whatever a person typed or opened. Counts are real, the lists are short.
 */
export function describeRyokuDesktop(look: RyokuColours | undefined, state?: RyokuSessionState): string | undefined {
  const bits: string[] = [];
  const design = text(look?.design);
  if (design) bits.push(`${design[0].toUpperCase()}${design.slice(1)} look, ${look?.dark ? "dark" : "light"}`);
  const screens = Array.isArray(state?.outputs) ? state!.outputs as Record<string, unknown>[] : [];
  if (screens.length) {
    const rooms = screens.slice(0, 3).map(row => [text(row?.name), `${number(row?.width)}x${number(row?.height)}`,
      number(row?.scale) > 1 ? `scale ${number(row!.scale).toFixed(2).replace(/0$/, "")}` : "", row?.focused ? "focused" : ""]
      .filter(Boolean).join(" ")).filter(Boolean);
    if (rooms.length) bits.push(`${screens.length} display${screens.length > 1 ? "s" : ""} (${rooms.join(", ")})`);
  }
  const workspaces = Array.isArray(state?.workspaces) ? state!.workspaces as Record<string, unknown>[] : [];
  const screen = state?.focusedOutput ? screens.find(row => row?.name === state.focusedOutput) : screens.find(row => row?.focused === true);
  const focused = state?.focusedOutput ?? screen?.name;
  const shown = workspaces.filter(row => !specialWorkspace(row?.id) && row?.special !== true);
  // An active workspace can belong to another display. If the focused display did not report
  // its workspace, only fall back to an active workspace on that display or an unambiguous one.
  const named = screen?.activeWorkspace;
  const active = shown.filter(row => row?.active === true && (!focused || row.output === focused));
  const fallback = active.length === 1 ? active[0] : undefined;
  const front = typeof named === "string" && named
    ? workspaces.find(row => row?.id === named && (!row.output || row.output === focused)) : fallback;
  const hidden = specialWorkspace(front?.id) || front?.special === true;
  const room = hidden ? undefined : workspaceNumber(front);
  if (front) bits.push(`workspace ${room ?? "?"}`);
  // Compositor order is not necessarily focus order, and an app can have no focus history.
  const id = front?.id;
  const windows = Array.isArray(state?.windows) ? state.windows as Record<string, unknown>[] : [];
  const apps = typeof id === "string" && id && !hidden ? windows
    .filter(row => row?.workspace === id)
    .sort((a, b) => focusRank(a.focusOrder) - focusRank(b.focusOrder))
    .map(row => text(row.appId)).filter(Boolean).slice(0, 4) : [];
  if (apps.length) bits.push(`in front: ${apps.join(", ")}`);
  if (!bits.length) return undefined;
  return `Ryoku desktop right now: ${bits.join(". ")}.`.slice(0, 400);
}

const specialWorkspace = (id: unknown) => typeof id === "string" && id.startsWith("special:");
const focusRank = (order: unknown) => typeof order === "number" && Number.isFinite(order) && order >= 0 ? order : Infinity;

// A workspace is told by number: the id is the owner's label on Hyprland, and a label is not a fact.
const workspaceNumber = (row: Record<string, unknown> | undefined) => {
  const index = number(row?.index);
  if (index >= 1) return Math.trunc(index);
  return /^\d+$/.test(text(row?.id)) ? Number(text(row!.id)) : undefined;
};

const factsWindow = 15_000;
let facts: { value: Promise<string | undefined>; expires: number; hesitate: number } | undefined;

/** Drop the cached desktop facts, for a desktop that changed or a test that swapped the CLI. */
export function forgetRyokuDesktop() { facts = undefined; }

async function readDesktopFacts() {
  const [state, native] = await Promise.all([
    localCommand("ryoku", ["agent", "state"], 900).then(output => JSON.parse(output) as RyokuSessionState).catch(() => undefined),
    ryokuNative(true).catch(() => undefined),
  ]);
  return describeRyokuDesktop(native?.colours, state);
}

/**
 * The live desktop for a chat's instructions. Optional like the manifest summary: a compositor
 * that is slow must not hold the first token, and is not waited on again until the read lands.
 */
export async function ryokuDesktopFacts(budget = 1000): Promise<string | undefined> {
  if (!facts || facts.expires <= Date.now()) {
    const entry: { value: Promise<string | undefined>; expires: number; hesitate: number } = { expires: Number.POSITIVE_INFINITY, hesitate: 0, value: undefined! };
    entry.value = readDesktopFacts().finally(() => {
      // Cache from the answer, even on failure. Late answers are available immediately.
      entry.expires = Date.now() + factsWindow;
      entry.hesitate = 0;
    });
    facts = entry;
  }
  const current = facts;
  if (current.hesitate > Date.now()) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const late = await Promise.race([current.value.then(() => false), new Promise(resolve => { timer = setTimeout(() => resolve(true), budget); timer!.unref(); })]);
    if (!late) return await current.value;
    current.hesitate = Date.now() + factsWindow;
    return undefined;
  } catch { return undefined; }
  finally { clearTimeout(timer); }
}

const told = new Map<string, { line?: string }>();

export function forgetRyokuDesktopTurn(chat: string) { told.delete(chat); }

/**
 * The desktop for one turn, as a short block after the owner's words. It travels with the message
 * instead of the instructions, so a reopened chat keeps the same head and its prompt cache, and it
 * comes back only when the desktop changed since the last turn this chat was sent one.
 */
export async function ryokuDesktopTurn(chat: string, allowed: boolean) {
  if (!allowed) { forgetRyokuDesktopTurn(chat); return undefined; }
  const line = await ryokuDesktopFacts();
  const previous = told.get(chat);
  if (!line || previous?.line === line) return undefined;
  if (told.size > 60) told.delete(told.keys().next().value as string);
  // A reset can drop this record while the turn runs, so a later acceptance cannot restore it.
  const record = previous ?? {};
  told.set(chat, record);
  return { block: `<ryoku-desktop>\n${line}\n</ryoku-desktop>`, accepted: () => { record.line = line; } };
}

/** Optional context for the first turn, so a slow desktop must not delay it. */
export async function ryokuAgentSummary() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([catalog().then(entry => entry?.summary), new Promise<undefined>(resolve => {
      timer = setTimeout(() => resolve(undefined), 1000);
      timer.unref();
    })]);
  } finally { clearTimeout(timer); }
}

export async function ryokuAgentInfo(): Promise<RyokuAgentInfo | undefined> {
  const info = (await catalog(true))?.info;
  if (!info) return undefined;
  const prompt = await command(["prompt"]).catch(() => "");
  return { manifest: info, prompt };
}

export async function ryokuAgentReference() {
  const output = await command(["reference", "--all"]).catch(() => undefined);
  if (!output) return undefined;
  const reference = JSON.parse(output) as RyokuCommandReference;
  return Array.isArray(reference?.groups) && Array.isArray(reference.commands) ? reference : undefined;
}

interface Preview {
  operation: string;
  label: string;
  target: string;
  access: RyokuAgentAccess;
  detail?: string;
  session: string;
}

async function preview(operation: string, args: string[], signal: AbortSignal) {
  const result = JSON.parse(await command(["preview", operation, ...args], signal)) as Preview;
  if (result?.operation !== operation || !["read", "change", "confirm"].includes(result.access) ||
      typeof result.label !== "string" || typeof result.target !== "string" || !/^[0-9a-f]{24}$/.test(result.session)) {
    throw new OmpError("Ryoku returned an invalid operation preview.");
  }
  return result;
}

export function ryokuAgentTool(origin: () => ConversationApproval["origin"], enabled: () => boolean, readOnly = () => false,
  options: { screen: () => ScreenUse; shell: boolean; turn?: () => unknown } = { screen: () => "allow", shell: true }): HostTool {
  // One look at the screen per turn: the grant is keyed so a chat that lives across turns has to ask again.
  let screenGrant: { turn: unknown; approval: Promise<void> } | undefined;
  return {
    name: "ryoni_ryoku", label: "Ryoku desktop", loadMode: "essential",
    description: "Search local Ryoku operations, apps and Super+K commands. Super+K commands run in bash, not here. For Ryotunes, music.play takes a song or artist and verifies playback. Screen, pointer, ui and keyboard operations are the last resort and need a reason. Run applies a manifest operation and asks the owner before every change.",
    parameters: { type: "object", required: ["action"], additionalProperties: false, properties: {
      action: { type: "string", enum: ["search", "manifest", "guide", "reference", "state", "preview", "run"] },
      query: { type: "string", description: "Intent for search or reference." },
      section: { type: "string", enum: sections },
      operation: { type: "string", description: "Operation ID from manifest." },
      args: { type: "array", maxItems: 8, items: { type: "string" }, description: "Ordered arguments. Use exact IDs from state." },
      reason: { type: "string", maxLength: 200, description: "One line on why, for the owner. Required for screen, pointer, ui and keyboard operations: why no operation, command or web tool can do it." },
    } },
    async run(input, signal) {
      signal.throwIfAborted();
      function checkEnabled() {
        if (!enabled()) throw new OmpError("Desktop control is off. The owner can enable it in Ryoni Settings › Ryoku.");
      }
      checkEnabled();
      if (input.action === "guide") return `${withoutLookups(await command(["prompt"], signal))}\nIn Ryoni, check Ryoku operations, shell commands from reference and web tools before computer use; screen operations need a reason.`;
      if (input.action === "manifest") {
        const operations = (await catalog())?.info.operations;
        if (!operations) throw new OmpError("The Ryoku operation catalog is unavailable.");
        const lines: string[] = [];
        let bytes = 0;
        for (const { id, access, label } of hideLookups(operations)) {
          const line = `${id} (${access}): ${label}`;
          bytes += Buffer.byteLength(line) + 1;
          if (bytes > 8192) break;
          lines.push(line);
        }
        return lines.join("\n");
      }
      if (input.action === "reference" || input.action === "search") {
        if (typeof input.query !== "string" || !input.query.trim() || input.query.length > 240 || input.query.includes("\0")) {
          throw new OmpError("Enter a command search under 240 characters.");
        }
        return withoutLookups(await command([input.action, "--", input.query], signal));
      }
      if (input.action === "state") {
        if (input.section === undefined) return command(["state"], signal);
        if (typeof input.section !== "string" || !sections.includes(input.section)) throw new OmpError("Choose a section from the Ryoku state catalog.");
        return command(["state", input.section], signal);
      }
      if (input.action !== "preview" && input.action !== "run") throw new OmpError("Choose a Ryoku desktop action.");
      if (typeof input.operation !== "string" || input.operation.length > 64 || !id.test(input.operation)) throw new OmpError("Use an operation ID from the Ryoku manifest.");
      const args = input.args ?? [];
      if (!Array.isArray(args) || args.length > 8 || args.some(value => typeof value !== "string" || value.length > 4096 || value.includes("\0"))) {
        throw new OmpError("Send ordered arguments as strings.");
      }
      const operation = input.operation;
      const manifest = (await catalog())?.info;
      if (manifest && !manifest.operations.some(op => op?.id === operation)) {
        throw new OmpError(`That is not a Ryoku operation. A Super+K command from search runs with bash${options.shell ? "." : ", which this run does not have."} Use an operation ID from search. Do not retry it.`);
      }
      const theirs = input.action === "run" ? leftToOwner(operation, args as string[]) : undefined;
      const reason = typeof input.reason === "string" ? input.reason.trim() : "", plainReason = !!reason && reason.length <= 200 && !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(reason);
      if (isScreenControl(operation)) {
        const screen = options.screen();
        if (screen === "off") throw new OmpError("Screen control is off in runs nobody is watching. Use an operation, a command or a web tool, or report what you could not do. Do not retry it.");
        if (theirs) throw new OmpError(theirs);
        if (!plainReason) {
          throw new OmpError("Say in reason, in one line under 200 characters, why no Ryoku operation, shell command or web tool can do this, then call again.");
        }
        if (screen === "ask") {
          const turn = options.turn?.();
          if (!screenGrant || screenGrant.turn !== turn) {
            screenGrant = { turn, approval: approveConversationAction({ action: "ryoku-desktop", origin: origin(), target: "Screen control", detail: reason }, signal) };
          }
          // A card that went away with a cancelled call is not the owner's answer. Keep it and every
          // later screen call in the turn would be refused by a question nobody ever answered.
          try { await screenGrant.approval; }
          catch (error) { if (signal.aborted) screenGrant = undefined; throw error; }
        }
      }
      if (theirs) throw new OmpError(theirs);
      checkEnabled();
      signal.throwIfAborted();
      const request = await preview(operation, args, signal);
      if (input.action === "preview") return JSON.stringify(request);
      function checkAccess() {
        checkEnabled();
        if (request.access !== "read" && readOnly()) throw new OmpError("This chat has read-only desktop access, so nothing can be changed here. Do not retry it.");
      }
      checkAccess();
      if (request.access !== "read") {
        await approveConversationAction({ action: "ryoku-desktop", origin: origin(), target: request.target,
          detail: [request.label, request.detail, plainReason && `Why, says the agent: ${reason}`].filter(Boolean).join("\n") }, signal);
        checkAccess();
        const current = await preview(operation, args, signal);
        if (JSON.stringify(current) !== JSON.stringify(request)) throw new OmpError("The desktop target changed during approval. Inspect the current state and request again.");
      }
      checkAccess();
      const output = await command(["run", ...(request.access === "confirm" ? ["--confirm"] : []), operation, ...args], signal);
      if (request.access !== "read") forgetRyokuDesktop();
      return output;
    },
  };
}
