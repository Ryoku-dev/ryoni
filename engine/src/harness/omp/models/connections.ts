import type { AgentProvider } from "../../../../../desktop/src/engine-api";
import { providerName, ryoniDefault, type ModelSelection } from "../../../../../desktop/src/model";
import { openOmpCatalog, ompModels } from "../client";
import { engineHome } from "../../../paths";
import { botHarnessModel } from "../../registry";

type LoginChoice = { id: string; name: string; available?: boolean; authenticated?: boolean };

export async function providerCatalog() {
  const client = await openOmpCatalog(engineHome);
  try {
    const models = await ompModels(client);
    const { providers: choices = [] } = await client.request<{ providers: LoginChoice[] }>("get_login_providers");
    const providers = new Map<string, AgentProvider>();
    for (const choice of choices) if (choice.available !== false) {
      providers.set(choice.id, { id: choice.id, name: choice.name, connected: !!choice.authenticated, modelCount: 0 });
    }
    for (const model of models) {
      const provider = providers.get(model.provider) ?? { id: model.provider, name: providerName(model.provider), modelCount: 0, connected: true };
      provider.modelCount++;
      provider.connected = true;
      providers.set(model.provider, provider);
    }
    return [...providers.values()].sort((a, b) => +b.connected - +a.connected || a.name.localeCompare(b.name));
  } finally { await client.close(); }
}

export async function providerModels(provider: string) {
  const client = await openOmpCatalog(engineHome);
  try { return (await ompModels(client)).filter(model => model.provider === provider).map(model => ({ id: model.id, name: model.name || model.id })); }
  finally { await client.close(); }
}

/** What a bot runs on: its own Ryoni model, or the shared default. Anything else follows the default. */
export function botModelSelection(bot: ModelSelection, shared: ModelSelection): ModelSelection {
  const own = bot.provider !== "auto" && bot.harness === "ryoni";
  const base = shared.harness === "ryoni" ? shared : ryoniDefault;
  return own ? bot : { ...base, thinkingLevel: bot.thinkingLevel ?? base.thinkingLevel };
}

export async function previewBotModel(selection: ModelSelection) {
  if (!selection || typeof selection.provider !== "string" || typeof selection.model !== "string" || selection.harness !== "ryoni") return;
  const row = await botHarnessModel("ryoni", selection.provider, selection.model);
  return row && { harness: "ryoni" as const, id: row.id, provider: row.provider, name: row.name };
}
