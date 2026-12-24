// The real engine, once on a computer without Ryoku and once with it. Run with npm run test:boundary.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { openResultFile } from "../desktop/electron/result-file.mts";

const root = await mkdtemp(join(tmpdir(), "ryoni-boundary-"));
after(() => rm(root, { recursive: true, force: true }));
await symlink(join(import.meta.dirname, "node_modules"), join(root, "node_modules"), "dir");
createRequire(new URL("../desktop/package.json", import.meta.url))("esbuild").buildSync({
  entryPoints: [join(import.meta.dirname, "src/server.ts")], outfile: join(root, "server.mjs"), bundle: true, platform: "node", format: "esm",
  loader: { ".svg": "text" }, nodePaths: [join(import.meta.dirname, "../desktop/node_modules")],
  banner: { js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);" },
});

// Stands in for OMP: it writes down its start arguments and every prompt, and answers "Done".
const omp = `#!${process.execPath}
const note=value=>require("node:fs").appendFileSync(process.env.HOME+"/omp-calls", JSON.stringify(value)+"\\n");
const send=value=>console.log(JSON.stringify(value)), args=process.argv.slice(2);
if(args.includes("--version")) {console.log("1.0.0");process.exit(0)}
if(args[0]==="config") {console.log(process.env.HOME+"/.omp/agent");process.exit(0)}
const files=args.filter((arg,i)=>args[i-1]==="--append-system-prompt");
note({told:files.map(file=>require("node:fs").readFileSync(file,"utf8"))});
send({type:"ready",supportedProtocolVersions:[2]});
require("node:readline").createInterface({input:process.stdin}).on("line", line=>{
  const req=JSON.parse(line), reply=data=>send({type:"response",success:true,id:req.id,data});
  if(req.type==="get_state") return reply({sessionId:"fixture-"+process.pid,sessionFile:process.env.HOME+"/"+process.pid+".jsonl",model:{provider:"local",id:"fixture"}});
  if(req.type!=="prompt") return reply({});
  note({prompt:req.message});
  reply({agentInvoked:true});
  send({type:"message_update",assistantMessageEvent:{type:"text_delta",delta:"Done"}});
  send({type:"message_end",message:{role:"assistant",stopReason:"stop",content:[{type:"text",text:"Done"}]}});
  send({type:"prompt_result",id:req.id,status:"completed"});
});`;

const manifest = { version: 1, live: true, operations: [{ id: "window.focus", label: "Focus a window", access: "read", arguments: [] }] };
const ryoku = {
  "ryoku-shell": "", ryovm: "", ryoport: "console.log('1.0.0')",
  ryoku: `if(process.argv[3]==="manifest") console.log(${JSON.stringify(JSON.stringify(manifest))}); else if(process.argv[3]!=="state") process.exit(1); else console.log("{}")`,
};

async function engine(t, programs, preferences) {
  const home = await mkdtemp(join(root, "home-")), socketPath = join(home, "engine.sock"), asked = [], calls = [];
  await writeFile(join(home, "omp"), omp, { mode: 0o700 });
  for (const [name, body] of Object.entries(programs)) await writeFile(join(home, name), `#!${process.execPath}\n${body}`, { mode: 0o700 });
  const model = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    if (request.method !== "POST") { response.end(JSON.stringify({ data: [{ id: "fixture" }] })); return; }
    asked.push(JSON.parse(body));
    response.writeHead(200, { "content-type": "text/event-stream" });
    const choice = (delta, finish = delta.content ? null : "stop") => `data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    const call = calls.shift();
    if (call) response.end(choice({ role: "assistant", tool_calls: [{ index: 0, id: `call-${calls.length}`, type: "function", function: { name: call[0], arguments: JSON.stringify(call[1]) } }] }, null) + choice({}, "tool_calls") + "data: [DONE]\n\n");
    else response.end(choice({ role: "assistant", content: "Done" }) + choice({}) + "data: [DONE]\n\n");
  }).listen(0, "127.0.0.1");
  await once(model, "listening");
  const child = spawn(process.execPath, [join(root, "server.mjs")], { cwd: home, timeout: 60_000, stdio: ["ignore", 2, 2],
    env: { HOME: home, TMPDIR: home, PATH: home, RYONI_ENGINE_HOME: home, RYONI_TUNNEL_SOCKET: socketPath } });
  const stopped = once(child, "close");
  t.after(async () => { model.close(); child.kill(); await stopped; });
  const rpc = (op, data = {}) => new Promise((resolve, reject) => {
    const request = httpRequest({ socketPath, method: "POST", path: "/rpc" }, response => {
      let body = "";
      response.on("data", chunk => { body += chunk; });
      response.on("end", () => response.statusCode === 200 ? resolve(JSON.parse(body)) : reject(new Error(JSON.parse(body).error)));
    });
    request.on("error", reject);
    request.end(JSON.stringify({ op, ...data }));
  });
  for (let i = 0; i < 1000 && !(await readdir(home)).includes("engine.sock"); i++) await delay(20);
  if (preferences) for (let conflict = true; conflict;) {
    const { workspace, revision } = await rpc("get");
    workspace.preferences.ryoku = preferences;
    ({ conflict } = await rpc("update", { workspace, revision }));
  }
  await rpc("harness-connect", { id: "ryoni", provider: "local", baseUrl: `http://127.0.0.1:${model.address().port}/v1`, model: "fixture", contextWindow: 65536 });
  /** Everything one agent is told when the owner asks this in a new chat. */
  const told = async (harness, text) => {
    await mkdir(join(home, "project"), { recursive: true });
    const { ompNewChat: { id: chatId } } = await rpc("omp-chat-new", { harness, cwd: join(home, "project") });
    const calls = async () => (await readFile(join(home, "omp-calls"), "utf8").catch(() => "")).split("\n").filter(Boolean);
    const heard = async () => harness === "omp" ? (await calls()).filter(line => line.startsWith('{"prompt"')).length : asked.length;
    const before = await heard();
    await rpc("omp-send", { chatId, text });
    for (let i = 0; i < 500 && (await heard() === before || (await rpc("omp-chat", { chatId })).ompChat?.busy); i++) await delay(20);
    assert.ok(await heard() > before, `${harness} was never asked`);
    return harness === "omp" ? (await calls()).join("\n") : JSON.stringify([asked.at(-1).messages, asked.at(-1).tools]);
  };
  return { rpc, told, home, calls, asked };
}

test("a chat's file opens through Ryoku, or is handed to Electron without it", { timeout: 60_000 }, async t => {
  const app = `require("node:fs").appendFileSync(process.env.HOME+"/opened", process.argv.slice(2).join(" ")+"\\n")`;
  for (const [programs, throughRyoku] of [[{}, false], [{ ...ryoku, "ryoku-app": app }, true]]) {
    const { rpc, home } = await engine(t, programs);
    const project = join(home, "project");
    await mkdir(project);
    await writeFile(join(project, "report.md"), "# Report\n");
    const { ompNewChat: { id: chatId } } = await rpc("omp-chat-new", { harness: "ryoni", cwd: project });
    const file = await realpath(join(project, "report.md"));
    const open = async (path, action) => {
      const { ryokuResultFile, resultFilePath } = await rpc("ryoku-result-file", { action, path, chatId });
      return [ryokuResultFile, resultFilePath];
    };
    assert.deepEqual(await open("report.md", "check"), [true, undefined]);
    assert.deepEqual(await open("report.md", "editor"), [true, throughRyoku ? undefined : file]);
    assert.deepEqual(await open("../omp", "editor"), [false, undefined], "nothing outside the chat's folder");
    for (let i = 0; throughRyoku && i < 100 && !(await readdir(home)).includes("opened"); i++) await delay(20);
    assert.equal(await readFile(join(home, "opened"), "utf8").catch(() => ""), throughRyoku ? `editor -- ${file}\n` : "");
  }
});

test("a chat with Full access reads the owner's other chats without asking, any other chat asks", { timeout: 60_000 }, async t => {
  const { rpc, home, calls, asked } = await engine(t, {});
  const project = join(home, "project");
  await mkdir(project);
  const open = async permission => (await rpc("omp-chat-new", { harness: "ryoni", cwd: project, permission })).ompNewChat.id;
  const settled = async (chatId, seen) => {
    for (let i = 0; i < 500; i++) {
      const { conversationApprovals = [] } = await rpc("get");
      const mine = conversationApprovals.filter(row => row.origin.id === chatId);
      if (mine.length) { seen.push(...mine.map(row => row.action)); await rpc("conversation-approval", { approvalId: mine[0].id, allow: false }); }
      else {
        const { ompChat } = await rpc("omp-chat", { chatId });
        const question = ompChat?.dialogs?.[0];
        if (question) { seen.push(question.title); await rpc("omp-dialog-answer", { chatId, dialogId: question.id, answer: { value: "Approve Once" } }); }
        else if (!ompChat?.busy) return;
      }
      await delay(20);
    }
  };
  const other = await open("ask");
  await rpc("omp-send", { chatId: other, text: "The gate code is on the blue card." });
  await settled(other, []);
  for (const [permission, expected] of [["full", []], ["ask", ["Allow tool: ryoni_inspect_conversation", "read"]]]) {
    const chatId = await open(permission), seen = [];
    calls.push(["ryoni_inspect_conversation", { kind: "project", id: other }]);
    await rpc("omp-send", { chatId, text: "What did I say in the other topic?" });
    await delay(200);
    await settled(chatId, seen);
    assert.equal(calls.length, 0, "the model made its calls");
    assert.deepEqual(seen, expected, permission);
    const result = JSON.stringify(asked.at(-1).messages.filter(message => message.role === "tool").at(-1));
    assert[permission === "full" ? "match" : "doesNotMatch"](result, /blue card/, `${permission}: ${result}`);
  }
});

test("without Ryoku a program an agent wrote is shown, never started", async () => {
  const calls = [], shell = { openPath: async path => { calls.push(["open", path]); return ""; }, showItemInFolder: path => { calls.push(["show", path]); } };
  const files = ["report.md", "tool.desktop", "script"].map(name => join(root, name));
  for (const file of files) await writeFile(file, "");
  await chmod(files[2], 0o755);
  for (const file of files) assert.equal(await openResultFile(shell, file, "editor"), true);
  assert.equal(await openResultFile(shell, files[0], "files"), true);
  assert.deepEqual(calls, [["open", files[0]], ["show", files[1]], ["show", files[2]], ["show", files[0]]]);
  assert.equal(await openResultFile({ ...shell, openPath: async () => "no app" }, files[0], "editor"), false);
});

test("only desktop.ts reaches the Ryoku code", async () => {
  const source = join(import.meta.dirname, "src");
  const inside = [];
  for (const file of await readdir(source, { recursive: true })) {
    if (!file.endsWith(".ts") || file.startsWith("integrations/") || file === "desktop.ts") continue;
    if (/^import (?!type )(?!.*desktop\/src).*integrations\/ryoku/m.test(await readFile(join(source, file), "utf8"))) inside.push(file);
  }
  assert.deepEqual(inside, []);
});

const question = "In Ryoni, how do I use the browser and the desktop, and what can you do?";

test("without Ryoku no agent is told about Ryoku tools, settings or shortcuts", { timeout: 60_000 }, async t => {
  const { rpc, told } = await engine(t, {});
  for (const harness of ["omp", "ryoni"]) {
    const text = await told(harness, question);
    assert.match(text, /You are in Ryoni/, `${harness} was read`);
    assert.doesNotMatch(text, /ryoni_ryoku|ryoport|RyoSSH|Ryoku Settings|Ryoku desktop|Ryoku operation|Super \+ Alt|selection assistant/i, harness);
  }
  const { workspace } = await rpc("get");
  assert.deepEqual(workspace.bots.map(bot => bot.id), ["controller"]);
  await assert.rejects(rpc("doctor-start", {}), /Ryoku was not found here/);
  assert.deepEqual((await rpc("ryoku-native", { look: true })).ryokuNative, { shell: false });
  assert.equal((await rpc("doctor-findings")).doctorFindings, undefined);
  await assert.rejects(rpc("ryoport-fleet"), /needs a Ryoku desktop/);
  await assert.rejects(rpc("ryoku-settings", { page: "displays" }), /needs a Ryoku desktop/);
});

test("on Ryoku an agent hears about a tool only while its switch is on", { timeout: 60_000 }, async t => {
  const off = await engine(t, ryoku, { native: true, machines: false, agentDesktop: false });
  const quiet = await off.told("omp", question);
  assert.doesNotMatch(quiet, /ryoni_ryoku|ryoni_ryoport/);
  assert.match(quiet, /Agent desktop control is off/, "it still says why it cannot see the desktop");
  const on = await engine(t, ryoku, { native: true, machines: true, agentDesktop: true });
  for (const harness of ["omp", "ryoni"]) {
    const text = await on.told(harness, question);
    assert.match(text, /ryoni_ryoku/, harness);
    assert.match(text, /ryoni_ryoport/, harness);
  }
  assert.deepEqual((await on.rpc("get")).workspace.bots.map(bot => bot.id), ["controller", "doctor"]);
});
