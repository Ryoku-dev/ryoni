export const harnessIds = ["ryoni", "omp", "claude", "codex", "opencode", "pi", "little-coder", "acp"] as const;
export type HarnessId = typeof harnessIds[number];

export const harnessNames: Record<HarnessId, string> = {
  omp: "OMP", ryoni: "Ryoni", claude: "Claude Code", codex: "Codex", opencode: "OpenCode", pi: "Pi", "little-coder": "little-coder", acp: "ACP agents",
};

/** Ember is never in the pool. Connected, it still answers a choice of Ryoni Auto that has no provider
 *  left. Ryoni Free, Paid and Local stay without: each one says who may answer. */
export const emberStandsIn = (provider: string, id: string) => provider === "pool" && !["free", "paid", "local"].includes(id);
/** What stands in a chat, a bot and its scheduled work while Ryoni Paid has nobody to ask. */
export const noPaidProvider = "Ryoni Paid has no paid provider on. Add one in Settings › Models, or choose another model from the model menu.";

/** The bot default nobody has touched: Ember while the account can use it, otherwise Ryoni Auto.
 *  It has an id of its own, so a person who picks Ryoni Auto keeps Ryoni Auto. */
export const isRyoniDefault = (provider: string, id: string) => provider === "pool" && id === "default";

// what the plan behind the Ember provider gives, for people who have no plan yet
export const emberPlanPage = "https://ai.ryoku.dev/pricing";
/** What Ryoni's Ember row can say about this account, from `ryoku-hub account status`. */
export type EmberOffer = "signed-out" | "no-plan" | "ready" | "off" | "unknown";
/** The account server's sentence for a chat that asked Ember on free asks. It is an answer, not a fault, and stands as it was sent.
 * ponytail: known by its first words, as chat errors are plain text; carry the reason with them if a second one needs this. */
export const freeAsksAnswer = (text = "") => /^(?:Ryoni: )?(Free asks are for asking in Ryoku.s apps\b.*)$/s.exec(text)?.[1];
export const ryoniProviders: Record<string, string> = {
  pool: "Ryoni", ember: "Ryoku Ember", openai: "OpenAI", anthropic: "Anthropic", google: "Google", openrouter: "OpenRouter",
  mistral: "Mistral", deepseek: "DeepSeek", charm: "Charm Hyper", "openai-codex": "ChatGPT (Codex)", local: "Local server",
  "this-computer": "This computer", "ollama-account": "Ollama’s cloud",
};
// subscriptions signed in from Settings instead of an API key
export const signInProviders: Partial<Record<string, string>> = { anthropic: "Sign in with Claude", openai: "Sign in with ChatGPT" };
export interface SignIn { provider: string; state: "waiting" | "done" | "failed"; url?: string; needsCode?: boolean; message?: string; userCode?: string }
// any provider in Ryoni's catalog; the names above are the ones Ryoni knew before the catalog
export type RyoniProvider = string;

/** An agent added under ACP agents: Ryoni runs its command and speaks the Agent Client Protocol with it. */
export interface AcpAgent {
  id: string; name: string; command: string; args: string[]; env?: Record<string, string>; registry?: string;
  /** the models the agent offered when it last opened a session, and the one it starts with */
  models?: { id: string; name: string }[]; current?: string;
}
/** One agent from the public ACP registry, and how it starts on this computer. */
export interface AcpRegistryEntry {
  id: string; name: string; description?: string; version?: string;
  launch?: { command: string; args: string[]; env?: Record<string, string> };
  /** no command here yet: a checked download comes first */
  download?: { archive: string; sha256: string; cmd: string; args: string[]; env?: Record<string, string> };
}

/** One provider Ryoni can answer with, as Settings › Models lists it. */
export interface CatalogEntry {
  id: string;
  name: string;
  /** takes an API key */
  key: boolean;
  /** signs in with a subscription; the words pi uses for it */
  subscription?: string;
  /** how many chat models it offers */
  models: number;
  /** ryoni: Ember and a local server; pi: the catalog OMP uses; models.dev: the OpenAI-compatible ones OpenCode lists */
  source: "ryoni" | "pi" | "models.dev";
  /** where to make a key */
  signup?: string;
  /** a popular one, shown before searching */
  featured?: boolean;
  /** a custom OpenAI-compatible endpoint the owner added by URL */
  custom?: boolean;
  baseUrl?: string;
  connected: boolean;
  /** signed in with a subscription rather than a key */
  signedIn?: boolean;
}

export const isHarness = (value: unknown): value is HarnessId => harnessIds.includes(value as HarnessId);

export interface HarnessModel {
  provider: string;
  id: string;
  name?: string;
  efforts?: string[];
  effort?: string;
  default?: boolean;
  context?: number;
  /** US dollars per million tokens, when the catalogue knows them. */
  cost?: { input: number; output: number };
  /** Whether this model can see a picture, read off the model itself. */
  image?: boolean;
}

export interface HarnessStatus {
  id: HarnessId;
  installed: boolean;
  version?: string;
  /** undefined means the program does not say. */
  signedIn?: boolean;
  account?: string;
  connections?: RyoniProvider[];
  /** Ember is on, but the account server says it cannot answer now, and why. */
  emberNote?: string;
  models: HarnessModel[];
  problem?: string;
  enabled: boolean;
  checkedAt: number;
  install?: string;
  signIn?: string;
}

export type HarnessRequest =
  | { op: "harnesses"; refresh?: boolean }
  | { op: "harness-connect"; id: "ryoni"; provider: RyoniProvider; apiKey?: string; baseUrl?: string; model?: string; models?: string[]; name?: string; contextWindow?: number; image?: boolean }
  | { op: "harness-disconnect"; id: "ryoni"; provider: RyoniProvider }
  | { op: "harness-fetch-models"; id: "ryoni"; baseUrl: string; apiKey?: string }
  // Ryoni's own providers, or Claude Code, Codex and OpenCode through their own sign-in.
  // method: "console" for Claude Code, "key" with a key, or OpenCode's browser sign-in by number
  | { op: "harness-signin"; id: HarnessId; provider: string; method?: string; key?: string }
  | { op: "harness-signin-status"; id: HarnessId; provider: string }
  | { op: "harness-signin-code"; id: HarnessId; provider: string; code: string }
  | { op: "harness-signout"; id: "claude" | "codex" | "opencode"; provider?: string }
  | { op: "harness-setup"; id: "opencode" }
  | { op: "harness-catalog"; id: "ryoni" }
  | { op: "acp-agents"; id: "acp" }
  | { op: "acp-add"; id: "acp"; registry?: string; agent?: { name: string; command: string; args: string[]; env?: Record<string, string> } }
  | { op: "acp-remove"; id: "acp"; agent: string }
  | { op: "harness-enable"; id: HarnessId; enabled: boolean }
  | { op: "harness-default"; id: HarnessId }
  | { op: "harness-install"; id: HarnessId }
  // ask what Ember offers this account; take: the press that turns Ember on and chooses it
  | { op: "ember-offer"; take?: true };

/** What OpenCode can sign in to: saved here, connected some other way (an environment key), or not yet. */
export interface HarnessSetup {
  providers: { id: string; name: string; saved: boolean; connected: boolean; browser: { index: number; label: string }[] }[];
}

export interface HarnessReply {
  oniHelper?: { harnesses: readonly HarnessId[]; tools: readonly string[] };
  setup?: HarnessSetup;
  harnesses?: HarnessStatus[];
  defaultHarness?: HarnessId;
  signin?: SignIn;
  catalog?: CatalogEntry[];
  fetchedModels?: string[];
  acpAgents?: AcpAgent[];
  acpRegistry?: AcpRegistryEntry[];
  emberOffer?: EmberOffer;
  /** The engine's own sentence for a press that failed. */
  emberProblem?: string;
}

/** True once the harness list is known and this agent is not on the computer. Unknown is not missing. */
export const harnessMissing = (rows: readonly { id: string; installed: boolean }[], id: HarnessId) =>
  rows.some(row => row.id === id && !row.installed);

/** A model saved with no harness is OMP's, except Ryoni's own pool, which only Ryoni serves. */
export const modelHarness = (model?: { harness?: HarnessId; provider: string }): HarnessId =>
  model?.harness ?? (model && ["pool", "this-computer", "ollama-account"].includes(model.provider) ? "ryoni" : "omp");
