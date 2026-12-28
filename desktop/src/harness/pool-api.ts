import { isRyoniDefault, ryoniProviders } from "./harness-api";
import { isRyoniLocal, localLabel, thisComputer } from "./local-api";
// The model pool: one model in every picker, served by Ryoni's local gateway, which tries the
// providers below in the owner's order and moves on, unseen, when one fails or runs out.

export type PoolTier = "free" | "paid";
export type PoolModelId = "free" | "auto" | "paid" | "local";

export interface PoolCatalogModel { id: string; name: string; context: number; /** reads pictures, as far as we know */ image?: boolean }
export interface PoolCatalogProvider {
  id: string;
  name: string;
  tier: PoolTier;
  baseUrl: string;
  /** where a free key comes from */
  signup?: string;
  /** what the free tier gives, in a few words */
  allowance?: string;
  /** requests a day the free tier allows, when the provider does not say in its headers */
  daily?: number;
  /** models to start with, before Ryoni has read the provider's own list */
  models: PoolCatalogModel[];
  /** free models change every few weeks: these patterns rank what the provider lists today, best first */
  prefer?: string[];
  /** works with no key at all */
  keyless?: boolean;
  /** the key is Ryoni's own saved provider key, not one typed here */
  ryoni?: string;
  /** signed in with a subscription: only its own client calls it */
  subscription?: boolean;
}

const m = (id: string, name: string, context: number): PoolCatalogModel => ({ id, name, context });

// Free tiers as of December 2026 (GitHub Models, SambaNova and OpenCode Zen's free models are gone)
export const poolCatalog: PoolCatalogProvider[] = [
  { id: "cerebras", name: "Cerebras", tier: "free", baseUrl: "https://api.cerebras.ai/v1", signup: "https://cloud.cerebras.ai/",
    allowance: "Fastest. About 2,400 requests a day, 30K tokens a minute",
    models: [m("gpt-oss-120b", "GPT-OSS 120B", 65_536), m("qwen-3.8-27b", "Qwen 3.8 27B", 65_536)], prefer: ["gpt-oss-120b", "qwen", "glm", "inkling"] },
  { id: "groq", name: "Groq", tier: "free", baseUrl: "https://api.groq.com/openai/v1", signup: "https://console.groq.com/keys",
    allowance: "Fast. 1,000 requests a day per model",
    models: [m("openai/gpt-oss-120b", "GPT-OSS 120B", 131_072), m("qwen/qwen3.8-27b", "Qwen 3.8 27B", 131_072)],
    prefer: ["gpt-oss-120b", "qwen", "kimi", "llama-3.3-70b", "llama-4", "gpt-oss-20b"] },
  { id: "gemini", name: "Google AI Studio", tier: "free", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    signup: "https://aistudio.google.com/apikey", allowance: "1M context. 500 requests a day on Flash-Lite", daily: 500,
    models: [m("gemini-3.1-flash-lite", "Gemini 3.1 Flash-Lite", 1_048_576), m("gemini-3-flash", "Gemini 3 Flash", 1_048_576)],
    prefer: ["gemini-3\\.\\d+-flash-lite$", "gemini-3-flash$", "gemini-\\d.*flash-lite$", "gemini-\\d.*flash$"] },
  { id: "nvidia", name: "NVIDIA NIM", tier: "free", baseUrl: "https://integrate.api.nvidia.com/v1", signup: "https://build.nvidia.com/settings/api-keys",
    allowance: "Big open models. 40 requests a minute",
    models: [m("moonshotai/kimi-k3.1-pro", "Kimi K3.1 Pro", 262_144), m("z-ai/glm-5.3-flash", "GLM 5.3 Flash", 131_072)],
    prefer: ["kimi", "glm-5", "qwen4", "nemotron-3-ultra", "minimax", "step-5", "deepseek"] },
  { id: "openrouter-free", name: "OpenRouter free", tier: "free", baseUrl: "https://openrouter.ai/api/v1",
    signup: "https://openrouter.ai/keys", allowance: "Free models. 50 requests a day, 1,000 after a $10 top-up",
    models: [m("z-ai/glm-5.3:free", "GLM 5.3", 1_048_576), m("openrouter/free", "OpenRouter Free router", 200_000)],
    prefer: ["glm-5", "nemotron-3-ultra", "qwen", "gpt-oss", "deepseek", "kimi", "nemotron-3.5-super", "openrouter/free"] },
  { id: "mistral-free", name: "Mistral", tier: "free", baseUrl: "https://api.mistral.ai/v1", signup: "https://console.mistral.ai/api-keys",
    allowance: "Free Experiment plan. 1 request a second",
    models: [m("mistral-medium-latest", "Mistral Medium", 131_072), m("mistral-small-latest", "Mistral Small", 131_072)],
    prefer: ["mistral-medium-latest", "devstral", "mistral-small-latest", "magistral-medium-latest", "codestral-latest"] },
  { id: "codestral", name: "Codestral", tier: "free", baseUrl: "https://codestral.mistral.ai/v1", signup: "https://console.mistral.ai/codestral",
    allowance: "Code model. 2,000 requests a day", daily: 2000, models: [m("codestral-latest", "Codestral", 262_144)], prefer: ["codestral-latest"] },
  { id: "zai", name: "Z.ai", tier: "free", baseUrl: "https://api.z.ai/api/paas/v4", signup: "https://z.ai/manage-apikey/apikey-list",
    allowance: "GLM Flash is free", models: [m("glm-4.7-flash", "GLM 4.7 Flash", 131_072)], prefer: ["glm-\\d.*flash"] },
  { id: "ollama-cloud", name: "Ollama Cloud", tier: "free", baseUrl: "https://ollama.com/v1", signup: "https://ollama.com/settings/keys",
    allowance: "Hourly and weekly free usage",
    models: [m("gpt-oss:120b", "GPT-OSS 120B", 131_072), m("qwen3-coder:480b", "Qwen3 Coder 480B", 262_144)], prefer: ["gpt-oss:120b", "qwen3-coder", "kimi", "glm", "deepseek"] },
  { id: "cohere", name: "Cohere", tier: "free", baseUrl: "https://api.cohere.ai/compatibility/v1", signup: "https://dashboard.cohere.com/api-keys",
    allowance: "Trial key. 1,000 requests a month", models: [m("command-a-03-2025", "Command A", 262_144)], prefer: ["command-a"] },
  { id: "kilo", name: "Kilo Gateway", tier: "free", keyless: true, baseUrl: "https://api.kilo.ai/api/gateway", signup: "https://app.kilo.ai/",
    allowance: "No key needed. 200 requests an hour", models: [m("kilo-auto/free", "Kilo Auto Free", 256_000)], prefer: ["kilo-auto/free"] },

];

// names of paid members, learned from the pool's status, for routes the static catalog lacks
export const learnedNames = new Map<string, string>();
export interface RouteParts { provider: string; model?: string; cost: string }
/** "pool:cerebras/gpt-oss-120b", the route a pool reply came from, as Cerebras / GPT-OSS 120B / free. */
export function routeParts(id: string): RouteParts | undefined {
  // Only a route names a provider and a model. A chosen pool model ("pool:auto") is not one.
  if (!id.startsWith("pool:")) return undefined;
  const [providerId, ...rest] = id.replace(/^pool:/, "").split("/");
  if (!providerId) return undefined;
  const model = rest.join("/");
  const provider = poolCatalog.find(item => item.id === providerId);
  const name = provider?.name ?? learnedNames.get(providerId) ?? ryoniProviders[providerId as keyof typeof ryoniProviders] ?? providerId;
  // pool.ts takes its free members from this catalog and nothing else: any other member is one of
  // the owner's own accounts, and only those pay per reply. Ember left the pool; old chats name it.
  const cost = provider || providerId === thisComputer ? "free" : providerId === "ember" ? "your plan" : "paid key";
  // A one-model route, or one whose model is the provider itself (Ember), says it all with the name.
  const named = provider?.models.length === 1 ? undefined
    : provider?.models.find(item => item.id === model)?.name ?? (model === providerId ? undefined : model);
  return { provider: name, model: named || undefined, cost };
}

/** The same route as one line: "Cerebras · GPT-OSS 120B · free". */
export function routeLabel(id: string) {
  const parts = routeParts(id);
  return parts && [parts.provider, parts.model, parts.cost].filter(Boolean).join(" · ");
}

/** Ryoni Auto, Free, Paid or Local, when the choice is one of them. */
export const poolModelOf = (provider: string, id: string): PoolModelId | undefined =>
  isRyoniLocal(provider, id) ? "local" : provider === "pool" && Object.hasOwn(poolModels, id) ? id as PoolModelId : undefined;

/** Pickers show the chosen pool. A completed reply may also name the actual provider and model. */
export function modelLabel(provider: string, id: string) {
  if (id.startsWith("pool:")) return routeLabel(id) || id.slice(5);
  const own = poolModelOf(provider, id);
  if (own) return poolModels[own].name;
  if (provider === "ember" && id === "ember") return "Ryoku Ember";
  if (isRyoniDefault(provider, id)) return "Ryoni default";
  if (provider === thisComputer) return localLabel(id);
  return id;
}

export const poolModels: Record<PoolModelId, { name: string; tiers: PoolTier[]; blurb: string }> = {
  free: { name: "Ryoni Free", tiers: ["free"], blurb: "Only the free providers you turned on, within their limits. Never charges you." },
  auto: { name: "Ryoni Auto", tiers: ["free", "paid"], blurb: "Free providers first. A paid one you turned on answers only when no free one can." },
  paid: { name: "Ryoni Paid", tiers: ["paid"], blurb: "Your paid keys, in your order." },
  // no tier: it never goes to a provider, and nothing stands in for it
  local: { name: "Ryoni Local", tiers: [], blurb: "A model on this computer. Free, private, and works offline." },
};

// one sentence, read by the engine and the page alike: the failed task, the ask, the settings row
export const paidEmptyNote = "Ryoni Paid has no paid provider on. Add one in Ryoni Settings, or choose another model for computer use.";
export const freeEmptyNote = "Ryoni Free has no free provider on. Add one in Ryoni Settings, or choose another model for computer use.";

export interface PoolMemberStatus {
  id: string;
  name: string;
  tier: PoolTier;
  on: boolean;
  /** Ryoni calls it with its own client instead of through the gateway */
  direct: boolean;
  subscription?: boolean;
  /** it can go through the gateway, so other tools can use it */
  gateway: boolean;
  /** a key is saved here, or Ryoni has one for this provider */
  keyed: boolean;
  /** the endpoint needs no API key */
  keyless?: boolean;
  models: string[];
  /** what the provider offers today, best first */
  available: PoolCatalogModel[];
  /** cooling down until, ms since epoch */
  until?: number;
  state: "ready" | "cooling" | "off" | "no-key" | "rejected";
  reason?: string;
  latency?: number;
  today: { requests: number; input: number; output: number; failures: number; served: number };
  /** what the provider says is left, from its own headers or key endpoint */
  left?: { label: string; remaining: number; limit?: number; resetAt?: number }[];
}

export interface PoolAttempt { provider: string; model: string; status: number | "network" | "timeout"; ms: number; error?: string }
export interface PoolLogEntry {
  id: string; at: number; model: PoolModelId; ms: number; ok: boolean;
  provider?: string; served?: string; input?: number; output?: number; attempts: PoolAttempt[];
}

export interface PoolStatus {
  url?: string;
  token?: string;
  running: boolean;
  order: string[];
  members: PoolMemberStatus[];
  log: PoolLogEntry[];
  totals: { requests: number; rescued: number; input: number; output: number; since: number };
}

export type PoolRequest =
  | { op: "pool" }
  | { op: "pool-set"; provider: string; key?: string; on?: boolean; models?: string[]; forget?: boolean; direct?: boolean }
  | { op: "pool-order"; order: string[] }
  | { op: "pool-test"; provider?: string; model?: PoolModelId };

export interface PoolReply {
  pool?: PoolStatus;
  poolTest?: { ok: boolean; text?: string; provider?: string; model?: string; ms: number; attempts: PoolAttempt[] };
}
