// Exercise the real workspace in an isolated Electron profile. No model, clipboard or desktop access.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import electron from "electron";
import { build } from "vite";

const fixture = String.raw`
  import { initialWorkspace } from "./src/fixtures";
  import { doctorBotId, newBot, newRoutine, newTask, newThread } from "./src/model";

  const [mode, style] = location.search.slice(1).split(","), now = Date.now();
  const view = mode === "delete-solo" ? "delete" : mode;
  localStorage.removeItem("ryoni.right-panel.v1");
  const model = { harness: "ryoni", provider: "pool", id: "auto", name: "Ryoni Auto" };
  const chat = { id: "sample-chat", cwd: "/workspace/garden", title: "Keyboard navigation", updated: now, harness: "ryoni", own: true, model };
  const settled = { id: "settled-chat", cwd: "/workspace/garden", title: "Old notes", updated: now - 6 * 86400000, model };
  const messages = [
    { role: "user", id: "question", at: now - 19000, text: "Could you check the focus order in the new menu? Show me how to fix it." },
    { role: "bot", id: "answer", at: now - 8000, model, text: "The menu loses focus when you close it. **Return focus to the trigger** so the next Tab lands on the next control.\n\n### Keep the trigger in reach\n\n~~~ts\nfunction closeMenu() {\n  setOpen(false);\n  trigger.current?.focus();\n}\n~~~\n\n- [x] Escape closes the menu\n- [ ] Verify with a screen reader\n\nSee [Menu](src/Menu.tsx:2) and the [keyboard guide](https://example.org/keyboard?private=value#part).",
      activity: [{ id: "read", name: "read", kind: "tool", state: "complete", summary: "Menu.tsx" },
      // The turn found the guide, so its link is believed: one it never read stays clickable and says so.
      { id: "find", name: "web_search", kind: "tool", state: "complete", summary: "keyboard guide", sources: [{ url: "https://example.org/keyboard?private=value", title: "Keyboard guide" }] }] },
    { role: "user", id: "follow", at: now - 6000, text: "What about this case?\n~~~sh\n> log.txt\n~~~" },
  ];
  if (view === "bot-sources") {
    // A saved bot reply that read a page and also holds links no search row lists.
    messages[1].text = "The keyboard guide on example.org says Escape closes a menu.\n\n#32 · [Screenshot 1](https://github.com/user-attachments/assets/abc) · [keyboard guide](https://example.org/keyboard?page=2#chapter-3) · [DistroWatch 13077](https://distrowatch.com/?newsid=13077)";
    messages[1].activity = [{ id: "find", name: "web_search", kind: "tool", state: "complete", summary: "keyboard guide",
      sources: [{ url: "https://example.org/keyboard?page=2", title: "Keyboard guide", readAt: new Date(now).toISOString() }] }];
  }
  if (view === "rich") {
    // The real themes hold relative colours, which Mermaid cannot read as they stand.
    document.documentElement.style.setProperty("--raised", "oklch(from #161514 .24 calc(c*1.2) h)");
    messages[1].activity.push({ id: "tests", name: "bash", kind: "tool", state: "error", exit: 1, summary: "npm test",
      output: "FAIL src/menu.test.ts\n  focus returns to the trigger\n    expected 2, got 3\n\nTests: 1 failed, 41 passed" });
    messages[1].text = "Energy is $E = mc^2$, and a coffee is $4 or $5.\n\n\\[\n\\int_0^1 x^2\\,dx = \\frac{1}{3}\n\\]\n\n~~~mermaid\nflowchart LR\n  Draft --> Review --> Ship\n~~~\n\n"
      + "~~~html\n<button style=\"padding:8px 14px\">Save</button>\n~~~\n\n| Plan | Price |\n| --- | --- |\n| Solo | $5 |\n| Team | $20 |";
  }
  if (view === "paste") {
    window.sampleLog = Array.from({ length: 40 }, (_, i) => "trace line " + (i + 1)).join("\n");
    messages[0].text = Array.from({ length: 30 }, (_, i) => "Typed line " + (i + 1) + " of a long request.").join("\n");
    messages[2].text = "Why does this fail?\n<pasted-text>\n" + window.sampleLog + "\n</pasted-text>";
  }
  if (view === "long") {
    const code = Array.from({ length: 45 }, (_, i) => "const row" + i + " = register(" + "longIdentifier".repeat(14) + ");").join("\n");
    window.sampleCode = code;
    const columns = Array.from({ length: 9 }, (_, i) => "Keyboard " + (i + 1));
    messages[0].text = ">log.txt\n> Keep this quote\nCheck src/Menu.tsx:2 against https://example.org/guide. Ignore https://user:pass@example.org/hidden and ../private.ts:9.\n\u0060https://example.org/inline\u0060\n~~~sh\ncurl https://example.org/terminal\n\n" + "echo hello ".repeat(32) + "\n~~~\n~~~sh\npartial";
    messages[1].text = "## Open the menu\n\nUse the [local preview](http://127.0.0.1:5173/menu?test=1#tab).\n\n~~~js\n" + code +
      "\n~~~\n\n| " + columns.join(" | ") + " |\n" + "| --- ".repeat(columns.length) + "|\n| " + columns.join(" | ") + " |\n\n- Keep focus\n  - " + "Tab".repeat(123);
    messages.pop();
  }
  if (view === "table") {
    // Short first column, long prose after it: the squeezed header is what used to split mid-word.
    const prose = "Spread the money across many companies and hold it for years so one bad year cannot undo the rest. ".repeat(3);
    messages[1].text = "| Strategy | Expected return | Risk notes |\n| --- | --- | --- |\n| Index funds | " + prose + " | " + prose + " |\n| Bonds | " + prose + " | " + prose + " |";
    messages.pop();
  }
  if (view === "empty-goal" || view === "first-send") {
    chat.title = "New conversation";
    messages.length = 0;
  }
  const bot = { ...newBot(), memoryUse: undefined, harness: "ryoni", provider: "pool", model: "auto", id: "scout", name: "Scout", character: "rocket", purpose: "Review changes and suggest tests.", jobTitle: "Code reviewer" };
  const thread = { ...newThread(bot.id), id: "bot-thread", title: chat.title, messages };
  if (view === "watch-report") {
    thread.title = "GitHub · #32 · Keyboard shortcuts";
    thread.messages = [
      { role: "user", id: "source", source: "connector", text: "Untrusted event payload", at: now - 4000 },
      { role: "bot", id: "reply", run: "connector", text: "**New issue [#32](https://github.com/acme/widgets/issues/32)**\n\nThe shortcut hints disappear after a restart.\n\n![Menu screenshot](https://github.com/user-attachments/assets/da7f4b34-da9c-4b14-9805-b807a34684af)", at: now },
    ];
  }
  if (view === "bot-project") bot.project = "/workspace/garden";
  // The first chat a new owner starts is a Chat chat: no project, on Ryoni.
  if (view === "empty-goal" || view === "first-send") Object.assign(chat, { cwd: "/home/tester", local: true, workdir: "/home/tester/Ryoni/First chat" });
  if (view === "folder" || view === "offer") {
    // A chat with no project keeps its own folder. Home is only where it started.
    Object.assign(chat, { cwd: "/home/tester", local: true, workdir: "/home/tester/Ryoni/Keyboard navigation", title: "Keyboard navigation" });
    // The reply wrote a file, so its footer may offer the folder it wrote into.
    messages[1].activity.push({ id: "wrote", name: "write", kind: "tool", state: "complete", summary: "shortlist.md" });
    // The route that answered, so the reply line has a provider, a model and a cost to lay out.
    messages[1].model = { provider: "ryoni", id: "pool:groq/openai/gpt-oss-120b" };
    window.revealed = [];
  }
  if (view === "folder-project") {
    // The same chat with a project: the strip has no folder of its own to fold.
    Object.assign(chat, { cwd: "/home/tester/Work/garden", local: false, workdir: undefined, title: "Garden work" });
  }
  if (view === "needs-provider") {
    Object.assign(bot, { provider: "auto", model: "", harness: undefined });
    Object.assign(thread, { messages: [], draft: "Help me plan my first week." });
    window.noDefault = true;
    window.disconnected = true;
  }
  // Someone with a plan who never chose a model and has none. ember-<state> is a new chat, ember-bot-<state> a bot.
  const emberView = view.startsWith("ember-"), emberBot = view.startsWith("ember-bot-"), emberState = view.split("-").at(-1);
  if (emberView) {
    messages.length = 0;
    Object.assign(chat, { title: "New conversation", cwd: "/home/tester", local: true, workdir: "/home/tester/Ryoni/First chat" });
    window.noDefault = true;
    if (emberBot) Object.assign(bot, { provider: "auto", model: "", harness: undefined });
  }
  const ws = initialWorkspace();
  ws.bots.push(bot);
  ws.threads.push(thread);
  if (view === "report-goal" || view === "old-report") {
    const title = "Check open items", report = "Two issues, no pull requests. See \x60report.md\x60.";
    const shown = view === "report-goal" ? { title: "Open issues", kind: "markdown", documentPath: "reports/report.md", id: "a".repeat(64) + ".md", size: 44 } : undefined;
    Object.assign(thread, { title: "Home Chat", messages: [], draft: "Keep this thought" });
    ws.threads.push({ ...newThread(bot.id), title, id: "report-thread", messages: [
      { id: "old", at: now - 800, role: "bot", text: "Another report", activity: [
        { id: "other", name: "ryoni_show", kind: "tool", state: "complete", shown: { title: "Old preview", kind: "text", id: "b".repeat(64) + ".txt", size: 4 } }] },
      { id: "report", at: now - 200, role: "bot", text: report, activity: [
        { id: "file", name: "write", kind: "tool", state: "complete", summary: "report.md" },
        { id: "preview", name: "ryoni_show", kind: "tool", state: "complete", summary: "Open issues", shown }] },
    ] });
    ws.tasks.push({ id: "reported", title, botId: bot.id, status: "review", action: "prompt", threadId: "report-thread", detail: title,
      flow: { stage: "done", goal: true, request: title, report, sourceChat: "ryoni://bot/scout/bot-thread", tries: 1,
        log: [{ at: now - 900, kind: "created", text: title }, { at: now - 100, kind: "accepted", botId: "controller" }] } });
  }
  if (view.startsWith("agent-fail")) {
    // A bot whose agent program is not on this machine. The card has to give a way on, not a tool name.
    ws.bots.push({ ...newBot(), id: doctorBotId, name: "Doctor", jobTitle: "Ryoku repair" });
    bot.paused = view === "agent-fail-paused";
    Object.assign(thread, { title: "Nightly builds", messages: [
      { id: "ask", at: now - 300, role: "user", text: "Set my wallpaper to the mountain picture." },
      ...view === "agent-fail-stopped" ? [{ id: "cut", at: now - 250, role: "bot", text: "The mountain picture is" }] : [],
      { id: "down", at: now - 200, role: "event", failed: true, text: view === "agent-fail-stopped" ? "Bot turn stopped." : "Ryoni could not start its agent on this computer." },
      // An older failure, or a timed run that failed, offers nothing: Try again would re-send the wrong words.
      ...view === "agent-fail-old" ? [{ id: "later", at: now - 100, role: "assistant", text: "Done, the wallpaper is set." },
        { id: "timed", at: now - 50, role: "event", failed: true, run: "scheduled", text: "Ryoni could not start its agent on this computer." }] : [],
    ] });
  }
  if (view === "paused-run") {
    // The bot is held, so every Run now has to say what unblocks it and offer the way on.
    bot.paused = true;
    ws.tasks.push({ ...newTask(bot.id), id: "watch-task", title: "Check nightly builds", detail: "Report ARM image failures.", threadId: thread.id });
    ws.routines.push({ ...newRoutine(bot.id, "watch-task"), id: "nightly", cadence: "Daily", time: "07:30" });
    ws.runs.push({ id: "run-1", at: now - 60_000, botId: bot.id, taskId: "watch-task", threadId: thread.id, routineId: "nightly" });
    thread.messages[1].taskId = "watch-task";
  }
  if (view === "calendar") {
    ws.tasks.push({ ...newTask(bot.id), id: "guide-task", title: "Rewrite the setup guide for the new installer", detail: "Draft it." },
      { ...newTask(bot.id), id: "disk-task", title: "Check disk space on the build machine", detail: "Report it." });
    ws.routines.push({ ...newRoutine(bot.id, "guide-task"), id: "guide", cadence: "Weekly", day: "Friday", time: "09:00" },
      { ...newRoutine(bot.id, "disk-task"), id: "disk", cadence: "Weekly", day: "Wednesday", time: "14:30", paused: true });
  }
  if (view === "schedule-mark") {
    // A timer's answer lands in the same thread as the owner's own messages.
    Object.assign(thread, { title: "Nightly builds", messages: [
      { id: "ask", at: now - 500, role: "user", text: "Any nightly failures today?" },
      { id: "reply", at: now - 400, role: "bot", text: "Two, both on the ARM image. The x86 run passed.", model },
      { id: "timer", at: now - 200, role: "bot", run: "scheduled", routine: "Check nightly builds", text: "Nightly check: two ARM failures, x86 passed.", model },
      { id: "now", at: now - 100, role: "bot", run: "manual", routine: "Check nightly builds", text: "Checked again: still two ARM failures.", model },
    ] });
  }
  if (view.startsWith("action-chip")) {
    // An answer that offers a desktop action has to say when that action cannot run.
    messages[1].text = "Open the Style page and pick the mountain picture.\n\n[Open Style](ryoku-settings:style)";
  }
  if (view === "worked-prowl") {
    // A turn whose last step is a Prowl lookup with enough references to grow the transcript.
    const references = Array.from({ length: 8 }, (_, i) => ({ path: "src/components/menu-" + i + ".tsx", start: 10 + i, end: 20 + i }));
    messages[1].activity.push({ id: "prowl", name: "ryoni_prowl", kind: "tool", state: "complete", summary: "menu focus order", prowl: { operation: "Search", references } });
    messages.pop();
  }
  if (view === "work-card") ws.tasks = [{ id: "old-goal", title: "Fix the bar", botId: "scout", status: "todo", action: "prompt", detail: "Fix the bar",
    flow: { stage: "work", goal: true, request: "Fix the bar", sourceChat: "ryoni://chat/" + chat.id, tries: 0, log: [{ at: now, kind: "created" }] } }];
  if (view === "failed-goal") {
    bot.purpose = "Check the acme/widgets GitHub repo for issues and PRs every 10 mins.";
    const title = "Check the open issues", error = "Tool call validation failed: attempted to call tool 'web<|channel|>commentary' which was not in request.tools";
    Object.assign(thread, { title: "Home Chat", messages: [], draft: "Keep this thought" });
    ws.threads.push({ ...newThread(bot.id), title, id: "work-thread", messages: [
      { id: "delegated", at: now - 600, role: "user", source: "agent", text: "Private orchestration prompt" },
      { id: "failed", at: now - 300, role: "event", failed: true, run: "manual", text: error }
    ] });
    ws.tasks.push({ id: "failed-task", title, botId: bot.id, status: "review", action: "prompt", threadId: "work-thread", detail: title,
      flow: { stage: "ask", goal: true, request: title, question: error, sourceChat: "ryoni://bot/scout/bot-thread", tries: 1,
        log: [{ at: now - 700, kind: "created", text: title }, { at: now - 300, kind: "failed", botId: bot.id, text: error }] } });
  }
  if (view === "library") {
    ws.threads.push({ ...newThread(bot.id), id: "unsent", title: "Design review", draft: "Check the orchid menus." });
    ws.threads.push({ ...newThread(bot.id), id: "weekly", title: "Friday briefing", messages: [
      { id: "report", role: "bot", text: "A short digest for the whole team.", run: "scheduled", at: now - 40000,
        activity: [{ id: "preview", name: "ryoni_show", kind: "tool", state: "complete",
          shown: { title: "Garden summary", kind: "text", id: "a".repeat(64) + ".txt", size: 24 } },
          { id: "preview2", name: "ryoni_show", kind: "tool", state: "complete",
            shown: { title: "Release timings", kind: "text", id: "b".repeat(64) + ".txt", size: 28 } }] },
    ] });
    ws.threads[0].messages.push({ id: "other", role: "bot", text: "Other bot only.", at: now });
  }
  if (view === "delete") {
    ws.ompThreadStates = { "settled-chat": { settledAt: now - 86400000 } };
    ws.ompDrafts = { "next-chat": "Plan the beds" };
  }
  ws.selectedThreads[bot.id] = thread.id;
  if (view === "offer") {
    // The companion offer only stands where neither permission was chosen yet.
    ws.preferences = { ...ws.preferences, ryoku: { native: true, machines: false, agentDesktop: false } };
  }
  ws.selectedBot = bot.id;
  if (view === "solo") {
    ws.bots.pop();
    ws.threads.pop();
    ws.selectedBot = ws.bots[0].id;
    delete ws.selectedThreads[bot.id];
  }
  window.state = ws;
  window.actions = [];
  // The first render should be readable, including when a lazy chunk is still loading.
  new MutationObserver(() => {
    const body = document.querySelector(".omp-native-response");
    if (body?.textContent && window.firstReply === undefined) window.firstReply = body.textContent;
  }).observe(document.documentElement, { childList: true, subtree: true });
  window.spoken = [];
  window.Audio = class {
    async play() { window.playing = true; }
    pause() { window.playing = false; }
  };
  const memory = window.memory = { text: "Prefer short reports.", path: "MEMORY.md", revision: "one" };
  const canvas = document.createElement("canvas");
  canvas.width = 900; canvas.height = 650;
  const paint = canvas.getContext("2d");
  paint.fillStyle = "#f2f5fd"; paint.fillRect(0, 0, canvas.width, canvas.height);
  paint.fillStyle = "#212638"; paint.font = "bold 42px sans-serif"; paint.fillText("Keyboard navigation", 44, 100);
  paint.font = "24px sans-serif"; paint.fillText("Use Tab to move to the next link.", 44, 159);
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
    getDisplayMedia: async () => {
      window.fakeTrack = canvas.captureStream(12).getVideoTracks()[0];
      paint.fillRect(0, 0, 1, 1);
      return new MediaStream([window.fakeTrack]);
    }
  } });
  const browser = { active: "page", tabs: [{ id: "page", title: "Keyboard guide", url: "https://example.org/keyboard" }],
    width: canvas.width, height: canvas.height, viewport: "fit", revision: 1, control: "user", frame: canvas.toDataURL("image/jpeg").split(",")[1] };
  const task = { id: "desk1", state: "working", model: "pool/auto", title: "Read the form", plan: [{ text: "Read the form" }], steps: 1 };
  const dialogs = view === "approval" ? [
    { id: "visible", title: "Allow tool: ryoni_browser", text: 'Arguments: {"action":"open","url":"https://example.org/path?filter=1"}' },
    { id: "truncated", title: "Allow tool: ryoni_browser", text: 'Arguments: {"action":"type","text":"… (truncated)' },
    { id: "command", title: "Allow tool: bash", text: "Arguments: npm run check" },
    { id: "edit", title: "Allow tool: edit", text: 'Arguments: {"path":"Menu.tsx","edits":[{"oldText":"  trigger.blur();","newText":"  trigger.focus();"},{"oldText":"  return;","newText":""}]}' },
    { id: "write", title: "Allow tool: write", text: 'Arguments: {"path":"notes.txt","content":"The menu is fixed."}' },
    { id: "unknown", title: "Allow tool: write", text: 'Arguments: {"path":"notes.txt","content":"Text","anotherField":"visible"}' },
  ].map(dialog => ({ ...dialog, kind: "select", approval: true, options: ["Approve Once", "Approve for This Chat", "Deny"] })) : [];
  const liveSteps = [
    { kind: "thinking", text: "First step" },
    { name: "read", summary: "src/Menu.tsx" },
    { kind: "thinking", text: "Second step" },
    { name: "read", summary: "./src/Menu.tsx" },
    { name: "edit", summary: "src/Menu.tsx", state: "running" },
  ].map((row, i) => row.kind === "thinking" ? { ...row, id: String(i) }
    : { kind: "activity", id: String(i), activity: { kind: "tool", state: "complete", id: String(i), ...row } });
  const requests = view === "note" ? [{
    id: "proposal-1", action: "remember", origin: { kind: "bot", id: thread.id, title: "Scout › Menu" },
    target: "Scout", directOnly: true, detail: "Start with keyboard navigation.",
  }, {
    id: "ask-2", action: "tool", origin: { kind: "bot", id: "lena-thread", title: "Lena › Shoes" },
    target: "Lena", detail: "Allow tool: bash\nArguments: npm run check",
  }] : view === "project-ask" ? [{
    // A project chat's own ask, and a second chat that waits on a shell approval.
    id: "pa-1", action: "tool", origin: { kind: "project", id: chat.id, title: "Old title" },
    target: "Lena", detail: 'Allow tool: ryoni_tasks\nArguments: {"action":"create","goal":"Check the build"}',
  }] : [];
  const nextChat = { ...chat, id: "next-chat", title: "New conversation", updated: now - 500 };
  const tall = id => Array.from({ length: 40 }, (_, at) => ({ id: id + at, role: at % 2 ? "bot" : "user", at: now + at, text: "Line " + at + ". " + "Taller than the window. ".repeat(20) }));
  const shown = () => mode === "tall" ? [chat, nextChat] : (view === "empty-goal" || view === "first-send") && !window.created ? []
    : (view === "delete" && mode !== "delete-solo" ? [chat, nextChat, settled] : view === "project-ask" ? [chat, settled] : [chat]).filter(row => !(window.gone ?? []).includes(row.id));
  const engine = async request => {
    if (request.op === "conversation-approval" && request.approvalId === requests[0]?.id) {
      if (window.conflict) {
        window.conflict = false;
        return { workspace: window.state, revision: window.actions.length, active: [], conversationApprovals: requests,
          botFileError: "The notes changed. Save again to append your edit to the latest version." };
      }
      requests.shift();
    }
    if (request.op === "omp-dialog-answer" && dialogs[0]?.id === request.dialogId) dialogs.shift();
    if (request.op === "omp-cancel") { dialogs.splice(0); if (window.goal) window.goal = { ...window.goal, status: "paused" }; }
    if (request.op === "task-delete") window.state = { ...window.state, tasks: window.state.tasks.filter(row => row.id !== request.taskId) };
    window.actions.push(request);
    if (window.refuse === request.op) { window.refuse = undefined; throw new Error("The bot has already read this message."); }
    if (request.op === "shown-code") return { workspace: window.state, active: [], revision: window.actions.length, shown: { id: "0".repeat(64) + ".html", kind: "html", title: request.title, size: request.html.length } };
    if (request.op === "paste-file") return new Promise(resolve => {
      window.resolvePaste = () => resolve({ workspace: window.state, active: [], revision: window.actions.length, pastedFile: "/tmp/draft.txt" });
    });
    if (request.op === "update") window.state = request.workspace;
    if (request.op === "omp-chat-queue" && request.action === "remove") window.queuedMessages = undefined;
    if (request.op === "omp-chat-draft") window.state = { ...window.state, ompDrafts: { [request.chatId]: request.text } };
    if (request.op === "draft") window.state = { ...window.state, threads: window.state.threads.map(thread =>
      thread.id === request.threadId ? { ...thread, draft: request.text } : thread) };
    const result = { revision: window.actions.length, workspace: window.state, active: window.botBusy ? window.state.threads.map(thread => thread.id) : [], conversationApprovals: requests,
      ompChats: shown(), ompChat: { ...chat, queuedMessages: window.queuedMessages, messages: window.finished ? [...messages, window.finished] : messages, dialogs, busy: !!dialogs.length || !!window.busyTurn, streamParts: dialogs.length ? liveSteps : undefined, connected: true, goal: window.goal, commands: [{ name: "review", description: "Review this project" }] },
      botModel: window.noDefault ? undefined : model, harnesses: [{ id: "ryoni", installed: true, enabled: true, models: window.disconnected ? [] : [model] }], botHome: "/workspace/scout" };
    if (window.failed) result.ompChat.error = window.failed;
    if (emberView) {
      const ember = { harness: "ryoni", provider: "ember", id: "ember", name: "Ryoku Ember", default: true };
      const on = () => [{ id: "ryoni", installed: true, enabled: true, connections: ["ember"], models: [ember] }];
      result.harnesses = window.emberOn ? on() : [{ id: "ryoni", installed: true, enabled: true, connections: ["pool"], models: emberState === "own" ? [model] : [] }];
      result.botModel = window.emberOn ? ember : emberState === "own" ? model : undefined;
      result.ompChats = window.created ? [chat] : [];
      if (request.op === "ember-offer" && !request.take) return { ...result, emberOffer: { out: "signed-out", noplan: "no-plan", off: "off", unknown: "unknown" }[emberState] ?? "ready" };
      if (request.op === "ember-offer") {
        await new Promise(resolve => setTimeout(resolve, 150));
        if (window.takeSays) return { ...result, ...window.takeSays };
        window.emberOn = true;
        return { ...result, emberOffer: "ready", harnesses: on(), defaultHarness: "ryoni" };
      }
      if (request.op === "omp-send") window.failed = window.answerFails;
      if (request.op === "send") {
        const sent = { id: "sent", role: "user", text: request.text, at: Date.now() };
        const failed = { id: "failed", role: "event", failed: true, text: window.answerFails, at: Date.now() };
        window.state = { ...window.state, threads: window.state.threads.map(t => t.id === request.threadId
          ? { ...t, messages: window.answerFails ? [sent, failed] : [sent], draft: "" } : t) };
        return { ...result, workspace: window.state, messageId: "sent" };
      }
      if (result.ompChat) result.ompChat = { ...result.ompChat, error: window.failed };
    }
    if (window.elsewhere) Object.assign(result.ompChat, window.elsewhere);
    if (mode === "tall" && ["omp-connect", "omp-chat"].includes(request.op)) await window.slowOpen;
    if (mode === "tall" && ["omp-connect", "omp-chat"].includes(request.op)) return { ...result, ompChat: { ...result.ompChat, messages: tall(request.chatId) } };
    if (request.op === "omp-chat-search") return { ...result, ompMessageHits: [{ chatId: chat.id, title: chat.title, cwd: chat.cwd,
      text: "…rotate the falcon key before Friday", prompt: "a".repeat(32) }], ompSearchPartial: true };
    if (request.op === "omp-prompt-history") return { ...result, ompPromptHistory: messages.map(row => ({ ...row, promptId: request.prompt })) };
    if (request.op === "omp-chat-activity" && view === "project-ask") return { ...result, ompChatActivity: { [settled.id]: { attention: true } } };
    if (request.op === "omp-chat-activity" && view === "delete") return { ...result, ompChatActivity: window.chatActivity ?? {} };
    if (request.op === "omp-chats" && request.refresh && window.slowCatalog) await new Promise(resolve => setTimeout(resolve, 1200));
    if (request.op === "omp-chat-organize" && view === "delete") {
      window.state = { ...window.state, ompThreadStates: { ...window.state.ompThreadStates,
        [request.chatId]: request.action === "settle" ? { settledAt: Date.now() } : { resumedAt: Date.now() } } };
      return { ...result, workspace: window.state };
    }
    if (request.op === "omp-chat-delete") {
      const ompDeleteResults = request.chatIds.map(id => {
        if (window.blockDelete === id) return { id, status: "blocked", reason: "Wait for this conversation to open, then try again." };
        const row = [chat, nextChat, settled].find(row => row.id === id);
        return { id, status: row.own ? "deleted" : "hidden", chat: { ...row, deletedAt: now } };
      });
      window.gone = [...new Set([...(window.gone ?? []), ...ompDeleteResults.filter(row => row.chat).map(row => row.id)])];
      if (window.slowDelete) await new Promise(resolve => { window.finishDelete = resolve; });
      return { ...result, ompChats: shown(), ompDeleteResults, ompDeleted: ompDeleteResults.flatMap(row => row.chat ?? []) };
    }
    if (view === "delete" && request.op === "omp-chat" && window.gone?.includes(request.chatId)) {
      window.polledDeleted = true;
      throw new Error("This chat is unavailable.");
    }
    if (view === "delete" && ["omp-connect", "omp-chat"].includes(request.op) && request.chatId !== chat.id) {
      return { ...result, ompChat: { ...nextChat, connected: true, messages: [] } };
    }
    if (request.op === "omp-chat-restore") {
      window.gone = (window.gone ?? []).filter(id => !request.chatIds.includes(id));
      return { ...result, ompChats: shown(), ompRestored: request.chatIds.map(id => ({ id, title: id, cwd: chat.cwd, deletedAt: now, own: true })) };
    }
    if (request.op === "omp-cancel" && window.stoppedDraft) return { ...result, ompStoppedDraft: window.stoppedDraft };
    if (request.op === "omp-chat-action" && request.action === "navigate") {
      // Like the engine, navigate hands the question back as a draft replacement that every poll repeats.
      window.replaced = { replacement: messages.find(row => row.id === request.value)?.text, replacementVersion: (window.replaced?.replacementVersion ?? 0) + 1 };
      // A chat the engine opened untitled keeps that name in its session after the list titled it from the first message.
      return { ...result, ompChat: { ...result.ompChat, ...window.replaced }, ompNewChat: { ...chat, title: "New conversation" } };
    }
    if (window.replaced && result.ompChat) result.ompChat = { ...result.ompChat, ...window.replaced };
    if (request.op === "omp-chat-action" && request.action === "rename") return { ...result, ompNewChat: { ...chat, title: request.value } };
    if (request.op === "omp-chat-action") return { ...result, ompNewChat: chat };
    if (request.op === "omp-chat-new") {
      window.created = true;
      window.state = { ...window.state, ompChatAccess: { [chat.id]: request.permission } };
      const reply = { ...result, workspace: window.state, ompNewChat: chat };
      // A first turn that takes a moment must still hand the screen over to the transcript at once.
      return view === "first-send" ? new Promise(resolve => setTimeout(() => resolve(reply), 900)) : reply;
    }
    if (request.op === "omp-model-picker") return { ...result, ompModelPicker: { rows: window.disconnected ? [] : [model], total: window.disconnected ? 0 : 1 } };
    if (request.op === "bot-connectors") return { ...result, botConnectors: window.sources ?? [] };
    if (request.op === "bot-connector-connect") {
      window.sources = [{ ...request.config, id: "first-watch", paused: false, deliveries: [] }];
      return { ...result, botConnectors: window.sources, botConnectorId: "first-watch" };
    }
    if (request.op === "send" && view === "speech") {
      const messages = [{ id: "ask", role: "user", text: request.text, at: Date.now() },
        { id: "reserved", role: "bot", text: "The answer you requested.", at: Date.now() },
        { id: "other", role: "bot", run: "scheduled", text: "A different report.", at: Date.now() }];
      window.state = { ...window.state, threads: window.state.threads.map(t => t.id === request.threadId
        ? { ...t, messages: [...t.messages, ...messages], draft: "" } : t) };
      return { ...result, workspace: window.state, messageId: "reserved" };
    }
    if (request.op === "computer-settings") return { ...result, computerSettings: { enabled: true, model: "pool/auto", route: ["pool/auto", "ember/ember"] } };
    if (request.op === "computer-task" || request.op === "computer-control") {
      task.state = request.action === "cancel" ? "cancelled" : request.action === "pause" ? "paused" : "working";
      task.question = undefined;
      window.computer({ ...task });
      return { ...result, computerTask: { ...task } };
    }
    if (request.op === "ryoku-settings") return new Promise((_, reject) => setTimeout(() => reject(new Error("Ryoku Settings is unavailable here.")), 400));
    if (request.op === "ryoku-native" && view === "action-chip-off") return { ...result, ryokuNative: { shell: false } };
    if (request.op === "ryoku-native" && !style) return { ...result, ryokuNative: { shell: !view.startsWith("welcome") || view === "welcome-ryoku" } };
    // The Ryoku offer only appears where the desktop agent manifest is live.
    if ((view === "offer" || view === "action-chip") && request.op === "ryoku-agent-info") return { ...result, ryokuAgentInfo: { manifest: { version: 1, live: true, operations: [] } } };
    if (request.op === "ryoku-native" && style) {
      const look = window.looks[style];
      if (!look) throw new Error("No palette " + style);
      return { ...result, ryokuNative: { shell: true, colours: look } };
    }
    if (request.op === "omp-settings") return { ...result, ompSettings: {
      settings: ["browser.enabled", "browser.headless", "computer.enabled"].map(key => ({ key, value: true, editable: true })) } };
    if (request.op === "bot-file-read" && request.path === "report.md") return { ...result, botFile: {
      path: request.path, revision: "one", text: "## Open issues\n\n![Menu screenshot](images/menu.png)" } };
    if (request.op === "bot-file-read") return { ...result, botFile: { ...memory } };
    if (request.op === "bot-document-save") {
      if (request.revision !== memory.revision) return { ...result, botFileError: "Memory changed" };
      memory.text = request.text;
      memory.revision += "x";
      return { ...result, botFile: { ...memory } };
    }
    if (request.op === "task-seen" && request.hideFromChat) {
      window.state = { ...window.state, tasks: window.state.tasks.map(row => row.id === request.taskId ? { ...row, flow: { ...row.flow, hiddenFromChat: true } } : row) };
      return { ...result, workspace: window.state };
    }
    if (["task-answer", "task-stop", "task-resume"].includes(request.op)) {
      const stage = request.op === "task-stop" ? "held" : request.op === "task-resume" ? "work" : "done";
      window.state = { ...window.state, tasks: window.state.tasks.map(row => row.id === request.taskId ? { ...row,
        flow: { ...row.flow, stage, question: undefined, log: request.op === "task-answer" ? [...row.flow.log,
          { at: Date.now(), kind: "answered", text: request.text }] : row.flow.log } } : row) };
      return { ...result, workspace: window.state, taskId: request.taskId };
    }
    // A goal runs in the chat itself. Only one handed to a bot becomes a card.
    if (request.op === "omp-chat-goal" && !request.botId) {
      window.goal = request.action === "create" ? { id: "goal", objective: request.objective, status: "active", tokensUsed: 0, round: 1 }
        : request.action === "drop" ? undefined : { ...window.goal, status: request.action === "pause" ? "paused" : "active" };
      return { ...result, ompChat: { ...result.ompChat, goal: window.goal } };
    }
    if (request.op === "omp-chat-goal" && request.action === "create") {
      request = { op: "task-create", text: request.objective, goal: true, botId: request.botId, sourceChat: "ryoni://chat/" + request.chatId };
    }
    if (request.op === "task-create") {
      if (window.holdTask) await new Promise(resolve => { window.resumeTask = resolve; });
      const task = { id: "task-from-chat", title: request.text.split("\n")[0], botId: request.botId || "scout",
        status: "review", action: "prompt", detail: request.text, flow: { stage: request.goal ? "ask" : "done", goal: request.goal, question: request.goal ? request.question ?? "Which screen should I check?" : undefined, request: request.text, report: "Next Tab goes to the trigger.",
          sourceChat: request.sourceChat, tries: 0, fresh: true, log: [{ kind: "created", at: Date.now() }] } };
      if (task.flow.question) task.flow.log.push({ at: Date.now(), kind: "asked", botId: task.botId, text: task.flow.question });
      window.state = { ...window.state, tasks: [...window.state.tasks, task] };
      return { ...result, workspace: window.state, taskId: task.id };
    }
    if (request.op === "automation-save") {
      window.state = { ...window.state, routines: [...window.state.routines, request.automation] };
      return { ...result, workspace: window.state, automationId: request.automation.id };
    }
    if (request.op === "mention-search") return { ...result, mentionOptions: window.mentions ?? [] };
    if (request.op === "workspace-files") return { ...result, workspaceFiles: { files: ["src/Menu.tsx"] } };
    if (request.op === "workspace-diff") return { ...result, workspaceDiff: { repository: true, scope: request.scope, branch: "main", unpushed: 1, added: 0, removed: 0, files: [], ...window.changed } };
    if (request.op === "workspace-push") return window.pushRefused ? { ...result, workspaceRefused: window.pushRefused } : { ...result, workspacePushed: "origin/main" };
    if ((view === "folder" || view === "folder-project") && request.op === "omp-workspace-status") {
      window.statusCwds = [...(window.statusCwds ?? []), request.cwd];
      return { ...result, ompWorkspaceStatus: { cwd: request.cwd, hostname: "tester", ports: [], ...(view === "folder-project" && { git: { branch: "main" } }) } };
    }
    if (request.op === "shown-text") return { ...result, shownText: view === "report-goal"
      ? "## Open issues\n\n![Menu screenshot](images/menu.png)" : "Local output" };
    if (request.op === "workspace-file") return { ...result, workspaceFile: { path: request.path, text: "setOpen(false);\ntrigger.current?.focus();", size: 39 } };
    if (request.op === "visual-browser-action") {
      browser.revision++;
      if (request.action === "release") browser.control = "agent";
      if (request.action === "take") browser.control = "user";
      return { ...result, visualBrowser: { ...browser } };
    }
    return result;
  };
  const welcome = view.startsWith("welcome");
  if (welcome) localStorage.removeItem("ryoni.welcome.v1");
  if (view === "welcome-blocked") {
    for (const method of ["getItem", "setItem"]) {
      const original = Storage.prototype[method];
      Storage.prototype[method] = function(key, ...args) {
        if (key === "ryoni.welcome.v1") throw new Error("Storage is not available");
        return original.call(this, key, ...args);
      };
    }
  }
  const recovery = new Map([["view", JSON.stringify({ activity: ["library", "chats", "speech", "needs-provider", "bot-project", "failed-goal", "watch-report", "report-goal", "old-report", "agent-fail", "agent-fail-paused", "agent-fail-old", "agent-fail-stopped", "schedule-mark", "paused-run", "bot-sources"].includes(view) || emberBot ? "chats" : "omp", chat: view === "empty-goal" || view === "first-send" || welcome || emberView ? "" : chat.id })]]);
  if (view === "goal") {
    recovery.set("side.omp-" + chat.id, JSON.stringify({ kind: "goal", text: "Finish the menu" }));
    ws.ompDrafts = { [chat.id]: "Independent message" };
  }
  window.ryoni = new Proxy({ currentEnvironment: () => undefined, isFirstLaunch: welcome,
    initialTarget: async () => view === "welcome-link" ? { kind: "bot", id: thread.id, botId: bot.id }
      : view === "welcome-new-chat" ? { kind: "view", view: "new-chat" } : undefined,
    askOni: (request, receive) => {
      window.oniRequest = request;
      window.oniReply = receive;
      return () => { window.oniStopped = true; };
    },
    oniHelper: async (action, prefs) => {
      window.helperCalls ??= [];
      window.helperCalls.push(action);
      if (action === "configure") window.helperModel = prefs;
      return { preferences: { enabled: !window.helperOff, browser: false, configured: !window.helperOff || !!window.helperModel,
        harness: "ryoni", provider: "pool", model: "auto" } };
    },
    selectOmpDirectory: async () => "/workspace/garden",
    revealWorkspace: path => { (window.revealed ??= []).push(path); return true; },
    desktopRecovery: (key, ...args) => args.length ? !!recovery.set(key, args[0]) : recovery.get(key),
    watchComputer: respond => { window.computer = respond; respond(null); return () => { window.computer = undefined; }; },
    speechAvailable: async () => true,
    speechWave: async (id, text, language, speed) => { window.voiceUsed = { language, speed }; window.spoken.push(text); return new ArrayBuffer(10); },
    watchVisualBrowser: (scope, respond) => {
      window.browserPage = (url, frame) => {
        browser.tabs = [{ ...browser.tabs[0], url }];
        browser.revision++;
        respond({ visualBrowser: { ...browser, frame: frame ? browser.frame : undefined } });
      };
      respond({ visualBrowser: { ...browser } });
      return () => { window.browserPage = undefined; };
    },
    copyText: async text => { window.copied = text; return true; }, saveText: async (name, text) => { window.saved = { name, text }; return true; }, engine,
  }, { get: (obj, id) => obj[id] ?? (/^(watch|on)/.test(id) ? () => () => {} : async () => ({})) });
  void import("./src/main");
`;

async function check(capture) {
  const { app, BrowserWindow } = require("electron");
  const assert = require("node:assert/strict");
  const { writeFileSync } = require("node:fs");
  const { setTimeout: wait } = require("node:timers/promises");
  await app.whenReady();
  const win = new BrowserWindow({ width: 1380, height: 930, webPreferences: { backgroundThrottling: false } });
  const web = win.webContents;
  web.on("console-message", event => { if (event.level === "error") console.error(event.message); });
  const read = (fn, ...args) => web.executeJavaScript("(" + fn + ")(..." + JSON.stringify(args) + ")");
  const until = async (condition, ...args) => {
    for (let attempt = 0; attempt < 120; attempt++) {
      if (await read(condition, ...args)) return;
      await wait(25);
    }
    await picture("timeout");
    const details = await read(() => [...document.querySelectorAll('[role="alert"],.visual-last-action,.ProseMirror .composer-inline-image-open')].map(el => el.alt || el.textContent));
    throw Error("Timed out waiting for " + condition + " " + args.join(" ") + " " + details.join(" | "));
  };
  const find = selector => until(s => !!document.querySelector(s), selector);
  const key = async (value, ctrlKey = false) => {
    await read((key, ctrlKey) => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey, bubbles: true, cancelable: true })), value, ctrlKey);
    await wait(100);
  };
  const click = async selector => {
    await find(selector);
    assert.ok(await read(s => { const el = document.querySelector(s); el?.click(); return !!el; }, selector), selector);
    await wait(110);
  };
  const fill = async (selector, value) => {
    await find(selector);
    await read((s, v) => {
      const el = document.querySelector(s);
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set.call(el, v);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }, selector, value);
    await wait(80);
  };
  async function load(view) {
    await win.loadFile(joinPath("index.html"), { search: view });
    await find(["welcome", "welcome-blocked"].includes(view) ? ".welcome-paths" : ".reading-thread");
    await read(async () => { await document.fonts.ready; });
    await wait(415);
  }
  const joinPath = name => require("node:path").join(__dirname, name);
  async function picture(name) {
    if (!capture) return;
    await read(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
    writeFileSync(capture + "/" + name + ".png", (await web.capturePage()).toPNG());
  }

  async function longCode() {
    win.setContentSize(510, 740);
    await load("long,ryoku-dark");
    await find(".omp-markdown-table");
    await read(() => document.querySelector(".user-bubble").scrollIntoView());
    await picture("long-prompt");
    const references = await read(() => [...document.querySelectorAll(".user-bubble .omp-inline-source")].map(button => button.textContent));
    assert.deepEqual(references, ["src/Menu.tsx:2", "https://example.org/guide"]);
    assert.deepEqual(await read(() => [...document.querySelectorAll(".user-bubble .prompt-quote")].map(q => q.textContent)), ["Keep this quote"]);
    assert.match(await read(() => document.querySelector(".user-bubble").textContent), /^>log.txt.*~~~sh\npartial/s);
    const block = ".omp-native-response .omp-code-block";
    await click(block + ' [aria-label="Copy code"]');
    assert.ok(await read(() => window.copied === window.sampleCode + "\n"));
    await read(s => document.querySelector(s).scrollIntoView(), block);
    await picture("long-code");
    assert.ok(await read(s => { const el = document.querySelector(s + " pre"); return el.scrollWidth > el.clientWidth; }, block));
    await click(block + ' [aria-label="Wrap lines"]');
    assert.ok(await read(s => { const el = document.querySelector(s + " pre"); return el.scrollWidth <= el.clientWidth + 1; }, block));
    await picture("wrapped");
    await find(".omp-jump-latest");
    assert.notEqual(await read(() => getComputedStyle(document.querySelector(".omp-jump-latest")).backgroundColor), "rgba(0, 0, 0, 0)");
    // Text that scrolled past the top edge fades out instead of being sliced by the row above it,
    // and the jump pill always gets its own faded band rather than resting on a line.
    assert.match(await read(() => getComputedStyle(document.querySelector(".conversation-scroll")).maskImage), /linear-gradient/,
      "scrolled text fades at the transcript edge");
    assert.match(await read(() => document.querySelector(".omp-transcript-viewport").dataset.fade), /bottom/, "the jump pill has a faded band");
    // The turn minimap is a control, not a stray mark: each tick names the turn it stands for.
    assert.equal(await read(() => document.querySelector(".message-timeline-ticks > i").title), "Turn 1 of 1", "a tick carries a hover title");
    assert.match(await read(() => document.querySelector(".message-timeline-ticks > i").getAttribute("aria-label")), /^Turn 1 of 1: /);
    await picture("edge-fade");
    // A long block can be saved as a file, named after its language.
    await click(block + ' [aria-label="Save code as a file"]');
    assert.deepEqual(await read(() => ({ name: window.saved.name, whole: window.saved.text === window.sampleCode + "\n" })), { name: "code.js", whole: true });
    await click(block + ' [aria-label="Expand code"]');
    await find(".omp-code-block[data-expanded][data-wrap]");
    await picture("code-viewer");
    await click('.omp-code-block[data-expanded] [aria-label="Copy code"]');
    assert.ok(await read(() => window.copied === window.sampleCode + "\n"));
    await key("Escape");
    await until(() => !document.querySelector(".omp-code-block[data-expanded]"));
    await read(() => document.querySelector(".omp-markdown-table").scrollIntoView({ block: "center" }));
    await picture("wide-table");
    const overflow = await read(() => [...document.querySelectorAll(".reading-thread, .user-message, .user-bubble, .message-body, .omp-native-response, .omp-code-block")]
      .filter(el => el.clientWidth && el.scrollWidth > el.clientWidth + 1).map(el => el.className));
    assert.deepEqual(overflow, []);
    await click('[aria-label="Open local preview in browser at 127.0.0.1"]');
    assert.equal(await read(() => window.actions.find(a => a.op === "visual-browser-action").url), "http://127.0.0.1:5173/menu?test=1#tab");
  }

  async function reuseInBot() {
    await click('[aria-label="Schedule this prompt"]');
    await find("#routine-editor");
    assert.match(await read(() => document.querySelector("#routine-editor .profile-preview").textContent), /ScoutNext run/);
    assert.equal(await read(() => document.querySelector("#routine-editor textarea").value),
      "Could you check the focus order in the new menu? Show me how to fix it.");
    await picture("schedule");
    await click("#routine-editor input[type=checkbox]");
    assert.match(await read(() => document.querySelector("#routine-editor [role=status]").textContent), /Paused/);
    await click('.overlay-heading [aria-label="Close"]');
    assert.ok(await read(() => !window.actions.some(a => a.op === "automation-save")));
    // Saving an automation from a bot's chat leaves the owner on that bot, not on the Schedule page.
    await click('[aria-label="Schedule this prompt"]');
    await find("#routine-editor");
    await click('button[form="routine-editor"]');
    await until(() => !document.querySelector("#routine-editor"));
    assert.ok(await read(() => window.actions.some(a => a.op === "automation-save")));
    assert.equal(await read(() => document.querySelector('.rail-action[aria-label="Schedule"]')?.getAttribute("aria-current") ?? null), null,
      "saving an automation jumped to Schedule");
    await click('.reply-meta [aria-label="Discuss with a bot"]');
    assert.equal(await read(() => document.querySelectorAll(".chat-bot-choice").length), 1);
    await fill('[aria-label="Excerpt"]', "Check the order.");
    await click(".overlay-footer [data-variant=ghost-muted]");
    await click('.bot-starters [aria-label="Research partner"]');
    assert.equal(await read(() => document.querySelector('[name="first"]').value), "> Check the order.\n\nWhat would you recommend?");
    await click('button[form="new-worker-form"]');
    await until(() => document.querySelector(".ProseMirror")?.textContent.includes("Check the order."));
    assert.ok(await read(() => !window.actions.some(a => ["send", "omp-send"].includes(a.op))));
    assert.ok(await read(() => !window.state.threads.at(-1).messages.length && window.state.threads.at(-1).botId === window.state.bots.at(-1).id));
  }

  async function library() {
    await load("library");
    await click('[title="Open src/Menu.tsx at line 2"]');
    await until(() => !!document.querySelector(".diff-line[data-marked]"));
    assert.equal(await read(() => window.actions.find(a => a.op === "workspace-file").cwd), "/workspace/scout");
    await click('[aria-label="Side panel"]');
    await click('[aria-label="Bookmark reply"]');
    await find('[aria-label="Bookmark reply"][aria-pressed=true]');
    await click(".bot-home-tabs button:nth-child(2)");
    await find(".library-reply");
    assert.equal(await read(() => document.querySelectorAll(".library-reply").length), 2, "only the current bot’s replies");
    await picture("library");
    await click(".library-filters button:last-child");
    assert.deepEqual(await read(() => [...document.querySelectorAll(".library-reply strong")].map(el => el.textContent)), ["Garden summary"]);
    await fill('[aria-label="Search bot library"]', "timings");
    assert.equal(await read(() => document.querySelector(".library-reply strong").textContent), "Release timings");
    await fill('[aria-label="Search bot library"]', "");
    await click(".library-reply");
    await find("#message-report[data-reply-target]");
    await find('.shown[aria-label="Garden summary"]');
    await click(".library-filters button:nth-child(2)");
    assert.equal(await read(() => document.querySelectorAll(".library-reply").length), 1);
    await fill('[aria-label="Search bot library"]', "does not exist");
    assert.match(await read(() => document.querySelector(".bot-library [role=status]").textContent), /No matches/);
    await fill('[aria-label="Search bot library"]', "trigger");
    await click(".library-reply");
    await find("#message-answer[data-reply-target]");
    await click('[aria-label="Bookmark reply"]');
    await until(() => !document.querySelector(".library-reply"));
    // 2d6654b made the bots list one row per bot: the chats open from the row's own fold.
    await click('[aria-label="Show chats with Scout"]');
    await find(".bot-sidebar-thread b");
    assert.match(await read(() => document.querySelector(".bot-sidebar-threads").innerText), /Draft[\s\S]*Design review/, "the row marks the unsent draft");
    await key("k", true);
    await fill(".command-palette input", "orchid");
    await find('#command-results [role=option]');
    assert.match(await read(() => document.querySelector("#command-results").innerText), /draft/i);
    await key("Enter");
    await until(() => document.querySelector(".ProseMirror")?.textContent.includes("orchid menus"));
    assert.ok(await read(() => !window.actions.some(a => ["send", "bot-document-save"].includes(a.op))));
  }

  async function playback() {
    await load("speech");
    await click('[aria-label="Bot settings"]');
    await read(() => document.querySelector('[role=tab][aria-label="Voice"]').focus());
    await click("#custom-bot-voice");
    await click('[aria-label="Speaker"]');
    await find(".choice-select-option");
    await read(() => Array.from(document.querySelectorAll(".choice-select-option")).find(el => el.textContent.includes("Bright")).click());
    await until(() => document.querySelector('[aria-label="Speaker"]')?.textContent.includes("Bright"));
    if (capture) await wait(240);
    await picture("bot-voice");
    await click('[form="bot-settings-form"][type="submit"]');
    await until(() => !document.querySelector(".settings-modal-popup"));
    await click('[aria-label="Read aloud"]');
    await until(() => window.playing);
    assert.deepEqual(await read(() => window.voiceUsed), { language: "en-us+f3", speed: 165 });
    assert.doesNotMatch(await read(() => window.spoken[0]), /setOpen|example.org/);
    await click('[aria-label="Stop reading"]');
    assert.equal(await read(() => window.playing), false);
    await click('[aria-label="Speak new replies"]');
    assert.equal(await read(() => window.spoken.length), 1, "opting in does not read old messages");
    await read(() => {
      document.querySelector(".ProseMirror").focus();
      document.execCommand("insertText", false, "Please summarize.");
    });
    await until(() => !document.querySelector('[aria-label="Send"]').disabled);
    await click('[aria-label="Send"]');
    await until(() => window.playing);
    assert.deepEqual(await read(() => window.spoken.slice(1)), ["The answer you requested."]);
    await picture("spoken");
    assert.ok(await read(() => {
      const row = document.querySelector(".spoken-replies");
      return row.clientHeight <= 56 && row.scrollWidth <= row.clientWidth && row.querySelector("svg").getBoundingClientRect().width <= 20;
    }), "playback controls must fit above the composer");
    await click('[aria-label="Open Controller"]');
    await until(() => !window.playing && !document.querySelector(".spoken-replies"));
  }

  async function oniSelection() {
    await load("omp");
    await read(() => {
      document.querySelector(".ProseMirror").focus();
      document.execCommand("insertText", false, "Keep my question");
    });
    async function select() {
      await find(".omp-native-response strong");
      await read(() => {
        const element = document.querySelector(".omp-native-response strong");
        const range = document.createRange();
        range.selectNodeContents(element);
        window.getSelection().removeAllRanges();
        window.getSelection().addRange(range);
      });
      await click('[aria-label="Ask Oni about selection"]');
      await find(".oni-question");
    }
    await select();
    await find('[aria-label="Question for Oni"]');
    assert.equal(await read(() => document.querySelector('[aria-label="Selected text for Oni"]').value), "Return focus to the trigger");
    await fill('[aria-label="Selected text for Oni"]', "Keyboard focus");
    await click(".oni-question-prompts button:nth-child(2)");
    assert.equal(await read(() => window.oniRequest), undefined);
    await picture("oni-review");
    await click(".overlay-footer button:last-child");
    assert.deepEqual(await read(() => window.oniRequest), { harness: "ryoni", provider: "pool", model: "auto", selection: "Keyboard focus",
      question: "Make this shorter while keeping the meaning." });
    await read(() => { window.oniReply({ delta: "Use **Tab**." }); window.oniReply({ done: true }); });
    await find(".oni-question-result strong");
    await picture("oni-answer");
    await click(".overlay-footer button:last-child");
    await until(() => document.querySelector(".ProseMirror").textContent.includes("Use **Tab**."));
    assert.ok(await read(() => document.querySelector(".ProseMirror").textContent.startsWith("Keep my question")));
    assert.ok(await read(() => !window.actions.some(a => ["send", "omp-send", "bot-document-save"].includes(a.op))));
    await read(() => { window.oniStopped = false; });
    await select();
    await find('[aria-label="Question for Oni"]');
    await click(".overlay-footer button:last-child");
    await find(".oni-question-result");
    await click('.overlay-heading [aria-label="Close"]');
    await until(() => window.oniStopped);
    await read(() => window.oniReply({ delta: "Ignore this." }));
    assert.doesNotMatch(await read(() => document.querySelector(".ProseMirror").textContent), /Ignore this/);
  }

  async function botBrowser() {
    win.setContentSize(1180, 750);
    await load("chats");
    await click('[aria-label="Open keyboard guide in browser at example.org"]');
    await find(".visual-owner");
    await picture("bot-browser");
    await read(() => {
      document.querySelector(".visual-address input").focus();
      window.browserPage("https://example.org/page-two", false);
    });
    await until(() => !document.querySelector(".visual-frame"));
    assert.equal(await read(() => document.querySelector(".visual-address input").value), "https://example.org/keyboard");
    await key("Escape");
    assert.equal(await read(() => document.querySelector(".visual-address input").value), "https://example.org/page-two");
    await read(() => {
      document.querySelector(".visual-address input").focus();
      window.browserPage("https://example.org/page-three", true);
    });
    await wait(60);
    await read(() => document.querySelector(".visual-address input").blur());
    await until(() => document.querySelector(".visual-address input").value.endsWith("/page-three"));
    await read(() => document.querySelector(".visual-frame").focus());
    await key(" ");
    await read(() => document.querySelector('[aria-label="Browser options"]').dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerType: "mouse" })));
    await find(".capture-menu");
    await read(() => [...document.querySelectorAll('.capture-menu [role=menuitem]')].find(el => el.textContent.trim() === "Send Shift+Tab").click());
    await until(() => window.actions.some(a => a.action === "key" && a.text === "Shift+Tab"));
    assert.deepEqual(await read(() => window.actions.filter(a => a.action === "key").map(a => a.text)), [" ", "Shift+Tab"]);
    assert.ok(await read(() => {
      const composer = document.querySelector(".ProseMirror");
      return composer.checkVisibility({ visibilityProperty: true }) && composer.clientWidth > 230 &&
        document.querySelector(".visual-frame").clientWidth > 250;
    }), "opening the bot browser must leave room for the conversation");
    assert.equal(await read(() => document.querySelector('[aria-label="Bot home"]').ariaExpanded), "false");
    await click('[aria-label="Bot home"]');
    await find('[role="dialog"] .bot-home-tabs');
    await key("Escape");
    await until(() => !document.querySelector('[role="dialog"]'));
    await click('[aria-label="Close side panel"]');
    await find(".home-pane .bot-home-tabs");
    await click('.composer-tools [aria-label="Chat browser"]');
    await find(".visual-owner");
    await click('.composer-tools [aria-label="Chat browser"]');
    await find(".home-pane .bot-home-tabs");
    win.setContentSize(1380, 930);
  }

  async function firstAutomation() {
    await load("solo");
    await click('.activity-rail [aria-label="Schedule"]');
    await find(".calendar-date-add");
    const date = await read(() => {
      const day = [...document.querySelectorAll('.calendar-day:not([data-past])')].at(-1);
      day.querySelector(".calendar-date-add").click();
      return day.querySelector(".calendar-date strong").textContent;
    });
    await find(".bot-starters");
    await click('.bot-starters [aria-label="Daily planner"]');
    assert.ok(await read(() => !document.querySelector('textarea[name="first"]')));
    await click('button[form="new-worker-form"]');
    await find("#routine-editor .profile-preview");
    // The sheet is solid from the first frame: a form the chat shows through reads as unfinished.
    assert.equal(await read(() => getComputedStyle(document.querySelector(".overlay-content:has(#routine-editor)")).opacity), "1",
      "the automation editor never fades the transcript through itself");
    assert.match(await read(() => document.querySelector("#routine-editor .profile-preview").innerText), /Kiko/);
    assert.equal(await read(() => Number(document.querySelector("#routine-editor input[type=date]").value.slice(-2))), Number(date));
    await fill("#routine-editor input[maxlength='100']", "Morning review");
    await fill("#routine-editor textarea", "List the next three priorities.");
    await click("#routine-editor input[type=checkbox]");
    await click('button[form="routine-editor"]');
    await until(() => !document.querySelector("#routine-editor"));
    assert.ok(await read(() => window.actions.some(a => a.op === "automation-save" && a.automation.paused && a.automation.botId === window.state.bots[1].id)));
    assert.ok(await read(() => !window.actions.some(a => a.op === "send")));
  }

  async function welcome() {
    await read(() => localStorage.removeItem("ryoni.first-message-sent"));
    await load("welcome-ryoku");
    await find(".new-chat-welcome li:nth-child(3)");
    assert.equal(await read(() => document.querySelector(".welcome-paths")), null);
    await until(() => document.activeElement?.classList.contains("ProseMirror"));
    await click(".new-chat-welcome li:first-child button");
    assert.match(await read(() => document.querySelector(".ProseMirror").textContent), /What look is my desktop using/);
    assert.equal(await read(() => window.actions.some(a => a.op === "omp-send")), false);
    await load("welcome-new-chat");
    await until(() => document.activeElement?.classList.contains("ProseMirror"));
    assert.equal(await read(() => document.querySelector(".welcome-paths")), null);
    await find(".new-chat-welcome li:nth-child(3)");
    assert.doesNotMatch(await read(() => document.querySelector(".new-chat-welcome").innerText), /desktop using|keyboard shortcuts/, "no Ryoku-only examples off Ryoku");
    // Once a first message has gone out, a new chat is a plain new chat.
    await read(() => localStorage.setItem("ryoni.first-message-sent", "1"));
    await load("welcome-new-chat");
    await until(() => document.querySelector(".new-chat-intro h2")?.innerText === "What can I help with?");
    assert.equal(await read(() => !!document.querySelector(".new-chat-crew")), false, "the first-run welcome does not come back");
    await read(() => localStorage.removeItem("ryoni.first-message-sent"));
    await load("welcome-blocked");
    await click(".welcome-other button:first-of-type");
    await find(".bot-starters");
    await load("welcome");
    await click(".welcome-paths button:nth-child(3)");
    await find(".new-chat-intro");
    // The draft names the model Settings saved, not the first row that provider happens to list.
    assert.match(await read(() => document.querySelector(".omp-model-trigger")?.getAttribute("aria-label")), /: Ryoni Auto$/);
    await until(() => document.querySelector(".new-chat-intro img")?.complete && document.querySelector(".ProseMirror")?.clientWidth > 0);
    if (capture) await wait(280);
    await picture("new-chat");
    assert.equal(await read(() => window.actions.some(a => a.op === "omp-send")), false);
    await load("welcome");
    await picture("welcome");
    // The way in that asks for nothing says what a first answer still needs.
    assert.match(await read(() => document.querySelector(".welcome-skip small").textContent), /one model only/);
    await click(".welcome-skip button");
    await until(() => !document.querySelector(".welcome-paths"));
    await load("welcome");
    await click(".welcome-other button:first-of-type");
    await find(".bot-starters");
    assert.equal(await read(() => localStorage.getItem("ryoni.welcome.v1")), "done");
    assert.equal(await read(() => window.actions.some(action => action.op === "send")), false);
    win.setContentSize(510, 650);
    await load("welcome");
    await picture("welcome-compact");
    await click(".welcome-other button:first-of-type");
    await find(".bot-starters");
    await picture("roles-compact");
    await click('.bot-starters [aria-label="Research partner"]');
    await find("#new-worker-form");
    await picture("new-bot-compact");
    const compact = await read(() => {
      const submit = document.querySelector('button[form="new-worker-form"]');
      const rect = submit.getBoundingClientRect();
      return {
        overflow: [...document.querySelectorAll(".overlay-body, .create-bot-form, .create-bot-layout, .create-bot-model, .overlay-footer")]
          .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className),
        visible: rect.bottom <= innerHeight && rect.right <= innerWidth && rect.height > 12,
      };
    });
    assert.deepEqual(compact, { overflow: [], visible: true });
    win.setContentSize(1380, 930);
    await load("welcome-link");
    await find(".bot-message");
    assert.equal(await read(() => !!document.querySelector(".ry-welcome")), false);
  }

  // The Inbox card in both palettes, light and dark, for the screenshots in RYONI_CAPTURE.
  async function approvalLooks() {
    for (const look of ["ryoku", "wallpaper"]) for (const mode of ["light", "dark"]) {
      await load("note," + look + "-" + mode);
      await click('.activity-rail [aria-label^="Inbox"]');
      await find(".inbox-row .inbox-actions button");
      assert.match(await read(() => document.querySelector(".inbox").innerText), /Run this command\?/);
      await picture("approval-inbox-" + look + "-" + mode);
    }
  }

  // One card in the chat that asked, the same ask in the Inbox, a chat waiting on a shell approval counted, and focus kept after Deny.
  async function projectAsk() {
    win.setContentSize(1380, 900);
    await load("project-ask,lithic-dark");
    await find(".omp-active-dialog .conversation-approval");
    assert.equal(await read(() => document.querySelectorAll(".conversation-approval").length), 1, "one card in the chat that asked");
    const card = await read(() => document.querySelector(".conversation-approval").innerText);
    assert.match(card, /Allow this action\?/);
    assert.match(card, /Check the build/);
    assert.doesNotMatch(card, /Arguments:|\{"action"/, "the card shows fields, not a JSON blob");
    await until(() => !!document.querySelector('.activity-rail [aria-label="Inbox, 2 waiting"]'));
    await click('.activity-rail [aria-label^="Inbox"]');
    await find(".inbox-row");
    const rows = await read(() => [...document.querySelectorAll(".inbox-row")].map(row => row.innerText.replace(/\s+/g, " ")));
    assert.equal(rows.length, 2, "the ask and the waiting chat: " + JSON.stringify(rows));
    assert.match(rows[0], /Allow this action\?/);
    assert.match(rows[0], /asked by Keyboard navigation/, "the chat's current title, not the one stored with the ask");
    assert.match(rows[1], /Old notes[\s\S]*Waiting for your answer/);
    await wait(600);
    await click(".inbox-row .inbox-actions button:first-child");
    await until(() => document.querySelectorAll(".inbox-row").length === 1);
    await wait(100);
    assert.equal(await read(() => document.activeElement?.closest(".inbox-row") !== null), true, "focus lands on the next row after Deny");
  }

  async function settingsShortcut() {
    await load("note");
    assert.equal(await read(() => !!document.querySelector(".settings-modal-popup")), false);
    await key(",", true);
    await find(".settings-modal-popup");
  }

  async function noteFromAnotherChat() {
    await load("note");
    await find('.activity-rail [aria-label^="Inbox"]');
    // Another chat's ask is never a card laid over this one. It waits in the Inbox.
    assert.equal(await read(() => document.querySelectorAll(".conversation-approval, .memory-waiting").length), 0);
    assert.equal(await read(() => [...document.querySelectorAll("body *")].some(el => getComputedStyle(el).position === "fixed" && /approval|memory-waiting/.test(el.className))), false);
    await click('.activity-rail [aria-label^="Inbox"]');
    await find(".inbox-row .memory-suggestion");
    assert.equal(await read(() => document.querySelector(".memory-suggestion").value), "Start with keyboard navigation.");
    const inbox = await read(() => document.querySelector(".inbox").innerText);
    assert.match(inbox, /Run this command\?/);
    assert.doesNotMatch(inbox, /Allow this action\?|Allow tool: bash/);
    assert.match(inbox, /npm run check/);
    await fill(".memory-suggestion", "Start with screen readers.");
    await click('.activity-rail [aria-label="Code"]');
    await click('.activity-rail [aria-label^="Inbox"]');
    await find(".inbox-row .memory-suggestion");
    assert.equal(await read(() => document.querySelector(".memory-suggestion").value), "Start with screen readers.");
    await picture("memory-inbox");
    await read(() => { window.conflict = true; });
    await wait(600);
    await click(".conversation-approval footer button:last-child");
    await find('.conversation-approval [role="alert"]');
    assert.equal(await read(() => document.querySelector(".memory-suggestion").value), "Start with screen readers.");
    assert.match(await read(() => document.querySelector('.conversation-approval [role="alert"]').innerText), /notes changed/i);
    await click(".conversation-approval footer button:last-child");
    await until(() => !document.querySelector(".conversation-approval, .memory-waiting"));
    assert.deepEqual(await read(() => window.actions.filter(a => a.op === "conversation-approval")),
      [{ op: "conversation-approval", approvalId: "proposal-1", allow: true, note: "Start with screen readers." }]);
    // A denial says so, so it does not look like the click did nothing.
    await wait(600);
    await click(".inbox-row .inbox-actions button:first-child");
    await until(() => document.querySelector(".status-announcement").innerText.includes("Denied"));
  }

  async function personalMemory() {
    await load("chats");
    await picture("bot");
    assert.equal(await read(() => document.querySelector(".home-profile small").textContent), "Ryoni Auto");
    const overlap = await read(() => {
      const meta = document.querySelector(".user-meta");
      const response = document.querySelector(".bot-message");
      return meta && response && meta.getBoundingClientRect().bottom - response.getBoundingClientRect().top;
    });
    assert.ok(overlap !== null && overlap <= 0, "Prompt actions overlap the reply by " + overlap + "px");
    await click('.reply-meta [aria-label="Save to bot memory"]');
    assert.match(await read(() => document.querySelector('[aria-label="Memory note"]').value), /Return focus/);
    await fill('[aria-label="Memory note"]', "Put the keyboard check first.");
    await picture("review-note");
    await read(() => { window.memory.revision = "two"; window.memory.text += "\nAnother note."; });
    await click('.overlay-footer [data-variant=default]');
    assert.match(await read(() => document.querySelector(".remember-note [role=alert]").textContent), /changed/);
    await click('.remember-note [role=alert] button');
    await click('.overlay-footer [data-variant=default]');
    assert.equal(await read(() => window.memory.text), "Prefer short reports.\nAnother note.\n- Put the keyboard check first.\n");
    assert.equal(await read(() => window.actions.filter(a => a.op === "bot-document-save").every(a => a.botId === "scout")), true);
    await click(".home-quick-actions button:first-child");
    const pane = '[aria-label="Bot memory"]';
    await click(pane + ' .bot-document-actions button:last-child');
    await fill(pane + ' textarea', "The local draft.");
    await click('[aria-label="Close settings"]');
    await find(".settings-confirm-popup");
    await picture("discard");
    await click('.settings-confirm-popup .overlay-footer button:first-child');
    await until(() => !document.querySelector(".settings-confirm-popup"));
    assert.equal(await read(s => document.querySelector(s + " textarea").value, pane), "The local draft.");
    await read(() => { window.memory.revision = "three"; window.memory.text = "Changed on disk."; });
    await click(pane + ' [aria-label="Reload document"]');
    assert.equal(await read(s => document.querySelector(s + " .bot-document-save button:last-child").disabled, pane), true,
      "Reloading a changed file must not make a stale edit safe to save");
    assert.equal(await read(s => document.querySelector(s + " textarea").value, pane), "The local draft.");
    await click(pane + " .document-conflict button:first-of-type");
    assert.equal(await read(s => document.querySelector(s + " textarea").value, pane), "Changed on disk.");
    await fill(pane + " textarea", "My saved note.");
    await click('[aria-label="Include notes in prompts"]');
    await find(".choice-select-option");
    await read(() => Array.from(document.querySelectorAll(".choice-select-option")).find(el => el.textContent.includes("Direct chats only")).click());
    await until(() => document.querySelector('[aria-label="Include notes in prompts"]')?.textContent.includes("Direct chats only"));
    await until(() => window.state.bots.find(bot => bot.id === "scout").memoryUse === "chat");
    await click(pane + " .bot-document-save button:last-child");
    assert.equal(await read(() => window.memory.text), "My saved note.");
    assert.equal(await read(() => window.actions.filter(a => a.op === "bot-document-save").at(-1).expectedMemoryUse), "chat");
    await picture("memory");
    // Saving an unrelated edit from the original settings snapshot must preserve the immediate scope change.
    await read(() => document.querySelector('[role=tab][aria-label="Profile"]').focus());
    await fill('[aria-label="Purpose"]', "Review changes and suggest better tests.");
    await click('[form="bot-settings-form"][type="submit"]');
    await until(() => !document.querySelector(".settings-modal-popup"));
    await click(".home-quick-actions button:first-child");
    await until(() => document.querySelector('[aria-label="Include notes in prompts"]')?.textContent.includes("Direct chats only"));
    await read(() => document.querySelector('[role=tab][aria-label="Profile"]').focus());
    await fill('[aria-label="Purpose"]', "A temporary change.");
    await read(() => document.querySelector('[aria-label="Purpose"]').focus());
    web.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
    web.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
    await find(".settings-confirm-popup");
    await click('.settings-confirm-popup .overlay-footer button:last-child');
    await until(() => !document.querySelector(".settings-modal-popup"));
    assert.equal(await read(() => window.state.bots.find(bot => bot.id === "scout").purpose), "Review changes and suggest better tests.");
    await wait(300);
  }

  async function customBot() {
    await load("chats,wallpaper-dark");
    await click(".bot-quick-actions button:first-child");
    await until(() => document.activeElement?.getAttribute("aria-label") === "Describe your bot");
    await fill('[aria-label="Describe your bot"]', "Check my pull requests for accessibility.");
    await click(".bot-description [type=submit]");
    await find("#new-worker-form");
    assert.equal(await read(() => document.querySelector('[name="purpose"]').value), "Check my pull requests for accessibility.");
    await fill('[name="purpose"]', "Watch GitHub acme/widgets issues every 10 minutes.");
    assert.match(await read(() => document.querySelector("#new-worker-form").innerText), /Review the 10-minute watch for acme\/widgets in Home Chat/);
    await fill('[name="purpose"]', "Check my pull requests for accessibility.");
    assert.equal(await read(() => !!document.querySelector(".character-picker")), false);
    await click('[aria-label="Change pet"]');
    await click('.character-option input[value=brain]');
    await click('[aria-label="Change pet"]');
    await fill('[name="name"]', "scOUT");
    await find("#duplicate-bot-name");
    assert.ok(await read(() => document.querySelector('[form=new-worker-form]').disabled));
    await fill('[name="name"]', "Iris");
    await picture("bot-custom");
    await click('[form=new-worker-form]');
    await until(() => window.state.bots.at(-1).name === "Iris");
    const bot = await read(() => window.state.bots.at(-1));
    assert.equal(bot.permission, "full");
    assert.equal(bot.character, "brain");
    assert.equal(bot.provider, "auto");
    assert.equal(bot.purpose, "Check my pull requests for accessibility.");
    assert.equal(bot.memoryUse, "chat");
    assert.ok(await read(() => !window.actions.some(a => ["send","task-create"].includes(a.op))));
  }

  async function createBot() {
    await click('.sidebar [aria-label="New conversation"]');
    await click('.overlay-footer [data-variant="ghost-muted"]');
    await picture("roles");
    await read(() => { window.noDefault = true; });
    await click('.bot-starters [aria-label="Code reviewer"]');
    await click(".bot-auto-choice button");
    await fill('input[name="name"]', "Fern");
    await key("Escape");
    await find('.overlay-footer [data-variant="destructive"]');
    await click('.overlay-footer [data-variant="outline"]');
    assert.equal(await read(() => document.querySelector('input[name="name"]').value), "Fern");
    await click('.overlay-footer [data-variant="ghost-muted"]');
    await click('.bot-starters [aria-label="Daily planner"]');
    assert.notEqual(await read(() => document.querySelector('input[name="name"]').value), "Fern");
    await click('.overlay-footer [data-variant="ghost-muted"]');
    await click('.bot-starters [aria-label="Code reviewer"]');
    assert.equal(await read(() => document.querySelector('input[name="name"]').value), "Fern");
    assert.match(await read(() => document.querySelector('[aria-label="Include notes in prompts"]').textContent), /Direct chats only/);
    assert.equal(await read(() => document.querySelector('[name="first"]').value), "", "a role does not write the first message for the owner");
    await picture("new-bot");
    await click('button[form="new-worker-form"]');
    await wait(500);
    await picture("first-job");
    assert.equal(await read(() => window.state.bots.at(-1).permission), "full");
    assert.equal(await read(() => window.state.bots.at(-1).memory), "");
    assert.equal(await read(() => window.state.bots.at(-1).memoryUse), "chat");
    assert.notEqual(await read(() => window.state.bots.at(-1).character), "rocket");
    assert.deepEqual(await read(() => {
      const { harness, provider, model } = window.state.bots.at(-1);
      return { harness, provider, model };
    }), { harness: "ryoni", provider: "pool", model: "auto" });
    assert.equal(await read(() => document.querySelector(".bot-chat-intro h2").textContent.includes("Fern")), true);
    assert.equal((await read(() => document.querySelector(".ProseMirror").textContent)).trim(), "", "a role's sample text never lands in the composer");
    assert.equal(await read(() => window.actions.some(a => a.op === "send")), false);
  }

  async function reviewRequests() {
    await load("approval");
    await find(".omp-dialog");
    await picture("approval");
    const active = ".omp-live-response";
    await find(active + " .live-steps");
    assert.equal(await read(s => document.querySelector(s + " .live-steps > summary").innerText, active), "Read 1 file");
    assert.match(await read(s => document.querySelector(s).innerText, active), /Waiting to edit/);
    assert.doesNotMatch(await read(s => document.querySelector(s).innerText, active), /First step|Second step/);
    await click(active + " .live-steps > summary");
    // The thoughts sit under Reasoning rows, closed until asked for.
    assert.doesNotMatch(await read(s => document.querySelector(s).innerText, active), /First step|Second step/);
    await read(s => document.querySelectorAll(s + " .live-steps .omp-live-reasoning").forEach(row => { row.open = true; }), active);
    await until(() => /First step[\s\S]+Second step/.test(document.querySelector(".omp-live-response").innerText));
    await click(active + " .live-steps > summary");
    win.setContentSize(590, 740);
    await click('[aria-label="Chat browser"]');
    await find(".visual-owner");
    await until(() => document.querySelector(".panel-review")?.clientWidth > 0);
    await picture("review-narrow");
    await click(".panel-review");
    await until(() => document.querySelector(".omp-dialog")?.checkVisibility({ visibilityProperty: true }));
    win.setContentSize(1380, 930);
    assert.equal(await read(() => document.querySelector(".omp-dialog-title").textContent), "Open this page in the chat browser?");
    assert.equal(await read(() => document.querySelector(".tool-request code").textContent), "https://example.org/path?filter=1");
    assert.match(await read(() => document.querySelector(".omp-dialog-options").textContent), /all browser actions in this chat/i);
    assert.match(await read(() => document.querySelector(".approval-facts")?.innerText), /can touch[\s\S]+this browser tab/i);
    assert.ok(await read(() => !document.activeElement.closest(".omp-dialog")));
    await wait(500);
    await click(".omp-dialog-option:first-child");
    await until(() => document.querySelector(".omp-dialog-description")?.innerText.includes("(truncated)"));
    await click(".omp-dialog-option:first-child");
    assert.equal(await read(() => window.actions.filter(a => a.op === "omp-dialog-answer").length), 1, "protect against a double click");
    await wait(520);
    await click(".omp-dialog-option:last-child");
    await until(() => document.querySelector(".tool-request code")?.textContent === "npm run check");
    assert.match(await read(() => document.querySelector(".approval-facts")?.innerText), /terminal on this computer[\s\S]+undo[\s\S]+cannot undo a command/i);
    await wait(510);
    await click(".omp-dialog-option:last-child");
    await until(() => document.querySelector(".tool-request code")?.textContent === "Menu.tsx");
    assert.match(await read(() => document.querySelector(".approval-facts")?.innerText), /the file at this path[\s\S]+source control/i);
    await picture("edit-review");
    assert.deepEqual(await read(() => [...document.querySelectorAll(".tool-change code")].map(row => row.textContent)),
      ["  trigger.blur();", "  trigger.focus();", "  return;"]);
    assert.match(await read(() => document.querySelector(".omp-dialog-options").textContent), /all file edits in this chat/i);
    await wait(520);
    await click(".omp-dialog-option:last-child");
    await until(() => document.querySelector(".tool-change code")?.textContent === "The menu is fixed.");
    assert.match(await read(() => document.querySelector(".omp-dialog-title").textContent), /replace/i);
    await wait(520);
    await click(".omp-dialog-option:last-child");
    await until(() => document.querySelector(".omp-dialog-description")?.textContent.includes("anotherField"));
    await wait(520);
    await click(".omp-dialog-option:last-child");
    assert.deepEqual(await read(() => window.actions.filter(a => a.op === "omp-dialog-answer").map(a => [a.dialogId, a.answer.value])),
      [["visible", "Approve Once"], ["truncated", "Deny"], ["command", "Deny"], ["edit", "Deny"], ["write", "Deny"], ["unknown", "Deny"]]);
  }

  // Chat has no project chip or strip; a project chat in Code keeps its strip and its path.
  async function chatFolderChip() {
    const folder = "/home/tester/Ryoni/Keyboard navigation";
    win.setContentSize(1440, 900);
    // An earlier scenario left a project scope behind, and this chat has no project at all.
    await read(() => { for (const key of Object.keys(localStorage)) if (key.includes("project-scope")) localStorage.removeItem(key); });
    await load("folder,ryoku-dark");
    await find('[aria-label="Open the chat folder"]');
    // Chat has no project, so it shows no folder chip, no workspace strip and no Git.
    assert.deepEqual(await read(() => [!!document.querySelector(".chat-folder-trigger"), !!document.querySelector(".omp-workspace-strip"), !!document.querySelector(".omp-workspace-folder")]),
      [false, false, false], "Chat shows no project chip or strip");
    await new Promise(resolve => setTimeout(resolve, 1200));
    assert.equal(await read(folder => (window.statusCwds ?? []).includes(folder), folder), false, "Chat never asks for its folder's Git status");
    // The reply that wrote a file still offers the folder it wrote into.
    await read(() => document.querySelector('[aria-label="Open the chat folder"]').click());
    await until(() => (window.revealed ?? []).length > 0);
    assert.deepEqual(await read(() => window.revealed.at(-1)), folder, "the footer opens the chat folder");
    for (const look of ["ryoku-dark", "wallpaper-light"]) {
      await read(() => { window.revealed.length = 0; });
      await load("folder," + look);
      await find('[aria-label="Open the chat folder"]');
      await picture("folder-look-" + look);
    }
    await load("folder,ryoku-dark");
    // A narrow reply line cuts the model and keeps what the answer cost.
    const cut = await read(() => {
      const label = document.querySelector(".reply-model .route-label");
      label.style.maxWidth = "150px";
      const model = label.querySelector("[data-cut]");
      const parts = [...label.querySelectorAll("span")].map(el => el.textContent);
      const shown = { title: label.title, parts, cut: model.scrollWidth > model.clientWidth + 1 };
      label.style.maxWidth = "";
      return JSON.stringify(shown);
    });
    assert.deepEqual(JSON.parse(cut), { title: "Groq · GPT-OSS 120B · free", parts: ["Groq", "GPT-OSS 120B", "free"], cut: true });
    await picture("chat-folder-chip");
    // A project chat keeps the path it was given, unfolded, in Code.
    await read(() => { for (const key of Object.keys(localStorage)) if (key.includes("project-scope")) localStorage.removeItem(key); });
    await load("folder-project,ryoku-dark");
    await find(".omp-workspace-strip");
    assert.deepEqual(await read(() => {
      const el = document.querySelector(".omp-workspace-folder");
      return { text: el.innerText.trim(), title: el.getAttribute("title") };
    }), { text: "/home/tester/Work/garden", title: "/home/tester/Work/garden" }, "a project path is not folded");
    await picture("folder-project-path");
  }

  // The Ryoku offer is one slim line above the chat, and the transcript keeps its height.
  async function companionOffer() {
    win.setContentSize(1440, 900);
    await load("offer,ryoku-dark");
    await until(() => !!document.querySelector('[aria-label="Connect chats to Ryoku"]'));
    const offer = await read(() => {
      const card = document.querySelector('[aria-label="Connect chats to Ryoku"]');
      const summary = card.querySelector("details summary");
      summary.focus();
      return { px: Math.round(card.getBoundingClientRect().height), line: card.querySelector(".companion-offer-line").textContent,
        buttons: [...card.querySelectorAll("button")].map(el => el.textContent.trim()), folded: card.innerText.includes("Full access"),
        reachable: document.activeElement === summary };
    });
    assert.equal(offer.line, "Turn on desktop control.", "the line names what it turns on");
    assert.deepEqual(offer.buttons, ["Turn on", "Not now"], "and carries the two answers");
    assert.ok(offer.px <= 34, `the offer stays one line, it measures ${offer.px}px`);
    assert.equal(offer.folded, false, "what a chat may look at waits behind the disclosure");
    assert.equal(offer.reachable, true, "the disclosure takes keyboard focus");
    // Nothing has passed the top edge at the start of a transcript, so the edge does not fade there.
    await read(() => { document.querySelector(".conversation-scroll").scrollTo(0, 0); });
    await until(() => !document.querySelector(".omp-transcript-viewport")?.dataset.fade?.includes("top"));
    assert.equal(await read(() => getComputedStyle(document.querySelector(".conversation-scroll")).maskImage.includes("16px")), false,
      "the first message is not faded at rest");
    await read(() => { const pane = document.querySelector(".conversation-scroll"); pane.scrollTo(0, 160); });
    await until(() => document.querySelector(".omp-transcript-viewport")?.dataset.fade?.includes("top"));
    await read(() => document.querySelector('[aria-label="Connect chats to Ryoku"] details summary').click());
    await until(() => document.querySelector('[aria-label="Connect chats to Ryoku"]').innerText.includes("Full access"));
    await picture("offer-disclosed");
    for (const look of ["ryoku-dark", "wallpaper-light"]) {
      await load("offer," + look);
      await find('[aria-label="Connect chats to Ryoku"]');
      await picture("offer-" + look);
    }
    // Answering is left to ryoku-native-ui.test.mjs: it would persist the choice into the views below.
  }

  async function projectChat() {
    await load("omp");
    win.setContentSize(1380, 1200);
    await until(() => !document.querySelector(".message-timeline"));
    win.setContentSize(1380, 600);
    await find('.message-timeline[role="listbox"]');
    const dashes = await read(() => [...document.querySelectorAll('.message-timeline [role="option"]')].map(el => el.getAttribute('aria-label')));
    assert.equal(dashes.length, 2, 'one dash for each of my messages');
    assert.match(dashes[0], /^Turn 1 of 2: Could you check the focus order/);
    assert.match(dashes[1], /^Turn 2 of 2: What about this case\?/);
    await read(() => document.querySelector(".message-timeline").focus());
    await key("Home");
    await until(() => document.querySelector(".message-timeline")?.getAttribute("aria-activedescendant") === "turn-question");
    await key("End");
    await until(() => document.querySelector(".message-timeline")?.getAttribute("aria-activedescendant") === "turn-follow");
    win.setContentSize(1380, 930);
    await wait(100);
    await picture("project");
    const draft = "Keep this draft";
    await read(text => {
      document.querySelector(".ProseMirror").focus();
      document.execCommand("insertText", false, text);
    }, draft);
    await wait(100);
    await click('[aria-label="Browse commands"]');
    const after = await read(() => document.querySelector(".ProseMirror").textContent);
    assert.equal(after, draft);
    await click('[aria-label="Browse commands"]');
    await click('[aria-label="Copy reply"]');
    assert.ok(await read(() => window.copied.includes("Return focus")));
    await click('[aria-label="Wrap lines"]');
    assert.ok(await read(() => !!document.querySelector(".omp-code-block[data-wrap]")));
    await click('[title="Open src/Menu.tsx at line 2"]');
    assert.ok(await read(() => document.querySelector(".diff-line[data-marked]")?.textContent.includes("focus")));
    await click('[aria-label="Open keyboard guide in browser at example.org"]');
    assert.equal(await read(() => window.actions.find(a => a.op === "visual-browser-action").url), "https://example.org/keyboard");
    await click('[aria-label="Annotate element"]');
    await picture("annotation");
    assert.equal(await read(() => document.querySelector(".visual-owner").textContent), "You have control");
    assert.ok(await read(() => document.querySelector(".visual-browser-footer button[aria-label*=control]")?.disabled));
    await click('[aria-label="Cancel annotation"]');
    await click('[aria-label="Return control to agent"]');
    assert.equal(await read(() => document.querySelector(".visual-owner").dataset.owner), "agent");
    await click('[aria-label="Take control of browser"]');
    await click('[aria-label="Attach browser screenshot to draft"]');
    await wait(150);
    assert.ok(await read(() => document.querySelector(".ProseMirror").textContent.includes("Keep this draft")));
    assert.ok(await read(() => !!document.querySelector(".ProseMirror .composer-inline-image-open")));
    assert.ok(await read(() => !window.actions.some(a => ["send", "omp-send"].includes(a.op))));
    await picture("browsing");
  }

  async function separateDrafts() {
    await load("goal");
    assert.ok(await read(() => window.firstReply?.includes("Return focus") && !window.firstReply.includes("**Return focus")), "the first reply must be formatted on the first frame");
    await find('[aria-label="Goal objective"]');
    await click('[aria-label="Quote reply"]');
    await until(() => document.querySelector(".ProseMirror").textContent.includes("Return focus"));
    assert.match(await read(() => document.querySelector(".ProseMirror").textContent), /^Finish the menu/);
    await click('[aria-label="Return to chat"]');
    assert.equal(await read(() => document.querySelector(".ProseMirror").textContent), "Independent message");
    assert.ok(await read(() => JSON.parse(window.ryoni.desktopRecovery("side.omp-sample-chat")).text.includes("Return focus")));
    win.setContentSize(1380, 930);
    await load("chats");
    await read(() => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", "private".repeat(4000));
      window.addEventListener("ryoni:add-context", () => { window.leaked = true; });
      document.querySelector(".ProseMirror").dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
    });
    await until(() => !!window.resolvePaste);
    await click('[aria-label="Open Controller"]');
    await read(() => window.resolvePaste());
    await wait(150);
    assert.ok(await read(() => !window.leaked), "a delayed paste cannot be attached to another bot");
    await click('[aria-label="Open Scout"]');
    await read(() => {
      document.querySelector(".ProseMirror").focus();
      document.execCommand("insertText", false, "x".repeat(23999));
    });
    await until(() => !document.querySelector('[aria-label="Send"]').disabled);
    await click('[aria-label="Quote reply"]');
    await find(".composer-draft-warning");
    await wait(610);
    assert.equal(await read(() => document.querySelector('[aria-label="Send"]').disabled), true);
    assert.ok(await read(() => window.ryoni.desktopRecovery("draft.bot-bot-thread").includes("Return focus")));
    assert.ok(await read(() => !window.actions.some(a => ["draft", "send", "bot-queue"].includes(a.op) && a.text.length > 24000)));
  }

  async function desktopControl() {
    await read(() => {
      const trigger = document.querySelector('[aria-label="Add a tab"]');
      trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerType: "mouse" }));
    });
    await find(".panel-add-menu");
    await read(() => [...document.querySelectorAll('.panel-add-menu [role=menuitem]')].find(el => el.textContent.trim() === "Desktop").click());
    await click('[aria-label="Choose a window or display"]');
    await until(() => document.querySelector(".visual-desktop-stage video")?.videoWidth > 0);
    await click('[aria-label="Attach desktop screenshot to draft"]');
    await until(() => document.querySelectorAll(".ProseMirror .composer-inline-image-open").length === 2);
    await picture("desktop");
    assert.ok(await read(() => !window.actions.some(a => a.op === "computer-task")), "a preview never grants desktop control");
    await click('[aria-label="Stop preview"]');
    assert.equal(await read(() => window.fakeTrack.readyState), "ended");
    // Asking happens in Oni Vision's own section; this panel only follows it.
    assert.match(await read(() => document.querySelector(".desktop-task").innerText), /Ask Oni to see and use this computer/);
    const press = async words => {
      await until(w => [...document.querySelectorAll(".desktop-task button")].some(el => el.textContent.trim() === w && !el.disabled), words);
      await read(w => [...document.querySelectorAll(".desktop-task button")].find(el => el.textContent.trim() === w).click(), words);
      await wait(110);
    };
    await read(() => window.computer({ id: "desk1", state: "working", goal: "Read the form", ms: 0, model: "pool/auto", steps: 1 }));
    await press("Pause");
    await press("Continue");
    await read(() => window.computer(undefined));
    await find(".desktop-problem[role=alert]");
    await find('.activity-rail [aria-label="Oni Vision, Connection lost"]');
    await press("Reconnect");
    await until(() => !document.querySelector(".desktop-problem"));
    await read(() => window.computer({ id: "desk1", state: "paused", question: "Which tab?", goal: "Read the form", ms: 0,
      plan: [{ text: "Read the form", done: true }, { text: "Choose tab" }], model: "pool/auto", steps: 2 }));
    const answer = '.desktop-task [aria-label="Answer Oni"]';
    await find(answer);
    assert.ok(await read(() => !document.querySelector('[aria-label="Answer yes or no"]')), "an open question has no yes button");
    await picture("desktop-question");
    assert.ok(await read(() => ![...document.querySelectorAll(".desktop-task button")].some(el => el.textContent.trim() === "Continue")));
    await fill(answer, "The first tab");
    await click('[aria-label="Close side panel"]');
    await until(() => !document.querySelector(".right-panel"));
    assert.equal(await read(() => typeof window.computer), "function", "leaving the desktop must keep watching the active job");
    await find('.activity-rail [aria-label="Oni Vision, Needs you"]');
    await click('[aria-label="Side panel"]');
    await find(answer);
    assert.equal(await read(s => document.querySelector(s).value, answer), "The first tab");
    await read(s => document.querySelector(s).focus(), answer);
    web.sendInputEvent({ type: "keyDown", keyCode: "Enter" });
    web.sendInputEvent({ type: "char", keyCode: "\r" });
    web.sendInputEvent({ type: "keyUp", keyCode: "Enter" });
    await until(() => window.actions.some(a => a.op === "computer-task" && a.text === "The first tab"));
    await press("End");
    assert.deepEqual(await read(() => window.actions.filter(a => a.op === "computer-task").map(a => [a.text, a.expected, a.wait])),
      [["The first tab", { id: "desk1", state: "paused", question: "Which tab?" }, 0]]);
    assert.deepEqual(await read(() => window.actions.filter(a => a.op === "computer-control").map(a => [a.action, a.expected.id])),
      [["pause", "desk1"], ["resume", "desk1"], ["cancel", "desk1"]]);
    await read(() => window.computer({ id: "desk3", state: "working", goal: "Write to Ana that Thursday works, and send it", steps: 7, ms: 0, model: "pool/auto",
      trail: ["Opening Mail", "Clicking “New message”", "Filling in “To”", "Filling in “Subject”", "Filling in “Message”", "Checking the text", "Clicking “Send”"] }));
    await find(".desktop-trail li[data-now]");
    assert.equal(await read(() => document.querySelectorAll(".desktop-trail li").length), 5);
    await picture("desktop-steps");
    await read(() => window.computer({ id: "desk3", state: "paused", goal: "Write to Ana that Thursday works, and send it", steps: 7, ms: 0, model: "pool/auto",
      trail: ["Filling in “Subject”", "Filling in “Message”"], question: "Press “Send” in New message?", approve: true }));
    await find('[aria-label="Answer yes or no"]');
    await picture("desktop-approve");
    await press("Yes, go on");
    await until(() => window.actions.some(a => a.op === "computer-control" && a.action === "yes" && a.expected.question === "Press “Send” in New message?"));
    await read(() => window.computer({ id: "desk2", state: "working", goal: "Check the form", steps: 1, ms: 0 }));
    await find('.activity-rail [aria-label="Oni Vision, Working"]');
    await read(() => window.computer({ id: "desk2", state: "done", title: "Checked the form", reply: "Code 482", steps: 2, ms: 0 }));
    await until(() => document.querySelector(".desktop-result")?.open && document.querySelector('.activity-rail [aria-label="Oni Vision"]'));
    await click('[aria-label="Copy desktop result"]');
    assert.equal(await read(() => window.copied), "Code 482");
    await click('[aria-label="Add desktop result to draft"]');
    await until(() => document.querySelector(".ProseMirror").textContent.includes("Code 482"));
    assert.match(await read(() => document.querySelector(".ProseMirror").textContent), /Keep this draft.*> Code 482/s);
    assert.equal(await read(() => document.querySelectorAll(".ProseMirror .composer-inline-image-open").length), 2);
    await picture("desktop-result");
    await click('[aria-label="Choose a window or display"]');
    await find(".visual-desktop-stage video");
    await click('[aria-label="Side panel"]');
    // The panel stays for its exit move, then goes and takes the preview with it.
    await until(() => window.fakeTrack.readyState === "ended");
    assert.equal(await read(() => window.actions.some(a => ["send", "omp-send"].includes(a.op))), false);
  }

  async function readingSettings() {
    await click('.activity-rail [aria-label="Settings"]');
    await wait(250);
    await picture("settings");
    await until(() => document.querySelector('.settings-navigation [aria-selected="true"]')?.ariaLabel === 'General');
    await key("/");
    await key("ArrowDown");
    assert.equal(await read(() => document.querySelector(".settings-navigation [data-found]")?.ariaLabel), "Chat");
    await fill('[aria-label="Search settings"][type=search]', "code wrap");
    await read(() => document.querySelector(".settings-search-field input").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    await wait(150);
    await click(".reading-sizes button:last-child");
    await click("#chat-wrap");
    await picture("appearance");
    assert.equal(await read(() => window.state.preferences.reading.size), "large");
    assert.equal(await read(() => window.state.preferences.reading.wrapCode), true);
    await click('[aria-label="Close settings"]');
    await wait(300);
    assert.equal(await read(() => getComputedStyle(document.querySelector(".user-bubble")).fontSize), "17px");
    assert.ok(await read(() => !!document.querySelector(".user-bubble .omp-code-block[data-wrap]")));
  }

  async function emberFirst() {
    win.setContentSize(1380, 930);
    const words = "Ryoku Ember will answer. It comes with your plan. You can choose another model below.";
    const send = '[aria-label="Send"]';
    const typeIn = () => read(() => { document.querySelector(".composer .ProseMirror, .omp-composer .ProseMirror, .ProseMirror").focus(); document.execCommand("insertText", false, "What is on today"); });
    const typed = () => read(() => document.querySelector(".ProseMirror").textContent);
    const sends = () => read(() => window.actions.filter(a => a.op === "ember-offer" && a.take || ["omp-chat-new", "omp-send", "send"].includes(a.op))
      .map(a => a.op === "omp-chat-new" ? a.op + " " + a.model?.provider + "/" + a.model?.id : a.op));
    const says = () => read(words => document.body.innerText.includes(words), words);
    const press = () => read(s => { const button = document.querySelector(s); button.click(); button.click(); }, send);
    for (const bot of ["", "bot-"]) {
      const chat = !bot, label = bot || "chat ";
      // every other state is today's page: no line, nothing turned on
      for (const state of ["out", "noplan", "off", "unknown", "own"]) {
        await load("ember-" + bot + state);
        await find(".ProseMirror");
        await typeIn();
        await wait(400);
        assert.equal(await says(), false, label + state);
        if (state !== "own") assert.equal(await read(s => document.querySelector(s)?.disabled ?? true, send), true, label + state + ": Send stays off");
        assert.deepEqual(await sends(), [], label + state);
      }
      await load("ember-" + bot + "ready");
      await until(words => document.body.innerText.includes(words), words);
      assert.equal(await read(words => [...document.querySelectorAll('[role="alert"]')].some(el => el.textContent.includes(words)), words), false, "no error look");
      assert.match(await read(() => document.querySelector('[aria-label^="Model for"]').textContent), /Ember/, label + "the button says Ember");
      await typeIn();
      await until(s => document.querySelector(s)?.disabled === false, send);
      assert.deepEqual(await sends(), [], label + "opening and typing turn nothing on");
      await press();
      await wait(2000);
      assert.deepEqual(await sends(), chat ? ["ember-offer", "omp-chat-new ember/ember", "omp-send"] : ["ember-offer", "send"], label + "two presses turn on once and send once");
      assert.equal(await says(), false, label + "the line is gone");
      assert.equal(await typed(), "", label + "sent");
      if (!chat) assert.deepEqual(await read(() => { const bot = window.state.bots.find(b => b.id === "scout"); return [bot.provider, bot.model]; }), ["auto", ""], "the bot still follows the default");

      for (const [takeSays, sentence] of [[{ emberProblem: "Sign in to your Ryoku Account first." }, "Sign in to your Ryoku Account first."], [{ emberOffer: "off" }, ""]]) {
        await load("ember-" + bot + "ready");
        await until(words => document.body.innerText.includes(words), words);
        await read(said => { window.takeSays = said; }, takeSays);
        await typeIn();
        await until(s => document.querySelector(s)?.disabled === false, send);
        await press();
        await wait(1200);
        assert.deepEqual(await sends(), ["ember-offer"], label + "nothing is sent");
        assert.equal(await typed(), "What is on today", label + "the draft stays");
        if (sentence) await until(text => document.body.innerText.includes(text), sentence);
        else assert.equal(await says(), false, label + "turned off: today's page");
      }

      await load("ember-" + bot + "ready");
      await until(words => document.body.innerText.includes(words), words);
      await read(() => { window.answerFails = "Ember isn't available in your country yet."; });
      await typeIn();
      await until(s => document.querySelector(s)?.disabled === false, send);
      await press();
      await wait(2500);
      assert.equal(await typed(), "What is on today", label + "a failed first answer gives the words back");
      assert.ok(await read(() => document.body.innerText.includes("Ember isn't available in your country yet.")), label + "the engine's sentence");

      // The first question ended with no word at all. When the next one fails, the first does not come back.
      await load("ember-" + bot + "ready");
      await until(words => document.body.innerText.includes(words), words);
      await typeIn();
      await until(s => document.querySelector(s)?.disabled === false, send);
      await press();
      await until(() => document.querySelector(".ProseMirror")?.textContent === "" && window.actions.some(a => ["omp-send", "send"].includes(a.op)));
      await wait(600);
      await read(() => { window.answerFails = "Ember isn't available in your country yet."; document.querySelector(".ProseMirror").focus(); document.execCommand("insertText", false, "And tomorrow"); });
      await until(s => document.querySelector(s)?.disabled === false, send);
      await click(send);
      await until(() => document.body.innerText.includes("Ember isn't available in your country yet."));
      await wait(1000);
      assert.doesNotMatch(await typed(), /today/, label + "an older question stays gone");
    }
  }

  async function firstProvider() {
    await load("needs-provider");
    const send = '[aria-label="Send"]';
    await find(send);
    assert.equal(await read(s => document.querySelector(s).disabled, send), true);
    await read(() => document.querySelector(".composer").requestSubmit());
    await wait(120);
    assert.ok(await read(() => !window.actions.some(a => a.op === "send")));
    await picture("needs-provider");
    await click('.bot-model-start [aria-label="Add Ryoni provider"]');
    await until(() => document.querySelector(".settings-page-content")?.textContent.includes("Models"));
    await read(() => { window.disconnected = false; });
    await click('[aria-label="Close settings"]');
    await until(() => !document.querySelector(".settings-modal-popup"));
    await click('[aria-label^="Model for Ryoni:"]');
    await until(() => !document.querySelector(".harness-rail"));
    await until(() => document.querySelector(".omp-model-options")?.textContent.includes("Ryoni Auto"));
    await until(() => document.activeElement?.getAttribute("aria-label") === "Search models");
    web.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
    web.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
    await until(() => !document.querySelector(".omp-model-options"));
    win.setContentSize(510, 690);
    await wait(240);
    await find('.bot-model-start [aria-label="Use Ryoni Auto"]');
    await picture("first-auto-compact");
    assert.ok(await read(() => {
      const hint = document.querySelector(".bot-model-start");
      return hint.innerText.includes("paid providers") && hint.scrollWidth <= hint.clientWidth;
    }));
    await click('.bot-model-start [aria-label="Use Ryoni Auto"]');
    win.setContentSize(1380, 930);
    await until(() => !document.querySelector(".bot-model-start"));
    assert.deepEqual(await read(() => {
      const bot = window.state.bots.find(b => b.id === "scout");
      return [bot.harness, bot.provider, bot.model];
    }), ["ryoni", "pool", "auto"]);
    assert.ok(await read(() => document.querySelector(".ProseMirror").textContent.includes("Help me plan my first week.")));
    assert.equal(await read(s => document.querySelector(s).disabled, send), false);
    assert.ok(await read(() => !window.actions.some(a => a.op === "send")));
  }

  async function workHistory() {
    if (!await read(() => !!document.querySelector('[aria-label="Bot tools"]'))) await click('.activity-rail [aria-label="Bots"]');
    await find('[aria-label="Bot tools"]');
    await read(() => document.querySelector('[aria-label="Bot tools"]').focus());
    await key("ArrowDown");
    await click('[aria-label="Work history"]');
  }

  async function firstDraft() {
    await load("empty-goal,ryoku-dark");
    await find(".new-chat-intro");
    await read(() => [...document.querySelectorAll(".composer-tools button")].find(button => button.textContent.includes("Start chat")).click());
    // The empty chat that opens shows the same art, so wait for the draft's own button to go.
    await until(() => window.created && !!document.querySelector(".ProseMirror") && ![...document.querySelectorAll(".composer-tools button")].some(button => button.textContent.includes("Start chat")));
    await read(() => {
      document.querySelector(".ProseMirror").focus();
      document.execCommand("insertText", false, "Finish this later");
    });
    await until(() => window.ryoni.desktopRecovery("draft.omp-sample-chat") === "Finish this later" || window.state.ompDrafts?.["sample-chat"] === "Finish this later");
    await key("n", true);
    await find(".new-chat-intro");
    assert.equal(await read(() => window.state.ompDrafts?.["sample-chat"]), "Finish this later", "switching before autosave must keep the first draft with its chat");
    assert.equal(await read(() => document.querySelector(".ProseMirror").textContent), "");
    assert.equal(await read(() => document.querySelector(".omp-thread-title").textContent), "Finish this later");
    assert.equal(await read(() => document.querySelector(".omp-thread-draft").textContent), "Draft");
    await fill('[aria-label="Find a topic"]', "finish this");
    await click('.omp-project-chat[aria-label="Draft, Finish this later"]');
    await until(() => document.querySelector(".ProseMirror").textContent === "Finish this later");
    await read(() => {
      document.querySelector(".ProseMirror").focus();
      document.execCommand("selectAll");
      document.execCommand("insertText", false, "A final edit before closing");
    });
    await until(() => window.ryoni.desktopRecovery("draft.omp-sample-chat") === "A final edit before closing");
    await read(() => window.dispatchEvent(new Event("pagehide")));
    await until(() => window.state.ompDrafts?.["sample-chat"] === "A final edit before closing");
    assert.ok(await read(() => !window.actions.some(action => action.op === "omp-send")));
  }

  /** "This chat" is what a goal gets unless the owner picks a bot. */
  async function chooseBot() {
    const field = '[aria-label="Bot for this goal"]';
    assert.equal(await read(s => document.querySelector(s).innerText.trim(), field), "This chat");
    await read(s => { const el = document.querySelector(s); el.focus(); el.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true })); }, field);
    await find(".choice-select-option");
    await read(() => [...document.querySelectorAll(".choice-select-option")].find(el => el.innerText.includes("Scout")).click());
    await until(s => document.querySelector(s).innerText.trim() === "Scout", field);
  }

  async function goalHere() {
    for (const [width, height] of [[1440, 900], [760, 900]]) for (const look of ["ryoku-dark", "ryoku-light"]) {
      win.setContentSize(width, height);
      await load("main," + look);
      const name = state => `goal-${state}-${width}-${look}`;
      const show = async (change, text) => {
        await read(change => { window.goal = { id: "goal", objective: "Build the parser for the notes format, with tests for every heading, list and table, and run them until they all pass", status: "active", tokensUsed: 100, round: 3, ...change }; }, change);
        await until(text => document.querySelector(".omp-goal-row")?.innerText.includes(text), text);
        assert.ok(await read(() => { const row = document.querySelector(".omp-goal-row"); return row.scrollWidth <= row.clientWidth && row.getBoundingClientRect().height > 24; }), "nothing runs out of the row");
      };
      await show({}, "Working · round 3");
      await picture(name("working"));
      await show({ status: "paused", waiting: true, reason: "The name of the site" }, "The name of the site");
      await picture(name("waiting"));
      await show({ retryAt: Date.now() + 600_000, reason: "Ryoni reached its usage limit." }, "Trying again at");
      await picture(name("retry"));
      await show({ status: "budget-limited", tokenBudget: 90 }, "Budget reached");
      await picture(name("budget"));
      await show({ status: "paused" }, "Paused");
      await click(".omp-goal-text");
      await picture(name("paused-open"));
      await click('[aria-label="Resume goal"]');
      await until(() => document.querySelector(".omp-goal-row")?.innerText.includes("Working"));
      await click('.omp-goal-row [aria-label="Pause goal"]');
      await until(() => document.querySelector(".omp-goal-row")?.innerText.includes("Paused"));
      assert.ok(await read(() => !document.querySelector(".omp-stopped-turn")), "the row already offers Resume");
      await click('.omp-goal-row [aria-label="Clear goal"]');
      await until(() => !document.querySelector(".omp-goal-row"));
      assert.deepEqual(await read(() => window.actions.filter(a => a.op === "omp-cancel" || a.op === "omp-chat-goal").map(a => a.action ?? a.op)), ["resume", "omp-cancel", "drop"]);
      // A bot that still works on something asks once, in the card, before it is stopped and gone.
      await load("work-card," + look);
      await click('[aria-label="Delete Fix the bar"]');
      await until(() => document.querySelector(".chat-task")?.innerText.includes("Stop and delete it?"));
      assert.equal(await read(() => document.activeElement.textContent), "Keep", "the keyboard lands on the safe choice");
      assert.ok(await read(() => { const row = document.querySelector(".chat-task"); return row.scrollWidth <= row.clientWidth + 1; }));
      await picture(name("delete-confirm"));
      await click('.chat-task [aria-label="Delete this work"] button:first-of-type');
      await find('[aria-label="Delete Fix the bar"]');
      await click('[aria-label="Delete Fix the bar"]');
      await click('.chat-task [aria-label="Delete this work"] button:last-of-type');
      await until(() => !document.querySelector(".chat-task"));
      await load("work-card," + look);
      await click('[aria-label="Pause assignment"]');
      await until(() => document.querySelector(".chat-task")?.innerText.includes("Resume"));
      await click('[aria-label="Delete Fix the bar"]');
      await until(() => !document.querySelector(".chat-task"));
      assert.equal(await read(() => window.actions.filter(a => a.op === "task-delete").length), 1, "stopped work goes at once");
      await read(() => { window.finished = { id: "goal-done", role: "event", at: Date.now(), text: "Goal done", goalDone: { objective: "Build the parser", evidence: "**npm test**: 12 passed\n- every heading, list and table has a test" } }; });
      await find(".omp-goal-done");
      await picture(name("done"));
      await click(".omp-goal-done summary");
      await read(() => document.querySelector(".omp-goal-done").scrollIntoView({ block: "center" }));
      await picture(name("done-open"));
    }
  }

  async function firstGoal() {
    win.setContentSize(1240, 800);
    await load("empty-goal,ryoku-dark");
    await find(".new-chat-intro");
    await read(() => {
      document.querySelector(".ProseMirror").focus();
      document.execCommand("insertText", false, "/goal Verify keyboard navigation");
    });
    await until(() => !!document.querySelector('.composer-tools button[type=submit]:enabled'));
    await click('.composer-tools button[type=submit]');
    // The goal stays in this chat: no bot, no card.
    await find(".omp-goal-row");
    assert.ok(await read(() => !document.querySelector(".chat-task") && !window.actions.some(a => a.op === "task-create")));
    assert.match(await read(() => document.querySelector(".omp-goal-row").innerText), /Verify keyboard navigation[\s\S]*Working · round 1/);
    assert.ok(await read(() => !document.querySelector(".omp-goal-prompt")), "the owner's message is the only bubble, not a second copy");
    await picture("goal-here");
    await load("empty-goal,ryoku-dark");
    await click('[aria-label="New goal"]');
    await read(() => {
      document.querySelector(".ProseMirror").focus();
      document.execCommand("insertText", false, "Verify keyboard navigation");
    });
    await chooseBot();
    await click('[aria-label="Send"]');
    await find(".omp-goal-prompt");
    await find('[aria-label="Answer bot"]');
    const actions = await read(() => window.actions.filter(a => ["omp-chat-new", "omp-chat-goal", "omp-send"].includes(a.op)));
    assert.deepEqual(actions.map(a => a.op), ["omp-chat-new", "omp-chat-goal"]);
    assert.equal(actions[0].harness, "ryoni");
    assert.equal(actions[0].permission, "full");
    assert.equal(actions[1].objective, "Verify keyboard navigation");
    assert.equal(actions[1].chatId, "sample-chat");
    assert.ok(await read(() => !document.querySelector(".new-chat-intro") && document.querySelector(".omp-goal-prompt").textContent.includes("Verify keyboard navigation")));
    const question = '[aria-label="Answer bot"]';
    await find(".reading-thread .chat-task-question");
    await find('.omp-thread-row [aria-label="Needs input"]');
    await find('.omp-active-bots button[data-waiting]');
    assert.ok(await read(() => !document.querySelector(".composer-group .ProseMirror").getClientRects().length));
    await picture("first-goal");
    await fill(question, "Check the inspector");
    await click('[aria-label="Return to chat"]');
    await until(() => !document.querySelector('[aria-label="Answer bot"]') && !!document.querySelector(".composer-group .ProseMirror").getClientRects().length);
    await click('.chat-task [aria-label="Reply to Scout"]');
    await find(question);
    assert.equal(await read(s => document.querySelector(s).value, question), "Check the inspector");
    await click(".omp-active-bots button[data-waiting]");
    await find(".task-room textarea");
    assert.equal(await read(() => document.querySelector(".task-room textarea").value), "Check the inspector");
    assert.equal(await read(() => document.querySelector(".task-room .task-log").textContent.split("Which screen should I check?").length), 2, "show an opening question exactly once before any worker message");
    assert.ok(await read(() => document.querySelector('.task-room [aria-label="Who does it"]').matches(':disabled, [aria-disabled="true"], [data-disabled]')));
    await click('[aria-label="Return to source chat"]');
    await find(question);
    assert.equal(await read(s => document.querySelector(s).value, question), "Check the inspector");
    await click('[aria-label="Send answer"]');
    await find(".reading-thread .chat-task-report");
    assert.ok(await read(() => !document.querySelector('.omp-active-bots button[data-waiting], .omp-thread-row [aria-label="Needs input"]')));
    assert.ok(await read(() => document.querySelector(".reading-thread .chat-task-dialogue")?.textContent.includes("Which screen should I check?")));
    assert.equal(await read(() => document.querySelector(".chat-task-dialogue .user-bubble")?.textContent), "Check the inspector");
    assert.ok(await read(() => !!document.querySelector(".composer-group .ProseMirror").getClientRects().length));
    assert.ok(await read(() => [...document.querySelectorAll(".reading-thread .chat-tasks .user-bubble")].every(bubble =>
      Math.abs(bubble.getBoundingClientRect().right - bubble.closest(".chat-tasks").getBoundingClientRect().right) < 2)),
      "original goals and owner replies must align with the right edge of the conversation");
    await picture("first-report");
  }

  async function savedReports() {
    await load("report-goal,ryoku-light");
    await find('.chat-task-report .shown[aria-label="Open issues"] .shown-document');
    assert.equal(await read(() => document.querySelectorAll(".chat-task-report .shown").length), 1);
    assert.ok(await read(() => !document.querySelector('[aria-label="Old preview"]')));
    await until(() => window.actions.some(a => a.op === "bot-file-image" && a.botId === "scout" && a.path === "reports/images/menu.png"));
    assert.ok(await read(() => !window.actions.some(a => a.op === "bot-file-read" && a.path === "report.md")),
      "show the saved report without rereading a potentially newer file");
    await picture("shown-in-goal");
    await load("old-report,ryoku-dark");
    await find('.chat-task-report [aria-label="Open report.md"]');
    assert.ok(await read(() => !window.actions.some(a => a.op === "bot-file-read" && a.path === "report.md")));
    await click('.chat-task-report [aria-label="Open report.md"]');
    await find('[aria-label="File preview for report.md"] h2');
    await until(() => window.actions.some(a => a.op === "bot-file-image" && a.botId === "scout" && a.path === "images/menu.png"));
    await click('[aria-label="Close file preview"]');
    await find('.chat-task-report [aria-label="Open report.md"]');
    assert.ok(await read(() => document.querySelector(".composer .ProseMirror").textContent.includes("Keep this thought")));
    assert.ok(await read(() => !window.actions.some(a => ["send", "task-resume", "task-answer", "task-create"].includes(a.op))));
    await picture("legacy-report");
  }

  // A bot that cannot start its agent gets one plain sentence and a way on, in the chat and the Inbox.
  async function agentFailure() {
    await load("agent-fail,ryoku-dark");
    await find(".run-failure");
    const card = await read(() => ({ text: document.querySelector(".run-failure").innerText,
      actions: [...document.querySelectorAll(".run-failure button")].map(button => button.textContent.trim()) }));
    assert.doesNotMatch(card.text, /\bOMP\b|\bPATH\b/, "the failure names no tool and no shell path");
    assert.match(card.text, /could not start its agent/i);
    assert.deepEqual(card.actions, ["Try again", "Open Doctor"], "and it gives two ways on");
    await picture("agent-failure");
    await click('.run-failure-actions button:nth-of-type(1)');
    await until(() => window.actions.some(a => a.op === "send" && a.text === "Set my wallpaper to the mountain picture."));
    await load("agent-fail-paused,ryoku-dark");
    await find(".run-failure");
    const held = await read(() => ({ text: document.querySelector(".run-failure").innerText,
      actions: [...document.querySelectorAll(".run-failure button")].map(button => button.textContent.trim()) }));
    assert.match(held.text, /This bot is paused\./, "a held bot says so instead of blaming the machine");
    assert.deepEqual(held.actions, ["Resume"]);
    await click('.run-failure-actions button');
    await until(() => window.state.bots.find(b => b.id === "scout")?.paused === undefined);
    assert.equal(await read(() => window.state.bots.find(b => b.id === "scout").paused), undefined, "Resume puts the bot back at work");
    await picture("agent-failure-paused");
    await load("agent-fail-old,ryoku-dark");
    await until(() => document.querySelectorAll(".run-failure").length === 2);
    assert.equal(await read(() => document.querySelectorAll(".run-failure button").length), 0,
      "an older failure and a timed run's failure give no Try again that would re-send the wrong words");
    // A reply that was stopped is no failure: a quiet line and Try again, with no alarm and no Doctor.
    await load("agent-fail-stopped,ryoku-dark");
    await find(".message-event[data-stopped]");
    const stop = await read(() => ({ text: document.querySelector(".run-failure").innerText, alarm: !!document.querySelector(".message-event[data-failed]"),
      actions: [...document.querySelectorAll(".run-failure button")].map(button => button.textContent.trim()) }));
    assert.match(stop.text, /^Reply stopped\./);
    assert.ok(!stop.alarm, "a stop is not drawn as a failure");
    assert.deepEqual(stop.actions, ["Try again"], "the request is found past the words the reply had written");
    assert.ok(await read(() => [...document.querySelectorAll(".bot-message")].some(row => row.innerText.includes("The mountain picture is"))), "the written words stay");
    await picture("reply-stopped");
  }

  // The send control keeps one name, a new chat hands over at once, and a keystroke is not a draft.
  // The "Stopped." note belongs to the stop, not to the chat: the next send clears it.
  const want = name => !process.env.RYONI_ONLY || process.env.RYONI_ONLY.split(",").includes(name);

  // A refused push is the only note in Changes, and the chat can be asked about it.
  async function narrowHeader() {
    // Half of a tiled screen with the side panel open leaves the chat about 380 pixels.
    win.setContentSize(760, 620);
    await load("folder-project,ryoku-dark");
    await read(() => { window.elsewhere = { harness: "omp", usage: { totals: { cost: 0.36 }, contextTokens: 9000, contextLimit: 100000 } }; });
    await click('[aria-label="Side panel"]');
    await until(() => document.querySelector(".workspace-bar .agent-label") && document.querySelector(".workspace-bar .chat-usage-badge") && document.querySelector(".panel-launcher, .diff-panel"));
    await wait(400);
    const boxes = await read(() => Object.fromEntries([["title", ".workspace-bar h1"], ["label", ".workspace-bar .agent-label"], ["usage", ".workspace-bar .chat-usage-badge"], ["actions", ".omp-session-actions"]]
      .map(([name, selector]) => { const box = document.querySelector(selector).getBoundingClientRect(); return [name, [Math.round(box.left), Math.round(box.right)]]; })));
    await picture("narrow-header");
    assert.ok(boxes.title[1] <= boxes.label[0] && boxes.label[1] <= boxes.usage[0] && boxes.usage[1] <= boxes.actions[0], "nothing in the header is drawn over its neighbour: " + JSON.stringify(boxes));
    assert.ok(boxes.title[1] - boxes.title[0] >= 60, "the title keeps room to be read: " + JSON.stringify(boxes));
    await read(() => { window.changed = { added: 16, removed: 7, files: [{ path: "notes.txt", status: "modified", added: 16, removed: 7, patch: "@@ -1 +1 @@\n-note 2\n+note two" }] }; });
    await read(() => [...document.querySelectorAll(".panel-launcher button")].find(el => el.querySelector("span")?.textContent === "Diff").click());
    await until(() => document.querySelector(".diff-panel .panel-toolbar")?.textContent.includes("Commit"));
    await wait(300);
    const scope = await read(() => { const el = document.querySelector(".diff-panel .panel-toolbar .choice-select"); return [el.textContent, Math.round(el.getBoundingClientRect().width)]; });
    await picture("narrow-diff");
    assert.ok(scope[1] >= 90, "the Changes panel still says which changes it shows: " + JSON.stringify(scope));
    await read(() => { window.elsewhere = undefined; window.changed = undefined; });
  }

  async function narrowBotHeader() {
    // Beside the open bot list, half of a tiled screen leaves a bot conversation under 500 pixels.
    win.setContentSize(820, 620);
    await load("speech");
    await find(".workspace-path .workspace-bot");
    await wait(300);
    const parts = await read(() => Object.fromEntries([["name", ".workspace-bot"], ["note", ".workspace-run > span"], ["title", ".workspace-path h1"]]
      .map(([name, selector]) => { const el = document.querySelector(selector); if (!el) return [name, null]; const range = document.createRange(); range.selectNodeContents(el);
        return [name, [el.textContent.slice(0, 24), el.getBoundingClientRect().width, range.getBoundingClientRect().width]]; })));
    await picture("narrow-bot-header");
    assert.ok(parts.note, "the header carries the note about what this run can use");
    // A name short of its room by a part of a pixel is already cut, so the sizes keep their fractions.
    assert.ok(parts.name[2] <= parts.name[1] + .01, "the bot's name is whole before the note beside it takes room: " + JSON.stringify(parts));
    assert.ok(parts.title[2] <= parts.title[1] + .01 || parts.note[1] < 1, "the title is cut only once the note is gone: " + JSON.stringify(parts));
  }

  async function smallBotHeader() {
    // Under 616 pixels the bot's name sits over the title, and the note about the run has no row of its own.
    win.setContentSize(600, 700);
    await load("speech");
    await find(".workspace-path .workspace-bot");
    await wait(300);
    const seen = await read(() => { const bar = document.querySelector(".workspace-bar").getBoundingClientRect();
      const shown = [...document.querySelectorAll(".workspace-path > *")].filter(el => el.getBoundingClientRect().width > 0);
      return { bar: Math.round(bar.height), below: shown.filter(el => el.getBoundingClientRect().bottom > bar.bottom + 1).map(el => el.className.baseVal ?? el.className),
        note: getComputedStyle(document.querySelector(".workspace-run")).display }; });
    await picture("small-bot-header");
    assert.deepEqual(seen.below, [], "nothing of the header hangs under its bar: " + JSON.stringify(seen));
    assert.equal(seen.note, "none", "the note leaves at this size");
  }

  async function narrowComposer() {
    // A 600-wide window while a reply runs: Steer and Stop take their room, and the model's name must not be what pays for it.
    win.setContentSize(600, 700);
    await load("folder-project,ryoku-dark");
    await find(".composer-footer .plan-toggle");
    assert.ok(await read(() => document.querySelector(".composer-footer .plan-toggle").getBoundingClientRect().width) > 60, "with room to spare the toggle spells its words");
    await read(() => { window.busyTurn = true; });
    await find(".omp-queue-send");
    await wait(300);
    const seen = await read(() => { const name = document.querySelector(".composer-footer .omp-model-name"); const range = document.createRange(); range.selectNodeContents(name);
      const plan = document.querySelector(".composer-footer .plan-toggle");
      return { model: [name.textContent, name.getBoundingClientRect().width, range.getBoundingClientRect().width], plan: [plan.getAttribute("aria-label"), Math.round(plan.getBoundingClientRect().width)] }; });
    await picture("narrow-composer");
    assert.ok(seen.model[2] <= seen.model[1] + .01, "the model's name is whole while Plan first still spells its words: " + JSON.stringify(seen));
    assert.equal(seen.plan[0], "Plan first", "the toggle keeps its name for a screen reader once its words are gone");
    await read(() => { window.busyTurn = false; });
  }

  async function ownChatMention() {
    // The @ menu leaves out the chat it is typed in: that row did nothing but take the typed words.
    win.setContentSize(1380, 930);
    await load("folder-project,ryoku-dark");
    await find(".ProseMirror");
    await read(() => {
      window.mentions = [...[...document.querySelectorAll("[data-chat-id]")].map(row => ({ kind: "chat", id: row.dataset.chatId, label: "This chat", detail: "garden" })),
        { kind: "file", id: "/home/tester/Work/garden/notes.txt", label: "notes.txt", detail: "notes.txt" }];
      document.querySelector(".ProseMirror").focus();
      document.execCommand("insertText", false, "see @");
    });
    await until(() => !!document.querySelector(".composer-mentions [role=option]"));
    assert.deepEqual(await read(() => [...document.querySelectorAll(".composer-mentions [role=option] strong")].map(row => row.innerText)), ["notes.txt"]);
    await picture("own-chat-mention");
    await read(() => { window.mentions = undefined; });
  }

  async function pastedFile() {
    // A file copied in a file manager arrives as a paste that carries only files. It attaches as a drop of it does.
    const paste = () => read(() => {
      window.ryoni.filePath = file => `/home/tester/Work/garden/${file.name}`;
      const clipboardData = new DataTransfer();
      clipboardData.items.add(new File(["%PDF-1.4"], "report.pdf", { type: "application/pdf" }));
      const event = new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true });
      document.querySelector(".ProseMirror").dispatchEvent(event);
      return event.defaultPrevented;
    });
    win.setContentSize(1380, 930);
    await load("folder-project,ryoku-dark");
    await find(".ProseMirror");
    assert.equal(await paste(), true, "the project chat takes the paste");
    await until(() => document.querySelector(".composer-references .composer-reference")?.innerText.includes("report.pdf"));
    assert.equal(await read(() => document.querySelector(".composer-references .composer-reference").title), "/home/tester/Work/garden/report.pdf");
    await picture("pasted-file");
    await read(() => document.querySelector(".composer-references button").click());
    await load("speech");
    await find(".ProseMirror");
    assert.equal(await paste(), true, "the bot conversation takes the paste");
    await until(() => document.querySelector(".draft-files")?.innerText.includes("report.pdf"));
    await picture("pasted-file-bot");
  }

  async function longChangedPath() {
    // A file deep in the tree: its own name is what tells the files apart, so the folders are what gets cut.
    win.setContentSize(1380, 930);
    await load("folder-project,ryoku-dark");
    const path = "src/components/editor/very-long-folder-name-for-the-collaborative-editing-surface/internal-helpers/reconcile-caret-after-remote-sync.ts";
    await read(path => { window.changed = { added: 1, removed: 0, files: [{ path, status: "untracked", added: 1, removed: 0, patch: "@@ -0,0 +1 @@\n+export const x = 1;" }] }; }, path);
    await click('[aria-label="Side panel"]');
    await until(() => [...document.querySelectorAll(".panel-launcher button")].some(el => el.querySelector("span")?.textContent === "Diff" && !el.disabled));
    await read(() => [...document.querySelectorAll(".panel-launcher button")].find(el => el.querySelector("span")?.textContent === "Diff").click());
    await find(".diff-path");
    await wait(300);
    const seen = await read(() => { const box = document.querySelector(".diff-path"), row = box.getBoundingClientRect();
      const words = document.createTreeWalker(box, NodeFilter.SHOW_TEXT); let last; while (words.nextNode()) last = words.currentNode;
      const range = document.createRange(); range.selectNodeContents(last); const name = range.getBoundingClientRect();
      return { name: last.textContent, row: [Math.round(row.left), Math.round(row.right)], at: [Math.round(name.left), Math.round(name.right)], title: box.closest("button").title }; });
    await picture("long-changed-path");
    assert.equal(seen.name, "reconcile-caret-after-remote-sync.ts");
    assert.ok(seen.at[0] >= seen.row[0] && seen.at[1] <= seen.row[1] + 1, "the file's own name is in view, the folders give way: " + JSON.stringify(seen));
    assert.equal(seen.title, path, "the whole path is still one hover away");
    // A name that fills the row alone: the folders keep room for their three dots, not a sliver with half a letter in it.
    await read(path => { window.changed = { added: 1, removed: 0, files: [{ path: path.replace(/[^/]+$/, "reconcile-caret-position-after-remote-sync-and-local-undo.ts"), status: "untracked", added: 1, removed: 0, patch: "@@ -0,0 +1 @@\n+export const x = 1;" }] }; }, path);
    await read(() => [...document.querySelectorAll(".diff-panel .panel-toolbar button")].find(el => /Refresh/.test(el.ariaLabel ?? el.title ?? "")).click());
    await until(() => document.querySelector(".diff-path")?.textContent.includes("local-undo"));
    await wait(300);
    const folders = await read(() => document.querySelector(".diff-path small").getBoundingClientRect().width);
    await picture("long-changed-name");
    assert.ok(folders >= 12, "the folders keep room for their dots: " + folders);
    await read(() => { window.changed = undefined; });
  }

  async function changesRefusal() {
    win.setContentSize(1380, 930);
    await load("folder-project,ryoku-dark");
    await click('[aria-label="Side panel"]');
    await until(() => [...document.querySelectorAll(".panel-launcher button")].some(el => el.querySelector("span")?.textContent === "Diff" && !el.disabled));
    await read(() => [...document.querySelectorAll(".panel-launcher button")].find(el => el.querySelector("span")?.textContent === "Diff").click());
    const push = () => read(() => [...document.querySelectorAll(".diff-panel .panel-toolbar button")].find(el => el.textContent.startsWith("Push")).click());
    await until(() => [...document.querySelectorAll(".diff-panel .panel-toolbar button")].some(el => el.textContent === "Push 1"));
    await push();
    await until(() => document.querySelector(".diff-note")?.textContent === "Pushed to origin/main");
    await read(() => { window.pushRefused = "hint: Updates were rejected because the remote contains work that you do not have."; });
    await push();
    await until(() => !!document.querySelector(".diff-refused"));
    assert.equal(await read(() => document.querySelectorAll(".diff-note").length), 1, "the earlier success leaves when a push is refused");
    await click(".diff-refused button");
    await until(() => document.querySelector(".ProseMirror").textContent.includes("Updates were rejected"));
    assert.match(await read(() => document.querySelector(".ProseMirror").textContent), /Git refused the push/, "the chat is asked with Git's own words");
    assert.ok(await read(() => !window.actions.some(a => a.op === "omp-send")), "the request waits in the message box and is not sent");
  }

  async function tableHeaders() {
    win.setContentSize(760, 900);
    await load("table,ryoku-dark");
    await find(".omp-markdown-table th");
    const split = await read(() => [...document.querySelectorAll(".omp-markdown-table th")].filter(th => {
      const range = document.createRange();
      range.selectNodeContents(th);
      return range.getClientRects().length > 1;
    }).map(th => th.textContent));
    assert.deepEqual(split, [], "no table header breaks across lines");
  }

  async function attachmentRemove() {
    win.setContentSize(1380, 930);
    await load("omp,ryoku-dark");
    await read(() => {
      document.querySelector(".ProseMirror").focus();
      document.execCommand("insertText", false, "/");
    });
    await wait(150);
    assert.ok(await read(() => document.querySelector('.composer-tools [aria-label="Send"]')?.disabled), "a lone slash does not arm Send");
    await read(() => document.execCommand("insertText", false, "help"));
    await until(() => document.querySelector('.composer-tools [aria-label="Send"]')?.disabled === false);
    await click('[aria-label="Open keyboard guide in browser at example.org"]');
    await click('[aria-label="Attach browser screenshot to draft"]');
    await until(() => !!document.querySelector(".ProseMirror .composer-inline-image-open"));
    await click('.ProseMirror .composer-inline-image-remove');
    await until(() => !document.querySelector(".ProseMirror .composer-inline-image"));
  }

  // An answer sets its formulas, draws its diagrams and can show what its page code draws.
  async function richAnswer() {
    win.setContentSize(1380, 930);
    await load("rich");
    await until(() => document.querySelectorAll(".omp-formula .katex").length === 2);
    assert.ok(await read(() => !!document.querySelector(".omp-formula[data-display] .katex-display")), "a formula on its own lines is set apart");
    assert.ok(await read(() => document.querySelector(".message-content").innerText.includes("$4 or $5")), "prices stay prices");
    assert.ok(await read(() => getComputedStyle(document.querySelector(".katex")).fontFamily.includes("KaTeX")), "the formula has its own type");
    await until(() => !!document.querySelector(".omp-diagram svg"));
    assert.ok(await read(() => document.querySelector(".omp-diagram svg").textContent.includes("Review")));
    // Mermaid falls back to its own cream boxes when it cannot read a theme colour.
    assert.notEqual(await read(() => getComputedStyle(document.querySelector(".omp-diagram svg .node rect")).fill), "rgb(255, 244, 221)");
    await picture("rich-answer");
    await read(() => document.querySelectorAll(".reading-thread details").forEach(fold => { fold.open = true; }));
    await find(".omp-command-output pre");
    assert.match(await read(() => document.querySelector(".omp-command-output pre").textContent), /expected 2, got 3\n\nTests: 1 failed, 41 passed$/);
    await read(() => { document.querySelector(".message-content").hidden = true; });
    await wait(600);
    await picture("command-output");
    await read(() => { document.querySelector(".message-content").hidden = false; });
    await click(".omp-table-copy");
    await until(() => window.copied === "Plan\tPrice\nSolo\t$5\nTeam\t$20");
    await click(".omp-code-block[data-preview] .omp-code-preview");
    await until(() => document.querySelector(".message-content").innerText.includes("flowchart LR"));
    assert.equal(await read(() => document.querySelectorAll(".omp-code-preview").length), 2, "a diagram and a page can be previewed, other code cannot");
    await read(() => document.querySelectorAll(".omp-code-preview")[1].click());
    await find(".omp-code-page iframe.shown-page");
    await until(() => window.actions.some(action => action.op === "shown-code" && action.html.includes("<button")));
  }

  // A long paste is one chip in the draft and in the sent message, and the model still gets all of it.
  async function sendWhileBusy() {
    win.setContentSize(1380, 930);
    await load("paste");
    await read(() => { window.busyTurn = true; });
    await find(".omp-queue-send");
    await until(() => /Steer this reply/.test(document.querySelector(".omp-composer")?.innerHTML ?? ""));
    await read(() => { document.querySelector(".ProseMirror").focus(); document.execCommand("insertText", false, "use the other file"); });
    await wait(250);
    assert.match(await read(() => document.querySelector(".omp-queue-send button").textContent), /Steer/, "a message sent mid-reply steers it unless the owner chose otherwise");
    await click(".omp-queue-send button");
    await until(() => window.actions.some(a => a.op === "omp-chat-queue" && a.action === "steer" && a.text === "use the other file"));

    // A model picked mid-reply is not refused: it waits, says so, and is applied when the reply ends.
    await click(".omp-model-trigger");
    await find(".omp-popup-option");
    assert.match(await read(() => document.querySelector(".omp-popup").textContent), /takes over when this reply ends/);
    await click(".omp-popup-option");
    await find(".omp-after-reply");
    assert.match(await read(() => document.querySelector(".omp-after-reply").textContent), /^Switches to .+ when this reply ends\./);
    assert.ok(await read(() => !window.actions.some(a => a.op === "omp-chat-model")), "nothing is switched while the reply runs");
    await picture("after-reply");
    await read(() => { window.busyTurn = false; });
    await until(() => window.actions.some(a => a.op === "omp-chat-model"));
    await until(() => !document.querySelector(".omp-after-reply"));

    // A message with a picture cannot go mid-reply. It is held, and Stop takes it back instead of sending it.
    await read(() => { window.busyTurn = true; });
    await find(".omp-queue-send");
    // A queued message can be taken back into the composer to change it.
    await read(() => { window.queuedMessages = [{ text: "then fix the typo", type: "followUp" }]; });
    await click('[aria-label="Edit queued message 1"]');
    await until(() => window.actions.some(a => a.op === "omp-chat-queue" && a.action === "remove" && a.text === "then fix the typo"));
    await until(() => document.querySelector(".ProseMirror").textContent.includes("then fix the typo") && !document.querySelector(".omp-queue-list"));
    await read(() => { const editor = document.querySelector(".ProseMirror"); editor.focus(); document.execCommand("selectAll"); document.execCommand("delete"); });
    await read(() => {
      const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="), c => c.charCodeAt(0));
      const clipboardData = new DataTransfer();
      clipboardData.items.add(new File([png], "shot.png", { type: "image/png" }));
      const editor = document.querySelector(".ProseMirror");
      editor.focus();
      editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
    });
    await find(".ProseMirror .composer-inline-image");
    await until(() => /After reply/.test(document.querySelector(".omp-queue-send button").textContent) && !document.querySelector(".omp-queue-send button").disabled);
    await click(".omp-queue-send button");
    await until(() => /^Sends this message when this reply ends\./.test(document.querySelector(".omp-after-reply")?.textContent ?? ""));
    await click('[aria-label^="Stop "]');
    await until(() => !document.querySelector(".omp-after-reply"));
    await read(() => { window.busyTurn = false; });
    await wait(900);
    assert.ok(await read(() => !window.actions.some(a => a.op === "omp-send")), "a stopped reply does not send the held message");
    assert.ok(await read(() => !!document.querySelector(".ProseMirror .composer-inline-image")), "the held message stays in the composer");
    // Escape in the composer stops a running reply, as in a terminal agent.
    const stops = await read(() => window.actions.filter(a => a.op === "omp-cancel").length);
    await read(() => { window.busyTurn = true; });
    await until(() => { const stop = document.querySelector('[aria-label^="Stop "]'); return !!stop && !stop.disabled; });
    await read(() => document.querySelector(".ProseMirror").focus());
    await key("Escape");
    await until(count => window.actions.filter(a => a.op === "omp-cancel").length === count + 1, stops);
    await read(() => { window.busyTurn = false; });
  }

  // What is sent while a bot answers goes to its queue, from where the engine hands it to the reply. A message with a picture
  // cannot be queued, so it is held in the composer and sent when the reply ends, and Stop takes it back.
  async function botWhileBusy() {
    win.setContentSize(1380, 930);
    await load("speech");
    await find(".composer .ProseMirror");
    // The window learns which bots are answering from the next engine reply, and a typed letter asks for one.
    const turn = async busy => {
      await read(busy => {
        window.botBusy = busy;
        document.querySelector(".composer .ProseMirror").focus();
        document.execCommand("insertText", false, "a");
      }, busy);
      await find(busy ? '[aria-label="Stop response"]' : '.composer [aria-label="Send"]');
    };
    await turn(true);
    // The model for the next reply can be picked while this one runs.
    await click('.composer .omp-model-trigger');
    await find(".omp-popup-option");
    assert.match(await read(() => document.querySelector(".omp-popup").textContent), /takes over when this reply ends/);
    assert.ok(await read(() => ![...document.querySelectorAll(".omp-popup-option")].some(option => option.disabled)), "the bot's model is not locked while it answers");
    await key("Escape");
    await read(() => {
      const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="), c => c.charCodeAt(0));
      const clipboardData = new DataTransfer();
      clipboardData.items.add(new File([png], "shot.png", { type: "image/png" }));
      const editor = document.querySelector(".composer .ProseMirror");
      editor.focus();
      editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
    });
    await find(".composer .composer-inline-image");
    await click('.composer [aria-label="Queue message"]');
    await until(() => /^Sends this message when this reply ends\./.test(document.querySelector(".composer .omp-after-reply")?.textContent ?? ""));
    await picture("bot-held");
    await click('[aria-label="Stop response"]');
    await until(() => !document.querySelector(".composer .omp-after-reply"));
    await turn(false);
    await wait(900);
    assert.ok(await read(() => !window.actions.some(a => a.op === "send")), "a stopped reply does not send the held message");
    assert.ok(await read(() => !!document.querySelector(".composer .composer-inline-image")), "the held message stays in the composer");

    await turn(true);
    await click('.composer [aria-label="Queue message"]');
    await find(".composer .omp-after-reply");
    await read(() => { window.botBusy = false; document.querySelector(".composer .ProseMirror").focus(); document.execCommand("insertText", false, "a"); });
    await until(() => window.actions.some(a => a.op === "send" && a.images?.length === 1));
    await until(() => !document.querySelector(".composer .omp-after-reply"));

    // The first queued message can interrupt the reply instead of waiting for it.
    await read(() => { window.state = { ...window.state, threads: window.state.threads.map(thread => ({ ...thread, queued: [{ id: "q1", text: "and then this" }] })) }; });
    await turn(true);
    await until(() => !!document.querySelector('[aria-label="Stop response"]') && [...document.querySelectorAll(".bot-queue button")].some(button => button.textContent === "Send now"));
    await read(() => [...document.querySelectorAll(".bot-queue button")].find(button => button.textContent === "Send now").click());
    await until(() => window.actions.some(a => a.op === "bot-queue" && a.action === "send"));
    // A queued message can be taken back into the composer to change it.
    await click('.bot-queue [aria-label="Edit queued message"]');
    await until(() => window.actions.some(a => a.op === "bot-queue" && a.action === "remove" && a.id === "q1"));
    await until(() => document.querySelector(".composer .ProseMirror").textContent.includes("and then this"));
    // Escape in the composer stops the reply.
    const stops = await read(() => window.actions.filter(a => a.op === "bot-cancel").length);
    await read(() => document.querySelector(".composer .ProseMirror").focus());
    await key("Escape");
    await until(count => window.actions.filter(a => a.op === "bot-cancel").length === count + 1, stops);

    // The reason for a refused action stays to be read. The next engine answer used to wipe it within a second.
    await read(() => {
      window.state = { ...window.state, threads: window.state.threads.map(thread => ({ ...thread, queued: [{ id: "q2", text: "one more" }] })) };
      window.refuse = "bot-queue";
    });
    await turn(true);
    await click('.bot-queue [aria-label="Remove queued message"]');
    await until(() => document.querySelector(".status-announcement").textContent.includes("The bot has already read this message."));
    const answered = await read(() => window.actions.length);
    await turn(true);
    await until(count => window.actions.length > count, answered);
    await wait(1200);
    assert.ok(await read(() => document.querySelector(".status-announcement").textContent.includes("The bot has already read this message.")),
      "the reason outlives the next engine answer");
    await picture("action-refused");
  }

  // A bot conversation opens its commands after a slash: a pick runs it, and a path stays a message.
  // The chips a bot reply showed while it was written stay once it is saved, and its other links stay links.
  async function botSources() {
    win.setContentSize(1380, 930);
    await load("bot-sources");
    await find(".bot-message .omp-sources .omp-citation");
    assert.match(await read(() => document.querySelector(".bot-message .omp-sources").textContent), /Sources.*example\.org/);
    assert.ok(await read(() => [...document.querySelectorAll(".bot-message .omp-inline-source")].some(link => link.textContent.includes("Screenshot 1"))), "a link the turn did not read stays a link");
    const tips = await read(() => Object.fromEntries([...document.querySelectorAll(".bot-message .omp-inline-source")].map(b => [b.textContent.trim(), b.title])));
    assert.match(tips["DistroWatch 13077"], /Ryoni has not opened this page in this turn/u, "and its tooltip says Ryoni never opened the page");
    assert.doesNotMatch(tips["keyboard guide"], /has not opened/u, "while a page this turn read is known even by its query");
    await click('[aria-label="Open DistroWatch 13077 in browser at distrowatch.com"]');
    assert.equal(await read(() => window.actions.filter(action => action.op === "visual-browser-action").at(-1).url), "https://distrowatch.com/?newsid=13077",
      "clicking a link the turn never read opens the address the reply wrote, query and all");
    await click('[aria-label="Open keyboard guide in browser at example.org"]');
    assert.equal(await read(() => window.actions.filter(action => action.op === "visual-browser-action").at(-1).url), "https://example.org/keyboard?page=2#chapter-3",
      "and the page it did read opens at the same place, fragment included");
    await picture("bot-sources");
  }

  async function botSlash() {
    win.setContentSize(1380, 930);
    await load("speech");
    await find(".composer .ProseMirror");
    const typeIn = text => read(text => { const editor = document.querySelector(".composer .ProseMirror"); editor.focus(); document.execCommand("insertText", false, text); }, text);
    await typeIn("/");
    await until(() => document.querySelectorAll(".omp-command-popup .omp-popup-option").length === 6);
    await wait(300);
    const box = await read(() => { const r = document.querySelector(".omp-command-popup").getBoundingClientRect(), c = document.querySelector(".composer").getBoundingClientRect();
      return { above: r.bottom <= c.top + 1, inside: r.top >= 0 && r.left >= c.left - 1 && r.right <= c.right + 1,
        seen: document.elementFromPoint(r.left + 30, r.top + 12)?.closest(".omp-command-popup") != null }; });
    assert.deepEqual(box, { above: true, inside: true, seen: true }, "the menu sits above the composer, inside its width and on top");
    await picture("bot-commands");
    await typeIn("hot");
    await until(() => document.querySelectorAll(".omp-command-popup .omp-popup-option").length === 1);
    await key("Enter");
    await until(() => /Keyboard shortcuts/.test(document.body.innerText) && !document.querySelector(".omp-command-popup"));
    assert.equal(await read(() => document.querySelector(".composer .ProseMirror").textContent), "", "the command leaves the composer empty");
    assert.ok(await read(() => !window.actions.some(a => a.op === "send")), "a command is not sent to the bot");
    await key("Escape");
    await typeIn("/new");
    await key("Enter");
    await until(() => window.state.threads.filter(thread => thread.botId === "scout").length === 2);
    await until(() => !document.querySelector(".user-bubble"));
    await typeIn("/home/neuro/notes.md");
    await wait(300);
    assert.ok(await read(() => !document.querySelector(".omp-command-popup")), "a path opens no menu");
  }

  async function pickAndSearch() {
    win.setContentSize(1380, 930);
    await load("delete,ryoku-dark");
    await find(".omp-project-chat");
    const open = () => read(() => document.querySelector(".omp-project-chat[aria-current]")?.dataset.chatId);
    const before = await open();
    const pick = (at, how) => read((at, how) => { document.querySelectorAll(".omp-project-chat")[at].dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...how })); }, at, how);
    assert.ok(await read(() => document.querySelectorAll(".omp-project-chat").length) >= 2);
    await pick(0, { ctrlKey: true });
    await pick(1, { ctrlKey: true });
    await find(".omp-picked-bar");
    assert.match(await read(() => document.querySelector(".omp-picked-bar").innerText), /2 selected/);
    assert.equal(await read(() => document.querySelectorAll(".omp-thread-row[data-picked]").length), 2);
    assert.equal(await open(), before, "picking a chat does not open it");
    await read(() => document.querySelector(".omp-project-chat").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    await until(() => !document.querySelector(".omp-picked-bar"));
    await pick(0, { ctrlKey: true });
    await pick(1, { shiftKey: true });
    await until(() => document.querySelectorAll(".omp-thread-row[data-picked]").length === 2);
    await picture("picked-chats");
    await read(() => [...document.querySelectorAll(".omp-picked-bar button")].find(button => button.textContent.endsWith("…")).click());
    await find('.overlay-footer [data-variant="destructive"]');
    assert.ok(await read(() => !document.querySelector(".omp-picked-bar")), "the bar goes once the picked chats are handed on");
    await press("Escape");
    await until(() => !document.querySelector('.overlay-footer [data-variant="destructive"]'));
    assert.ok(await read(() => !window.actions.some(a => a.op === "omp-chat-delete")), "closing the question deletes nothing");

    await key("k", true);
    await fill(".command-palette input", "falcon");
    await until(() => [...document.querySelectorAll(".command-palette h3")].some(h => h.textContent === "Messages"));
    assert.match(await read(() => document.querySelector("#command-results").innerText), /rotate the falcon key before Friday/);
    assert.match(await read(() => document.querySelector(".command-note").textContent), /Older chats were not searched/);
    await picture("message-search");
    assert.equal(await read(() => window.actions.find(a => a.op === "omp-chat-search")?.query), "falcon");
    await read(() => [...document.querySelectorAll("#command-results [role=option]")].find(row => row.textContent.includes("falcon key")).click());
    await until(() => window.actions.some(a => a.op === "omp-prompt-history" && a.prompt === "a".repeat(32)));
  }

  async function pasteChip() {
    win.setContentSize(1380, 930);
    await load("paste");
    const log = await read(() => window.sampleLog);
    const paste = text => read(text => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", text);
      document.querySelector(".ProseMirror").dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
    }, text);
    assert.equal(await read(() => document.querySelectorAll(".user-bubble .sent-paste").length), 1);
    assert.ok(await read(() => !document.querySelector(".reading-thread").innerText.includes("trace line 30")), "a sent paste stays folded");
    assert.ok(await read(() => { const fold = document.querySelector(".prompt-fold"); return fold.scrollHeight > fold.clientHeight + 40; }), "a long request shows only its start");
    await picture("paste-sent");
    await click(".prompt-fold-toggle");
    assert.ok(await read(() => { const fold = document.querySelector(".prompt-fold"); return fold.scrollHeight <= fold.clientHeight + 1; }), "Show more opens the whole request");
    await click(".user-bubble .sent-paste");
    await find(".pasted-text-full");
    assert.equal(await read(() => document.querySelector(".pasted-text-full").textContent), log);
    await click('.overlay-heading [aria-label="Close"]');
    await until(() => !document.querySelector(".pasted-text-full"));
    await wait(200);

    await read(() => { document.querySelector(".ProseMirror").focus(); document.execCommand("insertText", false, "Look at this: "); });
    await wait(200);
    await paste(log + "\n");
    await find(".ProseMirror .composer-inline-paste");
    assert.ok(await read(() => !document.querySelector(".ProseMirror").innerText.includes("trace line 30")), "a long paste is one chip in the draft");
    await until(() => window.actions.some(action => action.op === "omp-chat-draft" && action.text.startsWith("Look at this: <pasted-text>\ntrace line 1\n") && action.text.endsWith("trace line 40\n</pasted-text>")));
    await paste("a short paste");
    await until(() => document.querySelector(".ProseMirror").textContent.includes("a short paste"));
    assert.equal(await read(() => document.querySelectorAll(".ProseMirror .composer-inline-paste").length), 1, "a short paste stays text");
    await picture("paste-draft");
    await click(".ProseMirror .composer-inline-paste .composer-inline-image-open");
    await find(".pasted-text-full");
    await picture("paste-open");
    await read(() => [...document.querySelectorAll(".overlay-footer button")].find(button => button.textContent === "Edit as text").click());
    await until(() => !document.querySelector(".ProseMirror .composer-inline-paste") && document.querySelector(".ProseMirror").innerText.includes("trace line 30"));
    await read(() => { document.querySelector(".ProseMirror").focus(); document.execCommand("selectAll"); document.execCommand("delete"); });
    await paste(log);
    await find(".ProseMirror .composer-inline-paste");
    await click('.ProseMirror .composer-inline-paste [aria-label="Remove this paste"]');
    await until(() => !document.querySelector(".ProseMirror .composer-inline-paste"));
    await paste(log);
    await find(".ProseMirror .composer-inline-paste");
    await click('.composer-tools [aria-label="Send"]');
    await until(log => window.actions.some(action => action.op === "omp-send" && action.text === "<pasted-text>\n" + log + "\n</pasted-text>"), log);
  }

  async function resendAndRetry() {
    win.setContentSize(1380, 930);
    await load("omp,ryoku-dark");
    await click('[aria-label="Try again"]');
    await until(() => window.actions.some(a => a.op === "omp-send"));
    const retry = await read(() => ({ nav: window.actions.find(a => a.op === "omp-chat-action"), send: window.actions.find(a => a.op === "omp-send") }));
    assert.deepEqual([retry.nav.action, retry.nav.value], ["navigate", "question"], "Try again rewinds to the question the reply answered");
    assert.equal(retry.send.text, "Could you check the focus order in the new menu? Show me how to fix it.", "and asks it again word for word");
    assert.equal(await read(() => document.querySelector(".omp-session-title")?.innerText.split("\n")[0]), "Keyboard navigation", "the chat keeps its title while it runs again");
    await wait(1500);
    assert.equal(await read(() => document.querySelector(".ProseMirror")?.textContent), "", "the resent question does not come back into the composer");
    await load("omp,ryoku-dark");
    await read(() => {
      document.querySelector(".ProseMirror").focus();
      document.execCommand("insertText", false, "Keep this draft");
    });
    await wait(500);
    await read(() => [...document.querySelectorAll('[aria-label="Edit and resend"]')].at(-1).click());
    await until(() => document.querySelector(".ProseMirror")?.textContent.startsWith("What about this case?"));
    await wait(1500);
    assert.ok(await read(() => document.querySelector(".ProseMirror")?.textContent.includes("Keep this draft")), "the owner's draft stays below the question");
    const rows = () => read(() => document.querySelectorAll('[aria-label="Edit and resend"]').length);
    const whole = await rows();
    assert.ok(await read(() => !window.actions.some(a => a.op === "omp-chat-action")), "the conversation stays whole while the question is changed");
    await picture("edit-and-resend");
    await read(() => [...document.querySelectorAll(".omp-status button")].find(b => b.textContent === "Cancel").click());
    await until(() => document.querySelector(".ProseMirror")?.textContent === "Keep this draft");
    assert.equal(await rows(), whole, "Cancel leaves every message and gives the draft back");
    await read(() => [...document.querySelectorAll('[aria-label="Edit and resend"]')].at(-1).click());
    await until(() => document.querySelector(".ProseMirror")?.textContent.startsWith("What about this case?"));
    assert.equal(await read(() => document.querySelector(".omp-session-title")?.innerText.split("\n")[0]), "Keyboard navigation", "and after Edit and resend");
    assert.ok(await read(() => !window.actions.some(a => a.op === "omp-send")), "nothing is sent until the owner sends it");
    await click('.composer-tools button[type=submit]');
    await until(() => window.actions.some(a => a.op === "omp-send"));
    const sent = await read(() => window.actions.filter(a => a.op === "omp-chat-action" || a.op === "omp-send").map(a => [a.op, a.action, a.value]));
    assert.deepEqual(sent.map(([op, action, value]) => op === "omp-send" ? op : [action, value]), [["navigate", "follow"], "omp-send"], "sending takes the chat back to that question first");
    // The menu gives the focus back to its button after the rename box is open.
    await load("omp,ryoku-dark");
    await read(() => document.querySelector(".chat-title").focus());
    web.sendInputEvent({ type: "keyDown", keyCode: "Enter" });
    web.sendInputEvent({ type: "keyUp", keyCode: "Enter" });
    await find('.omp-thread-menu [role="menuitem"]');
    await click('.omp-thread-menu [role="menuitem"]');
    await find(".omp-rename input");
    await wait(600);
    assert.deepEqual(await read(() => [document.activeElement?.getAttribute("aria-label"), getSelection().toString()]), ["Conversation name", "Keyboard navigation"],
      "the name is selected, ready to be typed over");
    // Renaming to the placeholder text is a real name, not the engine's untitled session.
    await load("omp,ryoku-dark");
    await read(() => {
      document.querySelector(".ProseMirror").focus();
      document.execCommand("insertText", false, "/rename New conversation");
    });
    await until(() => !!document.querySelector('.composer-tools button[type=submit]:enabled'));
    await click('.composer-tools button[type=submit]');
    await until(() => window.actions.some(a => a.op === "omp-chat-action" && a.action === "rename"));
    await wait(300);
    assert.equal(await read(() => document.querySelector(".omp-session-title")?.innerText.split("\n")[0]), "New conversation", "a rename to New conversation shows the new name");
  }

  async function opensAtTheEnd() {
    win.setContentSize(1380, 930);
    await load("tall,ryoku-dark");
    await until(() => document.querySelector('[data-chat-id="next-chat"]'));
    for (let turn = 0; turn < 6; turn++) for (const id of ["next-chat", "sample-chat"]) {
      await click('[data-chat-id="' + id + '"]');
      await wait(700);
      const left = await read(() => { const pane = document.querySelector(".conversation-scroll"); return [pane.scrollHeight - pane.clientHeight, pane.scrollHeight - pane.clientHeight - pane.scrollTop]; });
      assert.ok(left[0] > 1000 && left[1] < 44, "a chat opens at its last message, not at " + left);
    }
    // A chat never opened in this window, while its engine takes its time.
    await load("tall,ryoku-dark");
    await until(() => document.querySelector('[data-chat-id="next-chat"]'));
    await read(() => { window.slowOpen = new Promise(done => { window.openNow = done; }); });
    await click('[data-chat-id="next-chat"]');
    await wait(400);
    assert.deepEqual(await read(() => [document.querySelector(".empty-chat")?.innerText.trim(), document.querySelectorAll(".empty-chat-starters").length]), ["Opening this chat…", 0],
      "a chat on its way is not called empty");
    await read(() => window.openNow());
    await until(() => !document.querySelector(".empty-chat") && document.querySelector(".reading-thread .user-bubble"));
  }

  async function failedTurn() {
    win.setContentSize(1380, 930);
    await load("omp,ryoku-dark");
    await read(() => { window.failed = "Ryoni reached its usage limit. Try again later."; });
    await until(() => document.querySelector(".omp-status")?.innerText.includes("Retry"));
    await picture("failed-turn");
    await click(".omp-status button");
    await until(() => window.actions.some(a => a.op === "omp-send"));
  }

  async function stoppedNote() {
    win.setContentSize(1440, 900);
    await load("approval");
    await find(".omp-dialog");
    const height = await read(() => document.querySelector(".omp-composer").getBoundingClientRect().height);
    await click('[aria-label^="Stop "]');
    await until(() => document.querySelector(".omp-stopped-turn")?.innerText.startsWith("Stopped"));
    assert.equal(await read(() => document.querySelector(".omp-stopped-turn button")?.innerText), "Continue");
    assert.equal(await read(() => document.querySelector(".omp-stopped-turn button")?.dataset.variant), "outline", "Send stays the one solid button");
    assert.equal(await read(() => document.querySelector(".omp-status-note")?.innerText ?? "none"), "none", "a plain stop adds nothing to the composer");
    assert.equal(await read(() => document.querySelector(".omp-composer").getBoundingClientRect().height), height, "the composer does not change height");
    await until(() => !!document.querySelector('.composer-tools [aria-label="Send"]') || !!document.querySelector(".ProseMirror"));
    await read(() => {
      document.querySelector(".ProseMirror").focus();
      document.execCommand("insertText", false, "Try again");
    });
    await until(() => [...document.querySelectorAll(".composer-tools button")].some(b => b.getAttribute("aria-label") === "Send" && !b.disabled));
    await read(() => [...document.querySelectorAll(".composer-tools button")].find(b => b.getAttribute("aria-label") === "Send").click());
    await until(() => window.actions.some(a => a.op === "omp-send"));
    assert.equal(await read(() => document.querySelector(".omp-status-note")?.innerText ?? "none"), "none", "the stopped note goes when the next send starts");
    assert.equal(await read(() => !!document.querySelector(".omp-stopped-turn")), false, "the Stopped row goes when the next send starts");
    await load("approval");
    await find(".omp-dialog");
    await read(() => { window.stoppedDraft = "Also check the footer"; });
    await click('[aria-label^="Stop "]');
    await until(() => document.querySelector(".omp-status-note")?.innerText === "Pending messages returned to the composer.");
    await click(".omp-stopped-turn button");
    await until(() => window.actions.some(a => a.op === "omp-send" && a.text === "Continue"));
    await until(() => !document.querySelector(".omp-status-note"));
    // A chat opened later has only the saved reply to go by.
    await load("omp,ryoku-dark");
    await find(".reading-thread");
    assert.equal(await read(() => !!document.querySelector(".omp-stopped-turn")), false, "a finished reply has no mark");
    await read(() => { window.finished = { id: "cut", role: "bot", text: "One two", at: Date.now(), stopped: true }; });
    await until(() => document.querySelector(".omp-stopped-turn")?.innerText.startsWith("Stopped"));
    await picture("stopped-saved");
    await read(() => { window.failed = "Ryoni restarted before this turn was finished."; });
    await until(() => document.querySelector(".omp-status")?.innerText.includes("Retry"));
    assert.equal(await read(() => !!document.querySelector(".omp-stopped-turn")), false, "a failed turn offers Retry alone");
    await read(() => { window.failed = undefined; });
    await click(".omp-stopped-turn button");
    await until(() => window.actions.some(a => a.op === "omp-send" && a.text === "Continue"));
  }

  async function composerIdentity() {
    win.setContentSize(1440, 900);
    await load("first-send,ryoku-dark");
    await find(".new-chat-intro");
    await read(() => {
      document.querySelector(".ProseMirror").focus();
      document.execCommand("insertText", false, "Rename the shortlist file");
    });
    assert.equal(await read(() => !!document.querySelector(".omp-thread-draft")), false, "one keystroke is not a kept draft");
    await until(() => [...document.querySelectorAll(".composer-tools button")].some(b => b.getAttribute("aria-label") === "Send"));
    const names = await read(() => [...document.querySelectorAll(".composer-tools button")].map(b => b.getAttribute("aria-label")).filter(Boolean));
    assert.ok(names.includes("Send"), `the send control is named Send, it has ${names.join(", ")}`);
    await read(() => [...document.querySelectorAll(".composer-tools button")].find(b => b.getAttribute("aria-label") === "Send").click());
    await until(() => !document.querySelector(".new-chat-intro"));
    assert.match(await read(() => document.querySelector(".reading-thread .user-bubble").innerText), /Rename the shortlist file/,
      "the message is on screen before the engine answers");
    assert.match(await read(() => document.querySelector(".live-turn-status").innerText), /Working/, "with the working line under it");
    await picture("first-send");
    await until(() => window.created && !!document.querySelector(".ProseMirror"));
    await until(() => localStorage.getItem("ryoni.first-message-sent") === "1");
  }

  async function draftLabel() {
    win.setContentSize(1440, 900);
    await load("omp,ryoku-dark");
    await find(".omp-thread-row[data-current]");
    await read(() => {
      document.querySelector(".ProseMirror").focus();
      document.execCommand("insertText", false, "Wait on it");
    });
    await until(() => window.ryoni.desktopRecovery("draft.omp-sample-chat") === "Wait on it" || window.state.ompDrafts?.["sample-chat"] === "Wait on it");
    assert.equal(await read(() => !!document.querySelector(".omp-thread-draft")), false, "text still being typed is not a kept draft");
    await until(() => !!document.querySelector(".omp-thread-draft"));
    assert.equal(await read(() => !!document.querySelector(".omp-thread-row[data-current] .omp-thread-draft")), true, "and shows it once the text is kept");
    await picture("draft-kept");
  }

  // A greyed-out Run now says who is holding it, and gives the way out.
  async function pausedRun() {
    await load("paused-run,ryoku-dark");
    await click(".message-task .text-link");
    await find(".task-detail");
    const drawer = await read(() => ({ text: document.querySelector(".overlay-footer").innerText,
      buttons: [...document.querySelectorAll(".overlay-footer button")].map(b => ({ t: b.textContent.trim(), d: b.disabled })) }));
    assert.match(drawer.text, /Scout is paused\. Resume it to run this now\./, "the drawer says why Run now is off");
    assert.equal(drawer.buttons.find(b => b.t === "Run now").d, true);
    assert.ok(drawer.buttons.some(b => b.t === "Resume"), "and offers the way on");
    // The drawer's actions keep off the window's edge.
    const inset = await read(() => { const last = [...document.querySelectorAll(".overlay-footer button")].at(-1).getBoundingClientRect();
      const sheet = document.querySelector(".overlay-content[data-side]").getBoundingClientRect();
      return { right: sheet.right - last.right, bottom: sheet.bottom - last.bottom }; });
    assert.ok(inset.right >= 20 && inset.bottom >= 16, "the drawer footer is off the edge: " + JSON.stringify(inset));
    await picture("task-run-paused");
    await click('.overlay-heading [aria-label="Close"]');
    await until(() => !document.querySelector(".task-detail"));
    // The automation editor can prove a routine without leaving the chat, under the same rule.
    await click('.message-task [aria-label^="Schedule"]');
    await find("#routine-editor");
    const editor = await read(() => ({ text: document.querySelector(".overlay-footer").innerText,
      buttons: [...document.querySelectorAll(".overlay-footer button")].map(b => ({ t: b.textContent.trim(), d: b.disabled })) }));
    assert.match(editor.text, /Scout is paused\. Resume it to run this now\./);
    assert.equal(editor.buttons.find(b => b.t === "Run now").d, true, "Run now is there, held like the task one");
    await picture("automation-run-paused");
    await read(() => [...document.querySelectorAll(".overlay-footer button")].find(b => b.textContent.trim() === "Resume").click());
    await until(() => window.state.bots.find(b => b.id === "scout")?.paused === undefined);
    assert.equal(await read(() => [...document.querySelectorAll(".overlay-footer button")].find(b => b.textContent.trim() === "Run now").disabled), false,
      "resuming puts Run now back");
    assert.equal(await read(() => !!document.querySelector(".routine-run-note")), false, "and the reason leaves with it");
    // Run now starts the saved routine, so a form that differs from it holds the button.
    const runNow = () => read(() => [...document.querySelectorAll(".overlay-footer button")].find(b => b.textContent.trim() === "Run now").disabled);
    const named = await read(() => document.querySelector("#routine-editor input[required]").value);
    await fill("#routine-editor input[required]", named + " changed");
    assert.equal(await runNow(), true, "unsaved changes turn Run now off");
    assert.match(await read(() => document.querySelector(".overlay-footer").innerText), /Save to run these changes/);
    await fill("#routine-editor input[required]", named);
    assert.equal(await runNow(), false, "putting the form back turns it on again");
    await read(() => [...document.querySelectorAll(".overlay-footer button")].find(b => b.textContent.trim() === "Run now").click());
    await until(() => window.actions.some(a => a.op === "automation-run" && a.id === "nightly"));
    await picture("automation-run");
    await click('.overlay-heading [aria-label="Close"]');
    await until(() => !document.querySelector("#routine-editor"));
    await click(".message-task .text-link");
    await find(".task-detail");
    assert.equal(await read(() => !!document.querySelector(".task-run-note")), false, "the task drawer follows the same bot");
    assert.equal(await read(() => [...document.querySelectorAll(".overlay-footer button")].find(b => b.textContent.trim() === "Run now").disabled), false);
    await picture("task-run-ready");
  }

  // An open animation plays once. Typing in the sheet and opening a list do not replay it, and nothing is still
  // running 1.5s later (getComputedStyle keeps naming a finished animation, which is not the same as running one).
  async function openPlaysOnce() {
    win.setContentSize(1260, 840);
    await load("calendar,ryoku-dark");
    await click('.activity-rail [aria-label="Schedule"]');
    await read(() => { window.__starts = []; document.addEventListener("animationstart", e => window.__starts.push(e.animationName + ":" + e.target.className), true); });
    await click(".calendar-toolbar-actions > button:last-child");
    await find("#routine-editor");
    await wait(1500);
    await fill("#routine-editor input[maxlength='100']", "Morning review");
    await fill("#routine-editor textarea", "List the next three priorities.");
    await click('#routine-editor [aria-label="Repeat"]');
    await wait(300);
    await key("Escape");
    await wait(1500);
    const seen = await read(() => ({ starts: window.__starts.filter(name => !name.startsWith("ryoni-reveal")), running: document.getAnimations().filter(a => a.playState === "running").map(a => a.animationName) }));
    assert.deepEqual(seen.starts.map(name => name.split(":")[0]).sort(), ["appear", "routine-sheet-in"], "each open animation starts once: " + JSON.stringify(seen));
    assert.deepEqual(seen.running, [], "nothing is still animating: " + JSON.stringify(seen));
  }

  // A drop-down list is a solid surface above the form, from its first frame.
  async function solidMenu() {
    win.setContentSize(1260, 840);
    for (const name of ["ryoku-dark", "wallpaper-light"]) {
      await load("calendar," + name);
      await click('.activity-rail [aria-label="Schedule"]');
      await click(".calendar-toolbar-actions > button:last-child");
      await find("#routine-editor");
      await click('#routine-editor [aria-label="Repeat"]');
      await find(".choice-select-popup");
      const popup = await read(() => { const el = document.querySelector(".choice-select-popup"); const style = getComputedStyle(el);
        return { opacity: style.opacity, fade: style.transitionProperty, fill: style.backgroundColor, behind: document.elementFromPoint(el.getBoundingClientRect().left + 8, el.getBoundingClientRect().top + 8)?.closest(".choice-select-popup") !== null }; });
      assert.equal(popup.opacity, "1", name + " the list is opaque " + JSON.stringify(popup));
      assert.ok(!popup.fade.includes("opacity"), name + " it does not fade in over the form: " + popup.fade);
      assert.ok(!/rgba\(.*, 0(\.\d+)?\)$/.test(popup.fill) && popup.fill !== "rgba(0, 0, 0, 0)", name + " the fill is solid " + popup.fill);
      assert.equal(popup.behind, true, name + " the list is on top");
      await key("Escape");
    }
  }

  // A weekly routine is named once in the month, and a paused one is a quiet chip with a pause mark.
  async function calendarChips() {
    win.setContentSize(1260, 840);
    await load("calendar,ryoku-dark");
    await click('.activity-rail [aria-label="Schedule"]');
    await find(".calendar-event");
    const seen = await read(() => {
      const chips = [...document.querySelectorAll(".calendar-days .calendar-event")];
      const shown = chip => getComputedStyle(chip.querySelector(".calendar-event-title")).display !== "none";
      const guide = chips.filter(chip => chip.title.startsWith("Rewrite the setup guide"));
      const disk = chips.filter(chip => chip.title.startsWith("Check disk space"));
      return { guide: guide.length, named: guide.filter(shown).length, shortTime: guide.filter(chip => !shown(chip)).every(chip => getComputedStyle(chip.querySelector(".calendar-event-time")).display !== "none"),
        titles: guide.every(chip => chip.title.includes("Rewrite the setup guide for the new installer")),
        disk: disk.length, diskPaused: disk.every(chip => chip.dataset.paused === "true" && !!chip.querySelector(".calendar-event-pause")),
        diskLive: chips.filter(chip => !chip.dataset.paused).every(chip => !chip.querySelector(".calendar-event-pause")) };
    });
    assert.ok(seen.guide >= 4, "a weekly routine shows on each Friday of the month: " + JSON.stringify(seen));
    assert.equal(seen.named, 1, "and is named once: " + JSON.stringify(seen));
    assert.equal(seen.shortTime, true, "the rest show their time");
    assert.equal(seen.titles, true, "with the full name in the title");
    assert.ok(seen.disk >= 4 && seen.diskPaused && seen.diskLive, "a paused routine is marked paused and a live one is not: " + JSON.stringify(seen));
    await picture("calendar-chips");
  }

  // A scheduled run says it came from the schedule, in the thread where it landed.
  async function scheduleMarker() {
    await load("schedule-mark,ryoku-dark");
    const marks = await read(() => [...document.querySelectorAll(".message-meta small")].map(el => el.textContent).filter(text => /schedule|Run now/.test(text)));
    // Run now carries the routine's name too, but it did not come from the schedule
    assert.deepEqual(marks, ["From schedule: Check nightly builds", "Run now: Check nightly builds"], "the routine is named, not just flagged");
    assert.equal(await read(() => document.querySelectorAll(".bot-message").length), 3);
    await picture("schedule-marker");
  }

  // Opening the last Prowl card in Worked for shows all of it in the real scroller.
  // No scrollIntoView first: following the bottom alone has to bring the card's end into view.
  async function workedProwl() {
    win.setContentSize(900, 520);
    await load("worked-prowl,ryoku-dark");
    await click(".reading-thread .turn-fold > summary");
    await click(".omp-prowl-line");
    await wait(400);
    const seen = await read(() => {
      const card = document.querySelector(".omp-prowl-row"), view = document.querySelector(".conversation-scroll").getBoundingClientRect();
      const box = card.getBoundingClientRect();
      return { open: card.querySelector("details").open, references: card.querySelectorAll(".omp-prowl-result li").length,
        height: Math.round(box.height), top: Math.round(box.top - view.top), below: Math.round(box.bottom - view.bottom) };
    });
    assert.equal(seen.open, true, "the Prowl card opens");
    assert.equal(seen.references, 8);
    assert.ok(seen.height > 8 * 20, "the opened card holds its references: " + JSON.stringify(seen));
    assert.ok(seen.below <= 1, "the scroller shows the card's bottom edge: " + JSON.stringify(seen));
    await picture("worked-prowl");
  }

  // An action in an answer either works or says why not, in the answer itself.
  async function actionChip() {
    await load("action-chip,ryoku-dark");
    await find(".answer-action");
    assert.equal(await read(() => document.querySelector(".answer-action").textContent), "Open Style");
    await click(".answer-action");
    assert.match(await read(() => document.querySelector(".answer-action").textContent), /Opening Style/, "the chip answers the click at once");
    assert.equal(await read(() => document.querySelector(".answer-action").disabled), true, "and will not take the click twice");
    await until(() => [...document.querySelectorAll("[role=status]")].some(el => el.textContent.includes("did not open")));
    assert.equal(await read(() => document.querySelector(".answer-action").textContent), "Open Style", "the label stays, and the button can be tried again");
    assert.equal(await read(() => !!document.querySelector(".answer-action-note")), false, "no sentence is pushed into the paragraph");
    const note = await read(() => [...document.querySelectorAll("[role=status]")].map(el => el.textContent).join(" "));
    assert.match(note, /Ryoku did not open Style\./, "the failure is said in plain words");
    assert.match(note, /then try again/, "with one next step");
    assert.doesNotMatch(note, /unavailable here|Error|ENOENT/, "and no raw engine text");
    await picture("action-chip-failed");
    // A desktop that answers nothing leaves the chip off, with the reason on it.
    await load("action-chip-idle,ryoku-dark");
    await until(() => document.querySelector(".answer-action")?.getAttribute("aria-disabled") === "true");
    await click(".answer-action");
    await until(() => [...document.querySelectorAll("[role=status]")].some(el => el.textContent.includes("Open a Ryoku desktop session")));
    // A machine that is not running Ryoku says so instead of dropping the button out of the answer.
    await load("action-chip-off,ryoku-dark");
    await until(() => !!document.querySelector(".answer-action-note"));
    assert.equal(await read(() => !!document.querySelector(".answer-action")), false, "no button that cannot work");
    assert.match(await read(() => document.querySelector(".answer-action-note").innerText), /not running Ryoku/);
    assert.equal(await read(() => document.querySelector(".answer-action-note").getAttribute("role")), "note");
    await picture("action-chip-no-desktop");
  }

  async function interruptedGoal() {
    await load("failed-goal,ryoku-dark");
    await find(".chat-task .run-failure");
    const card = await read(() => document.querySelector(".chat-task").innerText);
    assert.match(card, /Run failed/);
    assert.match(card, /invalid tool request/);
    assert.doesNotMatch(card, /channel|Needs you/);
    assert.ok(await read(() => !document.querySelector('[aria-label="Answer bot"]')));
    await find(".github-watch button");
    assert.match(await read(() => document.querySelector(".github-watch").innerText), /Watch is off/);
    await picture("interrupted-goal");
    await click(".github-watch button");
    await find('.connector-form input[name="minutes"]');
    assert.equal(await read(() => document.querySelector('.connector-form input[name="target"]').value), "acme/widgets");
    assert.equal(await read(() => document.querySelectorAll('.connector-form input:checked').length), 2);
    assert.equal(await read(() => document.querySelector('.connector-form input[name="minutes"]').value), "10");
    await picture("review-watch");
    await click(".connector-form-actions button:first-child");
    await until(() => !document.querySelector(".connector-form"));
    assert.ok(await read(() => !window.actions.some(a => a.op === "bot-connector-connect" || a.op === "automation-save")));
    await click(".github-watch button");
    await fill('.connector-form input[name="minutes"]', "12");
    await click('.connector-form button[type="submit"]');
    await until(() => document.querySelector(".github-watch")?.innerText.includes("Watching · Every 12 min"));
    assert.deepEqual(await read(() => window.actions.filter(a => a.op === "bot-connector-connect").map(a => [a.botId, a.config.target, a.config.watchMinutes])),
      [["scout", "acme/widgets", 12]]);
    await click(".chat-task .run-failure summary");
    assert.match(await read(() => document.querySelector(".chat-task").innerText), /channel/);
    // 986261e took the review strip out of the bot row; the row points at the task instead.
    assert.ok(await read(() => [...document.querySelectorAll(".bot-sidebar-card")].some(el => /needs you[\s\S]*Check the open issues/.test(el.innerText))),
      "the bot row points at the task that stopped");
    await click('.chat-task-question .chat-task-controls button:nth-of-type(2)');
    await find('[aria-label="Answer bot"]');
    await click('[aria-label="Return to chat"]');
    await click(".chat-task-question .chat-task-controls button");
    await until(() => document.querySelector(".chat-task")?.innerText.includes("Working"));
    assert.equal(await read(() => document.querySelector(".ProseMirror").textContent), "Keep this thought");
    assert.deepEqual(await read(() => window.actions.filter(a => a.op.startsWith("task-")).map(a => [a.op, a.taskId])), [["task-resume", "failed-task"]]);
    await load("failed-goal,wallpaper-light");
    await click('.activity-rail [aria-label^="Inbox"]');
    await find(".inbox-row");
    const inbox = await read(() => document.querySelector(".inbox").innerText);
    assert.match(inbox, /Needs attention/i);
    assert.doesNotMatch(inbox, /Waiting for your answer|channel/i);
    await click(".inbox-actions button:last-of-type");
    await until(() => window.actions.some(a => a.op === "task-resume" && a.taskId === "failed-task"));
    await load("failed-goal,ryoku-light");
    await click(".chat-task-question .chat-task-controls button:last-child");
    await find('[role="tab"][aria-selected="true"]');
    assert.equal(await read(() => document.querySelector('[role="dialog"] [role="tab"][aria-selected="true"]')?.textContent), "Model");
    await load("failed-goal,wallpaper-dark");
    await click(".chat-task-summary");
    await find(".task-room .run-failure");
    await click('[aria-label="Open the whole conversation"]');
    await find(".message-event .run-failure");
    assert.doesNotMatch(await read(() => document.querySelector(".reading-thread").innerText), /Private orchestration prompt|channel/);
    await load("watch-report,ryoku-light");
    await find('[aria-label="Open Menu screenshot in browser at github.com"]');
    assert.ok(await read(() => !document.querySelector('.reading-thread img[src^="https://github.com"]')), "attachments load only when opened");
    assert.doesNotMatch(await read(() => document.querySelector(".reading-thread").innerText), /Untrusted event payload/);
    assert.doesNotMatch(await read(() => document.querySelector(".bot-sidebar-copy").innerText), /https:|\]\(/);
    await picture("watch-report");
    await click('[aria-label="Open Menu screenshot in browser at github.com"]');
    await find(".visual-owner");
    assert.ok(await read(() => window.actions.some(a => a.op === "visual-browser-action" && a.scope === "bot-bot-thread" &&
      a.action === "new" && a.url === "https://github.com/user-attachments/assets/da7f4b34-da9c-4b14-9805-b807a34684af")));
  }

  async function nativeGoal() {
    await load("omp");
    await read(() => {
      document.querySelector(".ProseMirror").focus();
      document.execCommand("insertText", false, "A draft for later");
    });
    await until(() => window.ryoni.desktopRecovery("draft.omp-sample-chat") === "A draft for later" || window.state.ompDrafts?.["sample-chat"] === "A draft for later");
    await click('[aria-label="New goal"]');
    await find('[aria-label="Goal objective"]');
    assert.equal(await read(() => document.querySelector(".ProseMirror").textContent), "", "opening a goal must not copy a chat draft");
    await read(() => {
      document.querySelector(".ProseMirror").focus();
      document.execCommand("insertText", false, "Review keyboard focus");
    });
    await chooseBot();
    await picture("native-goal");
    await click('[aria-label="Set goal"]');
    await find('.chat-task [aria-label="Reply to Scout"]');
    assert.ok(await read(() => !document.querySelector('[aria-label="Answer bot"]')), "a question cannot interrupt an existing draft");
    await click('.chat-task [aria-label="Reply to Scout"]');
    await find('[aria-label="Answer bot"]');
    const goal = await read(() => window.actions.find(a => a.op === "omp-chat-goal"));
    assert.equal(goal.action, "create");
    assert.equal(goal.chatId, "sample-chat");
    assert.equal(goal.objective, "Review keyboard focus");
    assert.equal(await read(() => document.querySelector(".ProseMirror").textContent), "A draft for later");
    await fill('[aria-label="Answer bot"]', "The menu");
    await picture("bot-question");
    await click('[aria-label="Send answer"]');
    await click(".chat-task-peek");
    await find(".chat-task-report");
    await picture("bot-report");
    assert.equal(await read(() => document.querySelector(".ProseMirror").textContent), "A draft for later");
    assert.equal(await read(() => window.actions.find(a => a.op === "task-answer").text), "The menu");
    assert.ok(await read(() => !window.actions.some(a => ["send", "omp-send"].includes(a.op))));
    await load("chats");
    assert.ok(await read(() => !document.querySelector('.activity-rail [aria-label="Tasks"], .activity-rail [aria-label="Goals"]')));
    await click(".bot-quick-actions button:last-child");
    await until(() => document.activeElement?.getAttribute("aria-label") === "Goal objective");
    await fill('[aria-label="Goal objective"]', "Test the menu");
    await click('[aria-label="Choose project folder"]');
    await picture("bot-goal");
    await click('.task-composer [type=submit]');
    await find(".chat-task-question");
    if (await read(() => !!document.querySelector('.chat-task [aria-label="Reply to Scout"]'))) await click('.chat-task [aria-label="Reply to Scout"]');
    await find('[aria-label="Answer bot"]');
    const fromBot = await read(() => window.actions.find(a => a.op === "task-create"));
    assert.equal(fromBot.botId, "scout");
    assert.equal(fromBot.project, "/workspace/garden");
    assert.equal(fromBot.sourceChat, "ryoni://bot/scout/bot-thread");
    await load("bot-project");
    await read(() => {
      document.querySelector(".ProseMirror").focus();
      document.execCommand("insertText", false, "/goal Inspect the project menu");
    });
    await click('.composer-tools [aria-label="Start goal"]');
    await find(".chat-task-question");
    const command = await read(() => window.actions.find(a => a.op === "task-create"));
    assert.equal(command.botId, "scout");
    assert.equal(command.project, "/workspace/garden");
    assert.equal(command.sourceChat, "ryoni://bot/scout/bot-thread");
    assert.equal(command.text, "Inspect the project menu");
    assert.ok(await read(() => !window.actions.some(a => ["send", "omp-send"].includes(a.op))));
    await load("chats");
    await click(".bot-quick-actions button:first-child");
    await click('.bot-starters [aria-label="Code reviewer"]');
    await click('.bot-folder button');
    await fill('[name="first"]', "Compare the two reports.");
    await click(".bot-start-now input");
    await click('button[form="new-worker-form"]');
    await find('[aria-label="Answer bot"]');
    const hire = await read(() => ({ bot: window.state.bots.at(-1), task: window.actions.find(a => a.op === "task-create") }));
    assert.equal(hire.bot.permission, "full");
    assert.equal(hire.bot.project, "/workspace/garden");
    assert.equal(hire.task.botId, hire.bot.id);
    assert.equal(hire.task.text, "Compare the two reports.");
    assert.equal(hire.task.question, undefined, "an edited goal never asks the preset question");
    assert.ok(hire.task.sourceChat.startsWith("ryoni://bot/" + hire.bot.id + "/"));

    await load("chats");
    await click(".bot-quick-actions button:first-child");
    await click('.bot-starters [aria-label="Daily planner"]');
    await click(".bot-start-now input");
    await click('button[form="new-worker-form"]');
    await find('[aria-label="Answer bot"]');
    const opening = await read(() => window.actions.find(action => action.op === "task-create").question);
    assert.match(opening ?? "", /priorit.*time/);
    assert.equal(await read(() => document.querySelector(".chat-task-question p").textContent), opening);
    assert.ok(await read(() => !("question" in window.state.bots.at(-1)) && !window.actions.some(action => action.op === "send")));
    await until(() => !document.querySelector(".selection-track[data-travel]"));
    assert.ok(await read(() => {
      const goal = document.querySelector(".reading-thread .omp-goal-prompt");
      return Math.abs(goal.getBoundingClientRect().right - goal.closest(".chat-tasks").getBoundingClientRect().right) < 2;
    }), "a longer bot goal stays on the user side of the conversation");
    await picture("planner-opening");
  }

  async function taskFromPrompt() {
    await load("ryoku-dark");
    const board = ".task-composer textarea";
    const open = '[aria-label="Create task from message"]';
    const draft = "Prepare the next release";
    const brief = "Review keyboard focus, then report back.";
    await workHistory();
    await fill(board, "Prepare");
    await fill(board, "r".repeat(24001));
    await find(".task-composer [role=alert]");
    assert.equal(await read(() => document.querySelector(".task-composer [type=submit]").disabled), true);
    assert.equal(await read(s => document.querySelector(s).value.length, board), 24001);
    await fill(board, draft);
    assert.equal(await read(s => document.querySelector(s).value, board), draft);
    await click('.activity-rail [aria-label="Bots"]');
    await click(open);
    const prompt = '[role="dialog"] .task-composer textarea';
    await find(prompt);
    assert.match(await read(s => document.querySelector(s).value, prompt), /^Could you check the focus order/);
    await fill(prompt, brief);
    await click('.overlay-heading [aria-label="Close"]');
    await click(open);
    assert.equal(await read(s => document.querySelector(s).value, prompt), brief);
    await picture("prompt-task");
    assert.ok(await read(() => !window.actions.some(a => a.op === "task-create")));
    await read(() => { window.holdTask = true; });
    await click('[role="dialog"] .task-composer [type=submit]');
    await click('.overlay-heading [aria-label="Close"]');
    assert.ok(await read(() => document.querySelector('[role="dialog"] .task-composer [type=submit]').disabled));
    await read(() => window.resumeTask());
    await find(".chat-tasks");
    const task = await read(() => window.actions.find(a => a.op === "task-create"));
    assert.equal(task.text, brief);
    assert.equal(task.botId, "scout");
    assert.match(task.sourceChat, /^ryoni:\/\/bot\/scout\//);
    assert.equal(task.project, undefined);
    await workHistory();
    await find(board);
    assert.equal(await read(s => document.querySelector(s).value, board), draft);
  }

  async function assignWork() {
    await load("omp");
    await read(() => {
      document.querySelector(".ProseMirror").focus();
      document.execCommand("insertText", false, "Keep the original draft");
    });
    await click('.reply-meta [aria-label="Discuss with a bot"]');
    await click('[aria-label="Assign a task"]');
    await fill('[aria-label="Excerpt"]', "Focus moves to the trigger.");
    await fill('[aria-label="Task brief"]', "Review the next Tab stop");
    await click('.chat-bot-choice input');
    assert.equal(await read(() => document.querySelector('[aria-label="Include project folder"]').checked), false);
    assert.equal(await read(() => document.querySelectorAll(".chat-bot-choice").length), 1, "only workers take assignments");
    await picture("handoff");
    win.setContentSize(510, 640);
    await wait(200);
    await picture("handoff-compact");
    assert.ok(await read(() => document.querySelector('.overlay-footer button[type=submit]').getBoundingClientRect().bottom <= innerHeight));
    assert.ok(await read(() => !window.actions.some(a => a.op === "task-create")));
    await click('button[form="choose-chat-bot"]');
    await find(".chat-tasks");
    const assignment = await read(() => window.actions.find(a => a.op === "task-create"));
    assert.equal(assignment.sourceChat, "ryoni://chat/sample-chat");
    assert.equal(assignment.botId, "scout");
    assert.equal(assignment.project, undefined);
    assert.match(assignment.text, /^Review the next Tab stop[\s\S]+> Focus moves to the trigger\./);
    assert.doesNotMatch(assignment.text, /original draft|setOpen|workspace/);
    await picture("handoff-result-compact");
    assert.ok(await read(() => document.querySelector(".chat-tasks").scrollWidth <= document.querySelector(".chat-tasks").clientWidth));
    win.setContentSize(1380, 930);
    await wait(150);
    await picture("handoff-result");
    await click('[aria-label="Open task Review the next Tab stop"]');
    await find(".task-room");
    await fill(".task-room textarea", "Check one more case.");
    await click('[aria-label="Return to source chat"]');
    await click('[aria-label="Open task Review the next Tab stop"]');
    await find(".task-room textarea");
    assert.equal(await read(() => document.querySelector(".task-room textarea").value), "Check one more case.");
    await click('[aria-label="Return to source chat"]');
    await find(".chat-tasks");
    await click('[aria-label="Quote task result"]');
    await until(() => document.querySelector(".ProseMirror")?.textContent.includes("Next Tab goes"));
    assert.match(await read(() => document.querySelector(".ProseMirror").textContent), /^Keep the original draft/);
    await click('[aria-label="Remove Review the next Tab stop from this chat"]');
    await until(() => !document.querySelector(".chat-tasks"));
    assert.equal(await read(() => window.state.tasks.length), 1);
    assert.ok(await read(() => !window.actions.some(a => ["send", "omp-send"].includes(a.op))));
  }

  async function discussReply() {
    await click('.reply-meta [aria-label="Discuss with a bot"]');
    assert.ok(await read(() => document.querySelector('[aria-label="Excerpt"]').value.includes("Return focus")));
    await fill('[aria-label="Excerpt"]', "Check the active element after Escape.");
    await fill('[aria-label="Search bots"]', "reviewer");
    await click('.chat-bot-choice input');
    await picture("discuss");
    await click('button[form="choose-chat-bot"]');
    await until(() => document.querySelector(".ProseMirror")?.textContent.includes("What would you recommend?"));
    const discussion = await read(() => window.state.threads.at(-1));
    assert.equal(discussion.draft, "> Check the active element after Escape.\n\nWhat would you recommend?");
    assert.equal(discussion.botId, "scout");
    assert.equal(discussion.files.length, 0);
    assert.equal(discussion.messages.length, 0);
    assert.equal(await read(() => window.state.threads.find(t => t.id === "bot-thread").messages.length), 3);
    assert.equal(await read(() => window.actions.some(a => ["send", "omp-send"].includes(a.op))), false);
    await picture("other-bot");
  }

  async function helperSettings() {
    await key("k", true);
    await fill('.command-palette input', "open oni helper");
    await key("Enter");
    assert.deepEqual(await read(() => window.helperCalls), ["preferences", "summon"]);
    await read(() => { window.helperOff = true; });
    await key("k", true);
    await fill('.command-palette input', "open oni helper");
    await key("Enter");
    await find(".oni-shortcut");
    await picture("helper");
    assert.equal(await read(() => window.helperCalls.filter(v => v === "summon").length), 1);
    await until(() => Array.from(document.querySelectorAll(".harness-list button")).some(el => el.textContent === "Use Ryoni Auto"));
    await read(() => Array.from(document.querySelectorAll(".harness-list button")).find(el => el.textContent === "Use Ryoni Auto").click());
    await find(".oni-choice[data-selected]");
    assert.deepEqual(await read(() => window.helperModel), { harness: "ryoni", provider: "pool", model: "auto" });
    assert.equal(await read(() => document.querySelector("#oni-enabled").getAttribute("aria-checked")), "false");
    await read(() => document.querySelector('[role="tab"][aria-label="Browser and computer"]').focus());
    await find("#omp-computer");
    await picture("browser-settings");
    await click("#visual-agent");
    await click('[aria-label="Close settings"]');
    await wait(300);
    await click('[aria-label="Side panel"]');
    await find(".panel-launcher");
    await read(() => [...document.querySelectorAll(".panel-launcher button")].find(el => el.querySelector("span")?.textContent === "Browser").click());
    await until(() => document.querySelector(".visual-owner")?.textContent.includes("Agent access off"));
    assert.ok(await read(() => !document.querySelector('[aria-label="Return control to agent"]')));
    await picture("access-off");
  }

  async function selectionMotion() {
    win.setContentSize(1260, 840);
    for (const style of ["ryoku-dark", "wallpaper-dark", "ryoku-light"]) {
      await load("chats," + style);
      const travels = await read(async () => {
        const rail = document.querySelector(".activity-sections");
        const marker = rail.querySelector(".selection-marker");
        const select = async name => {
          rail.querySelector('[aria-label="' + name + '"]').click();
          await new Promise(resolve => requestAnimationFrame(() => resolve()));
          return { animations: marker.getAnimations().length, travel: rail.dataset.travel ?? "" };
        };
        const outward = await select("Code");
        // Interrupt after the first painted frame. Reversing at t=0 has no distance to travel.
        await new Promise(resolve => setTimeout(resolve, 55));
        return [outward, await select("Bots")];
      });
      for (const state of travels) {
        const animated = style.endsWith("dark"); // The light palettes ask for reduced motion.
        assert.equal(state.animations, animated ? 1 : 0, style + " interrupted selection " + JSON.stringify(state));
        assert.equal(state.travel, animated ? "fill" : "", style);
      }
      await until(() => !document.querySelector(".activity-sections[data-travel]") && document.querySelector(".activity-sections .selection-marker").hidden);
    }
  }

  // The welcome art gives the question and the composer the upper middle of the window, tall or short.
  async function welcomeRoom() {
    for (const [width, height] of [[1440, 900], [1280, 720], [1100, 660], [1100, 620], [1100, 580]]) {
      win.setContentSize(width, height);
      await load("empty-goal,ryoku-dark");
      await until(() => document.querySelector(".new-chat-intro img")?.complete && document.querySelector(".ProseMirror")?.clientWidth > 0);
      const box = await read(() => {
        const rect = selector => { const r = document.querySelector(selector).getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; };
        return { art: rect(".new-chat-crew"), question: rect(".new-chat-intro h2"), composer: rect(".composer-group"), height: innerHeight,
          scrolls: document.querySelector(".omp-conversation[data-welcome]").scrollHeight - document.querySelector(".omp-conversation[data-welcome]").clientHeight };
      });
      const note = width + "x" + height + " " + JSON.stringify(box);
      assert.ok(box.art.bottom - box.art.top <= box.height * 0.3, "the art leaves room: " + note);
      assert.ok(box.scrolls <= 1, "the welcome fits without scrolling: " + note);
      assert.ok(box.composer.bottom <= box.height, "the composer is above the fold: " + note);
      if (height < 700) continue;
      assert.ok((box.question.top + box.question.bottom) / 2 <= box.height * 0.46, "the question sits in the upper middle: " + note);
      assert.ok(box.composer.bottom <= box.height * 0.66, "the composer sits in the upper middle: " + note);
    }
  }

  // A short chat starts just under the header, and the next question follows its reply closely.
  async function turnSpacing() {
    win.setContentSize(1260, 840);
    await load("omp,ryoku-dark");
    const seen = await read(() => {
      const top = selector => document.querySelector(selector).getBoundingClientRect();
      const thread = document.querySelector(".reading-thread");
      const next = [...thread.children].find((el, i, all) => el.classList.contains("user-message") && all[i - 1]?.classList.contains("bot-message"));
      return { start: thread.firstElementChild.getBoundingClientRect().top - top(".reading-thread").top,
        turn: next ? next.querySelector(".user-bubble").getBoundingClientRect().top - next.previousElementSibling.getBoundingClientRect().bottom : null };
    });
    assert.ok(seen.start <= 20, "the first message starts under the header: " + JSON.stringify(seen));
    assert.ok(seen.turn !== null && seen.turn <= 16, "a question follows its reply closely: " + JSON.stringify(seen));
  }

  // Who answered and when stays on the page under a reply; only its buttons wait for the pointer.
  async function replyAttribution() {
    win.setContentSize(1260, 840);
    // The virtual display has no pointer, which reads as hover: none and shows every button. Give it a mouse.
    web.debugger.attach("1.3");
    await web.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "hover" }, { name: "pointer", value: "fine" }] });
    for (const name of ["ryoku-dark", "wallpaper-light"]) {
      await load("omp," + name);
      // The virtual pointer starts mid-screen, which may be over the reply. Park it in the corner.
      web.sendInputEvent({ type: "mouseMove", x: 2, y: 2 });
      await wait(200);
      const seen = await read(() => {
        const meta = document.querySelector(".bot-message .reply-meta");
        const quiet = document.createElement("i"); quiet.style.color = "var(--subtle)"; document.body.append(quiet);
        const at = el => ({ opacity: getComputedStyle(el).opacity, color: getComputedStyle(el).color });
        const shown = el => el.checkVisibility({ opacityProperty: true, checkOpacity: true });
        const result = { shown: shown(meta.querySelector("time")) && (!meta.querySelector(".reply-model") || shown(meta.querySelector(".reply-model"))), hovered: !!document.querySelector(".bot-message:hover"), hoverNone: matchMedia("(hover: none)").matches, kids: [...meta.children].map(c => c.tagName + "." + c.className + ":" + getComputedStyle(c).opacity).join(" | "), line: meta.innerText.replace(/\s+/g, " ").trim(), time: at(meta.querySelector("time")), model: meta.querySelector(".reply-model") && at(meta.querySelector(".reply-model")),
          button: meta.querySelector("button").checkVisibility({ opacityProperty: true, checkOpacity: true }), quiet: getComputedStyle(quiet).color,
          modelFirst: !!meta.querySelector(".reply-model") && meta.querySelector(".reply-model").getBoundingClientRect().left < meta.querySelector("time").getBoundingClientRect().left };
        quiet.remove();
        meta.querySelector("button").focus();
        return result;
      });
      assert.equal(seen.shown, true, name + " the time and model show at rest " + JSON.stringify(seen));
      assert.equal(seen.model?.opacity, "1", name + " the model shows at rest");
      assert.equal(seen.modelFirst, true, name + " the model leads the line");
      assert.match(seen.line, /Ryoni Auto|scripted|auto/i, name + " the line names the model: " + seen.line);
      assert.equal(seen.time.color, seen.quiet, name + " the line is in the quiet ink");
      assert.equal(seen.button, false, name + " the buttons wait for the pointer " + JSON.stringify(seen));
      await wait(300);
      assert.equal(await read(() => document.querySelector(".bot-message .reply-meta button").checkVisibility({ opacityProperty: true, checkOpacity: true })), true, name + " and a focused one shows");
    }
    web.debugger.detach();
  }

  // The chosen rail tile and chat row share one quiet selection, never the solid accent slab.
  async function chosenRow() {
    for (const name of await read(() => Object.keys(window.looks))) {
      win.setContentSize(1260, 840);
      await load("chats," + name);
      const seen = await read(() => {
        const paint = value => { const probe = document.createElement("i"); probe.style.background = value; document.body.append(probe);
          const result = getComputedStyle(probe).backgroundColor; probe.remove(); return result; };
        const rail = getComputedStyle(document.querySelector('.activity-sections [aria-current="page"]'));
        const row = document.querySelector(".omp-thread-row[data-current]");
        return { rail: rail.backgroundColor, row: row && getComputedStyle(row).backgroundColor, selection: paint("var(--selection)"),
          accent: paint("var(--action)"), ink: rail.color, pageInk: paint("var(--ink)") };
      });
      assert.equal(seen.rail, seen.selection, name + " rail tile takes the selection " + JSON.stringify(seen));
      if (seen.row) assert.equal(seen.row, seen.selection, name + " chat row takes the same selection");
      assert.notEqual(seen.rail, seen.accent, name + " is a wash, not the solid accent slab");
      assert.equal(seen.ink, seen.pageInk, name + " keeps the page ink on a chosen tile");
    }
  }

  async function nativeColours() {
    let face;
    for (const [i, name] of (await read(() => Object.keys(window.looks))).entries()) {
      const compact = i % 2 === 1;
      win.setContentSize(compact ? 510 : 1260, compact ? 740 : 840);
      await load((i % 4 === 0 || i % 4 === 3 ? "chats" : "omp") + "," + name);
      await find(".user-bubble .omp-code-block");
      await picture(name);
      const layout = await read(() => {
        const bubble = document.querySelector(".user-bubble");
        const reply = document.querySelector(".bot-message");
        const editor = document.querySelector(".ProseMirror");
        const nodes = [...document.querySelectorAll(".reading-thread, .user-message, .user-bubble, .message-body, .composer-footer, .composer-tools")];
        return {
          dark: document.documentElement.classList.contains("dark"),
          overflow: nodes.filter(el => el.clientWidth && el.scrollWidth > el.clientWidth + 1).map(el => el.className),
          gap: reply.getBoundingClientRect().top - bubble.getBoundingClientRect().bottom,
          visible: editor.getBoundingClientRect().bottom <= innerHeight && editor.getBoundingClientRect().width > 110 &&
            !document.querySelector(".visual-chat-layout .visual-workspace") && editor.checkVisibility(),
          anim: parseFloat(getComputedStyle(reply).animationDuration),
          fills: ((fill, page) => ({ bubble: fill(bubble), composer: fill(document.querySelector(".composer-group")), page }))(
            el => getComputedStyle(el).backgroundColor, getComputedStyle(document.querySelector(".conversation")).backgroundColor === "rgba(0, 0, 0, 0)"
              ? getComputedStyle(document.body).backgroundColor : getComputedStyle(document.querySelector(".conversation")).backgroundColor),
          faces: [document.body, editor, bubble, document.querySelector("button")].map(el => getComputedStyle(el).fontFamily.split(",")[0]),
        };
      });
      // The desktop lends its colours only: the type is Ryoni's own whatever style the desktop wears.
      face ??= layout.faces[0];
      assert.deepEqual(layout.faces, Array(4).fill(face), name + " type");
      // A message and the composer each have a fill of their own, in the light looks too.
      assert.notEqual(layout.fills.bubble, layout.fills.page, name + " message fill " + JSON.stringify(layout.fills));
      assert.notEqual(layout.fills.composer, layout.fills.page, name + " composer fill " + JSON.stringify(layout.fills));
      assert.notEqual(layout.fills.composer, "rgba(0, 0, 0, 0)", name + " composer is filled");
      assert.equal(layout.dark, name.endsWith("dark"));
      assert.deepEqual(layout.overflow, [], name + " must contain its content");
      assert.ok(layout.gap >= 0 && layout.visible, name + " " + JSON.stringify(layout));
      if (compact) assert.ok(layout.anim < 0.01, name + " reduced motion");
    }
  }

  // Real key and mouse input, so :focus-visible follows the keyboard the way it does for a person.
  const press = async (keyCode, modifiers = []) => {
    web.sendInputEvent({ type: "keyDown", keyCode, modifiers });
    if (keyCode === "Enter") web.sendInputEvent({ type: "char", keyCode: "\r", modifiers });
    web.sendInputEvent({ type: "keyUp", keyCode, modifiers });
    await wait(70);
  };
  // The message box is a few keys away, not twenty.
  async function composerReach() {
    win.setContentSize(1380, 900);
    await load("empty-goal,lithic-dark");
    await read(() => document.activeElement?.blur());
    let tabs = 0;
    const trail = [];
    while (tabs < 8 && !(await read(() => !!document.activeElement.closest(".composer-group")))) {
      await press("Tab");
      tabs++;
      trail.push(await read(() => document.activeElement.tagName + "." + String(document.activeElement.className).slice(0, 40)));
      if (await read(() => document.activeElement.matches(".skip-link"))) await press("Enter");
    }
    assert.ok(await read(() => !!document.activeElement.closest(".composer-group")), "the message box takes focus: " + trail.join(" > "));
    assert.ok(tabs <= 5, "reached the message box in " + tabs + " Tab presses");
  }

  // Panels, the sidebar and the settings dialog move in Ryoni's own time, and not at all with reduced motion.
  async function layoutMotion() {
    const looks = await read(() => Object.keys(window.looks));
    const times = {};
    for (const name of looks) {
      win.setContentSize(1380, 900);
      await load("omp," + name);
      times[name] = await read(() => getComputedStyle(document.documentElement).getPropertyValue("--layout-move").trim());
      const reduced = name.endsWith("light");
      const sample = (selector, trigger, frames = 50) => read(async (selector, trigger, frames) => {
        const seen = new Set();
        document.querySelector(trigger).click();
        for (let i = 0; i < frames; i++) {
          await new Promise(requestAnimationFrame);
          const el = document.querySelector(selector);
          if (el) seen.add(Math.round(el.getBoundingClientRect().left) + ":" + Math.round(el.getBoundingClientRect().width));
        }
        return seen.size + " " + [...seen].join(",");
      }, selector, trigger, frames);
      const label = name + (reduced ? " reduced" : "");
      for (let i = 0; i < 80 && !(await read(() => !!document.querySelector('[aria-label="Side panel"]'))); i++) await wait(100);
      const here = await read(() => [...document.querySelectorAll("[aria-label]")].map(el => el.getAttribute("aria-label")).filter(Boolean));
      assert.ok(here.includes("Side panel") && here.includes("Close sidebar"), name + " has its panel and sidebar controls: " + JSON.stringify(here));
      for (const [what, selector, trigger] of [["side panel open", ".composer-group", '[aria-label="Side panel"]'],
        ["side panel close", ".composer-group", '[aria-label="Side panel"]'],
        ["sidebar close", ".composer-group", '[aria-label="Close sidebar"]'],
        ["sidebar open", ".composer-group", ".open-nav"]]) {
        await find(trigger);
        // A closed sidebar must not linger for a layout move before it hides.
        if (reduced && what.startsWith("sidebar")) {
          const visibility = await read(async trigger => {
            document.querySelector(trigger).click();
            await new Promise(requestAnimationFrame);
            await new Promise(requestAnimationFrame);
            return getComputedStyle(document.querySelector(".sidebar")).visibility;
          }, trigger);
          assert.equal(visibility, what === "sidebar close" ? "hidden" : "visible", label + " " + what + " takes effect within two frames");
          await wait(500);
          continue;
        }
        const seen = await sample(selector, trigger);
        const states = parseInt(seen);
        if (reduced) assert.ok(states <= 2, label + " " + what + " is one step, saw " + seen);
        else assert.ok(states > 2, label + " " + what + " moves over frames, saw " + seen);
        await wait(500);
      }
      await key(",", true);
      const fade = await read(async () => {
        const seen = new Set();
        for (let i = 0; i < 40; i++) {
          await new Promise(requestAnimationFrame);
          const el = document.querySelector(".settings-modal-popup");
          if (el) seen.add(Number(getComputedStyle(el).opacity).toFixed(2));
        }
        return [...seen].filter(value => value !== "0.00" && value !== "1.00").length;
      });
      if (reduced) assert.equal(fade, 0, label + " dialog appears at once");
      else assert.ok(fade > 0, label + " dialog fades in");
      await press("Escape");
      await wait(400);
    }
    assert.ok(Object.values(times).every(Boolean), "a layout move is named " + JSON.stringify(times));
    assert.equal(new Set(Object.entries(times).filter(([name]) => !name.endsWith("light")).map(([, value]) => value)).size, 1, "Ryoni keeps its own time in every desktop style " + JSON.stringify(times));
  }

  // The jump pill sits in the gutter, clear of the reading column and the cards in it.
  async function jumpPill() {
    win.setContentSize(1380, 900);
    await load("long,lithic-dark");
    await find(".omp-native-response .omp-code-block");
    await read(() => document.querySelector(".omp-native-response .omp-code-block").scrollIntoView());
    await find(".omp-jump-latest");
    await wait(300);
    const clash = await read(() => {
      const pill = document.querySelector(".omp-jump-latest").getBoundingClientRect();
      const column = document.querySelector(".reading-thread").getBoundingClientRect();
      const content = { left: column.left + 24, right: column.right - 24 };
      return { pill: [Math.round(pill.left), Math.round(pill.right)], content: [Math.round(content.left), Math.round(content.right)],
        overlaps: pill.right > content.left && pill.left < content.right };
    });
    assert.equal(clash.overlaps, false, "the pill covers no text or card: " + JSON.stringify(clash));
    // The labelled pill of a linked prompt's history takes its own row, at a wide and a narrow window.
    for (const width of [1380, 900]) {
      win.setContentSize(width, 900);
      await load("long,lithic-dark");
      await read(() => window.dispatchEvent(new CustomEvent("ryoni:open-thread", { detail: { kind: "omp", id: "sample-chat", prompt: "p1" } })));
      await find(".omp-jump-latest[data-labelled]");
      await wait(300);
      const labelled = await read(() => {
        const pill = document.querySelector(".omp-jump-latest").getBoundingClientRect();
        // Only what the scroller shows counts: the rest of a row lies below its edge.
        const edge = document.querySelector(".conversation-scroll").getBoundingClientRect().bottom;
        const rows = [...document.querySelectorAll(".reading-thread > *")].map(el => el.getBoundingClientRect()).filter(row => row.top < edge);
        return { pill: [pill.top, pill.bottom], edge, overlaps: rows.some(row => row.height && pill.bottom > row.top && pill.top < Math.min(row.bottom, edge) && pill.right > row.left && pill.left < row.right) };
      });
      assert.equal(labelled.overlaps, false, "the labelled pill covers no message at " + width + ": " + JSON.stringify(labelled));
    }
  }

  // A tooltip does not outlive the key that dismisses it.
  async function tooltipEscape() {
    win.setContentSize(1380, 900);
    await load("delete,lithic-dark");
    await find(".omp-project-chat");
    const at = await read(() => { const r = document.querySelector(".omp-project-chat").getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; });
    web.sendInputEvent({ type: "mouseMove", x: at.x - 4, y: at.y });
    web.sendInputEvent({ type: "mouseMove", ...at });
    await until(() => !!document.querySelector(".app-tooltip"));
    await key(",", true);
    await find(".settings-modal-popup");
    await press("Escape");
    await wait(500);
    assert.equal(await read(() => document.querySelectorAll(".app-tooltip").length), 0, "no tooltip is left on screen after Esc");
  }

  // Deleting a chat has to be reachable from the row itself, and reversible.
  async function deleteChats(look) {
    win.setContentSize(1440, 900);
    await load(look ? "delete," + look : "delete");
    const shot = name => picture(look ? name + "-" + look : name);
    const row = '.omp-project-chat[aria-label="Keyboard navigation"]';
    const next = '.omp-project-chat[aria-label="Draft, Plan the beds"]';
    const items = ".omp-thread-menu [role=menuitem]";
    assert.ok(await read(() => !!document.querySelector('.omp-chat-notice[role="status"]:empty')), "the live region exists before a notice");
    const pick = async want => {
      assert.ok(await read((selector, text) => {
        const item = [...document.querySelectorAll(selector)].find(node => node.textContent.includes(text));
        if (!item || item.getAttribute("aria-disabled") === "true") return false;
        item.click();
        return true;
      }, items, want), want);
      await wait(160);
    };
    await read(selector => document.querySelector(selector).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })), row);
    await find(items);
    const menu = await read(selector => [...document.querySelectorAll(selector)].map(node => node.textContent), items);
    assert.match(menu.join("|"), /Settle chat\s*E/, "the menu names the settle key");
    assert.match(menu.join("|"), /Delete chat…/);
    await shot("chat-menu");
    await read(selector => [...document.querySelectorAll(selector)].find(item => item.textContent.includes("Delete chat")).focus(), items);
    web.sendInputEvent({ type: "keyDown", keyCode: "Enter" });
    web.sendInputEvent({ type: "keyUp", keyCode: "Enter" });
    await wait(180);
    await find(".overlay-content");
    const asked = await read(() => document.querySelector(".overlay-content").innerText);
    assert.match(asked, /Delete “Keyboard navigation”\?/, "the dialog names the chat");
    assert.match(asked, /Ryoni keeps it in Recently deleted for 30 days\./);
    const backdrop = await read(() => {
      const scrim = document.querySelector('.overlay-scrim[data-state="open"]');
      const probe = document.createElement('span');
      probe.style.backgroundColor = "var(--scrim)";
      scrim.append(probe);
      const result = [getComputedStyle(scrim).backgroundColor, getComputedStyle(probe).backgroundColor];
      probe.remove();
      return result;
    });
    assert.equal(backdrop[0], backdrop[1], (look ?? 'default') + ' the dialog dims the page with the scrim');
    await until(() => document.activeElement?.matches('[data-initial-focus]'));
    for (const modifiers of [["shift"], []]) {
      web.sendInputEvent({ type: 'keyDown', keyCode: 'Tab', modifiers });
      web.sendInputEvent({ type: 'keyUp', keyCode: 'Tab', modifiers });
      await wait(100);
    }
    const ring = await read(() => {
      const button = getComputedStyle(document.activeElement);
      return { label: document.activeElement.textContent, boxShadow: button.boxShadow, outline: button.outlineStyle };
    });
    assert.deepEqual(ring, { label: 'Cancel', boxShadow: 'none', outline: 'solid' }, (look ?? 'default') + ' Cancel draws one focus ring');
    await shot("delete-confirm");
    await read(() => { window.slowCatalog = window.slowDelete = true; });
    await click('.overlay-footer [data-variant="destructive"]');
    await until(() => typeof window.finishDelete === 'function');
    await wait(650);
    assert.ok(await read(() => !window.polledDeleted && !document.querySelector('.status-announcement')?.textContent.includes('This chat is unavailable.')),
      "the open chat does not poll an already moved transcript");
    await read(() => { window.slowDelete = false; window.finishDelete(); });
    await until(selector => !document.querySelector(selector), row);
    await until(selector => document.activeElement === document.querySelector(selector), next);
    await find(".omp-chat-toast");
    assert.match(await read(() => document.querySelector(".omp-chat-toast").innerText), /Deleted “Keyboard navigation”/);
    assert.ok(await read(() => document.querySelector('.omp-project-chat[aria-current="page"]')?.ariaLabel === 'Draft, Plan the beds' &&
      !document.querySelector('.omp-saved-response')), "the open chat changes before the forced rescan returns");
    if (capture) await until(() => getComputedStyle(document.querySelector('.omp-chat-toast')).opacity === '1');
    await shot("deleted-toast");
    for (const width of [1280, 680, 1440]) {
      win.setContentSize(width, 900);
      await wait(110);
      assert.ok(await read(() => document.querySelector('.omp-chat-toast').getBoundingClientRect().bottom <=
        document.querySelector('.omp-composer').getBoundingClientRect().top), "the notice clears the composer at " + width);
      // The last row of the transcript (the changes card) must be able to rest above the notice, not under it.
      assert.ok(await read(() => {
        const toast = document.querySelector('.omp-chat-toast').getBoundingClientRect();
        const pad = parseFloat(getComputedStyle(document.querySelector('.reading-thread')).paddingBottom);
        return pad >= toast.height + 8 + 8;
      }), "the transcript leaves room for the notice at " + width);
    }
    await read(() => { window.slowCatalog = false; });
    await click(".omp-chat-toast button");
    await until(() => window.actions.some(action => action.op === "omp-chat-restore" && action.chatIds.join() === "sample-chat"));
    await until(selector => document.activeElement === document.querySelector(selector), row);

    await read(() => { window.chatActivity = { "sample-chat": { attention: true } }; });
    await until(selector => document.querySelector(selector)?.querySelector('[aria-label="Needs input"]'), row);
    await read(selector => document.querySelector(selector).focus(), row);
    assert.equal(await read(selector => document.querySelector(selector).getAttribute("aria-keyshortcuts"), row), null);
    await key("Delete");
    await key("Backspace");
    assert.ok(await read(() => !document.querySelector('.overlay-content')), "waiting chats cannot be removed via either key");
    await read(() => { window.chatActivity = {}; });
    await until(selector => document.querySelector(selector)?.getAttribute("aria-keyshortcuts")?.includes("Delete"), row);
    await read(selector => document.querySelector(selector).focus(), row);
    await key("Delete");
    await find(".overlay-content");
    await click('.overlay-heading [aria-label="Close"]');
    await until(() => !document.querySelector(".overlay-content"));
    assert.equal(await read(() => window.actions.filter(action => action.op === "omp-chat-delete").length), 1, "cancelling asks for nothing");
    await read(selector => document.querySelector(selector).focus(), next);
    await key("Backspace");
    await find(".overlay-content");
    assert.match(await read(() => document.querySelector(".overlay-content").innerText), /Delete “Plan the beds”/);
    await click('.overlay-footer [data-variant="destructive"]');
    await until(selector => document.activeElement === document.querySelector(selector), row);
    assert.match(await read(() => document.querySelector(".omp-chat-toast").innerText), /Deleted “Plan the beds”/);
    await click(".omp-chat-toast button");
    await find(next);
    await until(selector => document.activeElement === document.querySelector(selector), next);
    await read(selector => document.querySelector(selector).closest('.omp-thread-row').querySelector('.omp-thread-menu-trigger').focus(), row);
    await until(() => document.activeElement?.matches('.omp-thread-menu-trigger') && getComputedStyle(document.activeElement).opacity === '1');

    await read(selector => document.querySelector(selector).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })), row);
    await find(items);
    await pick("Settle chat");
    await until(selector => document.activeElement === document.querySelector(selector), next);
    assert.match(await read(() => document.querySelector(".omp-chat-toast").innerText), /Chat settled/);
    await click('section[aria-label="Settled"] .omp-thread-shelf-toggle');
    const old = '.omp-project-chat[aria-label="Old notes"]';
    await read(selector => document.querySelector(selector).focus(), old);
    await key("Delete");
    await find(".overlay-content");
    const one = await read(() => document.querySelector(".overlay-content").innerText);
    assert.match(one, /Remove “Old notes” from Ryoni\?/);
    assert.match(one, /Its file stays where OMP keeps it\./);
    assert.match(one, /Recently deleted for 30 days\./);
    await click('.overlay-heading [aria-label="Close"]');
    await until(() => !document.querySelector('.overlay-content'));
    const clear = 'section[aria-label="Settled"] .omp-thread-more';
    assert.match(await read(selector => document.querySelector(selector).innerText, clear), /Delete settled chats…/);
    await read(() => { window.blockDelete = "settled-chat"; });
    await click(clear);
    await find(".overlay-content");
    assert.match(await read(() => document.querySelector(".overlay-content").innerText), /Delete 1 chat and remove 1 from Ryoni\?/);
    await shot("delete-settled");
    await click('.overlay-footer [data-variant="destructive"]');
    await until(() => document.querySelector('.omp-chat-toast')?.innerText.includes('Wait for this conversation to open'));
    await click('.omp-chat-toast button');
    assert.deepEqual(await read(() => window.actions.filter(row => row.op === "omp-chat-restore").at(-1).chatIds), ['sample-chat']);
    if (!look) {
      await find('.omp-chat-toast');
      await wait(5300);
      assert.ok(await read(() => !document.querySelector('.omp-chat-toast')), "the timer survives activity polling");
    }
  }

  async function toastAboveWelcome() {
    await load("delete-solo,ryoku-dark");
    await read(() => document.querySelector('.chat-title').focus());
    web.sendInputEvent({ type: "keyDown", keyCode: "Enter" });
    web.sendInputEvent({ type: "keyUp", keyCode: "Enter" });
    await find('.omp-thread-menu [data-destructive]');
    await click('.omp-thread-menu [data-destructive]');
    await click('.overlay-footer [data-variant="destructive"]');
    await find('.code-start');
    await find('.omp-chat-toast');
    assert.ok(await read(() => document.activeElement !== document.body), "header delete leaves focus on a usable control");
    const top = await read(() => document.querySelector('.omp-composer').getBoundingClientRect().top);
    await read(() => document.querySelector('.omp-chat-toast button').focus());
    await wait(5300);
    assert.ok(await read(() => document.activeElement?.textContent === 'Undo'),
      "keyboard focus pauses the notice");
    await read(() => document.querySelector('.omp-search input').focus());
    await wait(2800);
    await until(() => !document.querySelector('.omp-chat-toast'));
    assert.equal(await read(() => document.querySelector('.omp-composer').getBoundingClientRect().top), top, "the welcome composer does not move with the notice");
  }

  // Opening a task from the service must not import a blank profile over its model.
  await load("welcome-link");
  assert.equal(await read(() => window.actions.find(a => a.op === "init" || a.op === "get")?.op), "get");
  await read(() => {
    const saved = structuredClone(window.state);
    saved.preferences.sharedModel = { harness: "ryoni", provider: "local", model: "saved" };
    localStorage.setItem("ryoni.workspace.v1", JSON.stringify(saved));
  });
  await load("welcome-link");
  assert.equal(await read(() => window.actions.find(a => a.op === "init")?.workspace.preferences.sharedModel.model), "saved");
  await read(() => localStorage.removeItem("ryoni.workspace.v1"));

  if (want("changes")) await changesRefusal();
  if (want("changes")) await longChangedPath();
  if (want("copied")) await pastedFile();
  if (want("mention")) await ownChatMention();
  if (want("narrow")) await narrowHeader();
  if (want("narrow")) await narrowBotHeader();
  if (want("narrow")) await smallBotHeader();
  if (want("narrow")) await narrowComposer();
  if (want("table")) await tableHeaders();
  if (want("steer")) await sendWhileBusy();
  if (want("botbusy")) await botWhileBusy();
  if (want("botslash")) await botSlash();
  if (want("botsources")) await botSources();
  if (want("pick")) await pickAndSearch();
  if (want("paste")) await pasteChip();
  if (want("rich")) await richAnswer();
  if (want("attach")) await attachmentRemove();
  if (want("resend")) await resendAndRetry();
  if (want("ember")) await emberFirst();
  if (want("end")) await opensAtTheEnd();
  if (want("failed")) await failedTurn();
  if (want("goals")) await goalHere();
  if (process.env.RYONI_ONLY && want("goals")) { await firstGoal(); await nativeGoal(); await interruptedGoal(); await assignWork(); }
  if (process.env.RYONI_ONLY && want("stopped")) await stoppedNote();
  if (process.env.RYONI_ONLY && want("fail")) await agentFailure();
  if (process.env.RYONI_ONLY) { app.exit(); return; }
  await firstDraft();
  await emberFirst();
  await deleteChats();
  await deleteChats("wallpaper-light");
  await deleteChats("ryoku-dark");
  await toastAboveWelcome();
  await customBot();
  await firstGoal();
  await stoppedNote();
  await composerIdentity();
  await draftLabel();
  await pausedRun();
  await calendarChips();
  await solidMenu();
  await openPlaysOnce();
  await scheduleMarker();
  await actionChip();
  await workedProwl();
  await agentFailure();
  await interruptedGoal();
  await savedReports();
  await selectionMotion();
  await nativeGoal();
  await firstProvider();
  await taskFromPrompt();
  await assignWork();
  await firstAutomation();
  await separateDrafts();
  await welcome();
  await library();
  await playback();
  await botBrowser();
  await oniSelection();
  await noteFromAnotherChat();
  await settingsShortcut();
  await approvalLooks();
  await projectAsk();
  await personalMemory();
  await reuseInBot();
  await createBot();
  await reviewRequests();
  await projectChat();
  await desktopControl();
  await readingSettings();
  await discussReply();
  await helperSettings();
  await longCode();
  await welcomeRoom();
  await chosenRow();
  await replyAttribution();
  await turnSpacing();
  await nativeColours();
  await composerReach();
  await layoutMotion();
  await jumpPill();
  await tooltipEscape();
  // Last: this scenario leaves a chat with no project on screen.
  await chatFolderChip();
  await companionOffer();
  app.exit();
}

test("project and bot conversations preserve drafts, notes, source navigation and user control", async t => {
  const home = await mkdtemp(join(tmpdir(), "ryoni-chat-test-"));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 3 }));
  const entry = join(import.meta.dirname, "conversation-test-entry.tsx");
  await build({
    root: import.meta.dirname, logLevel: "error", define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "chat-test", resolveId: id => id === entry ? entry : null, load: id => id === entry ? fixture : null }],
    build: { outDir: home, lib: { entry, name: "ChatTest", formats: ["iife"], fileName: () => "render.js", cssFileName: "render" } },
  });
  const capture = process.env.RYONI_CAPTURE ?? "";
  if (capture) await mkdir(capture, { recursive: true });
  const palette = (dark, surface, accent, design) => ({ design, dark, reduceMotion: !dark, surface, accent });
  const looks = { "ryoku-dark": palette(true, "#161514", "#ce5e32", "lithic"), "ryoku-light": palette(false, "#f0eeec", "#ce5e32", "adwaita"),
    "wallpaper-dark": palette(true, "#191113", "#ffb1c8", "material"), "wallpaper-light": palette(false, "#f9f9ff", "#415f91", "fluent") };
  await writeFile(join(home, "index.html"), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="render.css"><div id="root"></div><script>window.looks=' + JSON.stringify(looks) + ';</script><script src="render.js"></script>');
  await writeFile(join(home, "test.cjs"), "(" + check + ")(" + JSON.stringify(capture) + ").catch(e => { console.error(e); require('electron').app.exit(1); });");
  execFileSync("xvfb-run", ["-a", "-s", "-screen 0 1440x1024x24", electron, "--disable-gpu", "--disable-dev-shm-usage", "--ozone-platform=x11", join(home, "test.cjs")], {
    timeout: 400_000, env: { PATH: process.env.PATH, HOME: home, XDG_RUNTIME_DIR: home, RYONI_ONLY: process.env.RYONI_ONLY ?? "" }, encoding: "utf8", stdio: "pipe",
  });
});
