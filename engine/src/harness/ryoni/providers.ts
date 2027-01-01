import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { emberStandsIn, noPaidProvider, ryoniProviders, type HarnessRequest, type RyoniProvider } from "../../../../desktop/src/harness/harness-api";
import { sdkModule } from "./sdk";
import { fileCredentials } from "./signin-store";
import { importPiSignIns } from "./signin";
import { homedir } from "node:os";
import { emberKey, emberMark } from "../../account";
import { engineHome } from "../../paths";
import { rememberSecret } from "../../secret-mask";
import { record, string, list, type Choice, type HarnessProbe } from "../adapter";
import { OmpError } from "../omp/client";
import { poolChain, poolConfigured, poolMembers, poolModelsFor, poolRevision, readPool, setDirectTester, setPaid, setupPool, startPool, type PoolMembers } from "./pool";
import { visionSettings } from "../../vision/settings";
import { downloads, extraProviders, featured, freeTwin, modelsDevFor, modelsDevReady, needsMore, newestFirst, setupCatalog, signup, type ExtraModel } from "./catalog";
import { poolModels } from "../../../../desktop/src/harness/pool-api";
import { failover } from "./pool-direct";
import { thinkingLimit } from "./thinking";
import type { CatalogEntry } from "../../../../desktop/src/harness/harness-api";
import { isRyoniLocal, ollamaCloud, renamedLocal, ryoniLocal, thisComputer, type LocalModel } from "../../../../desktop/src/harness/local-api";
import { localConfigured, localModels, localPick, localRevision, useModel, type Used } from "../../local/local";
import type { ProviderModelConfig } from "@earendil-works/pi-coding-agent";
type ChatModelConfig = Extract<ProviderModelConfig, { reasoning: boolean }>;

export const loadSdk = (): Promise<typeof import("@earendil-works/pi-coding-agent")> => sdkModule("pi-coding-agent");
const loadModels = (): Promise<typeof import("@earendil-works/pi-ai")> => sdkModule("pi-ai");

export const agentDir = join(engineHome, "harness", "ryoni");
const file = join(agentDir, "providers.json");
// Claude and ChatGPT sign-ins live apart from the API keys, and from pi's
const credentialsFile = join(agentDir, "credentials.json");
export const signIns = fileCredentials(credentialsFile);
const signedIn = (): string[] => { try { return Object.keys(JSON.parse(readFileSync(credentialsFile, "utf8"))); } catch { return []; } };
type Change = Extract<HarnessRequest, { op: "harness-connect" | "harness-disconnect" }>;
type Local = { baseUrl: string; model: string; contextWindow: number };
// an OpenAI-compatible endpoint the owner added by URL, under a custom.<slug> id
export type Custom = { name: string; baseUrl: string; apiKey?: string; models: string[]; contextWindow: number; image?: boolean };
type Providers = { [id: string]: string | Local | Custom | undefined; local?: Local };
const keyOf = (config: Providers, id: string) => typeof config[id] === "string" ? config[id] as string : undefined;
const fromLocal = (id: unknown) => id === thisComputer || id === ollamaCloud;
// a provider id as pi and models.dev write them; "pool" is the model pool's own page
const providerId = (id: unknown): id is string => typeof id === "string" && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(id) && id !== "pool" && !fromLocal(id);
const isCustom = (id: string) => id.startsWith("custom.");
const providerIds = (config: Providers) => Object.keys(config) as RyoniProvider[];
let revision = 0;
export const runsHere = (choice?: Choice) => choice?.provider === thisComputer;
/** A chat on a model from Settings › Local models also reopens when those change; the others need not hear of it. */
export const providerRevision = (choice?: Choice) => revision + poolRevision() + (fromLocal(choice?.provider) ? localRevision() : 0);

function validate(provider: string, value: unknown) {
  if (!providerId(provider)) throw new OmpError("Choose a Ryoni provider.");
  if (isCustom(provider)) {
    if (!/^custom\.[a-z0-9][a-z0-9._-]{0,56}$/.test(provider)) throw new OmpError("Use a custom provider ID like custom.my-server.");
    const { name, baseUrl, apiKey, models, contextWindow = 32768, image } = record(value);
    if (typeof contextWindow !== "number" || !Number.isSafeInteger(contextWindow) || contextWindow < 4096 || contextWindow > 1048576)
      throw new OmpError("Enter a context window between 4,096 and 1,048,576 tokens.");
    const url = typeof baseUrl === "string" && baseUrl.length <= 2048 && URL.parse(baseUrl.trim());
    if (!url || !["http:", "https:"].includes(url.protocol) || !url.hostname || url.username || url.password || url.search || url.hash)
      throw new OmpError("Enter a complete HTTP or HTTPS base URL, like https://api.example.com/v1.");
    const shown = string(name)?.trim() || url.hostname;
    if (!/^[^\x00-\x1f\x7f]{1,80}$/.test(shown)) throw new OmpError("Give the provider a name up to 80 characters.");
    if (!Array.isArray(models) || !models.length || models.length > 200) throw new OmpError("Add at least one model ID, up to 200.");
    const ids = [...new Set(models.map(id => typeof id === "string" ? id.trim() : ""))];
    if (ids.some(id => !/^[^\s\x00-\x1f\x7f]{1,240}$/.test(id))) throw new OmpError("Enter model IDs without spaces, up to 240 characters each.");
    const key = string(apiKey)?.trim();
    // a server of one's own may take any key, "lab" too
    if (key && !/^[!-~]{1,8192}$/.test(key)) throw new OmpError("Enter the API key without spaces.");
    if (key) rememberSecret(key);
    return { name: shown, baseUrl: url.href.replace(/\/+$/, ""), models: ids, contextWindow, ...(image === true ? { image: true } : {}), ...(key ? { apiKey: key } : {}) } as Custom;
  }
  if (provider === "local") {
    const { baseUrl, model, contextWindow = 32768 } = record(value);
    if (typeof contextWindow !== "number" || !Number.isSafeInteger(contextWindow) || contextWindow < 4096 || contextWindow > 1048576)
      throw new OmpError("Enter a context window between 4,096 and 1,048,576 tokens.");
    const url = typeof baseUrl === "string" && baseUrl.length <= 2048 && URL.parse(baseUrl);
    if (!url || !["http:", "https:"].includes(url.protocol) || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
        || url.username || url.password || url.search || url.hash) throw new OmpError("Enter a local server URL such as http://localhost:11434/v1.");
    if (typeof model !== "string" || !/^[^\s\x00-\x1f\x7f]{1,240}$/.test(model)) throw new OmpError("Enter the model ID from your local server.");
    return { baseUrl: url.href.replace(/\/+$/, ""), model, contextWindow };
  }
  if (typeof value !== "string" || !/^[!-~]{6,8192}$/.test(value)) throw new OmpError("Enter a valid API key.");
  // Ember's entry is the mark "account", not a key: remembered, it blanked that word in every chat
  if (value !== "account") rememberSecret(value);
  return value;
}

function readProviders(): Providers {
  try {
    const data = JSON.parse(readFileSync(file, "utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error();
    // a provider a newer Ryoni saved is skipped, so it never hides the others
    return Object.fromEntries(Object.entries(data).filter(([id]) => providerId(id)).map(([id, value]) => [id, validate(id, value)]));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new OmpError("Ryoni could not read its saved providers. Check the provider file and its permissions.");
  }
}

// Whether the person turned Ember off. Kept beside the providers, not among them: an older Ryoni takes any entry
// named ember for a connected one.
const emberFile = join(agentDir, "ember.json");
/** Ember is there by itself only for someone who never decided. Off stays off until they turn it on. */
export function emberTurnedOff(): boolean {
  try { return JSON.parse(readFileSync(emberFile, "utf8")).off !== false; }
  // a file that cannot be read counts as a no; no file at all is an earlier version's
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") return true; }
  // a list emptied again: most likely Ember, which computer use used to connect by itself
  let off = false;
  try { off = readFileSync(file, "utf8").trim() === "{}"; } catch { /* nothing was ever connected */ }
  try { saveEmberOff(off); } catch { /* asked again next time */ }
  return off;
}
function saveEmberOff(off: boolean) {
  // the whole file lands at once: a save that dies half way, on a full disk for one, must leave
  // no empty ember.json behind, which every later read counts as a no
  const tmp = emberFile + "." + randomUUID();
  try {
    mkdirSync(agentDir, { recursive: true, mode: 0o700 });
    writeFileSync(tmp, JSON.stringify({ off }), { mode: 0o600, flag: "wx", flush: true });
    renameSync(tmp, emberFile);
  }
  catch { throw new OmpError("Could not save whether Ryoku Ember is on. Check file permissions and disk space."); }
  finally { rmSync(tmp, { force: true }); }
}
export class EmberOff extends OmpError {}
/** What a chat or bot is told when its model is turned off while it runs. */
export const emberStopped = "Ryoku Ember is off in Ryoni. Turn it on in Settings › Models, or choose another model from the model menu.";
/** For work that opens on Ember when nothing was chosen. The person never pressed anything, so a no holds here. */
export async function connectEmber() {
  const off = () => { if (emberTurnedOff()) throw new EmberOff("Ryoku Ember is off."); };
  off();
  const apiKey = await emberKey();
  off(); // the account can take a minute to answer, and the person may have said no since
  changeProvider({ op: "harness-connect", id: "ryoni", provider: "ember", apiKey });
}

export function changeProvider(request: Change) {
  const { provider } = request;
  if (request.id !== "ryoni" || !providerId(provider)) throw new OmpError("Choose a Ryoni provider.");
  const config = readProviders();
  emberTurnedOff(); // written down before this change can empty the list
  // a no is saved before Ember goes, a yes after it is back: a failed save never turns it on
  if (provider === "ember" && request.op === "harness-disconnect") saveEmberOff(true);
  if (request.op === "harness-disconnect") {
    delete config[provider];
    void signIns.delete(provider);
  }
  // Ember is only marked on; its key stays in the desktop's keyring (see accountKey)
  else if (provider === "ember") (config as Record<string, unknown>)[provider] = "account";
  else {
    const value = validate(provider, isCustom(provider) || provider === "local" ? request : string(request.apiKey)?.trim());
    // editing a custom provider without a new key keeps the one already saved
    if (isCustom(provider) && typeof value === "object") {
      const custom = value as Custom;
      const previous = config[provider];
      if (!custom.apiKey && previous && typeof previous === "object" && "apiKey" in previous && previous.apiKey) custom.apiKey = previous.apiKey;
    }
    (config as Record<string, unknown>)[provider] = value;
  }
  if (provider === "ember") { cached = undefined; emberState = { at: 0 }; emberTurned = Date.now(); }
  const tmp = file + "." + randomUUID();
  try {
    mkdirSync(agentDir, { recursive: true, mode: 0o700 });
    writeFileSync(tmp, JSON.stringify(config), { mode: 0o600, flag: "wx", flush: true });
    renameSync(tmp, file);
    revision++;
  } catch { throw new OmpError("Could not save Ryoni’s providers. Check file permissions and disk space."); }
  finally { rmSync(tmp, { force: true }); }
  if (provider === "ember" && request.op === "harness-connect") saveEmberOff(false);
}

// Ember on the Ryoku Ember plan: one model, routed and paid for by the account server. The key is
// this computer's, made by `ryoku-hub account ember` after the desktop signs in.
const emberUrl = () => `${(process.env.RYOKU_ACCOUNTS_URL || "https://ai.ryoku.dev").replace(/\/+$/, "")}/v1/ember`;

let cached: { key?: string; at: number } | undefined;
export const accountKey = async () => {
  if (!cached || Date.now() - cached.at > 60_000) cached = { key: await emberKey().catch(() => undefined), at: Date.now() };
  return cached.key;
};

// What the account server last said about Ember here. usable stays undefined until it answers once,
// and an answer that does not arrive keeps the last one: a short outage must not move anyone's default.
let emberState: { at: number; usable?: boolean; note?: string } = { at: 0 };
let emberTurned = 0;
/** When Ember last became usable or stopped being so. A model list read before that is out of date. */
export const emberTurnedAt = () => emberTurned;
export const emberUsable = () => emberState.usable;
function setEmber(usable: boolean | undefined, note?: string) {
  if (usable !== emberState.usable) emberTurned = Date.now();
  emberState = { at: Date.now(), usable, note };
}

const emberNotes: Record<string, string> = {
  unsupported_country: "Ember isn't available in your country yet.",
  not_entitled: "This account has no Ryoku Ember plan now.",
  account_on_hold: "This account is on hold. Write to contact@ryoku.dev.",
  consent_required: "Accept the current Account terms at ai.ryoku.dev/account first.",
  limit_reached: "This month's Ember allowance is used up.",
  free_asks_used: "You have no free asks left.",
  free_asks_paused: "Free asks are used up for everyone right now.",
  free_apps_only: "Free asks work in Ryoku's apps, such as Settings and Files. For Ember in a chat here, get Ryoku Ember.",
};

/** Asks at most once a minute. An account over its month keeps Ember as the default: only the reply says so. */
export async function checkEmber() {
  if (Date.now() - emberState.at < 60_000) return;
  const key = readProviders().ember && await accountKey();
  if (!key) return setEmber(false);
  try {
    const reply = await fetch(emberUrl(), { headers: { authorization: `Bearer ${key}`, ...markHeader() }, signal: AbortSignal.timeout(5000) });
    const said = record(await reply.json()), reason = string(said.reason) ?? string(record(said.error).reason);
    if (reply.ok && typeof said.active === "boolean") {
      // free asks are for questions from an app: a chat here would be refused, so they make Ember no default
      // until this computer's mark went along once, the server says "no plan" to the same person
      if (said.plan === "free" || said.counts === true && reason === "not_entitled") return setEmber(false, emberNotes.free_apps_only);
      const renews = reason === "limit_reached" && typeof said.resetsAt === "number" ? ` It renews on ${new Date(said.resetsAt).toISOString().slice(0, 10)}.` : "";
      return setEmber(said.active, reason && (emberNotes[reason] ?? "Ember isn't open for this account yet.") + renews);
    }
    if (reply.status === 401 || reply.status === 403) return setEmber(false, reason && emberNotes[reason]);
  } catch { /* keep the last answer */ }
  emberState.at = Date.now();
}

/** Headers every Ember call of this process carries, so all calls of one question count as one ask. */
export const emberJob: Record<string, string> = {};
// The desktop hands out this computer's mark once the server counts free asks. Without it, none of this is sent.
const markHeader = (): Record<string, string> => emberMark ? { "X-Ember-Computer-Key": emberMark } : {};

/** Oni Helper's hook: one step of its question has finished, and the server has counted it. */
export const emberSteps: { done?: () => void } = {};
/** What a free person has left and what this ask took, or nothing when the server does not say. */
export async function emberCredits() {
  const ask = emberMark && emberJob["X-Ember-Ask-Key"], key = ask && await accountKey();
  if (!key) return;
  try {
    const reply = await fetch(emberUrl(), { headers: { authorization: `Bearer ${key}`, ...markHeader(), "X-Ember-Ask-Key": ask as string }, signal: AbortSignal.timeout(3000) });
    const said = record(await reply.json()), { limit, left, nextAt = null, cost = null } = record(said.asks);
    const whole = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;
    if (!reply.ok || said.plan !== "free" || !whole(limit) || !whole(left) || left > limit || limit > 1000 ||
      nextAt !== null && !(whole(nextAt) && nextAt < 8.64e15) || cost !== null && !whole(cost)) return;
    return { limit, left, nextAt, cost };
  } catch { /* no number, no frame */ }
}

// The account server explains a refusal in words meant for the person. pi keeps the raw body, and
// would retry a used-up month as if it were a busy moment. "busy" stays as it is, to be retried.
const refusals = new Map<string, { reason: string; message: string; resetsAt?: unknown }>();
/** The refusal behind a reply that ended with these words, for callers that word it their own way. */
export const emberRefusal = (text: string) => refusals.get(text.replace(/^Ryoni: /, ""));
function emberProblem(raw: string | undefined, auto: boolean) {
  let body: Record<string, unknown>;
  try { body = record(JSON.parse(/^\d{3}: (\{.*\})$/s.exec(raw ?? "")?.[1] ?? "")); } catch { return raw; }
  const reason = string(body.reason), message = string(body.message)?.replace(/\s+/g, " ").trim().slice(0, 220);
  if (!reason || !message || reason === "busy") return raw;
  if (reason !== "limit_reached") setEmber(false, emberNotes[reason] ?? message);
  const text = reason !== "limit_reached" ? message : `${message} ${auto ? "To keep going until then, choose Ryoni Auto in the model menu."
    : "To keep going until then, add a free provider in Settings › Models and choose Ryoni Auto in the model menu."}`;
  refusals.set(text, { reason, message, resetsAt: body.resets_at });
  return text;
}

// the pool's paid lane reaches the keys saved here, never Ember's
setupPool(agentDir, async id => {
  if (id === "local" || id === "ember") return undefined;
  const config = readProviders();
  // a keyless custom server answers without a key; "" keeps it in the pool
  if (isCustom(id)) { const custom = config[id]; return custom && typeof custom === "object" ? (custom as Custom).apiKey ?? "" : undefined; }
  return keyOf(config, id);
});
setupCatalog(agentDir);
// Test in Settings › Models: one short reply through the member's own client
setDirectTester(async (provider, id) => {
  const config = readProviders(), models = await runtime(config), key = keyOf(config, provider);
  if (key && key !== "account" && !signedIn().includes(provider)) await models.setRuntimeApiKey(provider, key);
  const model = models.getModel(provider, id);
  if (!model) return { ok: false, text: "This model is gone. Choose another." };
  let headers: Headers | undefined;
  const reply = await models.completeSimple(model, { messages: [{ role: "user", content: "Reply with one short friendly sentence that says you are ready.", timestamp: Date.now() }] },
    { maxTokens: 400, signal: AbortSignal.timeout(90_000), onResponse: response => { headers = new Headers(response.headers); } });
  if (reply.stopReason === "error" || reply.stopReason === "aborted") return { ok: false, text: reply.errorMessage ?? "No reply.", headers };
  const text = reply.content.flatMap(part => part.type === "text" ? [part.text] : []).join("").trim();
  return { ok: true, text: text || "(it was still thinking when the test ended)", headers };
});

// pi's catalog refreshes from pi.dev at most every four hours; the copy is kept beside the keys
let catalogAt = 0;
const fresh = (models: { refresh(options: { allowNetwork: boolean }): Promise<unknown> }) => {
  if (!downloads.lists || Date.now() - catalogAt < 4 * 3600_000) return;
  catalogAt = Date.now();
  void models.refresh({ allowNetwork: true }).catch(() => { catalogAt = 0; });
};


/** The levels a model on this computer knows. A template with a switch only knows on and off, so one level stands for on. */
function levelsOf({ engine, thinking, levels }: LocalModel) {
  if (engine === "strata") return { off: "none", minimal: null };
  const off = engine === "ollama" && (!levels || levels.includes("none")) ? { off: "none" } : engine === "ollama" ? { off: null } : {};
  if (thinking === "switch") return { ...off, minimal: null, low: null, high: null };
  if (levels) return { ...off, ...Object.fromEntries((["minimal", "low", "medium", "high", "xhigh", "max"] as const).map(level => [level, levels.includes(level) ? level : null])) };
  return { off: null, minimal: null };
}
function offered(row: LocalModel) {
  const context = row.fit.context, on = row.thinking, byEffort = row.engine !== "llama";
  return { id: row.id, name: row.quant && row.engine !== "ollama" ? `${row.name} (${row.quant})` : row.name, input: row.vision && row.settings.vision !== false ? ["text" as const, "image" as const] : ["text" as const], reasoning: !!on, contextWindow: context,
    maxTokens: Math.min(16_384, Math.floor(context / 4)), cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ...(on ? { thinkingLevelMap: levelsOf(row) } : {}),
    compat: { supportsStore: false, supportsDeveloperRole: false, supportsReasoningEffort: byEffort, maxTokensField: "max_tokens" as const,
      // Strata and Ollama turn OpenAI's own levels into whatever each model family understands
      ...(byEffort ? { thinkingFormat: "openai" as const } : on === "switch" ? { thinkingFormat: "qwen-chat-template" as const } : on ? { thinkingFormat: "chat-template" as const, chatTemplateKwargs: { reasoning_effort: { $var: "thinking.effort" as const } } } : {}) } };
}

/** The effort levels models.dev lists as a pi thinking-level map: every level it leaves out stays off the picker. */
function thinkingLevels(model: ExtraModel): ChatModelConfig["thinkingLevelMap"] {
  if (!model.reasoning || !model.efforts?.length) return undefined;
  const supported = new Set(model.efforts);
  const map: NonNullable<ChatModelConfig["thinkingLevelMap"]> = {};
  if (!model.toggle) map.off = null;
  for (const level of ["minimal", "low", "medium", "high", "xhigh", "max"] as const) map[level] = supported.has(level) ? level : null;
  return map;
}

export async function runtime(config: Providers = readProviders()) {
  const { ModelRuntime } = await loadSdk();
  // Ryoni keeps no copy of the Ember key: signing out in Ryoku Hub turns Ember off here too
  const ember = config.ember && await accountKey();
  // Ryoni's own models.json (none by default) keeps its catalog copy apart from pi's and OMP's
  const models = await ModelRuntime.create({ credentials: signIns, modelsPath: join(agentDir, "models.json"), allowModelNetwork: true, refreshOnCreate: false });
  fresh(models);
  const piIds = new Set(models.getProviders().map(item => item.id));
  // a missing or old models.dev list is waited for, so its models appear on this first look too
  extraProviders(piIds);
  await modelsDevReady();
  // a models.dev provider with a saved key joins as an OpenAI-compatible one
  for (const extra of extraProviders(piIds)) {
    const key = keyOf(config, extra.id);
    if (!key) continue;
    models.registerProvider(extra.id, { baseUrl: extra.api, api: "openai-completions", apiKey: key,
      models: extra.models.map(model => ({ id: model.id, name: model.name, input: model.image ? ["text", "image"] : ["text"], reasoning: model.reasoning,
        contextWindow: model.context, maxTokens: Math.min(model.output, Math.floor(model.context / 2)), cost: { input: model.cost.input, output: model.cost.output, cacheRead: 0, cacheWrite: 0 } })) });
  }
  // pi's built-in catalog can lag behind models.dev: add the chat models it does not list yet for the same provider
  for (const row of modelsDevFor(piIds)) {
    const existing = models.getAllModels(row.id), openai = models.getModelsOfType("chat", row.id).filter(model => model.api === "openai-completions");
    const baseUrl = models.getProvider(row.id)?.baseUrl?.replace(/\/+$/, "");
    if (!openai.length || !baseUrl || row.api.replace(/\/+$/, "") !== baseUrl) continue;
    const known = new Set(existing.map(model => model.id));
    const additions = row.models.filter(model => !known.has(model.id));
    if (!additions.length) continue;
    const score = (model: typeof openai[number], wanted: ExtraModel) => (model.reasoning === wanted.reasoning ? 4 : 0)
      + (model.input.includes("image") === wanted.image ? 2 : 0)
      + (wanted.efforts?.length && (model.compat as { supportsReasoningEffort?: boolean } | undefined)?.supportsReasoningEffort ? 4 : 0);
    models.registerProvider(row.id, { models: [...existing.map(model => ({ ...model })), ...additions.map(model => {
      // inherit the wire API, base URL and compatibility flags from the closest model pi already lists
      const sibling = [...openai].sort((a, b) => score(b, model) - score(a, model))[0];
      const contextWindow = Math.max(4096, Math.floor(model.context)), maxTokens = Math.max(1, Math.min(Math.floor(model.output), contextWindow));
      const thinkingLevelMap = thinkingLevels(model);
      return { id: model.id, name: model.name, api: "openai-completions", baseUrl: sibling.baseUrl,
        input: model.image ? ["text", "image"] : ["text"], reasoning: model.reasoning, contextWindow, maxTokens,
        cost: { input: model.cost.input, output: model.cost.output, cacheRead: model.cacheRead ?? 0, cacheWrite: model.cacheWrite ?? 0 },
        ...(thinkingLevelMap ? { thinkingLevelMap } : {}), ...(sibling.compat ? { compat: sibling.compat } : {}),
        ...(sibling.inputLimits && model.image ? { inputLimits: sibling.inputLimits } : {}) } satisfies ChatModelConfig;
    })] as ProviderModelConfig[] });
  }
  if (ember) models.registerProvider("ember", { baseUrl: emberUrl(), api: "openai-completions", apiKey: ember,
    models: [{ id: "ember", name: "Ember", input: ["text", "image"], reasoning: false, contextWindow: 272_000, maxTokens: 16_384,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] });
  // Charm Hyper speaks OpenAI's chat API; its Prism models as Charm lists them
  if (config.charm) models.registerProvider("charm", { baseUrl: "https://hyper.charm.land/v1", api: "openai-completions", apiKey: keyOf(config, "charm")!,
    models: ([["prism-flash", "Prism Flash", 0.33, 1.31, 0.03], ["prism-core", "Prism Core", 1.7, 5, 0.16], ["prism", "Prism", 2.2, 11, 0.22]] as const).map(([id, name, input, output, cacheRead]) =>
      ({ id, name, input: ["text", "image"], reasoning: false, contextWindow: 1_000_000, maxTokens: 131_072, cost: { input, output, cacheRead, cacheWrite: 0 } })) });
  // fed first, so keys and sign-ins count toward the pool's members
  for (const [id, value] of Object.entries(config)) {
    if (!isCustom(id) || !value || typeof value !== "object") continue;
    const custom = value as Custom;
    models.registerProvider(id, { baseUrl: custom.baseUrl, api: "openai-completions", apiKey: custom.apiKey ?? "ryoni-custom",
      models: custom.models.map(modelId => ({ id: modelId, name: modelId, input: custom.image ? ["text", "image"] : ["text"], reasoning: false, contextWindow: custom.contextWindow,
        maxTokens: Math.min(16_384, Math.floor(custom.contextWindow / 2)), cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } })) });
  }
  feedPool(models, config);
  const pool = await poolModelsFor(), mine = await localModels(), own = localPick(mine);
  // one model in the picker; the gateway on loopback picks the provider behind it
  // other programs ask it for the model on this computer too
  const gateway = pool.length || own ? await startPool() : undefined;
  if (gateway && pool.length) models.registerProvider("pool", { baseUrl: gateway, api: "openai-completions", apiKey: readPool().token,
    models: pool.map(({ id, name, context }) => ({ id, name, input: ["text" as const], reasoning: false, contextWindow: context, maxTokens: 16_384,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      compat: { supportsStore: false, supportsDeveloperRole: false, supportsReasoningEffort: false, maxTokensField: "max_tokens" as const, sendSessionAffinityHeaders: true } })) });
  if (config.local) {
    const { baseUrl, model, contextWindow } = config.local;
    // OpenAI-compatible clients require a nonempty key even on unauthenticated loopback servers.
    models.registerProvider("local", { baseUrl, api: "openai-completions", apiKey: "ryoni-local",
      models: [{ id: model, name: model, input: ["text"], reasoning: false, contextWindow, maxTokens: Math.min(4096, Math.floor(contextWindow / 8)),
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] });
  }
  // the address is filled in when an answer needs it: the engine starts then, not before
  for (const id of [thisComputer, ollamaCloud]) {
    const rows = mine.filter(row => !!row.cloud === (id === ollamaCloud));
    if (rows.length) models.registerProvider(id, { baseUrl: "http://127.0.0.1/v1", api: "openai-completions", apiKey: "ryoni-local", models: [
      // Ryoni Local reads pictures and thinks as the model behind it does
      ...own && id === thisComputer ? [{ ...offered(own), id: ryoniLocal.id, name: poolModels.local.name }] : [], ...rows.map(offered)] });
  }
  return models;
}

/** Ask an OpenAI-compatible server which models it serves, for the custom provider form. */
export async function fetchModels(baseUrl: unknown, apiKey?: unknown): Promise<string[]> {
  const url = typeof baseUrl === "string" && baseUrl.trim().length <= 2048 && URL.parse(baseUrl.trim());
  if (!url || !["http:", "https:"].includes(url.protocol) || !url.hostname || url.username || url.password || url.search || url.hash)
    throw new OmpError("Enter a complete HTTP or HTTPS base URL first.");
  const key = string(apiKey)?.trim();
  if (key) rememberSecret(key);
  let reply: Response;
  try {
    reply = await fetch(url.href.replace(/\/+$/, "") + "/models", { headers: key ? { authorization: `Bearer ${key}` } : undefined, signal: AbortSignal.timeout(20_000) });
  } catch { throw new OmpError("Could not reach the server. Check the URL and that it is running."); }
  if (reply.status === 401 || reply.status === 403) throw new OmpError("The server refused the key. Check the API key.");
  if (!reply.ok) throw new OmpError(`The server answered ${reply.status} for /models. Type the model IDs instead.`);
  let body: unknown;
  try {
    const text = await reply.text();
    if (text.length > 4_000_000) throw new Error();
    body = JSON.parse(text);
  } catch { throw new OmpError("The server did not answer with a model list. Type the model IDs instead."); }
  const items = list(record(body).data).length ? list(record(body).data) : list(record(body).models);
  const ids = [...new Set(items.map(item => typeof item === "string" ? item.trim() : string(record(item).id)?.trim())
    .filter((id): id is string => !!id && /^[^\s\x00-\x1f\x7f]{1,240}$/.test(id)))].sort();
  if (!ids.length) throw new OmpError("The server listed no models. Type the model IDs instead.");
  return ids.slice(0, 400);
}

// the model a provider opens with; any other starts at its newest
const preferred: Record<string, string> = { pool: "free", ember: "ember", anthropic: "claude-sonnet-5-5", google: "gemini-flash-latest",
  openrouter: "~anthropic/claude-sonnet-latest", mistral: "mistral-medium-latest", deepseek: "deepseek-flash", charm: "prism-flash",
  "github-copilot": "claude-sonnet-5.5", [thisComputer]: ryoniLocal.id };

// Keys and sign-ins also serve the model pool's paid lane. Gateway: requests pass through Ryoni's
// local OpenAI-compatible gateway. A subscription never does: its own client calls it directly.
// Ember is no member, by name or by its address saved as a custom server: it works in Ryoni and Ryoku only.
const gatewayBase: Record<string, string> = { anthropic: "https://api.anthropic.com/v1", google: "https://generativelanguage.googleapis.com/v1beta/openai",
  openai: "https://api.openai.com/v1", mistral: "https://api.mistral.ai/v1", xai: "https://api.x.ai/v1" };
function feedPool(models: Awaited<ReturnType<typeof runtime>>, config: Providers) {
  const subscribed = new Set(signedIn());
  const ids = [...new Set([...providerIds(config), ...subscribed])].filter(id => !["local", "pool", "ember"].includes(id)
    && !(isCustom(id) && (config[id] as Custom).baseUrl.startsWith(emberUrl())));
  setPaid(ids.map(id => {
    const custom = isCustom(id) ? config[id] as Custom : undefined;
    const listed = models.getModels(id), first = preferred[id];
    const sorted = newestFirst(listed).sort((a, b) => Number(b.id === first) - Number(a.id === first));
    const keyed = custom ? !!custom.apiKey : !!keyOf(config, id) && config[id] !== "account";
    const compatible = custom ? custom.baseUrl : gatewayBase[id] ?? listed.find(model => model.api === "openai-completions")?.baseUrl;
    return { id, name: custom?.name ?? models.getProvider(id)?.name ?? ryoniProviders[id as keyof typeof ryoniProviders] ?? id, subscription: subscribed.has(id) && !keyed,
      keyless: custom ? !custom.apiKey : undefined,
      gateway: (keyed || custom) && compatible && !/[{}]/.test(compatible) ? compatible : undefined,
      models: sorted.map(model => ({ id: model.id, name: model.name, context: model.contextWindow, image: model.input.includes("image") })) };
  }));
}

/** Every provider Ryoni can use, for Settings › Models. */
export async function catalog(): Promise<CatalogEntry[]> {
  const config = readProviders(), subscribed = new Set(signedIn()), models = await runtime(config);
  // the first time, OpenCode's list is still downloading: wait for it rather than show half the providers
  await modelsDevReady();
  const piIds = new Set(models.getProviders().map(item => item.id));
  const entry = (id: string, name: string, rest: Partial<CatalogEntry> & Pick<CatalogEntry, "key" | "models" | "source">): CatalogEntry =>
    ({ id, name, connected: id in config || subscribed.has(id), signedIn: subscribed.has(id) || undefined, featured: featured.has(id) || undefined, signup: signup[id], ...rest });
  return [
    entry("ember", "Ryoku Ember", { key: false, models: 1, source: "ryoni", featured: true, connected: !!config.ember }),
    ...models.getProviders().filter(item => !needsMore.has(item.id) && !freeTwin[item.id] && item.id !== "pool" && item.id !== "ember" && item.id !== "local" && !fromLocal(item.id) && !isCustom(item.id))
      .map(item => entry(item.id, item.name, { key: !!item.auth?.apiKey, subscription: item.auth?.oauth?.isSubscription ? item.auth.oauth.name : undefined,
        models: models.getModels(item.id).length, source: "pi" })),
    ...extraProviders(piIds).map(item => entry(item.id, item.name, { key: true, models: item.models.length, source: "models.dev", signup: item.doc })),
    ...providerIds(config).filter(isCustom).map(id => {
      const custom = config[id] as Custom;
      return entry(id, custom.name, { key: false, models: custom.models.length, source: "ryoni", custom: true, baseUrl: custom.baseUrl });
    }),
    entry("local", "Local server", { key: false, models: config.local ? 1 : 0, source: "ryoni", featured: true }),
  ];
}

// the pi TUI's keys and sign-ins, brought over the first time Ryoni looks
const importPi = () => importPiSignIns({ from: join(homedir(), ".pi", "agent", "auth.json"), marker: join(agentDir, ".pi-imported"), store: signIns,
  saveKey: (provider, apiKey) => { if (providerId(provider)) changeProvider({ op: "harness-connect", id: "ryoni", provider, apiKey }); } })
  .catch(() => []);

export async function probe(): Promise<HarnessProbe> {
  try {
    await importPi();
    const config = readProviders(), own = [...new Set([...providerIds(config), ...signedIn()])];
    // with nothing but Ember or a model here there is no paid provider either: name that, or a chosen Ryoni Paid is never judged
    if (!own.length && !localConfigured() && !(await poolModelsFor()).length) { setPaid([]); return { installed: true, connections: [], models: [] }; }
    const [catalog, { getSupportedThinkingLevels, clampThinkingLevel }] = await Promise.all([runtime(config), loadModels()]);
    if (config.ember) await checkEmber();
    const pooled = !!(await poolModelsFor()).length, usable = config.ember && emberUsable();
    // with no pool, Ember opens new chats before a key that bills per reply, unless the server refused it
    const opensEmber = usable || (!pooled && usable !== false);
    // alone, Ryoni Local opens new chats; beside a key or a plan someone chose, it waits to be picked
    const connections = [...pooled ? ["pool"] : [], ...own, ...[thisComputer, ollamaCloud].filter(id => catalog.getModels(id).length)].sort((a, b) => usable === false ? Number(a === "ember") - Number(b === "ember") : 0) as RyoniProvider[];
    const models = connections.flatMap(provider => {
      const first = provider === "local" ? config.local?.model : preferred[provider];
      return newestFirst(catalog.getModels(provider)).map(model => ({
        provider, id: model.id, name: model.name, context: model.contextWindow, cost: { input: model.cost.input, output: model.cost.output },
        // read off the model itself, so a model that starts seeing pictures changes the page by itself
        image: model.input.includes("image"),
        default: (opensEmber && catalog.getModel("ember", "ember") ? provider === "ember" : pooled || own.length ? provider === "pool" && model.id === "auto" : isRyoniLocal(provider, model.id)) || undefined,
        efforts: model.reasoning ? getSupportedThinkingLevels(model) : [],
        effort: model.reasoning ? clampThinkingLevel(model, "medium") : undefined,
      })).sort((a, b) => Number(b.id === first) - Number(a.id === first));
    });
    // Ember signed out in Ryoku Hub: show it as not connected rather than empty
    return { installed: true, connections: connections.filter(id => id !== "ember" || models.some(model => model.provider === "ember")), models,
      emberNote: config.ember ? emberState.note : undefined };
  } catch (error) {
    return { installed: true, models: [], problem: error instanceof OmpError ? error.message : "The built-in harness could not load. Update or reinstall Ryoni." };
  }
}

// the providers saved in Ryoni's settings, by id
export const connectedProviders = (): string[] => [...new Set([...poolConfigured() ? ["pool"] : [], ...providerIds(readProviders()), ...signedIn(), ...localConfigured() ? [thisComputer, ollamaCloud] : []])];

// pi-ai 1.10 subtracts 4096 tokens even for a 4K request. Keep one eighth as
// headroom on loopback. Only the transport sees the adjustment, never compaction.
const roomy = <T extends { contextWindow: number }>(target: T): T => target.contextWindow >= 32768 ? target
  : { ...target, contextWindow: target.contextWindow + 4096 - Math.floor(target.contextWindow / 8) };

/** What a pool that failed says to someone who has Ember. */
export const emberHint = "Ryoku Ember is not part of Ryoni Auto, Free or Paid. Choose it in the model menu to use your plan.";

/** `say` hears what a model on this computer is waiting for, like being loaded. `code` puts an end to its long thinking.
 * `task` keeps the pool's members it began with: one turned on meanwhile is not asked in it.
 * `emberStop` is the sentence work holding an Ember model reads when Ember is turned off under it; a computer task says its own. */
export async function selectedModel(asked?: Choice, effort?: string, say?: (text?: string) => void, code = false, emberStop = emberStopped, task?: { members?: PoolMembers; pictures?: string[] }) {
  const config = readProviders(), choice = asked && renamedLocal(asked), own = isRyoniLocal(choice?.provider, choice?.id);
  const connect = "Connect a provider in Settings › Models and choose a model.";
  // asked for Ember after the no: read the stop sentence, not "connect a provider"
  if (choice?.provider === "ember" && emberTurnedOff() && !connectedProviders().includes("ember")) throw new EmberOff(emberStop);
  // whether the pool can serve is known only once the runtime has fed it
  if (!choice || choice.provider !== "pool" && !own && !connectedProviders().includes(choice.provider)) throw new OmpError(connect);
  const modelRuntime = await runtime(config);
  const ember = modelRuntime.getModel("ember", "ember");
  const model = modelRuntime.getModel(choice.provider, choice.id) ?? (emberStandsIn(choice.provider, choice.id) ? ember : undefined);
  if (!model) throw new OmpError(own ? "No model on this computer is turned on. Add one in Settings › Local models." : choice.provider === "pool" ? choice.id === "paid" ? noPaidProvider : connect : fromLocal(choice.provider) ? "This model is turned off, or no longer on this computer. Look in Settings › Local models, or choose another one." : "Choose an available model for Ryoni.");
  const provider = model.provider as RyoniProvider;
  // a subscription signed in from Settings wins over a saved key
  const key = keyOf(config, provider);
  if (provider !== "local" && provider !== "ember" && provider !== "pool" && key && !signedIn().includes(provider)) await modelRuntime.setRuntimeApiKey(provider, key);
  else if (provider === "pool") {
    // members marked direct (every subscription) are called by their own client, never the gateway
    const stream = modelRuntime.streamSimple.bind(modelRuntime);
    for (const [id, key] of Object.entries(config)) if (typeof key === "string" && key !== "account" && id !== "local" && !signedIn().includes(id) && modelRuntime.getProvider(id))
      await modelRuntime.setRuntimeApiKey(id, key).catch(() => undefined);
    const { createAssistantMessageEventStream } = await loadModels();
    if (task) {
      task.members ??= poolMembers(choice.id);
      // fixed when the task begins: a yes given meanwhile waits for the next one
      task.pictures ??= visionSettings().agreed.filter(key => key.startsWith("pool."));
    }
    const granted = new Set(task?.pictures ?? []);
    // a yes taken back counts at once, so this reads the settings again every step
    const allowed = task && ((provider: string) => granted.has(`pool.${provider}`) && visionSettings().agreed.includes(`pool.${provider}`));
    modelRuntime.streamSimple = (target, context, options) => target.provider !== "pool" ? stream(target, context, options)
      : failover({ target, context, options, stream, steps: poolChain(target.id, task?.members, allowed), hint: ember && emberUsable() !== false ? emberHint : undefined, model: (id: string, modelId: string) => modelRuntime.getModel(id, modelId), create: createAssistantMessageEventStream });
  }
  else if (provider === "ember") {
    const stream = modelRuntime.streamSimple.bind(modelRuntime), auto = !!modelRuntime.getModel("pool", "auto");
    const { createAssistantMessageEventStream } = await loadModels();
    modelRuntime.streamSimple = (target, context, options) => {
      if (target.provider !== "ember") return stream(target, context, options);
      // after the no nothing goes to Ember; the caller reads the stop sentence as a failed answer
      if (!connectedProviders().includes("ember")) {
        const out = createAssistantMessageEventStream();
        out.push({ type: "error", reason: "error", error: { role: "assistant", content: [], api: target.api, provider: target.provider,
          model: target.id, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          stopReason: "error", timestamp: Date.now(), errorMessage: emberStop } });
        out.end();
        return out;
      }
      const events = stream(target, context, { ...options, headers: { ...options?.headers, ...(emberMark ? emberJob : {}), ...markHeader() } });
      const out = createAssistantMessageEventStream();
      void (async () => {
        for await (const event of events) {
          // told before the caller hears the step ended, so it can wait for the number
          if (event.type === "done" || event.type === "error") emberSteps.done?.();
          out.push(event.type === "error" ? { ...event, error: { ...event.error, errorMessage: emberProblem(event.error.errorMessage, auto) } } : event);
        }
        out.end();
      })();
      return out;
    };
  }
  else if (fromLocal(provider)) {
    const here = own ? localPick(await localModels()) : undefined;
    const stream = modelRuntime.streamSimple.bind(modelRuntime);
    const { createAssistantMessageEventStream, getSupportedThinkingLevels } = await loadModels(), least = getSupportedThinkingLevels(model)[0], settled = thinkingLimit();
    modelRuntime.streamSimple = (target, context, options) => {
      if (!fromLocal(target.provider)) return stream(target, context, options);
      const level = options?.reasoning, limited = code && (level === "low" || level === "medium") && level !== least;
      const out = createAssistantMessageEventStream();
      void (async () => {
        let used: Used | undefined;
        try {
          used = await useModel(isRyoniLocal(target.provider, target.id) ? here!.id : target.id, options?.signal, say);
          const { model: id, url: baseUrl, key: apiKey } = used, ask = (said: typeof context, how = options) => stream({ ...roomy(target), id, baseUrl }, said, { ...how, apiKey });
          // High and above think as long as they like
          for await (const event of limited ? settled(ask, context, options, least === "off" ? undefined : least) : ask(context))
            // the chat keeps Ryoni Local, and the line under the reply names the model that answered, as for the rest of the pool
            out.push(here && event.type === "done" ? { ...event, message: { ...event.message, model: target.id, responseModel: `pool:${thisComputer}/${here.name}` } } : event);
        } catch (error) {
          const reason = options?.signal?.aborted ? "aborted" as const : "error" as const;
          out.push({ type: "error", reason, error: { role: "assistant", content: [], api: target.api, provider: target.provider, model: target.id, stopReason: reason, timestamp: Date.now(),
            usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
            errorMessage: reason === "aborted" ? "Cancelled." : error instanceof Error ? error.message : "The local model did not answer." } });
        } finally { used?.done(); out.end(); }
      })();
      return out;
    };
  }
  else if (model.contextWindow < 32768) {
    const stream = modelRuntime.streamSimple.bind(modelRuntime);
    modelRuntime.streamSimple = (target, context, options) => stream(target.provider === "local" ? roomy(target) : target, context, options);
  }
  const { getSupportedThinkingLevels, clampThinkingLevel } = await loadModels();
  const thinkingLevel = model.reasoning ? getSupportedThinkingLevels(model).find(level => level === effort) ?? clampThinkingLevel(model, "medium") : "off";
  return { model, modelRuntime, thinkingLevel };
}
