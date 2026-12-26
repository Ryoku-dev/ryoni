import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ResourceLoader, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { ChatImageBlock } from "../../chat-images";
import { maskSecrets, parseMasked } from "../../secret-mask";
import { desktop as findDesktop } from "../../desktop";
import { exactly, list, record, text, type HarnessAdapter, type HarnessEvents, type HarnessRun, type HarnessStart, type ToolContent } from "../adapter";
import { chatWorkdirs, harnessOff } from "../chat-state";
import { OmpError } from "../omp/client";
import { shellEnvironment } from "../omp/environment";
import { sessionEvents } from "../pi/events";
import { approvalBlock } from "../../denial";
import { rewriteShell, rtkEnabled } from "./tooling";
import { asksToKeepGoing, createPace, repeatKey, repeatsOnce } from "./pace";
import { agentDir, loadSdk, probe, providerRevision, runsHere, selectedModel } from "./providers";
import { limitToolText, projectFiles, projectNotes, sessionSettings, setupContext, shorten } from "./context";
import { builtInSkills, isLearnedFolder, learnedList, skillUsed } from "../../learning/skills";
import { asksToBuild, buildNudge, chatFileRules, codingRules, imageResearch, instructions, loadTool, planBlock, planNote, recallRule, skillTool, today } from "./prompt";
import { poolAvoid, poolForceClear } from "./pool";
import { createSubagents } from "./subagents";
import { callWriter, writtenTools } from "./calls";
import { articlePicks, pickWatch, pricedOnly, unbackedNote } from "./derived-picks";
import { showPicksTool } from "./picks";
import { showImageTool, webImagesTool } from "./images";
import { webBrowseTool, type BrowseHandle } from "./browse";
import { obscuraBinary } from "./obscura";
import { asksForPanel } from "./panel-intent";
import { pageTools, webReadTool } from "./read";
import { requestPage, PageRegistry, type ReadFacts, webSearchTool } from "./web";

function interactiveTools(events: HarnessEvents): ToolDefinition[] {
  return [{
    name: "ask_user", label: "Ask a question", description: "Ask the user a focused question in the chat. Never request a password or key here.",
    parameters: { type: "object", required: ["question"], properties: {
      question: { type: "string", minLength: 1, maxLength: 1000 },
      options: { type: "array", maxItems: 6, items: { type: "string", minLength: 1, maxLength: 180 } },
    } },
    async execute(_id, input) {
      const { question, options } = record(input);
      const answer = (await events.ask("Ryoni has a question", [{ id: "answer", question: String(question),
        options: list(options).map(label => ({ label: String(label) })) }]))?.[0];
      return { content: text(answer?.customInput || answer?.selectedOptions.join(", ") || "The user skipped this question."), details: {} };
    },
  }, {
    name: "todo", label: "Update plan", description: "Show or replace the work plan. Include completed steps and keep one step in progress.",
    parameters: { type: "object", required: ["tasks"], properties: { tasks: { type: "array", maxItems: 24, items: {
      type: "object", required: ["content", "status"], properties: { content: { type: "string", minLength: 1, maxLength: 240 },
        status: { type: "string", enum: ["pending", "in_progress", "completed"] } },
    } } } },
    async execute(_id, input) {
      const tasks = list(record(input).tasks).map(record).map(({ content, status }) => ({
        content: String(content), status: status === "completed" ? "completed" as const : status === "in_progress" ? "in_progress" as const : "pending" as const,
      }));
      const phases = [{ name: "", tasks }];
      events.todos(phases);
      return { content: text("Plan updated."), details: { phases } };
    },
  }];
}

const exitOf = (result: { structuredContent?: unknown }) => {
  const code = record(result.structuredContent).exit_code;
  return typeof code === "number" && Number.isInteger(code) ? code : undefined;
};

const textOf = (message: AssistantMessage) => message.content.filter(part => part.type === "text").map(part => part.text).join("\n");
/** Steps and pasted code, and no file written: what a weak route returns for a build ask. */
const proseOnly = (replies: AssistantMessage[]) => {
  const last = replies.at(-1);
  return !!last && last.stopReason === "stop" && !replies.some(row => row.content.some(part => part.type === "toolCall"))
    && /```|^\s*[├└]──/m.test(textOf(last));
};

/** Seconds. Small models write loops that never end, and a command without a limit holds the chat for good. */
const commandLimit = 120;

async function start(options: HarnessStart, events: HarnessEvents): Promise<HarnessRun> {
  const { cwd, tools: { owner } } = options;
  if (harnessOff("ryoni")) throw new OmpError("Ryoni is turned off in Settings › Other agents.");
  const revision = providerRevision(options.model);
  const { modelRuntime, model, thinkingLevel } = await selectedModel(options.model, options.effort, text => events.status(text), !options.persona && (options.kind ?? "code") === "code");
  const sdk = await loadSdk();
  const full = options.builtins === "all";
  // Chat is the general assistant: no project rules, no coding skills, and the coding tools wait behind load_tool.
  const kind = options.persona ? "code" : options.kind ?? "code";
  const general = kind === "chat" && full && !options.ephemeral;
  // A form-filling browser needs the approval path, so only a chat with the full tools gets one.
  const obscura = full ? obscuraBinary() : undefined;
  // This computer reads the prompt itself, so every word of it is time before the first answer,
  // and measured on code a model of this size follows a short brief better than a long one.
  const here = runsHere(model), small = here && kind === "code" && !options.persona || model.contextWindow <= 32768;
  // Chat keeps only what it learned itself; the installed skills are for code.
  // The first folder with a name wins, so a learned skill can never stand in for the owner's or a built-in one.
  const skills = sdk.loadSkills({ cwd, agentDir, includeDefaults: false, skillPaths: full
    ? [...general ? [] : [...options.skills.filter(path => !isLearnedFolder(path)), builtInSkills], ...options.skills.filter(isLearnedFolder)] : [] });
  const learned = skills.skills.filter(skill => isLearnedFolder(skill.filePath));
  // Learned skills get one short line each instead of the SDK's longer entry, and the skill tool reads them.
  const catalog = { ...skills, skills: skills.skills.map(skill => small || learned.includes(skill) ? { ...skill, disableModelInvocation: true } : skill) };
  const host = owner?.tools() ?? [];
  const panelTool = "ryoni_browser";
  const hasPanel = host.some(tool => tool.name === panelTool);
  let panelRequested = false;
  // Keep enough room for a reply on 4K models. They can request the same tools by name.
  const tiny = model.contextWindow < 8192;
  // A pool route reports a wide window, but the free tiers behind it cut a request off on size, so
  // they defer the optional workspace tools like a small model does. Bot answers and desktop actions
  // stay pinned: the owner asks those in chat, and companion work runs on ryoni_ryoku.
  const pooled = model.provider === "pool" && !here;
  const pinned = general ? ["ryoni_goal", "ryoni_secret", "ryoni_ask_owner", "ryoni_memory", "ryoni_recall", "ryoni_ryoku"]
    : tiny ? ["ryoni_goal", "ryoni_prowl", "ryoni_secret", "ryoni_ask_owner"]
    : ["ryoni_goal", "ryoni_prowl", "ryoni_secret", "ryoni_workspace", "ryoni_tasks", ...(pooled ? ["ryoni_bots", "ryoni_ryoku"] : [])];
  // A general chat starts with the few tools it nearly always needs and loads the rest by name.
  const deferred = !options.ephemeral && (general || tiny || (small || pooled) && full && !options.persona) && host.length > 4
    ? host.map(tool => tool.name).filter(name => name !== panelTool && !pinned.includes(name)) : [];
  if (general) deferred.push("edit", "ls");
  // A 4K window cannot carry the web tools and their guidance and still leave a reply, so they wait behind load_tool too.
  const lazyWeb = tiny && !options.ephemeral && !options.persona && options.builtins !== "none";
  const desktop = host.some(t => t.name === "ryoni_ryoku");
  // Some chats never get desktop control whatever the owner chose: the Controller,
  // and work that arrives from a connector. So this must not send them to the switch.
  // Only the stable summary belongs in the instructions. The live desktop travels with each
  // turn, so a chat that reopens, or a desktop that moved, cannot rewrite this head section.
  const ryoku = await findDesktop();
  const desktopSummary = desktop ? await ryoku?.summary()
    : !options.ephemeral && ryoku
      ? "Ryoku desktop control is not part of this chat unless a message says otherwise. Never describe a desktop action, shortcut or helper as something you can do." : undefined;
  // The day is the one live thing in the head section: a chat that runs past midnight should search for the
  // year it is in now, so the prompt is rebuilt when the date changes and not before.
  const head = (day: string) => [options.persona ? options.instructions : instructions(host.some(t => t.name === "ryoni_prowl"), rtkEnabled(), small,
    !!deferred.length || lazyWeb, host.some(t => t.name === "ryoni_ryoport"), !!obscura, lazyWeb, day, { shell: !!ryoku, tool: desktop }, kind, here),
    // The Ryoni prompt replaces pi's own preamble, so nothing else names the file and shell tools.
    full && !options.persona && (general ? chatFileRules : codingRules),
    general && host.some(t => t.name === "ryoni_recall") && recallRule,
    options.builtins !== "none" && !lazyWeb && imageResearch(small || !full), desktopSummary, desktop && !options.persona && ryoku?.guide].filter(Boolean).join("\n");
  let clock = "", prompt = "";
  const system = () => {
    const day = today();
    if (day !== clock) { clock = day; prompt = head(day); }
    return prompt;
  };
  const files = full && !general ? sdk.loadProjectContextFiles({ cwd, agentDir }).map(file => ({ ...file, content: maskSecrets(file.content) })) : [];
  const agentsFiles = small ? projectFiles(files, model.contextWindow) : files;
  // Only Ryoni supplies executable resources. Never discover a project's extensions, shell settings or provider overrides.
  const resources: ResourceLoader = {
    getExtensions: () => ({ extensions: [], errors: [], runtime: sdk.createExtensionRuntime() }),
    getSkills: () => catalog, getPrompts: () => ({ prompts: [], diagnostics: [] }), getThemes: () => ({ themes: [], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles }),
    getSystemPrompt: () => system(),
    getAppendSystemPrompt: () => options.persona ? [] : [small ? projectNotes(options.instructions, model.contextWindow) : options.instructions,
      ...(small || !learned.length ? [] : [learnedList(learned)]),
      ...new Set(host.flatMap(tool => tool.instructions ?? []))],
    getSystemPromptSource: () => undefined, getAppendSystemPromptSources: () => [],
    extendResources() {}, async reload() {},
  };
  const customTools: ToolDefinition[] = !owner ? [] : host.map(tool => ({
    name: tool.name, label: tool.label, description: tool.name === panelTool && !model.input.includes("image")
      ? `${tool.description} This model cannot see images; use snapshot instead of screenshot.` : tool.description, parameters: tool.parameters,
    async execute(_id, input, signal) {
      signal?.throwIfAborted();
      const result = await owner.call(tool.name, record(input), signal ?? new AbortController().signal);
      if (result.isError) throw new Error(result.content.flatMap(block => block.type === "text" ? [block.text] : []).join("\n"));
      return { content: result.content, details: result.details ?? {} };
    },
  }));
  // Read-only and keyless, so any chat or bot that may use tools can search without asking first.
  // A page the model picks is fetched only by the full tools: a search-only bot searches and nothing more.
  const pace = createPace(!!options.assigned, Date.now, cwd !== homedir() && dirname(cwd) !== chatWorkdirs());
  const earlier = new Map<string, Awaited<ReturnType<ToolDefinition["execute"]>>>();
  const listings: ReadFacts = new Map();
  const pages = new PageRegistry();
  let browse: BrowseHandle | undefined;
  if (options.builtins !== "none") {
    customTools.push(webSearchTool(requestPage, listings, pages), webImagesTool(requestPage, listings, pages));
    if (full) {
      // A bounded model keeps its whole window for the reply, so it is not offered this tool either.
      if (!small) customTools.push(showImageTool(requestPage, pages));
      // Reading a page is asked about only when nobody in this chat named it: a search returned it, or the
      // owner wrote it. web_read and web_browse ask for the page themselves, so the harness does not ask twice.
      const ask = options.access !== "full"
        ? (title: string, detail: string) => events.approve({ title, detail }).then(value => value !== "deny")
        : async () => true;
      customTools.push(showPicksTool(requestPage, listings, pages), webReadTool({ request: requestPage, seen: listings, pages, ask }));
      // Without Obscura there is no headless browser, and ryoni_browser stays the only one.
      browse = webBrowseTool({ pages, ask, binary: () => obscura });
      if (browse) customTools.push(browse.tool);
    }
  }
  const subagents = full && !options.persona && !general ? createSubagents({ cwd, resources, modelRuntime, model, thinkingLevel, events,
    prowl: customTools.find(tool => tool.name === "ryoni_prowl") }) : undefined;
  if (full) {
    if (small && !general || learned.length) customTools.push(skillTool(small ? skills.skills : learned));
    if (subagents) customTools.push(subagents.tool);
    const bash = sdk.createBashToolDefinition(cwd, { exposeSessionEnvironment: false, spawnHook: ctx => ({ ...ctx, env: shellEnvironment(ctx.cwd) }) });
    if (here) bash.parameters = { ...bash.parameters, properties: { ...bash.parameters.properties, timeout: Object.assign({}, bash.parameters.properties.timeout, { description: `Timeout in seconds. ${commandLimit} unless given; give more for a slow build or install` }) } };
    customTools.push(...repeatsOnce([sdk.createReadToolDefinition(cwd) as ToolDefinition, bash as ToolDefinition], earlier, cwd));
    if (!options.persona) customTools.push(...interactiveTools(events).filter(tool => !general || tool.name !== "todo"));
  }

  if (lazyWeb) deferred.push(...customTools.filter(tool => pageTools.includes(tool.name)).map(tool => tool.name));
  // Loaded web tools stay on together, so a search, read, then picks turn does not drop the search.
  // Every tool named in one step stays too: a second load_tool call must not take back the first.
  const web = new Set<string>(), loaded = new Set<string>();
  if (deferred.length) customTools.push(loadTool(deferred, name => {
    (pageTools.includes(name) ? web : loaded).add(name);
    session.setActiveToolsByName([...initial, ...web, ...loaded, ...(panelRequested ? [panelTool] : [])]);
  }));

  const watch = pickWatch();
  customTools.forEach((tool, at) => { customTools[at] = watch.watch(tool); });

  const sessions = join(agentDir, "sessions");
  if (!options.ephemeral) await mkdir(sessions, { mode: 0o700, recursive: true });
  const path = options.resume && sdk.SessionManager.findById(cwd, options.resume, sessions);
  if (options.resume && !path) throw new OmpError("Ryoni could not resume this session.");
  const sessionManager = options.ephemeral ? sdk.SessionManager.inMemory(cwd)
    : path ? sdk.SessionManager.open(path, sessions) : sdk.SessionManager.create(cwd, sessions);
  const tools = [...(full ? ["edit", "write", "ls"] : []), ...customTools.map(tool => tool.name)];
  const initial = tools.filter(name => name !== panelTool && !deferred.includes(name));
  const { session } = await sdk.createAgentSession({
    cwd, agentDir, modelRuntime, model, sessionManager, resourceLoader: resources,
    settingsManager: sdk.SettingsManager.inMemory(sessionSettings(model.contextWindow, general)),
    thinkingLevel, tools, customTools,
  });

  if (deferred.length || hasPanel) session.setActiveToolsByName(initial);
  if (options.only && !exactly(session.getActiveToolNames(), options.only)) {
    session.dispose();
    throw new OmpError("Ryoni could not limit this job to the app's tools.");
  }
  setupContext(session, model.contextWindow, desktop, () => [pace.line(), options.plan?.() ? planNote : ""].filter(Boolean).join("\n"), !!options.only);
  const questions = host.some(tool => tool.name === "ryoni_ask_owner");
  const before = session.agent.beforeToolCall;
  session.agent.beforeToolCall = async (context, signal) => {
    const { toolCall: { name }, args } = context;
    if (name === panelTool && !panelRequested) return { block: true, reason: "Keep research in the chat. The owner can open the panel from a page card." };
    if (name === panelTool && record(args).action === "screenshot" && !model.input.includes("image")) {
      return { block: true, reason: "This model cannot see images; use snapshot instead." };
    }
    // Sibling tools may run in parallel before the question reaches the host.
    if (questions && name !== "ryoni_ask_owner" && context.assistantMessage.content.some(
      part => part.type === "toolCall" && part.name === "ryoni_ask_owner",
    )) return { block: true, reason: "Wait for the owner’s answer before doing more work." };
    // Plan first is read on every call, so Start building takes effect on the next tool the model tries.
    const planning = !!options.plan?.() && !options.persona;
    if (planning && (name === "write" || name === "edit")) return { block: true, reason: planBlock };
    if (name === "bash") rewriteShell(args);
    if (name === "bash" && here && !record(args).timeout) Object.assign(args as object, { timeout: commandLimit });
    // A call that may change something makes every earlier answer in this turn suspect.
    if (!repeatKey(name, record(args), cwd)) earlier.clear();
    pace.step(name);
    // The host tools reach this machine even when the harness builtins are off, so they ask
    // whenever the chat is not full access. That is where OMP would run with always-ask.
    const hostTool = name === "ryoni_ryoku" || name === "ryoni_ryoport" || name.startsWith("studio_");
    if ((full || hostTool) && (options.access !== "full" || planning && (name === "bash" || hostTool)) && !ryoku?.studio.reads.includes(name) && !pageTools.includes(name) && !["read", "ls", "ask_user", "todo", "skill", "load_tool", "ryoni_prowl", "ryoni_ask_owner", "ryoni_memory", "ryoni_remember", "ryoni_recall", "ryoni_goal"].includes(name)) {
      const { command, path, ...rest } = record(args);
      const detail = maskSecrets(name === "bash" && typeof command === "string" ? command : JSON.stringify({ path, command, ...rest }));
      const approval = await events.approve({ title: name, detail: detail.length > 4000 ? detail.slice(0, 4000) + "… (truncated)" : detail });
      const reason = approvalBlock(approval, signal?.aborted);
      if (reason) return { block: true, reason };
    }
    return before?.(context, signal);
  };
  const after = session.agent.afterToolCall;
  session.agent.afterToolCall = async (context, signal) => {
    const changes = await after?.(context, signal);
    const content = changes?.content ?? context.result.content;
    const details = changes?.details ?? context.result.details;
    // Replacing content drops structured content, and a command's exit code lives there. The row needs
    // it to tell a command that ran and found nothing from a tool that could not run at all.
    const code = context.toolCall.name === "bash" ? exitOf(context.result) : undefined;
    // SDK edit metadata can contain surrounding lines that the text response never shows.
    return { ...changes, details: parseMasked(JSON.stringify({ ...(details ?? {}), ...(code === undefined ? {} : { exitCode: code }) })),
      content: content.map(part => part.type === "text" ? { ...part, text: limitToolText(maskSecrets(part.text), model.contextWindow) } : part) };
  };

  if (!options.ephemeral) events.native(sessionManager.getSessionId(), sessionManager.getSessionFile());
  events.commands(skills.skills.map(skill => ({ name: "skill:" + skill.name, description: skill.description, source: "skill" })));
  // pi settles a turn before the build nudge's run has started, and the chat closes the turn on that
  // event. Hold it until this send() is over, or the files the nudge writes never reach the chat.
  // A nudged send settles again at the end of its own run, and by then a queued follow-up can be
  // streaming, so a send releases only the last end it heard, once, as that send finishes.
  let held: { end?: Parameters<HarnessEvents["end"]>[0], over: Promise<void> } = { over: Promise.resolve() };
  // A free model that writes `show_picks` into its answer instead of calling it gets the same cards:
  // the markup comes out of the text and the real tool runs, and the turn ends only once it reported.
  const writable = new Map(customTools.filter(tool => writtenTools.includes(tool.name)).map(tool => [tool.name, tool]));
  const writeRun = 25_000;
  // Stop in the chat aborts a call the model wrote as text, the same as a real one.
  let stopWrites = new AbortController();
  const writer = callWriter(events, [...writable.keys()], async (call, id) => {
    const tool = writable.get(call.name)!;
    const signal = AbortSignal.any([AbortSignal.timeout(writeRun), stopWrites.signal]);
    const done = await tool.execute(id, call.args, signal, undefined, undefined as never);
    return { content: done.content.map(part => part.type === "text" ? { ...part, text: maskSecrets(part.text) } : part) as ToolContent[],
      details: record(parseMasked(JSON.stringify(done.details ?? {}))), isError: !!done.isError };
  });
  // show_picks draws its own cards. The others only help if the model reads what they found.
  const feedBack = new Set(["web_search", "web_images", "web_read"]);
  // Ember standing in for an empty pool says so under the reply, as any pool route does
  const routed = options.model?.provider === "pool" && model.provider === "ember" ? "pool:ember/ember" : undefined;
  const observe = sessionEvents({
    ...events,
    usage: used => events.usage(routed ? { ...used, routed } : used),
    step: () => { loaded.clear(); writer.step(); events.step(); },
    delta: (kind, block, said) => {
      if (kind !== "text") return events.delta(kind, block, said);
      const safe = writer.pour(block, said);
      if (safe) events.delta("text", block, safe);
    },
    block: (kind, block, whole) => {
      if (kind !== "text") return events.block(kind, block, whole);
      // An answer that was nothing but a call settles with no text, so the block never opens.
      events.block("text", block, writer.block(block, whole));
    },
    end: result => {
      const send = held;
      send.end = result;
      void Promise.all([send.over, writer.idle()]).then(() => { if (send.end === result) { send.end = undefined; events.end(result); } });
    },
  }, "Ryoni");
  const unsubscribe = session.subscribe(event => {
    if (event.type === "message_end" || event.type.startsWith("tool_execution_") || event.type === "auto_retry_start")
      observe(record(parseMasked(JSON.stringify(event))));
    else observe(event);
  });
  // A shopping or place turn that read the web and drew no cards gets them from what it read.
  async function drawOwedPicks(ownerText: string) {
    const items = watch.items(ownerText), tool = writable.get("show_picks");
    if (items.length < 2 || !tool || stopWrites.signal.aborted) return;
    const id = "ryoni-derived-picks", args = { title: "From the pages I read", items };
    const signal = AbortSignal.any([AbortSignal.timeout(writeRun), stopWrites.signal]);
    const result = await tool.execute(id, args as never, signal, undefined, undefined as never).catch(() => undefined);
    // Product cards need a page-listed price. A turn that read only articles gets up to three marked article cards.
    const details = pricedOnly(record(result?.details)) ?? articlePicks(record(result?.details));
    if (!result || !details || stopWrites.signal.aborted) return;
    events.toolStart({ id, name: "show_picks", args });
    events.toolEnd(id, { content: result.content.map(part => part.type === "text" ? { ...part, text: maskSecrets(part.text) } : part) as ToolContent[],
      details: record(parseMasked(JSON.stringify(details))), isError: false });
  }
  const stale = () => revision !== providerRevision(options.model) || harnessOff("ryoni");
  async function turn(message: string, images: ChatImageBlock[], ownerText: string) {
    if (stale()) throw new OmpError("Ryoni’s providers changed. Check the selected model and try again.");
    if (images.length && !model.input.includes("image")) throw new OmpError("Choose a model with image support for this attachment.");
    pages.named(ownerText);
    const named = /^\s*\/skill:([\w-]+)/.exec(message)?.[1];
    if (named) skillUsed(learned.find(skill => skill.name === named)?.filePath ?? "");
    watch.reset();
    pace.turn(!!options.goal?.() || asksToBuild(ownerText) || asksToKeepGoing(ownerText));
    earlier.clear();
    if (hasPanel) {
      panelRequested = asksForPanel(ownerText);
      const active = session.getActiveToolNames().filter(name => name !== panelTool);
      session.setActiveToolsByName(panelRequested ? [...active, panelTool] : active);
    }
    const failed = (error: unknown) => { throw new OmpError(maskSecrets(error instanceof Error ? error.message : "Ryoni could not reach the model.")); };
    const before = session.messages.length;
    stopWrites = new AbortController();
    await session.prompt(message, { images }).catch(failed);
    // A search or read the model wrote as text ran for the cards. Hand it the results so it can answer.
    for (let round = 0; round < 2; round++) {
      await writer.idle();
      const found = writer.take().filter(row => feedBack.has(row.call.name));
      if (!found.length || stopWrites.signal.aborted) break;
      const content = found.map(row => `${row.call.name} ${JSON.stringify(row.call.args)}:\n` +
        row.result.content.map(part => part.type === "text" ? part.text : "").join("\n")).join("\n\n");
      await session.sendCustomMessage({ customType: "ryoni-text-results", display: false, content:
        "The calls you wrote ran. Answer the owner from these results, and do not write another call as text.\n\n" +
        limitToolText(content, model.contextWindow) }, { triggerTurn: true }).catch(failed);
    }
    await drawOwedPicks(ownerText);
    // A price in the answer that no page read this turn listed is said to be unchecked, under the answer.
    const last = session.messages.slice(before).filter(row => row.role === "assistant").at(-1) as AssistantMessage | undefined;
    const answer = last ? textOf(last) : "";
    const unbacked = stopWrites.signal.aborted ? [] : watch.unbacked(answer, ownerText || message);
    if (unbacked.length) { const note = unbackedNote(unbacked); events.delta("text", "ryoni-price-note", note); events.block("text", "ryoni-price-note", note); }
    // A weak free route plans the files in its reasoning and still answers with steps. Ask it once,
    // on the owner's own words only, and send the next tool turn elsewhere with a call required.
    if (!full || options.persona || options.ephemeral || !asksToBuild(ownerText)) return;
    const replies = session.messages.slice(before).filter(row => row.role === "assistant") as AssistantMessage[];
    if (!proseOnly(replies)) return;
    if (pooled) poolAvoid(session.sessionId, replies.at(-1)?.responseModel ?? "", true);
    try {
      await session.sendCustomMessage({ customType: "ryoni-build", content: buildNudge, display: false }, { triggerTurn: true });
    } catch (error) {
      // The turn never reached the pool, so nothing is left to consume the one forced tool turn.
      poolForceClear(session.sessionId);
      failed(error);
    }
  }
  return {
    stale, subagents, compact: () => shorten(session, sdk.estimateTokens), historyBytes: small ? Math.floor(model.contextWindow / 2) : undefined,
    send(message, images, ownerText = "") {
      const run = turn(message, images, ownerText);
      // A failed send is ended by the chat with its error, so the end it held must not go out first.
      const send: typeof held = { over: Promise.resolve() };
      send.over = run.then(() => undefined, () => { send.end = undefined; });
      held = send;
      return run;
    },
    async steer(message) {
      if (!session.isStreaming) throw new OmpError("Queue this message for the next turn.");
      await session.steer(message);
    },
    pendingSteering: clear => clear ? session.clearQueue().steering : session.getSteeringMessages(),
    interrupt: async () => { stopWrites.abort(); await Promise.all([session.abort(), subagents?.stop()]); },
    async close() {
      unsubscribe();
      await Promise.all([session.isStreaming && session.abort(), subagents?.stop(), browse?.close()]);
      session.dispose();
      events.closed();
    },
  };
}

export const ryoni: HarnessAdapter = { id: "ryoni", install: [], probe, start };
