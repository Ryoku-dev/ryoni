import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { controllerBotId, settingsBotId, type Bot, type ModelSelection, type Thread } from "../../desktop/src/model";
import { harnessNames, isRyoniDefault } from "../../desktop/src/harness/harness-api";
import { nativeFiles } from "./harness/chat-state";
import { openBotChat } from "./harness/open-bot";
import { OmpError, type OmpFrame } from "./harness/omp/client";
import { projectDirectory } from "./projects/projects";
import { botSessionDirectory, openBotHome } from "./bot-home";
import { formatStorage, reviewStorage } from "./storage";
import type { HostTool } from "./chat/host-tools";
import { readBotDocuments } from "./bot-files";
import { botSystemPrompt, usesBotMemory } from "./bot-prompt";
import { botModelSelection } from "./harness/omp/models/connections";
import { ryoniOpensWith } from "./harness/registry";
import { cardAnswers, watchBotToolApprovals } from "./bot-tool-approval";
import { endSecretTurn } from "./secret-requests";
import { messageTextWithImages, type ChatImageBlock } from "./chat-images";
import { mentionBlock, turnContext } from "./attachment-context";
import { desktop, forgetDesktop } from "./desktop";
import { botKit, botRun, plainLadder } from "./bot-kit";
import { acquireBotClient, closeBotClient, releaseBotClient, syncBotHostTools } from "./bot-session";

const storageTool = {
  name: "review_downloads_storage", label: "Review Downloads", loadMode: "essential",
  description: "Read totals by file type from Downloads and free space on the home filesystem. Makes no changes.",
  parameters: { type: "object", properties: {}, additionalProperties: false },
};

/** The model a bot answers with now. */
export async function botModel(bot: Bot, shared: ModelSelection) {
  const choice = { ...botModelSelection(bot, shared), harness: "ryoni" as const };
  // Named here, so a bot kept warm on Ember opens again when the default moves back to Ryoni Auto.
  const opens = isRyoniDefault(choice.provider, choice.model) ? await ryoniOpensWith() : undefined;
  return opens ? { ...choice, provider: opens.provider, model: opens.id } : choice;
}

export async function agentReply(bot: Bot, shared: ModelSelection, thread: Thread, text: string, requireStorage: boolean,
  toolsForHome?: (home: string) => HostTool[], modelContext?: string,
  live?: { signal: AbortSignal; phase: (status: string) => void; frame: (frame: OmpFrame) => void }, inbound = false, direct = false, images?: ChatImageBlock[],
  visual?: { context: string; project?: string; interactiveHost: boolean; desktop: boolean; automation?: boolean; ownerChat?: boolean; asked?: boolean; keep?: boolean; ownerText?: string; denied?: (tool: string) => void;
    /** Instructions of a bot that holds one app's tools. It gets those and nothing else, and the harness refuses to start with more. */
    app?: string;
    team?: { web: boolean; beforePrompt: (provider: string) => Promise<void> } }) {
  // Whatever road leads here, this bot never runs with a bot's usual tools.
  if (bot.id === settingsBotId && !visual?.app) throw new OmpError("Settings only answers in its own chat.");
  const manager = bot.id === controllerBotId;
  const allowStorage = !manager && !visual?.app && !visual?.team && !inbound && bot.capabilities.includes("storage");
  const choice = await botModel(bot, shared);
  // An assigned worker may have interactive tools. Only a direct user message opts in to personal chat notes.
  const conversational = toolsForHome && !visual?.automation;
  const mode = inbound ? "connector" : (conversational ? "chat" : "automation");
  const documents = await readBotDocuments(bot, !visual?.team && usesBotMemory(bot, mode, !!visual?.ownerChat));
  const context = visual?.app ? [visual.app, documents["SYSTEM.md"], documents["SOUL.md"]].filter(Boolean).join("\n\n")
    : botSystemPrompt(bot, documents, mode, direct, !!visual?.ownerChat);
  const run = visual?.app ? "app" : botRun(manager, inbound, direct, !!visual?.team, !!visual?.asked);
  const kit = botKit(run, bot.permission, { direct, interactiveHost: visual?.interactiveHost, teamWeb: visual?.team?.web });
  const home = await openBotHome(bot.id);
  const project = direct && !inbound && !manager ? visual?.project ?? bot.project : undefined;
  const cwd = project ? await projectDirectory(project) : home;
  const directory = await botSessionDirectory(home, thread.id);
  live?.signal.throwIfAborted();
  const tools = toolsForHome?.(cwd) ?? [];
  const ryoku = tools.some(tool => tool.name === "ryoni_ryoku") ? await desktop() : undefined;
  const ladder = (run === "chat" || run === "asked" || run === "unattended") && (ryoku ? ryoku.ladder(kit) : plainLadder(kit));
  const prompt = [context, visual?.context, ladder].filter(Boolean).join("\n\n");
  const harness = choice.harness;
  const owner = { text: "" };
  const warm = await acquireBotClient(thread.id, { harness, provider: choice.provider, model: choice.model, thinkingLevel: choice.thinkingLevel,
    cwd, directory, prompt, permission: bot.permission, builtins: kit.builtins, access: kit.access, approvalUi: kit.approvalUi, web: kit.web }, !!visual?.keep, async () => {
    live?.phase(`Connecting to ${harnessNames[harness]}`);
    const other = await openBotChat(choice, directory, cwd, { instructions: prompt, access: kit.access, builtins: kit.builtins, only: visual?.app ? tools.map(tool => tool.name) : undefined, ownerText: () => owner.text, assigned: run === "unattended" || run === "team" || run === "asked" });
    return { client: other.client, other, owner };
  });
  const { client, other } = warm;
  // A warm client outlives this turn, so the typed text is set again on every turn.
  if (warm.owner) warm.owner.text = visual?.ownerText ?? "";
  const canceled = new AbortController();
  const stop = AbortSignal.any([canceled.signal, ...(live ? [live.signal] : [])]);
  const desktopKey = `bot:${thread.id}`;
  const unsubscribe = client.subscribe(frame => {
    if (frame.type === "auto_compaction_end" || frame.type === "manual_compaction_end") forgetDesktop(desktopKey);
    // The approval card answers this command, so the chat gets no dialog for it too. A frame the card
    // watcher ignores (no usable id) still reaches the chat, or the bot would wait with no prompt.
    if (!(kit.approvalUi && cardAnswers(frame))) live?.frame(frame);
  });
  const stopApprovals = kit.approvalUi ? watchBotToolApprovals(client, bot, thread, stop, tools.some(tool => tool.name === "ryoni_remember"), visual?.denied) : undefined;
  const abortClient = () => { void closeBotClient(warm); };
  stop.addEventListener("abort", abortClient, { once: true });
  let scan: Promise<string> | undefined;
  let reviewedStorage = false;
  let keep = false;
  let askedForSecret = false;
  try {
    stop.throwIfAborted();
    if (!warm.session) {
      await client.request("set_event_filter", { events: null, messageUpdates: "delta" }, 2500).catch(() => undefined);
      warm.session = other!;
    }
    const { model, resumed } = warm.session;
    const fresh = !resumed && warm.turns === 0;
    if (allowStorage) tools.push({ ...storageTool, loadMode: "essential", run: async () => {
      scan ??= reviewStorage(stop).then(formatStorage);
      const report = await scan.catch(() => { throw new OmpError("Ryoni could not finish the storage review."); });
      reviewedStorage = true;
      return report;
    } });
    await syncBotHostTools(warm, tools.map(tool => tool.name === "ryoni_secret" ? { ...tool, run(input, signal) {
      // A live harness could keep a secret in memory after its session file is scrubbed.
      askedForSecret = true;
      return tool.run(input, signal);
    } } : tool), stop);
    const earlier = !requireStorage && thread.messages.at(-1)?.role === "user" && thread.messages.at(-1)?.text === text ? thread.messages.slice(0, -1) : thread.messages;
    const history = fresh ? earlier.filter(message => !message.preview && !message.failed && (message.text || message.images?.length)).slice(-12)
      .map(message => `${message.role === "user" ? "User" : "Ryoni"}: ${messageTextWithImages(message).slice(0, 1500)}`).join("\n") : "";
    // The live desktop rides the turn, where the harness takes its per-turn context.
    if (fresh || !ryoku) forgetDesktop(desktopKey);
    const seen = await ryoku?.turn(desktopKey, true);
    const expanded = turnContext(text, [seen?.block, mentionBlock(modelContext)]);
    const message = text.trimStart().startsWith("/") ? `User message: ${expanded}` : expanded;
    const said = history ? `Earlier Ryoni conversation for context:\n${history}\n\nCurrent message:\n${expanded}` : message;
    await visual?.team?.beforePrompt(model.provider);
    stop.throwIfAborted();
    live?.phase("Waiting for model");
    const reply = await client.prompt(said, stop, images?.length ? images : undefined);
    seen?.accepted();
    const answer = reply || (scan && reviewedStorage ? await scan : undefined);
    if (requireStorage && !reviewedStorage) throw new OmpError("The model did not run the Downloads tool. Choose a model that supports tool calls and try again.");
    if (!answer) throw new OmpError("The model finished without a reply. Start a new chat if this one is long, or try a different model in Bot settings.");
    stop.throwIfAborted();
    keep = !!visual?.keep && !askedForSecret;
    return { text: answer, reviewedStorage, harness, model: { provider: model.provider, id: model.id } };
  } finally {
    stop.removeEventListener("abort", abortClient);
    canceled.abort();
    unsubscribe();
    stopApprovals?.();
    if (!keep) await closeBotClient(warm);
    try {
      const sessionFiles = (await readdir(directory).catch(() => [])).filter(name => name.endsWith(".jsonl"));
      await endSecretTurn(thread.id, [...sessionFiles.map(name => join(directory, name)), ...other ? nativeFiles(other.chatId) : []]);
    } catch (error) {
      await closeBotClient(warm);
      throw error;
    }
    if (keep && !live?.signal.aborted) await releaseBotClient(warm);
    else if (keep) await closeBotClient(warm);
  }
}
