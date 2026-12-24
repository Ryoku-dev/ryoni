// Chat and Code are two tabs: which chat goes where, what each start says, and the words on the labels.
import { strict as assert } from "node:assert";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { chatKindOf, isChatChat } from "./src/chat/chat-kind";
import { parseLastView } from "./src/chat-recovery";
import { harnessGroups, missingThere, runningIn, builtInLabel, installedLabel } from "./src/harness/harness-labels";
import { AddProject, CodeStart, projectFacts } from "./src/components/chat/code-start";
import { ChatWelcome } from "./src/components/chat/new-chat";
import { matchCommands } from "./src/components/chat/commands";

const read = (path: string) => readFileSync(path, "utf8");

test("a chat with no project on Ryoni belongs to Chat, everything else to Code", () => {
  assert.equal(chatKindOf({ local: true, harness: "ryoni" }), "chat");
  assert.equal(chatKindOf({ local: false, harness: "ryoni" }), "code", "a project chat is Code");
  assert.equal(chatKindOf({ local: true, harness: "claude" }), "code", "another agent is Code");
  assert.equal(isChatChat({}), false);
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
  assert.match(renderToStaticMarkup(createElement(ChatWelcome, { draft() {}, again: true })), /A new topic/u);
});

test("/compact is offered on Ryoni only", () => {
  assert.ok(matchCommands([], "/compact", true, false, true).some(item => item.name === "compact"));
  assert.ok(!matchCommands([], "/compact", true, false, false).some(item => item.name === "compact"));
});

test("Ryoni is built in and first; other agents say where they run", () => {
  const groups = harnessGroups([{ id: "claude" }, { id: "ryoni" }, { id: "codex" }] as never);
  assert.deepEqual(groups.builtIn.map(row => row.id), ["ryoni"]);
  assert.deepEqual(groups.installed.map(row => row.id), ["claude", "codex"]);
  assert.equal(builtInLabel, "Built in");
  assert.equal(installedLabel, "Installed on this computer");
  assert.equal(runningIn("ryoni"), undefined);
  assert.match(runningIn("claude") ?? "", /^Running in Claude/u);
  assert.match(missingThere("claude"), /^Claude Code is a program installed on this computer\..*in Ryoni itself only\.$/u);
  assert.match(missingThere("acp"), /^This agent is a program/u);
});

test("the Code start names the path, branch and changes once", () => {
  const chats = read("src/components/chat/chats.tsx");
  assert.match(chats, /!chatTab && !\(welcome && activeProject\) && <OmpWorkspaceStatusStrip/u, "no strip repeats the start's own facts");
  assert.doesNotMatch(chats, /new-chat-branch/u, "the branch is not said again under the message box");
});
