// Every provider Ryoni can answer with: pi's catalog (the list OMP uses), the OpenAI-compatible
// providers OpenCode lists from models.dev that pi lacks, and Ryoni's own (Ember, a local server).
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

// pi providers that need more than a key (a region, an account id, cloud credentials): OMP covers them
export const needsMore = new Set(["amazon-bedrock", "azure", "google-vertex", "cloudflare-ai-gateway", "cloudflare-workers-ai", "typesafe"]);
// these have a free tier the model pool keeps under its own id, so one key is entered once
export const freeTwin: Record<string, string> = { groq: "groq", cerebras: "cerebras", nvidia: "nvidia", zai: "zai", "ollama-cloud": "ollama-cloud", kilo: "kilo", cohere: "cohere" };

export const featured = new Set(["anthropic", "openai", "openai-codex", "github-copilot", "google", "google-ai-ultra", "openrouter", "xai", "deepseek",
  "mistral", "moonshotai", "kimi-coding", "minimax", "fireworks", "together", "huggingface", "opencode", "opencode-go", "meta", "vercel-ai-gateway"]);

export const signup: Record<string, string> = {
  anthropic: "https://console.anthropic.com/settings/keys", openai: "https://platform.openai.com/api-keys", google: "https://aistudio.google.com/apikey",
  openrouter: "https://openrouter.ai/keys", xai: "https://console.x.ai/", deepseek: "https://platform.deepseek.com/api_keys",
  mistral: "https://console.mistral.ai/api-keys", moonshotai: "https://platform.moonshot.ai/console/api-keys", minimax: "https://www.minimax.io/platform",
  fireworks: "https://fireworks.ai/account/api-keys", together: "https://api.together.ai/settings/api-keys", huggingface: "https://huggingface.co/settings/tokens",
  opencode: "https://opencode.ai/auth", "opencode-go": "https://opencode.ai/auth", "vercel-ai-gateway": "https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai%2Fapi-keys",
  baseten: "https://app.baseten.co/settings/api_keys", "kimi-coding": "https://www.kimi.com/coding", xiaomi: "https://platform.xiaomimimo.com/",
};

export interface ExtraModel { id: string; name: string; context: number; output: number; reasoning: boolean; image: boolean; cost: { input: number; output: number }; released?: string }
export interface ExtraProvider { id: string; name: string; api: string; doc?: string; models: ExtraModel[] }

let dir = "";
let cached: { at: number; providers: ExtraProvider[] } | undefined;
let fetching: Promise<void> | undefined;
const file = () => join(dir, "models-dev.json");
const day = 24 * 3600_000;

export function setupCatalog(agentDir: string) { dir = agentDir; }

/** Newest first, as far as the names tell: "gpt-6.2" before "gpt-6", "claude-sonnet-5-5" before "claude-sonnet-4-6". */
export function newestFirst<T extends { id: string }>(models: readonly T[]): T[] {
  const version = (id: string) => (id.match(/\d+(?:\.\d+)?/g) ?? []).flatMap(part => part.split(".").map(Number));
  return [...models].sort((a, b) => {
    const [x, y] = [version(a.id), version(b.id)];
    for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? -1) !== (y[i] ?? -1)) return (y[i] ?? -1) - (x[i] ?? -1);
    return a.id.localeCompare(b.id);
  });
}

/** models.dev's list as an OpenCode user sees it, trimmed to what Ryoni registers. */
export function trimModelsDev(data: unknown, skip: Set<string>): ExtraProvider[] {
  if (!data || typeof data !== "object") return [];
  const out: ExtraProvider[] = [];
  for (const row of Object.values(data as Record<string, any>)) {
    if (!row || typeof row.id !== "string" || skip.has(row.id) || freeTwin[row.id] || typeof row.api !== "string" || !/^https:\/\//.test(row.api)
      || !/openai-compatible/.test(String(row.npm)) || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(row.id)) continue;
    const models = Object.values(row.models ?? {}).filter((model: any) => model && typeof model.id === "string" && model.tool_call && model.id.length < 240)
      .map((model: any): ExtraModel => ({ id: model.id, name: String(model.name || model.id).slice(0, 120), context: Number(model.limit?.context) || 32_768,
        output: Number(model.limit?.output) || 8192, reasoning: !!model.reasoning, image: Array.isArray(model.modalities?.input) && model.modalities.input.includes("image"),
        cost: { input: Number(model.cost?.input) || 0, output: Number(model.cost?.output) || 0 }, released: typeof model.release_date === "string" ? model.release_date : undefined }))
      .sort((a, b) => (b.released ?? "").localeCompare(a.released ?? ""));
    if (models.length) out.push({ id: row.id, name: String(row.name || row.id).slice(0, 80), api: row.api.replace(/\/+$/, ""), doc: typeof row.doc === "string" ? row.doc : undefined, models: models.slice(0, 200) });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Off in a one-shot helper: the app keeps these lists fresh, and a question to a model at home then opens no other connection. */
export const downloads = { lists: true };

/** The models.dev providers pi lacks, read from the copy saved today; an older copy is replaced in the background. */
export function extraProviders(piIds: Set<string>): ExtraProvider[] {
  if (!cached) try { cached = JSON.parse(readFileSync(file(), "utf8")); } catch { cached = { at: 0, providers: [] }; }
  if (downloads.lists && Date.now() - cached!.at > day && !fetching && dir) fetching = refresh(piIds).finally(() => { fetching = undefined; });
  return cached!.providers.filter(item => !piIds.has(item.id));
}
export const modelsDevReady = () => fetching ?? Promise.resolve();
/** A first launch, for tests: no saved copy of the list. */
export function forgetModelsDev() { cached = undefined; rmSync(file(), { force: true }); }

async function refresh(piIds: Set<string>) {
  const reply = await fetch("https://models.dev/api.json", { signal: AbortSignal.timeout(30_000) }).catch(() => undefined);
  const data = reply?.ok ? await reply.json().catch(() => undefined) : undefined;
  const providers = trimModelsDev(data, piIds);
  // a failed read keeps yesterday's list and tries again in an hour
  cached = providers.length ? { at: Date.now(), providers } : { at: Date.now() - day + 3600_000, providers: cached?.providers ?? [] };
  if (!providers.length) return;
  const tmp = `${file()}.${randomUUID()}`;
  try { mkdirSync(dir, { recursive: true, mode: 0o700 }); writeFileSync(tmp, JSON.stringify(cached), { mode: 0o600 }); renameSync(tmp, file()); }
  catch { /* the list is only a convenience */ } finally { rmSync(tmp, { force: true }); }
}
