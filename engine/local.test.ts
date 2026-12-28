// Local models against a fake Hugging Face, GitHub, ollama.com, llama-server, Strata and Ollama: nothing here leaves this computer or needs a graphics card.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { totalmem } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { zstdCompressSync } from "node:zlib";
import { fit, groupQuants, recommend, type LocalMachine, type LocalRequest, type LocalStatus, type ModelShape } from "../desktop/src/harness/local-api";

const GB = 1024 ** 3, home = process.env.RYONI_ENGINE_HOME!, local = join(home, "local");
assert.ok(home, "run through test-home.sh");
// On timeout the bare name told nothing: pass say() what the page would show right now, so a starved run explains itself.
const until = async <T>(check: () => T | Promise<T>, what: string, ms = 20_000, say?: () => string): Promise<NonNullable<T>> => {
  let last: unknown;
  for (const end = Date.now() + ms; Date.now() < end;) {
    const value = await check();
    if (value) return value as NonNullable<T>;
    last = value;
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  let state = `last value: ${JSON.stringify(last)}`;
  try { state += `; ${say?.() ?? "no state given"}`; } catch (e) { state += `state failed: ${(e as Error).message}`; }
  throw new Error(`Timed out: ${what} — at that moment the page would show ${state}`);
};
const tail = (file: string) => { try { return readFileSync(file, "utf8").trimEnd().split("\n").slice(-12).join(" | "); } catch (e) { return `(${(e as Error).message})`; } };
const serve = async (listener: RequestListener) => {
  const server = createServer(listener);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  after(() => { server.close(); server.closeAllConnections(); });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};
const sha = (data: Buffer) => createHash("sha256").update(data).digest("hex");

/** A GGUF header with these settings, followed by nothing but padding. */
function gguf(settings: Record<string, string | number | number[]>, size = 0) {
  const u32 = (value: number) => { const out = Buffer.alloc(4); out.writeUInt32LE(value); return out; }, u64 = (value: number) => { const out = Buffer.alloc(8); out.writeBigUInt64LE(BigInt(value)); return out; };
  const text = (value: string) => Buffer.concat([u64(Buffer.byteLength(value)), Buffer.from(value)]);
  const head = Buffer.concat([Buffer.from("GGUF"), u32(3), u64(0), u64(Object.keys(settings).length), ...Object.entries(settings).flatMap(([key, value]) => [text(key),
    ...typeof value === "string" ? [u32(8), text(value)] : Array.isArray(value) ? [u32(9), u32(4), u64(value.length), ...value.map(u32)] : [u32(4), u32(value)]])]);
  return Buffer.concat([head, Buffer.alloc(Math.max(0, size - head.length), 7)]);
}
const header = { "general.architecture": "qwen35", "qwen35.block_count": 32, "qwen35.context_length": 262_144, "qwen35.embedding_length": 4096, "qwen35.attention.head_count": 32, "qwen35.attention.head_count_kv": 8,
  "tokenizer.chat_template": "{% if tools %}{{ tools }}{% endif %}{% if enable_thinking %}<think>{% endif %}" };

const machine = (card: number | undefined, free = 24): LocalMachine => ({ cpu: "", cuda: card ? "13.5" : undefined, ram: { total: 32 * GB, free: free * GB }, disk: { total: 1e12, free: 5e11 }, reserve: GB / 2,
  gpus: card ? [{ name: "Card", vendor: "nvidia", total: card * GB, used: 0 }] : [] });
const shape: ModelShape = { arch: "qwen35", context: 262_144, perToken: 34_000 };

test("what fits, and the size to suggest, follow the memory a computer has", () => {
  const small = fit(5.7e9, shape, machine(8));
  assert.equal(small.place, "gpu");
  assert.ok(small.context >= 16_384);
  assert.equal(fit(5.7e9, shape, machine(24)).context, 131_072, "more memory gives a longer conversation");
  assert.equal(fit(18e9, shape, machine(8)).place, "split");
  assert.equal(fit(18e9, shape, machine(8)).context, 32_768, "a shared model does not spend memory on a very long conversation");
  assert.equal(fit(5.7e9, shape, machine(undefined)).place, "ram");
  assert.equal(fit(90e9, shape, machine(8)).place, "none");
  assert.ok(fit(5.7e9, shape, machine(8), { context: 32_768, parallel: 4 }).need > fit(5.7e9, shape, machine(8), { context: 32_768 }).need + 3 * 32_768 * 34_000 * 0.99);
  // the picture reader steps aside before the text model leaves the card
  assert.deepEqual([fit(6e9, shape, machine(8), { eyes: 1.2e9 })].map(row => [row.place, row.eyesInRam]), [["gpu", true]]);

  const files = [["Q2_K", 3.8], ["Q4_0", 5.5], ["Q4_K_M", 5.4], ["Q5_K_M", 7.1], ["Q8_0", 9.5], ["BF16", 17.9]].map(([name, size]) => ({ path: `M-9B-${name}.gguf`, size: Number(size) * 1e9 }));
  const sized = (card?: number, free?: number) => recommend(groupQuants(files).map(row => ({ ...row, fit: fit(row.size, shape, machine(card, free)) })))?.name;
  assert.equal(sized(8), "Q4_K_M", "an older method never wins by being larger");
  assert.equal(sized(16), "Q5_K_M", "the best one below the uncompressed sizes");
  assert.equal(sized(undefined), "Q4_K_M");
  assert.equal(sized(undefined, 2), undefined, "nothing is suggested when nothing runs");
});

test("a repository’s files become sizes: split files count once, helpers never", () => {
  const rows = groupQuants([{ path: "Big-UD-Q4_K_XL-00001-of-00002.gguf", size: 5 }, { path: "Big-UD-Q4_K_XL-00002-of-00002.gguf", size: 4 }, { path: "Big-Q8_0-00001-of-00003.gguf", size: 9 },
    { path: "mmproj-F16.gguf", size: 1 }, { path: "MTP/Big-Q4_0.gguf", size: 1 }, { path: "BF16/Big-BF16.gguf", size: 30 }, { path: "Big-UD-IQ1_S.gguf", size: 2 }, { path: "README.md", size: 1 }]);
  assert.deepEqual(rows.map(row => [row.name, row.bits, row.size, row.files.length]), [["UD-IQ1_S", 1, 2, 1], ["UD-Q4_K_XL", 4, 9, 2], ["BF16", 16, 30, 1]], "a split file with a piece missing is not offered");
});

test("a file header gives the memory of a conversation, and a damaged one is refused", async () => {
  const { readHeader, shapeOf, templateOf } = await import("./src/local/gguf");
  const read = readHeader(gguf(header));
  // 32 layers × 8 heads × (128 + 128) × 2 bytes
  assert.deepEqual(shapeOf(read), { arch: "qwen35", context: 262_144, perToken: 131_072 });
  assert.deepEqual(templateOf(read["tokenizer.chat_template"]), { tools: true, thinking: "switch" });
  assert.deepEqual(shapeOf(readHeader(gguf({ "general.architecture": "g", "g.block_count": 4, "g.context_length": 8192, "g.embedding_length": 64, "g.attention.head_count": 4, "g.attention.head_count_kv": [1, 1, 0, 0] }))),
    { arch: "g", context: 8192, perToken: 128 }, "layers that keep nothing take nothing");
  assert.throws(() => readHeader(Buffer.from("PK\u0003\u0004 not a model")), /not a GGUF/);
  const lying = gguf(header);
  lying.writeBigUInt64LE(1n << 60n, 24);
  assert.throws(() => readHeader(lying), "a length past the end of the file is not believed");
});

test("the engine build suits the card and its driver", async () => {
  const { buildsFrom, presetText, reason } = await import("./src/local/llama"), { readCuda, readDevices, readNvidia } = await import("./src/local/hardware");
  const names = ["llama-b9-bin-ubuntu-x64.tar.gz", "llama-b9-bin-ubuntu-vulkan-x64.tar.gz", "llama-b9-bin-ubuntu-rocm-7.2-x64.tar.gz", ...["12.8", "13.5", "14.1"].flatMap(version => [`llama-b9-bin-ubuntu-cuda-${version}-x64.tar.gz`, `cudart-llama-b9-bin-ubuntu-cuda-${version}-x64.tar.gz`])];
  const assets = names.map(name => ({ name, size: 10, url: `https://example.com/${name}` }));
  const best = (at: Pick<LocalMachine, "gpus" | "cuda">) => { const rows = buildsFrom("b9", assets, at, "x64"); return [rows.find(row => row.recommended)?.id, rows.map(row => row.id).join()]; };
  assert.deepEqual(best(machine(8)), ["cuda-13.5", "cuda-13.5,cuda-12.8,vulkan,cpu"], "a CUDA newer than the driver is not offered");
  assert.equal(best({ ...machine(8), cuda: undefined })[0], "vulkan", "an NVIDIA card on the open driver");
  assert.deepEqual(best({ gpus: [{ name: "Radeon", vendor: "amd", total: GB, used: 0 }] }), ["vulkan", "vulkan,rocm-7.2,cpu"]);
  assert.equal(best({ gpus: [] })[0], "cpu");
  assert.equal(readCuda("| NVIDIA-SMI 610.43   KMD Version: 610.43   CUDA UMD Version: 13.5 |"), "13.5");
  assert.equal(readCuda("| NVIDIA-SMI 550.54   Driver Version: 550.54   CUDA Version: 12.4 |"), "12.4");
  assert.deepEqual(readNvidia("NVIDIA GeForce RTX 4060 Laptop GPU, 8188, 402\n"), [{ name: "GeForce RTX 4060 Laptop GPU", vendor: "nvidia", total: 8188 * 1024 ** 2, used: 402 * 1024 ** 2 }]);
  assert.equal(readDevices("Available devices:\n  Vulkan0: NVIDIA GeForce RTX 4060 (8188 MiB, 7000 MiB free)\n")[0].id, "Vulkan0");

  const text = presetText([{ id: "o/m:Q4_K_M", path: "/m.gguf", projector: "/eyes.gguf", eyesInRam: true, context: 16_384, kv: "q8_0", settings: { parallel: 2, temperature: 0.4, extra: "--flash-attn on\nport = 1\n" } }], GB);
  assert.match(text, /^\[o\/m@Q4_K_M\]\nmodel = \/m\.gguf\nctx-size = 32768\nparallel = 2\ncache-type-k = q8_0\n/m, "each answer at once keeps a whole conversation");
  assert.match(text, /mmproj-offload = false\ntemp = 0\.4\n/);
  assert.ok(!/^port/m.test(text), "a line that would cut Ryoni off from its engine never reaches it");
  assert.match(reason("error: unknown model architecture: 'newone'"), /does not know the model type “newone” yet/);
  assert.match(reason("ggml_vulkan: Device memory allocation failed: ErrorOutOfDeviceMemory"), /not enough memory/);
});

test("extra options and settings are checked before an engine sees them", async () => {
  const { checkedSettings, extraLines } = await import("./src/local/store");
  assert.deepEqual(extraLines("# mine\n--n-cpu-moe 12\nflash-attn = on\nno-mmap"), ["n-cpu-moe = 12", "flash-attn = on", "no-mmap = true"]);
  for (const line of ["--port 80", "host = 0.0.0.0", "-m /etc/passwd", "api-key-file = /x", "tools = all", "models-dir /", "lora = x", "rpc = 1.2.3.4:5"]) assert.throws(() => extraLines(line), /itself/, line);
  assert.throws(() => extraLines("[other]"), /not an option/);
  assert.deepEqual(checkedSettings({ context: 16_384, kv: "f16", vision: true, extra: " " } as never), { context: 16_384, kv: "f16" });
  assert.throws(() => checkedSettings({ context: 5 }), /Conversation length/);
  assert.throws(() => checkedSettings({ temperature: Number.NaN }), /Temperature/);
});

test("a chosen conversation length holds still until it costs the graphics card", async () => {
  const { plan } = await import("./src/local/library"), { localRevision } = await import("./src/local/store");
  const at = (free: number) => { const row = plan("t/m:Q4", 5.7e9, shape, machine(free), 0); return [row.place, row.context]; };
  const first = at(7);
  assert.deepEqual(first, ["gpu", 32_768]);
  assert.deepEqual(at(7.6), first, "a little more free memory changes nothing");
  const before = localRevision();
  assert.deepEqual(at(6.7), ["gpu", 16_384], "another app took memory: a shorter conversation keeps the speed");
  assert.equal(localRevision(), before + 1, "open chats hear of it");
  assert.deepEqual(at(7.2), ["gpu", 16_384]);
  assert.deepEqual(at(24), ["gpu", 131_072]);
  assert.deepEqual(at(3)[0], "split");
});

// --- the whole way: search, download, engine, chat, delete

const repo = "maker/Tiny-9B-GGUF", folder = join(local, "models", repo), big = gguf(header, 70 << 20), eyes = gguf({ "general.architecture": "clip" }, 4096), bad = gguf(header, 9000);
const files: Record<string, Buffer> = { "Tiny-9B-UD-Q4_K_XL.gguf": big, "Tiny-9B-Q3_K_M.gguf": bad, "mmproj-F16.gguf": eyes };
const asked: { path: string; range?: string; auth?: string }[] = [];
let hold = false;
// the host sends people on to another address, and a sign-in must not go with them
const storage = await serve((request, response) => {
  const data = files[decodeURIComponent(request.url!.slice(1))], [, from, to] = /bytes=(\d+)-(\d+)/.exec(request.headers.range ?? "") ?? [];
  if (request.method === "HEAD") return void response.writeHead(200, { "content-length": data.length }).end();
  asked.push({ path: request.url!, range: request.headers.range, auth: request.headers.authorization });
  const part = data.subarray(Number(from), Math.min(Number(to) + 1, data.length));
  response.writeHead(206, { "content-length": part.length });
  // the second piece on is held back, so a pause always lands in the middle
  if (hold && Number(from)) response.write(part.subarray(0, 1000)); else response.end(part);
});
const hub = await serve((request, response) => {
  const { pathname } = new URL(request.url!, "http://hub"), json = (value: unknown) => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
  const row = { id: repo, downloads: 10, tags: ["gguf", "license:mit"], pipeline_tag: "text-generation", gguf: { total: 9e9, architecture: "qwen35", context_length: 262_144, chat_template: header["tokenizer.chat_template"] } };
  if (pathname === "/api/models") return void json([row, { ...row, id: "maker/Painter-GGUF", pipeline_tag: "text-to-image" }, { ...row, id: "../../etc" }]);
  if (pathname === `/api/models/${repo}`) return void json(row);
  if (pathname === `/api/models/${repo}/tree/main`) return void json([...Object.entries(files).map(([path, data]) => ({ type: "file", path, size: data.length, lfs: { oid: data === bad ? "0".repeat(64) : sha(data) } })),
    { type: "file", path: "../../evil-Q4_K_M.gguf", size: 5 }]);
  const file = /\/resolve\/main\/(.+)$/.exec(pathname)?.[1];
  if (file) return void response.writeHead(302, { location: `${storage}/${file}` }).end();
  response.writeHead(404).end();
});

// a llama-server that keeps the router's promises: a list from the preset, loading on request, a key on every call
const llamaServer = `#!${process.execPath}
const { createServer } = require("node:http"), { existsSync, readFileSync, writeFileSync } = require("node:fs"), args = process.argv.slice(2), value = name => args[args.indexOf(name) + 1];
if (args[0] === "--version") { console.log("version: 9"); process.exit(); }
if (args[0] === "--list-devices") { console.log("Available devices:\\n  Fake0: Pretend card (8188 MiB, 8000 MiB free)"); process.exit(); }
const state = {}, ids = () => [...readFileSync(value("--models-preset"), "utf8").matchAll(/^\\[(.+)\\]$/gm)]
  // the real one reads what follows a colon as a size and rewrites it: "UD-Q4_K_XL" becomes "Q4_K_XL"
  .map(row => row[1].replace(/:(?:.*[-.])?(\\w+)$/, (_, tag) => ":" + tag.toUpperCase()));
createServer(async (request, response) => {
  const json = (data, code = 200) => response.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(data)), path = request.url.split("?")[0];
  if (path === "/health") return json({ status: "ok" });
  if (request.headers.authorization !== "Bearer " + process.env.LLAMA_API_KEY) return json({ error: { message: "Invalid API Key" } }, 401);
  let text = ""; for await (const chunk of request) text += chunk;
  const body = text ? JSON.parse(text) : {};
  const listed = () => ({ data: ids().map(id => ({ id, status: { value: state[id] ?? "unloaded", failed: state[id] === "failed" } })) });
  // the third look of one page build waits: a test that finishes during it must not arrive beside stale settings
  if (path === "/models") { const gate = __dirname + "/hold"; if (existsSync(gate)) { const n = 1 + Number(readFileSync(gate, "utf8") || "0"); writeFileSync(gate, String(n)); if (n === 3) return void setTimeout(() => json(listed()), 800); } return json(listed()); }
  if (body.model && !ids().includes(body.model)) return json({ error: { message: "File Not Found" } }, 404);
  if (path === "/models/load" && existsSync(__dirname + "/blind") && readFileSync(value("--models-preset"), "utf8").includes("mmproj")) { console.log("spawning server instance with name=x\\nE load_hparams: unknown projector type: new-eyes\\nE srv exiting due to model loading error"); state[body.model] = "failed"; return json({ success: true }); }
  if (path === "/models/load") { state[body.model] = "loading"; setTimeout(() => { if (state[body.model]) state[body.model] = "loaded"; }, existsSync(__dirname + "/slow") ? 60000 : 100); return json({ success: true }); }
  if (path === "/models/unload") { delete state[body.model]; return json({ success: true }); }
  if (state[body.model] !== "loaded") return json({ error: { message: "not loaded" } }, 400);
  if (!body.stream) return json({ choices: [{ message: { content: "Hello from here." } }], timings: { predicted_per_second: 40, prompt_per_second: 900, prompt_n: 500 } });
  response.writeHead(200, { "content-type": "text/event-stream" });
  const asked = JSON.stringify(body.messages.at(-1).content);
  // goes round in circles for as long as it is allowed to, up to four times the limit
  if (asked.includes("Puzzle") && body.chat_template_kwargs?.enable_thinking) {
    let left = 56; const round = setInterval(() => { response.write("data: " + JSON.stringify({ choices: [{ delta: { role: "assistant", reasoning_content: "Wait, ".padEnd(1000, "hm ") } }] }) + "\\n\\n"); if (!--left) { clearInterval(round); response.end("data: " + JSON.stringify({ choices: [{ delta: { content: "at last" } }] }) + "\\n\\ndata: " + JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }) + "\\n\\ndata: [DONE]\\n\\n"); } }, 2);
    return void response.on("close", () => clearInterval(round));
  }
  if (body.tools && asked.includes("Loop")) return void response.end("data: " + JSON.stringify({ choices: [{ delta: { role: "assistant", tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "bash", arguments: JSON.stringify({ command: "sleep 60" }) } }] } }] }) + "\\n\\ndata: " + JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }) + "\\n\\ndata: [DONE]\\n\\n");
  const say = asked.includes("Your thoughts so far") ? "acting on " + (asked.match(/Wait, /g) ?? []).length + " thoughts" : "at home, thinking " + body.chat_template_kwargs?.enable_thinking;
  response.end("data: " + JSON.stringify({ choices: [{ delta: { role: "assistant", content: say } }] }) + "\\n\\ndata: " + JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 9, completion_tokens: 3 } }) + "\\n\\ndata: [DONE]\\n\\n");
}).listen(Number(value("--port")), value("--host"));
`;
// Strata's command line as Ryoni uses it; its catalogue script is answered by the same program
const strataProgram = `#!${process.execPath}
const { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require("node:fs"), { spawn } = require("node:child_process"), { createServer } = require("node:http");
const args = process.argv.slice(2), value = name => args[args.indexOf(name) + 1], note = ${JSON.stringify(join(home, "strata-notes"))}, pid = note + ".pid";
// an outside Strata: what it has set up, and one model in the foreground
if (args[0] === "models") { console.log(readFileSync(note + ".models", "utf8")); process.exit(); }
const profile = args.includes("--profile") && JSON.parse(readFileSync(value("--profile"), "utf8"));
if (profile) writeFileSync(note + ".served", JSON.stringify({ args, profile, key: process.env.STRATA_API_KEY }));
const row = (model, more) => ({ family: "inkling", family_title: "Inkling", model, about: "", download_gb: 11.7, verdict: "ok", words: "", images: true, ...more });
appendFileSync(note, args.join(" ").slice(0, 300).replace(/\\n/g, " ") + "\\n");
if (args[0] === "-c") console.log(JSON.stringify([row("S", { recommended: true }), row("L", { verdict: "no", words: "needs 96 GB" }), row("M", { verdict: "disk", mem_verdict: "slower", words: "disk full" }), row("X", { offered: false }), row("S", { custom: true, installed: true, download_gb: 1 })]));
else if (args[0] === "serve") createServer(async (request, response) => {
  let text = ""; for await (const chunk of request) text += chunk;
  response.end(text ? "data: " + JSON.stringify({ choices: [{ delta: { role: "assistant", content: "strata " + JSON.parse(text).reasoning_effort } }] }) + "\\n\\ndata: " + JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }) + "\\n\\ndata: [DONE]\\n\\n" : "{}");
}).listen(Number(profile ? value("--port") : args[1]), "127.0.0.1");
else if (args[0] === "install" && value("--model") === "M") { for (const end of ["", ".chunks"]) writeFileSync(value("--data-dir") + "/Inkling-M.gguf.part" + end, "half"); console.log(JSON.stringify({ event: "progress", label: "model", done_bytes: 5, total_bytes: 10 })); setInterval(() => {}, 1000); }
else if (args[0] === "install") {
  const dir = value("--data-dir") + "/models/inkling", configs = process.env.XDG_DATA_HOME + "/strata/install"; for (const path of [dir, configs]) mkdirSync(path, { recursive: true });
  for (const name of ["S.strata", "S.strata.done", "drafter.safetensors"]) writeFileSync(dir + "/" + name, "x");
  writeFileSync(configs + "/strata-inkling-s.json", JSON.stringify({ model_name: "inkling-s", args: ["--model", dir + "/S.strata"], tokenizer: "" }));
  console.log(JSON.stringify({ event: "progress", label: "model", done_bytes: 5, total_bytes: 10 })); console.log(JSON.stringify({ event: "done", exit_code: 0 })); }
else if (args.includes("--status")) { let running = []; try { readFileSync(pid); running = [{ name: "inkling-s", port: Number(process.env.RYONI_STRATA_PORT) }, { name: "someone-elses", port: 8080 }]; } catch {} console.log(JSON.stringify({ ok: true, running })); }
else if (args.includes("--stop")) { process.kill(Number(readFileSync(pid, "utf8"))); rmSync(pid); console.log('{"ok":true}'); }
else if (args[0] === "launch") {
  const child = spawn(process.execPath, [__filename, "serve", value("--port")], { detached: true, stdio: "ignore" }); child.unref(); writeFileSync(pid, String(child.pid));
  setTimeout(() => console.log("Starting\\n" + JSON.stringify({ ok: true, urls: ["http://127.0.0.1:" + value("--port") + "/"], notices: ["Drafting off: it does not pay here"] })), 300);
}
else console.log('{"ok":true}');
`;
// Ollama as Ryoni uses it: a library to pull from, second names for the same files, one address for chats, and an account
const ollamaNotes = join(home, "ollama-notes"), ollamaState = join(home, "ollama-state.json");
let ollamaProgram = `#!${process.execPath}
const { createServer } = require("node:http"), { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } = require("node:fs"), file = ${JSON.stringify(ollamaState)}, notes = ${JSON.stringify(ollamaNotes)};
if (process.argv[2] === "--version") { console.log("ollama version is 0.99.0"); process.exit(); }
const kept = { models: {}, ...(existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {}) }, loaded = new Set(), keep = () => writeFileSync(file, JSON.stringify(kept));
const flag = name => existsSync(${JSON.stringify(home)} + "/" + name);
appendFileSync(notes, JSON.stringify({ start: true, home: process.env.HOME, models: process.env.OLLAMA_MODELS, idle: process.env.OLLAMA_KEEP_ALIVE }) + "\\n");
createServer(async (request, response) => {
  const json = (data, code = 200) => response.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(data)), path = request.url;
  let text = ""; for await (const chunk of request) text += chunk;
  const body = text ? JSON.parse(text) : {}, name = body.model, cloud = name && name.endsWith("cloud");
  if (path !== "/api/version" && path !== "/api/ps") appendFileSync(notes, JSON.stringify({ path, body, auth: request.headers.authorization }) + "\\n");
  if (path === "/api/version") return json({ version: "0.99.0" });
  if (path === "/api/tags") return json({ models: Object.keys(kept.models).map(name => ({ name, size: name.endsWith("cloud") ? 300 : 6.6e9, digest: "ab" + name, ...(name.endsWith("cloud") ? { remote_host: "https://ollama.com:443" } : {}) })) });
  if (path === "/api/ps") return json({ models: [...loaded].map(name => ({ name })) });
  if (path === "/api/me") return flag("signed-in") ? json({ name: "someone", plan: "pro" }) : json({ error: "unauthorized", signin_url: process.env.FAKE_SITE + "/connect?name=pc&key=abc" }, 401);
  if (path === "/api/signout") return flag("signed-in") ? json({}) : json({ error: "unauthorized" }, 401);
  if (path === "/api/pull") {
    response.writeHead(200, { "content-type": "application/x-ndjson" });
    const say = row => response.write(JSON.stringify(row) + "\\n");
    if (name.startsWith("nope")) return say({ error: "pull model manifest: file does not exist" }), response.end();
    say({ status: "pulling manifest" }); say({ status: "pulling aa", digest: "sha256:aa", total: 1000, completed: 400 });
    if (flag("hold")) { mkdirSync(process.env.OLLAMA_MODELS + "/blobs", { recursive: true }); writeFileSync(process.env.OLLAMA_MODELS + "/blobs/sha256-aa-partial-0", "half"); return; }
    say({ status: "pulling aa", digest: "sha256:aa", total: 1000, completed: 1000 }); say({ status: "verifying sha256 digest" });
    kept.models[name] = {}; keep(); say({ status: "success" }); return response.end();
  }
  if (path === "/api/create") { if (!kept.models[body.from]) return json({ error: "no such model" }, 404); kept.models[name] = body.parameters; keep(); return json({ status: "success" }); }
  if (!kept.models[name]) return json({ error: "model '" + name + "' not found" }, 404);
  if (path === "/api/show") return json({ capabilities: ["completion", "tools", "thinking"], details: { quantization_level: "Q4_K_M" }, thinking: { values: cloud ? ["low", "high"] : [false, true] },
    model_info: { "general.architecture": "qwen35", "qwen35.block_count": 32, "qwen35.context_length": 262144, "qwen35.embedding_length": 4096, "qwen35.attention.head_count": 32, "qwen35.attention.head_count_kv": 8 } });
  if (path === "/api/delete") { delete kept.models[name]; loaded.delete(name); keep(); return json({}); }
  if (path === "/api/generate") {
    if (body.keep_alive === 0) { loaded.delete(name); return json({ done: true }); }
    if (flag("slow")) return;
    loaded.add(name); return json({ done: true });
  }
  if (!cloud && !loaded.has(name)) return json({ error: { message: "not loaded" } }, 500);
  if (!body.stream) return json({ choices: [{ message: { content: "", reasoning: "Hello." } }], usage: { completion_tokens: 4 } });
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.end("data: " + JSON.stringify({ choices: [{ delta: { role: "assistant", content: name + " " + body.reasoning_effort } }] }) + "\\n\\ndata: " + JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }) + "\\n\\ndata: [DONE]\\n\\n");
}).listen(Number(process.env.OLLAMA_HOST.split(":")[1]), "127.0.0.1");
`;
const site: string = await serve((request, response) => {
  const { pathname, searchParams } = new URL(request.url!, "http://site"), tags = (rows: [string, string, string][]) => rows.map(([tag, digest, about]) =>
    `<a href="/library/tiny:${tag}" class="md:hidden flex"><span>tiny:${tag}</span> <span>${digest}</span> • ${about}</a><div class="hidden md:flex"><a href="/library/tiny:${tag}">tiny:${tag}</a></div>`).join("\n");
  const item = (path: string, traits: string[]) => `<li x-test-model class="flex"><a href="${path}" class="group"><p class="max-w-lg">Good &amp; small.</p>${traits.map(trait => `<span x-test-size\n class="y"> ${trait} </span>`).join("")}<span title="9,532,633 downloads"><span>9.5M</span></span></a></li>`;
  if (pathname === "/search") return void response.end(searchParams.get("q") === "zzz" ? "<ul></ul>" : `<ul>${searchParams.has("q") ? "" : item("/library/huge", ["tools", "cloud"])}${item("/library/tiny", ["tools", "thinking", "cloud", "4b", "9b", "400b"])}${item("/library/embedder", ["embedding", "1b"])}${item("/../evil", ["tools"])}</ul>`);
  if (pathname === "/library/tiny/tags") return void response.end(tags([["latest", "aaaaaaaaaaaa", "6.6GB • 256K context window • Text, Image input • 2 months ago"], ["9b", "aaaaaaaaaaaa", "6.6GB • 256K context window • Text, Image input • 2 months ago"],
    ["9b-q8_0", "bbbbbbbbbbbb", "10GB • 256K context window • Text input"], ["9b-mlx", "cccccccccccc", "7GB • 256K context window • Text input"], ["400b", "dddddddddddd", "230GB • 256K context window • Text input"], ["400b-cloud", "eeeeeeeeeeee", "Medium Usage • 256K context window • Text input"]]));
  if (pathname === "/v2/library/tiny/manifests/9b") return void response.end(JSON.stringify({ layers: [{ mediaType: "application/vnd.ollama.image.model", digest: `sha256:${"a".repeat(64)}`, size: 6.6e9 }] }));
  if (pathname === "/v2/library/hidden/manifests/7b") return void response.end(JSON.stringify({ layers: [{ mediaType: "application/vnd.ollama.image.model", digest: `sha256:${"a".repeat(64)}`, size: 4e9 }] }));
  if (pathname === "/library/hidden/tags") return void response.end("<html>a page nobody expected</html>");
  if (pathname === `/v2/library/tiny/blobs/sha256:${"a".repeat(64)}`) return void response.writeHead(206).end(gguf(header, 65_536));
  response.writeHead(404).end();
});
function packOllama() {
  const root = join(home, "pack", "ollama");
  for (const [path, text] of [["bin/ollama", ollamaProgram], ["lib/ollama/vulkan/lib.so", "x"], ["lib/ollama/cuda_v13/lib.so", "2.6 GB"]]) { mkdirSync(join(root, path, ".."), { recursive: true }); writeFileSync(join(root, path), text, { mode: 0o755 }); }
  // the empty blocks behind its end make tar stop before all of its input was read, as it does by chance on a busy computer
  return zstdCompressSync(Buffer.concat([execFileSync("tar", ["-cf", "-", "-C", root, "bin", "lib"]), Buffer.alloc(4 * 1024 ** 2)]));
}
function pack(name: string, entries: Record<string, string>) {
  const root = join(home, "pack", name);
  for (const [path, text] of Object.entries(entries)) { mkdirSync(join(root, "top", path, ".."), { recursive: true }); writeFileSync(join(root, "top", path), text, { mode: 0o755 }); }
  execFileSync("tar", ["-czf", join(root, "out.tgz"), "-C", root, "top"]);
  return readFileSync(join(root, "out.tgz"));
}
const llamaPack = pack("llama", { "llama-server": llamaServer }), strataPack = pack("strata", { "bin/strata": strataProgram, "python/bin/python3": strataProgram });
let ollamaPack = packOllama();
const cpu = process.arch === "arm64" ? "arm64" : "x64", assetNames = [`llama-b1234-bin-ubuntu-${cpu}.tar.gz`, `llama-b1234-bin-ubuntu-vulkan-${cpu}.tar.gz`];
const github: string = await serve((request, response) => {
  if (request.url === "/latest/download/nightly-tag.txt") return void response.end("b1234\n");
  if (request.url === "/tags/b1234") return void response.end(JSON.stringify({ assets: assetNames.map(name => ({ name, size: llamaPack.length, digest: `sha256:${sha(llamaPack)}`, browser_download_url: `${github}/file/${name}` })) }));
  if (request.url === "/install-manifest.txt") return void response.end(`${["x86_64", "aarch64"].map(name => `linux-${name} 0.1.99 strata.tar.gz ${sha(strataPack)} ${strataPack.length}`).join("\n")}\n`);
  if (request.url === "/ollama") return void response.end(JSON.stringify({ tag_name: "v0.99.0", assets: ["amd64", "arm64"].map(name => ({ name: `ollama-linux-${name}.tar.zst`, size: ollamaPack.length, digest: `sha256:${sha(ollamaPack)}`, browser_download_url: `${github}/ollama.tar.zst` })) }));
  const data = request.url!.startsWith("/file/") ? llamaPack : request.url === "/ollama.tar.zst" ? ollamaPack : request.url === "/strata.tar.gz" ? strataPack : undefined;
  if (!data) return void response.writeHead(404).end();
  response.writeHead(request.method === "HEAD" ? 200 : 206, { "content-length": data.length }).end(request.method === "HEAD" ? undefined : data);
});
Object.assign(process.env, { HOME: home, RYONI_HUB_URL: hub, RYONI_LLAMA_URL: github, RYONI_LLAMA_API: `${github}/tags`, RYONI_STRATA_URL: github,
  RYONI_OLLAMA_API: `${github}/ollama`, RYONI_OLLAMA_SITE: site, RYONI_OLLAMA_REGISTRY: site, RYONI_OLLAMA_WAIT: "50", FAKE_SITE: site });
// Low ports first: the system does not lend those to outgoing connections, so nothing borrows one between this look and the engine's bind.
const quietPort = async (start: number) => {
  for (let port = start; port < 65536; port += 101) {
    const probe = createServer();
    const free = await new Promise<boolean>(yes => { probe.once("error", () => yes(false)); probe.listen(port, "127.0.0.1", () => yes(true)); });
    await new Promise(yes => probe.close(() => yes()));
    if (free) return port;
  }
  throw new Error(`no port free from ${start} on`);
};
// two runs of this file at the same time each start in a lane of their own
const lane = process.pid % 97;
process.env.RYONI_LOCAL_PORT = String(await quietPort(12001 + lane));
process.env.RYONI_STRATA_PORT = String(await quietPort(12101 + lane));
process.env.RYONI_OLLAMA_PORT = String(await quietPort(12201 + lane));

const { localRequest, stopLocal, useModel } = await import("./src/local/local"), { config, save } = await import("./src/local/store");
const { selectedModel, providerRevision, probe } = await import("./src/harness/ryoni/providers");
after(async () => { await stopLocal(); rmSync(join(home, "pack"), { recursive: true, force: true }); });
let page: LocalStatus | undefined;
const status = async (request: LocalRequest = { op: "local" }) => { page = (await localRequest(request)).local!; return page; };
// what the page would show right now: the jobs with their state and message, the engines, and the log's last lines
const pageNow = () => !page ? "the page was never read" : `jobs ${JSON.stringify(page.jobs.map(({ id, state, received, message }) => [id, state, received, message]))}; engines ${JSON.stringify(page.engines.map(({ id, installed, running, problem }) => [id, installed, running, problem]))}; engines/ollama.log ends: ${tail(join(local, "engines", "ollama.log"))}`;
const answer = async (id: string, reasoning?: "medium" | "high", provider = "this-computer") => {
  const heard: string[] = [], { modelRuntime, model } = await selectedModel({ provider, id }, undefined, text => { if (text) heard.push(text); });
  let text = "";
  for await (const event of modelRuntime.streamSimple(model, { messages: [{ role: "user", content: "Hello.", timestamp: 0 }] }, { maxRetries: 0, reasoning })) {
    if (event.type === "error") throw new Error(event.error.errorMessage);
    if (event.type === "text_delta") text += event.delta;
  }
  return { text, heard };
};
const id = `${repo}:UD-Q4_K_XL`, onThis = { provider: "this-computer", id };

test("a model is found, paused halfway, resumed, checked and brings its engine", async () => {
  const hits = (await localRequest({ op: "local-search", query: "tiny" })).localHits!;
  assert.deepEqual(hits.map(row => [row.repo, row.tools, row.thinking]), [[repo, true, true]], "what cannot chat and what is not a repository stay out");
  const detail = (await localRequest({ op: "local-repo", repo })).localRepo!;
  assert.deepEqual(detail.quants.map(row => row.name), ["Q3_K_M", "UD-Q4_K_XL"], "a path that leaves its folder is not a file");
  assert.equal(detail.shape?.perToken, 131_072);
  await status({ op: "local-set", patch: { token: "hf_abcdefghijklmnopqrstuv" } });
  assert.ok(!JSON.stringify(await status()).includes("hf_abcdef"), "the page never sees the token again");

  hold = true;
  asked.length = 0;
  await status({ op: "local-download", repo, quant: "UD-Q4_K_XL" });
  const job = async () => (await status()).jobs.find(row => row.id === id);
  await until(async () => (await job())!.received >= 32 << 20, "the first piece");
  assert.equal((await status({ op: "local-job", id, action: "pause" })).jobs.find(row => row.id === id)!.state, "paused");
  assert.equal(config().downloads[0].paused, true, "a restart keeps it paused");
  hold = false;
  const before = asked.length;
  await status({ op: "local-job", id, action: "resume" });
  await until(async () => !await job(), "the download");
  assert.ok(!asked.slice(before).some(row => row.path.includes("Q4_K_XL") && row.range?.startsWith("bytes=0-")), "a piece already here is not fetched twice");
  assert.ok(asked.every(row => !row.auth), "the token stays with Hugging Face");
  assert.equal(sha(readFileSync(join(folder, "Tiny-9B-UD-Q4_K_XL.gguf"))), sha(big));
  assert.ok(!existsSync(join(folder, "Tiny-9B-UD-Q4_K_XL.gguf.part")));
  assert.deepEqual(config().downloads, []);

  const ready = await until(async () => { const now = await status(); return !now.jobs.length && now.engines[0].installed && now; }, "the engine");
  assert.equal(ready.engines[0].version, "b1234");
  assert.deepEqual(ready.engines[0].devices, ["Pretend card"]);
  assert.deepEqual(ready.models.map(row => [row.id, row.name, row.vision, row.state]), [[id, "Tiny 9B", true, "ready"]]);
});

test("a file that does not match its checksum is thrown away", async () => {
  const wrong = `${repo}:Q3_K_M`;
  await status({ op: "local-download", repo, quant: "Q3_K_M" });
  const failed = await until(async () => (await status()).jobs.find(row => row.id === wrong && row.state === "failed"), "the failure");
  assert.match(failed.message!, /did not match its checksum/);
  const after = await status({ op: "local-job", id: wrong, action: "discard" });
  assert.deepEqual([after.jobs.length, after.models.length, config().downloads.length], [0, 1, 0]);
  assert.ok(!existsSync(join(folder, "Tiny-9B-Q3_K_M.gguf")) && existsSync(join(folder, "mmproj-F16.gguf")), "the picture reader still serves the other size");
});

test("chats load the model themselves and hear its settings change", async t => {
  const seen = await probe();
  assert.ok(seen.connections?.includes("this-computer"));
  assert.deepEqual(await answer(id), { text: "at home, thinking false", heard: ["Loading Tiny 9B"] });
  assert.deepEqual(await answer(id, "medium"), { text: "at home, thinking true", heard: [] });
  assert.equal((await status()).models[0].state, "loaded");

  const mine = providerRevision(onThis), others = providerRevision({ provider: "ember", id: "ember" });
  const set = await status({ op: "local-model-set", id, settings: { context: 8192 } });
  assert.equal(set.models[0].fit.context, 8192);
  assert.ok(providerRevision(onThis) > mine, "an open chat on this model starts again with them");
  assert.equal(providerRevision({ provider: "ember", id: "ember" }), others, "no other chat is disturbed");
  await assert.rejects(localRequest({ op: "local-model-set", id, settings: { extra: "port = 1" } }), /Ryoni sets “port” itself/);

  // one answer may not mix a stale speed with a finished test: this page build reads its settings, waits mid-way
  // while the test below runs, and must show both halves of it together when it lands
  const gate = join(local, "engines", readdirSync(join(local, "engines")).find(name => name.startsWith("llama-b"))!, "hold");
  t.after(() => rmSync(gate, { force: true }));
  let tested!: LocalStatus["models"][number];
  for (let tries = 0; ; tries++) {
    assert.ok(tries < 5, "the page never caught its test inside one build");
    save({ speeds: { ...config().speeds, [id]: undefined } });
    writeFileSync(gate, "0");
    const racing = status();
    await until(() => { try { return readFileSync(gate, "utf8") === "3"; } catch { return false; } }, "the page to get halfway through building", 10_000, pageNow);
    await status({ op: "local-test", id });
    tested = (await racing).models.find(row => row.id === id)!;
    if (typeof tested.test === "object") break;
  }
  assert.deepEqual([(tested.test as { ok: boolean }).ok, tested.speed?.write, tested.speed?.read], [true, 40, 900], "the answer that shows a finished test shows the speed it measured");
  const used = await useModel(id);
  await assert.rejects(localRequest({ op: "local-model", id, action: "delete" }), /answering now/);
  await assert.rejects(localRequest({ op: "local-engine", engine: "llama", action: "remove" }), /answering/);
  used.done();
});

test("a model that is turned off leaves memory and the menu, and nothing brings it back", async () => {
  const listed = async () => (await probe()).models?.some(row => row.id === id), row = async () => (await status()).models.find(item => item.id === id)!, presets = () => readFileSync(join(local, "engines/models.ini"), "utf8");
  await answer(id);
  assert.deepEqual([(await row()).state, await listed(), presets().includes("[maker/")], ["loaded", true, true]);

  const used = await useModel(id);
  await assert.rejects(localRequest({ op: "local-model", id, action: "off" }), /answering now/);
  assert.equal((await row()).off, undefined, "a refused switch changes nothing");
  used.done();
  const mine = providerRevision(onThis), off = (await status({ op: "local-model", id, action: "off" })).models[0];
  assert.deepEqual([off.off, off.state, await listed(), presets().includes("[maker/")], [true, "ready", false, false], "other apps cannot load it either");
  assert.ok(providerRevision(onThis) > mine);
  assert.deepEqual(JSON.parse(readFileSync(join(home, "harness/ryoni/local.json"), "utf8")).off, [id], "a restart keeps it off");
  await assert.rejects(answer(id), /turned off/);
  await assert.rejects(useModel(id), /Tiny 9B is turned off/);

  await status({ op: "local-model", id, action: "on" });
  await until(async () => (await row()).state === "loaded", "turning it on loads it");
  assert.equal(await listed(), true);

  // off while it still loads: the load ends, and the chat that asked for it says why
  await status({ op: "local-model", id, action: "off" });
  const slow = join(local, "engines", readdirSync(join(local, "engines")).find(name => name.startsWith("llama-b"))!, "slow");
  writeFileSync(slow, "");
  await status({ op: "local-model", id, action: "on" });
  const waiting = answer(id).then(() => "answered", error => (error as Error).message);
  await until(async () => (await row()).state === "loading", "the slow load");
  assert.equal((await status({ op: "local-model", id, action: "off" })).models[0].state, "ready");
  assert.match(await waiting, /Tiny 9B is turned off/);
  assert.equal((await row()).problem, undefined, "turning it off is no failure");
  rmSync(slow);
  await status({ op: "local-model", id, action: "on" });
  assert.equal((await answer(id)).text, "at home, thinking false");
});

test("a model that thinks in circles while coding is told to act, and the chat sees one reply", async () => {
  const solve = async (reasoning: "medium" | "high", code: boolean) => {
    const { modelRuntime, model } = await selectedModel(onThis, undefined, undefined, code), seen: string[] = [];
    // the pretend model only has a switch; High is how a model with levels asks for all it can do
    for await (const event of modelRuntime.streamSimple(model, { messages: [{ role: "user", content: "Puzzle.", timestamp: 0 }] }, { maxRetries: 0, reasoning })) {
      if (!event.type.endsWith("_delta")) seen.push(`${event.type} ${"contentIndex" in event ? event.contentIndex : ""}`.trim());
      if (event.type === "error") throw new Error(event.error.errorMessage);
      if (event.type === "done") return { seen, parts: event.message.content.map(part => part.type === "thinking" ? part.thinking.length : part.type === "text" ? part.text : part.type) };
    }
    throw new Error("no answer");
  };
  assert.deepEqual(await solve("medium", true), { seen: ["start", "thinking_start 0", "thinking_end 0", "text_start 1", "text_end 1", "done"], parts: [14_000, "acting on 14 thoughts"] });
  assert.deepEqual((await solve("medium", false)).parts, [56_000, "at last"], "a chat may think it through");
  const { thinkingLimit } = await import("./src/harness/ryoni/thinking"), { modelRuntime, model } = await selectedModel(onThis, undefined, undefined, true), settled = thinkingLimit(), owner = { role: "user" as const, content: "Puzzle.", timestamp: 0 };
  const thoughts = async (messages: typeof owner[]) => { for await (const event of settled((context, options) => modelRuntime.streamSimple(model, context, { maxRetries: 0, reasoning: "high", ...options }), { messages }, { reasoning: "medium" }, undefined)) if (event.type === "thinking_end") return event.content.length; };
  assert.deepEqual([await thoughts([owner]), await thoughts([owner]), await thoughts([owner, owner])], [14_000, 4_000, 14_000], "the next step is shorter, until the owner says something new");
  assert.deepEqual((await solve("high", true)).parts, [56_000, "at last"], "and so may code when High was chosen");
});

test("coding on this computer gets the short brief that acts first, and still knows the day", async () => {
  const { instructions } = await import("./src/harness/ryoni/prompt"), brief = (kind: "code" | "chat", here: boolean) => instructions(false, false, here && kind === "code", true, false, false, false, "2026-12-25", {}, kind, here);
  assert.match(brief("code", true), /Keep your thinking short[\s\S]*Today is 2026-12-25/);
  assert.doesNotMatch(brief("code", true), /superpowers|wayfinder/);
  assert.match(brief("code", false), /superpowers/);
  assert.equal(brief("chat", true), brief("chat", false), "a chat keeps the brief it had");
});

test("a command that never ends does not hold a local chat for good", { timeout: 20_000 }, async t => {
  const { openChatClient } = await import("./src/harness/chat-client"), { harnessAdapter } = await import("./src/harness/registry");
  const model = (await probe()).models!.find(row => row.id === id)!, real = globalThis.setTimeout, waits: number[] = [];
  const client = await openChatClient(harnessAdapter("ryoni"), { chat: { id: "loop", path: join(home, "loop.jsonl"), cwd: home }, model, instructions: "Be brief.", access: "full", models: () => [model], remember() {} });
  // two minutes pass in a moment
  globalThis.setTimeout = ((run: () => void, ms?: number, ...rest: []) => { waits.push(ms ?? 0); return real(run, ms === 120_000 ? 50 : ms, ...rest); }) as typeof setTimeout;
  t.after(async () => { globalThis.setTimeout = real; await client.close(); });
  assert.match(await client.prompt("Loop."), /at home/);
  assert.ok(waits.includes(120_000));
  assert.match(readFileSync(join(home, "loop.jsonl"), "utf8"), /timed out after 120 seconds/, "the model reads why, and can ask for longer");
});

test("Ryoni Local is one name for the model here, in chats and at the gateway, and never leaves this computer", async t => {
  const { readPool, startPool, stopPool } = await import("./src/harness/ryoni/pool"), { emberStandsIn } = await import("../desktop/src/harness/harness-api"), { routeLabel } = await import("../desktop/src/harness/pool-api");
  const url = await startPool(), ask = (body: object) => fetch(`${url}/chat/completions`, { method: "POST", headers: { authorization: `Bearer ${readPool().token}` }, body: JSON.stringify({ model: "local", messages: [{ role: "user", content: "Hello." }], ...body }) });
  t.after(async () => { stopPool(); await status({ op: "local-set", patch: { pick: "" } }); });

  const seen = await probe(), row = seen.models![0], chosen = { provider: "this-computer", id: "ryoni-local" };
  assert.deepEqual([row.provider, row.id, row.name, row.default], ["this-computer", "ryoni-local", "Ryoni Local", true], "with nothing else connected it opens new chats");
  // 0.5.25 answers for a pool model it does not know with Ember, so whoever goes back to it would send a private chat there
  assert.deepEqual(seen.models!.filter(item => item.provider === "pool"), [], "no model on this computer is saved as one of the pool");
  assert.ok(row.efforts!.length > 1, "it thinks as the model behind it does");
  assert.equal((await status()).pick, id);

  const { modelRuntime, model } = await selectedModel(chosen);
  let said = "", last: { model?: string; responseModel?: string } = {};
  for await (const event of modelRuntime.streamSimple(model, { messages: [{ role: "user", content: "Hello.", timestamp: 0 }] }, { maxRetries: 0 })) {
    if (event.type === "text_delta") said += event.delta;
    if (event.type === "done") last = event.message;
  }
  assert.deepEqual([said, last.model, routeLabel(last.responseModel!)], ["at home, thinking false", "ryoni-local", "This computer · Tiny 9B · free"]);

  const whole = await ask({}), stream = await ask({ stream: true });
  assert.equal((await whole.json()).choices[0].message.content, "Hello from here.");
  assert.equal(stream.headers.get("x-ryoni-provider"), "this-computer");
  assert.match(await stream.text(), /pool:this-computer\/Tiny 9B[\s\S]+at home/);
  // the answers are over, so nothing holds the model
  await status({ op: "local-model", id, action: "off" });

  // off, it says so: a chat meant to stay here is not handed to a provider or a plan
  const refused = await ask({});
  assert.deepEqual([refused.status, /No model on this computer is turned on/.test((await refused.json()).error.message)], [503, true]);
  for (const choice of [chosen, { provider: "pool", id: "local" }]) await assert.rejects(selectedModel(choice), /No model on this computer is turned on/);
  assert.deepEqual([emberStandsIn("pool", "local"), emberStandsIn("pool", "auto")], [false, true]);
  assert.ok(!(await probe()).models?.some(item => item.id === "ryoni-local"));

  const before = providerRevision(chosen), auto = providerRevision({ provider: "pool", id: "auto" });
  await status({ op: "local-model", id, action: "on" });
  await until(async () => (await status()).models.find(item => item.id === id)!.state === "loaded", "the load");
  assert.equal((await status({ op: "local-set", patch: { pick: id } })).settings.pick, id);
  assert.ok(providerRevision(chosen) > before, "an open chat takes up the new choice");
  assert.equal(providerRevision({ provider: "pool", id: "auto" }), auto);
  await assert.rejects(localRequest({ op: "local-set", patch: { pick: "nobody/nothing:Q4" } }), /Choose a model on this computer/);
});

test("Ryoni Local prefers a model that answers at a good pace, and the one chosen over any other", async t => {
  const { localPick } = await import("./src/local/local"), { save } = await import("./src/local/store");
  t.after(() => save({ pick: undefined }));
  const row = (id: string, size: number, more: object = {}) => ({ id, size: size * 1e9, tools: true, fit: { place: "gpu" }, ...more }) as never;
  const rows = () => [row("small", 5), row("large", 18), row("huge", 60, { fit: { place: "split" } }), row("mute", 20, { tools: false }), row("far", 400, { cloud: true }), row("never", 90, { fit: { place: "none" } })];
  assert.equal(localPick(rows())?.id, "large");
  assert.equal(localPick([row("measured", 60, { fit: { place: "split" }, speed: { write: 30 } }), ...rows()])?.id, "measured", "a speed that was measured beats a guess");
  assert.equal(localPick([row("crawls", 130, { fit: { place: "split" }, speed: { write: 17 } }), ...rows()])?.id, "large", "at 17 a second a greeting took 45 seconds here");
  assert.equal(localPick([rows()[2]])?.id, "huge", "a slow one is better than none");
  save({ pick: "small" });
  assert.equal(localPick(rows())?.id, "small");
  save({ pick: "far" });
  assert.equal(localPick(rows())?.id, "large", "a model on Ollama’s servers cannot be Ryoni Local");
});

test("a picture file the engine does not know costs the pictures, not the model", async t => {
  const blind = join(local, "engines", readdirSync(join(local, "engines")).find(name => name.startsWith("llama-"))!, "blind");
  t.after(async () => { rmSync(blind, { force: true }); config().blind = undefined; await status({ op: "local", refresh: true }); });
  await status({ op: "local-model", id, action: "off" });
  writeFileSync(blind, "");
  await status({ op: "local-model", id, action: "on" });
  assert.equal((await answer(id)).text, "at home, thinking false");
  assert.deepEqual((await status()).models.map(row => [row.vision, row.problem]), [[false, undefined]]);
});

test("the models of a Strata that was here before Ryoni are offered, and run without touching it", async t => {
  const outside = join(home, "outside"), setup = join(home, "their-setup"), models = join(home, "strata-notes.models"), path = process.env.PATH;
  t.after(async () => { process.env.PATH = path; delete process.env.RYONI_LOCAL_ELSEWHERE; await status({ op: "local", refresh: true }); await until(async () => !(await status()).models.some(row => row.engine === "strata"), "the end of it"); });
  for (const dir of ["bin", "strata_cli/launch", "python/bin"]) mkdirSync(join(outside, dir), { recursive: true });
  for (const file of ["bin/strata", "python/bin/python3"]) writeFileSync(join(outside, file), strataProgram, { mode: 0o755 });
  mkdirSync(setup);
  const run = (name: string, args: string[]) => { const file = join(setup, `${name}.json`); writeFileSync(file, JSON.stringify({ model_name: "inkling-custom-mine", args: ["--native", "/their/file", ...args], port: 8080 })); return file; };
  const older = run("older", ["--max-context", "4096"]), mine = run("mine", ["--max-context", "65536", "--ram-experts-gb", "100000"]), kept = readFileSync(mine, "utf8");
  utimesSync(older, 1, 1);
  const shown = { component_status: "present", custom: true, base_family: "inkling", alias: "inkling-custom-mine", custom_bytes: 5e9, context_tokens: 65536 };
  writeFileSync(models, JSON.stringify({ ok: true, models: [{ ...shown, id: "older", display_name: "My older build", source_config: older }, { ...shown, id: "mine", display_name: "My build", source_config: mine },
    { ...shown, id: "gone", alias: "inkling-gone", component_status: "missing_or_invalid", display_name: "Its files are gone", source_config: mine }] }));
  Object.assign(process.env, { PATH: `${join(outside, "bin")}:${path}`, RYONI_LOCAL_ELSEWHERE: "1" });
  await status({ op: "local", refresh: true });
  const found = await until(async () => (await status()).models.find(row => row.engine === "strata"), "their model");
  assert.deepEqual([found.id, found.name, found.size, found.fit.context, found.external], ["strata/inkling:custom-mine", "My build", 5e9, 65536, "Strata"], "set up twice, the newest counts");
  assert.ok((await probe()).models?.some(row => row.id === found.id), "a chat can choose it");
  assert.equal((await localRequest({ op: "local-strata" })).strata!.filter(row => row.model === "S").length, 1, "an own build is not a second stock size to download");
  assert.equal((await answer(found.id)).text, "strata none");
  const served = JSON.parse(readFileSync(join(home, "strata-notes.served"), "utf8"));
  assert.equal(served.key, config().key);
  const memory = Number(served.profile.args[served.profile.args.indexOf("--ram-experts-gb") + 1]);
  assert.ok(memory < totalmem() / 1e9, "it may not take more memory than there is");
  assert.equal(readFileSync(mine, "utf8"), kept);
  assert.ok(!readFileSync(join(home, "strata-notes"), "utf8").includes("launch --family"), "their build must not start a download of the stock size");
  await assert.rejects(localRequest({ op: "local-model", id: found.id, action: "delete" }), /Strata installed outside Ryoni/);
  await status({ op: "local-model", id: found.id, action: "off" });
  assert.equal((await status()).engines[1].running, false);
  await status({ op: "local-model", id: found.id, action: "on" });
});

test("Strata installs, lists what it can run, and shares the card with llama.cpp", async () => {
  await status({ op: "local-engine", engine: "strata", action: "install" });
  await until(async () => (await status()).engines[1].installed, "Strata");
  const { strata } = await localRequest({ op: "local-strata" });
  assert.deepEqual(strata!.map(row => [row.model, row.verdict, row.words]), [["S", "good", ""], ["L", "no", "needs 96 GB"], ["M", "disk", "disk full"]]);
  await assert.rejects(localRequest({ op: "local-strata-get", family: "inkling", model: "nope" }), /from Strata’s list/);
  await status({ op: "local-strata-get", family: "inkling", model: "S" });
  await until(async () => (await status()).models.length === 2, "the Strata model");
  assert.deepEqual(config().downloads, []);

  const part = join(local, "models/strata/Inkling-M.gguf.part"), half = "strata/inkling:M";
  await status({ op: "local-strata-get", family: "inkling", model: "M" });
  await until(async () => (await status()).jobs.find(row => row.id === half)?.received, "half a download");
  assert.equal((await status({ op: "local-job", id: half, action: "pause" })).jobs[0].state, "paused");
  assert.ok(existsSync(part), "a pause keeps what is here");
  assert.deepEqual((await status({ op: "local-job", id: half, action: "discard" })).jobs, []);
  assert.ok(!existsSync(part) && !existsSync(part + ".chunks"), "a discarded download gives its disk space back");

  const first = await answer("strata/inkling:S");
  assert.equal(first.text, "strata none", "off reaches it as a level it knows");
  assert.match(first.heard[0], /Loading Inkling S\. The first start also measures/);
  const both = await status();
  assert.deepEqual([both.engines[0].running, both.engines[1].running], [false, true], "one engine holds the card at a time");
  assert.equal((await answer(id)).text, "at home, thinking false");
  assert.equal((await status()).engines[1].running, false);
  const notes = readFileSync(join(home, "strata-notes"), "utf8");
  assert.match(notes, /--stop --preset inkling-s/);
  assert.ok(!notes.includes("--preset someone-elses"), "a server someone else started is left alone");
  assert.deepEqual((await answer("strata/inkling:S", "medium")).heard, ["Loading Inkling S"]);
  assert.match(readFileSync(join(home, "strata-notes"), "utf8").split("\n").filter(line => line.startsWith("launch --family")).at(-1)!, /--drafting off/, "a trial that said no is not repeated");
});

const notes = () => readFileSync(ollamaNotes, "utf8").trim().split("\n").map(line => JSON.parse(line) as { path?: string; body?: Record<string, unknown>; auth?: string; home?: string; models?: string; idle?: string });
test("Ollama’s library shows what fits here, by its own names", async () => {
  const hits = (await localRequest({ op: "local-search", query: "tiny", source: "ollama" })).localHits!;
  assert.deepEqual(hits.map(row => [row.repo, row.about, row.sizes, row.downloads, row.cloud]), [["library/tiny", "Good & small.", ["4b", "9b", "400b"], 9_532_633, true]], "what only embeds, and what is no model, stay out");
  assert.deepEqual((await localRequest({ op: "local-search", query: "", source: "ollama" })).localHits!.map(row => row.name), ["tiny", "huge"], "before anything is typed: the popular ones, and first those that can run here");
  const detail = (await localRequest({ op: "local-repo", repo: "library/tiny", source: "ollama" })).localRepo!;
  assert.deepEqual(detail.quants.map(row => [row.name, row.size, !!row.cloud]), [["9b", 6.6e9, false], ["9b-q8_0", 10e9, false], ["400b", 230e9, false], ["400b-cloud", 0, true]], "one file with two names is one size, and what only a Mac runs is left out");
  assert.equal(detail.quants[2].fit.place, "none");
  assert.deepEqual((await localRequest({ op: "local-search", query: "https://ollama.com/library/tiny:9b", source: "ollama" })).localHits!.map(row => row.repo), ["library/tiny"]);
  assert.deepEqual((await localRequest({ op: "local-search", query: "zzz", source: "ollama" })).localHits, []);
  await localRequest({ op: "local-search", query: "hidden:7b", source: "ollama" });
  assert.deepEqual((await localRequest({ op: "local-repo", repo: "library/hidden", source: "ollama" })).localRepo!.quants.map(row => [row.name, row.size]), [["7b", 4e9]], "a full name works when the page cannot be read");
  await assert.rejects(localRequest({ op: "local-download", repo: "library/tiny", quant: "../x", source: "ollama" }), /from the list/);
});

test("Ollama arrives with its first model, answers chats, and shares the card", async t => {
  const mine = "ollama/library/tiny:9b", find = async (id = mine) => (await status()).models.find(row => row.id === id), job = async () => (await status()).jobs.find(row => row.id === mine), hold = join(home, "hold");
  // one failure must not leave a stalled pull, a slow fake or a strange idle time for the next test
  t.after(() => { rmSync(hold, { force: true }); rmSync(join(home, "slow"), { force: true }); save({ idle: undefined }); });
  writeFileSync(hold, "");
  await status({ op: "local-download", repo: "library/tiny", quant: "9b", source: "ollama" });
  await until(async () => (await job())?.received === 400, "the install and the first part", 20_000, pageNow);
  const engine = (await status()).engines.find(row => row.id === "ollama")!;
  assert.deepEqual([engine.installed, engine.version, engine.system, engine.running], [true, "0.99.0", undefined, true]);
  assert.deepEqual(readdirSync(join(local, "engines/ollama-v0.99.0/lib/ollama")), (await status()).machine.gpus.some(gpu => gpu.vendor === "nvidia") ? ["cuda_v13", "vulkan"] : ["vulkan"], "2.6 GB for NVIDIA cards only stays out");
  const own = notes()[0];
  assert.deepEqual([own.home, own.models], [join(local, "ollama"), join(local, "models/ollama")], "its sign-in and models stay apart from anyone else’s Ollama");
  assert.equal((await status({ op: "local-job", id: mine, action: "pause" })).jobs[0].state, "paused");
  await status({ op: "local-job", id: mine, action: "discard" });
  assert.deepEqual(readdirSync(join(local, "models/ollama/blobs")), [], "a discarded download gives its disk space back");
  rmSync(hold);
  await status({ op: "local-download", repo: "library/tiny", quant: "9b", source: "ollama" });
  const row = await until(() => find(), "the model", 20_000, pageNow);
  assert.deepEqual([row.name, row.engine, row.tools, row.thinking, row.fit.kv, row.shape?.perToken], ["tiny:9b", "ollama", true, "switch", "f16", 131_072]);
  await until(async () => !await job(), "the end of the download", 20_000, pageNow);
  assert.deepEqual(config().downloads, []);
  await status({ op: "local-download", repo: "library/nope", quant: "1b", source: "ollama" });
  const failed = await until(async () => (await status()).jobs.find(item => item.state === "failed"), "a name that does not exist");
  assert.equal(failed.message, "Ollama’s library has no such model.");
  await status({ op: "local-job", id: failed.id, action: "discard" });

  await answer("strata/inkling:S");
  assert.deepEqual(await answer(mine), { text: "ryoni/tiny:9b none", heard: ["Loading tiny:9b"] });
  assert.deepEqual((await status()).engines.map(item => [item.id, item.running]), [["llama", false], ["strata", false], ["ollama", true]], "one engine holds the card at a time");
  assert.equal((await answer(mine, "medium")).text, "ryoni/tiny:9b medium");
  assert.equal((await find())!.state, "loaded");
  const created = () => notes().filter(note => note.path === "/api/create").map(note => (note.body!.parameters as { num_ctx: number }).num_ctx);
  assert.deepEqual(created(), [row.fit.context], "the length the page promised is the one it gets");
  await status({ op: "local-model-set", id: mine, settings: { context: 8192, temperature: 0.3 } });
  assert.equal((await find())!.state, "ready");
  await answer(mine);
  assert.equal(created().at(-1), 8192);
  await status({ op: "local-test", id: mine });
  const tested = await until(async () => { const now = await find(); return typeof now?.test === "object" && now.test; }, "the test");
  assert.deepEqual([tested.ok, tested.text], [true, "Hello."]);
  assert.ok(notes().filter(note => note.path === "/v1/chat/completions").every(note => note.auth === "Bearer ollama"), "Ryoni’s own key stays with Ryoni’s engines");

  assert.equal((await answer(id)).text, "at home, thinking false");
  assert.equal((await find())!.state, "ready", "llama.cpp took the card");
  assert.deepEqual((await status({ op: "local-model", id: mine, action: "off" })).models.find(item => item.id === mine)!.off, true);
  await assert.rejects(answer(mine), /turned off/);
  writeFileSync(join(home, "slow"), "");
  await status({ op: "local-model", id: mine, action: "on" });
  await until(async () => (await find())!.state === "loading", "a slow load");
  assert.deepEqual([(await status({ op: "local-model", id: mine, action: "off" })).models.find(item => item.id === mine)!.state], ["ready"]);
  rmSync(join(home, "slow"));
  await status({ op: "local-model", id: mine, action: "on" });
  await until(async () => (await find())!.state === "loaded", "turned on again");
  const starts = notes().filter(note => note.home).length;
  await status({ op: "local-set", patch: { idle: 30 } });
  await answer(mine);
  assert.deepEqual(notes().filter(note => note.home).slice(starts).map(note => note.idle), ["30m"], "it starts again with the new time");
});

test("signing in to Ollama opens its models to chats, and signing out closes them", async t => {
  const cloud = "ollama/library/tiny:400b-cloud", offered = async () => (await probe()).models?.filter(row => row.provider === "ollama-account").map(row => row.id);
  // a failure here must not leave the fake signed in, nor its models in the list for the tests after
  t.after(async () => { rmSync(join(home, "signed-in"), { force: true });
    for (const request of [{ op: "local-ollama", action: "sign-out" }, { op: "local-model", id: cloud, action: "delete" }, { op: "local-model", id: "ollama/library/tiny:9b", action: "delete" }] as LocalRequest[]) await localRequest(request).catch(() => undefined);
  });
  await status({ op: "local-download", repo: "library/tiny", quant: "400b-cloud", source: "ollama" });
  const row = await until(async () => (await status()).models.find(item => item.id === cloud), "the cloud model", 20_000, pageNow);
  assert.deepEqual([row.cloud, row.size, row.levels], [true, 0, ["low", "high"]]);
  assert.deepEqual([await offered(), (await status()).account], [[], {}]);
  await assert.rejects(useModel(cloud), /Sign in to Ollama/);

  assert.deepEqual((await status({ op: "local-ollama", action: "sign-in" })).account, { url: `${site}/connect?name=pc&key=abc` });
  assert.deepEqual((await status({ op: "local-ollama", action: "cancel" })).account, {});
  await status({ op: "local-ollama", action: "sign-in" });
  writeFileSync(join(home, "signed-in"), "");
  await until(async () => (await status()).account?.name, "the approval", 20_000, pageNow);
  assert.deepEqual((await status()).account, { name: "someone", plan: "pro" });
  assert.deepEqual(await offered(), [cloud], "in a group of its own, because nothing about it is local");
  assert.ok((await probe()).connections?.includes("ollama-account"));
  assert.deepEqual(await answer(cloud, "high", "ollama-account"), { text: "tiny:400b-cloud high", heard: [] });
  assert.equal((await status()).models.find(item => item.id === "ollama/library/tiny:9b")!.state, "loaded", "nothing here has to make room for it");
  await status({ op: "local-model", id: cloud, action: "off" });
  assert.deepEqual(await offered(), []);
  await status({ op: "local-model", id: cloud, action: "on" });
  rmSync(join(home, "signed-in"));
  assert.deepEqual([(await status({ op: "local-ollama", action: "sign-out" })).account, await offered()], [{}, []]);

  await status({ op: "local-model", id: cloud, action: "delete" });
  const server = Number(readFileSync(join(local, "engines/ollama.pid"), "utf8"));
  const gone = await status({ op: "local-model", id: "ollama/library/tiny:9b", action: "delete" });
  assert.deepEqual(gone.models.filter(item => item.engine === "ollama"), []);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(ollamaState, "utf8")).models), [], "the second name goes with it");
  await status({ op: "local-download", repo: "library/tiny", quant: "9b", source: "ollama" });
  await until(async () => (await status()).models.some(item => item.engine === "ollama"), "a model to leave behind");
  const without = await status({ op: "local-engine", engine: "ollama", action: "remove" });
  assert.deepEqual([without.models.some(item => item.engine === "ollama"), (await probe()).models?.some(item => item.id.startsWith("ollama/"))], [true, false], "its models stay, and wait outside the menu for it to come back");
  assert.deepEqual([without.engines[2].installed, without.account, existsSync(join(local, "engines/ollama-v0.99.0"))], [false, undefined, false]);
  assert.throws(() => process.kill(server, 0), "no server is left behind");
});

test("an Ollama that already runs is used as it is, and goes on without Ryoni", async t => {
  const { spawn } = await import("node:child_process"), program = join(home, "pack/ollama/bin/ollama"), port = await quietPort(12301 + lane);
  writeFileSync(ollamaState, JSON.stringify({ models: { "someones:7b": {} } }));
  const server = spawn(program, ["serve"], { env: { ...process.env, OLLAMA_HOST: `127.0.0.1:${port}` }, stdio: "ignore" });
  t.after(async () => { server.kill(); delete process.env.RYONI_OLLAMA_OUTSIDE; writeFileSync(ollamaState, JSON.stringify({ models: {} }));
    await localRequest({ op: "local-model", id: "ollama/someones:7b", action: "delete" }).catch(() => undefined);
  });
  process.env.RYONI_OLLAMA_OUTSIDE = `http://127.0.0.1:${port}`;
  await until(async () => (await status({ op: "local", refresh: true })).engines[2].running, "it is found", 20_000, pageNow);
  const found = await until(async () => (await status()).models.find(row => row.name === "someones:7b"), "its models", 20_000, pageNow);
  assert.deepEqual([(await status()).engines[2].system, found.state], [true, "ready"]);
  assert.equal((await answer(found.id)).text, "ryoni/someones:7b none");
  await assert.rejects(localRequest({ op: "local-engine", engine: "ollama", action: "remove" }), /installed outside Ryoni/);
  await stopLocal();
  const { models } = await fetch(`http://127.0.0.1:${port}/api/ps`).then(reply => reply.json()) as { models: unknown[] };
  assert.deepEqual(models, [], "what Ryoni loaded leaves with Ryoni, the server stays");
  await status({ op: "local-model", id: found.id, action: "delete" });
  assert.deepEqual(JSON.parse(readFileSync(ollamaState, "utf8")).models, {});
});

test("deleting takes the files, and removing an engine keeps the models", async () => {
  const kept = await status({ op: "local-engine", engine: "llama", action: "remove" });
  assert.deepEqual([kept.engines[0].installed, kept.models.length], [false, 2]);
  assert.ok(!(await probe()).models?.some(row => row.id === id), "a model without its engine leaves the menu");
  const gone = await status({ op: "local-model", id, action: "delete" });
  assert.deepEqual(gone.models.map(row => row.id), ["strata/inkling:S"]);
  assert.ok(!existsSync(join(local, "models", "maker")), "the empty folders go too");
  assert.equal(config().models[id], undefined);
  const inkling = join(local, "models/strata/models/inkling");
  assert.ok(existsSync(join(inkling, "S.strata")));
  assert.deepEqual((await status({ op: "local-model", id: "strata/inkling:S", action: "delete" })).models, []);
  assert.ok(!existsSync(inkling), "the files nobody uses any more go with it");
  const elsewhere = join(home, "mine");
  mkdirSync(elsewhere);
  writeFileSync(join(elsewhere, "Own-Q4_K_M.gguf"), bad);
  const own = (await status({ op: "local-set", patch: { folders: [elsewhere] } })).models.find(row => row.external)!;
  await assert.rejects(localRequest({ op: "local-model", id: own.id, action: "delete" }), /belongs to Your folder/);
  assert.ok(existsSync(join(elsewhere, "Own-Q4_K_M.gguf")));
  await assert.rejects(localRequest({ op: "local-set", patch: { folder: "models" } }), /full path/);
  await assert.rejects(localRequest({ op: "local-set", patch: { folders: ["~/.."] } }), /whole home folder/);
});

test("an Ollama that dies at once says so, and works once it is removed and installed again", async t => {
  const name = "ollama/library/tiny:9b", find = async () => (await status()).models.find(row => row.id === name), job = async () => (await status()).jobs.find(row => row.id === name);
  const good = ollamaProgram, path = process.env.PATH;
  t.after(async () => {
    process.env.PATH = path; ollamaProgram = good; ollamaPack = packOllama();
    await localRequest({ op: "local-model", id: name, action: "delete" }).catch(() => undefined);
    await status({ op: "local-engine", engine: "ollama", action: "remove" }).catch(() => undefined);
  });
  const engineJob = async () => (await status()).jobs.find(item => item.id === "engine:ollama");
  // an archive that stops in the middle of a file: tar says no, and so does the install
  ollamaPack = zstdCompressSync(execFileSync("tar", ["-cf", "-", "-C", join(home, "pack", "ollama"), "bin"]).subarray(0, 1100));
  await status({ op: "local-engine", engine: "ollama", action: "install" });
  const torn = await until(async () => { const row = await engineJob(); return row?.state === "failed" && row; }, "the torn archive to be refused", 30_000, pageNow);
  assert.equal(torn.message, "It stopped unexpectedly. Try again.");
  assert.ok(!(await status()).engines.find(item => item.id === "ollama")!.installed, "nothing of it counts as installed");
  await status({ op: "local-job", id: "engine:ollama", action: "discard" });
  // a tar that is killed has no exit code: that is no good install either
  mkdirSync(join(home, "killed"), { recursive: true });
  writeFileSync(join(home, "killed", "tar"), "#!/bin/sh\n/usr/bin/tar -xf - -C \"$4\" bin\nkill -9 $$\n", { mode: 0o755 });
  ollamaPack = packOllama(); process.env.PATH = `${join(home, "killed")}:${path}`;
  await status({ op: "local-engine", engine: "ollama", action: "install" });
  const killed = await until(async () => { const row = await engineJob(); return row?.state === "failed" && row; }, "the killed tar to be refused", 30_000, pageNow);
  process.env.PATH = path;
  assert.equal(killed.message, "It stopped unexpectedly. Try again.");
  assert.ok(!(await status()).engines.find(item => item.id === "ollama")!.installed, "nothing of it counts as installed");
  await status({ op: "local-job", id: "engine:ollama", action: "discard" });
  // the downloaded program ends on the first probe: both jobs come back with a message, nothing stays silent
  ollamaProgram = "#!/bin/sh\nexit 1\n"; ollamaPack = packOllama();
  await status({ op: "local-download", repo: "library/tiny", quant: "9b", source: "ollama" });
  const failed = await until(async () => { const row = await job(); return row?.state === "failed" && row; }, "the model job to give up", 30_000, pageNow);
  assert.equal(failed.message, "Ollama is not installed yet. Install it, then resume.");
  const dead = await until(async () => { const row = await engineJob(); return row?.state === "failed" && row; }, "the engine job to give up", 30_000, pageNow);
  assert.equal(dead.message, "This Ollama release does not start on this computer.");
  await status({ op: "local-job", id: name, action: "discard" });
  await status({ op: "local-job", id: "engine:ollama", action: "discard" });
  // it passes the probe, yet the server it should keep running ends at once: the same, with a way to retry
  ollamaProgram = `#!${process.execPath}\nif (process.argv[2] === "--version") { console.log("ollama version is 0.99.0"); process.exit(); }\nprocess.exit(1);\n`; ollamaPack = packOllama();
  await status({ op: "local-download", repo: "library/tiny", quant: "9b", source: "ollama" });
  const stalled = await until(async () => { const row = await job(); return row?.state === "failed" && row; }, "the server that stops at once", 30_000, pageNow);
  assert.equal(stalled.message, "Ollama did not start. Install it again in Settings › Local models.");
  // and one more try with a sound install gets through
  await status({ op: "local-engine", engine: "ollama", action: "remove" });
  ollamaProgram = good; ollamaPack = packOllama();
  await status({ op: "local-job", id: name, action: "discard" });
  await status({ op: "local-download", repo: "library/tiny", quant: "9b", source: "ollama" });
  const back = await until(() => find(), "the model after the retry", 30_000, pageNow);
  assert.equal(back.engine, "ollama");
  assert.ok((await status()).engines.find(item => item.id === "ollama")!.installed, "the engine is there after one more try");
});
