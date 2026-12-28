import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { approvalBlock, DECLINED_ACTION, DECLINED_CONVERSATION, isDenial } from "./src/denial";
import type { OmpActivity } from "../desktop/src/chat/transcript-api";
import { shortTitle } from "./src/chat/saved-chats";
import { titleFromPrompt } from "../desktop/src/model";
import { fitDetails } from "../desktop/src/lib/conversation-details";
import { checkpoint, interruptedChats, onlyTurn, recoveryAction } from "./src/harness/omp/recovery";
import { cutReply, leftReplying, noteReplying } from "./src/bot-replying";
import { childSessions, publicEntry, readOmpMessages, searchOmpMessages } from "./src/chat/saved-chats";
import { saveChatError, updateChatHarness } from "./src/harness/chat-state";
import { toolReceipt } from "./src/team-runtime";
import { madeFiles } from "../desktop/src/lib/turn-fold";
import { runResult } from "../desktop/src/lib/bot-runs";
import { newBot } from "../desktop/src/model";
import { applyTranscriptEvent, keepStopMark, nativeTranscript, transcriptEntry } from "./src/chat/transcript";
import { ompWorkspaceStatus } from "./src/projects/workspace-status";
import { initializeProject } from "./src/projects/projects";

test("a command that ran reports its exit code instead of a red failure", () => {
  const turn: { streamActivity: OmpActivity[] } = { streamActivity: [] };
  const ran = (id: string, command: string, exit: number) => {
    applyTranscriptEvent(turn, { type: "tool_execution_start", toolName: "bash", toolCallId: id, args: { command } });
    applyTranscriptEvent(turn, { type: "tool_execution_end", toolName: "bash", toolCallId: id, isError: exit !== 0,
      args: { command }, result: { content: [{ type: "text", text: exit ? `Command exited with code ${exit}` : "ok" }], details: { exitCode: exit } } });
  };
  ran("grep", "grep -rl orpheus ~/.config/ryoku", 1);
  ran("list", "ls ~/.local/state/ryoku/subshells", 2);
  // A failed build, a missing binary and a timeout ran, but they did not find nothing: they stay red.
  ran("build", "npm test", 1);
  ran("missing-bin", "nosuchtool --x", 127);
  ran("timeout", "grep -r x /", 124);
  // A tool that never ran has no exit code to report, and stays red with its reason.
  applyTranscriptEvent(turn, { type: "tool_execution_start", toolName: "bash", toolCallId: "missing", args: { command: "ryoku-shell bar list --json" } });
  applyTranscriptEvent(turn, { type: "tool_execution_end", toolName: "bash", toolCallId: "missing", isError: true,
    args: { command: "ryoku-shell bar list --json" }, result: { content: [{ type: "text", text: "command not found" }] } });
  const rows = turn.streamActivity;
  assert.deepEqual(rows.map(row => [row.summary, row.state, row.exit]), [
    ["grep -rl orpheus ~/.config/ryoku", "complete", 1], ["ls ~/.local/state/ryoku/subshells", "complete", 2],
    ["npm test", "error", undefined], ["nosuchtool --x", "error", undefined], ["grep -r x /", "error", undefined],
    ["ryoku-shell bar list --json", "error", undefined],
  ]);
  assert.equal(rows[0].error, undefined, "a command that found nothing has no failure line");
  assert.match(rows[5].error ?? "", /command not found/);
  assert.match(rows[3].error ?? "", /exited with code 1/);
  // A long command keeps its beginning, and the row is the verb plus the command.
  const long = `grep -rn "${"needle ".repeat(40)}" ~/.config/ryoku`;
  applyTranscriptEvent(turn, { type: "tool_execution_start", toolName: "bash", toolCallId: "long", args: { command: long } });
  applyTranscriptEvent(turn, { type: "tool_execution_end", toolName: "bash", toolCallId: "long", args: { command: long },
    result: { content: [{ type: "text", text: "1 hit" }], details: { exitCode: 0 } } });
  const kept = turn.streamActivity.at(-1)!.summary!;
  assert.ok(kept.startsWith("grep -rn \"needle") && kept.length <= 400, `kept ${kept.length} chars`);
});

test("a saved command that exited non-zero reads as a finished step after a reload", () => {
  const saved = (details?: object) => transcriptEntry({ type: "message", message: { role: "toolResult", toolCallId: "c1", toolName: "bash",
    isError: true, content: [{ type: "text", text: "total 8\n\nCommand exited with code 2" }], details } }, "t", 0);
  const ran = saved({ exitCode: 2 })?.value as OmpActivity;
  assert.deepEqual([ran.state, ran.exit, ran.error], ["complete", 2, undefined]);
  const missing = saved({ exitCode: 127 })?.value as OmpActivity;
  assert.deepEqual([missing.state, missing.exit], ["error", undefined], "a missing binary stays red after a reload");
  // Without an exit code the tool never ran, so it stays a failure with its reason.
  assert.equal((saved()?.value as OmpActivity).state, "error");
});

test("a chat's list title is short, at a word boundary, and short prompts stay as written", () => {
  assert.equal(shortTitle("Fix the login bug"), "Fix the login bug");
  assert.equal(shortTitle("Fix the login bug. Then also check the sign-up form and the reset page."), "Fix the login bug");
  const long = shortTitle("Please review every file in the settings folder and tell me which of them still use the old colour tokens");
  assert.ok(long.length <= 40, long);
  assert.equal(long, "Please review every file in the settings");
  assert.equal(shortTitle("x".repeat(90)).length, 40);
  assert.equal(shortTitle("First line here\nsecond line"), "First line here");
});

test("a Stop press while an approval waits is not shown as denied by the owner", () => {
  assert.equal(approvalBlock("deny", false), DECLINED_ACTION);
  assert.equal(approvalBlock("deny", true), DECLINED_ACTION);
  assert.equal(approvalBlock("allow", false), undefined);
  const stopped = approvalBlock("allow", true);
  assert.ok(stopped && !isDenial(stopped));
  const row = transcriptEntry({ type: "message", message: { role: "toolResult", toolCallId: "s1", toolName: "bash",
    isError: true, content: [{ type: "text", text: stopped }] } }, "t", 0)?.value as OmpActivity;
  assert.deepEqual([row.state, row.denied], ["error", undefined]);
});

test("a step stopped while it waited for approval is cancelled, with no error text", () => {
  const row = transcriptEntry({ type: "message", message: { role: "toolResult", toolCallId: "s2", toolName: "bash",
    isError: true, content: [{ type: "text", text: "Operation aborted" }] } }, "t", 0)?.value as OmpActivity;
  assert.deepEqual([row.state, row.error, row.denied], ["cancelled", undefined, undefined]);
});

test("a command stopped mid-run reads Interrupted, not Failed", () => {
  const row = transcriptEntry({ type: "message", message: { role: "toolResult", toolCallId: "s3", toolName: "bash",
    isError: true, content: [{ type: "text", text: "Command aborted" }] } }, "t", 0)?.value as OmpActivity;
  assert.deepEqual([row.state, row.error, row.denied], ["cancelled", undefined, undefined]);
});

test("a command step carries the end of what it printed, and a declined one carries nothing", () => {
  const saved = (text: string, extra: object = { details: { exitCode: 1 } }) => transcriptEntry({ type: "message", message: { role: "toolResult", toolCallId: "o1", toolName: "bash",
    content: [{ type: "text", text }], ...extra } }, "t", 0)?.value as OmpActivity;
  assert.equal(saved("FAIL src/menu.test.ts\n  expected 2, got 3\n").output, "FAIL src/menu.test.ts\n  expected 2, got 3");
  const long = saved(Array.from({ length: 900 }, (_, index) => `line ${index + 1}`).join("\n")).output!;
  assert.ok(long.length <= 4001 && long.startsWith("…line ") && long.endsWith("line 900"), "a long run keeps its last whole lines");
  assert.equal(saved(DECLINED_ACTION, { isError: true }).output, undefined);
  assert.equal(saved("Command aborted", { isError: true }).output, undefined);
  assert.equal(saved("", { details: { exitCode: 0 } }).output, undefined);
  assert.equal(saved("1 failed\n\n\n[took 2.43s]\n[ended by exit/errexit]\n\n[exit code 1]").output, "1 failed", "OMP's closing notes are not output");
  assert.equal(saved("[took 0.1s]\n[exit code 0]").output, undefined);
  assert.equal(saved("[exit code 1] is what it printed\nmore").output, "[exit code 1] is what it printed\nmore");
});

test("the declined text tells the model to stop and ask", () => {
  for (const text of [DECLINED_ACTION, DECLINED_CONVERSATION]) assert.match(text, /stop and ask the user/i);
});

test("a command the owner denied is a denied step with no instruction text", () => {
  const saved = (text: string) => transcriptEntry({ type: "message", message: { role: "toolResult", toolCallId: "d1", toolName: "bash",
    isError: true, content: [{ type: "text", text }] } }, "t", 0)?.value as OmpActivity;
  for (const text of [DECLINED_ACTION, DECLINED_CONVERSATION, "The user declined this action.",
    "The user did not approve this conversation action. Do not retry it without a new user request."]) {
    const row = saved(text);
    assert.deepEqual([row.state, row.denied, row.error], ["denied", true, undefined], text);
  }
  assert.equal(saved("command not found").state, "error");
});

test("a refused step is not counted as done anywhere", () => {
  const turn: { streamActivity: OmpActivity[] } = { streamActivity: [] };
  applyTranscriptEvent(turn, { type: "tool_execution_start", toolName: "write", toolCallId: "w1", args: { path: "/w/notes.md" } });
  applyTranscriptEvent(turn, { type: "tool_execution_end", toolName: "write", toolCallId: "w1", isError: true,
    args: { path: "/w/notes.md" }, result: { content: [{ type: "text", text: DECLINED_ACTION }] } });
  const rows = turn.streamActivity;
  assert.deepEqual(madeFiles(rows), [], "no file was made");
  assert.equal(toolReceipt(rows), "write · denied × 1", "Controller is not told it ran");
  assert.doesNotMatch(runResult(newBot(), rows), /wrote|edited/i);
});

test("a chat whose last turn broke says so until something runs", async () => {
  const id = "00000000-0000-4000-8000-00000000f001";
  const entry = { id, cwd: "/w", title: "Broken", path: "/w/x.jsonl", updated: 1 };
  assert.equal(publicEntry(entry).failed, undefined, "Ryoni knows nothing of it");
  await updateChatHarness(id, { harness: "ryoni" });
  assert.equal(publicEntry(entry).failed, undefined);
  saveChatError(id, "The model did not answer.");
  assert.equal(publicEntry(entry).failed, true);
  saveChatError(id);
  assert.equal(publicEntry(entry).failed, undefined);
});

test("the engine and the desktop make the same chat title", () => {
  for (const prompt of [
    "Which heading do I prefer for my weekly report? Give just the heading.",
    "Review Menu.tsx and preserve focus on Escape.\nThen check the shortcut.",
    "Would you review the highlighted change to the navigation menu?",
    "Fix the login bug. Then also check the sign-up form.", "x".repeat(90), "🎨".repeat(70),
  ]) assert.equal(titleFromPrompt(prompt), shortTitle(prompt));
  assert.equal(titleFromPrompt("Would you review the highlighted change to the navigation menu?"), "Would you review the highlighted change");
  assert.equal(titleFromPrompt("Fix the login bug."), "Fix the login bug");
  assert.equal(titleFromPrompt("Write a line for our shop door with the opening hours on it"), "Write a line for our shop door");
  assert.equal(titleFromPrompt("Make every test pass and add a CHANGELOG.md entry for the release"), "Make every test pass");
  assert.equal(titleFromPrompt("Read https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide and explain closures"), "Read developer.mozilla.org and explain");
  assert.equal(titleFromPrompt("Read https://www.example.com/a/very/long/path/to/the/article.html?x=1. Then sum it up"), "Read example.com");
  assert.equal(titleFromPrompt("What do I need for the"), "What do I need for the", "what the owner wrote whole stays as it is");
  assert.ok(!titleFromPrompt("Would you review the highlighted change to the navigation menu?").includes("…"));
});

test("subagent lifecycle and nested tools retain the assignment and provider under a single task", () => {
  const turn: { streamActivity: OmpActivity[] } = { streamActivity: [] };
  const tool = { toolName: "task", toolCallId: "dispatch" };
  const child = { id: "CheckFocus", agent: "task", parentToolCallId: "dispatch" };
  applyTranscriptEvent(turn, { type: "tool_execution_start", ...tool,
    args: { tasks: [{ name: child.id, agent: "task", task: "Check tab order" }] } });
  applyTranscriptEvent(turn, { type: "subagent_lifecycle", payload: { ...child, status: "started" } });
  applyTranscriptEvent(turn, { type: "subagent_event", payload: { ...child, event: {
    type: "tool_execution_start", toolName: "read", toolCallId: "file", args: { path: "menu.tsx" }, model: { provider: "local" },
  } } });
  applyTranscriptEvent(turn, { type: "tool_execution_end", ...tool, result: { details: { progress: [child] } } });
  applyTranscriptEvent(turn, { type: "subagent_lifecycle", payload: { ...child, status: "completed" } });
  assert.equal(turn.streamActivity.length, 1);
  const agents = turn.streamActivity[0].children!;
  assert.equal(agents.length, 1);
  assert.equal(agents[0].name, "CheckFocus");
  assert.equal(agents[0].summary, "Check tab order");
  assert.equal(agents[0].state, "complete");
  assert.equal(agents[0].provider, "local");
  assert.equal(agents[0].children?.[0].summary, "menu.tsx");
});

test("a saved file result keeps its path after the tool completes", () => {
  const path = "reports/weekly report.md";
  const [reply] = nativeTranscript([
    { role: "assistant", content: [{ type: "toolCall", id: "write-1", name: "write", arguments: { path } }] },
    { role: "toolResult", toolName: "write", toolCallId: "write-1", content: [{ type: "text", text: "Saved" }] },
  ], "fixture");
  assert.equal(reply.activity?.[0].state, "complete");
  assert.equal(reply.activity?.[0].resultFile, path);
  assert.equal(reply.activity?.[0].touched, path);
  const [reading] = nativeTranscript([
    { role: "assistant", content: [{ type: "toolCall", id: "read-1", name: "read", arguments: { path: "/srv/notes/a.md" } }] },
    { role: "toolResult", toolName: "read", toolCallId: "read-1", content: [{ type: "text", text: "x" }] },
  ], "fixture");
  assert.equal(reading.activity?.[0].touched, "/srv/notes/a.md");
  assert.equal(reading.activity?.[0].resultFile, undefined, "a read file gets no action buttons");
});

test("lineage includes only validated OMP descendants and pages backwards without duplicates", async t => {
  const dir = await mkdtemp(join(tmpdir(), "ryoni-lineage-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const parent = join(dir, "chat.jsonl");
  const folder = join(dir, "chat");
  const worker = join(folder, "CheckFocus.jsonl");
  await mkdir(join(folder, "CheckFocus"), { recursive: true });
  const header = { type: "session", forkTrigger: "task", parentSession: parent };
  const rows = Array.from({ length: 140 }, (_, i) => ({ type: "message", id: "turn-" + i,
    parentId: i ? "turn-" + (i - 1) : null, message: { role: "user", content: "Check item " + i } }));
  await writeFile(worker, [header, { type: "model_change", model: "example/nested/model" }, ...rows].map(row => JSON.stringify(row)).join("\n"));
  await writeFile(join(folder, "CheckFocus", "Nested.jsonl"), JSON.stringify({ ...header, parentSession: worker }));
  await writeFile(join(folder, "Other.jsonl"), JSON.stringify({ ...header, parentSession: "elsewhere" }));
  await writeFile(join(folder, "Fork.jsonl"), JSON.stringify({ ...header, forkTrigger: "fork" }));
  await symlink(worker, join(folder, "Alias.jsonl"));
  const lineage = await childSessions(parent);
  assert.deepEqual([...lineage.keys()], ["CheckFocus", "Nested"]);
  assert.equal(lineage.get("Nested")?.agent.parentId, "CheckFocus");
  assert.equal(lineage.get("CheckFocus")?.agent.model?.id, "nested/model");
  assert.equal(lineage.get("CheckFocus")?.agent.assignment, "Check item 0");
  const recent = await readOmpMessages(worker);
  const older = await readOmpMessages(worker, undefined, recent[0].id);
  assert.equal(recent.length, 120);
  assert.deepEqual([...older, ...recent].map(row => row.id), rows.map(row => row.id));
  assert.deepEqual(await readOmpMessages(worker, undefined, "unknown"), []);
});

test("server detection finds a listener by process ownership outside the project and excludes unrelated listeners", async t => {
  if (process.platform !== "linux") return t.skip("Linux process ownership");
  try { execFileSync("ss", ["-V"]); } catch { return t.skip("ss is unavailable"); }
  const project = await mkdtemp(join(tmpdir(), "ryoni-project-"));
  const server = createServer();
  t.after(async () => { if (server.listening) server.close(); await rm(project, { recursive: true, force: true }); });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const owned = await ompWorkspaceStatus(project, true, process.pid);
  assert.equal(owned.ports.find(item => item.port === address.port)?.agent, true);
  const unrelated = await ompWorkspaceStatus(project);
  assert.ok(!unrelated.ports.some(item => item.port === address.port));
  const closed = once(server, "close");
  server.close();
  await closed;
  const stopped = await ompWorkspaceStatus(project, false, process.pid);
  assert.ok(!stopped.ports.some(item => item.port === address.port));
});

test("recovery only resumes the exact interrupted goal and never duplicates an active session", () => {
  const interrupted = { goalId: "goal-A", agents: ["CheckFocus"], attempts: 1 };
  const paused = { id: "goal-A", status: "paused" };
  assert.equal(recoveryAction(interrupted, paused, false), "resume");
  assert.equal(recoveryAction(interrupted, paused, true), undefined);
  assert.equal(recoveryAction(interrupted, { ...paused, id: "goal-B" }, false), undefined);
  assert.equal(recoveryAction(interrupted, { ...paused, status: "budget-limited" }, false), undefined);
  assert.equal(recoveryAction(interrupted, { ...paused, status: "active" }, false), undefined);
  assert.equal(recoveryAction(interrupted, undefined, false), undefined);
  const agentsOnly = { agents: interrupted.agents, attempts: 1 };
  assert.equal(recoveryAction(agentsOnly, undefined, false), "revive");
  assert.equal(recoveryAction(agentsOnly, paused, false), undefined);
  assert.equal(recoveryAction({ agents: [], attempts: 1 }, undefined, false), undefined);
});

test("conversation details return as space opens, keeping live work and the last visible section", () => {
  const sections = { goal: 84, tasks: 90, agents: 120, servers: 80, project: 52, lineage: 50, usage: 36 };
  assert.deepEqual(fitDetails(sections, 512), []);
  assert.deepEqual(fitDetails(sections, 426), ["usage", "lineage"]);
  assert.deepEqual(fitDetails(sections, 374), ["usage", "lineage", "project"]);
  assert.deepEqual(fitDetails(sections, 110), ["usage", "lineage", "project", "servers"]);
  assert.deepEqual(fitDetails({ project: 130 }, 40), []);
  assert.deepEqual(fitDetails({ ...sections, agents: 0, tasks: 0 }, 302), []);
  assert.deepEqual(fitDetails(sections, 512), []);
});

test("Stop while a conversation approval waits is not a denial", async () => {
  const { approveConversationAction, pendingConversationApprovals } = await import("./src/conversation-approvals");
  const stop = new AbortController();
  const asked = approveConversationAction({ action: "assign", origin: { kind: "project", id: "stop-test", title: "Stop" }, summary: "Assign" } as never, stop.signal);
  while (!pendingConversationApprovals().length) await new Promise(resolve => setTimeout(resolve, 5));
  stop.abort();
  const error = await asked.then(() => undefined, (failure: Error) => failure);
  assert.ok(error, "the action does not run");
  assert.equal(isDenial(error.message), false, "and the row does not say Denied by you");
});

test("reading the owner's other chats asks nothing under Full access, and asks every time otherwise", async () => {
  const { answerConversationApproval, approveConversationAction, pendingConversationApprovals } = await import("./src/conversation-approvals");
  const read = (id: string, target: string, fullAccess: boolean) => approveConversationAction(
    { action: "read", origin: { kind: "project", id, title: "Chat", fullAccess }, target, detail: "Share up to 8 messages." }, new AbortController().signal);
  /** Answers every question this read asks and returns how many there were. */
  const asked = async (allow: boolean, ...input: Parameters<typeof read>) => {
    let done = false, count = 0;
    const run = read(...input).then(() => "read", () => "refused").finally(() => { done = true; });
    while (!done) {
      for (const row of pendingConversationApprovals()) { count++; await answerConversationApproval(row.id, allow); }
      await new Promise(resolve => setTimeout(resolve, 2));
    }
    return [count, await run];
  };
  assert.deepEqual(await asked(false, "full", "Local › Supplier email", true), [0, "read"]);
  assert.deepEqual(await asked(false, "ask", "Local › Supplier email", false), [1, "refused"], "a no is not remembered as a yes");
  assert.deepEqual(await asked(true, "ask", "Local › Supplier email", false), [1, "read"]);
  // The request names a chat by its title only, so a kept yes would open every chat of that title.
  assert.deepEqual(await asked(false, "ask", "Local › Supplier email", false), [1, "refused"], "a yes is for one read");
});

test("a new project folder starts on main with a basic .gitignore and no commit", async () => {
  const parent = await mkdtemp(join(tmpdir(), "ryoni-new-project-"));
  try {
    const path = await initializeProject(parent, "fresh");
    const git = (...args: string[]) => execFileSync("git", ["-C", path, ...args], { encoding: "utf8" }).trim();
    assert.equal(git("symbolic-ref", "--short", "HEAD"), "main");
    assert.match(await readFile(join(path, ".gitignore"), "utf8"), /^node_modules\/$[\s\S]*^\.env$/m);
    assert.equal(git("rev-list", "--all", "--count"), "0");
    assert.equal(git("status", "--porcelain"), "?? .gitignore");
  } finally { await rm(parent, { recursive: true, force: true }); }
});

test("a failure the same step later got past stops reading red, and raw tool text is put in plain words", () => {
  const call = (id: string, name: string, args: object) => ({ type: "toolCall", id, name, arguments: args });
  const result = (id: string, name: string, text: string, isError: boolean) => ({ role: "toolResult", toolName: name, toolCallId: id, isError, content: [{ type: "text", text }] });
  const [reply] = nativeTranscript([
    { role: "assistant", content: [call("a", "bash", { command: "ls build" }), call("b", "bash", { command: "ls build" }), call("c", "ryoni_doctor", { action: "findings" })] },
    result("a", "bash", "ls: cannot access", true), result("b", "bash", "app.js", false),
    result("c", "ryoni_doctor", "No system check is saved yet. Use check.", true),
  ], "fixture");
  const [first, retry, doctor] = reply.activity ?? [];
  assert.deepEqual([first.state, first.error, retry.state], ["complete", undefined, "complete"]);
  assert.deepEqual([doctor.state, doctor.error], ["error", "No system check has been run yet."]);
});

test("a Prowl lookup the model fixed on the next try stops reading red, and its raw error is put in plain words", () => {
  const call = (id: string, args: object) => ({ type: "toolCall", id, name: "ryoni_prowl", arguments: args });
  const result = (id: string, text: string, isError: boolean) => ({ role: "toolResult", toolName: "ryoni_prowl", toolCallId: id, isError, content: [{ type: "text", text }] });
  const raw = 'error: peek target must be file:line or file:start-end (got "pomodoro.py")';
  const [alone] = nativeTranscript([
    { role: "assistant", content: [call("a", { action: "peek", query: "pomodoro.py" })] }, result("a", raw, true),
  ], "fixture");
  assert.equal(alone.activity?.[0].state, "error");
  assert.doesNotMatch(alone.activity?.[0].prowl?.error ?? "", /peek target/, "the owner reads the tool's own wording");
  assert.match(alone.activity?.[0].prowl?.error ?? "", /file and a line/);
  const [fixed] = nativeTranscript([
    { role: "assistant", content: [call("a", { action: "peek", query: "pomodoro.py" }), call("b", { action: "peek", query: "pomodoro.py:18-18" })] },
    result("a", raw, true), result("b", "18: def start():", false),
  ], "fixture");
  assert.deepEqual(fixed.activity?.map(row => row.state), ["complete", "complete"]);
  assert.equal(fixed.activity?.[0].prowl?.error, undefined);
  const [other] = nativeTranscript([
    { role: "assistant", content: [call("a", { action: "peek", query: "missing.py:3" }), call("b", { action: "peek", query: "pomodoro.py:18" })] },
    result("a", "error: no such file missing.py", true), result("b", "18: def start():", false),
  ], "fixture");
  assert.deepEqual(other.activity?.map(row => row.state), ["error", "complete"], "a peek of another file does not clear this one's failure");
});

test("searching saved chats finds what was said, not what a tool printed, and stops at its time limit", async t => {
  const dir = await mkdtemp(join(tmpdir(), "ryoni-said-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const save = async (name: string, rows: object[]) => {
    const path = join(dir, name + ".jsonl");
    await writeFile(path, [{ type: "session", id: name }, ...rows.map((row, at) => ({ type: "message", id: `${name}-${at}`, parentId: at ? `${name}-${at - 1}` : null, message: row }))]
      .map(row => JSON.stringify(row)).join("\n"));
    return { id: name, title: "Chat " + name, cwd: "/work", updated: name.length, path };
  };
  const asked = await save("asked", [{ role: "user", content: "How do I rotate the Falcon key?", timestamp: 1 }, { role: "assistant", content: [{ type: "text", text: "Ask the vault." }] }]);
  const answered = await save("answered-later", [{ role: "user", content: "What is the plan?", timestamp: 2 },
    { role: "assistant", content: [{ type: "text", text: "First the bridge.\nThen she said \"falcon two\" and left." }] }]);
  const printed = await save("printed", [{ role: "user", content: "List the files", timestamp: 3 },
    { role: "toolResult", toolCallId: "call-1", toolName: "bash", content: [{ type: "text", text: "falcon.txt" }] }]);
  const all = [asked, answered, printed];

  const found = await searchOmpMessages("Falcon", 8000, all);
  assert.deepEqual(found.hits.map(hit => hit.chatId), ["answered-later", "asked"], "newest first, and a tool's output is not a message");
  assert.equal(found.partial, undefined);
  assert.equal(found.hits[1].text, "…w do I rotate the Falcon key?", "the line starts just before the words, so a narrow row still shows them");
  const prompt = (await readOmpMessages(answered.path)).find(message => message.role === "user")?.promptId;
  assert.ok(prompt);
  assert.equal(found.hits[0].prompt, prompt, "an answer opens at the message that asked for it");

  const quoted = await searchOmpMessages('said "falcon two"', 8000, all);
  assert.deepEqual(quoted.hits.map(hit => hit.chatId), ["answered-later"]);
  assert.match(quoted.hits[0].text, /Then she said "falcon two" and left\./);
  assert.deepEqual((await searchOmpMessages("fa", 8000, all)).hits, [], "two letters are not searched");
  assert.deepEqual(await searchOmpMessages("falcon", 0, all), { hits: [], partial: true });

  // Many chats are read in growing batches, several at a time. The order stays newest first across them.
  const many = await Promise.all(Array.from({ length: 330 }, async (_, at) => ({ ...await save(`many-${at}`, [{ role: "user", content: [3, 45, 150, 329].includes(at) ? "Where is the heron ledger?" : "Nothing here", timestamp: at }]), updated: at })));
  const spread = await searchOmpMessages("heron ledger", 8000, many);
  assert.deepEqual(spread, { hits: [329, 150, 45, 3].map(at => ({ chatId: `many-${at}`, title: `Chat many-${at}`, cwd: "/work", prompt: spread.hits.find(hit => hit.chatId === `many-${at}`)?.prompt, text: "Where is the heron ledger?" })) });
});

test("a reply that Stop cut stays marked as stopped when the chat is read again", () => {
  const user = (text: string) => ({ role: "user", content: [{ type: "text", text }], timestamp: 1 });
  const reply = (text: string, stopReason = "stop") => ({ role: "assistant", content: text ? [{ type: "text", text }] : [], stopReason, timestamp: 2 });
  const marks = (rows: unknown[]) => nativeTranscript(rows, "fixture").map(message => !!message.stopped);
  assert.deepEqual(marks([user("count"), reply("One two", "aborted")]), [false, true], "the words that arrived carry the mark");
  assert.deepEqual(marks([user("count"), reply("", "aborted")]), [true], "a reply stopped before any word marks the message it was for");
  assert.deepEqual(marks([user("count"), reply("One two three")]), [false, false], "a finished reply has none");
  assert.deepEqual(marks([reply("", "aborted")]), [], "a mark with nothing to sit on is dropped");
});

test("OMP's own list of a resumed chat gets the stop mark back from the saved chat", async t => {
  const dir = await mkdtemp(join(tmpdir(), "ryoni-stopped-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "chat.jsonl");
  const said = [
    { role: "user", content: [{ type: "text", text: "inspect it" }], timestamp: 1 },
    { role: "assistant", content: [{ type: "text", text: "I'll check." }, { type: "toolCall", id: "a", name: "bash", arguments: { command: "sleep 4" } }], stopReason: "toolUse", timestamp: 2 },
    { role: "toolResult", toolName: "bash", toolCallId: "a", isError: true, content: [{ type: "text", text: "[aborted]" }] },
    { role: "assistant", content: [], stopReason: "aborted", errorMessage: "Interrupted by user", timestamp: 3 },
  ];
  // What a restart of the engine adds after the turn.
  const rows = [...said.map(message => ({ type: "message", message })), { type: "custom", customType: "session_exit" }, { type: "custom", customType: "session_activation" }]
    .map((row, at) => ({ ...row, id: "row-" + at, parentId: at ? "row-" + (at - 1) : null }));
  await writeFile(path, [{ type: "session" }, ...rows].map(row => JSON.stringify(row)).join("\n"));
  const saved = await readOmpMessages(path);
  assert.equal(saved.at(-1)?.stopped, true, "the saved chat marks the turn");
  // OMP leaves the wordless reply out of the list it hands over once the chat is resumed.
  const live = nativeTranscript(said.slice(0, 3), "fixture");
  assert.equal(live.at(-1)?.stopped, undefined);
  assert.equal(keepStopMark(live, saved).at(-1)?.stopped, true);
  assert.equal(keepStopMark(nativeTranscript(said.slice(0, 1), "fixture"), []).at(-1)?.stopped, undefined, "nothing saved, nothing marked");
});

test("a command that Stop ended while it ran reads as stopped, not failed, and keeps what it printed", () => {
  const call = (id: string, command: string) => ({ type: "toolCall", id, name: "bash", arguments: { command } });
  const result = (id: string, text: string, isError = true) => ({ role: "toolResult", toolName: "bash", toolCallId: id, isError, timestamp: 9_000, durationMs: 6_000, content: [{ type: "text", text }] });
  const [reply] = nativeTranscript([
    { role: "assistant", content: [call("a", "sleep 600"), call("b", "npm run build"), call("c", "npm test"), call("d", "ls"), call("e", "echo Command aborted")] },
    result("a", "Command aborted"), result("b", "building\n\n\nCommand aborted"), result("c", "41 passed\n\n[aborted]"), result("d", "Operation aborted"),
    result("e", "Command aborted", false),
  ], "fixture");
  const [quiet, loud, omp, waiting, said] = reply.activity ?? [];
  assert.deepEqual([quiet.state, quiet.startedAt, quiet.error, quiet.output], ["cancelled", 3_000, undefined, undefined]);
  assert.deepEqual([loud.state, loud.startedAt, loud.error, loud.output], ["cancelled", 3_000, undefined, "building"], "Ryoni's own harness ends the output with its mark");
  assert.deepEqual([omp.state, !!omp.startedAt, omp.error, omp.output], ["cancelled", true, undefined, "41 passed"], "OMP ends it with another");
  assert.deepEqual([waiting.state, waiting.startedAt, waiting.output], ["cancelled", undefined, undefined], "a step that was still waiting never ran");
  assert.deepEqual([said.state, said.output], ["complete", "Command aborted"], "a command that printed the words itself and ended well is untouched");

  const turn: { streamActivity: OmpActivity[] } = { streamActivity: [] };
  applyTranscriptEvent(turn, { type: "tool_execution_start", toolName: "bash", toolCallId: "live", args: { command: "npm test" } });
  applyTranscriptEvent(turn, { type: "tool_execution_end", toolName: "bash", toolCallId: "live", isError: true,
    result: { content: [{ type: "text", text: "41 passed\n\n[aborted]" }], isError: true } });
  const [live] = turn.streamActivity;
  assert.deepEqual([live.state, !!live.startedAt, live.error, live.output], ["cancelled", true, undefined, "41 passed"], "the row on screen while the chat is open says the same");
});

test("a plain turn the engine did not finish is remembered, and is not one to start again", () => {
  checkpoint("chat-plain-turn", undefined, [], true);
  checkpoint("chat-with-goal", "goal-A", [], true);
  const found = new Map(interruptedChats());
  assert.equal(found.get("chat-plain-turn")?.turn, true, "the record outlives the engine");
  assert.equal(onlyTurn(found.get("chat-plain-turn")!), true, "the chat says it was cut short");
  assert.equal(onlyTurn(found.get("chat-with-goal")!), false, "a goal goes on by itself, as before");
  checkpoint("chat-plain-turn", undefined, []);
  checkpoint("chat-with-goal", undefined, []);
  assert.deepEqual(interruptedChats().map(([id]) => id), [], "a turn that ended leaves nothing behind");
  const [reply] = nativeTranscript([
    { role: "assistant", content: [{ type: "toolCall", id: "a", name: "bash", arguments: { command: "npm test" } }] },
    { role: "toolResult", toolName: "bash", toolCallId: "a", isError: true, content: [{ type: "text", text: "Previous OMP process exited before this tool returned; its outcome is unknown." }] },
  ], "fixture");
  assert.equal(reply.activity?.[0].error, "Ryoni restarted while this ran, so its result is not known.", "the step that was running says so in the owner's words");
});

test("a bot chat whose reply the engine cut gets a line under the message nothing answered", () => {
  assert.deepEqual(leftReplying(), [], "a new profile left nothing");
  noteReplying(["thread-a", "thread-b"]);
  assert.deepEqual(leftReplying(), ["thread-a", "thread-b"], "the note outlives the engine");
  noteReplying([]);
  assert.deepEqual(leftReplying(), []);
  const asked = { id: "u", role: "user" as const, text: "ship it", at: 1 };
  const cut = cutReply({ id: "thread-a", messages: [asked] }, 5);
  assert.deepEqual(cut?.messages.map(message => [message.role, message.failed, message.text, message.at]),
    [["user", undefined, "ship it", 1], ["event", true, "Ryoni restarted before this was answered.", 5]]);
  assert.equal(cutReply({ messages: [asked, { id: "s", role: "event" as const, failed: true, text: "Bot turn stopped.", at: 2 }] }), undefined, "a reply that was stopped already says so");
  assert.equal(cutReply({ messages: [asked, { id: "b", role: "bot" as const, text: "Done.", at: 2 }] }), undefined, "an answered message gets nothing");
  assert.equal(cutReply({ messages: [] }), undefined);
});
