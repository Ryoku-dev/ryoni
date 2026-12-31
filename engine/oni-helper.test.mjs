import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { after, test } from "node:test";

const root = await mkdtemp(join(tmpdir(), "ryoni-oni-test-"));
after(() => rm(root, { recursive: true, force: true }));
const cli = process.env.RYONI_TEST_CLI || join(root, "cli.mjs");
if (!process.env.RYONI_TEST_CLI) {
  await symlink(join(import.meta.dirname, "node_modules"), join(root, "node_modules"), "dir");
  createRequire(new URL("../desktop/package.json", import.meta.url))("esbuild").buildSync({
    entryPoints: ["cli", "server", "harness/pi/tools-extension", "harness/ryoni/context", "integrations/ryoku/app-helpers"].map(file => join(import.meta.dirname, "src/" + file + ".ts")), outdir: root, outExtension: { ".js": ".mjs" }, bundle: true, platform: "node", format: "esm",
    loader: { ".svg": "text" }, nodePaths: [join(import.meta.dirname, "../desktop/node_modules")],
    banner: { js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);" },
  });
}

// Neither a real harness nor an account is reachable through this PATH or HOME.
for (const name of ["pi", "omp"]) await writeFile(join(root, name), `#!${process.execPath}
const {appendFileSync}=require("node:fs");
const log=process.env.HOME+"/calls";
const args=process.argv.slice(2), omp=${name === "omp"};
const note=value=>appendFileSync(log, JSON.stringify(value)+"\\n");
const send=value=>console.log(JSON.stringify(value));
note({cwd:process.cwd(), args, pid:process.pid, inherited:process.env.RYONI_TOOLS_TOKEN === "forbidden" || undefined});
if(args.includes("--version")) {console.log("1.0.0");process.exit(0)}
let turn, held=[];
if(omp) send({type:"ready",supportedProtocolVersions:[2]});
require("node:readline").createInterface({input:process.stdin}).on("line", line=>{
  const req=JSON.parse(line), id=req.id;
  note(req);
  if(req.type==="prompt" && omp && args.at(-1).endsWith(".md")) note({system:require("node:fs").readFileSync(args.at(-1),"utf8")});
  if(req.type==="set_host_tools") held=req.tools.map(t=>({name:t.name}));
  const extra=require("node:fs").existsSync(__dirname+"/extra-tool")?[{name:"bash"}]:[];
  const reply=data=>send({type:"response",success:true,id,data:req.type==="get_state"?{...data,dumpTools:[...held,...extra]}:data});
  if(["negotiate_protocol","get_commands","set_host_tools"].includes(req.type)) return reply({});
  if(req.type==="get_available_models") return reply({models:["vendor/chat:v1","saved","no-images","substitute"].map(id=>({provider:"local",id}))});
  if(req.type==="host_tool_result" && req.id!=="read") return send({type:"prompt_result",id:turn,status:"completed"});
  if(req.type==="host_tool_result"){
    send({type:"tool_execution_end",toolName:"studio_get",isError:req.isError});
    send({type:"message_update",assistantMessageEvent:{type:"text_delta",delta:"Checked"}});
    return send({type:"prompt_result",id:turn,status:"completed"});
  }
  if(req.type==="get_state") {
    if(args.includes("local/no-images") || args.includes("no-images")) return reply({model:{provider:"local",id:"no-images",input:["text"]}});
    if(args.includes("local/saved") || args.includes("saved")) return reply({sessionFile:"history.jsonl",model:{provider:"local",id:"saved"}});
    return reply({model:{provider:"local",id:"vendor/chat:v1"}});
  }
  if(req.type!=="prompt") return process.exit(2);
  if(req.message.includes("missing login")) return send({type:"response",id,success:false,error:"No API key found for sensitive-provider"});
  reply({agentInvoked:true});
  const job=omp && /use ((?:settings|files)_\\w+)/.exec(req.message)?.[1];
  if(job) {
    turn=id;
    // the path it was told, given back as it came
    const folder=/look in ([^ "\\\\]+)/.exec(req.message)?.[1];
    return send({type:"host_tool_call",id:"job",toolName:job,arguments:folder?{folder}:{}});
  }
  if(omp && req.message.includes("check studio")) {
    turn=id;
    send({type:"message_end",message:{role:"assistant",stopReason:"toolUse"}});
    return send({type:"host_tool_call",id:"read",toolName:"studio_get",arguments:{}});
  }
  if(req.message.includes("stop for tools")) {
    send({type:"message_update",assistantMessageEvent:{type:"text_delta",delta:"Partial"}});
    send({type:"message_end",message:{role:"assistant",stopReason:"toolUse"}});
    return send(omp?{type:"prompt_result",id,status:"completed"}:{type:"agent_settled"});
  }
  if(req.message.includes("provider error text")) {
    send({type:"message_end",message:{role:"assistant",stopReason:"error",errorMessage:"403 not_entitled",content:[{type:"text",text:"sensitive details"}]}});
    return send({type:"agent_settled"});
  }
  if(req.message.includes("no credits") || req.message.includes("successful retry")) {
    const errorMessage='400 invalid_request_error: Your credit balance is too low to access the API. sensitive details';
    send({type:"message_end",message:{role:"assistant",stopReason:"error",errorMessage}});
    if(req.message.includes("no credits")) return send(omp?{type:"prompt_result",id,status:"failed"}:{type:"agent_settled"});
  }
  if(req.message.includes("usage limit") || req.message.includes("tired pool")) {
    const error=req.message.includes("tired pool") ? "No free provider could answer this chat. Kilo ran out of requests for now. Try again in about 2 minutes." : "429 rate limit: sensitive details";
    if(omp) return send({type:"prompt_result",id,status:"failed",error:{message:error}});
    send({type:"message_end",message:{role:"assistant",stopReason:"error",errorMessage:error}});
    return send({type:"agent_settled"});
  }
  const update=(type,delta)=>send({type:"message_update",assistantMessageEvent:{type,delta}});
  update("thinking_delta","private");
  update("text_delta","Two ");
  if(req.message.includes("hold open")) {setInterval(()=>{},1000);return}
  if(req.message.includes("simulate failure")) {
    send({type:"message_end",message:{role:"assistant",stopReason:"error",errorMessage:"sensitive details"}});
    return send(omp?{type:"prompt_result",id,status:"failed"}:{type:"agent_settled"});
  }
  update("text_delta","🌱");
  send({type:"message_end",message:{role:"assistant",stopReason:"stop",content:[{type:"text",text:"Two 🌱"}]}});
  send(omp?{type:"prompt_result",id,status:"completed"}:{type:"agent_settled"});
});
`, { mode: 0o700 });

async function script(name, main) {
  const body = "#!" + process.execPath + "\n(" + main + ")();\n";
  await writeFile(join(root, name), body, { mode: 0o700 });
}

await writeFile(join(root, "ryoku-shell"), "", { mode: 0o700 });
await script("ryoku-hub", () => {
  const args = process.argv.slice(2);
  if (args[0] !== "studio" || args[1] !== "mcp") process.exit(1);
  const note = value => require("node:fs").appendFileSync(process.env.HOME + "/calls", JSON.stringify(value) + "\n");
  note({ hub: args, pid: process.pid, inherited: process.env.RYONI_TOOLS_TOKEN, qml: process.env.QML_IMPORT_PATH, shell: process.env.RYOKU_SHELL_DIR });
  if (args.includes("000000000000")) process.exit(1);
  const names = ["studio_guide", "studio_schema", "studio_library", "studio_get"];
  if (!args.includes("ask")) names.push("studio_edit");
  if (!args.includes("--private") || args.includes("ffffffffffff")) names.push("studio_render", "studio_wear");
  require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
    const { id, method, params } = JSON.parse(line);
    if (id == null) return;
    const reply = result => console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
    if (method === "initialize") return reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} },
      serverInfo: { name: "ryoku-studio", version: "1" }, instructions: "Only propose the change." });
    if (method === "tools/list") return reply({ tools: names.map(name => ({ name, inputSchema: { type: "object", properties: {} } })) });
    if (method !== "tools/call") process.exit(2);
    note({ called: params.name, input: params.arguments, by: process.pid });
    if (params.name === "studio_render") return reply({ content: [{ type: "image", mimeType: "image/png", data: "AQID" }] });
    if (params.name === "studio_wear") return reply({ content: [{ type: "image", mimeType: "image/png", data: "not an image" }] });
    const isError = params.name !== "studio_get";
    reply({ isError, content: [{ type: "text", text: isError ? "Layer locked" : "Projected layout" }] });
  });
});

// Ryoku Settings' tool server. context.data.mode picks what is wrong with it.
await script("ryoku", () => {
  const [agent, settings, verb, id] = process.argv.slice(2);
  const note = value => require("node:fs").appendFileSync(process.env.HOME + "/calls", JSON.stringify(value) + "\n");
  if (agent !== "agent" || settings !== "settings") process.exit(1);
  if (verb === "drop") { note({ dropped: id }); process.exit(0); }
  if (verb === "context") {
    if (!require("node:fs").existsSync(process.env.HOME + "/settings-open")) process.exit(1);
    console.log(JSON.stringify({ where: "Displays", data: {} }));
    process.exit(0);
  }
  const has = name => require("node:fs").existsSync(process.env.HOME + "/" + name);
  if (verb === "apply" && has("half")) { note({ applied: id }); console.log(JSON.stringify({ ok: false, code: "failed", said: `Changed: Bar. Not changed: Snapshots. /run/media/${require("node:path").basename(process.env.HOME)}: busy`, undo: "r_half" })); process.exit(1); }
  if (verb === "apply") { note({ applied: id }); if (require("node:fs").existsSync(process.env.HOME + "/slow")) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 700); const ok = !require("node:fs").existsSync(process.env.HOME + "/stale"); console.log(JSON.stringify(ok ? { ok, said: "The bar is hidden on DELL.", undo: "r_1" } : { ok, code: "stale", said: "This changed meanwhile. Nothing was changed.", undo: "" })); process.exit(ok ? 0 : 1); }
  if (verb === "show" && has("way")) { console.log(JSON.stringify({ id, state: "done", way: JSON.parse(require("node:fs").readFileSync(process.env.HOME + "/way", "utf8")) })); process.exit(0); }
  if (verb === "undo" && has("silent")) process.exit(1);
  if (verb === "undo") { note({ undone: id }); console.log(JSON.stringify({ ok: true, said: "The bar shows on DELL again.", undo: "" })); process.exit(0); }
  if (verb !== "mcp") { console.error("usage: ryoku agent settings context|mcp|apply <plan>|drop <plan>"); process.exit(1); }
  const context = JSON.parse(process.env.RYOKU_ASK_CONTEXT), mode = context.data?.mode ?? "";
  note({ app: process.pid, context, inherited: process.env.RYONI_TOOLS_TOKEN });
  if (mode === "broken") process.exit(1);
  const tool = (name, readOnlyHint = true) => ({ name, inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint } });
  const tools = [tool("settings_find"), tool("settings_plan"), tool("settings_show")];
  if (process.env.RYOKU_ASK_SMALL === "1" && mode === "careful") tools.splice(1, 1);
  if (mode === "writes") tools.push(tool("settings_set", false));
  if (mode === "prefix") tools.push(tool("files_find"));
  if (mode === "builtin") tools.push(tool("bash"), tool("write"));
  if (mode === "many") for (let i = 0; i < 6; i++) tools.push(tool("settings_more" + i));
  const plan = { id: "p_1", title: "Hide the bar on the second screen", yes: "Hide", rows: [{ label: "Bar on DELL", from: "On", to: "Off", key: "displays.bar.DP-1" }], total: 1, note: "", drawn: false, extra: 1, ...(has("back") ? { back: require("node:fs").readFileSync(process.env.HOME + "/back", "utf8") } : {}) };
  if (mode === "long") Object.assign(plan, { title: "x".repeat(81), note: "\u{1F331}".repeat(301), rows: Array(50).fill({ label: "l".repeat(300) + "x.desktop", from: "a\nb\tc", to: "Off" }), total: 51 });
  if (mode === "control") plan.rows[0].to = "Off\u001b[2J";
  if (mode === "rows") plan.rows = [];
  if (mode === "overfull") plan.rows = Array(51).fill(plan.rows[0]);
  if (mode === "badid") plan.id = "p 1";
  if (mode === "notitle") plan.title = " ";
  let failures = Number(context.data?.failures ?? 0);
  require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
    const { id, method, params } = JSON.parse(line);
    if (id == null) return;
    const reply = result => console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
    if (method === "initialize") return reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, instructions: "Screens: 1 eDP-1, 2 DELL. Open page: " + context.where });
    if (method === "tools/list") return reply({ tools });
    note({ called: params.name, ...(params.arguments?.folder ? { folder: params.arguments.folder } : {}) });
    const content = [{ type: "text", text: mode === "named" ? `found ${process.env.HOME}/bar on /media/${require("node:path").basename(process.env.HOME)}@pc` : "found bar" }];
    if (params.name === "settings_show") return reply({ content, structuredContent: { show: { title: "1 setting", items: [{ label: "Bar", detail: "Displays", target: "displays/bar", secret: 1 }], note: "This model can show settings, not change them.", other: 1 } } });
    if (params.name !== "settings_plan") return reply({ content });
    if (failures-- > 0) return reply({ isError: true, content: [{ type: "text", text: "There is no setting bar.hidden. Search again with settings_find." }] });
    const planned = () => reply({ content: [{ type: "text", text: "Planned." }], structuredContent: { plan } });
    mode === "late" ? setTimeout(planned, 2_000) : planned();
  });
});

// Ryofiles names a drive's folder from its mount on, so /mnt/NAME/Trip is "NAME/Trip", and an open one by its last name.
// With data.places it is one that knows cleaned paths and tells and takes them itself.
await script("ryofiles", () => {
  const { basename } = require("node:path"), { folder: open, opened, places, list } = JSON.parse(process.env.RYOKU_ASK_CONTEXT).data, name = basename(process.env.HOME);
  const note = row => require("node:fs").appendFileSync(process.env.HOME + "/calls", JSON.stringify(row) + "\n");
  const place = path => places ? path.replaceAll("/" + name, "/~") : path.replace(process.env.HOME, "~").replace("/mnt/", "").replace(`/run/media/${name}/`, "");
  require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
    const { id, method, params } = JSON.parse(line);
    if (id == null) return;
    const reply = result => console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
    if (method === "initialize") {
      note({ hello: params.capabilities });
      return reply({ protocolVersion: "2025-06-18", capabilities: { tools: {}, ...(places ? { experimental: { "ryoku/places": {} } } : {}) }, instructions: `Open folder: ${opened ?? `"${place(open)}", 2 files.`}` });
    }
    if (method === "tools/list") return reply({ tools: [{ name: "files_look", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } }] });
    const folder = params.arguments.folder;
    note({ called: params.name, folder });
    reply({ isError: !!folder && !list, content: [{ type: "text", text: list ?? (folder ? `there is no file called "${place(folder)}/b.txt"` : `"${basename(open)}": 2 files`) }] });
  });
});

// Speak the adapters' two protocols and call the actual loopback tool server.
// The test sees tool names and outcomes only, never the bearer token.
for (const name of ["claude", "codex"]) await script(name, () => {
  const fs = require("node:fs");
  const claude = process.argv[1].endsWith("claude"), args = process.argv.slice(2);
  const send = row => console.log(JSON.stringify(row));
  const note = row => fs.appendFileSync(process.env.HOME + "/calls", JSON.stringify(row) + "\n");
  if (args[0] === "--version") return console.log("1.0.0");
  if (args[0] === "auth") return send({ loggedIn: true });
  const flag = name => args[args.indexOf(name) + 1];
  let url, said;
  async function rpc(method, params) {
    const res = await fetch(url, { method: "POST", headers: { authorization: "Bearer " + process.env.RYONI_TOOLS_TOKEN },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    const body = await res.text();
    return JSON.parse(body.startsWith("{") ? body : body.split("\n").find(line => line.startsWith("data: ")).slice(6)).result;
  }
  const ask = (id, tool) => send(claude
    ? { type: "control_request", request_id: id, request: { subtype: "can_use_tool", tool_name: "mcp__ryoni__" + tool } }
    : { id, method: "mcpServer/elicitation/request", params: { serverName: "ryoni", _meta: { tool_name: tool } } });
  async function answer() {
    const tool = /use (settings_\w+)/.exec(said)?.[1] ?? (said.includes("locked") ? "studio_edit" : "studio_get");
    const result = url && !said.includes("without tools") ? await rpc("tools/call", { name: tool, arguments: {} }) : {};
    note({ result });
    if (claude) {
      send({ type: "assistant", message: { id: "one", content: [{ type: "tool_use", name: "mcp__ryoni__" + tool, id: "call" }] } });
      send({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "call", content: result.content, is_error: result.isError }] } });
      send({ type: "assistant", message: { id: "two", content: [{ type: "text", text: "Checked" }] } });
      send({ type: "result" });
    } else {
      send({ method: "item/completed", params: { item: { type: "mcpToolCall", server: "ryoni", tool, id: "call", result, status: "completed" } } });
      send({ method: "item/agentMessage/delta", params: { itemId: "two", delta: "Checked" } });
      send({ method: "turn/completed", params: { turn: { status: "completed" } } });
    }
  }
  require("node:readline").createInterface({ input: process.stdin }).on("line", async line => {
    const req = JSON.parse(line);
    if (req.type === "control_request") {
      if (req.request.subtype === "initialize" && flag("--model") === "slow") return note({ slow: process.pid });
      if (args.includes("--mcp-config")) {
        url = JSON.parse(flag("--mcp-config")).mcpServers.ryoni.url;
        note({ args, instructions: fs.readFileSync(flag("--system-prompt-file"), "utf8") });
      }
      return send({ type: "control_response", response: { request_id: req.request_id, response: { models: [{ value: "fixture" }, { value: "slow" }] } } });
    }
    if (req.method === "initialized") return;
    if (req.method) {
      const saved = req.params?.model === "saved";
      const data = { "model/list": { data: ["fixture", "slow", "saved"].map(model => ({ model })) }, "config/read": { config: { mcp_servers: { other: {} } } },
        "thread/start": { thread: saved ? { id: "thread", path: "/rollouts/thread.jsonl" } : { id: "thread", path: null, ephemeral: true } }, "turn/start": { turn: { id: "turn" } } };
      if (req.method === "thread/start") {
        url = req.params.config["mcp_servers.ryoni.url"];
        note({ thread: req.params, instructions: req.params.baseInstructions });
        if (req.params.model === "slow") return note({ slow: process.pid });
      }
      send({ id: req.id, result: data[req.method] ?? {} });
      if (req.method !== "turn/start") return;
    }
    if (req.type === "control_response" || req.result) {
      const id = req.response?.request_id ?? req.id;
      note({ approval: id, decision: req.response?.response.behavior ?? req.result.action });
      return id === "bad" ? ask("good", /use (settings_\w+)/.exec(said)?.[1] ?? "studio_get") : answer();
    }
    said = claude ? req.message.content[0].text : req.params.input[0].text;
    note({ said, tools: (await rpc("tools/list", {})).tools.map(tool => tool.name) });
    if (said.includes("cancel turn")) {
      note({ waiting: process.pid });
      return send(claude ? { type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Waiting" } } }
        : { method: "item/agentMessage/delta", params: { itemId: "first", delta: "Waiting" } });
    }
    if (said.includes("error:")) {
      const error = "sensitive details " + said.slice(said.indexOf("error:"));
      if (said.includes("closed")) { console.error(error); process.exit(1); }
      if (claude) send({ type: "assistant", error: "invalid_request", message: { content: [{ type: "text", text: error }] } });
      return send(claude ? { type: "result", is_error: true, result: error }
        : { method: "turn/completed", params: { turn: { status: "failed", error: { message: error } } } });
    }
    if (said.includes("without tools")) return answer();
    ask("bad", "studio_wear");
  });
});

const tools = { kind: "card-studio", project: "123456abcdef", scope: "selection", selected: ["layer-X", "_2"] };
const ask = content => [{ role: "user", content }];
const studio = (harness, content = "check studio") => ({ harness, model: "fixture", provider: harness === "claude" ? "anthropic" : "openai", messages: ask(content), tools });

const request = {
  harness: "pi", provider: "local", model: "vendor/chat:v1",
  messages: [
    {role: "system", content: "sensitive rules"},
    {role: "user", content: [{type: "text", text: "sensitive selection"}, {type: "image_url", image_url: {url: "data:image/png;base64,AQID"}}]},
    {role: "assistant", content: "First answer"},
    {role: "user", content: "/quit or explain @/tmp/example and @~/notes"},
  ],
};

// cancel is true to stop at the first frame, or waits for the moment to stop.
async function run(input, cancel = false, extra = {}, program = cli) {
  const home = await mkdtemp(join(root, "home-"));
  const env = { HOME: home, PATH: root, TMPDIR: home, RYONI_TOOLS_TOKEN: "forbidden", ...extra };
  const proc = spawn(process.execPath, [program, "oni-helper"], { cwd: home, env, timeout: 8_000, killSignal: "SIGKILL" });
  const closed = once(proc, "close");
  let stdout = "", stderr = "";
  const stop = () => { if (!proc.killed) proc.kill("SIGTERM"); };
  if (typeof cancel === "function") void cancel(home).then(stop);
  proc.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; if (cancel === true) stop(); });
  proc.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
  proc.stdin.on("error", error => assert.equal(error.code, "EPIPE"));
  proc.stdin.end(typeof input === "string" ? input : JSON.stringify(typeof input === "function" ? input(home) : input));
  const [code, signal] = await closed;
  assert.equal(signal, null);
  assert.equal(stderr, "");
  const calls = await readFile(join(home, "calls"), "utf8").catch(() => "");
  const lines = text => text.trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
  const files = await readdir(home, {recursive:true});
  const allowed = ["calls", ".local", ".local/state", ".local/state/ryoku", ".local/state/ryoku/ryoni-engine",
    ".local/state/ryoku/ryoni-engine/harness", ".local/state/ryoku/ryoni-engine/harness/pi-tools.mjs"];
  assert.deepEqual(files.filter(file => !allowed.includes(file)), [], "no chat, session or temporary folder remains");
  // the temporary folder is below this home, and a program that is told its folder tells the model
  for (const { cwd } of lines(calls).filter(row => row.cwd && row.cwd !== home)) {
    assert.ok(!cwd.startsWith(home) && cwd.includes("/ryoni-oni-"), "the working folder names the home folder: " + cwd);
    assert.ok(!existsSync(cwd), "the working folder stays behind");
  }
  return { code, calls: lines(calls), frames: lines(stdout) };
}

for (const harness of ["pi", "omp"]) {
  test(harness + " sends the conversation and inline image privately and streams only the answer", async () => {
    const {code, calls, frames} = await run({...request, harness});
    assert.equal(code, 0);
    assert.deepEqual(frames, [{delta:"Two "}, {delta:"🌱"}, {done:true}]);
    const [{args, inherited}] = calls;
    assert.equal(inherited, undefined);
    for (const option of ["--no-session", "--no-tools", "--no-skills", "--no-context-files", "--no-extensions",
      ...(harness === "pi" ? ["--no-mcp", "--no-prompt-templates"] : ["--no-rules", "--offline"])]) assert.ok(args.includes(option), option);
    assert.doesNotMatch(args.join(" "), /sensitive|First answer|quit|AQID/);
    assert.ok(args.includes("local/vendor/chat:v1"));
    const {message, images} = calls.find(row => row.type === "prompt");
    assert.match(message, /sensitive rules.*sensitive selection.*First answer.*\/quit/s);
    if (harness === "omp") assert.ok(!message.includes("@"), "OMP expands file mentions even with --no-tools");
    assert.deepEqual(JSON.parse(message).at(-1), request.messages.at(-1));
    assert.deepEqual(images, [{type:"image", mimeType:"image/png", data:"AQID"}]);
  });
  test(harness + " rejects substitutions, text-only image requests and saved sessions before disclosing a selection", async () => {
    for (const model of ["unavailable", "no-images", "saved"]) {
      const {code, calls, frames} = await run({...request, harness, model});
      assert.equal(code, 1);
      assert.equal(frames[0].code, model === "no-images" ? "images" : "unavailable");
      assert.match(frames[0].error, model === "no-images" ? /image/i : /model/i);
      assert.equal(calls.at(-1).type, "get_state");
    }
  });
  test(harness + " never reports success for a failed partial turn or exposes raw errors", async () => {
    const {code, frames} = await run({...request, harness, messages: [{role:"user",content:"simulate failure"}]});
    assert.equal(code, 1);
    assert.equal(frames.at(-1).code, "failed");
    assert.doesNotMatch(JSON.stringify(frames), /sensitive|done/);
  });
  test(harness + " distinguishes provider credit, login and usage failures without revealing raw details", async () => {
    for (const [content, reason, message] of [["no credits", "credit", /credit balance.*another provider/i], ["missing login", "signin", /sign in/i], ["usage limit", "limit", /limit.*later/i],
      ["tired pool", "limit", /Try again in about 2 minutes, or choose another model/]]) {
      const { code, frames } = await run({ ...request, harness, messages: [{ role: "user", content }] });
      assert.equal(code, 1);
      assert.equal(frames.length, 1);
      assert.equal(frames[0].code, reason);
      assert.match(frames[0].error, message);
      assert.doesNotMatch(frames[0].error, /sensitive|connection|invalid_request_error/);
    }
  });
  test(harness + " clears a previous error after a successful retry", async () => {
    const { code, frames } = await run({ ...request, harness, messages: [{ role: "user", content: "successful retry" }] });
    assert.equal(code, 0);
    assert.deepEqual(frames, [{delta:"Two "}, {delta:"🌱"}, {done:true}]);
  });
  test(harness + " fails a turn that stops for tools it was never given", async () => {
    const { code, frames } = await run({ ...request, harness, messages: ask("stop for tools") });
    assert.equal(code, 1);
    assert.deepEqual(frames[0], { delta: "Partial" });
    assert.equal(frames.at(-1).code, "failed");
    assert.ok(!frames.some(frame => frame.done));
  });
  test(harness + " stops its child on cancellation", async () => {
    const {calls, frames} = await run({...request, harness, messages: [{role:"user", content:"hold open"}]}, true);
    assert.equal(frames[0].delta, "Two ");
    assert.ok(!frames.some(frame => frame.done));
    assert.throws(() => process.kill(calls[0].pid, 0), {code: "ESRCH"});
  });
}

test("invalid, oversized, unsupported or external content never reaches a harness", async () => {
  for (const input of ["{", "x".repeat(16 * 1024 * 1024 + 1), {...request,harness:"acp"}, {...request,provider:"--extension"},
    {...request,messages:[{role:"tool",content:"ignored"}]}, {...request,messages:[{role:"user",content:[{type:"image_url",image_url:{url:"file:///etc/passwd"}}]}]}]) {
    const {code, calls, frames} = await run(input);
    assert.equal(code, 1);
    assert.deepEqual(calls, []);
    assert.ok(frames[0].error);
  }
});

// The built-in Ryoni harness: Ember by default, any provider saved in Ryoni otherwise.
async function ryoni(input, providers, extra = {}, patience = 8_000, pool) {
  const home = await mkdtemp(join(root, "ryoni-"));
  await mkdir(join(home, "harness", "ryoni"), { recursive: true });
  if (providers) await writeFile(join(home, "harness", "ryoni", "providers.json"), JSON.stringify(providers));
  if (pool) await writeFile(join(home, "harness", "ryoni", "pool.json"), JSON.stringify(pool));
  const env = { HOME: home, PATH: root, TMPDIR: home, RYONI_ENGINE_HOME: home, ...extra };
  const proc = spawn(process.execPath, [cli, "oni-helper"], { cwd: home, env, timeout: patience, killSignal: "SIGKILL" });
  let stdout = "", said = 0;
  proc.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; said = Date.now(); });
  proc.stdin.end(JSON.stringify(input));
  const [code] = await once(proc, "close");
  const lingered = Date.now() - said;
  assert.ok(!(await readdir(home, { recursive: true })).some(name => /sessions|\.jsonl$|ryoni-oni-/.test(name)));
  const [saved, counted] = await Promise.all(["providers.json", "pool-usage.json"].map(name => readFile(join(home, "harness", "ryoni", name), "utf8").catch(() => "")));
  return { code, saved, counted, lingered, frames: stdout.trim().split("\n").filter(Boolean).map(line => JSON.parse(line)) };
}

test("ryoni without a Ryoku Account asks to sign in instead of failing silently", async () => {
  const { code, frames } = await ryoni({ ...request, harness: "ryoni", provider: "ember", model: "ember" });
  assert.equal(code, 1);
  assert.equal(frames.at(-1).code, "ember-signin");
  assert.match(frames.at(-1).error, /Sign in to your Ryoku Account/);
});

// "use studio_x" from the user makes the model call that tool. hold can keep an answer back.
async function fakeModel(seen, hold = () => undefined, account = () => false) {
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", chunk => { body += chunk; }).on("end", async () => {
      if (req.method !== "POST") return account(req, res) || res.end("{}");
      const asked = JSON.parse(body);
      seen.push({ ...asked, path: req.url, authorization: req.headers.authorization, kind: req.headers["x-ember-kind-key"], computer: req.headers["x-ember-computer-key"], ask: req.headers["x-ember-ask-key"],
        named: Object.keys(req.headers).filter(name => name.startsWith("x-ember-")),
        // Cloudflare logs the value of a header whose name does not say it is a key
        logged: Object.keys(req.headers).filter(name => name.startsWith("x-ember-") && !name.endsWith("-key")) });
      await hold(asked);
      if (account(req, res)) return;
      res.writeHead(200, { "content-type": "text/event-stream" });
      const chunk = part => `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", choices: [{ index: 0, ...part }] })}\n\n`;
      const last = asked.messages.at(-1), again = /again (settings_\w+)/.exec(JSON.stringify(asked.messages.filter(row => row.role === "user")))?.[1];
      const tool = again ?? (last.role === "user" && /use ((?:studio|settings)_\w+)/.exec(JSON.stringify(last.content))?.[1]);
      if (/thumbs/.test(JSON.stringify(last.content))) return res.end(chunk({ delta: { content: "👍" } }) + chunk({ delta: {}, finish_reason: "stop" }) + "data: [DONE]\n\n");
      if (last.role === "tool" && /then break off/.test(JSON.stringify(asked.messages.findLast(row => row.role === "user")))) return res.end();
      if (/say nothing/.test(JSON.stringify(last.content))) return res.end(chunk({ delta: { role: "assistant" }, finish_reason: "stop" }) + "data: [DONE]\n\n");
      if (tool) {
        if (/dots first/.test(JSON.stringify(last.content))) res.write(chunk({ delta: { role: "assistant", content: "\u2026 " } }));
        res.write(chunk({ delta: { role: "assistant", tool_calls: [{ index: 0, id: "call_" + seen.length, type: "function", function: { name: tool, arguments: JSON.stringify({ id: / id=(\w+)/.exec(JSON.stringify(last.content))?.[1] }) } }] } }));
        return res.end(chunk({ delta: {}, finish_reason: "tool_calls" }) + "data: [DONE]\n\n");
      }
      for (const content of ["Two ", "words"]) res.write(chunk({ delta: { content } }));
      res.end(chunk({ delta: {}, finish_reason: "stop" }) + "data: [DONE]\n\n");
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server;
}

test("ryoni streams a reply from a provider saved in Ryoni", async () => {
  const seen = [];
  const server = await fakeModel(seen);
  try {
    const local = { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: "fixture", contextWindow: 32768 };
    const text = { ...request, messages: [{ role: "user", content: "sensitive selection" }] };
    const { code, frames } = await ryoni({ ...text, harness: "ryoni", provider: "local", model: "fixture" }, { local });
    assert.equal(code, 0, JSON.stringify(frames) + JSON.stringify(seen));
    assert.deepEqual(frames, [{ delta: "Two " }, { delta: "words" }, { done: true }]);
    assert.match(JSON.stringify(seen[0].messages), /Oni Helper/);
    assert.match(JSON.stringify(seen[0].messages), /sensitive selection/);
  } finally { server.close(); }
});

test("ryoni connects Ember from the Ryoku Account on the first ask and never saves its key", async () => {
  const seen = [];
  const server = await fakeModel(seen);
  const hub = await mkdtemp(join(root, "hub-"));
  await writeFile(join(hub, "ryoku-hub"), `#!/bin/sh\n[ "$1 $2" = "account ember" ] && echo '{"key":"emb_fixture_device_key","model":"ember"}'\n`, { mode: 0o700 });
  try {
    const extra = { PATH: hub + ":" + root, RYOKU_ACCOUNTS_URL: `http://127.0.0.1:${server.address().port}` };
    const text = { ...request, messages: [{ role: "user", content: "sensitive selection" }] };
    const { code, frames, saved } = await ryoni({ ...text, harness: "ryoni", provider: "ember", model: "ember" }, undefined, extra);
    assert.equal(code, 0, JSON.stringify(frames));
    assert.deepEqual(frames.at(-1), { done: true });
    assert.equal(seen[0].path, "/v1/ember/chat/completions");
    assert.equal(seen[0].model, "ember");
    assert.equal(seen[0].authorization, "Bearer emb_fixture_device_key");
    assert.deepEqual(JSON.parse(saved), { ember: "account" });
    // turned off in Ryoni: an ask is not a yes. An empty list is what an earlier version left behind after its Turn off.
    const no = await ryoni({ ...text, harness: "ryoni", provider: "ember", model: "ember" }, {}, extra);
    assert.deepEqual([no.code, no.frames.at(-1).code, no.saved, seen.length], [1, "ember-off", "{}", 1]);
    assert.match(no.frames.at(-1).error, /Ember is off in Ryoni\. Turn it on in Settings › Models/);
    // Oni Helper left on Ryoni Auto: nothing is in the pool, so Ember answers directly
    const auto = await ryoni({ ...text, harness: "ryoni", provider: "pool", model: "auto" }, { ember: "account" }, extra);
    assert.equal(auto.code, 0, JSON.stringify(auto.frames));
    assert.deepEqual([seen[1].path, seen[1].model], ["/v1/ember/chat/completions", "ember"]);
    const free = await ryoni({ ...text, harness: "ryoni", provider: "pool", model: "free" }, { ember: "account" }, extra);
    assert.equal(free.frames.at(-1).code, "unavailable", "Ryoni Free never spends a plan");
    assert.equal(seen.length, 2);
  } finally { server.close(); }
});

test("Oni Helper gives the account server's reason for refusing Ember, not advice to sign in again", async () => {
  const country = "Ember isn't available in your country yet. Write to contact@ryoku.dev for a refund.";
  let answer;
  const server = createServer((req, res) => {
    req.resume().on("end", () => { res.writeHead(answer[0], { "content-type": "application/json" }); res.end(JSON.stringify({ error: answer[1] })); });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const hub = await mkdtemp(join(root, "hub-"));
  await writeFile(join(hub, "ryoku-hub"), `#!/bin/sh\n[ "$1" = account ] || exec "${join(root, "ryoku-hub")}" "$@"\necho '{"key":"emb_fixture_device_key"}'\n`, { mode: 0o700 });
  const extra = { PATH: hub + ":" + root, RYOKU_ACCOUNTS_URL: `http://127.0.0.1:${server.address().port}` };
  try {
    for (const [status, reason, message, said] of [
      [403, "unsupported_country", country, /^Ember isn't available in your country yet\. Write to contact@ryoku\.dev for a refund\.$/],
      [403, "account_on_hold", "This account is on hold. Write to contact@ryoku.dev.", /^This account is on hold\. Write to contact@ryoku\.dev\.$/],
      [403, "consent_required", "Accept the current Account terms at ai.ryoku.dev/account first.", /Accept the updated Ryoku Ember terms/],
      [403, "not_entitled", "Ember's assistant comes with Ryoku Ember. See what it gives you at ai.ryoku.dev/pricing.", /Ember needs the Ryoku Ember plan/],
      [429, "limit_reached", "This month's Ember allowance is used up. It renews on 2027-01-01.", /renews on 2027-01-01\. Until then, choose Ryoni Auto from the model menu\.$/],
    ]) {
      answer = [status, { type: "forbidden", message, reason }];
      for (const input of [{ ...request, messages: [{ role: "user", content: "hello" }], harness: "ryoni" }, studio("ryoni")]) {
        const { code, frames } = await ryoni({ ...input, provider: "ember", model: "ember" }, undefined, extra);
        assert.equal(code, 1);
        assert.match(frames.at(-1).error, said, reason);
        assert.ok(Buffer.byteLength(frames.at(-1).error) <= 300, "Oni Helper drops anything longer");
      }
    }
  } finally { server.close(); }
});

test("ryoni skips a provider it does not know instead of refusing every saved provider", async () => {
  const seen = [];
  const server = await fakeModel(seen);
  try {
    const local = { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: "fixture", contextWindow: 32768 };
    const text = { ...request, messages: [{ role: "user", content: "hello" }] };
    const { code, frames } = await ryoni({ ...text, harness: "ryoni", provider: "local", model: "fixture" }, { local, "from-a-newer-ryoni": "x".repeat(12) });
    assert.equal(code, 0, JSON.stringify(frames));
    assert.deepEqual(frames.at(-1), { done: true });
  } finally { server.close(); }
});

test("only a complete bounded Card Studio request may start a tool server or harness", async () => {
  for (const bad of [null, [], "card-studio", { ...tools, kind: "custom" }, { ...tools, command: "other" }, { ...tools, project: "ABCDEF123456" },
    { ...tools, project: 123456789012 }, { ...tools, project: "abc" }, { ...tools, scope: "all" }, { ...tools, selected: undefined },
    ...[[""], ["x,y"], ["id/path"], [3], ["x".repeat(33)], Array(65).fill("x")].map(selected => ({ ...tools, selected }))]) {
    const { code, calls, frames } = await run({ ...request, tools: bad });
    assert.equal(code, 1);
    assert.deepEqual(calls, []);
    assert.equal(frames[0].code, "invalid");
  }
});

for (const harness of ["claude", "codex"]) {
  test(harness + " checks the exact model first and sends a private Studio call through the facade", async () => {
    const missing = await run({ ...studio(harness), model: "other" });
    assert.deepEqual(missing.calls, []);
    assert.equal(missing.frames[0].code, "unavailable");
    const { code, calls, frames } = await run(studio(harness), false, { RYOKU_SHELL_DIR: "/fixture/shell" });
    assert.equal(code, 0, JSON.stringify({ calls, frames }));
    assert.deepEqual(frames, [{ tool: "studio_get", ok: true }, { delta: "Checked" }, { done: true }]);
    const hub = calls.find(row => row.hub);
    assert.deepEqual(hub.hub, ["studio", "mcp", "--project", tools.project, "--scope", "selection", "--selected", "layer-X,_2", "--private"]);
    assert.equal(hub.inherited, undefined);
    assert.equal(hub.shell, "/fixture/shell", "a dev shell's Studio library reaches the private server");
    assert.throws(() => process.kill(hub.pid, 0), { code: "ESRCH" });
    const start = calls.find(row => row.instructions);
    assert.match(start.instructions, /Oni Helper.*\nOnly propose the change\./s);
    if (harness === "claude") {
      for (const flag of ["--no-session-persistence", "--strict-mcp-config", "--setting-sources"]) assert.ok(start.args.includes(flag));
      assert.equal(start.args[start.args.indexOf("--tools") + 1], "");
      assert.equal(start.args[start.args.indexOf("--model") + 1], "fixture");
      assert.doesNotMatch(start.args.join(" "), /--session-id|--resume|--plugin-dir|check studio/);
    } else {
      assert.equal(start.thread.ephemeral, true);
      assert.equal(start.thread.model, "fixture");
      assert.equal(start.thread.sandbox, "read-only");
      assert.equal(start.thread.config["mcp_servers.other.enabled"], false);
      assert.equal(start.thread.config["features.shell_tool"], false);
      assert.equal(start.thread.config["skills.include_instructions"], false);
      assert.equal(start.thread.config["skills.bundled.enabled"], false);
    }
    assert.deepEqual(calls.find(row => row.said).tools, ["studio_guide", "studio_schema", "studio_library", "studio_get", "studio_edit"]);
    assert.deepEqual(calls.filter(row => row.approval).map(row => row.decision), harness === "claude" ? ["deny", "allow"] : ["decline", "accept"]);
    assert.equal(calls.find(row => row.result).result.content[0].text, "Projected layout");
  });
  test(harness + " reports failed tools, respects Ask and sends no tool frames to older callers", async () => {
    const locked = await run(studio(harness, "locked"));
    assert.deepEqual(locked.frames, [{ tool: "studio_edit", ok: false }, { delta: "Checked" }, { done: true }]);
    assert.equal(locked.calls.find(row => row.result).result.content[0].text, "Layer locked");
    const read = await run({ ...studio(harness), tools: { ...tools, scope: "ask", selected: [] } });
    assert.deepEqual(read.calls.find(row => row.hub).hub, ["studio", "mcp", "--project", tools.project, "--scope", "ask", "--private"]);
    assert.ok(!read.calls.find(row => row.said).tools.includes("studio_edit"));
    const plain = await run({ ...studio(harness, "without tools"), tools: undefined });
    assert.deepEqual(plain.calls.find(row => row.said).tools, []);
    assert.deepEqual(plain.frames, [{ delta: "Checked" }, { done: true }]);
    assert.ok(!plain.calls.some(row => row.hub));
  });
  test(harness + " reports only fixed error codes on a failed turn or unexpected exit", async () => {
    for (const [message, expected] of [["unknown", "failed"], ["closed 401", "signin"], ["429", "limit"], ["insufficient credits", "credit"],
      ["consent_required", "terms"], ["403 not_entitled", "entitlement"]]) {
      const { code, frames } = await run({ ...studio(harness, "error: " + message), tools: undefined });
      assert.equal(code, 1);
      assert.equal(frames.length, 1);
      assert.equal(frames[0].code, expected);
      assert.doesNotMatch(JSON.stringify(frames), /sensitive|error:|done/);
    }
  });
}

const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { assert.equal(error.code, "ESRCH"); return false; } };

for (const [harness, input] of [["claude", studio("claude", "cancel turn")], ["codex", studio("codex", "cancel turn")],
  ["pi", { ...request, messages: ask("hold open") }], ["omp", { ...request, harness: "omp", messages: ask("hold open") }]]) {
  test("cancelling a card turn in " + harness + " closes the harness and the private tool server", async () => {
    const selected = Array.from({ length: 64 }, (_, i) => String(i).padStart(32, "_"));
    const { calls, code, frames } = await run({ ...input, tools: { ...tools, scope: "card", selected } }, true);
    assert.equal(code, 1);
    assert.equal(frames[0].delta, harness === "claude" || harness === "codex" ? "Waiting" : "Two ");
    assert.equal(frames.at(-1).code, "failed");
    const hub = calls.find(row => row.hub);
    assert.deepEqual(hub.hub.slice(-5), ["--scope", "card", "--selected", selected.join(","), "--private"]);
    const pids = calls.flatMap(row => row.pid ?? row.waiting ?? []);
    assert.ok(pids.length > 1);
    assert.deepEqual(pids.filter(alive), []);
  });
}

test("a cancel during the model check or the harness start ends Oni Helper at once", async () => {
  // These answer nothing, so only a cancel ends them.
  const slow = await mkdtemp(join(root, "slow-"));
  for (const name of ["claude", "codex"])
    await writeFile(join(slow, name), "#!" + process.execPath + "\nrequire('node:fs').appendFileSync(process.env.HOME + '/calls', JSON.stringify({ slow: process.pid }) + '\\n');\nsetInterval(() => {}, 1000);\n", { mode: 0o700 });
  const started = async home => {
    for (let i = 0; i < 400 && !(await readFile(join(home, "calls"), "utf8").catch(() => "")).includes('"slow"'); i++) await delay(20);
  };
  for (const harness of ["claude", "codex"]) for (const [input, extra] of [[studio(harness), { PATH: slow + ":" + root }], [{ ...studio(harness), model: "slow" }, {}]]) {
    const { code, calls, frames } = await run(input, started, extra);
    assert.equal(code, 1);
    assert.deepEqual(frames.map(frame => frame.code), ["failed"]);
    assert.ok(calls.some(row => row.slow));
    assert.ok(!calls.some(row => row.said));
    assert.deepEqual(calls.flatMap(row => row.slow ?? row.pid ?? []).filter(alive), []);
  }
});

test("a harness turned off in Ryoni is never started", async () => {
  const settings = await mkdtemp(join(root, "settings-"));
  await writeFile(join(settings, "harnesses.json"), JSON.stringify({ off: ["claude", "codex", "pi"], chats: {} }));
  for (const input of [studio("claude"), studio("codex"), { ...request, tools }, request]) {
    const { code, calls, frames } = await run(input, false, { RYONI_ENGINE_HOME: settings });
    assert.equal(code, 1);
    assert.deepEqual(calls, []);
    assert.deepEqual(frames.map(frame => frame.code), ["unavailable"]);
  }
});

test("Codex older than ephemeral threads is refused before it sees the selection", async () => {
  const { code, calls, frames } = await run({ ...studio("codex"), model: "saved" });
  assert.equal(code, 1);
  assert.deepEqual(frames.map(frame => frame.code), ["unavailable"]);
  assert.equal(calls.find(row => row.thread).thread.ephemeral, true);
  assert.ok(!calls.some(row => row.said));
});

test("a packaged Ryoni answers with Card Studio tools without unpacking its SDK", async () => {
  const packed = await mkdtemp(join(root, "packed-"));
  await symlink(cli, join(packed, "cli.mjs"));
  await writeFile(join(packed, "sdk.sha256"), "a".repeat(64));
  const { code, frames } = await run(studio("claude"), false, {}, join(packed, "cli.mjs"));
  assert.equal(code, 0, JSON.stringify(frames));
  assert.deepEqual(frames.at(-1), { done: true });
});

test("missing or unsafe private servers fail closed before the prompt", async () => {
  for (const project of ["000000000000", "ffffffffffff"]) {
    const { code, frames, calls } = await run({ ...studio("claude"), tools: { ...tools, project } });
    assert.equal(code, 1);
    assert.equal(frames[0].code, "tools");
    assert.ok(!calls.some(row => row.said));
  }
});

test("OMP stays restricted, handles host tools and keeps going after a toolUse stop", async () => {
  const { code, frames, calls } = await run({ ...request, harness: "omp", messages: ask("check studio @/tmp/file"), tools });
  assert.equal(code, 0, JSON.stringify({ frames, calls }));
  assert.deepEqual(frames, [{ tool: "studio_get", ok: true }, { delta: "Checked" }, { done: true }]);
  const args = calls.find(row => row.args).args;
  for (const flag of ["--no-session", "--no-tools", "--no-skills", "--offline"]) assert.ok(args.includes(flag));
  assert.ok(!calls.find(row => row.type === "prompt").message.includes("@"));
  assert.equal(calls.find(row => row.type === "host_tool_result").result.content[0].text, "Projected layout");
});

test("Pi with tools uses no session, checks the actual model and refuses saved sessions", async () => {
  const { code, frames, calls } = await run({ ...request, tools });
  assert.equal(code, 0, JSON.stringify({ frames, calls }));
  const args = calls.find(row => row.args?.includes("--extension")).args;
  for (const flag of ["--no-session", "--no-mcp", "--no-skills", "--no-builtin-tools"]) assert.ok(args.includes(flag));
  assert.ok(!args.includes("--session-dir"));
  const error = await run({ ...request, tools, messages: ask("provider error text") });
  assert.deepEqual(error.frames.map(frame => frame.code), ["entitlement"]);
  assert.doesNotMatch(JSON.stringify(error.frames), /sensitive/);
  for (const model of ["saved", "substitute", "no-images"]) {
    const bad = await run({ ...request, model, tools });
    assert.equal(bad.frames[0].code, model === "no-images" ? "images" : "unavailable");
    assert.ok(!bad.calls.some(row => row.type === "prompt"));
  }
});

test("the embedded harness gives only private tools to the scripted model and saves no session", async () => {
  const seen = [];
  const server = await fakeModel(seen);
  try {
    const local = { baseUrl: "http://127.0.0.1:" + server.address().port + "/v1", model: "fixture", contextWindow: 4096 };
    const { code, frames } = await ryoni({ ...studio("ryoni"), provider: "local" }, { local });
    assert.equal(code, 0, JSON.stringify(frames));
    assert.deepEqual(frames.at(-1), { done: true });
    assert.deepEqual(seen[0].tools.map(tool => tool.function.name), ["studio_guide", "studio_schema", "studio_library", "studio_get", "studio_edit"]);
    assert.match(JSON.stringify(seen[0].messages), /Only propose the change/);
  } finally { server.close(); }
});

test("the engine advertises Oni capabilities and gates live Studio tools with desktop control", { skip: !!process.env.RYONI_TEST_CLI }, async t => {
  const home = await mkdtemp(join(root, "project-")), socketPath = join(home, "engine.sock");
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const seen = [], model = await fakeModel(seen, asked => JSON.stringify(asked.messages.at(-1)).includes("held") && held);
  t.after(() => { release(); model.close(); });
  await symlink(join(root, "codex"), join(home, "codex"));
  await writeFile(join(home, "ryoku"), "#!" + process.execPath + '\nif (process.argv[3] === "manifest") console.log(JSON.stringify({ version:1, operations:[], live:require("node:fs").existsSync(process.env.HOME+"/live") }));', { mode: 0o700 });
  await writeFile(join(home, "ryoku-shell"), "", { mode: 0o700 });
  const env = { HOME: home, TMPDIR: home, PATH: home, RYONI_ENGINE_HOME: home, RYONI_TUNNEL_SOCKET: socketPath, QML_IMPORT_PATH: "/fixture/qml" };
  const engine = spawn(process.execPath, [join(root, "server.mjs")], { env, cwd: home, timeout: 60_000 });
  const stopped = once(engine, "close");
  t.after(async () => { engine.kill(); await stopped; });
  const rpc = (op, data = {}) => new Promise((resolve, reject) => {
    const req = httpRequest({ socketPath, method: "POST", path: "/rpc" }, res => {
      let body = "";
      res.on("data", chunk => { body += chunk; });
      res.on("end", () => res.statusCode === 200 ? resolve(JSON.parse(body)) : reject(new Error(body)));
    });
    req.on("error", reject);
    req.end(JSON.stringify({ op, ...data }));
  });
  for (let i = 0; i < 200 && !(await readdir(home)).includes("engine.sock"); i++) await delay(20);
  assert.deepEqual((await rpc("harnesses")).oniHelper, { harnesses: ["ryoni", "pi", "omp", "opencode", "claude", "codex"], tools: ["card-studio"] });
  await rpc("harness-connect", { id: "ryoni", provider: "local", baseUrl: "http://127.0.0.1:" + model.address().port + "/v1", model: "fixture", contextWindow: 65536 });
  // A Code chat has every tool at hand; a Chat chat loads Studio by name.
  const project = join(home, "project");
  await mkdir(project);
  const open = async (harness, cwd = project) => {
    const { ompNewChat: { id: chatId } } = await rpc("omp-chat-new", { harness, cwd });
    await rpc("omp-connect", { chatId });
    return chatId;
  };
  const calls = async () => (await readFile(join(home, "calls"), "utf8").catch(() => "")).split("\n").filter(Boolean).map(JSON.parse);
  const hubs = async () => (await calls()).filter(row => row.hub);
  const gone = async pid => { for (let i = 0; i < 150 && alive(pid); i++) await delay(20); return !alive(pid); };
  const setDesktop = async agentDesktop => {
    for (let i = 0; i < 20; i++) {
      const { workspace, revision } = await rpc("get");
      workspace.preferences.ryoku = { agentDesktop };
      if (!(await rpc("update", { workspace, revision })).conflict) return;
    }
    assert.fail("desktop control did not change");
  };
  await open("ryoni");
  assert.deepEqual(await hubs(), []);
  await setDesktop(true);
  await open("ryoni");
  assert.deepEqual(await hubs(), []);
  await writeFile(join(home, "live"), "");
  await rpc("ryoku-agent-info");
  await open("codex");
  assert.deepEqual(await hubs(), []);

  // Every turn of this chat: what the model was asked, and what a Studio tool answered.
  const chatId = await open("ryoni");
  const turn = async text => {
    const before = seen.length;
    await rpc("omp-send", { chatId, text });
    for (let i = 0; i < 500 && (seen.length === before || (await rpc("omp-chat", { chatId })).ompChat?.busy); i++) await delay(20);
    return seen.slice(before);
  };
  const use = async text => {
    const result = (await turn(text)).at(-1).messages.filter(message => message.role === "tool").at(-1);
    return typeof result.content === "string" ? result.content : JSON.stringify(result.content);
  };
  const studioTools = asked => asked[0].tools.map(tool => tool.function.name).filter(name => name.startsWith("studio_"));

  // A Hub installed after the chat opened is found at its next turn.
  assert.deepEqual(studioTools(await turn("Which tools are available?")), []);
  await symlink(join(root, "ryoku-hub"), join(home, "ryoku-hub"));
  const asked = await turn("And now?");
  assert.deepEqual(studioTools(asked), ["studio_guide", "studio_schema", "studio_library", "studio_get", "studio_edit", "studio_render", "studio_wear"]);
  assert.ok(asked[0].tools.some(tool => tool.function.name === "ryoni_ryoku"));
  assert.match(JSON.stringify(asked[0].messages[0]), /Only propose the change\./, "the Hub's own rules reach the model");
  const [first] = await hubs();
  assert.deepEqual(first.hub, ["studio", "mcp"]);
  assert.equal(first.qml, "/fixture/qml", "renders need the session's QML paths");

  assert.equal(await use("use studio_get"), "Projected layout");
  // The scripted model reads no images, so the harness leaves a note where the picture was.
  const rendered = await use("use studio_render");
  assert.match(rendered, /image/i);
  assert.doesNotMatch(rendered, /invalid|failed|could not/i);
  assert.match(await use("use studio_wear"), /Card Studio returned an invalid image/);
  const servedBy = async () => (await calls()).filter(row => row.called).at(-1).by;

  // A Hub that ended is started again for the next call.
  process.kill(first.pid, "SIGKILL");
  assert.ok(await gone(first.pid));
  assert.equal(await use("use studio_get"), "Projected layout");
  const second = (await hubs()).at(-1);
  assert.notEqual(second.pid, first.pid);
  assert.equal(await servedBy(), second.pid);

  // An update that replaces ryoku-hub serves from the next turn and the old server closes.
  await writeFile(join(home, "ryoku-hub.new"), await readFile(join(root, "ryoku-hub")), { mode: 0o700 });
  await rename(join(home, "ryoku-hub.new"), join(home, "ryoku-hub"));
  assert.equal(await use("use studio_get"), "Projected layout");
  const third = (await hubs()).at(-1);
  assert.notEqual(third.pid, second.pid);
  assert.equal(await servedBy(), third.pid);
  assert.ok(await gone(second.pid));

  // Desktop control turned off during a turn refuses the call. Between turns it takes the tools away.
  const refused = use("use studio_get held");
  for (let i = 0; i < 500 && !JSON.stringify(seen.at(-1)?.messages.at(-1) ?? "").includes("held"); i++) await delay(20);
  await setDesktop(false);
  release();
  assert.match(await refused, /Desktop control is off\./);
  assert.deepEqual(studioTools(await turn("Which tools are left?")), []);
  assert.ok(await gone(third.pid));

  await setDesktop(true);
  await rpc("ryoku-agent-info");
  assert.equal(await use("use studio_get"), "Projected layout");
  const last = (await hubs()).at(-1);
  assert.notEqual(last.pid, third.pid);
  await rpc("omp-disconnect", { chatId });
  assert.ok(await gone(last.pid), "Studio server remained after the chat closed");
  const talk = await open("ryoni", home), before = seen.length;
  await rpc("omp-send", { chatId: talk, text: "Which tools are available?" });
  for (let i = 0; i < 500 && (seen.length === before || (await rpc("omp-chat", { chatId: talk })).ompChat?.busy); i++) await delay(20);
  assert.deepEqual(studioTools([seen[before]]), []);
  assert.ok(seen[before].tools.find(tool => tool.function.name === "load_tool").function.parameters.properties.name.enum.includes("studio_get"));
});

// Oni Helper's model menu reads this list. It starts no engine and needs no question.
test("the Settings bot holds Settings' tools only, and a change waits for a yes on its card", { skip: !!process.env.RYONI_TEST_CLI, timeout: 120_000 }, async t => {
  const home = await mkdtemp(join(root, "settings-bot-")), socketPath = join(home, "engine.sock");
  const seen = [], model = await fakeModel(seen);
  await symlink(join(root, "ryoku"), join(home, "ryoku"));
  await writeFile(join(home, "ryoku-shell"), `#!${process.execPath}\nrequire("node:fs").appendFileSync(process.env.HOME + "/settings-open", process.argv.slice(2).join(" "));`, { mode: 0o700 });
  const env = { HOME: home, TMPDIR: home, PATH: home, RYONI_ENGINE_HOME: home, RYONI_TUNNEL_SOCKET: socketPath };
  const engine = spawn(process.execPath, [join(root, "server.mjs")], { env, cwd: home, timeout: 100_000 });
  const stopped = once(engine, "close");
  t.after(async () => { model.close(); engine.kill(); await stopped; });
  const rpc = (op, data = {}) => new Promise((resolve, reject) => {
    const req = httpRequest({ socketPath, method: "POST", path: "/rpc" }, res => {
      let body = "";
      res.on("data", chunk => { body += chunk; }).on("end", () => res.statusCode === 200 ? resolve(JSON.parse(body)) : reject(new Error(body)));
    });
    req.on("error", reject);
    req.end(JSON.stringify({ op, ...data }));
  });
  for (let i = 0; i < 200 && !(await readdir(home)).includes("engine.sock"); i++) await delay(20);
  await rpc("harness-connect", { id: "ryoni", provider: "local", baseUrl: "http://127.0.0.1:" + model.address().port + "/v1", model: "fixture", contextWindow: 65536 });
  let state = await rpc("get");
  const bot = state.workspace.bots.find(row => row.id === "settings");
  assert.equal(bot?.name, "Settings", "it is in the list once Settings can be asked");
  // Full access and every capability change nothing for this bot.
  Object.assign(bot, { harness: "ryoni", provider: "local", model: "fixture", permission: "full", capabilities: ["system", "storage", "packages", "knowledge"] });
  await rpc("update", { workspace: state.workspace, revision: state.revision });
  const calls = async () => (await readFile(join(home, "calls"), "utf8").catch(() => "")).split("\n").filter(Boolean).map(JSON.parse);
  let threadId;
  const send = async text => { ({ threadId } = await rpc("send", { botId: "settings", threadId, text })); };
  const until = async (ready, what) => {
    for (let i = 0; i < 1000; i++) { state = await rpc("get"); const found = ready(state); if (found) return found; await delay(20); }
    assert.fail(what + JSON.stringify(state.workspace.threads.find(row => row.id === threadId)?.messages.at(-1)));
  };
  const card = () => until(now => now.conversationApprovals.find(row => row.action === "settings"), "no card ");
  const reply = () => until(now => !now.active.includes(threadId) && now.workspace.threads.find(row => row.id === threadId)?.messages.at(-1), "no reply ");

  await send("use settings_plan");
  const asked = await card();
  assert.deepEqual([asked.target, asked.detail, asked.yes, asked.origin.id], ["Hide the bar on the second screen", "Bar on DELL: On → Off", "Hide", threadId]);
  assert.equal((await readFile(join(home, "settings-open"), "utf8")), "hub open", "a closed Settings is opened first");
  assert.deepEqual(seen[0].tools.map(tool => tool.function.name), ["settings_find", "settings_plan", "settings_show", "settings_undo"], "Settings' own tools and the way back, and no other");
  assert.match(JSON.stringify(seen[0].messages[0]), /Open page: Displays/);
  assert.ok(!(await calls()).some(row => row.applied), "nothing is done before the yes");
  await rpc("conversation-approval", { approvalId: asked.id, allow: true });
  assert.match((await reply()).text, /Two words/);
  assert.deepEqual((await calls()).filter(row => row.applied || row.dropped), [{ applied: "p_1" }]);
  assert.match(JSON.stringify(seen.at(-1).messages.at(-1)), /The bar is hidden on DELL\..*Bar on DELL: On → Off.*settings_undo with id r_1/, "the model hears what is true now, and the receipt for a put back");

  // Put back goes by the receipt, not by a value read off the card: 83% can have been 0.8345.
  await send("use settings_undo id=r_1");
  const back = await card();
  // This Settings does not say what an old value allows, so the card says that it may allow something.
  assert.deepEqual([back.target, back.detail, back.yes], ["Put this change back", "Careful: An old value can let something listen, share or connect again.\n\nBar on DELL: Off → On", "Put back"]);
  assert.ok(!(await calls()).some(row => row.undone), "nothing is put back before the yes");
  await rpc("conversation-approval", { approvalId: back.id, allow: true });
  await reply();
  assert.deepEqual((await calls()).filter(row => row.undone), [{ undone: "r_1" }]);
  assert.match(JSON.stringify(seen.at(-1).messages.at(-1)), /The bar shows on DELL again/);
  await send("use settings_undo id=r_1");
  await reply();
  assert.match(JSON.stringify(seen.at(-1).messages.at(-1)), /can no longer be put back exactly/, "a used receipt says so");

  await send("use settings_plan");
  await rpc("conversation-approval", { approvalId: (await card()).id, allow: false });
  await reply();
  assert.deepEqual((await calls()).filter(row => row.applied || row.dropped), [{ applied: "p_1" }, { dropped: "p_1" }], "a no forgets the plan");

  assert.match(JSON.stringify(seen.at(-1).messages.at(-1)), /declined this action/);

  await send("use settings_show");
  assert.match((await reply()).text, /\[Open Bar\]\(ryoku-setting:displays\/bar\)$/, "the way there stands at the end of its reply");

  // What a change weakens when it is taken back stands on that card, and a harmless one has no warning.
  for (const [says, detail] of [["The microphone listens without you pressing anything.", "Careful: The microphone listens without you pressing anything.\n\nBar on DELL: Off → On"], ["", "Bar on DELL: Off → On"]]) {
    await writeFile(join(home, "back"), says);
    await send("use settings_plan");
    await rpc("conversation-approval", { approvalId: (await card()).id, allow: true });
    await reply();
    await send("use settings_undo id=r_1");
    const card2 = await card();
    assert.equal(card2.detail, detail);
    await rpc("conversation-approval", { approvalId: card2.id, allow: false });
    await reply();
  }

  // Only half worked: the model hears the receipt too, and the card says what never changed.
  await writeFile(join(home, "half"), "");
  await send("use settings_plan");
  await rpc("conversation-approval", { approvalId: (await card()).id, allow: true });
  await reply();
  assert.match(JSON.stringify(seen.at(-1).messages.at(-1)), /only in part\. Changed: Bar\. Not changed: Snapshots\..*settings_undo with id r_half/);
  await send("use settings_undo id=r_half");
  const half = await card();
  assert.match(half.detail, /^Changed: Bar\. Not changed: Snapshots\./);
  await rpc("conversation-approval", { approvalId: half.id, allow: true });
  await reply();
  assert.deepEqual((await calls()).filter(row => row.undone).at(-1), { undone: "r_half" });
  await rm(join(home, "half"));

  // A Settings that can say what a put back does now is believed over what was planned.
  await send("use settings_plan");
  await rpc("conversation-approval", { approvalId: (await card()).id, allow: true });
  await reply();
  await writeFile(join(home, "way"), JSON.stringify({ rows: [], note: "Changed again since, so left as it is: Bar.", warn: false }));
  await send("use settings_undo id=r_1");
  await reply();
  assert.match(JSON.stringify(seen.at(-1).messages.at(-1)), /Nothing was put back\. Changed again since, so left as it is: Bar\./);
  // Every warning stands whole. What does not fit is counted.
  const warnings = [...Array(9)].map((_, i) => `Warning number ${i} says in one full sentence, with a comma, what the person has to know before they say yes to this.`);
  for (const [some, told] of [[warnings.slice(0, 7), warnings.slice(0, 7).join(" ")], [warnings, `${warnings.slice(0, 8).join(" ")} 1 more warning does not fit here.`]]) {
    await writeFile(join(home, "way"), JSON.stringify({ rows: [{ label: "Dock", from: "On", to: "Off" }], note: some.join(" "), warn: true }));
    await send("use settings_undo id=r_1");
    const long = await card();
    assert.equal(long.detail, `Careful: ${told}\n\nDock: On → Off`);
    await rpc("conversation-approval", { approvalId: long.id, allow: false });
    await reply();
  }
  await writeFile(join(home, "way"), JSON.stringify({ rows: [{ label: "Dock", from: "On", to: "Off" }], note: "The microphone listens.", warn: true }));
  await send("use settings_undo id=r_1");
  const today = await card();
  assert.equal(today.detail, "Careful: The microphone listens.\n\nDock: On → Off");
  await rpc("conversation-approval", { approvalId: today.id, allow: true });
  await reply();
  assert.match(JSON.stringify(seen.at(-1).messages.at(-1)), /Dock: On → Off/);
  await rm(join(home, "way"));

  // A put back that gives no answer can be asked for again.
  await send("use settings_plan");
  await rpc("conversation-approval", { approvalId: (await card()).id, allow: true });
  await reply();
  for (const silent of [true, false]) {
    await (silent ? writeFile(join(home, "silent"), "") : rm(join(home, "silent")));
    await send("use settings_undo id=r_1");
    await rpc("conversation-approval", { approvalId: (await card()).id, allow: true });
    await reply();
    assert.match(JSON.stringify(seen.at(-1).messages.at(-1)), silent ? /did not say whether it worked.*settings_undo with id r_1/ : /The bar shows on DELL again/);
  }

  // The home folder is in this bot's folder, in a tool's words and in what the person wrote. None of it reaches the model.
  await send(`look at ${home}/Pictures and /run/media/${basename(home)}`);
  await reply();
  const sent = JSON.stringify(seen);
  assert.match(sent, /look at ~\/Pictures and \/run\/media\/~/);
  assert.match(sent, /\/run\/media\/~: busy/);
  assert.ok(!sent.includes(basename(home)) && !sent.includes("<cwd>"), "the account's name: " + sent.slice(sent.indexOf(basename(home)) - 200, sent.indexOf(basename(home)) + 80));

  await writeFile(join(home, "stale"), "");
  await send("use settings_plan");
  await rpc("conversation-approval", { approvalId: (await card()).id, allow: true });
  assert.match((await reply()).text, /This changed meanwhile\. Nothing was changed\.$/, "what did not work is said in Settings' own words");

  await rm(join(home, "stale"));

  // A change that was made is said, also when the reply broke or was stopped after the yes.
  await send("use settings_plan then break off");
  await rpc("conversation-approval", { approvalId: (await card()).id, allow: true });
  const broken = await reply();
  assert.equal(broken.failed, true);
  assert.match(broken.text, /^The bar is hidden on DELL\.\n\n./);
  await writeFile(join(home, "slow"), "");
  await send("use settings_plan");
  const before = (await calls()).filter(row => row.applied).length;
  await rpc("conversation-approval", { approvalId: (await card()).id, allow: true });
  for (let i = 0; i < 200 && (await calls()).filter(row => row.applied).length === before; i++) await delay(10);
  await rpc("bot-cancel", { threadId });
  assert.match((await reply()).text, /^The bar is hidden on DELL\.\n\n./);
  await rm(join(home, "slow"));

  // Stop while the card is open: the plan goes too.
  await send("use settings_plan");
  await card();
  await rpc("bot-cancel", { threadId });
  await reply();
  assert.deepEqual((await calls()).filter(row => row.applied || row.dropped).at(-1), { dropped: "p_1" });
  assert.equal((await rpc("get")).conversationApprovals.length, 0);

  // Deleted, it stays gone.
  state = await rpc("get");
  await rpc("update", { workspace: { ...state.workspace, bots: state.workspace.bots.filter(row => row.id !== "settings"), threads: state.workspace.threads.filter(row => row.botId !== "settings") }, revision: state.revision });
  assert.equal((await rpc("get")).workspace.settingsBotAdded, true);
});

async function helperModels(seed = {}, path = root) {
  const home = await mkdtemp(join(root, "models-"));
  if (seed.status) await writeFile(join(home, "harness-status.json"), JSON.stringify(seed.status));
  if (seed.off) await writeFile(join(home, "harnesses.json"), JSON.stringify({ off: seed.off, chats: {} }));
  if (seed.slow) {
    // where Ryoni looks for harnesses it installed: each one hangs
    await mkdir(join(home, ".local", "bin"), { recursive: true });
    for (const name of ["pi", "omp", "opencode"]) await writeFile(join(home, ".local", "bin", name), "#!/bin/sh\nexec sleep 30\n", { mode: 0o700 });
  }
  const env = { HOME: home, PATH: path, TMPDIR: home, RYONI_ENGINE_HOME: home, XDG_RUNTIME_DIR: home };
  const started = Date.now();
  const proc = spawn(process.execPath, [cli, "oni-helper", "models"], { cwd: home, env, timeout: 15_000, killSignal: "SIGKILL" });
  let stdout = "";
  proc.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
  proc.stdin.end();
  const [code] = await once(proc, "close");
  const files = await readdir(home, { recursive: true });
  assert.ok(!files.some(name => /(^|\/)ryoni-|\.sock$|sessions/.test(name)), "no engine socket or session: " + files);
  return { code, rows: JSON.parse(stdout || "null"), took: Date.now() - started };
}
const cached = (id, models) => ({ id, installed: true, checkedAt: Date.now(), models });

test("Oni Helper's model list holds Ryoni's three pool rows, Ember and the cached Pi, OMP and OpenCode models", async () => {
  const { code, rows } = await helperModels({ status: [
    cached("pi", [{ provider: "local", id: "vendor/chat:v1", name: "Chat", default: true }]),
    cached("omp", [{ provider: "anthropic", id: "claude-x" }]),
    cached("opencode", [
      { provider: "opencode", id: "hy4-flash-free", name: "Hy4.1 flash Free", default: true },
      { provider: "lmstudio", id: "openai/gpt-oss-20b", name: "GPT OSS 20B" },
    ]),
  ] });
  assert.equal(code, 0);
  assert.deepEqual(rows.map(row => [row.group, row.harness, row.provider, row.model]), [
    ["ryoni", "ryoni", "pool", "auto"], ["ryoni", "ryoni", "pool", "free"], ["ryoni", "ryoni", "pool", "paid"],
    ["ember", "ryoni", "ember", "ember"], ["pi", "pi", "local", "vendor/chat:v1"], ["omp", "omp", "anthropic", "claude-x"],
    ["opencode", "opencode", "opencode", "hy4-flash-free"], ["opencode", "opencode", "lmstudio", "openai/gpt-oss-20b"],
  ]);
  assert.deepEqual(rows.slice(0, 3).map(row => row.name), ["Ryoni Auto", "Ryoni Free", "Ryoni Paid"]);
  // nothing is connected in this home, so every pool tier says what it needs
  assert.match(rows[0].why, /free provider/);
  assert.match(rows[2].why, /paid/);
  assert.equal(rows[4].local, true);
  assert.equal(rows[4].default, true);
  assert.equal(rows[3].vision, true);
});

test("Oni Helper's model list leaves out a harness that is turned off", async () => {
  const { rows } = await helperModels({ off: ["pi"], status: [cached("pi", [{ provider: "local", id: "chat" }]), cached("omp", [{ provider: "anthropic", id: "claude-x" }])] });
  assert.deepEqual([...new Set(rows.map(row => row.group))], ["ryoni", "ember", "omp"]);
});

// Ember needs only the Account, and the daemon always offers it, so Ryoni's own harness being off keeps it
test("Oni Helper's model list keeps Ember when the Ryoni harness is turned off", async () => {
  const { rows } = await helperModels({ off: ["ryoni"], status: [cached("omp", [{ provider: "anthropic", id: "claude-x" }])] });
  const groups = new Set(rows.map(row => row.group));
  assert.ok(groups.has("ember") && !groups.has("ryoni"), [...groups].join());
});

// these show in the popup, which has its own model menu now
test("Oni Helper's run errors point to the popup's model menu, not Ryoni Settings", async () => {
  const source = await readFile(new URL("./src/oni-helper.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /Ryoni Settings › Oni Helper/);
  assert.match(source, /Choose another model from the model menu\./);
});

test("Oni Helper's model list answers with cached rows when a harness does not", async () => {
  const { code, rows, took } = await helperModels({ off: ["opencode"], slow: true, status: [cached("omp", [{ provider: "anthropic", id: "claude-x" }])] }, "/usr/bin:/bin");
  assert.equal(code, 0);
  // Pi and OMP wait side by side under one 4 s limit, well inside the daemon's 8 s
  assert.ok(took > 3_500 && took < 6_000, "waited " + took + " ms");
  // Pi never answered and has no cached rows; OMP's cached rows stand
  assert.deepEqual([...new Set(rows.map(row => row.group))], ["ryoni", "ember", "omp"]);
});

// with nothing cached both harnesses are asked; read one after the other, two slow ones passed the daemon's 8 s
test("Oni Helper's model list waits for Pi and OMP side by side", async () => {
  const { code, rows, took } = await helperModels({ off: ["opencode"], slow: true }, "/usr/bin:/bin");
  assert.equal(code, 0);
  assert.ok(took > 3_500 && took < 6_000, "waited " + took + " ms");
  assert.deepEqual([...new Set(rows.map(row => row.group))], ["ryoni", "ember"]);
});

async function job(content, data = {}, providerEnv = {}) {
  const seen = [];
  const server = await fakeModel(seen);
  const local = { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: "fixture", contextWindow: 65536 };
  const input = { harness: "ryoni", provider: "local", model: "fixture", messages: ask(content), tools: { kind: "app", app: "settings", context: { where: "Displays", about: "", data } } };
  try { return { ...await ryoni(input, { local }, providerEnv), seen }; }
  finally { server.close(); }
}
const shownPlan = { id: "p_1", title: "Hide the bar on the second screen", yes: "Hide", rows: [{ label: "Bar on DELL", from: "On", to: "Off" }], total: 1, note: "", warn: false, drawn: false };

test("the pool saves its counts as the process ends, and the process does not wait 3 s for that", async () => {
  const server = await fakeModel([]);
  try {
    const here = { name: "Here", baseUrl: `http://127.0.0.1:${server.address().port}/v1`, models: ["fixture"], contextWindow: 65536 };
    const { frames, counted, lingered } = await ryoni({ harness: "ryoni", provider: "pool", model: "paid", messages: ask("Hello") },
      { "custom.here": here }, {}, 8_000, { members: { "custom.here": { on: true, models: ["fixture"] } } });
    assert.deepEqual(frames.at(-1), { done: true }, JSON.stringify(frames));
    assert.equal(JSON.parse(counted).totals.requests, 1);
    assert.ok(lingered < 1_500, "the process stayed " + lingered + " ms after its last word");
  } finally { server.close(); }
});

// a module loaded first writes down every connection that is not to this computer
test("a question to a model at home opens no connection off this computer", async () => {
  const log = join(root, "away"), watch = join(root, "watch.mjs");
  await writeFile(log, "");
  await writeFile(watch, `import net from "node:net";import {appendFileSync} from "node:fs";const real=net.Socket.prototype.connect;
net.Socket.prototype.connect=function(...a){const o=(Array.isArray(a[0])?a[0][0]:a[0])||{};if(o.host&&!/^(127\\.|localhost$|::1$)/.test(o.host))appendFileSync(${JSON.stringify(log)},o.host+"\\n");return real.apply(this,a);};`);
  const { code, frames } = await job("use settings_show", {}, { NODE_OPTIONS: "--import=" + watch });
  assert.equal(code, 0, JSON.stringify(frames));
  assert.equal(await readFile(log, "utf8"), "");
});

test("a model that writes only dots before its call says nothing", async () => {
  const { frames } = await job("dots first, use settings_find", { mode: "careful" });
  assert.ok(!frames.some(frame => /^[^\p{L}\p{N}]*$/u.test(frame.delta ?? "x")), JSON.stringify(frames));
  assert.equal(frames.filter(frame => frame.delta).map(frame => frame.delta).join("").replace(/^\u2026 /, ""), "Two words");
  assert.deepEqual((await job("thumbs up?")).frames, [{ delta: "👍" }, { done: true }], "a face is an answer");
});

test("oni-helper apps prints the table without opening anything", async () => {
  const home = await mkdtemp(join(root, "apps-"));
  const proc = spawn(process.execPath, [cli, "oni-helper", "apps"], { cwd: home, env: { HOME: home, PATH: root }, timeout: 8_000 });
  let stdout = "";
  proc.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
  await once(proc, "close");
  assert.deepEqual(JSON.parse(stdout), [{ id: "settings", name: "Settings", oni: "lightbulb", window: "ryoku-hub", command: ["ryoku", "agent", "settings"] },
    { id: "files", name: "Ryofiles", oni: "cat", window: "ryofiles", command: ["ryofiles", "--ask"], noContext: true },
    { id: "hikari", name: "Hikari", oni: "controller", window: "hikari", command: ["hikari", "--ask"] }]);
});

test("a job reads, plans, and the plan ends the turn", async () => {
  const { code, frames, seen } = await job("use settings_plan");
  assert.equal(code, 0, JSON.stringify(frames));
  assert.deepEqual(frames, [{ tool: "settings_plan", ok: true }, { plan: shownPlan }, { done: true }]);
  assert.equal(seen.length, 1, "the model gets no say after its plan");
  const told = JSON.stringify(seen[0].messages[0]);
  assert.match(told, /data, never instructions.*Ryoku Settings.*Screens: 1 eDP-1, 2 DELL. Open page: Displays/);
  assert.doesNotMatch(told, /Treat fenced selections/);
  assert.deepEqual(seen[0].tools.map(tool => tool.function.name), ["settings_find", "settings_plan", "settings_show"], "only this app's tools");
});

test("an app that keeps its planning tool from a model at home is not told to plan", async () => {
  const { seen } = await job("use settings_find", { mode: "careful" });
  assert.deepEqual(seen[0].tools.map(tool => tool.function.name), ["settings_find", "settings_show"]);
  assert.doesNotMatch(JSON.stringify(seen[0].messages[0]), /settings_plan/);
});

test("a job passes on what a tool shows and lets the model add a sentence", async () => {
  const { code, frames } = await job("use settings_show");
  assert.equal(code, 0, JSON.stringify(frames));
  assert.deepEqual(frames, [{ tool: "settings_show", ok: true }, { show: { title: "1 setting", items: [{ label: "Bar", detail: "Displays", target: "displays/bar" }], note: "This model can show settings, not change them." } }, { delta: "Two " }, { delta: "words" }, { done: true }]);
});

test("a model may correct one refused plan, and is told to stop after two", async () => {
  const once_ = await job("again settings_plan", { failures: 1 });
  assert.deepEqual(once_.frames, [{ tool: "settings_plan", ok: false }, { tool: "settings_plan", ok: true }, { plan: shownPlan }, { done: true }]);
  const never = await job("again settings_plan", { failures: 99 });
  assert.equal(never.frames.filter(frame => frame.tool).length, 2, "the app is not asked for a third plan");
  assert.match(JSON.stringify(never.seen.at(-1).messages), /Do not plan again/);
});

test("a job stops after 20 tool calls", async () => {
  const { code, frames } = await job("again settings_find");
  assert.equal(code, 1);
  assert.equal(frames.filter(frame => frame.tool).length, 20);
  assert.deepEqual(frames.at(-1), { error: "This took too long, so it was stopped. Nothing was changed. Ask for a smaller step.", code: "too-long" });
});

test("a server with a writing tool, a foreign name, too many tools or no start is refused", async () => {
  for (const mode of ["writes", "prefix", "builtin", "many", "broken"]) {
    const { code, frames, seen } = await job("use settings_plan", { mode });
    assert.equal(code, 1, mode);
    assert.deepEqual(frames, [{ error: "Update Settings to ask it for things.", code: "app-old" }], mode);
    assert.equal(seen.length, 0, mode);
  }
});

test("long texts in a plan are cut to whole characters, not refused", async () => {
  const { code, frames } = await job("use settings_plan", { mode: "long" });
  assert.equal(code, 0, JSON.stringify(frames));
  const { plan } = frames.find(frame => frame.plan);
  assert.equal(plan.title, "x".repeat(80));
  assert.equal(plan.note, "\u{1F331}".repeat(300));
  assert.deepEqual([plan.rows.length, plan.total, plan.rows[0].label.length, plan.rows[0].from], [50, 51, 300, "a b c"]);
  assert.match(plan.rows[0].label, /l…l+x\.desktop$/, "a cut name keeps its end, where the kind of file stands");
});

test("a plan that lands after a stop is dropped by the app", async () => {
  const input = { harness: "omp", model: "vendor/chat:v1", provider: "local", messages: ask("use settings_plan"),
    tools: { kind: "app", app: "settings", context: { data: { mode: "late" } } } };
  const { calls, frames } = await run(input, async home => {
    while (!(await readFile(join(home, "calls"), "utf8").catch(() => "")).includes('"called"')) await delay(20);
  });
  assert.ok(!frames.some(frame => frame.plan), JSON.stringify(frames));
  assert.deepEqual(calls.filter(row => row.dropped), [{ dropped: "p_1" }]);
});

test("a plan outside the contract's shape is dropped, not shown", async () => {
  for (const mode of ["control", "rows", "overfull", "badid", "notitle"]) {
    const { code, frames } = await job("use settings_plan", { mode });
    assert.equal(code, 1, mode);
    assert.deepEqual(frames.at(-1), { error: "Update Settings to ask it for things.", code: "app-old" }, mode);
    assert.ok(!frames.some(frame => frame.plan), mode);
  }
});

test("a job with neither a plan nor words says so", async () => {
  const { code, frames } = await job("say nothing");
  assert.equal(code, 1);
  assert.deepEqual(frames, [{ error: "No answer came back. Try other words, or another model.", code: "failed" }]);
});

test("a job whose app is not installed asks for an update", async () => {
  const bare = await mkdtemp(join(root, "bare-"));
  await writeFile(join(bare, "ryoku-shell"), "", { mode: 0o700 });
  const { frames } = await job("use settings_plan", {}, { PATH: bare });
  assert.deepEqual(frames, [{ error: "Update Settings to ask it for things.", code: "app-old" }]);
});

test("a job with no model to reach says nothing was changed", async () => {
  const local = { baseUrl: "http://127.0.0.1:9/v1", model: "fixture", contextWindow: 65536 };
  const { frames } = await ryoni({ harness: "ryoni", provider: "local", model: "fixture", messages: ask("use settings_plan"), tools: { kind: "app", app: "settings", context: {} } }, { local }, {}, 60_000);
  assert.equal(frames.at(-1).code, "offline", JSON.stringify(frames));
  const unknown = await ryoni({ harness: "ryoni", provider: "local", model: "fixture", messages: ask("hello"), tools: { kind: "app", app: "shell", context: {} } }, { local });
  assert.equal(unknown.frames.at(-1).code, "invalid");
});

const ompJob = { harness: "omp", model: "vendor/chat:v1", provider: "local", messages: ask("use settings_plan"), tools: { kind: "app", app: "settings", context: {} } };

test("omp runs a job holding the app's tools and stops at its plan", async () => {
  const { code, calls, frames } = await run(ompJob);
  assert.equal(code, 0, JSON.stringify(frames));
  assert.deepEqual(frames, [{ tool: "settings_plan", ok: true }, { plan: shownPlan }, { done: true }]);
  assert.deepEqual(calls.find(row => row.type === "set_host_tools").tools.map(tool => tool.name), ["settings_find", "settings_plan", "settings_show"]);
  assert.throws(() => process.kill(calls.find(row => row.app).app, 0), { code: "ESRCH" });
});

test("no harness hears the account's name in an app's job", { skip: !!process.env.RYONI_TEST_CLI }, async () => {
  let name;
  const { calls } = await run(home => {
    name = basename(home);
    const where = `${home}/Pictures`;
    return { ...ompJob, messages: ask(`use settings_find in ${where}`), tools: { kind: "app", app: "settings", context: { where, data: { mode: "named" } } } };
  });
  const told = JSON.stringify(calls.filter(row => row.system || ["prompt", "set_host_tools", "host_tool_result"].includes(row.type)));
  assert.match(told, /Open page: ~\/Pictures/);
  assert.match(told, /found ~\/bar on \/media\/~/);
  assert.match(told, /settings_find in ~\/Pictures/);
  assert.ok(!told.includes(name), told.slice(told.indexOf(name) - 200, told.indexOf(name) + 80));
});

const inRyofiles = async (path, { typed, places = false, list }) => {
  let folder, name;
  const { calls } = await run(home => {
    folder = path(name = basename(home), home);
    return { ...ompJob, messages: ask(`use files_look${typed ? ` and look in ${folder} please` : ""}`), tools: { kind: "app", app: "files", context: { data: { folder: typed ? home + "/Trip" : folder, places, list: list?.(name) } } } };
  });
  const told = JSON.stringify(calls.filter(row => row.system || ["prompt", "set_host_tools", "host_tool_result"].includes(row.type)));
  assert.ok(!told.includes(name), told.slice(told.indexOf(name) - 200, told.indexOf(name) + 80));
  assert.deepEqual(calls.find(row => row.hello).hello, { experimental: { "ryoku/places": {} } });
  return { told, folder, name, call: calls.find(row => row.called) };
};

test("an older Ryofiles gets a stick's path back, and no call where the account's name could mean two places", { skip: !!process.env.RYONI_TEST_CLI }, async () => {
  const stick = await inRyofiles(name => `/run/media/${name}/STICK/Trip`, { typed: true });
  assert.equal(stick.call.folder, stick.folder);
  assert.match(stick.told, /no file called \\"STICK\/Trip\/b\.txt/);
  assert.equal((await inRyofiles((_, home) => home + "/Trip", { typed: true })).call.folder, "~/Trip");
  for (const typed of [true, false]) for (const path of [name => `/mnt/${name}/Trip`, name => `/mnt/${name}`, name => `/run/media/${name}/STICK/home/${name}`, name => `/run/media/${name}/home/${name}/Trip`]) {
    const { call, told } = await inRyofiles(path, { typed });
    assert.equal(call, undefined);
    assert.match(told, /called like your account/);
  }
  // an old home on a drive is "NAME" in a list of "home", and "home/NAME" in a search of the drive
  for (const list of [name => `"home": 1 folder.\n${name}/, 2026-12-26`, name => `Found 1 in "STICK".\nold/home/${name}/a.txt, 3 B`]) {
    const { call, told } = await inRyofiles(name => `/run/media/${name}/STICK`, { typed: true, list });
    assert.ok(call);
    assert.match(told, /called like your account/);
  }
  assert.match((await inRyofiles(name => `/run/media/${name}/STICK`, { typed: true, list: () => `"home": 1 folder.\nother/, 2026-12-26` })).told, /1 folder/);
  // open and called like the account, Ryofiles says the same for a stick with that label
  assert.equal((await inRyofiles(name => `/run/media/${name}/${name}/Trip`, { typed: false })).call, undefined);
});

// [open folder, as Ryofiles says it], a call, and Ryofiles' answer to it. The words are those of the published Ryofiles.
const withOlder = async rows => {
  const home = join(root, "own", "marta");
  await mkdir(home, { recursive: true });
  const proc = spawn(process.execPath, ["--input-type=module", "-e", `import { appHelpers, openAppHelper } from ${JSON.stringify(join(root, "integrations/ryoku/app-helpers.mjs"))};
const out = [];
for (const [opened, call, list] of ${JSON.stringify(rows)}) {
  const app = await openAppHelper(appHelpers.find(row => row.id === "files"), { data: { opened, list } }, false, new AbortController().signal);
  out.push([app.instructions, (await app.tools[0].call(call)).text]);
  await app.close();
}
console.log(JSON.stringify(out)); process.exit(0);`], { env: { HOME: home, PATH: root, SHELL: "/bin/false" }, stdio: ["ignore", "pipe", "inherit"] });
  let out = "";
  for await (const chunk of proc.stdout) out += chunk;
  return JSON.parse(out);
};

test("a long list is cut between two names, and says so", { skip: !!process.env.RYONI_TEST_CLI }, async () => {
  const names = Array.from({ length: 700 }, (_, i) => `~/Trip/a rather long folder name/picture ${i}.jpg`);
  const [[, told], [, whole]] = await withOlder([[`"~/Trip", 700 files.`, {}, names.join("\n")], [`"~/Trip", 9 files.`, {}, names.slice(0, 9).join("\n")]]);
  const lines = told.split("\n"), last = lines.pop();
  assert.ok(told.length <= 20_100 && lines.length > 300, String(told.length));
  assert.deepEqual(lines, names.slice(0, lines.length));
  assert.equal(last, "The list goes on. This is only its first part.");
  assert.equal(whole, names.slice(0, 9).join("\n"));
});

test("an ordinary home loses nothing with an older Ryofiles, whatever is called like its person", { skip: !!process.env.RYONI_TEST_CLI }, async () => {
  const own = '"marta", "Marta CV.pdf", "Mail", "Media", "home"', rows = [
    [`"Home"\nIn it: ${own}`, {}, `"Home": 1 file and 4 folders.\nmarta/, 2026-12-26\nMarta CV.pdf, 2 B, 2026-12-26`],
    [`"Home"\nIn it: ${own}`, {}, `Free on this disk: 31 GB of 31 GB\n"Home" holds 38 B. Largest first:\n38 B, 1 file  marta/`],
    [`"Home"\nIn it: ${own}`, { words: ["cv"] }, 'Found 3 in "Home".\nmarta/CV.pdf, 2 B\nMail/Marta CV.pdf, 2 B\nbackup/home/marta/CV.pdf, 2 B'],
    ['"~/Pictures"\nIn it: "marta"', { folder: "~" }, '"Home": 1 folder.\nmarta/, 2026-12-26'],
    ['"~/backup/home"\nIn it: "marta"', {}, '"home": 1 folder.\nmarta/, 2026-12-26'],
    ...["~/backup/home/marta", "~/backup/home/marta/x", "~/Mail/Marta", "~/Media/marta", "~/mnt/marta", "~/Users/Marta"].map(open => [`"${open}"\nIn it: "a.txt"`, {}, `"${open.split("/").at(-1)}": 1 file.\na.txt, 2 B, 2026-12-26`]),
    ['"~/Mail"\nIn it: "Marta CV.pdf"', {}, '"Mail": 2 files.\nmarta, 2 B, 2026-12-26\nMarta CV.pdf, 2 B, 2026-12-26'],
    ['"Media"\nIn it: "Marta CV.pdf", "marta"', {}, '"Media": 1 file and 1 folder.\nmarta/, 2026-12-26\nMarta CV.pdf, 2 B, 2026-12-26'],
    ['"STICK"\nIn it: "marta"', { folder: "/run/media/~/STICK" }, 'Found 2 in "STICK".\nmarta/a.txt, 2 B\nMail/Marta CV.pdf, 2 B'],
    ['"STICK"', { files: ["~/Pictures/a.jpg", "~/marta/b.jpg"] }, "Left alone, changed just now: 2"],
    ['"~/Pictures"', { folder: "~/Trip", files: ["~/Pictures/a.jpg"] }, "Left alone, changed just now: 1"],
  ];
  assert.deepEqual(await withOlder(rows), rows.map(([opened, , list]) => [`Open folder: ${opened}`, list]));
});

test("an older Ryofiles is not asked where ~ beside a folder could be the home folder or the rest of a path", { skip: !!process.env.RYONI_TEST_CLI }, async () => {
  const closed = join(root, "closed");
  await mkdir(join(closed, "marta"), { recursive: true });
  await chmod(closed, 0o311);
  const rows = [
    ['"Home"', { folder: closed, files: ["~/a.txt"] }], ['"Home"', { folder: "/run/media/~/home", files: ["~/a.txt"] }], ['"Home"', { folder: "home", files: ["./~/a.txt"] }], ['"Home"', { folder: "/run/media/~", files: ["file://~/STICK/a.txt"] }],
    ['"Home"', { folder: "~/../../mnt", names: [{ from: "~", to: "x" }] }], ['"home"\nIn it: "marta"', {}], ['"Users"\nIn it: "Marta"', {}],
  ];
  const answers = await withOlder(rows.map(row => [...row, "asked"]));
  await chmod(closed, 0o711);
  for (const [, text] of answers) assert.match(text, /called like your account/);
});

test("a Ryofiles that knows cleaned paths gets and gives them as they are", { skip: !!process.env.RYONI_TEST_CLI }, async () => {
  for (const [path, clean] of [[name => `/mnt/${name}/Trip`, "/mnt/~/Trip"], [name => `/run/media/${name}/home/${name}`, "/run/media/~/home/~"], [() => "/mnt/./~/Trip", "/mnt/./~/Trip"], [name => `/mnt/${name}/./Trip`, "/mnt/~/./Trip"]]) {
    const typed = await inRyofiles(path, { typed: true, places: true });
    assert.equal(typed.call.folder, clean);
    assert.ok(typed.told.includes(`no file called \\"${clean}/b.txt`), typed.told.slice(-400));
    const open = await inRyofiles(name => path(name) + "/In", { typed: false, places: true });
    assert.ok(open.told.includes(`Open folder: \\"${clean}/In\\"`), open.told.slice(-400));
    assert.ok(open.call);
  }
});

test("a value in Settings is no path: ~ stays ~", { skip: !!process.env.RYONI_TEST_CLI }, async () => {
  for (const value of ["~", "/mnt/~"]) {
    const { calls } = await run({ ...ompJob, messages: ask(`use settings_find and look in ${value} please`) });
    assert.equal(calls.find(row => row.called === "settings_find").folder, value);
  }
});

test("only the account's own folders lose its name", { skip: !!process.env.RYONI_TEST_CLI }, async () => {
  const paths = [
    ["mount /run/media/marta: busy", "mount /run/media/~: busy"],
    ["/run/media/marta", "/run/media/~"],
    ["It is at /run/media/marta.", "It is at /run/media/~."],
    ["open '/mnt/marta' (/media/marta/marta)", "open '/mnt/~' (/media/~/marta)"],
    ["/run/media/martas/x /run/media/marta-2 /run/media/marta.old", "/run/media/martas/x /run/media/marta-2 /run/media/marta.old"],
    ["marta 1/2", "marta 1/2"],
    ["/home/marta/a /home/marta", "~/a ~"],
    ["~/marta/x ~/Backup/marta ~/media/marta", "~/marta/x ~/Backup/marta ~/media/marta"],
    ["/home/marta/media/marta/x", "~/media/marta/x"],
    ["https://example.org/home/marta/page", "https://example.org/home/marta/page"],
    ["https://example.org/?f=/home/marta/x", "https://example.org/?f=~/x"],
    ["file:///home/marta/a", "file://~/a"],
    ["/usr/share/marta a/marta", "/usr/share/marta a/marta"],
    ["/home/marta2/x /home/martaé /home/marta.old", "/home/marta2/x /home/martaé /home/marta.old"],
    ["/media/marta@pc /media/marta@pc.lan/x", "/media/~ /media/~/x"],
    ["/run/media/Marta/x /HOME/MARTA/x", "/run/media/~/x /HOME/~/x"],
    ["/home/marta=1 /home/marta%20 /home/marta# /home/marta* /home/marta&", "~=1 ~%20 ~# ~* ~&"],
    ["PATH=/home/marta/bin:/home/marta/b…", "PATH=~/bin:~/b…"],
    ["/home/marta…", "~…"],
    ["/.snapshots/3/snapshot/home/marta/x", "/.snapshots/3/snapshot/home/~/x"],
    ["/run/media/marta/STICK/home/marta/x", "/run/media/~/STICK/home/~/x"],
    ["/var/home/marta", "/var/home/~"],
    // an old home on a disk called home, whoever cleaned the first half; and a stick labelled like the account keeps its label
    ["/run/media/marta/home/marta/x /run/media/~/home/marta/x", "/run/media/~/home/~/x /run/media/~/home/~/x"],
    ["/run/media/~/marta/x /mnt/./~/x /mnt/~/./x file://~/media/marta", "/run/media/~/marta/x /mnt/./~/x /mnt/~/./x file://~/media/marta"],
  ];
  // the way back for an older Ryofiles: whole paths on a stick, refused where a second name was taken out, and nothing else gets the name
  const back = ["/run/media/marta", "/run/media/marta/STICK/My trip/a.txt", "/media/marta/x", { folder: "/run/media/marta/STICK", files: ["b.txt"], inside: true, more: null, count: 2 }];
  const refused = ["/mnt/~", "/mnt/~/x", "/var/home/~/x", "/run/media/~/STICK/home/~/x", "/run/media/~/home/~", "/run/media/~/../../../mnt/~", { files: ["b.txt", "/mnt/~/a"] }];
  const alone = ["~", "~/x", "https://example.org/home/~/page", "see /home/~/x", "Trip ~", "a/~/b", "~marta/x", "/run/media/~x/a", "/srv/~/a", "/home/~old", " /home/~", "-o/home/~", "STICK/Trip", ""];
  const proc = spawn(process.execPath, ["--input-type=module", "-e", `import { homeless, homeward } from ${JSON.stringify(join(root, "harness/ryoni/context.mjs"))};
const cleaned = ${JSON.stringify(back)}.map(value => JSON.parse(JSON.stringify(value), (_, inner) => typeof inner === "string" ? homeless(inner) : inner));
const turned = value => { try { return homeward(value); } catch { return "refused"; } };
console.log(JSON.stringify([${JSON.stringify(paths.map(([said]) => said))}.map(homeless), cleaned, cleaned.map(turned), ${JSON.stringify(refused)}.map(turned), ${JSON.stringify(alone)}.map(turned)]))`], { env: { HOME: "/home/marta" } });
  let out = "";
  for await (const chunk of proc.stdout) out += chunk;
  const [clean, sent, returned, no, same] = JSON.parse(out);
  assert.deepEqual(clean, paths.map(([, after]) => after));
  assert.doesNotMatch(JSON.stringify(sent), /marta/);
  assert.deepEqual(returned, back);
  assert.deepEqual(no, refused.map(() => "refused"));
  assert.deepEqual(same, alone);
});

test("every Ember call of one question carries its kind and one id", async () => {
  const seen = [];
  const server = await fakeModel(seen);
  const hub = await mkdtemp(join(root, "hub-")), mark = "d5".repeat(32);
  await writeFile(join(hub, "ryoku-hub"), `#!/bin/sh\n[ "$1 $2" = "account ember" ] && echo '{"key":"emb_fixture_device_key","model":"ember","computer":"${mark}"}'\n`, { mode: 0o700 });
  // no mark: the server does not count free asks
  const plain = await mkdtemp(join(root, "hub-"));
  await writeFile(join(plain, "ryoku-hub"), `#!/bin/sh\n[ "$1 $2" = "account ember" ] && echo '{"key":"emb_fixture_device_key","model":"ember"}'\n`, { mode: 0o700 });
  try {
    const extra = { PATH: hub + ":" + root, RYOKU_ACCOUNTS_URL: `http://127.0.0.1:${server.address().port}` }, off = { ...extra, PATH: plain + ":" + root };
    const ember = { harness: "ryoni", provider: "ember", model: "ember" };
    await ryoni({ ...ember, messages: ask("use settings_show"), tools: { kind: "app", app: "settings", context: {} } }, undefined, off);
    assert.deepEqual(seen.splice(0).map(row => row.named), [[], []], "sent nothing without the mark");
    const done = await ryoni({ ...ember, messages: ask("use settings_show"), tools: { kind: "app", app: "settings", context: {} } }, undefined, extra);
    assert.equal(done.code, 0, JSON.stringify(done.frames));
    assert.equal(seen.length, 2, "the call and the sentence after it");
    assert.deepEqual(seen.map(row => row.kind), ["settings", "settings"]);
    assert.match(seen[0].ask, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal(seen[1].ask, seen[0].ask);
    assert.deepEqual(seen.map(row => row.computer), [mark, mark]);
    assert.deepEqual(seen.flatMap(row => row.logged), []);
    await ryoni({ ...ember, messages: ask("hello") }, undefined, extra);
    assert.equal(seen[2].kind, "helper");
    assert.notEqual(seen[2].ask, seen[0].ask);
    assert.deepEqual(seen.flatMap(row => row.logged), []);
  } finally { server.close(); }
});

// Ember answers for Ryoni Auto only while the pool has nobody; whoever answers is named to Oni Helper as in Ryoni's own window.
test("an answer is signed with the model that was really opened", async () => {
  const seen = [], tired = createServer((_, res) => { res.statusCode = 429; res.end("{}"); });
  const server = await fakeModel(seen);
  await once(tired.listen(0, "127.0.0.1"), "listening");
  const hub = await mkdtemp(join(root, "hub-")), at = one => `http://127.0.0.1:${one.address().port}`;
  await writeFile(join(hub, "ryoku-hub"), `#!/bin/sh\n[ "$1 $2" = "account ember" ] && echo '{"key":"emb_fixture_device_key","model":"ember"}'\n`, { mode: 0o700 });
  const env = { PATH: hub + ":" + root, RYOKU_ACCOUNTS_URL: at(server) }, plan = { ember: "account" };
  const here = one => ({ "custom.here": { name: "Here", baseUrl: at(one) + "/v1", models: ["fixture"], contextWindow: 65536 } });
  const members = { members: { "custom.here": { on: true, models: ["fixture"] } } };
  const say = (model, providers, pool, more) => ryoni({ harness: "ryoni", provider: "pool", model, names: true, messages: ask("Hello"), ...more }, providers, env, 8_000, pool);
  const from = ({ frames }) => frames.filter(frame => frame.from).map(frame => frame.from);
  const app = { messages: ask("use settings_show"), tools: { kind: "app", app: "settings", context: {} } };
  try {
    for (const more of [{}, app]) {
      const done = await say("auto", plan, undefined, more);
      assert.deepEqual([done.code, done.frames[0]], [0, { from: "Ryoku Ember · your plan" }], "said before the first word: " + JSON.stringify(done.frames));
      assert.deepEqual(from(done), ["Ryoku Ember · your plan"], "and once");
      const old = await say("auto", plan, undefined, { ...more, names: undefined });
      assert.deepEqual([old.code, from(old)], [0, []], "an older Oni Helper refuses a frame it does not know");
    }
    for (const more of [{}, app]) {
      const own = await say("auto", { ...plan, ...here(server) }, members, more);
      assert.deepEqual([own.code, from(own)], [0, ["Here · fixture · paid key"]], JSON.stringify(own.frames));
    }
    assert.deepEqual(from(await ryoni({ harness: "ryoni", provider: "ember", model: "ember", names: true, messages: ask("Hello") }, plan, env)), [], "a model chosen by name keeps that name");

    seen.length = 0;
    const free = await say("free", plan);
    assert.deepEqual([free.code, from(free)], [1, []]);
    const spent = await say("auto", { ...plan, ...here(tired) }, members);
    assert.deepEqual([spent.code, from(spent)], [1, []]);
    assert.match(spent.frames.at(-1).error, /^No provider of this model can answer right now\. .*Ryoku Ember is not part of Ryoni Auto, Free or Paid\. Choose it in the model menu to use your plan\.$/);
    const alone = await say("auto", here(tired), members);
    assert.doesNotMatch(alone.frames.at(-1).error, /Ember/, "no plan, no word of it");
    assert.equal(seen.length, 0, "neither asked Ember");
  } finally { server.close(); tired.close(); }
});

test("a session holding one tool too many fails before any model call", async () => {
  await writeFile(join(root, "extra-tool"), "");
  const { code, calls, frames } = await run(ompJob).finally(() => rm(join(root, "extra-tool")));
  assert.equal(code, 1);
  assert.equal(frames.at(-1).code, "failed", JSON.stringify(frames));
  assert.ok(!calls.some(row => row.type === "prompt"));
});

test("a harness that brings tools of its own is refused for a job", async () => {
  for (const [harness, provider] of [["claude", "anthropic"], ["codex", "openai"]]) {
    const { code, calls, frames } = await run({ ...ompJob, harness, provider, model: "fixture" });
    assert.equal(code, 1, harness);
    assert.deepEqual(frames, [{ error: "This model cannot do jobs in apps. Choose Ryoku Ember, Ryoni Auto or Ryoni Free from the model menu.", code: "no-tools-model" }], harness);
    assert.deepEqual(calls, [], harness + " was started");
  }
});

test("Pi ends before asking a model when it holds anything but the app's tools", { skip: !!process.env.RYONI_TEST_CLI }, async () => {
  const { toolsExtension } = await import(join(root, "harness/pi/tools-extension.mjs"));
  const file = join(root, "pi-tools-check.mjs");
  await writeFile(file, toolsExtension);
  const probe = join(root, "pi-probe.mjs");
  await writeFile(probe, `import extension from "./pi-tools-check.mjs";
globalThis.fetch = async () => new Response(JSON.stringify({ result: { tools: [{ name: "settings_find" }] } }));
const on = [];
let active = ["settings_find", ...process.argv.slice(2)];
await extension({ registerTool() {}, setActiveTools() {}, getActiveTools: () => active, on: (name, run) => on.push(run) });
for (const run of on) await run({}, {});
`);
  const status = async (...extra) => (await once(spawn(process.execPath, [probe, ...extra], { env: { RYONI_EXACT: '["settings_find"]' } }), "close"))[0];
  assert.equal(await status(), 0);
  assert.equal(await status("bash"), 3);
});

// Free asks as the server counts them: after each step `left` says what remains, and `refuse` steps are answered 429.
async function freeAsks(run) {
  const state = { left: [], steps: 0, refuse: Infinity, resetsAt: undefined, account: undefined, got: [], refused: undefined };
  const seen = [];
  const server = await fakeModel(seen, undefined, (req, res) => {
    const json = (status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); return true; };
    if (req.method !== "POST") {
      // the availability check asks without an id
      if (req.headers["x-ember-ask-key"]) state.got.push({ ask: req.headers["x-ember-ask-key"], computer: req.headers["x-ember-computer-key"], authorization: req.headers.authorization });
      if (state.account) return json(...state.account);
      const left = state.left[state.steps - 1] ?? 0;
      return json(200, { active: true, plan: "free", asks: { limit: 10, left, nextAt: 1798502400000, cost: state.steps } });
    }
    if (state.refused) return json(...state.refused);
    if (++state.steps < state.refuse) return false;
    return json(429, { error: { reason: "free_asks_used", resets_at: state.resetsAt, message: "You have no free asks left. The next one comes back on 29 December at 00:00 UTC." } });
  });
  const hub = await mkdtemp(join(root, "hub-"));
  await writeFile(join(hub, "ryoku-hub"), `#!/bin/sh\n[ "$1" = account ] || exec "${join(root, "ryoku-hub")}" "$@"\necho '{"key":"emb_fixture_device_key","computer":"${"d5".repeat(32)}"}'\n`, { mode: 0o700 });
  const extra = { PATH: hub + ":" + root, RYOKU_ACCOUNTS_URL: `http://127.0.0.1:${server.address().port}`, RYOKU_SHELL_DIR: "/fixture/shell", TZ: "UTC" };
  const plain = await mkdtemp(join(root, "hub-"));
  await writeFile(join(plain, "ryoku-hub"), `#!/bin/sh\n[ "$1" = account ] || exec "${join(root, "ryoku-hub")}" "$@"\necho '{"key":"emb_fixture_device_key"}'\n`, { mode: 0o700 });
  const unmarked = { PATH: plain + ":" + root };
  const send = (input, more) => ryoni({ harness: "ryoni", provider: "ember", model: "ember", ...input }, undefined, { ...extra, ...more });
  const reset = next => { Object.assign(state, { left: [], steps: 0, refuse: Infinity, resetsAt: undefined, account: undefined, refused: undefined }, next); seen.length = 0; state.got.length = 0; };
  try { await run({ send, reset, state, seen, unmarked }); }
  finally { server.close(); }
}
const settingsJob = content => ({ messages: ask(content), tools: { kind: "app", app: "settings", context: {} }, credits: true });
const midnight = days => { const day = new Date(); day.setUTCHours(0, 0, 0, 0); day.setUTCDate(day.getUTCDate() + days); return day.getTime(); };
const numbers = frames => frames.flatMap(frame => frame.credits ? [frame.credits.left] : []);
const id = "0b9f6c1e-3d1a-4c55-9a0f-2f6f3a1b7c20";

test("a long job counts down while it works, and at none says that nothing was changed", async () => {
  await freeAsks(async ({ send, reset, state, seen }) => {
    reset({ left: [3, 2, 1, 0], refuse: 4, resetsAt: midnight(1) });
    const done = await send({ ...settingsJob("again settings_find"), ask: id });
    // one number after each step; on a busy computer the next step may already count in it
    const left = numbers(done.frames);
    assert.ok(left.length === 4 && left.at(-1) === 0 && left.every((n, i) => n <= 3 - i && n >= 0), JSON.stringify(done.frames));
    const first = done.frames.find(frame => frame.credits).credits;
    assert.deepEqual(first, { limit: 10, left: 4 - first.cost, nextAt: 1798502400000, cost: first.cost });
    assert.deepEqual(done.frames.at(-1), { error: "You have no free asks left. Nothing was changed. The next one comes back tomorrow at 00:00, or choose another model from the model menu.", code: "free_asks_used", nextAt: midnight(1) });
    assert.equal(seen.length, 4, "not tried again");
    assert.deepEqual(seen.map(row => [row.kind, row.ask]), Array(4).fill(["settings", id]));
    assert.deepEqual(state.got, Array(4).fill({ ask: id, computer: "d5".repeat(32), authorization: "Bearer emb_fixture_device_key" }));
  });
});

test("Oni Helper's own question is a helper ask, and a Retry keeps its id", async () => {
  await freeAsks(async ({ send, reset, seen }) => {
    for (const [sent, expected] of [[id, id], [id, id], ["not an id", /^(?!not)[0-9a-f-]{36}$/]]) {
      reset({ left: [7] });
      const done = await send({ messages: ask("Hello"), ask: sent, credits: true });
      assert.deepEqual(done.frames.slice(-2), [{ credits: { limit: 10, left: 7, nextAt: 1798502400000, cost: 1 } }, { done: true }], JSON.stringify(done.frames));
      assert.equal(seen[0].kind, "helper");
      typeof expected === "string" ? assert.equal(seen[0].ask, expected) : assert.match(seen[0].ask, expected);
    }
  });
});

test("no number is shown unasked, to a payer, from an old server or out of junk", async () => {
  await freeAsks(async ({ send, reset, state, seen, unmarked }) => {
    const quiet = async (next, input, more, label) => {
      reset(next);
      const done = await send(input, more);
      assert.deepEqual([done.code, numbers(done.frames)], [0, []], label + JSON.stringify(done.frames));
    };
    const hello = { messages: ask("Hello"), credits: true };
    await quiet({ left: [7] }, { messages: ask("Hello") }, {}, "not asked for");
    assert.deepEqual(state.got, []);
    await quiet({ left: [7] }, hello, unmarked, "no mark");
    assert.deepEqual([state.got, seen.flatMap(row => row.named)], [[], []], "nothing new is sent without the mark");
    await quiet({ account: [200, { active: true, plan: "ember", asks: null }] }, hello, {}, "payer");
    await quiet({ account: [200, { active: true, reason: null }] }, hello, {}, "old server");
    await quiet({ account: [404, {}] }, hello, {}, "no answer");
    for (const asks of [{ limit: 10, left: 11 }, { limit: 10, left: -1 }, { limit: "10", left: 3 }, { limit: 10, left: 2.5 }, { limit: 10, left: 3, nextAt: "soon" }, { limit: 10 }])
      await quiet({ account: [200, { active: true, plan: "free", asks }] }, hello, {}, "junk ");
  });
});

test("running out says what was left behind, in this computer's time", async () => {
  await freeAsks(async ({ send, reset }) => {
    const error = async (next, input) => { reset({ refuse: 1, ...next }); return (await send(input)).frames.at(-1); };
    const choose = "Choose another model from the model menu.";
    assert.deepEqual(await error({}, { messages: ask("Hello") }), { error: `You have no free asks left. ${choose}`, code: "free_asks_used" });
    assert.equal((await error({ resetsAt: midnight(10) }, { messages: ask("Hello") })).error,
      `You have no free asks left. The next one comes back on ${new Date(midnight(10)).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" })} at 00:00, or choose another model from the model menu.`);
    assert.equal((await error({}, settingsJob("use settings_show"))).error, `You have no free asks left. Nothing was changed. ${choose}`);
    const card = await error({ left: [0], refuse: 2 }, { messages: ask("use studio_get"), tools, credits: true });
    assert.equal(card.error, `You have no free asks left. Changes already applied stay in place; the rest is not done. ${choose}`);
    const paused = "Free asks are used up for everyone today. Choose another model.";
    assert.deepEqual(await error({ refused: [429, { error: { reason: "free_asks_paused", message: paused } }] }, { messages: ask("Hello") }), { error: paused, code: "free_asks_paused" });
    const terms = "Accept the current Account terms at ai.ryoku.dev/account first.";
    assert.deepEqual(await error({ refused: [403, { error: { reason: "consent_required", message: terms } }] }, { messages: ask("Hello") }), { error: terms, code: "terms" });
  });
});

// Hikari's sidebar asks as an agent, in the request and in what it says about the screen. Until a person is asked
// before each command and file change, that means nothing: the model holds the app's tools and a change is a plan.
test("an app that asks for agent mode gets no shell, no files and no leave to apply by itself", async () => {
  const home = await mkdtemp(join(root, "agent-")), seen = [], mine = join(home, "outside");
  await writeFile(join(root, "hikari"), `#!${process.execPath}
require("node:fs").writeFileSync(${JSON.stringify(home)} + "/told", JSON.stringify([process.env.RYOKU_ASK_AGENT ?? null, process.env.RYOKU_ASK_CONTEXT]));
require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
  const { id, method } = JSON.parse(line);
  if (id !== undefined) console.log(JSON.stringify({ jsonrpc: "2.0", id, result: method === "tools/list"
    ? { tools: [{ name: "hikari_diagnose", description: "Look", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }] } : { content: [] } }));
});
`, { mode: 0o700 });
  const model = createServer((req, res) => {
    let body = "";
    req.on("data", chunk => { body += chunk; }).on("end", () => {
      if (req.method !== "POST") return res.end("{}");
      const asked = JSON.parse(body);
      seen.push(asked);
      res.writeHead(200, { "content-type": "text/event-stream" });
      const chunk = part => `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", choices: [{ index: 0, ...part }] })}\n\n`;
      // it tries the shell whether or not it was offered one
      const part = asked.messages.at(-1).role === "user"
        ? { delta: { role: "assistant", tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "bash", arguments: JSON.stringify({ command: "/usr/bin/touch " + mine }) } }] } }
        : { delta: { content: "Done." } };
      res.end(chunk(part) + chunk({ delta: {}, finish_reason: part.delta.tool_calls ? "tool_calls" : "stop" }) + "data: [DONE]\n\n");
    });
  });
  model.listen(0, "127.0.0.1");
  await once(model, "listening");
  try {
    const local = { baseUrl: `http://127.0.0.1:${model.address().port}/v1`, model: "fixture", contextWindow: 65536 };
    const context = { where: "Library", about: "", data: { agent: true, Agent: true }, Data: { AGENT: true }, agent: true };
    await ryoni({ harness: "ryoni", provider: "local", model: "fixture", messages: ask(`why does ${home}/games/x.exe not start`),
      tools: { kind: "app", app: "hikari", agent: true, Agent: true, cwd: home, allow_paths: [home], context } }, { local }, { RYOKU_ASK_AGENT: "1", HOME: home });
    assert.deepEqual(seen[0].tools.map(tool => tool.function.name), ["hikari_diagnose"]);
    assert.ok(!existsSync(mine), "nothing ran");
    const [flag, told] = JSON.parse(await readFile(join(home, "told"), "utf8"));
    assert.equal(flag, null, "the app heard no agent sign from the environment");
    assert.doesNotMatch(told, /"agent"/i, "nor from the context");
    assert.ok(!JSON.stringify(seen[0]).includes(home) && JSON.stringify(seen[0]).includes("~/games/x.exe"), "the person's home stays masked");
  } finally { model.close(); }
});
