import { ompEnvironment } from "../environment";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants, existsSync } from "node:fs";
import { lstat, mkdtemp, open, readdir, realpath, rename, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import type { OmpInstalledSkill, OmpLibraryReply, OmpLibraryRequest, OmpLibrarySnapshot, OmpMemoryBackend, OmpNote, OmpNoteSummary, OmpRegistrySkill, OmpSkill, OmpSkillRegistry } from "../../../../../desktop/src/harness/omp/library-api";
import { changeOmpSkill, saveOmpSkill, skillLocation, viewOmpSkill } from "./skill-files";
import { ompBundledAgents, viewOmpBundledAgent } from "./bundled-agents";

type Settings = Record<string, { value?: unknown }>;
const memoryTables = ["working_memory", "episodic_memory"] as const;
type MemoryTable = typeof memoryTables[number];
type LocalNote = OmpNoteSummary & { created: boolean; record?: { table: MemoryTable; id: string } };

const exec = promisify(execFile);
const backends = new Set<OmpMemoryBackend>(["off", "local", "hindsight", "mnemopi", "sharpshooter"]);
const noteLimit = 262_144;
const skillId = /^@[a-z0-9][a-z0-9_]{2,31}\/(?=[a-z0-9-]{1,64}$)[a-z0-9]+(?:-[a-z0-9]+)*$/;
const skillVersion = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const scriptApproval = "This release contains scripts. Ryoni can install registry releases that do not require script review.";
let mutations: Promise<unknown> = Promise.resolve();

function digest(text: string) { return createHash("sha256").update(text).digest("hex"); }

// No omp binary is a state the page shows; any other failure stays an error.
class OmpMissing extends Error { constructor() { super("OMP is not installed."); } }

async function command(cwd: string, args: string[]) {
  try {
    return (await exec("omp", args, { cwd, env: ompEnvironment(cwd), timeout: 7500, maxBuffer: 8 * 1024 * 1024 })).stdout.trim();
  } catch (error) {
    throw (error as { code?: string }).code === "ENOENT" ? new OmpMissing() : new Error("OMP could not complete this library action.");
  }
}

async function json<T>(cwd: string, args: string[]): Promise<T> {
  try { return JSON.parse(await command(cwd, args)) as T; }
  catch (error) { throw error instanceof OmpMissing ? error : new Error("OMP could not read this library data."); }
}

async function directory(path: string | undefined) {
  if (path !== undefined && (typeof path !== "string" || !isAbsolute(path))) throw new Error("Choose an existing OMP project.");
  const cwd = await realpath(path ?? homedir()).catch(() => "");
  if (!cwd || !(await lstat(cwd)).isDirectory()) throw new Error("Choose an existing OMP project.");
  return cwd;
}

async function withProfile<T>(action: (cwd: string) => Promise<T>) {
  const cwd = await mkdtemp(join(tmpdir(), "ryoni-omp-profile-"));
  try { return await action(cwd); }
  finally { await rm(cwd, { recursive: true, force: true }); }
}

async function settings(cwd: string, scope?: "global" | "project") {
  return json<Settings>(cwd, ["config", "list", "--json", ...(scope ? ["--scope", scope] : [])]);
}

function textList(value: unknown) {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

async function skills(cwd: string, projectSelected: boolean): Promise<OmpLibrarySnapshot> {
  const [config, project, profile, available, bundled] = await Promise.all([
    settings(cwd), settings(cwd, "project"), agentRoot(cwd),
    json<{ skills?: { name?: unknown; description?: unknown; source?: unknown; filePath?: unknown; hide?: boolean }[] }>(cwd, ["skill", "list", "--json"]),
    ompBundledAgents(),
  ]);
  const discovered: OmpSkill[] = (available.skills ?? []).flatMap(item => {
    if (typeof item.name !== "string" || typeof item.filePath !== "string") return [];
    const source = typeof item.source === "string" ? item.source : "OMP";
    return [{ id: digest(item.filePath), name: item.name, description: typeof item.description === "string" ? item.description.slice(0, 320) : "",
      source, path: item.filePath, hidden: item.hide === true, ...skillLocation(source, item.filePath, profile, projectSelected ? cwd : undefined) }];
  });
  const paths = new Set(discovered.map(item => item.path));
  for (const [root, source] of [[join(profile, "managed-skills"), "omp-managed:user"], [join(memoryRoot(profile), "skills"), "memory:user"]]) {
    const names = (await children(root)).slice(0, 2500);
    const managed = await Promise.all(names.map(async name => {
      const path = join(root, name, "SKILL.md");
      if (paths.has(path) || !await safeFile(path)) return;
      return { id: digest(path), name, description: "", source, path, hidden: false, available: false, origin: "generated" as const };
    }));
    discovered.push(...managed.filter(item => item !== undefined));
  }
  return { kind: "skills", profile, project: projectSelected ? cwd : undefined,
    enabled: config["skills.enabled"]?.value === true, skillCommands: config["skills.enableSkillCommands"]?.value === true,
    overrides: { enabled: Object.hasOwn(project, "skills.enabled"), exclusions: Object.hasOwn(project, "skills.ignoredSkills") },
    skills: [...discovered, ...bundled.map(agent => agent.item)], exclusions: textList(config["skills.ignoredSkills"]?.value) };
}

async function safeFile(path: string) {
  const entry = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (entry && !entry.isFile()) return undefined;
  return entry;
}

async function agentRoot(cwd: string) {
  const root = await command(cwd, ["config", "path"]);
  if (!isAbsolute(root)) throw new Error("OMP returned an unavailable profile directory.");
  return root;
}

function isSkillId(value: unknown): value is string {
  return typeof value === "string" && value.length <= 98 && value.trim() === value && skillId.test(value);
}

function isSkillVersion(value: unknown): value is string {
  return typeof value === "string" && value.length <= 128 && value.trim() === value && !value.includes("..") && skillVersion.test(value);
}

async function registryCommand(cwd: string, args: string[]) {
  try {
    const run = exec("omp", ["skill", ...args], { cwd, env: ompEnvironment(cwd), timeout: 20_000, maxBuffer: 2 * 1024 * 1024 });
    run.child.stdin?.end();
    return (await run).stdout;
  } catch (error) {
    const { stderr = "", killed, code } = error as { stderr?: string; killed?: boolean; code?: string };
    if (/refusing to install scripts|script.*declined/i.test(stderr)) throw new Error(scriptApproval);
    if (/\b(?:401|403)\b|unauthori[sz]ed|forbidden|authentication|sign[ -]?in required|access denied|stencil login/i.test(stderr)) {
      throw new Error("The skill registry requires an authenticated profile or a registry token.");
    }
    if (killed || /\b5\d\d\b|fetch|network|timed? out|resolve host|connection|ECONNREFUSED|ENOTFOUND|EAI_AGAIN/i.test(stderr)) {
      throw new Error("The OMP skill registry could not be reached. Check your connection and registry URL.");
    }
    if (code === "ENOENT") throw new Error("OMP could not be found on this machine.");
    if (/\b404\b|not found|yanked/i.test(stderr)) throw new Error("That skill version is unavailable in the OMP registry.");
    throw new Error("OMP could not complete this registry request.");
  }
}

async function registryJson<T>(cwd: string, args: string[]): Promise<T> {
  const output = await registryCommand(cwd, args);
  try { return JSON.parse(output) as T; }
  catch { throw new Error("OMP returned an unreadable registry response."); }
}

async function installedSkills(cwd: string): Promise<OmpInstalledSkill[]> {
  const root = await agentRoot(cwd);
  async function entries(file: string): Promise<Record<string, unknown>> {
    const path = join(root, file);
    if (!(await safeFile(path))) return {};
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      if ((await handle.stat()).size > 2 * 1024 * 1024) throw new Error();
      const data = JSON.parse(await handle.readFile("utf8"))?.skills;
      if (data === undefined) return {};
      if (data === null || typeof data !== "object" || Array.isArray(data)) throw new Error();
      return data;
    } catch { throw new Error("OMP's installed-skills list could not be read."); }
    finally { await handle.close(); }
  }
  const [manifest, lock] = await Promise.all([entries("skills.json"), entries("skills.lock.json")]);
  return [...new Set([...Object.keys(manifest), ...Object.keys(lock)])].sort().filter(isSkillId).map(name => {
    const item = lock[name];
    const version = item && typeof item === "object" && "version" in item ? item.version : undefined;
    return { name, version: isSkillVersion(version) ? version : undefined };
  });
}

async function searchSkills(cwd: string, query: string): Promise<OmpRegistrySkill[]> {
  if (typeof query !== "string" || query.length > 120 || /[\u0000-\u001f\u007f]/.test(query) || query.trimStart().startsWith("-")) {
    throw new Error("Enter a search phrase under 120 characters.");
  }
  const keyword = query.trim();
  if (!keyword) return [];
  type Hit = { scope?: string; name?: string; version?: string; description?: string };
  const result = await registryJson<{ hits?: Hit[] }>(cwd, ["search", "--json", keyword]);
  if (!Array.isArray(result?.hits)) throw new Error("OMP returned an unreadable registry response.");
  return result.hits.slice(0, 30).flatMap(hit => {
    if (typeof hit?.scope !== "string" || typeof hit.name !== "string" || !isSkillVersion(hit.version)) return [];
    const name = `@${hit.scope}/${hit.name}`;
    return isSkillId(name) ? [{ name, version: hit.version, description: typeof hit.description === "string" ? hit.description.slice(0, 220) : "" }] : [];
  });
}

type RegistryRequest = Extract<OmpLibraryRequest, { op: "omp-skill-search" | "omp-skill-registry-action" }>;

async function skillRegistry(cwd: string, request: RegistryRequest): Promise<OmpSkillRegistry> {
  let installed: OmpInstalledSkill[] = [];
  try {
    installed = await installedSkills(cwd);
    if (request.op === "omp-skill-search") return { installed, results: await searchSkills(cwd, request.query) };
    if (!isSkillId(request.name)) throw new Error("Choose a skill from the OMP registry.");
    if (request.action === "install") {
      if (!isSkillVersion(request.version)) throw new Error("Choose a release from the OMP registry.");
      const spec = `${request.name}@${request.version}`;
      const info = await registryJson<{ scope?: string; name?: string; version?: string; hasScripts?: boolean; yanked?: boolean }>(cwd, ["info", "--json", spec]);
      if (info?.version !== request.version || `@${info.scope}/${info.name}` !== request.name || info.yanked) {
        throw new Error("That skill version is unavailable in the OMP registry.");
      }
      if (info?.hasScripts === true) throw new Error(scriptApproval);
      if (info?.hasScripts !== false) throw new Error("OMP could not verify whether this release includes scripts.");
      await registryCommand(cwd, ["install", "--global", spec]);
    } else if (request.action === "uninstall") {
      if (!installed.some(skill => skill.name === request.name)) throw new Error("This skill is unavailable in the OMP profile.");
      await registryCommand(cwd, ["uninstall", "--global", request.name]);
    } else {
      throw new Error("Choose an install or removal action.");
    }
    return { installed: await installedSkills(cwd) };
  } catch (error) {
    return { installed, error: error instanceof Error ? error.message : "The OMP registry request failed." };
  }
}

async function children(root: string) {
  return (await readdir(root, { withFileTypes: true }).catch(() => []))
    .filter(entry => entry.isDirectory()).map(entry => entry.name);
}

function memoryRoot(root: string) {
  const xdg = process.env.XDG_STATE_HOME;
  const profile = (process.env.OMP_PROFILE ?? process.env.PI_PROFILE)?.trim();
  const profilePath = profile && profile !== "default" ? ["profiles", profile] : [];
  const defaultRoot = join(homedir(), process.env.PI_CONFIG_DIR || ".omp", ...profilePath, "agent");
  // OMP redirects state for the default agent directory only after the corresponding XDG root exists.
  if (xdg && (process.platform === "linux" || process.platform === "darwin") && root === defaultRoot) {
    const state = join(xdg, "omp", ...profilePath);
    if (existsSync(state)) return join(state, "memories");
  }
  return join(root, "memories");
}

function scopeHash(value: string) {
  // OMP names Mnemopi and Sharpshooter banks using Bun.hash (Wyhash with seed zero).
  // Compute just that hash here so packaged Ryoni does not require a separate Bun binary.
  const input = Buffer.from(value);
  const { length } = input;
  const [first, second, third, fourth] = [0xa0761d6478bd642fn, 0xe7037ed1a0b428dbn, 0x8ebc6af09c88c6e3n, 0x589965cc75374cc3n];
  const mix = (left: bigint, right: bigint) => {
    const product = left * right;
    return BigInt.asUintN(64, product) ^ (product >> 64n);
  };
  const read32 = (offset: number) => BigInt(input.readUInt32LE(offset));
  const read64 = (offset: number) => input.readBigUInt64LE(offset);

  let left = 0n;
  let right = 0n;
  let state = mix(first, second);
  if (length >= 4 && length <= 16) {
    const offset = (length >> 3) * 4;
    left = (read32(0) << 32n) | read32(offset);
    right = (read32(length - 4) << 32n) | read32(length - 4 - offset);
  } else if (length > 0 && length < 4) {
    left = BigInt((input[0] << 16) | (input[length >> 1] << 8) | input[length - 1]);
  } else if (length > 16) {
    let offset = 0;
    if (length >= 48) {
      let parallel1 = state;
      let parallel2 = state;
      for (; offset + 48 < length; offset += 48) {
        state = mix(read64(offset) ^ second, read64(offset + 8) ^ state);
        parallel1 = mix(read64(offset + 16) ^ third, read64(offset + 24) ^ parallel1);
        parallel2 = mix(read64(offset + 32) ^ fourth, read64(offset + 40) ^ parallel2);
      }
      state ^= parallel1 ^ parallel2;
    }
    for (; offset + 16 < length; offset += 16) {
      state = mix(read64(offset) ^ second, read64(offset + 8) ^ state);
    }
    left = read64(length - 16);
    right = read64(length - 8);
  }
  const product = (left ^ second) * (right ^ state);
  return mix(BigInt.asUintN(64, product) ^ first ^ BigInt(length), (product >> 64n) ^ second).toString(36);
}

function limitBankName(name: string) {
  if (name.length <= 64) return name;
  const hash = scopeHash(name);
  const prefix = name.slice(0, 63 - hash.length).replace(/-+$/, "") || "bank";
  return `${prefix}-${hash}`;
}

function sanitizeBankName(value: unknown) {
  if (typeof value !== "string") return undefined;
  const name = value.trim().replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  return name ? limitBankName(name) : undefined;
}

function projectBankName(cwd: string) {
  return limitBankName(`${sanitizeBankName(basename(cwd)) ?? "default"}-${scopeHash(cwd)}`);
}

async function bankRecords(root: string, cwd: string, projectSelected: boolean, config: Settings): Promise<LocalNote[]> {
  const scope = config["mnemopi.scoping"]?.value;
  const configuredName = sanitizeBankName(config["mnemopi.bank"]?.value);
  const shared = configuredName ?? "default";
  const projectName = projectBankName(cwd);
  const project = configuredName ? limitBankName(`${configuredName}-${projectName}`) : projectName;
  const configured = config["mnemopi.dbPath"]?.value;
  const primary = typeof configured === "string" && configured.trim()
    ? resolve(cwd, configured.trim().replace(/^~(?=[/\\]|$)/, homedir()))
    : join(root, "mnemopi", "mnemopi.db");
  const banksDir = join(dirname(primary), "banks");
  const candidates = new Map<string, { path: string; probe: boolean }>();
  if (!projectSelected || scope === "global" || scope === "per-project-tagged") {
    candidates.set(shared, { path: primary, probe: false });
  }
  if (projectSelected && scope !== "global" && project !== shared) {
    candidates.set(project, { path: join(banksDir, project, "mnemopi.db"), probe: false });
  }
  if ((!projectSelected || scope !== "global") && (await lstat(banksDir).catch(() => undefined))?.isDirectory()) {
    for (const bank of (await children(banksDir)).filter(bank => bank !== shared && !candidates.has(bank)).slice(0, 64)) {
      candidates.set(bank, { path: join(banksDir, bank, "mnemopi.db"), probe: projectSelected });
    }
  }

  const records: { updated: string; note: LocalNote }[] = [];
  const now = new Date().toISOString();
  for (const [bank, { path, probe }] of candidates) {
    if (!(await safeFile(path))) continue;
    try {
      const db = new DatabaseSync(path, { readOnly: true });
      try {
        if (probe) {
          // OMP restores legacy banks only when every working-memory row belongs to the current project.
          const result = db.prepare(`SELECT CASE
            WHEN EXISTS(SELECT 1 FROM working_memory WHERE json_extract(metadata_json, '$.cwd') IS NOT ?1) THEN 0
            ELSE EXISTS(SELECT 1 FROM working_memory WHERE json_extract(metadata_json, '$.cwd') = ?1)
            END AS matches`).get({ "?1": cwd });
          if (result?.matches !== 1) continue;
        }
        for (const table of memoryTables) {
          if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table)) continue;
          const rows = db.prepare(`SELECT id, substr(content, 1, 150) AS preview, timestamp FROM ${table}
            WHERE id IS NOT NULL AND superseded_by IS NULL AND (valid_until IS NULL OR valid_until > ?)
            ORDER BY timestamp DESC LIMIT 60`).all(now);
          for (const row of rows) {
            if (typeof row.id !== "string" || typeof row.preview !== "string") continue;
            const title = row.preview.replace(/\s+/g, " ").trim() || "Retained memory";
            const label = bank === shared ? "Shared bank" : bank === project ? basename(cwd) : bank;
            const note: LocalNote = { id: digest(`${path}\n${table}\n${row.id}`), title, path, created: true, backend: "mnemopi",
              scope: `${label} · ${table === "working_memory" ? "Working memory" : "Episodic memory"}`,
              status: "read-only", record: { table, id: row.id } };
            records.push({ updated: String(row.timestamp ?? ""), note });
          }
        }
      } finally { db.close(); }
    } catch { /* Other banks stay available when a database is locked or uses a different schema. */ }
  }
  return records.sort((left, right) => right.updated.localeCompare(left.updated)).slice(0, 120).map(item => item.note);
}

async function notes(root: string, cwd: string, projectSelected: boolean, config: Settings) {
  const records: LocalNote[] = [];
  async function add(path: string, title: string, scope: string, editable: boolean, backend?: LocalNote["backend"]) {
    const found = await safeFile(path);
    if (!found && (backend || await lstat(path).catch(() => undefined))) return;
    records.push({ id: digest(path), title, scope, path, created: !!found, backend,
      status: !found ? "draft" : !editable ? "generated" : found.size <= noteLimit ? "editable" : "read-only" });
  }

  await add(join(root, "AGENTS.md"), "User instructions", "OMP profile · all projects", true);
  const scopeCwd = process.platform === "win32" ? cwd.toLowerCase() : cwd;
  const projectKey = `--${scopeCwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
  const storage = memoryRoot(root);
  if ((await lstat(storage).catch(() => undefined))?.isDirectory()) {
    const projects = (await children(storage)).filter(name => name.startsWith("--") && name.endsWith("--"));
    for (const project of (projectSelected ? projects.filter(key => key === projectKey) : projects).slice(0, 120)) {
      const path = join(storage, project);
      const scope = project === projectKey ? basename(cwd) : project.slice(2, -2);
      await add(join(path, "learned.md"), "Learned preferences and lessons", scope, true, "local");
      await add(join(path, "MEMORY.md"), "Long-term memory", scope, false, "local");
      await add(join(path, "memory_summary.md"), "Startup memory summary", scope, false, "local");
    }
    const decisions = join(storage, "sharpshooter");
    if ((await lstat(decisions).catch(() => undefined))?.isDirectory()) {
      const projectBank = projectBankName(cwd);
      const banks = await children(decisions);
      for (const bank of (projectSelected ? banks.filter(name => name === projectBank) : banks).slice(0, 80)) {
        const scope = bank === projectBank ? basename(cwd) : bank;
        for (const [file, title] of [["architecture.md", "Architecture decisions"], ["product.md", "Product decisions"], ["style.md", "Style decisions"]]) {
          await add(join(decisions, bank, file), title, scope, false, "sharpshooter");
        }
      }
    }
  }
  return [...records, ...await bankRecords(storage, cwd, projectSelected, config)];
}

async function memory(cwd: string, projectSelected: boolean): Promise<OmpLibrarySnapshot> {
  const [config, project, profile] = await Promise.all([settings(cwd), settings(cwd, "project"), agentRoot(cwd)]);
  const backend = config["memory.backend"]?.value as OmpMemoryBackend;
  const files = await notes(profile, cwd, projectSelected, config);
  return { kind: "memory", profile, project: projectSelected ? cwd : undefined,
    backend: backends.has(backend) ? backend : "off", projectOverride: Object.hasOwn(project, "memory.backend"),
    notes: files.map(({ created: _created, record: _record, ...note }) => note) };
}

async function readNote(note: LocalNote): Promise<OmpNote> {
  const { created, record, ...summary } = note;
  let text = "";
  if (record) {
    if (!(await safeFile(note.path))) throw new Error("This OMP memory bank is unavailable.");
    const db = new DatabaseSync(note.path, { readOnly: true });
    try {
      const row = db.prepare(`SELECT substr(content, 1, ?) AS content FROM ${record.table}
        WHERE id = ? AND superseded_by IS NULL AND (valid_until IS NULL OR valid_until > ?)
        LIMIT 1`).get(noteLimit + 1, record.id, new Date().toISOString());
      if (typeof row?.content !== "string") throw new Error("This OMP memory is no longer available.");
      if (Buffer.byteLength(row.content) > noteLimit) throw new Error("This memory record is too large to open in Ryoni.");
      text = row.content;
    } finally { db.close(); }
  } else if (created) {
    const handle = await open(note.path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      if ((await handle.stat()).size > noteLimit) throw new Error("This memory file is too large to open in Ryoni.");
      text = (await handle.readFile()).toString("utf8");
      if (Buffer.byteLength(text) > noteLimit) throw new Error("This memory file is too large to open in Ryoni.");
    } finally { await handle.close(); }
  }
  return { ...summary, text, revision: digest(`${created ? "saved" : "new"}\n${text}`) };
}

async function saveNote(note: LocalNote, text: string, revision: string) {
  if (note.status === "generated" || note.status === "read-only") throw new Error("This OMP memory is read-only.");
  if (typeof text !== "string" || Buffer.byteLength(text) > noteLimit || text.includes("\0")) throw new Error("Enter a text note under 256 KiB.");
  function changed() { return new Error("The note changed in OMP. Reload it before saving."); }
  if ((await readNote(note)).revision !== revision) throw changed();
  if (!(await safeFile(note.path)) && note.created) throw changed();
  const temporary = join(dirname(note.path), `.ryoni-note-${randomUUID()}.tmp`);
  const old = await safeFile(note.path);
  if (!!old !== note.created) throw changed();
  try {
    const file = await open(temporary, "wx", old ? old.mode & 0o777 : 0o600);
    try { await file.writeFile(text); await file.sync(); }
    finally { await file.close(); }
    const current = await safeFile(note.path);
    if (!!current !== note.created || (await readNote(note)).revision !== revision) throw changed();
    await rename(temporary, note.path);
  } finally { await rm(temporary, { force: true }); }
  return readNote({ ...note, created: true, status: "editable" });
}

function mutate<T>(action: () => Promise<T>) {
  const job = mutations.then(action);
  mutations = job.catch(() => undefined);
  return job;
}

async function libraryRequest(request: OmpLibraryRequest, cwd: string, projectSelected: boolean): Promise<OmpLibraryReply> {
  if (request.op === "omp-library") return { ompLibrary: request.kind === "memory" ? await memory(cwd, projectSelected) : await skills(cwd, projectSelected) };
  if (request.op === "omp-skill-search") return { ompRegistry: await skillRegistry(cwd, request) };
  if (request.op === "omp-skill-detail" || request.op === "omp-skill-save" || request.op === "omp-skill-restore" || request.op === "omp-skill-change") {
    return mutate(async () => {
      try {
        const catalog = await skills(cwd, projectSelected);
        const item = catalog.kind === "skills" && catalog.skills.find(skill => skill.id === request.id);
        if (!item) throw new Error("This skill is unavailable in the current OMP profile.");
        if (request.op === "omp-skill-detail") return { ompSkillDetail: item.kind === "agent" ?
          await viewOmpBundledAgent(item.id, request.file) : await viewOmpSkill(item, request.file) };
        if (item.kind === "agent") throw new Error("Bundled agent definitions are read-only.");
        if (request.op === "omp-skill-change") return { ompSkillComparison: await changeOmpSkill(item, request.version) };
        if (typeof request.file !== "string" || !request.file) throw new Error("Choose a file from the skill.");
        return { ompSkillDetail: request.op === "omp-skill-save" ?
          await saveOmpSkill(item, request.file, request.revision, request.text) :
          await saveOmpSkill(item, request.file, request.revision, undefined, request.version) };
      } catch (error) {
        return { ompSkillError: error instanceof Error && !/^[A-Z]+:/.test(error.message) ? error.message : "Ryoni could not finish the skill action." };
      }
    });
  }
  if (request.op === "omp-skill-registry-action") return { ompRegistry: await mutate(() => skillRegistry(cwd, request)) };
  if (request.op === "omp-note" || request.op === "omp-save-note") {
    const resolveNote = async () => {
      const [profile, config] = await Promise.all([agentRoot(cwd), settings(cwd)]);
      const found = (await notes(profile, cwd, projectSelected, config)).find(item => item.id === request.id);
      if (!found) throw new Error("This OMP memory is unavailable.");
      return found;
    };
    return { ompNote: request.op === "omp-note" ? await readNote(await resolveNote())
      : await mutate(async () => saveNote(await resolveNote(), request.text, request.revision)) };
  }
  return mutate(async () => {
    const project = await settings(cwd, "project");
    if (request.op === "omp-skill-access") {
      const key = "skills.ignoredSkills";
      if (Object.hasOwn(project, key)) throw new Error("This project manages its own skill exclusions in OMP settings.");
      if (!/^[a-z0-9@][a-z0-9@._/-]{0,159}$/i.test(request.name) || typeof request.enabled !== "boolean") throw new Error("Choose a skill from the OMP library.");
      const current = textList((await settings(cwd, "global"))[key]?.value);
      const snapshot = await skills(cwd, projectSelected);
      if (snapshot.kind !== "skills" || (!current.includes(request.name) && !snapshot.skills.some(skill => !skill.kind && skill.name === request.name))) {
        throw new Error("This skill is unavailable in the current OMP profile.");
      }
      const next = request.enabled ? current.filter(name => name !== request.name) : [...new Set([...current, request.name])];
      await command(cwd, ["config", "set", key, JSON.stringify(next)]);
      return { ompLibrary: await skills(cwd, projectSelected) };
    }
    if (Object.hasOwn(project, request.key)) throw new Error("This project has a local override for that OMP setting.");
    if (request.key === "skills.enabled" && typeof request.value === "boolean") {
      await command(cwd, ["config", "set", request.key, String(request.value)]);
      return { ompLibrary: await skills(cwd, projectSelected) };
    }
    if (request.key === "memory.backend" && backends.has(request.value)) {
      await command(cwd, ["config", "set", request.key, request.value]);
      return { ompLibrary: await memory(cwd, projectSelected) };
    }
    throw new Error("Choose a valid OMP library setting.");
  });
}

export async function ompLibrary(request: OmpLibraryRequest): Promise<OmpLibraryReply> {
  if (request.op === "omp-library") return ompLibraryRequest(request).catch(error => {
    if (error instanceof OmpMissing) return { ompMissing: true };
    throw error;
  });
  return ompLibraryRequest(request);
}

async function ompLibraryRequest(request: OmpLibraryRequest): Promise<OmpLibraryReply> {
  const registry = request.op === "omp-skill-search" || request.op === "omp-skill-registry-action";
  if (registry || !request.cwd) return withProfile(cwd => libraryRequest(request, cwd, false));
  return libraryRequest(request, await directory(request.cwd), true);
}
