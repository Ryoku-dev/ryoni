import type { ModelSelection } from "../../desktop/src/model";
import type { OmpModelRow } from "../../desktop/src/chat/chat-api";
import { OmpError, type OmpModel } from "./harness/omp/client";
import { botModelSelection } from "./harness/omp/models/connections";
import { refuseOtherHarness } from "./bot-move";
import { knownHarnesses, readyModels, ryoniOpensWith } from "./harness/registry";
import { emberStandsIn, isRyoniDefault, type HarnessId, type HarnessStatus } from "../../desktop/src/harness/harness-api";

interface ModelInfo extends OmpModel {
  harness?: HarnessId;
  input?: string[];
  cost?: { input: number; output: number };
  supportsTools?: boolean;
}

function modelInfo(model: ModelInfo, row?: OmpModelRow) {
  const { harness, provider, id, name, cost } = model;
  // Provider records can include URLs and auth headers. Forward only model metadata.
  const priced = cost && Number.isFinite(cost.input) && Number.isFinite(cost.output) &&
    cost.input >= 0 && cost.output >= 0 && (cost.input > 0 || cost.output > 0);
  const roles = (row?.roles as (string | { role: string })[] | undefined)?.map(r => typeof r === "string" ? r : r.role);
  return {
    ...(harness ? { harness } : {}), provider, id, name, input: model.input, supportsTools: model.supportsTools, roles,
    thinkingLevels: row?.thinking, defaultEffort: row?.thinkingLevel,
    estimatedUsdPerMillionTokens: priced ? { input: cost.input, output: cost.output } : undefined,
  };
}

type Available = ReturnType<typeof modelInfo>;

export function routineModel(models: Available[], current?: Available) {
  if (!current) return;
  const candidates = models.filter(m => m.harness === current.harness && m.provider === current.provider && m.supportsTools !== false &&
    (!m.input || m.input.includes("text")));
  const price = (m: Available) => m.estimatedUsdPerMillionTokens;
  const cheaper = (m: Available) => {
    const cost = price(m), base = price(current);
    return cost && base && cost.input <= base.input && cost.output <= base.output &&
      (cost.input < base.input || cost.output < base.output);
  };
  const small = candidates.find(m => m.roles?.includes("smol"));
  if (small && (!price(small) || !price(current) || cheaper(small))) return small;
  const total = (m: Available) => price(m)!.input + price(m)!.output;
  return candidates.filter(cheaper).sort((a, b) => total(a) - total(b))[0];
}

function ryoniModels(rows: HarnessStatus[]) {
  return rows.flatMap(({ id: harness, installed, enabled, models }) => harness !== "ryoni" || !installed || !enabled ? []
    : models.map(({ provider, id, name, efforts, effort, cost }) => ({ ...modelInfo({ harness, provider, id, name, cost } as ModelInfo), thinkingLevels: efforts, defaultEffort: effort })));
}

/** Bots run on Ryoni, so this lists Ryoni models only and never starts OMP. */
export async function workerModels(shared: ModelSelection, requested?: unknown) {
  refuseOtherHarness(requested);
  await readyModels("ryoni").catch(() => []);
  const opens = isRyoniDefault(shared.provider, shared.model) ? await ryoniOpensWith().catch(() => undefined) : undefined;
  const models = ryoniModels(knownHarnesses());
  const resolve = (selection: ModelSelection) => {
    const asked = botModelSelection(selection, shared);
    const choice = opens && isRyoniDefault(asked.provider, asked.model) ? { ...asked, provider: opens.provider, model: opens.id } : asked;
    const row = models.find(m => m.provider === choice.provider && (!choice.model || m.id === choice.model))
      ?? (emberStandsIn(choice.provider, choice.model) ? models.find(m => m.provider === "ember") : undefined);
    return row && { ...row, thinkingLevel: choice.thinkingLevel ?? row.defaultEffort };
  };
  const defaultModel = resolve(shared);
  return { models, resolve, defaultModel, routine: routineModel(models, defaultModel) };
}

export type WorkerModels = Awaited<ReturnType<typeof workerModels>>;

export function modelOptions(catalog: WorkerModels, input: Record<string, unknown>) {
  refuseOtherHarness(input.harness);
  const { defaultModel, routine } = catalog;
  const query = typeof input.query === "string" ? input.query.trim().toLowerCase() : "";
  const terms = query ? query.split(/\s+/) : [];
  const offset = typeof input.offset === "number" && Number.isSafeInteger(input.offset) && input.offset > 0 ? input.offset : 0;
  const matches = catalog.models.filter(m => {
    if (input.provider && input.provider !== m.provider) return false;
    const label = (m.provider + "/" + m.id + " " + (m.name ?? "")).toLowerCase();
    // A version typed separately ("Luna 6") should not match part of "5.6".
    return terms.every(term => /^\d+(?:\.\d+)*$/.test(term)
      ? label.match(/\d+(?:\.\d+)*/g)?.includes(term) : label.includes(term));
  });
  if (query) {
    const rank = (m: Available) => (m.id.toLowerCase() === query ? 2 : 0) + (m.provider === defaultModel?.provider ? 1 : 0);
    matches.sort((a, b) => rank(b) - rank(a) || a.id.length - b.id.length);
  }
  const models = matches.slice(offset, offset + 30);
  return { defaultModel: defaultModel ?? null, routineCandidate: routine, models,
    total: matches.length, nextOffset: offset + models.length < matches.length ? offset + models.length : undefined };
}

export async function workerSelection(prior: ModelSelection, input: Record<string, unknown>, catalog: WorkerModels) {
  refuseOtherHarness(input.harness);
  const next: ModelSelection = { harness: prior.harness, provider: prior.provider, model: prior.model, thinkingLevel: prior.thinkingLevel };
  const explicit = input.provider !== undefined || input.model !== undefined;
  if (explicit) {
    if ((input.provider !== undefined && typeof input.provider !== "string") || (input.model !== undefined && typeof input.model !== "string")) {
      throw new OmpError("Provide the exact provider and model IDs from ryoni_bots models.");
    }
    const provider = typeof input.provider === "string" ? input.provider.trim() : "";
    const model = typeof input.model === "string" ? input.model.trim() : "";
    if (provider === "auto" && !model) {
      next.harness = undefined;
      next.provider = "auto";
      next.model = "";
    } else {
      const matches = catalog.models.filter(m => m.id === model && (!provider || m.provider === provider));
      if (!model || matches.length !== 1 || (input.provider !== undefined && !provider)) {
        throw new OmpError("Choose the exact provider and model IDs from ryoni_bots models, or provider auto to follow the bot default.");
      }
      next.harness = "ryoni";
      next.provider = matches[0].provider;
      next.model = matches[0].id;
    }
  } else if (input.workload === "routine" && catalog.routine) {
    next.harness = "ryoni";
    next.provider = catalog.routine.provider;
    next.model = catalog.routine.id;
  }
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(next.provider) || next.model.length > 240) {
    throw new OmpError("This model ID cannot be saved in Bot settings. Choose another model.");
  }
  if (next.harness !== prior.harness || next.provider !== prior.provider || next.model !== prior.model) next.thinkingLevel = undefined;
  if (input.thinkingLevel !== undefined) {
    const level = input.thinkingLevel;
    if (level === "default") next.thinkingLevel = undefined;
    else {
      const model = catalog.resolve(next);
      if (!model) throw new OmpError("Choose an available model before setting reasoning effort.");
      const levels = model.thinkingLevels;
      if (typeof level !== "string" || !levels?.includes(level)) {
        throw new OmpError("Choose supported reasoning effort for this model. Available levels include " + (levels?.join(", ") || "default") + ".");
      }
      next.thinkingLevel = level;
    }
  }
  return next;
}
