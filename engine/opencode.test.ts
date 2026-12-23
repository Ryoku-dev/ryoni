// OpenCode 1.x and 2.x against small fakes of each server: models must show, and a chat must stream,
// use tools, report usage and finish on both protocols. OpenCode 2 moved its API under /api.
import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { HarnessEvents, HarnessStart } from "./src/harness/adapter";

const bin = await mkdtemp(join(tmpdir(), "ryoni-opencode-"));
const log = join(bin, "log");
const modeFile = join(bin, "mode");
process.env.PATH = `${bin}:${process.env.PATH}`;
process.env.HOME = bin;
process.env.XDG_DATA_HOME = join(bin, "data");
await writeFile(modeFile, "v1");
await writeFile(join(bin, "opencode"), `#!/usr/bin/env node
const http = require("http"), fs = require("fs");
const mode = () => fs.readFileSync(${JSON.stringify(modeFile)}, "utf8").trim();
const auth = "Basic " + Buffer.from("opencode:" + process.env.OPENCODE_SERVER_PASSWORD).toString("base64");
if (process.argv[2] === "--version") { console.log(mode() === "v2" ? "2.6.3" : "1.19.6"); process.exit(0); }
const clients = new Set(); let denyRun = false;
const emit = event => { for (const res of clients) res.write("data: " + JSON.stringify(event) + "\\n\\n"); };
const server = http.createServer((req, res) => {
  let body = ""; req.on("data", d => body += d).on("end", () => {
    if (req.headers.authorization !== auth) { res.writeHead(401); return res.end(); }
    fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify([req.method, req.url, body]) + "\\n");
    const send = value => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
    const url = req.url;
    if (url === "/event" || url === "/api/event") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.flushHeaders();
      clients.add(res); res.on("close", () => clients.delete(res));
      return;
    }
    if (mode() !== "v2") {
      if (url === "/config/providers") return send({ providers: [{ id: "acme", name: "Acme", models: { m1: { id: "m1", name: "Model One", status: "active", capabilities: { toolcall: true }, limit: { context: 8192 }, variants: { low: {}, high: {} } } } }], default: { acme: "m1" } });
      if (url === "/config") return send({ model: "acme/m1" });
      if (url === "/provider") return send({ connected: ["acme"] });
      if (url === "/session" && req.method === "POST") return send({ id: "s1" });
      if (url === "/command") return send([{ name: "review", description: "Review" }]);
      if (url === "/session/s1/prompt_async") {
        setTimeout(() => {
          emit({ type: "message.updated", properties: { sessionID: "s1", info: { id: "a1", role: "assistant", time: {} } } });
          emit({ type: "message.part.updated", properties: { sessionID: "s1", part: { id: "p1", messageID: "a1", type: "text", text: "Hello from v1", time: { end: 1 } } } });
          emit({ type: "message.part.updated", properties: { sessionID: "s1", part: { id: "t1", messageID: "a1", type: "tool", tool: "bash", callID: "c1", state: { status: "completed", input: { command: "ls" }, output: "file.txt" } } } });
          emit({ type: "message.updated", properties: { sessionID: "s1", info: { id: "a1", role: "assistant", time: { completed: 1 }, tokens: { input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } }, cost: 0.01 } } });
          emit({ type: "session.idle", properties: { sessionID: "s1" } });
        }, 50);
        return send({});
      }
      if (url.startsWith("/session/")) return send({});
      res.writeHead(404); return res.end("{}");
    }
    if (url === "/api/config") return send([]);
    if (url === "/api/model") return send({ data: [{ id: "m1", modelID: "m1", providerID: "acme", type: "chat", name: "Model One", status: "active", enabled: true, capabilities: { tools: true }, limit: { context: 8192 }, variants: [{ id: "low" }, { id: "high" }] }] });
    if (url === "/api/model/default") return send({ data: { providerID: "acme", id: "m1" } });
    if (url === "/api/provider") return send({ data: [{ id: "acme" }] });
    if (url === "/api/session" && req.method === "POST") return send({ data: { id: "s2" } });
    if (url === "/api/command") return send({ data: [{ name: "review", description: "Review" }] });
    if (url === "/api/session/s2/permission/perm1/reply" && denyRun) {
      // a refused permission ends the run, so its own reply finds the request gone
      emit({ type: "session.execution.interrupted", data: { sessionID: "s2", reason: "permission" } });
      res.writeHead(404, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: { message: "Permission not found" } }));
    }
    if (url === "/api/session/s2/prompt") {
      const text = JSON.parse(body).text ?? "";
      denyRun = /deny please/.test(text);
      if (/shell please/.test(text)) {
        setTimeout(() => {
          emit({ type: "session.tool.input.started", data: { sessionID: "s2", assistantMessageID: "a1", id: "c9", name: "shell" } });
          emit({ type: "session.tool.called", data: { sessionID: "s2", assistantMessageID: "a1", id: "c9", input: { command: "pwd" }, executed: true } });
          emit({ type: "session.execution.succeeded", data: { sessionID: "s2" } });
        }, 60);
        return send({ data: {} });
      }
      const fail = /fail please/.test(text), stepFail = /step fail/.test(text);
      setTimeout(() => emit({ type: "permission.asked", data: { id: "perm1", sessionID: "s2", action: "bash", resources: ["ls"], metadata: { command: "ls" } } }), 30);
      setTimeout(() => {
        if (fail) return emit({ type: "session.execution.failed", data: { sessionID: "s2", error: { type: "provider.free-limit", message: "Free usage limit reached." } } });
        if (stepFail) {
          emit({ type: "session.step.failed", data: { sessionID: "s2", error: { message: "The model refused." } } });
          return emit({ type: "session.execution.succeeded", data: { sessionID: "s2" } });
        }
        emit({ type: "session.text.delta", data: { sessionID: "s2", assistantMessageID: "a1", ordinal: 0, delta: "Hello " } });
        emit({ type: "session.text.delta", data: { sessionID: "s2", assistantMessageID: "a1", ordinal: 0, delta: "from v2" } });
        emit({ type: "session.tool.input.started", data: { sessionID: "s2", assistantMessageID: "a1", id: "c1", name: "bash" } });
        emit({ type: "session.tool.called", data: { sessionID: "s2", assistantMessageID: "a1", id: "c1", input: { command: "ls" }, executed: true } });
        emit({ type: "session.tool.success", data: { sessionID: "s2", assistantMessageID: "a1", id: "c1", content: [{ type: "text", text: "file.txt" }], executed: true } });
        emit({ type: "form.created", data: { sessionID: "s2", form: { id: "form1", sessionID: "s2", title: "Pick", fields: [{ key: "pick", type: "multiselect", title: "Pick one", options: [{ value: "a", label: "Alpha" }, { value: "b", label: "Beta" }] }] } } });
        emit({ type: "session.step.ended", data: { sessionID: "s2", assistantMessageID: "a1", tokens: { input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } }, cost: 0.01 } });
        // real 2.x ends a run with session.execution.succeeded and never sends session.idle
        emit({ type: "session.execution.succeeded", data: { sessionID: "s2" } });
      }, 120);
      return send({ data: {} });
    }
    if (url.startsWith("/api/session/")) return send({ data: {} });
    res.writeHead(404); return res.end("{}");
  });
});
server.listen(0, "127.0.0.1", () => console.log((mode() === "v2" ? "server" : "opencode server") + " listening on http://127.0.0.1:" + server.address().port));
process.on("SIGTERM", () => process.exit(0));`);
await chmod(join(bin, "opencode"), 0o755);
after(() => rm(bin, { recursive: true, force: true }));

const { opencode, opencodePort } = await import("./src/harness/opencode/opencode");
const lines = async () => (await readFile(log, "utf8").catch(() => "")).trim().split("\n").filter(Boolean).map(line => JSON.parse(line) as [string, string, string]);

function collector(decision: "once" | "deny" = "once") {
  const seen = { deltas: [] as string[], blocks: [] as string[], tools: [] as string[], toolEnds: [] as string[], usage: [] as Record<string, unknown>, ends: [] as Record<string, unknown>, approvals: [] as string[], statuses: [] as string[], asks: [] as string[], commands: [] as string[] };
  let finish: () => void;
  const ended = new Promise<void>(resolve => { finish = resolve; });
  const events: HarnessEvents = {
    native: () => {}, step: () => {},
    delta: (kind, _block, text) => { seen.deltas.push(`${kind}:${text}`); },
    block: (kind, _block, text) => { seen.blocks.push(`${kind}:${text}`); },
    toolStart: tool => { seen.tools.push(`${tool.name}:${JSON.stringify(tool.args)}`); },
    toolUpdate: () => {},
    toolEnd: (id, result) => { seen.toolEnds.push(`${id}:${JSON.stringify(result.content)}:${result.isError ?? false}`); },
    usage: value => { seen.usage.push(value); },
    subagent: () => {}, commands: value => { seen.commands.push(...value.map(item => item.name)); }, todos: () => {}, status: text => { if (text) seen.statuses.push(text); },
    approve: async request => { seen.approvals.push(request.title); return decision; },
    ask: async (_title, questions) => { seen.asks.push(questions.map(q => q.question).join(",")); return [{ id: "0", selectedOptions: ["Alpha"] }]; },
    end: result => { seen.ends.push(result); finish(); },
    closed: () => {},
  };
  return { seen, ended, events };
}

const start: HarnessStart = { cwd: bin, instructions: "Be brief.", builtins: "all", skills: [], tools: { url: "http://127.0.0.1:1", token: "fixture" }, model: { provider: "acme", id: "m1" } };

test("OpenCode 1 and 2 both list their models and run a chat to the end", async () => {
  assert.deepEqual(opencode.install, ["@opencode/cli"]);
  for (const version of ["v1", "v2"] as const) {
    await writeFile(modeFile, version);
    const probe = await opencode.probe();
    assert.equal(probe.installed, true);
    assert.equal(probe.signedIn, true);
    assert.equal(probe.version, version === "v2" ? "2.6.3" : "1.19.6");
    assert.deepEqual(probe.models.map(({ provider, id, context, efforts, default: first }) => ({ provider, id, context, efforts, first })),
      [{ provider: "acme", id: "m1", context: 8192, efforts: ["low", "high"], first: true }]);

    const { seen, ended, events } = collector();
    const run = await opencode.start(start, events);
    // The ports chip leaves this port out; it is the server's own, whatever pid ends up listening.
    assert.ok((opencodePort(run.pid) ?? 0) > 0, "the server's port is known while it runs");
    await run.send("hi", []);
    await ended;
    assert.deepEqual(seen.deltas.length ? seen.deltas : seen.blocks, version === "v2" ? ["text:Hello ", "text:from v2"] : ["text:Hello from v1"]);
    assert.deepEqual(seen.tools, [`bash:${JSON.stringify({ command: "ls" })}`]);
    assert.ok(seen.toolEnds.some(entry => entry.includes("file.txt") && entry.endsWith(":false")));
    assert.equal(seen.usage.length, 1);
    assert.equal(seen.usage[0].input, 10);
    assert.equal(seen.usage[0].output, 5);
    assert.deepEqual(seen.ends, [{}]);
    assert.ok(seen.commands.includes("review"));
    if (version === "v2") {
      assert.deepEqual(seen.approvals, ["bash"]);
      assert.deepEqual(seen.asks, ["Pick one"]);
      // the replies are fire-and-forget; give them a moment to land in the log
      let requests = await lines();
      for (let i = 0; i < 100 && !requests.some(([method, url]) => method === "POST" && url === "/api/session/s2/form/form1/reply"); i++) {
        await new Promise(resolve => setTimeout(resolve, 20));
        requests = await lines();
      }
      const permission = requests.find(([method, url]) => method === "POST" && url === "/api/session/s2/permission/perm1/reply");
      assert.deepEqual(JSON.parse(permission![2]), { decision: "once" });
      const form = requests.find(([method, url]) => method === "POST" && url === "/api/session/s2/form/form1/reply");
      assert.deepEqual(JSON.parse(form![2]), { answer: { pick: ["a"] } });
      const model = requests.find(([method, url]) => method === "POST" && url === "/api/session/s2/model");
      assert.deepEqual(JSON.parse(model![2]), { model: { providerID: "acme", id: "m1" } });
    }
    await run.close();
    assert.equal(opencodePort(run.pid), undefined, "a closed server's port is forgotten");

    if (version === "v2") {
      // a failed execution ends the turn at once; 2.x sends no idle after it
      const again = collector();
      const run2 = await opencode.start(start, again.events);
      await run2.send("fail please", []);
      await again.ended;
      assert.deepEqual(again.seen.ends, [{ error: "Free usage limit reached." }]);
      await run2.close();

      // a failed step still shows its error when the run then ends as succeeded
      const third = collector();
      const run3 = await opencode.start(start, third.events);
      await run3.send("step fail", []);
      await third.ended;
      assert.deepEqual(third.seen.ends, [{ error: "The model refused." }]);
      await run3.close();
    }
  }
});

test("a denied permission stops the turn with a plain note and no failed-answer error", { timeout: 15000 }, async () => {
  await writeFile(modeFile, "v2");
  const { seen, ended, events } = collector("deny");
  const run = await opencode.start(start, events);
  await run.send("deny please", []);
  await ended;
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.deepEqual(seen.ends, [{ aborted: true }]);
  assert.deepEqual(seen.statuses, ["Stopped because you denied bash."]);
  await run.close();
});

test("OpenCode's shell tool shows as bash with its command", { timeout: 15000 }, async () => {
  await writeFile(modeFile, "v2");
  const { seen, ended, events } = collector();
  const run = await opencode.start(start, events);
  await run.send("shell please", []);
  await ended;
  assert.deepEqual(seen.tools, [`bash:${JSON.stringify({ command: "pwd" })}`]);
  await run.close();
});

test("a new OpenCode session is titled from the first message, not 'Ryoni'", { timeout: 15000 }, async () => {
  for (const [version, path] of [["v1", "/session/s1"], ["v2", "/api/session/s2"]] as const) {
    await writeFile(modeFile, version);
    const before = (await lines()).length;
    const { ended, events } = collector();
    const run = await opencode.start(start, events);
    await run.send("  Fix the   login\nbug in the settings page, please and thank you", []);
    await ended;
    await run.send("a second message", []).catch(() => undefined);
    const patches = (await lines()).slice(before).filter(([method, url]) => method === "PATCH" && url === path);
    assert.deepEqual(patches.map(([, , body]) => JSON.parse(body)), [{ title: "Fix the login bug in the settings page," }]);
    await run.close();
  }
});

test("OpenCode is named OpenCode in model rows", async () => {
  const { providerName } = await import("../desktop/src/model");
  assert.equal(providerName("opencode"), "OpenCode");
  assert.equal(providerName("opencode-go"), "Opencode Go");
});
