import { ompEnvironment } from "../environment";
import { execFile } from "node:child_process";
import { copyFile, constants, lstat, link, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { isMap, parseDocument } from "yaml";
import type { OmpProviderAddRequest } from "../../../../../desktop/src/harness/omp/auth-api";
import { OmpError } from "../client";

const exec = promisify(execFile);
const apis = new Set(["openai-completions", "openai-responses", "anthropic-messages"]);

async function metadata(path: string) {
  return lstat(path, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
}

// what `omp` typed in a terminal uses: the default profile, not the one Ryoni's chats run in
export function terminalEnvironment(cwd: string) {
  const env = ompEnvironment(cwd);
  delete env.OMP_PROFILE;
  delete env.PI_PROFILE;
  return env;
}

async function profileRoot(cwd: string, env = ompEnvironment(cwd)) {
  const { stdout } = await exec("omp", ["config", "path"], { cwd, env, timeout: 7_500, maxBuffer: 8192 });
  const root = stdout.trim();
  if (!isAbsolute(root) || root.includes("\n")) throw new OmpError("OMP could not locate the active profile.");
  return root;
}

async function modelsPath(root: string) {
  const primary = join(root, "models.yml");
  const alternative = join(root, "models.yaml");
  if (await metadata(primary)) return { path: primary };
  if (await metadata(alternative)) return { path: alternative };
  if (await metadata(join(root, "models.json"))) throw new OmpError("OMP has not migrated the profile’s legacy models file yet.");
  return { path: primary };
}

function definition(request: OmpProviderAddRequest) {
  if (typeof request.providerId !== "string" || !/^[a-z][a-z0-9._-]{0,63}$/.test(request.providerId)) {
    throw new OmpError("Use a provider ID containing lowercase letters, numbers, dots, underscores, or hyphens.");
  }
  if (!apis.has(request.api)) throw new OmpError("Choose an available API format.");
  const modelId = typeof request.modelId === "string" && request.modelId.trim();
  if (!modelId || modelId.length > 200 || /[\x00-\x1f\x7f]/.test(modelId)) throw new OmpError("Enter a valid model ID.");
  let url: URL;
  try { url = new URL(request.baseUrl); }
  catch { throw new OmpError("Enter a complete HTTP or HTTPS base URL."); }
  if (!["http:", "https:"].includes(url.protocol) || !url.hostname || url.username || url.password || url.search || url.hash || url.href.length > 2000) {
    throw new OmpError("Use an HTTP or HTTPS base URL without a username, password, query, or fragment.");
  }
  return { baseUrl: url.href.replace(/\/$/, ""), api: request.api, auth: "none", models: [{ id: modelId }] };
}

async function readModels(root: string) {
  const { path } = await modelsPath(root);
  const original = await metadata(path);
  if (original && (!original.isFile() || original.size > 4_194_304n)) throw new OmpError("The OMP models file cannot be edited safely.");
  const doc = parseDocument(original ? await readFile(path, "utf8") || "{}" : "{}");
  const providers = doc.get("providers", true);
  if (doc.errors.length || !isMap(doc.contents) || (providers !== undefined && !isMap(providers))) {
    throw new OmpError("The OMP models file must contain a valid provider mapping.");
  }
  return { path, original, doc };
}

async function saveModels(root: string, { path, original, doc }: Awaited<ReturnType<typeof readModels>>) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const stage = await mkdtemp(join(root, ".ryoni-models-"));
  try {
    const temporary = join(stage, "models.yml");
    await writeFile(temporary, doc.toString(), { mode: 0o600 });
    if (original) {
      const current = await metadata(path);
      if (!current || current.ino !== original.ino || current.dev !== original.dev || current.mtimeNs !== original.mtimeNs || current.size !== original.size) {
        throw new OmpError("The OMP models file changed while you were editing. Try again.");
      }
      await rename(temporary, path);
    } else await link(temporary, path);
  } finally { await rm(stage, { recursive: true, force: true }); }
}

export async function addOmpProvider(cwd: string, request: OmpProviderAddRequest) {
  const provider = definition(request);
  try {
    const root = await profileRoot(cwd);
    const models = await readModels(root);
    if (models.doc.hasIn(["providers", request.providerId])) throw new OmpError("A provider with this ID already exists in the active OMP profile.");
    models.doc.setIn(["providers", request.providerId], provider);
    await saveModels(root, models);
  } catch (error) {
    if (error instanceof OmpError) throw error;
    throw new OmpError("OMP could not update the active profile’s models file.");
  }
}

// Adds the providers terminal OMP defines and Ryoni's profile does not. Returns their ids.
export async function importOmpProviders(cwd: string) {
  try {
    const [from, root] = await Promise.all([profileRoot(cwd, terminalEnvironment(cwd)), profileRoot(cwd)]);
    if (from === root) throw new OmpError("Ryoni already uses the same OMP profile as the terminal.");
    const [source, models] = await Promise.all([readModels(from), readModels(root)]);
    const added = Object.entries((source.doc.toJS() as { providers?: Record<string, unknown> }).providers ?? {})
      .filter(([id]) => !models.doc.hasIn(["providers", id]));
    for (const [id, provider] of added) models.doc.setIn(["providers", id], provider);
    if (added.length) await saveModels(root, models);
    // Kimi ties a login to this id, so the copied login needs it too
    await mkdir(root, { recursive: true, mode: 0o700 });
    await copyFile(join(from, "kimi-device-id"), join(root, "kimi-device-id"), constants.COPYFILE_EXCL).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT" && error.code !== "EEXIST") throw error;
    });
    return added.map(([id]) => id);
  } catch (error) {
    if (error instanceof OmpError) throw error;
    throw new OmpError("Ryoni could not copy the providers from terminal OMP.");
  }
}
