import { harnessNames, type HarnessId } from "./harness-api";

/** Ryoni is built in and comes first. Everything else is a program found on this computer. */
export function harnessGroups<T extends { id: HarnessId }>(rows: T[]) {
  return { builtIn: rows.filter(row => row.id === "ryoni"), installed: rows.filter(row => row.id !== "ryoni") };
}

/** ACP agents are added one at a time, so the entry offers nothing to run until there is one. */
export const canRun = (row: { id: HarnessId; installed: boolean; enabled: boolean; models: unknown[] }) =>
  row.installed && row.enabled && (row.id !== "acp" || !!row.models.length);

export const builtInLabel = "Built in";
export const installedLabel = "Installed on this computer";

/** The words for a chat on another agent. Ryoni's own chats say nothing. */
export const runningIn = (harness?: HarnessId) => harness && harness !== "ryoni" ? `Running in ${harnessNames[harness]}` : undefined;

/** Says what the program is and what only Ryoni itself does. */
export const missingThere = (harness: HarnessId) =>
  `${harness === "acp" ? "This agent" : harnessNames[harness]} is a program installed on this computer. Learning from your chats, learned skills and search across past chats work in Ryoni itself only.`;
