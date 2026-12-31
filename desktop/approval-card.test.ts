// One card design for a tool ask, and an Inbox that counts a chat stopped on a shell approval.
import { strict as assert } from "node:assert";
import test from "node:test";
import { toolRequest } from "./src/components/tool-request";
import { initialWorkspace } from "./src/fixtures";
import { answerWithFocus, askedLine, inboxItems, ownerAsked, runningWithoutApproval } from "./src/lib/inbox";
import { cardChanges } from "./src/lib/turn-changes";
import { readWaiting } from "./src/lib/use-waiting-chats";
import type { ConversationApproval } from "./src/conversation-tools-api";

test("a Ryoni tool without its own card reads as plain fields, not as a JSON blob", () => {
  const request = toolRequest("Allow tool: ryoni_tasks", 'Arguments: {"action":"create","botId":"scout","goal":"Check the build"}');
  assert.equal(request?.title, "Allow this action?");
  assert.deepEqual(request?.fields, [["Tool", "Checking assignments"], ["Action", "create"], ["Bot id", "scout"], ["Goal", "Check the build"]]);
  assert.equal(toolRequest("Allow tool: ryoni_tasks", "Arguments: not json"), undefined);
  const fetch = toolRequest("Allow tool: web_fetch", 'Arguments: {"url":"https://example.org/a"}');
  assert.equal(fetch?.title, "Allow this action?", "a tool outside Ryoni's own still gets the card with its one solid Allow");
  assert.deepEqual(fetch?.fields, [["Tool", "Reading a web page"], ["Url", "https://example.org/a"]]);
  assert.equal(fetch?.scope, "Allow this action in this chat");
  assert.equal(toolRequest("Allow tool: bash", "Arguments: npm run check")?.title, "Run this command?");
});

test("no parameter of an ask is shortened on its card", () => {
  const goal = "step ".repeat(200) + "LAST-WORD";
  const request = toolRequest("Allow tool: ryoni_tasks", "Arguments: " + JSON.stringify({ goal }));
  assert.equal(request?.fields.at(-1)?.[1], goal);
});

test("a chat stopped on a shell approval is an Inbox item, unless its approval is already one", () => {
  const workspace = initialWorkspace();
  const stopped = [{ id: "chat-1", title: "Keyboard navigation" }, { id: "chat-2", title: "News" }];
  const approval = { id: "a1", origin: { kind: "project", id: "chat-2", title: "News" }, target: "Lena", action: "tool" } as ConversationApproval;
  assert.deepEqual(inboxItems(workspace, [], stopped).map(item => item.kind + ":" + item.id), ["chat:chat-1", "chat:chat-2"]);
  assert.deepEqual(inboxItems(workspace, [approval], stopped).map(item => item.kind + ":" + item.id), ["approval:a1", "chat:chat-1"]);
});

test("waiting chats fetch the chat list only when the waiting set changes", async () => {
  let lists = 0, attention = ["a"];
  const call = (async (request: { op: string }) => {
    if (request.op === "omp-chats") { lists++; return { ompChats: [{ id: "a", title: "News" }, { id: "b", title: "Tax" }] }; }
    return { ompChatActivity: Object.fromEntries(attention.map(id => [id, { attention: true }])) };
  }) as never;
  const seen = { ids: "", list: [] as { id: string; title: string }[] };
  assert.deepEqual((await readWaiting(call, seen))?.map(chat => chat.title), ["News"]);
  await readWaiting(call, seen); await readWaiting(call, seen);
  assert.equal(lists, 1);
  attention = ["a", "b"];
  assert.equal((await readWaiting(call, seen))?.length, 2);
  assert.equal(lists, 2);
});

test("a chat that waits on an approval is not also listed as running, and the ask is said once", () => {
  const running = [{ id: "a", thread: "t1" }, { id: "b", thread: "t2" }, { id: "team", thread: undefined }];
  const approvals = [{ origin: { id: "t1" } }] as never;
  assert.deepEqual(runningWithoutApproval(running, approvals).map(row => row.id), ["b", "team"]);
  assert.equal(askedLine("Iris", "Weekly digest", "You asked: Weekly digest"), "Iris");
  assert.equal(askedLine("Iris", "Weekly digest"), "Iris \u00b7 asked by Weekly digest");
});

test("a failed answer clears the remembered focus row", async () => {
  const slot: { current?: { id: string; index: number } } = {};
  assert.equal(await answerWithFocus(slot, { id: "a1", index: 0 }, async () => false), false);
  assert.equal(slot.current, undefined);
  assert.equal(await answerWithFocus(slot, { id: "a1", index: 0 }, async () => true), true);
  assert.deepEqual(slot.current, { id: "a1", index: 0 });
});

test("the Inbox sub-line does not say the bot's name twice, and a bot ask says what the owner asked", () => {
  assert.equal(askedLine("Iris", "Iris \u203a Weekly digest"), "Iris \u00b7 asked by Weekly digest");
  assert.equal(askedLine("Iris", "Weekly digest"), "Iris \u00b7 asked by Weekly digest");
  assert.equal(askedLine("Lena", "Keyboard navigation"), "Lena \u00b7 asked by Keyboard navigation");
  assert.equal(askedLine("Lena", "Docs \u203a Setup"), "Lena \u00b7 asked by Docs \u203a Setup", "only the bot's own name is cut");
  assert.equal(ownerAsked([{ role: "user", text: "Clean up the\nbuild folder please" }, { role: "bot", text: "On it." }]), "You asked: Clean up the build folder please");
  assert.equal(ownerAsked([{ role: "bot", text: "Hi" }]), undefined);
  assert.equal(ownerAsked([{ role: "user", text: "x".repeat(200) }])?.length, 100);
  const handed = [{ role: "user", text: "Fix the login page" }, { role: "user", text: "Controller prompt for the worker", source: "agent" }];
  assert.equal(ownerAsked(handed), "You asked: Fix the login page", "a handed task's prompt is not what the owner typed");
  assert.equal(ownerAsked([{ role: "user", text: "Ship it", source: "agent" }], "Ship the release notes"), "You asked: Ship the release notes");
  assert.equal(ownerAsked([{ role: "user", text: "Message from Lena on Discord", source: "connector" }]), undefined, "someone else's message is never 'You asked'");
});

test("the card and the header count the same files", () => {
  const project = { count: 3, added: 47, removed: 0, files: [
    { path: "a.ts", added: 9, removed: 0 }, { path: "b.ts", added: 29, removed: 0 }, { path: "c.ts", added: 9, removed: 0 }] };
  const wrote = (path: string) => ({ role: "bot", activity: [{ name: "write", resultFile: path }] });
  const messages = [{ role: "user" }, wrote("/w/a.ts"), wrote("/w/b.ts"), { role: "user" }, wrote("/w/c.ts")];
  assert.equal(cardChanges(project, messages, "/w")?.count, 3, "the card names every file the header does");
  assert.equal(cardChanges(project, [...messages, { role: "user" }, { role: "bot", activity: [] }], "/w"), undefined, "a turn that wrote nothing shows no card");
});
