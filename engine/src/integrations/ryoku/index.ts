import { dirname } from "node:path";
import type { ConversationApproval } from "../../../../desktop/src/conversation-tools-api";
import type { Bot } from "../../../../desktop/src/model";
import type { RyokuAgentReply, RyokuAgentRequest } from "../../../../desktop/src/integrations/ryoku/ryoku-agent-api";
import type { RyokuPreferences, RyoportReply, RyoportRequest } from "../../../../desktop/src/integrations/ryoku/ryoku-native-api";
import type { HostTool } from "../../chat/host-tools";
import type { ScreenUse } from "../../bot-kit";
import { appHelpers, dropPlan, openAppHelper } from "./app-helpers";
import { cardStudioTools, isStudioRequest, studioChatReadTools, studioStamp } from "./card-studio-tools";
import { doctorContext, doctorFindings, doctorRequest, doctorTool, refreshDoctor, withDoctor } from "./doctor";
import { forgetRyokuDesktopTurn, ryokuAgentAvailable, ryokuAgentContext, ryokuAgentInfo, ryokuAgentReference, ryokuAgentSummary, ryokuAgentTool,
  ryokuDesktopNote, ryokuDesktopState, ryokuDesktopTurn, ryokuSettingsContext, toolLadder } from "./ryoku-agent";
import { settingsTurn, withSettingsBot } from "./settings-bot";
import { ryokuComputer } from "./computer";
import { watchRyoku } from "./ryoku-native";
import { installed, openDesktopApp } from "../../commands";
import { ryoportAvailable, ryoportBusy, ryoportGuide, ryoportRequest, ryoportTool } from "./ryoport";
import { watchMachine } from "./ryoport-console";

/** The owner's switches in Settings › Ryoku, read again each time because a chat outlives a change. */
type Switches = () => RyokuPreferences | undefined;
type Origin = ConversationApproval["origin"];
export type RyokuRequest = RyoportRequest | RyokuAgentRequest | { op: "doctor-findings" };
export type RyokuFeatures = Awaited<ReturnType<typeof available>>;

const machinesOn = (switches: Switches) => () => switches()?.machines === true;
const desktopOn = (switches: Switches) => () => switches()?.agentDesktop === true;
const machineTool = (origin: () => Origin & { cwd: string }, switches: Switches) => ryoportTool(origin, machinesOn(switches), () => switches()?.isoSource);

/** What a project chat may use now. A Hub installed or updated since the chat opened lists its tools again. */
async function available(switches: Switches) {
  return { machines: machinesOn(switches)() && await ryoportAvailable(), desktop: desktopOn(switches)() && await ryokuAgentAvailable(), studio: studioStamp() };
}

async function chatTools(features: RyokuFeatures, switches: Switches, origin: () => Origin & { cwd: string }, studio: boolean,
  options: { screen: () => ScreenUse; turn: () => unknown }, signal: AbortSignal): Promise<HostTool[]> {
  return [
    ...(features.machines ? [machineTool(origin, switches)] : []),
    ...(features.desktop ? [ryokuAgentTool(origin, desktopOn(switches), undefined, { ...options, shell: true })] : []),
    ...(features.desktop && studio ? await cardStudioTools(undefined, signal, desktopOn(switches))
      .then(({ tools, instructions }) => tools.map(tool => ({ ...tool, instructions })), () => []) : []),
  ];
}

/** The desktop part of a bot's run: its tools and what it is told about them. */
async function botRun(run: { manager: boolean; inbound: boolean; direct: boolean; doctor: boolean }, switches: Switches, origin: () => Origin,
  limits: { changes: boolean; shell: boolean; screen: ScreenUse; permission: () => Bot["permission"] | undefined }) {
  const machines = !run.manager && run.direct && machinesOn(switches)() && await ryoportAvailable();
  const reach = !run.manager && !run.inbound ? await ryokuDesktopState(desktopOn(switches)()) : undefined;
  const doctor = run.doctor && !run.inbound;
  // Nobody watches an unattended run: there is no one to approve a repair or to undo a change.
  const readOnly = () => limits.screen === "off" || (limits.permission() ?? "read-only") === "read-only";
  return {
    machines: (cwd: string) => machines ? [machineTool(() => ({ ...origin(), cwd }), switches)] : [],
    tools: [
      ...(doctor ? [doctorTool(origin, readOnly)] : []),
      ...(reach === "on" ? [ryokuAgentTool(origin, desktopOn(switches), () => !limits.changes || readOnly(), { screen: () => limits.screen, shell: limits.shell })] : []),
    ],
    interactive: machines || doctor || reach === "on",
    // A chat that could take the desktop but has it switched off has to say so instead of inventing.
    context: [machines && ryoportGuide, doctor && doctorContext, run.direct && ryokuSettingsContext, ryokuDesktopNote(reach, run.direct)].filter(Boolean).join("\n"),
  };
}

function handle(request: RyokuRequest, switches: Switches): Promise<RyoportReply & RyokuAgentReply & { doctorFindings?: Awaited<ReturnType<typeof doctorFindings>> }> {
  switch (request.op) {
    case "ryoku-agent-info": return ryokuAgentInfo().then(info => ({ ryokuAgentInfo: info }));
    case "ryoku-agent-reference": return ryokuAgentReference().then(reference => ({ ryokuCommandReference: reference }));
    case "doctor-findings": return doctorFindings().then(findings => ({ doctorFindings: findings }));
    default: return ryoportRequest(request, machinesOn(switches)(), switches()?.isoSource);
  }
}

/** Ryoku's side of the engine. Core reaches it through desktop() and gets undefined where there is no Ryoku. */
export const ryoku = {
  handle, available, chatTools, botRun,
  /** What Oni Vision gets here on top of its own hands. */
  computer: ryokuComputer,
  watch: watchRyoku,
  watchMachine: (name: string, switches: Switches, send: Parameters<typeof watchMachine>[2]) => watchMachine(name, machinesOn(switches), send),
  busy: ryoportBusy,
  /** What an agent other than Ryoni's own is told about the tools this chat has. */
  guides: ({ machines, desktop }: RyokuFeatures) => [machines && ryoportGuide, desktop && ryokuAgentContext].filter(Boolean).join("\n"),
  /** What one message carries: the Settings links, and whether the desktop is out of reach. */
  async message(switches: Switches) {
    const state = await ryokuDesktopState(desktopOn(switches)());
    return { reachable: state === "on", text: [ryokuSettingsContext, ryokuDesktopNote(state, true)].filter(Boolean).join("\n\n") };
  },
  turn: ryokuDesktopTurn, forget: forgetRyokuDesktopTurn,
  ladder: toolLadder, guide: ryokuAgentContext, summary: ryokuAgentSummary,
  doctorRequest, withDoctor, refreshDoctor, withSettingsBot, settingsTurn,
  /** Opens a file, or shows its folder, in the app Ryoku gives that role. False when this Ryoku has no roles yet. */
  async openFile(path: string, action: "files" | "editor") {
    if (!await installed("ryoku-app")) return false;
    await openDesktopApp("ryoku-app", [action, "--", action === "files" ? dirname(path) : path]);
    return true;
  },
  studio: { isRequest: isStudioRequest, tools: cardStudioTools, reads: studioChatReadTools },
  apps: { list: appHelpers, open: openAppHelper, drop: dropPlan },
};
