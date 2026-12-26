import type { Bot } from "../../desktop/src/model";

export type ScreenUse = "allow" | "ask" | "off";

type BotRun = "chat" | "asked" | "unattended" | "connector" | "team" | "controller" | "app";
type Kit = {
  approvalUi: boolean;
  builtins: "all" | "web" | "none"; access: "full" | "ask"; web: boolean; shell: boolean; screen: ScreenUse; changes: boolean;
};

const unattendedShell = true;

export function botRun(manager: boolean, inbound: boolean, direct: boolean, team: boolean, asked = false): BotRun {
  return manager ? "controller" : team ? "team" : inbound ? "connector" : direct ? "chat" : asked ? "asked" : "unattended";
}

/** "app" is a bot that holds one app's own tools and nothing else. */
export function botKit(run: BotRun, permission: Bot["permission"],
  { direct = false, interactiveHost = false, teamWeb = false } = {}): Kit {
  const full = permission === "full";
  if (run === "chat" || run === "asked" || run === "unattended") {
    // A voice or bot-to-bot turn comes from the owner but shows no card of its own.
    const watched = run === "chat";
    const shell = watched ? permission !== "read-only" : full && unattendedShell;
    const approvalUi = watched && (shell || interactiveHost);
    return {
      approvalUi,
      builtins: shell ? "all" : "web", web: true, shell,
      // Nobody can answer a harness approval in a run with no card, so it must never raise one. A change
      // is still guarded by the desktop tool's own read-only rule and its per-change approval.
      access: !approvalUi || full ? "full" : "ask",
      // The owner asked out loud, so a voice turn may look at the screen once they allow it, but it
      // cannot change anything: nobody is there to undo it.
      screen: run === "unattended" ? "off" : "ask", changes: watched,
    };
  }
  const shell = run === "team" && direct && permission !== "read-only";
  const research = run === "team" && teamWeb;
  const approvalUi = shell || (run !== "connector" && direct && interactiveHost);
  return {
    approvalUi,
    builtins: shell ? "all" : research ? "web" : "none", web: teamWeb, shell,
    access: !approvalUi || full ? "full" : "ask", screen: "off", changes: false,
  };
}

/** How a bot without desktop tools should go about a task. */
export const plainLadder = (kit: Pick<Kit, "shell" | "web">) =>
  [kit.shell && "Use bash and file reads for system facts and files.", kit.web && "Use web tools for the web."].filter(Boolean).join(" ");
