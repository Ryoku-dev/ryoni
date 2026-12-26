import { readCharacter } from "./bot-characters";
import { controllerDocuments } from "./controller-documents";
import { chatMessageLimit, controllerBotId, defaultPreferences, isAlertMode, newBot, sharedModel, permissionLabels, type Bot, type ModelSelection, type Workspace } from "./model";
import { isHarness } from "./harness/harness-api";
import { renamedLocal } from "./harness/local-api";
import { normalizeOmpThreadStates } from "./chat/thread-state";
import { browserViewports, defaultVisualBrowser } from "./visual-browser-api";
import { followsDesktop } from "./integrations/ryoku/ryoku-native-api";

const diskId = "demo:disk";
const diskTask = "downloads-pass";
const exampleMessages = new Set(["s1", "s2", "s3", "s4", "weekly-1", "weekly-2", "memory-1", "memory-2"]);
const builtInBots = new Set([diskId, "demo:memory", "demo:updates", "demo:focus", controllerBotId]);

export function newController(): Bot {
  return { ...newBot(), id: controllerBotId, name: "Controller", icon: "network",
    instructions: controllerDocuments["SOUL.md"], systemPrompt: controllerDocuments["SYSTEM.md"], memory: controllerDocuments["MEMORY.md"],
    purpose: "Create workers, coordinate assignments, and answer questions about your team." };
}

export function initialWorkspace(): Workspace {
  const home = "controller-home";
  return {
    version: 2, bots: [newController()], selectedBot: controllerBotId, selectedThreads: { [controllerBotId]: home },
    theme: "dark", preferences: defaultPreferences,
    threads: [{ id: home, botId: controllerBotId, title: "Home Chat", messages: [], draft: "", files: [] }],
    tasks: [], routines: [], runs: [], approvals: [],
  };
}

export const storageKey = "ryoni.workspace.v1";

const workerTitles: Record<string, string> = {
  [diskId]: "Storage specialist", "demo:memory": "Memory analyst", "demo:updates": "Package monitor", "demo:focus": "Planning assistant",
};

function modelSelection(value?: Partial<Omit<ModelSelection, "harness">> & { harness?: string }): ModelSelection {
  const harness = isHarness(value?.harness) && value.harness !== "omp" && value.provider !== "auto" ? value.harness : undefined;
  return renamedLocal({
    ...(harness ? { harness } : {}),
    provider: typeof value?.provider === "string" && /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(value.provider) ? value.provider : sharedModel.provider,
    model: typeof value?.model === "string" ? value.model.trim().slice(0, 240) : "",
    thinkingLevel: typeof value?.thinkingLevel === "string" && /^[a-z][a-z0-9-]{0,23}$/.test(value.thinkingLevel) ? value.thinkingLevel : undefined,
  });
}

function movedFrom(value: unknown, key = "movedFrom") {
  const old = value as (Partial<ModelSelection> & { at?: number; dismissed?: boolean }) | undefined;
  if (!old || typeof old !== "object" || !Number.isFinite(old.at)) return {};
  return { [key]: { ...modelSelection({ ...old, harness: old.harness }), ...(old.harness && isHarness(old.harness) ? { harness: old.harness } : {}), at: old.at!, ...(old.dismissed ? { dismissed: true } : {}) } };
}

export function normalizeWorkspace(input: unknown): Workspace | undefined {
  const state = input as (Omit<Workspace, "version" | "bots"> & { version: number; bots: (Omit<Bot, "harness"> & { harness?: string })[] }) | null;
  if (!state || ![1, 2].includes(state.version) || !Array.isArray(state.bots)
    || ![state.threads, state.tasks, state.routines, state.runs, state.approvals].every(Array.isArray)
    || !state.selectedThreads || !["dark", "light"].includes(state.theme)) return;
  const roster: typeof state.bots = state.bots.some(bot => bot.id === controllerBotId) ? state.bots : [...state.bots, newController()];
  const reading = state.preferences?.reading;
  return {
    ...state,
    version: 2,
    ryokuDefaults: state.ryokuDefaults ?? 1,
    selectedBot: roster.some(bot => bot.id === state.selectedBot) ? state.selectedBot : roster[0].id,
    bots: roster.map(({ harness, ...bot }) => {
      if (bot.memoryUse !== undefined && bot.memoryUse !== "all" && bot.memoryUse !== "chat") bot.memoryUse = "off";
      const selection = modelSelection({ ...bot, harness });
      const permission = Object.hasOwn(permissionLabels, bot.permission) ? bot.permission : "read-only";
      const character = readCharacter(bot.character);
      const jobTitle = typeof bot.jobTitle === "string" ? bot.jobTitle.trim().slice(0, 60) : workerTitles[bot.id];
      if (state.version === 1) {
        if (builtInBots.has(bot.id) && !selection.model && ["openai", "ollama"].includes(selection.provider)) return { ...bot, ...sharedModel, permission, jobTitle, character };
        if (!bot.provider && harness === "Claude Code") selection.provider = "anthropic";
      }
      const project = typeof bot.project === "string" && bot.project.startsWith("/") && bot.project.length <= 4096 && !bot.project.includes("\0")
        ? bot.project : undefined;
      return { ...bot, ...selection, project, permission, jobTitle, character, ...movedFrom(bot.movedFrom) };
    }),
    teams: state.teams?.map(team => ({ ...team, posts: team.posts ?? [], replies: team.replies ?? [] })),
    threads: state.threads.map(thread => ({ ...thread,
      permission: thread.permission && Object.hasOwn(permissionLabels, thread.permission) ? thread.permission : undefined,
      messages: thread.messages.map(message =>
      exampleMessages.has(message.id) ? { ...message, preview: true } : message) })),
    approvals: state.approvals.filter(approval => approval.id !== "disk-approval"),
    tasks: state.tasks.map(task => task.botId === diskId && [diskTask, "disk-summary"].includes(task.id)
      ? { ...task, action: "storage-review" } : task),
    ompProjects: state.ompProjects?.filter(path => typeof path === "string" && path.startsWith("/")).slice(0, 140),
    hiddenOmpProjects: state.hiddenOmpProjects?.filter(path => typeof path === "string" && path.startsWith("/")).slice(0, 140),
    ompThreadStates: normalizeOmpThreadStates(state.ompThreadStates),
    ompChatAccess: state.ompChatAccess && typeof state.ompChatAccess === "object" ? Object.fromEntries(Object.entries(state.ompChatAccess)
      .filter(([id, access]) => /^[a-z0-9][a-z0-9-]{5,89}$/i.test(id) && (access === "ask" || access === "full"))) : undefined,
    // Stopping a run can restore several queued messages into a single draft.
    ompDrafts: state.ompDrafts && typeof state.ompDrafts === "object" ? Object.fromEntries(Object.entries(state.ompDrafts)
      .filter(([id, text]) => /^[a-z0-9][a-z0-9-]{5,89}$/i.test(id) && typeof text === "string" && text.length && text.length <= (chatMessageLimit + 2) * 21).slice(-140)) : undefined,
    sharedChats: state.sharedChats && typeof state.sharedChats === "object" ? Object.fromEntries(Object.entries(state.sharedChats)
      .flatMap(([id, chats]) => Array.isArray(chats) ? [[id, chats.filter(chat => typeof chat?.id === "string" && (chat.kind === "project" || chat.kind === "bot"))]] : [])) : undefined,
    preferences: {
      chatAlerts: isAlertMode(state.preferences?.chatAlerts) ? state.preferences.chatAlerts : undefined,
      ...(reading && { reading: {
        size: reading.size === "compact" || reading.size === "large" ? reading.size : "standard",
        activity: reading.activity === "expanded" || reading.activity === "quiet" ? reading.activity : "summary",
        wrapCode: reading.wrapCode === true,
      } }),
      // The old empty selection followed OMP's current model. Preserve explicit choices.
      ...movedFrom(state.preferences?.sharedModelMovedFrom, "sharedModelMovedFrom"),
      sharedModel: !state.preferences?.sharedModel?.provider || state.preferences.sharedModel.provider === "auto"
        ? defaultPreferences.sharedModel : modelSelection(state.preferences.sharedModel),
      knowledge: { ...defaultPreferences.knowledge, ...state.preferences?.knowledge },
      prowlEnabled: state.preferences?.prowlEnabled !== false,
      preferRtk: state.preferences?.preferRtk !== false,
      // Ryoni is Ryoku's companion, so the look starts on. Builds before this one wrote
      // `native: false` into every workspace they loaded, so a stored off there cannot be told
      // apart from the default and is repaired once, then marked. Desktop control and Ryoport
      // are permissions: they keep their stored value and the first chat screen offers them.
      ryoku: {
        native: state.ryokuDefaults === undefined || followsDesktop(state.preferences?.ryoku),
        machines: state.preferences?.ryoku?.machines === true,
        agentDesktop: state.preferences?.ryoku?.agentDesktop === true,
        isoSource: typeof state.preferences?.ryoku?.isoSource === "string" && state.preferences.ryoku.isoSource.startsWith("/") &&
          state.preferences.ryoku.isoSource.length <= 4096 ? state.preferences.ryoku.isoSource : undefined },
      // Dark was only ever the default. Light, or turning Ryoku's look off, was a choice to keep.
      systemTheme: state.preferences?.systemTheme ?? (state.theme === "dark" && followsDesktop(state.preferences?.ryoku)),
      visualBrowser: {
        agent: state.preferences?.visualBrowser?.agent !== false,
        openPanel: state.preferences?.visualBrowser?.openPanel !== false,
        desktopForBots: state.preferences?.visualBrowser?.desktopForBots === true,
        viewport: Object.hasOwn(browserViewports, state.preferences?.visualBrowser?.viewport ?? "") ? state.preferences.visualBrowser!.viewport : defaultVisualBrowser.viewport,
        appearance: state.preferences?.visualBrowser?.appearance === "light" || state.preferences?.visualBrowser?.appearance === "dark" ? state.preferences.visualBrowser.appearance : "system",
      },
      ompAutoSettleDays: state.preferences?.ompAutoSettleDays === null ? null :
        Number.isInteger(state.preferences?.ompAutoSettleDays) && state.preferences.ompAutoSettleDays! >= 1 && state.preferences.ompAutoSettleDays! <= 90
          ? state.preferences.ompAutoSettleDays : undefined,
    },
  };
}

export function loadLegacyWorkspace(): Workspace | undefined {
  try {
    return normalizeWorkspace(JSON.parse(localStorage.getItem(storageKey) ?? "null"));
  } catch {
    return undefined;
  }
}
