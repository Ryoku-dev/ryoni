// A workspace copy reuses everything in the previous one that did not change, so the copies the
// window keeps around stop adding up to a copy of every bot, thread, task and message.
import { strict as assert } from "node:assert";
import test from "node:test";
import { shareWorkspace } from "./src/workspace-reuse.ts";

const message = (id: string, text: string, at = 1) => ({ id, role: "bot", text, at }) as never;
const thread = (id: string, messages: unknown[]) => ({ id, botId: "builder", title: "A thread", messages, layout: { rows: 2 } }) as never;
const bot = (id: string, name: string) => ({ id, name, project: "/work/atlas" }) as never;
const workspace = (threads: unknown[], bots: unknown[] = [], tasks: unknown[] = []) => ({ bots, threads, tasks, posts: [], runs: [], projects: [] }) as never;

test("an unchanged copy shares the whole workspace, not just the messages", () => {
  const first = workspace([thread("one", [message("m1", "hello")])], [bot("b1", "Builder")]);
  const next = workspace([thread("one", [message("m1", "hello")])], [bot("b1", "Builder")]);
  const shared = shareWorkspace(first, next);
  assert.equal(shared, first, "nothing changed, so the new copy costs nothing");
});

test("an unchanged thread keeps the message array of the previous copy", () => {
  const first = workspace([thread("one", [message("m1", "hello"), message("m2", "again")])]);
  const next = workspace([thread("one", [message("m1", "hello"), message("m2", "again")])]);
  const shared = shareWorkspace(first, next);
  assert.equal(shared.threads, first.threads);
  assert.equal(shared.threads[0].messages, first.threads[0].messages);
});

test("a thread that only grew keeps every message it already had", () => {
  const first = workspace([thread("one", [message("m1", "hello"), message("m2", "again")])]);
  const next = workspace([thread("one", [message("m1", "hello"), message("m2", "again"), message("m3", "and more")])]);
  const grown = shareWorkspace(first, next);
  assert.equal(grown.threads[0].messages.length, 3);
  assert.equal(grown.threads[0].messages[0], first.threads[0].messages[0]);
  assert.equal(grown.threads[0].messages[1], first.threads[0].messages[1]);
  assert.notEqual(grown.threads[0].messages, next.threads[0].messages);
});

test("a message that changed is taken from the new copy while its neighbours are shared", () => {
  const first = workspace([thread("one", [message("m1", "hello"), message("m2", "again")])]);
  const next = workspace([thread("one", [message("m1", "hello"), message("m2", "a longer answer")])]);
  const shared = shareWorkspace(first, next);
  assert.equal(shared.threads[0].messages[0], first.threads[0].messages[0]);
  assert.deepEqual(shared.threads[0].messages[1], next.threads[0].messages[1]);
});

test("a change in one bot leaves the other bot and its threads shared", () => {
  const first = workspace([thread("one", [message("m1", "hello")])], [bot("b1", "Builder"), bot("b2", "Doctor")]);
  const next = workspace([thread("one", [message("m1", "hello")])], [bot("b1", "Builder"), bot("b2", "Doctor renamed")]);
  const shared = shareWorkspace(first, next);
  assert.equal(shared.threads, first.threads, "the threads did not change");
  assert.equal(shared.bots[0], first.bots[0], "the unchanged bot is shared");
  assert.deepEqual(shared.bots[1], next.bots[1], "the renamed bot is new");
});

test("a thread deleted or added is taken as it comes", () => {
  const first = workspace([thread("one", [message("m1", "hello")])]);
  const next = workspace([thread("two", [message("m1", "hello")])]);
  const shared = shareWorkspace(first, next);
  assert.deepEqual(shared.threads[0], next.threads[0]);
});

test("a workspace with a dropped field keeps the new shape", () => {
  const first = workspace([thread("one", [message("m1", "hello")])]);
  const next = workspace([thread("one", [message("m1", "hello")])]) as unknown as Record<string, unknown>;
  delete next.tasks;
  const shared = shareWorkspace(first, next as never);
  assert.equal("tasks" in (shared as Record<string, unknown>), false);
});

test("the first copy has nothing to share with", () => {
  const next = workspace([thread("one", [message("m1", "hello")])]);
  assert.equal(shareWorkspace(undefined, next), next);
});
