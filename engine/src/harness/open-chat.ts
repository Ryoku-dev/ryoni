import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, relative } from "node:path";
import type { HarnessId } from "../../../desktop/src/harness/harness-api";
import type { ProjectChatAccess } from "../../../desktop/src/model";
import { ompSessionRoots, type Entry } from "../chat/saved-chats";
import { openChatClient } from "./chat-client";
import { chatHarness, chatWorkdir, createRyoniChat, rememberNative, saveChatGoal } from "./chat-state";
import { learnedFolders } from "../learning/skills";
import { isChatChat } from "../../../desktop/src/chat/chat-kind";
import { noProjectRules } from "./ryoni/prompt";
import { harnessAdapter, harnessModels, readyModels, ryoniOpensWith } from "./registry";
import type { OmpChatModel } from "../../../desktop/src/chat/chat-api";

const untitled = "New conversation";
type Other = Exclude<HarnessId, "omp">;

/** The skills installed in Ryoni, for harnesses that do not look in OMP's folder themselves. */
export async function skillFolders() {
  const folder = await ompSessionRoots().then(roots => join(dirname(roots[0]), "skills")).catch(() => undefined);
  return folder && existsSync(folder) ? [folder] : [];
}

export async function firstModel(id: Other): Promise<OmpChatModel | undefined> {
  const opens = id === "ryoni" ? await ryoniOpensWith() : undefined, models = await readyModels(id);
  const model = opens ?? models.find(row => row.default) ?? models[0];
  return model && { provider: model.provider, id: model.id, name: model.name };
}

export async function openHarnessChat(entry: Entry, access: ProjectChatAccess | undefined, instructions: string | ((kind: "chat" | "code") => string | Promise<string>)) {
  const own = chatHarness(entry.id), id = own?.harness as Other;
  const rules = id === "claude" && existsSync(join(entry.cwd, "AGENTS.md")) && !existsSync(join(entry.cwd, "CLAUDE.md"))
    ? "\nThis project keeps its rules in AGENTS.md. Read it before your first change." : "";
  // A Ryoni chat with no project works in a folder of its own instead of the home root, and says so.
  const workdir = id === "ryoni" ? own?.workdir : undefined;
  if (workdir) await mkdir(workdir, { recursive: true, mode: 0o700 }).catch(() => undefined);
  const kind = isChatChat({ local: entry.local ?? entry.cwd === homedir(), harness: id }) ? "chat" : "code";
  const home = id === "ryoni" && !workdir && entry.cwd === homedir() ? `\n${noProjectRules}` : "";
  const where = workdir ? `\nThis chat has no project. Its folder, ${workdir}, was made for it: create new files there.` : home;
  return openChatClient(harnessAdapter(id), {
    // A chat without a name is listed by its first message.
    chat: { ...entry, title: entry.title === untitled ? undefined : entry.title }, model: own?.model ?? await firstModel(id), effort: own?.effort, access, workdir,
    instructions: (typeof instructions === "string" ? instructions : await instructions(kind)) + rules + where, kind, plan: () => !!chatHarness(entry.id)?.plan,
    goal: { load: () => chatHarness(entry.id)?.goal, save: (goal, chatId) => saveChatGoal(chatId, goal), plan: () => !!chatHarness(entry.id)?.plan },
    skills: [...await skillFolders(), ...id === "ryoni" ? learnedFolders(kind === "chat" ? [{ scope: "chat" }] : [{ scope: "project", cwd: entry.cwd }, { scope: "code" }]) : []],
    models: () => harnessModels(id), native: own?.native?.[id],
    remember: (native, chatId) => { void rememberNative(entry.id, chatId, id, native); },
  });
}

/** Where a new chat is saved: beside OMP's own for the same folder, so the OMP in a terminal finds it too. */
export async function newHarnessEntry(cwd: string, title: string | undefined, harness: Other, model?: OmpChatModel, effort?: string, plan?: boolean): Promise<Entry> {
  const id = randomUUID(), [root] = await ompSessionRoots();
  const inside = relative(homedir(), cwd);
  const bucket = inside.startsWith("..") ? `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--` : `-${inside.replace(/[/\\:]/g, "-")}`;
  const chosen = model ?? await firstModel(harness);
  // The marker is what lets a delete move this file later; a harness switch alone never does.
  // The chat stays "no project": only where it puts new work changes.
  const workdir = harness === "ryoni" && cwd === homedir() ? chatWorkdir(id) : undefined;
  await createRyoniChat(id, { harness, model: chosen, effort, workdir, ...(plan && harness === "ryoni" ? { plan } : {}) });
  return { id, cwd, title: title || untitled, path: join(root, bucket, `${new Date().toISOString().replace(/[:.]/g, "-")}_${id}.jsonl`), local: cwd === homedir(), updated: Date.now(), harness, model: chosen, workdir };
}
