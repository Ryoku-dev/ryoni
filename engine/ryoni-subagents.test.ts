// Loaded by ryoni.test.ts after it has installed a disposable profile and an empty PATH.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readdir, symlink, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { installHostTools } from "./src/chat/host-tools";
import { openChatClient } from "./src/harness/chat-client";
import { harnessAdapter, harnessModels, harnessRequest } from "./src/harness/registry";
import type { OmpFrame } from "./src/harness/omp/client";
import { rememberSecret } from "./src/secret-mask";

type Request = { model: string; messages: { role: string; content: string }[]; tools: { function: { name: string } }[] };
type Roster = { subagents: { id: string; status: string; assignment: string; progress: { tokens: number; toolCount: number } }[] };

function answer(res: ServerResponse, output: string | { name: string; args: object }) {
  const send = (delta: object, finish_reason: string | null) => res.write(`data: ${JSON.stringify({
    choices: [{ index: 0, delta, finish_reason }], usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 },
  })}\n\n`);
  if (typeof output === "string") send({ content: output }, null);
  else send({ tool_calls: [{ index: 0, id: "call_" + output.name, type: "function", function: {
    name: output.name, arguments: JSON.stringify(output.args),
  } }] }, null);
  send({}, typeof output === "string" ? "stop" : "tool_calls");
  res.end("data: [DONE]\n\n");
}

async function fixture(t: TestContext, assignments: string[], decision = "Approve Once") {
  assert.equal(process.env.RYONI_ENGINE_HOME, homedir());
  assert.match(homedir(), /\/ryoni-(?:sdk|test-home)-[^/]+$/);
  const cwd = await mkdtemp(join(homedir(), "review-project-"));
  await writeFile(join(cwd, "AGENTS.md"), "Project testing rules.");
  await writeFile(join(cwd, "index.ts"), "Example source and fixture-sensitive-value");
  rememberSecret("fixture-sensitive-value");
  await writeFile(join(homedir(), "outside.txt"), "private-file");
  await symlink(join(homedir(), "outside.txt"), join(cwd, "link.txt"));
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  const children = new Map<string, ServerResponse>(), requests: Request[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const input: Request = JSON.parse(body);
    requests.push(input);
    res.writeHead(200, { "content-type": "text/event-stream" });
    if (requests.length === 1) {
      if (!input.tools.some(tool => tool.function.name === "task")) { release(); answer(res, "No task tool."); return; }
      answer(res, { name: "task", args: { tasks: assignments.map(assignment => ({ description: assignment, assignment })) } });
    } else if (input.tools.some(tool => tool.function.name === "task")) { release(); answer(res, "Parent finished."); }
    else if (input.messages.some(row => row.role === "tool")) answer(res, "Findings from review.");
    else {
      const assignment = assignments.find(task => JSON.stringify(input.messages).includes(task))!;
      children.set(assignment, res);
      res.flushHeaders();
      if (children.size === assignments.length) release();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  await harnessRequest({ op: "harness-connect", id: "ryoni", provider: "local", baseUrl, model: "review-model" });
  const model = harnessModels("ryoni").find(row => row.id === "review-model")!;
  const client = await openChatClient(harnessAdapter("ryoni"), { model, instructions: "Test the project.",
    chat: { id: "workers", cwd, path: join(cwd, "chat.jsonl") }, models: () => [model], remember() {} });
  t.after(() => client.close());
  const frames: OmpFrame[] = [];
  client.subscribe(frame => {
    frames.push(frame);
    if (frame.approval) client.send({ type: "extension_ui_response", id: frame.id, value: decision });
  });
  return { client, ready, frames, requests, children };
}

test("Ryoni runs isolated parallel reviewers and reports steering, cancellation, messages and usage", { timeout: 20_000 }, async t => {
  const { client, ready, requests, frames, children } = await fixture(t, ["Inspect source", "Inspect link", "Other review"]);
  const turn = client.prompt("Delegate my private request.");
  await ready;
  assert.equal(children.size, 3);
  const roster = async () => (await client.request<Roster>("get_subagents")).subagents;
  const running = await roster();
  const id = (name: string) => running.find(row => row.assignment === name)!.id;
  assert.equal(running.length, 3);
  assert.ok(running.every(row => row.status === "running"));
  for (const child of requests.slice(1)) {
    assert.equal(child.model, "review-model");
    assert.deepEqual(child.tools.map(tool => tool.function.name).sort(), ["ls", "read"]);
    assert.match(JSON.stringify(child.messages), /Project testing rules/);
    assert.doesNotMatch(JSON.stringify(child.messages), /Delegate my private request/);
  }
  await client.request("steer_subagent", { subagentId: id("Inspect source"), message: "Verify references." });
  await client.request("cancel_subagent", { subagentId: id("Other review") });
  answer(children.get("Inspect source")!, { name: "read", args: { path: "index.ts" } });
  answer(children.get("Inspect link")!, { name: "read", args: { path: "link.txt" } });
  assert.equal(await turn, "Parent finished.");
  const result = await roster();
  assert.equal(result.filter(row => row.status === "completed" && row.progress.toolCount === 1 && row.progress.tokens === 26).length, 2);
  assert.equal(result.find(row => row.id === id("Other review"))?.status, "cancelled");
  const { messages } = await client.request<{ messages: unknown[] }>("get_subagent_messages", { subagentId: id("Inspect source") });
  assert.match(JSON.stringify(messages), /Verify references/);
  assert.match(JSON.stringify(messages), /Findings from review/);
  assert.doesNotMatch(JSON.stringify(messages), /Example source/);
  assert.match(JSON.stringify(requests.slice(4)), /Example source and ••••••/);
  assert.match(JSON.stringify(requests.at(-1)), /Findings from review/);
  assert.doesNotMatch(JSON.stringify({ requests, frames, messages }), /private-file|fixture-sensitive-value/);
  assert.ok(frames.some(frame => frame.type === "subagent_event"));
  assert.equal(frames.filter(frame => frame.approval).length, 1);
  const stats = await client.request<{ tokens: { input: number } }>("get_session_stats");
  assert.equal(stats.tokens.input, 60);
});

test("Stop cancels active Ryoni workers without creating child session files", { timeout: 20_000 }, async t => {
  const { client, ready, children } = await fixture(t, ["Slow review"]);
  const sessions = join(homedir(), "harness/ryoni/sessions");
  const before = await readdir(sessions).catch(() => []);
  const turn = assert.rejects(client.prompt("Wait here."), /stopped this turn/);
  await ready;
  assert.equal(children.size, 1);
  await client.request("abort_and_restore_queue");
  await turn;
  const { subagents } = await client.request<Roster>("get_subagents");
  assert.deepEqual(subagents.map(row => row.status), ["cancelled"]);
  assert.equal((await readdir(sessions)).length - before.length, 1);
});

test("a reviewer can use the project’s offered Prowl queries but no other host tools", { timeout: 20_000 }, async t => {
  const { client, ready, requests, frames, children } = await fixture(t, ["Check callers", "Check types"]);
  const prowl = { name: "ryoni_prowl", label: "Prowl", description: "Query symbols.",
    parameters: { type: "object", required: ["action"], properties: { action: { type: "string", enum: ["find"] } } },
    run: async () => "Found a symbol with fixture-sensitive-value" };
  const dispose = await installHostTools(client, [prowl, { ...prowl, name: "ryoni_secret" }]);
  t.after(dispose);
  const prompt = client.prompt("Check both files.");
  await ready;
  for (const child of requests.slice(1)) assert.deepEqual(child.tools.map(tool => tool.function.name).sort(), ["ls", "read", "ryoni_prowl"]);
  answer(children.get("Check callers")!, { name: "ryoni_prowl", args: { action: "find" } });
  answer(children.get("Check types")!, "No type problems.");
  assert.equal(await prompt, "Parent finished.");
  assert.match(JSON.stringify(requests), /Found a symbol with ••••••/);
  assert.doesNotMatch(JSON.stringify(frames), /fixture-sensitive-value/);
});

test("denied and over-limit delegations start no reviewers", { timeout: 20_000 }, async t => {
  for (const [tasks, decision] of [[["Declined"], "Deny"], [["One", "Two", "Three", "Four"], "Approve Once"]] as const) {
    const { client, requests } = await fixture(t, [...tasks], decision);
    assert.equal(await client.prompt("Review"), "Parent finished.");
    assert.equal(requests.length, 2);
    assert.deepEqual(await client.request("get_subagents"), { subagents: [] });
  }
});

test("closing a chat aborts ongoing subagent requests before another model call", { timeout: 20_000 }, async t => {
  const { client, ready, requests, frames } = await fixture(t, ["Read files"]);
  const turn = assert.rejects(client.prompt("Wait here."), /closed the connection/);
  await ready;
  await client.close();
  await turn;
  assert.equal(requests.length, 2);
  assert.ok(frames.some(frame => frame.type === "subagent_lifecycle" && (frame.payload as { status: string }).status === "cancelled"));
});
