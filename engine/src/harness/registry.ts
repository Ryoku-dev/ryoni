import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { isRyoniLocal, renamedLocal } from "../../../desktop/src/harness/local-api";
import { emberStandsIn, harnessIds, harnessNames, isHarness, isRyoniDefault, type AcpAgent, type HarnessId, type HarnessModel, type HarnessReply, type HarnessRequest, type HarnessStatus } from "../../../desktop/src/harness/harness-api";
import { engineHome } from "../paths";
import type { HarnessAdapter } from "./adapter";
import { acp, acpRegistry, addAgent, readAgents, removeAgent } from "./acp/acp";
import { claude } from "./claude/claude";
import { codex } from "./codex/codex";
import { defaultHarness, harnessOff, setDefaultHarness, setHarnessOff } from "./chat-state";
import { OmpError } from "./omp/client";
import { opencode } from "./opencode/opencode";
import { littleCoder, pi } from "./pi/pi";
import { ryoni } from "./ryoni/ryoni";
import { emberAccountOffer, emberKey } from "../account";
import { agentDir, catalog, changeProvider, checkEmber, connectEmber, EmberOff, emberTurnedAt, emberTurnedOff, fetchModels, runtime } from "./ryoni/providers";
import { deviceId, signInCode, signInStatus, startSignIn } from "./ryoni/signin";
import { harnessEnvironment, missing, run } from "./process";
import { harnessLoginCode, harnessLoginStatus, harnessLogout, loginHarness, opencodeSetup, startHarnessLogin } from "./logins";

export const oniHelperCapabilities = { harnesses: ["ryoni", "pi", "omp", "opencode", "claude", "codex"], tools: ["card-studio"] } as const;

const adapters: Record<Exclude<HarnessId, "omp">, HarnessAdapter> = { ryoni, claude, codex, opencode, pi, "little-coder": littleCoder, acp };
export const harnessAdapter = (id: Exclude<HarnessId, "omp">) => adapters[id];

const file = join(engineHome, "harness-status.json"), fresh = 10 * 60_000;
type Found = Omit<HarnessStatus, "enabled" | "install" | "signIn">;
const found = new Map<HarnessId, Found>(load());
const checking = new Map<HarnessId, Promise<Found>>();

// The last answer is kept, so the model picker opens at once and a check runs behind it.
function load(): [HarnessId, Found][] {
  try { return (JSON.parse(readFileSync(file, "utf8")) as Found[]).filter(row => isHarness(row?.id) && row.id !== "ryoni" && Array.isArray(row.models)).map(row => [row.id, row]); } catch { return []; }
}

function check(id: HarnessId, signal?: AbortSignal) {
  const running = checking.get(id);
  if (running) return running;
  const task = (async (): Promise<Found> => {
    const result = id === "omp" ? await run("omp", ["--version"]).then(version => ({ installed: true, version: version.replace(/^\D*/, ""), models: [] }), error => ({ installed: !missing(error), models: [] }))
      : await adapters[id].probe(signal);
    // A check that was stopped says nothing about the harness.
    signal?.throwIfAborted();
    const row = { id, checkedAt: Date.now(), ...result };
    // A check that failed once should not empty the picker. One that answered "no models" is believed.
    if (id !== "ryoni" && row.installed && !row.models.length && "problem" in row && row.problem && row.signedIn === undefined) row.models = found.get(id)?.models ?? [];
    found.set(id, row);
    if (id !== "ryoni") {
      const tmp = `${file}.${id}.new`;
      await writeFile(tmp, JSON.stringify([...found.values()].filter(item => item.id !== "ryoni")), { mode: 0o600 }).then(() => rename(tmp, file)).catch(() => undefined);
    }
    return row;
  })().finally(() => { checking.delete(id); });
  checking.set(id, task);
  return task;
}

const status = (row: Found): HarnessStatus => ({ ...row, enabled: !harnessOff(row.id), ...(row.id === "omp" || row.id === "ryoni" || row.id === "acp" ? {} : { install: `npm install -g ${adapters[row.id].install.join(" ")}`, signIn: adapters[row.id].signIn }) });

export async function harnesses(refresh = false) {
  return Promise.all(harnessIds.map(async id => {
    const row = found.get(id);
    if (row && !refresh && !outdated(row)) { if (Date.now() - row.checkedAt > (id === "ryoni" ? 60_000 : fresh)) void check(id); return status(row); }
    return status(await check(id));
  }));
}

/** Ember became usable, or stopped being so, after this list was read: its default is wrong now. */
const outdated = (row: Found) => row.id === "ryoni" && row.checkedAt < emberTurnedAt();

/** What the last check found, without waiting for one. */
export const knownHarnesses = () => [...found.values()].map(status);

export const harnessModels = (id: HarnessId): HarnessModel[] => found.get(id)?.models ?? [];
// an empty answer is asked again: the person may have signed in since
export async function readyModels(id: HarnessId, signal?: AbortSignal) { return harnessModels(id).length && !outdated(found.get(id)!) || (id === "omp" && found.has(id)) ? harnessModels(id) : (await check(id, signal)).models; }

/** The model Ryoni opens with when nobody chose one: Ember while the account can use it, else Ryoni Auto. */
export async function ryoniOpensWith(signal?: AbortSignal) {
  if (harnessModels("ryoni").some(row => row.provider === "ember")) await checkEmber();
  return (await readyModels("ryoni", signal)).find(row => row.default);
}

/** Resolve a bot’s provider default within that provider, even if another provider is listed first. */
export async function botHarnessModel(id: HarnessId, provider: string, model: string, signal?: AbortSignal) {
  const opens = id === "ryoni" && isRyoniDefault(provider, model) ? await ryoniOpensWith(signal) : undefined;
  if (opens) return opens;
  // A window left open since an earlier version still names Ryoni Local the old way.
  ({ provider, model } = renamedLocal({ provider, model }));
  const all = await readyModels(id, signal), rows = all.filter(row => row.provider === provider);
  return (model ? rows.find(row => row.id === model) : rows.find(row => row.default) ?? rows[0])
    // "Use Ryoni default", saved before Ryoni Local had a name of its own: a model on this computer goes before Ember
    ?? (provider === "pool" && !model ? all.find(row => isRyoniLocal(row.provider, row.id)) : undefined)
    ?? (emberStandsIn(provider, model) ? all.find(row => row.provider === "ember") : undefined);
}

export function usableHarness(value: unknown): HarnessId {
  if (!isHarness(value)) throw new OmpError("Choose a harness.");
  if (harnessOff(value)) throw new OmpError(`${harnessNames[value]} is turned off in Settings › Other agents.`);
  if (found.get(value)?.installed === false) throw new OmpError(`${harnessNames[value]} is not installed. Install it in Settings › Other agents.`);
  return value;
}

/** Bots run on the built-in Ryoni harness and on nothing else. */
export const botHarness = (_value?: HarnessId): "ryoni" => "ryoni";

const installing = new Map<HarnessId, Promise<void>>();
function install(id: Exclude<HarnessId, "omp" | "ryoni" | "acp">) {
  const running = installing.get(id);
  if (running) return running;
  // In the user's own folder, so it needs no password. Claude Code and OpenCode put their program in place with a script of their own.
  const task = new Promise<void>((resolve, reject) => {
    const go = () => execFile("npm", ["install", "--global", "--prefix", join(homedir(), ".local"), id === "claude" || id === "opencode" ? `--allow-scripts=${adapters[id].install[0]}` : "--ignore-scripts", "--no-fund", "--no-audit", ...adapters[id].install.map(name => `${name}@latest`)],
      { env: harnessEnvironment(homedir()), timeout: 5 * 60_000, maxBuffer: 4 * 1024 * 1024 }, error => error ? reject(error) : resolve());
    // OpenCode 2 ships as @opencode/cli; npm will not overwrite the old package's opencode command
    if (id === "opencode") execFile("npm", ["uninstall", "--global", "--prefix", join(homedir(), ".local"), "opencode-ai"],
      { env: harnessEnvironment(homedir()), timeout: 60_000 }, () => go());
    else go();
  }).catch(error => { throw new OmpError(missing(error) ? `Installing needs npm. Install Node.js first, then try again.` : `${harnessNames[id]} did not install. Check your connection and try again in Settings › Other agents.`); })
    .finally(() => { installing.delete(id); });
  installing.set(id, task);
  return task;
}

async function emberOfferReply(take?: true): Promise<HarnessReply> {
  if (emberTurnedOff()) return { emberOffer: "off" };
  if (!take) return { emberOffer: await emberAccountOffer() };
  try {
    await connectEmber();
  } catch (error) {
    if (error instanceof EmberOff) return { emberOffer: "off" };
    if (error instanceof OmpError) return { emberProblem: error.message };
    throw error;
  }
  await checking.get("ryoni");
  await check("ryoni");
  const now = await harnesses(false);
  if (emberTurnedOff()) return { emberOffer: "off" }; // a no while the models were read
  return { emberOffer: "ready", harnesses: now, defaultHarness: defaultHarness() };
}

export async function harnessRequest(request: HarnessRequest): Promise<HarnessReply> {
  if (request.op === "ember-offer") return emberOfferReply(request.take);
  if (request.op !== "harnesses" && !isHarness(request.id)) throw new OmpError("Choose a harness.");
  if (request.op === "harness-catalog") return { catalog: await catalog() };
  if (request.op === "harness-fetch-models") return { fetchedModels: await fetchModels(request.baseUrl, request.apiKey) };
  // an agent's environment may hold a key: it stays in the engine
  const shown = (agents: AcpAgent[]) => agents.map(({ env: _env, ...agent }) => agent);
  if (request.op === "acp-agents") return { acpAgents: shown(readAgents()), acpRegistry: await acpRegistry() };
  if (request.op === "acp-add" || request.op === "acp-remove") {
    const acpAgents = request.op === "acp-add" ? await addAgent(request) : await removeAgent(request.agent);
    await check("acp");
    return { acpAgents: shown(acpAgents), harnesses: await harnesses(false), defaultHarness: defaultHarness() };
  }
  if (request.op === "harness-setup") return { setup: await opencodeSetup() };
  if (request.op === "harness-signout") {
    if (!loginHarness(request.id)) throw new OmpError("Choose a harness.");
    await harnessLogout(request.id, request.provider);
    await checking.get(request.id);
    await check(request.id);
    return { harnesses: await harnesses(false), defaultHarness: defaultHarness() };
  }
  if ((request.op === "harness-signin" || request.op === "harness-signin-status" || request.op === "harness-signin-code") && request.id !== "ryoni" && !loginHarness(request.id))
    throw new OmpError("Sign in to this harness in a terminal.");
  if (request.op === "harness-signin") {
    const signin = loginHarness(request.id) ? await startHarnessLogin(request.id, request.provider, request.method ?? "", request.key)
      : await startSignIn(request.provider, () => runtime(), undefined, { agentName: "Ryoni", getDeviceId: () => deviceId(join(agentDir, "device-id")) });
    if (signin.state !== "done") return { signin };
    // a key is saved at once
    await check(request.id);
    return { signin, harnesses: await harnesses(false), defaultHarness: defaultHarness() };
  }
  if (request.op === "harness-signin-code") {
    if (loginHarness(request.id)) harnessLoginCode(request.id, request.provider, request.code);
    else signInCode(request.provider, request.code);
  }
  if (request.op === "harness-signin-status" || request.op === "harness-signin-code") {
    const signin = loginHarness(request.id) ? harnessLoginStatus(request.id, request.provider) : signInStatus(request.provider);
    if (signin.state !== "done") return { signin };
    await checking.get(request.id);
    await check(request.id);
    return { signin, harnesses: await harnesses(false), defaultHarness: defaultHarness() };
  }
  if (request.op === "harness-connect" || request.op === "harness-disconnect") {
    if (request.op === "harness-connect" && request.provider === "ember" && !request.apiKey) request = { ...request, apiKey: await emberKey() };
    // a provider is saved only when the catalog has it, so a typo never leaves a dead entry
    const wanted = request.provider;
    if (request.op === "harness-connect" && !["ember", "local", "charm"].includes(wanted) && !wanted.startsWith("custom.") && !(await catalog()).some(item => item.id === wanted && item.key))
      throw new OmpError("Choose a provider from the list.");
    changeProvider(request);
    await checking.get("ryoni");
    await check("ryoni");
  } else if (request.op === "harness-enable") {
    await setHarnessOff(request.id, !request.enabled);
  } else if (request.op === "harness-default") {
    usableHarness(request.id);
    if (request.id === "ryoni" && !(await readyModels("ryoni")).length) throw new OmpError("Connect a Ryoni provider first.");
    if (request.id === "acp" && !(await readyModels("acp")).length) throw new OmpError("Add an ACP agent first.");
    await setDefaultHarness(request.id);
  } else if (request.op === "harness-install") {
    if (request.id === "omp") throw new OmpError("Ryoni installs OMP with its own updates.");
    if (request.id === "ryoni") throw new OmpError("The Ryoni harness is built in.");
    if (request.id === "acp") throw new OmpError("Add ACP agents one at a time in Settings › Other agents.");
    await install(request.id);
    await setHarnessOff(request.id, false);
    await check(request.id);
  }
  return { harnesses: await harnesses(request.op === "harnesses" && request.refresh), defaultHarness: defaultHarness(),
    ...(request.op === "harnesses" ? { oniHelper: oniHelperCapabilities } : {}) };
}
