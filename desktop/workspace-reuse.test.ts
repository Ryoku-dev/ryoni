// Copies of the workspace share the bot messages that did not change, so the copies the window keeps
// alive stop adding up to a copy of every message's text.
import { strict as assert } from "node:assert";
import test from "node:test";
import { reuseWorkspace } from "./src/workspace-reuse.ts";

const message = (id: string, text: string, at = 1) => ({ id, role: "bot", text, at }) as never;
const thread = (id: string, messages: unknown[]) => ({ id, botId: "builder", title: "A thread", messages, draft: "", files: [] }) as never;
const workspace = (threads: unknown[]) => ({ bots: [], threads, tasks: [], posts: [], runs: [], projects: [] }) as never;

test("an unchanged thread keeps the messages array the last copy had", () => {
  const first = workspace([thread("one", [message("m1", "hello"), message("m2", "again")])]);
  const next = workspace([thread("one", [message("m1", "hello"), message("m2", "again")])]);
  const reused = reuseWorkspace(first, next);
  assert.equal(reused.threads[0].messages, first.threads[0].messages);
  assert.notEqual(reused, next, "the copy itself is new, only its messages are shared");
});

test("a thread that only grew keeps every message it already had", () => {
  const first = workspace([thread("one", [message("m1", "hello"), message("m2", "again")])]);
  const next = workspace([thread("one", [message("m1", "hello"), message("m2", "again"), message("m3", "and more")])]);
  const grown = reuseWorkspace(first, next);
  assert.equal(grown.threads[0].messages.length, 3);
  assert.equal(grown.threads[0].messages[0], first.threads[0].messages[0]);
  assert.equal(grown.threads[0].messages[1], first.threads[0].messages[1]);
  assert.notEqual(grown.threads[0].messages, next.threads[0].messages);
});

test("a message that changed is taken from the new copy", () => {
  const first = workspace([thread("one", [message("m1", "hello"), message("m2", "again")])]);
  const next = workspace([thread("one", [message("m1", "hello"), message("m2", "a longer answer")])]);
  const reused = reuseWorkspace(first, next);
  assert.equal(reused.threads[0].messages[0], first.threads[0].messages[0]);
  assert.equal(reused.threads[0].messages[1], next.threads[0].messages[1]);
  assert.notEqual(reused.threads[0].messages[1], first.threads[0].messages[1]);
});

test("a thread deleted or added is taken as it comes", () => {
  const first = workspace([thread("one", [message("m1", "hello")])]);
  const next = workspace([thread("two", [message("m1", "hello")])]);
  const reused = reuseWorkspace(first, next);
  assert.equal(reused.threads[0], next.threads[0]);
});

test("the first copy has nothing to share with", () => {
  const next = workspace([thread("one", [message("m1", "hello")])]);
  assert.equal(reuseWorkspace(undefined, next), next);
});
