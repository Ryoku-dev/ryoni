import { ompEnvironment } from "../environment";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import type { OmpAuthAccount, OmpAuthFlow, OmpAuthMethod, OmpAuthReply, OmpAuthRequest } from "../../../../../desktop/src/harness/omp/auth-api";
import { forgetEmptyProfile, ompModels, openOmpCatalog, OmpError, type OmpClient, type OmpFrame } from "../client";
import { addOmpProvider, importOmpProviders, terminalEnvironment } from "./provider-definition";

const loginTimeout = 600_000;
const flows = new Map<string, { state: OmpAuthFlow; client?: OmpClient; timer: NodeJS.Timeout }>();
const browserProviders = new Set([
  "anthropic", "anthropic-long-lived", "cursor", "devin", "factory-droid", "github-copilot", "gitlab-duo",
  "gitlab-duo-agent", "google-ai-ultra", "kimi-code", "kimi-code-global", "mistral", "muse-code",
  "openai-codex", "openai-codex-device", "openrouter", "perplexity", "stencil", "xai-oauth", "zai-coding-plan",
]);
const nativeProviders = new Set([
  "alibaba-coding-plan", "alibaba-token-plan", "antigravity-cli", "cloudflare-ai-gateway", "cloudflare-workers-ai",
  "devin-cli", "devin-windsurf", "kilo", "kiro", "otari", "snowflake", "xiaomi",
]);
const credentialProviders = new Map(Object.entries({
  "anthropic-long-lived": "anthropic", "devin-cli": "devin", "devin-windsurf": "devin",
  "openai-codex-device": "openai-codex", "zai-coding-plan": "zai",
}));
const extraKeyProviders = [{ id: "openai", name: "OpenAI API" }, { id: "groq", name: "Groq" }];

function providerId(value: string) {
  if (typeof value !== "string" || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(value)) throw new OmpError("Enter a valid provider ID.");
  return value;
}

function displayText(value: unknown) {
  if (typeof value !== "string") return undefined;
  return value.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").slice(0, 1600).trim() || undefined;
}

function browserUrl(value: unknown) {
  if (typeof value !== "string" || value.length > 8192) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && url.hostname && !url.username && !url.password) return url.href;
  } catch { /* Ignore invalid links. */ }
  return undefined;
}

async function withClient<T>(cwd: string, action: (client: OmpClient) => Promise<T>) {
  const client = await openOmpCatalog(cwd);
  try { return await action(client); }
  finally { await client.close(); }
}

async function listMethods(client: OmpClient) {
  const { providers } = await client.request<{ providers: Omit<OmpAuthMethod, "kind" | "credentialProvider">[] }>("get_login_providers");
  const methods = (providers ?? []).flatMap<OmpAuthMethod>(provider => {
    const { id, available, authenticated } = provider;
    const name = displayText(provider.name);
    if (typeof id !== "string" || !name) return [];
    return [{ id, name, available, authenticated, credentialProvider: credentialProviders.get(id) ?? id,
      kind: browserProviders.has(id) ? "browser" : nativeProviders.has(id) ? "native" : "key" }];
  });
  const extras = extraKeyProviders.filter(extra => !methods.some(method => method.id === extra.id));
  methods.push(...extras.map(extra => ({ ...extra, available: true, authenticated: false, kind: "key" as const, credentialProvider: extra.id })));
  return methods;
}

function isPending(flow: OmpAuthFlow) { return flow.status === "starting" || flow.status === "waiting"; }

function findFlow(id: string) {
  const flow = flows.get(id);
  if (!flow) throw new OmpError("This sign-in has expired. Start a new sign-in to continue.");
  return flow;
}

function finishFlow(flow: ReturnType<typeof findFlow>, status: "connected" | "cancelled" | "error", message?: string) {
  clearTimeout(flow.timer);
  flow.timer = setTimeout(() => flows.delete(flow.state.id), 90_000).unref();
  Object.assign(flow.state, { status, message, browserUrl: undefined, prompt: undefined, instructions: undefined });
  void flow.client?.close();
  flow.client = undefined;
}

export function closeOmpAuth() {
  for (const flow of flows.values()) {
    clearTimeout(flow.timer);
    flow.state.status = "cancelled";
    void flow.client?.close();
  }
  flows.clear();
}

function receiveAuth(flow: ReturnType<typeof findFlow>, frame: OmpFrame) {
  const { state } = flow;
  if (!isPending(state)) return;
  if (frame.type === "response" && frame.command === "login" && frame.success === false && typeof frame.error === "string") {
    if (/requires (secret input|interactive prompts)/i.test(frame.error)) {
      finishFlow(flow, "error", "This sign-in requires an input that OMP cannot pass to Ryoni. If your provider issues an API key, you can add it in Settings › OMP › Accounts.");
    }
    return;
  }
  if (frame.type !== "extension_ui_request") return;
  switch (frame.method) {
    case "open_url": {
      const url = browserUrl(frame.url);
      if (!url) { finishFlow(flow, "error", "OMP did not provide a secure browser link for this sign-in."); return; }
      Object.assign(state, { status: "waiting", browserUrl: url, instructions: displayText(frame.instructions) });
      break;
    }
    case "input": {
      if (typeof frame.id !== "string") return;
      Object.assign(state, { status: "waiting", prompt: { id: frame.id, label: displayText(frame.title) ?? "Enter the sign-in code", placeholder: displayText(frame.placeholder) } });
      break;
    }
    case "notify": {
      const message = displayText(frame.message);
      if (message) state.message = message;
      break;
    }
    case "cancel":
      if (state.prompt?.id === frame.targetId) state.prompt = undefined;
      break;
  }
}

function startFlow(cwd: string, provider: string): OmpAuthFlow {
  if (flows.size >= 16 || [...flows.values()].filter(flow => isPending(flow.state)).length >= 3) {
    throw new OmpError("Too many recent sign-ins. Cancel an active sign-in or try again shortly.");
  }
  const state: OmpAuthFlow = { id: randomUUID(), providerId: provider, status: "starting" };
  const flow: ReturnType<typeof findFlow> = { state, timer: setTimeout(() => {
    finishFlow(flow, "error", "This sign-in expired. Try again to get a new link.");
  }, loginTimeout).unref() };
  flows.set(state.id, flow);
  void (async () => {
    try {
      const client = await openOmpCatalog(cwd);
      if (!isPending(state)) { await client.close(); return; }
      flow.client = client;
      client.subscribe(frame => receiveAuth(flow, frame));
      await client.request("login", { providerId: provider }, loginTimeout);
      forgetEmptyProfile();
      if (isPending(state)) finishFlow(flow, "connected");
    } catch {
      if (isPending(state)) finishFlow(flow, "error", "OMP could not finish this sign-in. Try again or choose another connection method.");
    }
  })();
  return state;
}

type StoredCredential = { provider: string; credential: unknown };

async function writeCredentials(cwd: string, credentials: StoredCredential[]) {
  const child = spawn("omp", ["auth", "import", "-"], { cwd, env: ompEnvironment(cwd), stdio: ["pipe", "ignore", "ignore"] });
  return await new Promise<boolean>(resolve => {
    const timer = setTimeout(() => { child.kill("SIGKILL"); resolve(false); }, 10_000);
    function finish(ok: boolean) { clearTimeout(timer); if (ok) forgetEmptyProfile(); resolve(ok); }
    child.once("error", () => finish(false));
    child.once("close", code => finish(code === 0));
    child.stdin.on("error", () => finish(false));
    child.stdin.end(JSON.stringify({ version: 1, credentials }));
  });
}

async function readCredentials(cwd: string, env: NodeJS.ProcessEnv) {
  const { stdout } = await promisify(execFile)("omp", ["auth", "export"], { cwd, env, timeout: 10_000, maxBuffer: 4_194_304 });
  const { credentials } = JSON.parse(stdout) as { credentials: StoredCredential[] };
  return credentials.filter(item => typeof item.provider === "string");
}

// `omp auth import` replaces a login even with an older one, so only providers Ryoni has no login for go in
async function importTerminal(cwd: string) {
  const providers = await importOmpProviders(cwd);
  let logins: StoredCredential[];
  try {
    const [terminal, own] = await Promise.all([readCredentials(cwd, terminalEnvironment(cwd)), readCredentials(cwd, ompEnvironment(cwd))]);
    const have = new Set(own.map(item => item.provider));
    logins = terminal.filter(item => !have.has(item.provider));
  } catch { throw new OmpError("OMP could not read the stored logins. Update OMP and try again."); }
  if (logins.length && !await writeCredentials(cwd, logins)) throw new OmpError("OMP could not save the logins in Ryoni’s profile. The profile may use a managed credential store.");
  const count = new Set([...providers, ...logins.map(item => item.provider)]).size;
  return count ? `Imported ${count} ${count === 1 ? "provider" : "providers"} from terminal OMP.` : "Ryoni already has everything from terminal OMP.";
}

async function writeKey(cwd: string, provider: string, apiKey: string) {
  if (typeof apiKey !== "string" || !apiKey.trim() || apiKey.length > 32_768 || /[\r\n\u0000]/.test(apiKey)) throw new OmpError("Enter a valid API key.");
  const saved = await writeCredentials(cwd, [{ provider, credential: { type: "api_key", key: apiKey.trim(), source: "login" } }]);
  if (!saved) throw new OmpError("OMP could not save the API key in the active profile. The profile may use a managed credential store.");
}

async function listAccounts(client: OmpClient, provider: string) {
  const { accounts } = await client.request<{ accounts: OmpAuthAccount[] }>("get_logout_accounts", { providerId: provider });
  return (accounts ?? []).flatMap<OmpAuthAccount>(account => {
    if (!Number.isSafeInteger(account.credentialId) || (account.type !== "api_key" && account.type !== "oauth")) return [];
    return [{ credentialId: account.credentialId, provider, type: account.type, active: account.active === true,
      label: displayText(account.label) ?? (account.type === "api_key" ? "API key" : "Account"), detail: displayText(account.detail) }];
  });
}

export async function ompAuth(cwd: string, request: OmpAuthRequest): Promise<OmpAuthReply> {
  switch (request.op) {
    case "omp-auth-catalog":
      return { ompAuthMethods: await withClient(cwd, listMethods) };
    case "omp-auth-start":
      return { ompAuthFlow: startFlow(cwd, providerId(request.providerId)) };
    case "omp-auth-status":
      return { ompAuthFlow: findFlow(request.flowId).state };
    case "omp-auth-cancel": {
      const flow = findFlow(request.flowId);
      if (isPending(flow.state)) finishFlow(flow, "cancelled");
      return { ompAuthFlow: flow.state };
    }
    case "omp-auth-answer": {
      const flow = findFlow(request.flowId);
      const prompt = flow.state.prompt;
      if (!flow.client || !isPending(flow.state) || !prompt || request.promptId !== prompt.id) throw new OmpError("This sign-in prompt has expired.");
      if (typeof request.value !== "string" || !request.value.trim() || request.value.length > 32_768) throw new OmpError("Enter the requested sign-in information.");
      flow.client.send({ type: "extension_ui_response", id: prompt.id, value: request.value.trim() });
      flow.state.prompt = undefined;
      return { ompAuthFlow: flow.state };
    }
    case "omp-auth-key": {
      const provider = providerId(request.providerId);
      await writeKey(cwd, provider, request.apiKey);
      const accounts = await withClient(cwd, client => listAccounts(client, provider));
      if (!accounts.some(account => account.type === "api_key")) {
        throw new OmpError("OMP could not confirm the saved key in the active profile. In Settings › OMP › Accounts, refresh providers and try again.");
      }
      return { ompAuthNotice: "API key saved." };
    }
    case "omp-auth-provider-add": {
      const provider = providerId(request.providerId);
      const exists = await withClient(cwd, async client => {
        const methods = await listMethods(client);
        if (methods.some(method => method.id === provider || method.credentialProvider === provider)) return true;
        return (await ompModels(client)).some(model => model.provider === provider);
      });
      if (exists) throw new OmpError("A provider with this ID already exists in the active OMP profile.");
      await addOmpProvider(cwd, request);
      return { ompAuthNotice: "Custom provider added." };
    }
    case "omp-auth-import":
      return { ompAuthNotice: await importTerminal(cwd) };
    case "omp-auth-accounts":
      return { ompAuthAccounts: await withClient(cwd, client => listAccounts(client, providerId(request.providerId))) };
    case "omp-auth-remove": {
      const provider = providerId(request.providerId);
      if (!Number.isSafeInteger(request.credentialId) || request.credentialId < 1) throw new OmpError("Choose a stored credential to remove.");
      return await withClient(cwd, async client => {
        const result = await client.request<{ signOutError?: unknown }>("logout", { providerId: provider, credentialId: request.credentialId });
        const notice = result.signOutError ? "Credential removed locally. The provider did not confirm sign-out." : "Credential removed.";
        return { ompAuthNotice: notice, ompAuthAccounts: await listAccounts(client, provider) };
      });
    }
  }
}
