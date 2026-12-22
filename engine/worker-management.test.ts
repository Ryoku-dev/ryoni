import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

test("Controller manages workers through an isolated OMP provider", async t => {
  const root = await mkdtemp(join(tmpdir(), "ryoni-workers-"));
  const agent = join(root, "omp", "agent");
  const home = join(root, "home");
  await mkdir(agent, { recursive: true });
  await mkdir(home, { recursive: true });
  const env = {
    RYONI_ENGINE_HOME: join(root, "engine"), HOME: home, XDG_CONFIG_HOME: join(home, "config"),
    XDG_STATE_HOME: join(home, "state"), XDG_DATA_HOME: join(home, "data"), XDG_CACHE_HOME: join(home, "cache"),
    PI_CONFIG_DIR: join(root, "omp"), PI_CODING_AGENT_DIR: agent, OMP_PROFILE: "default",
  };
  const previous = Object.keys(env).map(key => [key, process.env[key]] as const);
  Object.assign(process.env, env);
  t.after(async () => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  });

  await writeFile(join(agent, "models.yml"), `providers:
  mock-provider:
    baseUrl: http://127.0.0.1:1/v1
    api: openai-completions
    auth: none
    models:
      - id: swift
        name: Swift Luna 6
        input: [text, image]
        cost: { input: 0.1, output: 0.2, cacheRead: 0, cacheWrite: 0 }
      - id: smart
        name: Smart Luna 5.6
        reasoning: true
        cost: { input: 4, output: 8, cacheRead: 0, cacheWrite: 0 }
`);
  await writeFile(join(agent, "config.yml"), "modelRoles:\n  default: mock-provider/smart\n  smol: mock-provider/swift\n");
  const { openStore } = await import("./src/store");
  const { botAutomationTools, saveAutomation } = await import("./src/bot-automation");
  const { botModelSelection, openBotSession } = await import("./src/harness/omp/models/connections");
  const { openOmp } = await import("./src/harness/omp/client");
  const { pendingConversationApprovals, answerConversationApproval } = await import("./src/conversation-approvals");
  const store = await openStore();
  const { initialWorkspace } = await import("../desktop/test-workspace");
  const workspace = initialWorkspace();
  // This fixture explicitly tests the optional OMP catalog, including its default.
  workspace.preferences = { ...workspace.preferences, sharedModel: { provider: "mock-provider", model: "smart" } };
  store.read().workspace = workspace;
  await t.test("Controller never requests interactive tools during a background decision", async () => {
    const { newController } = await import("../desktop/src/fixtures");
    const { controllerDocuments } = await import("../desktop/src/controller-documents");
    const { botSystemPrompt } = await import("./src/bot-prompt");
    const manager = newController();
    const deciding = botSystemPrompt(manager, controllerDocuments, "automation", false);
    assert.doesNotMatch(deciding, /ryoni_tasks|ryoni_teams|Inspect the worker/);
    assert.match(deciding, /No tools are available/);
    assert.match(botSystemPrompt(manager, controllerDocuments, "chat"), /ryoni_tasks/);
    assert.match(botSystemPrompt(manager, { ...controllerDocuments, "SYSTEM.md": "Use short sentences." }, "automation", false), /Use short sentences/);
  });
  await t.test("bot notes stay with the bot, survive a rename and stay out of shared teams and connectors", async () => {
    const { readBotDocuments, handleBotFiles } = await import("./src/bot-files");
    const { botSystemPrompt } = await import("./src/bot-prompt");
    const { rememberSecret } = await import("./src/secret-mask");
    const bot = store.read().workspace.bots[0];
    const path = "MEMORY.md";
    const file = (await handleBotFiles(bot, { op: "bot-file-read", botId: bot.id, path })).botFile!;
    const save = (text: string, revision = file.revision) =>
      handleBotFiles(bot, { op: "bot-document-save", botId: bot.id, path, text, revision });
    const note = "Use numbered summaries on Mondays.";
    const saved = await save(note);
    assert.ok(saved.botFile);
    assert.match((await save("lost update")).botFileError!, /changed on disk/);
    const staleScope = await handleBotFiles(bot, { op: "bot-document-save", botId: bot.id, path, text: "lost scope",
      revision: saved.botFile.revision, expectedMemoryUse: "off" });
    assert.match(staleScope.botFileError!, /settings changed/);
    const current = await readBotDocuments({ ...bot, name: "New name" });
    assert.equal(current[path], note);
    assert.ok(botSystemPrompt(bot, current, "chat").includes(note));
    assert.match(botSystemPrompt(bot, current, "chat"), /ryoni_remember/);
    assert.doesNotMatch(botSystemPrompt({ ...bot, memoryUse: "off" }, current, "chat"), /ryoni_remember/);
    assert.doesNotMatch(botSystemPrompt(bot, current, "chat", true, false), /ryoni_remember/);
    assert.doesNotMatch(botSystemPrompt({ ...bot, memoryUse: "all" }, current, "automation"), /ryoni_remember/);
    assert.equal(bot.memoryUse, "chat", "new assistants start with direct chat memory");
    assert.ok(!botSystemPrompt(bot, current, "automation").includes(note));
    assert.ok(botSystemPrompt({ ...bot, memoryUse: "all" }, current, "automation").includes(note));
    assert.ok(botSystemPrompt({ ...bot, memoryUse: undefined }, current, "automation").includes(note), "keep existing scope for older bots");
    assert.ok(!botSystemPrompt(bot, current, "connector").includes(note));
    assert.ok(!botSystemPrompt(bot, current, "chat", false).includes(note));
    for (const mode of ["chat", "automation", "connector"] as const) {
      assert.ok(!botSystemPrompt({ ...bot, memoryUse: "off" }, current, mode).includes(note));
    }
    assert.equal((await readBotDocuments(bot, false))[path], "");
    assert.equal((await readBotDocuments({ ...bot, id: "other", memory: "" }))[path], "");
    rememberSecret("synthetic-credential-for-test");
    for (const text of ["password: dummy", "bad\0note", "synthetic-credential-for-test", "x".repeat(12001)]) {
      const rejected = await save(text, saved.botFile.revision);
      assert.ok(rejected.botFileError && !rejected.botFileError.includes(text));
      assert.equal((await readBotDocuments(bot))[path], note);
    }
    const cleared = await save("", saved.botFile.revision);
    assert.equal(cleared.botFile?.text, "");
    assert.equal((await readBotDocuments(bot))[path], "", "an old seed must not resurrect a forgotten note");
    await save(file.text, cleared.botFile!.revision);
  });
  await t.test("even a full access bot waits for the owner to save a note in a direct conversation", async () => {
    const { botMemoryTool } = await import("./src/bot-memory");
    const { handleBotFiles, readBotDocuments } = await import("./src/bot-files");
    const bot = { ...store.read().workspace.bots[0], id: "lily", name: "Lily", memory: "" };
    const origin = { id: "home", title: "Home", kind: "bot" as const, botId: bot.id, fullAccess: true };
    const tool = botMemoryTool(bot, origin, () => bot);
    const path = "MEMORY.md";
    const read = async () => (await readBotDocuments(bot))[path];
    const offer = (note: string, signal = new AbortController().signal) => tool.run({ note }, signal);
    const pending = async () => {
      for (let i = 0; i < 100 && !pendingConversationApprovals().length; i++) await delay(5);
      const [request] = pendingConversationApprovals();
      assert.equal(request?.action, "remember");
      assert.equal(request.target, "Lily");
      return request;
    };
    const note = "Use a blue heading.";
    const declined = assert.rejects(offer(note), /approve/);
    const first = await pending();
    assert.equal(first.detail, note);
    assert.equal(await read(), "");
    answerConversationApproval(first.id, false);
    await declined;
    assert.equal(await read(), "");
    const abort = new AbortController();
    const canceled = assert.rejects(offer(note, abort.signal));
    await pending();
    abort.abort();
    await canceled;
    assert.equal(pendingConversationApprovals().length, 0);
    const accepted = offer(note);
    const edited = "Use a blue heading on Mondays.";
    const review = await pending();
    assert.throws(() => answerConversationApproval(review.id, true, "secret: fixture"), /sensitive/);
    assert.equal(await read(), "");
    const saving = answerConversationApproval(review.id, true, edited);
    assert.throws(() => answerConversationApproval(review.id, true, edited), /saving/i);
    await saving;
    assert.match(String(await accepted), /Saved/);
    assert.equal(await read(), "- " + edited + "\n");
    assert.match(String(await offer(edited)), /already/i);
    for (const entry of ["", "secret: fixture", "x".repeat(601)]) await assert.rejects(offer(entry));
    assert.equal(pendingConversationApprovals().length, 0);
    const blocked = offer("Use numbered lists.");
    const stale = await pending();
    const file = (await handleBotFiles(bot, { op: "bot-file-read", botId: bot.id, path })).botFile!;
    await handleBotFiles(bot, { op: "bot-document-save", botId: bot.id, path, revision: file.revision, text: "Other edit." });
    await assert.rejects(async () => answerConversationApproval(stale.id, true, edited), /changed/);
    assert.equal((await pending()).id, stale.id);
    assert.equal(await read(), "Other edit.");
    await answerConversationApproval(stale.id, true, "Number every list.");
    assert.match(String(await blocked), /Saved/);
    assert.equal(await read(), "Other edit.\n- Number every list.\n");
    const disabled = assert.rejects(offer("Keep it brief."), /approve/);
    const last = await pending();
    bot.memoryUse = "off";
    await assert.rejects(async () => answerConversationApproval(last.id, true), /changed/);
    answerConversationApproval(last.id, false);
    await disabled;
    await assert.rejects(offer("One more."), /changed/);
    assert.equal(await read(), "Other edit.\n- Number every list.\n");
  });
  const sent: string[] = [];
  const origin = { id: "home", title: "Manager", kind: "bot" as const, botId: "controller", fullAccess: false };
  const tools = botAutomationTools(store, () => origin, id => sent.push(id));
  const execute = async (input: Record<string, unknown>, index = 0) => {
    const value = await tools[index].run(input, AbortSignal.timeout(20000));
    assert.equal(typeof value, "string");
    return JSON.parse(String(value));
  };
  async function pending() {
    for (let i = 0; i < 100; i++) {
      const entry = pendingConversationApprovals()[0];
      if (entry) return entry;
      await delay(100);
    }
    throw new Error("No owner approval was requested.");
  }
  await t.test("model lookup resolves the actual default and exposes safe availability, price and effort metadata", async () => {
    const catalog = await execute({ action: "models", provider: "mock-provider", query: "Swift mock" });
    assert.equal(catalog.defaultModel.id, "smart");
    assert.equal(catalog.routineCandidate.id, "swift");
    assert.equal(catalog.total, 1);
    assert.equal(catalog.models[0].estimatedUsdPerMillionTokens.output, 0.2);
    assert.ok(catalog.models[0].thinkingLevels.includes("low"));
    assert.ok(!JSON.stringify(catalog).includes("127.0.0.1"));
    const version = await execute({ action: "models", provider: "mock-provider", query: "6 Luna" });
    assert.deepEqual(version.models.map((m: { id: string }) => m.id), ["swift"]);
    const before = await execute({ action: "inspect", botId: "demo:disk" });
    assert.equal(before.effectiveModel.id, "smart");
    assert.deepEqual(sent.splice(0), ["demo:disk"]);
  });
  await t.test("owner denial rejects an elevated hire without creating a bot", async () => {
    const job = execute({ action: "create", name: "Movie", permission: "full", workload: "routine" });
    const request = await pending();
    assert.equal(request.action, "hire");
    assert.match(request.detail!, /Full access/);
    assert.match(request.detail!, /mock-provider\/swift/);
    answerConversationApproval(request.id, false);
    await assert.rejects(job, /did not approve/);
    assert.equal(store.read().revision, 0);
    assert.deepEqual(sent, []);
  });
  origin.fullAccess = true;
  const created = await execute({ action: "create", workload: "routine", name: "Movie", jobTitle: "Video editor", permission: "ask", character: "Slice" });
  const botId = created.id;
  const current = () => store.read().workspace.bots.find(bot => bot.id === botId)!;
  await t.test("a trusted Controller can select and reconfigure a worker, preserving its chat and portrait", async () => {
    assert.equal(created.model, "swift");
    assert.equal(created.character, "Slice");
    assert.equal(current().character, "rocket");
    assert.equal(created.permission, "ask");
    const prior = current();
    const chat = store.read().workspace.selectedThreads[botId];
    const result = await execute({ action: "update", botId, model: "smart", provider: "mock-provider", thinkingLevel: "low", permission: "full", purpose: "Compress movies" });
    assert.equal(result.status, "updated");
    assert.equal(result.effectiveModel.thinkingLevel, "low");
    assert.equal(current().model, "smart");
    assert.equal(current().permission, "full");
    assert.equal(current().jobTitle, prior.jobTitle);
    assert.equal(current().character, prior.character);
    assert.equal(store.read().workspace.selectedThreads[botId], chat);
    assert.deepEqual(sent.splice(0), [botId, botId]);
    assert.deepEqual(pendingConversationApprovals(), []);
    const inherited = await execute({ action: "update", botId, provider: "auto", thinkingLevel: "medium" });
    assert.equal(inherited.effectiveModel.id, "smart");
    assert.equal(botModelSelection(current(), store.read().workspace.preferences.sharedModel).thinkingLevel, "medium");
    assert.equal((await openStore()).read().workspace.bots.at(-1)?.thinkingLevel, "medium");
    await execute({ action: "assign", title: "Check audio", prompt: "Check the new clip.", botId });
    await execute({ action: "list", botId: "demo:disk" }, 1);
    assert.deepEqual(sent.splice(0), [botId, botId, "demo:disk"]);
  });
  await t.test("the next turn in an existing session uses the new model and resets stale effort", async () => {
    const workspace = join(root, "worker");
    const dir = join(workspace, "sessions");
    await mkdir(dir, { recursive: true });
    const timestamp = new Date().toISOString();
    const history = [
      { type: "session", version: 3, id: "test", cwd: workspace },
      { type: "model_change", id: "716a4055", parentId: null, model: "mock-provider/smart" },
      { type: "thinking_level_change", id: "716a4056", parentId: "716a4055", thinkingLevel: "minimal" },
      { type: "message", id: "716a4057", parentId: "716a4056",
        message: { role: "user", content: [{ type: "text", text: "test" }], timestamp: Date.now() } },
    ];
    await writeFile(join(dir, "test.jsonl"), history.map(row => JSON.stringify({ ...row, timestamp })).join("\n") + "\n");
    async function resume(model: string, thinkingLevel?: string) {
      const client = await openOmp(workspace, ["--session-dir", dir]);
      try {
        const result = await openBotSession(client, { provider: "mock-provider", model, thinkingLevel }, dir);
        assert.equal(result.resumed, true);
        const state = await client.request<{ model: { id: string }; thinkingLevel: string }>("get_state");
        assert.equal(state.model.id, model);
        return state.thinkingLevel;
      } finally { await client.close(); }
    }
    assert.equal(await resume("swift", "low"), "low");
    assert.equal(await resume("smart"), "high");
  });
  await t.test("invalid choices, project chats, self-edits and workers cannot elevate access", async () => {
    const revision = store.read().revision;
    await assert.rejects(execute({ action: "update", botId: "controller", permission: "full" }), /Only the owner/);
    await assert.rejects(execute({ action: "update", botId, permission: "invalid" }), /Choose read-only/);
    await assert.rejects(execute({ action: "update", botId, model: "missing" }), /exact harness, provider/);
    await assert.rejects(execute({ action: "update", botId, thinkingLevel: "maximum" }), /supported reasoning/);
    const project = botAutomationTools(store, () => ({ id: "project", kind: "project", title: "Project" }))[0];
    await assert.rejects(project.run({ action: "update", botId, permission: "full" }, AbortSignal.timeout(2000)), /Only Controller/);
    await assert.rejects(project.run({ action: "create", name: "External", permission: "ask" }, AbortSignal.timeout(2000)), /Only Controller/);
    assert.deepEqual(botAutomationTools(store, () => ({ ...origin, botId })).map(tool => tool.name), ["ryoni_automations"]);
    assert.equal(store.read().revision, revision);
    assert.deepEqual(sent, []);
  });
  await t.test("approval only applies to the settings and worker the owner reviewed", async () => {
    origin.fullAccess = false;
    const job = execute({ action: "update", botId, permission: "ask", model: "swift" });
    const ask = await pending();
    assert.equal(ask.action, "configure");
    assert.match(ask.detail!, /Full access → Ask for approval/);
    assert.match(ask.detail!, /mock-provider\/swift/);
    await store.write(({ workspace }) => ({
      workspace: { ...workspace, bots: workspace.bots.map(bot => bot.id === botId ? { ...bot, permission: "read-only" } : bot) },
      result: undefined,
    }));
    answerConversationApproval(ask.id, true);
    await assert.rejects(job, /worker changed/);
    assert.equal(current().permission, "read-only");
    assert.deepEqual(sent, []);
  });
  await t.test("only project-created automations carry their source chat, including after edits", async () => {
    const project = { id: "project-a", title: "First project chat", kind: "project" as const };
    const automation = botAutomationTools(store, () => project).find(tool => tool.name === "ryoni_automations")!;
    const job = automation.run({ action: "create", title: "Daily review", prompt: "Read the status", botId,
      cadence: "Daily", time: "08:30" }, AbortSignal.timeout(3000));
    const request = await pending();
    assert.equal(request.action, "schedule");
    answerConversationApproval(request.id, true);
    await job;
    const routine = store.read().workspace.routines.find(row => row.sourceChatId === project.id);
    assert.ok(routine);
    await saveAutomation(store, { op: "automation-save", automation: { ...routine, time: "09:15" } });
    assert.equal(store.read().workspace.routines.find(row => row.id === routine.id)?.sourceChatId, project.id);
    const other = await saveAutomation(store, { op: "automation-save", automation: { ...routine, id: "manual-test" } });
    assert.equal(store.read().workspace.routines.find(row => row.id === other)?.sourceChatId, undefined);
  });
  await t.test("a worker can hand a short decision back to the owner", async () => {
    const { questionTool } = await import("./src/task-flow-runtime");
    let received = "";
    const ask = questionTool(text => { received = text; });
    const signal = AbortSignal.timeout(2000);
    await assert.rejects(ask.run({ question: "   " }, signal), /short question/);
    await assert.rejects(ask.run({ question: "x".repeat(1201) }, signal), /short question/);
    assert.equal(received, "");
    await ask.run({ question: "  Pine or plum? " }, signal);
    assert.equal(received, "Pine or plum?");
  });
  await t.test("abilities help answers a whole question without hijacking project or persona chat", async () => {
    const { productContext } = await import("./src/conversation-tools");
    assert.equal(productContext("What can you do to speed up this query?", { ryoku: true }), undefined);
    assert.equal(productContext("What can you do?", { ryoku: true, persona: true }), undefined);
    const standalone = productContext("What can you do?")!;
    assert.match(standalone, /work in project chats/);
    assert.doesNotMatch(standalone, /desktop|Ryoku/);
    assert.match(productContext("What can you do in Ryoku?", { ryoku: true })!, /work in project chats[\s\S]*live desktop summary/);
    // The desktop help names the selection shortcut. A chat that cannot use it must not be fed it.
    const off = productContext("What can you do on my Ryoku desktop?", { ryoku: true, desktop: false })!;
    assert.doesNotMatch(off, /Super \+ Alt \+ Space|selection assistant/, "no shortcut the chat cannot reach");
    assert.match(off, /Do not assume Agent desktop control is on/, "and the guard still goes with it");
    assert.match(productContext("What can you do on my Ryoku desktop?", { ryoku: true, desktop: true })!, /Super \+ Alt \+ Space/);
    const goal = productContext("What can Ryoni do with goals?", { ryoku: true })!;
    assert.match(goal, /New goal/);
    assert.doesNotMatch(goal, /live desktop summary/);
  });
  await t.test("Ryoku help requires a desktop question, not the name of a command", async () => {
    const { productContext } = await import("./src/conversation-tools");
    const desktop = { ryoku: true };
    for (const question of ["How does ryoku-shell load plugins?", "Why does `ryoku update` fail with a 404?",
      "What changed in ryoku update?", "What can you do in ryoku-shell?", "Where does ryoku-hub write its config?"]) {
      assert.equal(productContext(question, desktop), undefined, question);
    }
    const question = "Why is my Ryoku desktop so slow?";
    assert.equal(productContext(question, { ...desktop, persona: true }), undefined);
    assert.equal(productContext(question), undefined);
    assert.match(productContext(question, desktop)!, /System check in Ryoku Settings/);
  });
  await t.test("a project chat can create, launch and follow a Ryoni bot without opening OMP or a separate board", async () => {
    const { ryoniAuto } = await import("../desktop/src/model");
    const { ryoniChatLink } = await import("../desktop/src/chat-links-api");
    const { productContext, workerWorkspaceTool } = await import("./src/conversation-tools");
    const quickStart = productContext("In Ryoni, where do I create a bot, do I need a folder, and how would I give it a goal?");
    assert.match(quickStart!, /Bots → New bot/);
    assert.match(quickStart!, /optional/);
    assert.match(quickStart!, /New goal.*\/goal/);
    assert.doesNotMatch(quickStart!, /Nori|changelog|project-1234/);
    assert.match(productContext("How do I turn on Oni Helper?", { ryoku: true })!, /Super \+ Alt \+ Space/);
    assert.match(productContext("How do I turn on Oni Helper?")!, /Oni Helper are not available on this computer/);
    const models = productContext("How do Ryoni models work?")!;
    assert.match(models, /Ryoni Auto tries your free providers first/);
    assert.doesNotMatch(models, /\bpool\b/i);
    assert.equal(productContext("Write a Telegram bot with a daily goal."), undefined);
    assert.equal(productContext("/goal What should my bot do?"), undefined);
    assert.equal(productContext("How do I write a bot using Python?"), undefined);
    const { openTaskFlow, taskTool } = await import("./src/task-flow-runtime");
    const { workspace } = store.read();
    workspace.preferences = { ...workspace.preferences, sharedModel: ryoniAuto };
    const project = { id: "project-1234", title: "Build", kind: "project" as const, cwd: root, fullAccess: true };
    let starts = 0;
    const [bots] = botAutomationTools(store, () => project, undefined, () => starts++);
    const submit = async (input: Record<string, unknown>) => JSON.parse(String(await bots.run(input, AbortSignal.timeout(2000))));
    const hire = { action: "create", name: "Nori", purpose: "Review release notes", prompt: "Check this changelog" };
    const created = await submit(hire);
    assert.equal(created.permission, "full");
    assert.equal(created.harness, "ryoni");
    assert.equal(created.followsDefault, true);
    assert.equal(created.effectiveModel.provider, "pool");
    assert.equal(created.effectiveModel.id, "auto");
    assert.equal(created.monitored, true);
    assert.equal(created.project, root);
    const monitor = (id: string) => store.read().workspace.tasks.find(task => task.id === id)?.flow;
    const first = monitor(created.taskId)!;
    assert.equal(first.sourceChat, ryoniChatLink({ kind: "omp", id: project.id }));
    assert.equal(first.stage, "ready");
    assert.equal(first.project, root);
    assert.equal(starts, 1);
    assert.equal((await submit(hire)).status, "already-exists");
    assert.equal(starts, 1);
    const next = { action: "assign", botId: created.id, prompt: "Review formatting" };
    const assigned = await submit(next);
    assert.equal(monitor(assigned.taskId)?.stage, "ready");
    assert.equal(starts, 2);
    assert.equal(monitor((await submit({ ...next, start: false })).taskId)?.stage, "held");
    assert.equal(starts, 2);
    const flows = openTaskFlow(store, new Set(), async () => false);
    const tasks = taskTool(store, flows, () => project);
    const list = JSON.parse(String(await tasks.run({ action: "list", scope: "chat" }, AbortSignal.timeout(1000))));
    assert.equal(list.length, 3);
    assert.equal(list[0].inThisChat, true);
    const other = taskTool(store, flows, () => ({ ...project, id: "project-456" }));
    assert.equal(await other.run({ action: "list", scope: "chat" }, AbortSignal.timeout(1000)), "[]");
    const help = workerWorkspaceTool(store);
    const guide = await help.run({ help: "bots" }, AbortSignal.timeout(1000));
    assert.match(String(guide), /Ryoni/);
    assert.doesNotMatch(String(guide), /Nori|changelog/);
    await assert.rejects(help.run({ help: "toString" }, AbortSignal.timeout(1000)), /topic/);
    const directory = String(await help.run({}, AbortSignal.timeout(1000)));
    assert.match(directory, /Nori/);
    const findWorker = (rows: Array<{ id: string; assignments: { needsYou: number } }>) => rows.find(row => row.id === created.id)?.assignments;
    const expected = { queued: 2, working: 0, paused: 1, needsYou: 0 };
    assert.deepEqual(findWorker(JSON.parse(directory)), expected);
    assert.deepEqual(findWorker(await submit({ action: "list" })), expected);
    assert.doesNotMatch(directory, /changelog|instructions|memoryUse|project-1234/);

    const { openingChoice } = await import("./src/task-flow");
    const ownerQuestion = openingChoice("First ask me to choose either pine or plum, then write my choice.");
    const [hireTool] = botAutomationTools(store, () => ({ ...project, ownerQuestion }), undefined, () => starts++);
    const waiting = JSON.parse(String(await hireTool.run({ ...hire, name: "Sky", prompt: "Please choose pine or plum. When you respond I will write it." }, AbortSignal.timeout(2000))));
    assert.equal(waiting.assignment, "needs-you");
    assert.equal(monitor(waiting.taskId)?.question, "Please choose either pine or plum.");
    assert.equal(starts, 2);
    const paused = await submit({ ...next, question: "Which release?" });
    assert.equal(paused.status, "needs-you");
    assert.equal(monitor(paused.taskId)?.stage, "ask");
    const task = async (input: Record<string, unknown>) => JSON.parse(String(await tasks.run(input, AbortSignal.timeout(2000))));
    const asked = await task({ action: "create", text: "Review the docs", question: "Which folder?" });
    assert.equal(asked.status, "needs-you");
    assert.equal(monitor(asked.taskId)?.stage, "ask");
    const guess = task({ action: "answer", taskId: asked.taskId, text: "Guess a folder" });
    const [proposal] = pendingConversationApprovals();
    assert.equal(proposal.action, "answer");
    assert.match(proposal.detail ?? "", /Which folder\?[\s\S]*Guess a folder/);
    await answerConversationApproval(proposal.id, false);
    await assert.rejects(guess, /did not approve/);
    assert.equal(monitor(asked.taskId)?.stage, "ask");

    const direct = taskTool(store, flows, () => ({ ...origin, fullAccess: true }));
    const stale = direct.run({ action: "answer", taskId: asked.taskId, text: "Another suggestion" }, AbortSignal.timeout(2000));
    const [pending] = pendingConversationApprovals();
    assert.equal(pending.action, "answer", "even a Full access controller must ask");
    await flows.handle({ op: "task-stop", taskId: asked.taskId });
    await answerConversationApproval(pending.id, true);
    await assert.rejects(stale, /task changed/);
    assert.equal(monitor(asked.taskId)?.stage, "held");

    // Providers can send the bot tool's assignment format to the task tool.
    const fields = (tasks.parameters as { properties: Record<string, { enum?: string[] }> }).properties;
    assert.ok(fields.action.enum?.includes("assign") && fields.title && fields.prompt);
    const also = await task({ ...next, title: "Check the guide", question: "Which section?" });
    const same = store.read().workspace.tasks.find(row => row.id === also.taskId)!;
    assert.equal(same.botId, created.id);
    assert.equal(same.flow?.request, "Check the guide\n\nReview formatting");
    assert.equal(same.flow?.stage, "ask");
    await assert.rejects(task({ action: "assign", prompt: "Proofread" }), /bot/i);

    let attempts = 0;
    const broken = openTaskFlow(store, new Set(), async () => { attempts++; throw new Error("Synthetic startup failure"); });
    broken.tick();
    for (let i = 0; i < 60 && monitor(created.taskId)?.stage !== "ask"; i++) await delay(5);
    assert.equal(monitor(created.taskId)?.stage, "ask", "a failed start must reach the owner");
    assert.equal(monitor(created.taskId)?.log.at(-1)?.kind, "failed");
    assert.match(monitor(created.taskId)?.question ?? "", /try again/i);
    assert.doesNotMatch(monitor(created.taskId)?.question ?? "", /Synthetic/);
    assert.ok(attempts >= 1);
    const roster = await submit({ action: "list" });
    assert.ok(findWorker(roster)!.needsYou >= 1);
    assert.doesNotMatch(JSON.stringify(roster), /Synthetic startup|changelog|Review formatting/);
  });
});
