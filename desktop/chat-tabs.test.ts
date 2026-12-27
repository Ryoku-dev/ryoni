// Chat and Code are two tabs: which chat goes where, what each start says, and the words on the labels.
import { strict as assert } from "node:assert";
import test from "node:test";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { chatKindOf, isChatChat } from "./src/chat/chat-kind";
import { parseLastView } from "./src/chat-recovery";
import { harnessGroups, missingThere, runningIn, builtInLabel, installedLabel } from "./src/harness/harness-labels";
import { AddProject, CodeStart, projectFacts } from "./src/components/chat/code-start";
import { ChatWelcome, rememberChoice, savedChoice } from "./src/components/chat/new-chat";
import { botCommand, matchBotCommands, matchCommands } from "./src/components/chat/commands";
import { GoalRow, goalState } from "./src/components/chat/goal";
import { organizedState, pickedChats, threadMarkdown, threadSection, topicsToPutAway, unreadChats } from "./src/chat/thread-state";
import { settledTodos } from "./src/lib/conversation-details";
import { lostReports } from "./src/task-flow-api";
import { useChatTasks } from "./src/components/chat-tasks";

const read = (path: string) => readFileSync(path, "utf8");

test("a chat with no project belongs to Chat whatever agent runs it", () => {
  assert.equal(chatKindOf({ local: true, harness: "ryoni" }), "chat");
  assert.equal(chatKindOf({ local: true, harness: "opencode" }), "chat", "another agent keeps the chat in Chat");
  assert.equal(chatKindOf({ local: false, harness: "ryoni" }), "code", "a chat with a project is Code");
  assert.equal(chatKindOf({ local: false, harness: "opencode" }), "code", "a project chat on another agent is Code too");
  assert.equal(isChatChat({}), false);
});

test("learning and Ryoni's own tools stay on Ryoni's own agent", async () => {
  // A no-project chat on another agent is a Chat chat now, so these limits cannot come from the tab rule alone.
  const { memoryTool } = await import("../engine/src/learning/tools");
  const own = memoryTool(() => ({ id: "c1", cwd: homedir(), harness: "ryoni" }));
  const other = memoryTool(() => ({ id: "c2", cwd: homedir(), harness: "opencode" }));
  assert.match(own.description, /later chats see at their start/u, "a Ryoni chat with no project keeps chat memory");
  assert.match(other.description, /every harness in Ryoni sees at the start of a chat/u, "another agent keeps project scope");
  assert.doesNotMatch(other.description, /later chats/u);
  const tools = read("../engine/src/learning/tools.ts");
  assert.match(tools, /harness === "ryoni" && isChatChat/u, "the memory scope names the agent check");
  assert.match(tools, /row\.harness === "ryoni"/u, "recall reads only Ryoni's own chats");
  const learning = read("../engine/src/learning/learning.ts");
  assert.match(learning, /own\?\.harness !== "ryoni"/u, "a lesson is learned only from Ryoni's own agent");
  const open = read("../engine/src/harness/open-chat.ts");
  assert.match(open, /id === "ryoni" \? learnedFolders\(kind === "chat"/u, "learned skills load only into Ryoni's own agent");
});

test("an old saved view still opens somewhere sensible", () => {
  assert.deepEqual(parseLastView(JSON.stringify({ activity: "omp", chat: "abc" })), { activity: "code", chat: "", code: "", legacy: "abc" });
  assert.deepEqual(parseLastView(JSON.stringify({ activity: "omp", chat: "" })), { activity: "chat", chat: "", code: "" });
  assert.deepEqual(parseLastView(JSON.stringify({ activity: "code", chat: "a", code: "b" })), { activity: "code", chat: "a", code: "b" });
  assert.deepEqual(parseLastView("nonsense"), { activity: "chat", chat: "", code: "" });
});

test("each tab keeps its own chat, and a link lands in the right tab", () => {
  const app = read("src/app.tsx");
  assert.match(app, /selection/u);
  assert.match(app, /chatKindOf\(/u, "opening a chat picks its tab from the chat");
  assert.match(app, /key=\{ompKind\}/u, "the two tabs do not share one view's state");
  const chats = read("src/components/chat/chats.tsx");
  assert.match(chats, /isChatChat\(/u, "the list is split by kind");
});

test("Chat has one ongoing conversation and never makes an empty chat by opening", () => {
  const chats = read("src/components/chat/chats.tsx");
  assert.match(chats, /autoSettleDays = chatTab \? null/u, "Chat topics are not settled by age");
  assert.match(chats, /!chatTab \|\| !chats \|\| selected \|\| freshTopic\.current|!chats \|\| selected \|\| freshTopic\.current/u, "the newest topic is picked when nothing is selected");
  assert.match(chats, /omp-chat-organize/u, "New topic settles the current one");
  assert.match(chats, /className="chat-new-topic"[^>]*disabled=\{creating\}/u, "a new topic can start while this one works");
  assert.deepEqual(topicsToPutAway(["here", "ongoing", "here", undefined], {}), ["here", "ongoing"]);
  assert.deepEqual(topicsToPutAway(["here", "ongoing"], { here: { working: true }, ongoing: { attention: true } }), [], "one that works, waits or asks goes on in the list");
  // A chat is created by nextChat.start, and startChat and the send path call it.
  assert.equal((chats.match(/nextChat\.start\(/gu) ?? []).length, 2, "only the two send paths create chats");
  assert.equal((read("src/components/chat/new-chat.tsx").match(/omp-chat-new/gu) ?? []).length, 1);
});

test("Code needs a project before the first message", () => {
  const chats = read("src/components/chat/chats.tsx");
  assert.match(chats, /needsProject = composing && !chatTab/u);
  assert.match(chats, /\(current \|\| composing\) && !needsProject &&/u, "no composer without a project");
  const html = renderToStaticMarkup(createElement(AddProject, { create() {}, folder() {}, clone() {}, github() {} }));
  for (const label of ["Open a folder", "New project", "Git URL", "GitHub"]) assert.match(html, new RegExp(label, "u"));
});

test("the Code start shows facts only", () => {
  const facts = projectFacts({ rules: "AGENTS.md" } as never, { git: { branch: "main", changes: { count: 2 } } } as never, 3);
  const html = renderToStaticMarkup(createElement(CodeStart, { project: "/home/me/demo", facts, recent: [], open() {} }));
  assert.match(html, /AGENTS\.md will be read/u);
  assert.match(html, /main, 2 uncommitted changes/u);
  assert.match(html, /3 saved project notes/u);
  assert.doesNotMatch(html, /Continue/u, "no recent sessions, no heading");
  const bare = renderToStaticMarkup(createElement(CodeStart, { project: "/x/y", facts: projectFacts(undefined, undefined, 0), recent: [], open() {} }));
  assert.match(bare, /No AGENTS\.md or CLAUDE\.md here/u);
  assert.doesNotMatch(bare, /Notes/u);
});

test("the Chat welcome is a general assistant's and mentions no project or code", () => {
  const html = renderToStaticMarkup(createElement(ChatWelcome, { draft() {} }));
  assert.match(html, /What can I help with\?/u);
  assert.doesNotMatch(html, /project|repo|code/iu);
  const next = renderToStaticMarkup(createElement(ChatWelcome, { draft() {}, again: true }));
  assert.match(next, /A new topic/u);
  assert.doesNotMatch(next, /Earlier topics/u, "says where the last one is only when it is there");
  assert.match(renderToStaticMarkup(createElement(ChatWelcome, { draft() {}, again: true, earlier: true })), /under Earlier topics/u);
});

test("the model and effort chosen in a tab stay for its next topic", () => {
  const kept = new Map<string, string>();
  Object.assign(globalThis, { localStorage: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => kept.set(key, value), removeItem: (key: string) => kept.delete(key) } });
  Object.assign(globalThis, { window: globalThis });
  const choice = { harness: "ryoni" as const, model: { provider: "pool", id: "free", thinking: ["low", "high"] }, effort: "low" };
  rememberChoice("chat", undefined, choice);
  assert.deepEqual(savedChoice("chat"), choice);
  assert.equal(savedChoice("code", "/work/shop"), undefined, "Code keeps its own");
  rememberChoice("code", "/work/shop", { ...choice, effort: "high" });
  assert.equal(savedChoice("code", "/work/shop")?.effort, "high");
  assert.equal(savedChoice("chat")?.effort, "low");
});

test("a bot conversation offers its commands after a slash, and a path or a sentence stays a message", () => {
  assert.deepEqual(matchBotCommands("/").map(item => item.name), ["goal", "new", "model", "remember", "copy", "hotkeys"]);
  assert.deepEqual(matchBotCommands("/mo").map(item => item.name), ["model"]);
  assert.equal(matchBotCommands("/e")[0].name, "new", "a name that holds the letters still matches, after those that start with them");
  for (const text of ["/home/neuro/notes.md", "/new thing", "hello /new", "", "/x"]) assert.deepEqual(matchBotCommands(text), [], text);
  assert.deepEqual(botCommand("/remember  likes tea "), { name: "remember", rest: "likes tea" });
  assert.deepEqual(botCommand(" /copy"), { name: "copy", rest: "" });
  for (const text of ["/goal ship it", "/new chat about lunch", "/home/neuro", "/unknown", "copy"]) assert.equal(botCommand(text), undefined, text);
});

test("/compact is offered on Ryoni only", () => {
  assert.ok(matchCommands([], "/compact", false, true).some(item => item.name === "compact"));
  assert.ok(!matchCommands([], "/compact", false, false).some(item => item.name === "compact"));
});

test("Ryoni is built in and first; other agents say where they run", () => {
  const groups = harnessGroups([{ id: "claude" }, { id: "ryoni" }, { id: "codex" }] as never);
  assert.deepEqual(groups.builtIn.map(row => row.id), ["ryoni"]);
  assert.deepEqual(groups.installed.map(row => row.id), ["claude", "codex"]);
  assert.equal(builtInLabel, "Built in");
  assert.equal(installedLabel, "Installed on this computer");
  assert.equal(runningIn("ryoni"), undefined);
  assert.match(runningIn("claude") ?? "", /^Running in Claude/u);
  assert.match(missingThere("claude"), /^Claude Code is a separate program on this computer\. Only Ryoni itself /u);
  assert.match(missingThere("acp"), /^This agent is a separate program/u);
});

test("the Code start names the path, branch and changes once", () => {
  const chats = read("src/components/chat/chats.tsx");
  assert.match(chats, /!chatTab && !\(welcome && activeProject\) && <OmpWorkspaceStatusStrip/u, "no strip repeats the start's own facts");
  assert.doesNotMatch(chats, /new-chat-branch/u, "the branch is not said again under the message box");
});

test("/goal says what it does in every harness, and takes a budget", () => {
  const goal = matchCommands([], "/goal").find(item => item.name === "goal");
  assert.equal(goal?.description, "Keep this chat working until a goal is done");
  assert.equal(matchCommands([], "/goal set")[0].input?.hint, "[--budget tokens] <objective>");
});

test("the goal row says what is going on and offers the one thing to do about it", () => {
  const goal = { id: "g", objective: "Build <the> parser", status: "active" as const, tokensUsed: 1200, round: 3 };
  const html = (change: object = {}, asking = false) => renderToStaticMarkup(createElement(GoalRow, { goal: { ...goal, ...change }, asking, disabled: false, action() {} }));
  assert.match(html(), /Working · round 3[\s\S]*aria-label="Pause goal"[\s\S]*aria-label="Clear goal"/u);
  assert.doesNotMatch(html(), /tokens|Resume goal/u, "tokens are only shown with a budget");
  assert.match(html({}, true), /data-waiting="true"[\s\S]*Waiting for you/u);
  assert.match(html({ status: "paused" }), /Paused[\s\S]*aria-label="Resume goal"/u);
  assert.match(html({ status: "paused", waiting: true, reason: "The name of the site" }), /Waiting for you[\s\S]*The name of the site/u);
  assert.match(html({ status: "budget-limited", tokenBudget: 1000 }), /Budget reached[\s\S]*Resume goal[\s\S]*1,200 of 1,000 tokens used/u);
  const needs = "The SSH username and the deploy path on the staging server";
  const row = (said?: string) => renderToStaticMarkup(createElement(GoalRow, { goal: { ...goal, status: "paused", waiting: true, reason: needs }, said, asking: false, disabled: false, action: () => {} }));
  assert.match(row(), /deploy path/);
  assert.doesNotMatch(row("I need the SSH username, plus the deploy path on the staging server, before I can go on."), /<p>/, "the answer above already says it");
  assert.equal(goalState({ ...goal, retryAt: 10_000 }, false, 0), "Trying again soon");
  assert.match(goalState({ ...goal, retryAt: 600_000 }, false, 0), /^Trying again at /u);
  assert.equal(goalState({ ...goal, retryAt: 10_000 }, false, 20_000), "Working · round 3");
});

test("a list whose last step was never ticked is done once the answer or the goal is", () => {
  type Detail = NonNullable<Parameters<typeof settledTodos>[0]>;
  const say = (role: "user" | "bot" | "event", rest = {}) => ({ id: role, role, text: "Done.", at: 1, ...rest });
  const todo = { activity: [{ id: "t", name: "todo", kind: "tool" as const, state: "complete" as const }] };
  const chat = (rest: Partial<Detail>, ...states: string[]) => ({ busy: false, messages: [say("user"), say("bot", todo), say("bot")],
    todoPhases: [{ name: "Tasks", tasks: states.map(status => ({ content: status, status })) }], ...rest }) as Detail;
  const left = (detail: Detail, stopped = false) => settledTodos(detail, stopped).flatMap(phase => phase.tasks).filter(task => task.status !== "completed").length;
  assert.equal(left(chat({}, "completed", "in_progress")), 0);
  assert.equal(left(chat({ busy: true }, "completed", "in_progress")), 1, "still at work");
  assert.equal(left(chat({ error: "Limit" }, "completed", "in_progress")), 1, "it broke");
  assert.equal(left(chat({}, "completed", "in_progress"), true), 1, "the owner stopped it");
  assert.equal(left(chat({ messages: [say("user"), say("bot", todo), say("user")] }, "in_progress")), 1, "nothing answered yet");
  assert.equal(left(chat({}, "completed", "pending")), 1, "a step nobody began may wait for the owner");
  const goal = [say("user"), say("bot", todo), say("event", { goalDone: { objective: "x", evidence: "y" } })];
  assert.equal(left(chat({ messages: goal }, "completed", "in_progress", "pending")), 0, "a finished goal leaves no open step");
  assert.equal(left(chat({ busy: true, messages: [...goal, say("user"), say("bot", todo)] }, "in_progress", "pending")), 2, "a new list is its own");
});

test("work in a chat can be deleted at every stage, with one control", () => {
  const task = (stage: string, flow: object = {}) => ({ id: "t", botId: "scout", title: "Fix the bar", status: "todo", action: "prompt",
    flow: { stage, goal: true, request: "Fix the bar", sourceChat: "ryoni://chat/one", tries: 0, log: [{ at: 1, kind: "created" }], ...flow } });
  function Cards({ row, inline }: { row: unknown; inline: boolean }) {
    return useChatTasks({ inline, sourceChat: "ryoni://chat/one", tasks: [row], roster: [], approvals: [], threads: [], draft: "", autoReply: false,
      call: async () => undefined, open() {}, quote() {}, returnToChat() {} } as never).assignments;
  }
  for (const inline of [true, false]) for (const row of [...["assign", "ready", "work", "check", "parts", "ask", "held", "done"].map(stage => task(stage)),
    task("ask", { log: [{ at: 1, kind: "failed", text: "It broke." }] }), task("done", { report: "All fixed." })]) {
    const html = renderToStaticMarkup(createElement(Cards, { row, inline }));
    // A finished report leaves the chat only. Everything else is gone for good.
    const kept = "report" in row.flow, label = kept ? /aria-label="Remove Fix the bar from this chat"/gu : /aria-label="Delete Fix the bar"/gu;
    assert.equal(html.match(label)?.length, 1, row.flow.stage);
    assert.equal(html.match(/Delete Fix|Remove Fix|Dismiss/gu)?.length, 1, "one control, not two");
  }
});

test("work that holds finished reports says so before it is deleted", () => {
  const part = (id: string, report?: string) => ({ id, flow: { stage: report ? "done" : "ask", parentId: "t", report } });
  assert.equal(lostReports([part("a"), part("b", "  ")] as never), "");
  assert.equal(lostReports([part("a", "One.")] as never), "1 report");
  assert.equal(lostReports([part("a", "One."), part("b"), part("c", "Two.")] as never), "2 reports");
  const card = read("src/components/chat-tasks.tsx");
  assert.match(card, /if \(running \|\| lost\) setConfirming\(true\)/u, "stopped work with reports asks too");
  assert.match(read("src/app.tsx"), /lostReports\(\[task, \.\.\.partsOf\(workspace, task\.id\)\]\)/u, "so does the task board");
});

test("a chat whose turn ended elsewhere is unread until it is opened", () => {
  const working = { a: { working: true }, b: { working: true } };
  assert.deepEqual(unreadChats([], working, { a: {}, b: { working: true } }, "c"), ["a"]);
  assert.deepEqual(unreadChats([], working, { a: {}, b: {} }, "a"), ["b"], "the open chat is read as it arrives");
  assert.deepEqual(unreadChats(["a", "b"], {}, {}, "a"), ["b"], "opening a chat reads it");
  const same = ["a"];
  assert.equal(unreadChats(same, { b: {} }, { b: { working: true } }, "c"), same, "nothing new keeps the same list");
});

test("a pin survives a snooze and a wake, keeps a chat from settling, and settling drops it", () => {
  const pinned = organizedState({}, "pin", 5)!;
  assert.equal(pinned.pinnedAt, 5);
  assert.equal(organizedState(pinned, "snooze", 6, 99)!.pinnedAt, 5);
  assert.equal(organizedState(organizedState(pinned, "snooze", 6, 99)!, "wake", 7)!.pinnedAt, 5);
  assert.equal(organizedState(pinned, "settle", 8)!.pinnedAt, undefined);
  assert.equal(organizedState(pinned, "unpin", 8)!.pinnedAt, undefined);
  assert.equal(organizedState({}, "bogus" as never, 1), undefined);
  const old = 1, now = 40 * 86_400_000;
  assert.equal(threadSection(old, {}, undefined, 1, now), "settled");
  assert.equal(threadSection(old, pinned, undefined, 1, now), "active");
});

test("Ctrl+click picks one chat at a time and Shift+click takes the run between", () => {
  const order = ["a", "b", "c", "d", "e"];
  assert.deepEqual(pickedChats([], order, "b", false), ["b"]);
  assert.deepEqual(pickedChats(["b"], order, "d", false), ["b", "d"]);
  assert.deepEqual(pickedChats(["b", "d"], order, "b", false), ["d"], "a second Ctrl+click drops it");
  assert.deepEqual(pickedChats(["b"], order, "d", true), ["b", "c", "d"]);
  assert.deepEqual(pickedChats(["d"], order, "a", true), ["d", "b", "c", "a"], "upwards too, and the clicked chat is where the next run starts");
  assert.deepEqual(pickedChats([], order, "c", true, "a"), ["a", "b", "c"], "with nothing picked the run starts at the open chat");
  assert.deepEqual(pickedChats([], order, "c", true, "gone"), ["c"], "an open chat that is not listed gives no run");
});

test("a bot conversation copies as Markdown with who spoke, and leaves events out", () => {
  const text = threadMarkdown("Nightly builds", "Scout", [
    { role: "user", text: "Why did the ARM image fail?\n", at: 1 },
    { role: "event", text: "Scout ran a task.", at: 2 },
    { role: "bot", text: "The linker ran out of memory.\n\n```sh\nmake -j2\n```", at: 3 },
    { role: "bot", text: "  ", at: 4 },
  ]);
  const [title, first, , second, answer, code] = text.split("\n\n");
  assert.equal(title, "# Nightly builds");
  assert.match(first, /^\*\*You\*\* · /);
  assert.match(second, /^\*\*Scout\*\* · /);
  assert.equal(answer, "The linker ran out of memory.");
  assert.equal(code, "```sh\nmake -j2\n```\n");
  assert.doesNotMatch(text, /ran a task/);
  assert.equal(threadMarkdown("", "Scout", []), "# Conversation\n");
});
