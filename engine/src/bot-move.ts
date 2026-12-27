import { constants } from "node:fs";
import { copyFile } from "node:fs/promises";
import { join } from "node:path";
import { botLevels, botOnRyoni, ryoniDefault, type Bot, type ModelSelection, type MovedFrom, type Workspace } from "../../desktop/src/model";
import { isRyoniLocal, ryoniLocal } from "../../desktop/src/harness/local-api";
import { readyModels } from "./harness/registry";
import { localConfigured } from "./local/local";
import { engineHome } from "./paths";
import { OmpError } from "./harness/omp/client";

export const ryoniOnly = "Bots run on Ryoni. Choose a Ryoni model.";

/** Where the old choice ran. A choice with no harness was OMP's. */
const was = (choice: ModelSelection, at: number): MovedFrom =>
  ({ harness: choice.harness ?? "omp", provider: choice.provider, model: choice.model, thinkingLevel: choice.thinkingLevel, at });

/** A level every harness knows is kept; Ryoni falls back to its own medium for a model that lacks it. */
const level = (value?: string) => value && botLevels.includes(value) ? value : undefined;

/**
 * Moves every bot that runs elsewhere to Ryoni: it follows the shared default, and the old choice
 * stays in `movedFrom`. The result is one workspace, saved in one write, so a stop halfway leaves
 * the old file. Run again it finds nothing to do and returns the same object.
 */
export function moveBotsToRyoni(workspace: Workspace, at = Date.now()): Workspace {
  const shared = workspace.preferences.sharedModel;
  const sharedAway = shared.harness !== "ryoni";
  const bots = workspace.bots.map((bot): Bot => {
    if (bot.provider === "auto") {
      // It follows a default that is moving; the bot itself stays as it is.
      return sharedAway && !bot.movedFrom ? { ...bot, movedFrom: was(shared, at) } : bot;
    }
    if (bot.harness === "ryoni") return bot;
    return { ...bot, harness: undefined, provider: "auto", model: "", thinkingLevel: level(bot.thinkingLevel),
      movedFrom: bot.movedFrom ?? was(bot, at) };
  });
  if (!sharedAway && bots.every((bot, index) => bot === workspace.bots[index])) return workspace;
  const preferences = !sharedAway ? workspace.preferences : { ...workspace.preferences,
    sharedModel: { ...ryoniDefault, thinkingLevel: level(shared.thinkingLevel) },
    sharedModelMovedFrom: workspace.preferences.sharedModelMovedFrom ?? was(shared, at) };
  return { ...workspace, bots, preferences };
}

/** The only way into a saved workspace for bots: none may name another harness. */
export function requireRyoniBots(workspace: Workspace) {
  if (workspace.preferences.sharedModel.harness !== "ryoni" || !workspace.bots.every(botOnRyoni)) throw new OmpError(ryoniOnly);
}

/** A tool or API request that names a harness other than Ryoni. */
export function refuseOtherHarness(harness: unknown) {
  if (harness !== undefined && harness !== "ryoni") throw new OmpError(ryoniOnly);
}

/** "Ryoni default" was Ryoni Local for a bot while nothing else in Ryoni was connected. An older Ryoni would let Ember
 *  answer, so it is named here. Only one that is ready: with none, Ember was right to answer, and still does. */
async function keepOnRyoniLocal(workspace: Workspace): Promise<Workspace> {
  const follows = (choice: ModelSelection) => choice.provider === "pool" && !choice.model;
  const shared = workspace.preferences.sharedModel, here = { provider: ryoniLocal.provider, model: ryoniLocal.id };
  if (!localConfigured() || ![shared, ...workspace.bots].some(follows)) return workspace;
  const ready = await readyModels("ryoni").catch(() => []);
  if (ready.some(row => row.provider === "pool") || !ready.some(row => isRyoniLocal(row.provider, row.id))) return workspace;
  return { ...workspace, bots: workspace.bots.map(bot => follows(bot) ? { ...bot, ...here } : bot),
    preferences: follows(shared) ? { ...workspace.preferences, sharedModel: { ...shared, ...here } } : workspace.preferences };
}

/** Runs at engine start. The first move keeps a copy of the file it replaces. */
export async function moveBotsAtStart(store: { write: <T>(change: (state: { workspace: Workspace }) => Promise<{ workspace?: Workspace; result: T }>) => Promise<T> }) {
  const path = join(engineHome, "workspace.json");
  await store.write(async ({ workspace }) => {
    const moved = moveBotsToRyoni(await keepOnRyoniLocal(workspace));
    if (moved === workspace) return { result: undefined };
    await copyFile(path, path + ".before-bots-on-ryoni", constants.COPYFILE_EXCL).catch(() => undefined);
    return { workspace: moved, result: undefined };
  });
}
