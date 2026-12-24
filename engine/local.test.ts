// Local models against a fake Hugging Face, GitHub, llama-server and strata: nothing here leaves this computer or needs a graphics card.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, test } from "node:test";
import { fit, groupQuants, recommend, type LocalMachine, type LocalRequest, type ModelShape } from "../desktop/src/harness/local-api";

const GB = 1024 ** 3, home = process.env.RYONI_ENGINE_HOME!, local = join(home, "local");
assert.ok(home, "run through test-home.sh");
const until = async <T>(check: () => T | Promise<T>, what: string, ms = 20_000): Promise<NonNullable<T>> => {
  for (const end = Date.now() + ms; Date.now() < end;) { const value = await check(); if (value) return value as NonNullable<T>; await new Promise(resolve => setTimeout(resolve, 40)); }
  throw new Error(`Timed out: ${what}`);
};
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
const { createServer } = require("node:http"), { readFileSync } = require("node:fs"), args = process.argv.slice(2), value = name => args[args.indexOf(name) + 1];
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
  if (path === "/models") return json({ data: ids().map(id => ({ id, status: { value: state[id] ?? "unloaded" } })) });
  if (body.model && !ids().includes(body.model)) return json({ error: { message: "File Not Found" } }, 404);
  if (path === "/models/load") { state[body.model] = "loading"; setTimeout(() => state[body.model] = "loaded", 100); return json({ success: true }); }
  if (path === "/models/unload") { delete state[body.model]; return json({ success: true }); }
  if (state[body.model] !== "loaded") return json({ error: { message: "not loaded" } }, 400);
  if (!body.stream) return json({ choices: [{ message: { content: "Hello from here." } }], timings: { predicted_per_second: 40, prompt_per_second: 900, prompt_n: 500 } });
  response.writeHead(200, { "content-type": "text/event-stream" });
  const say = "at home, thinking " + body.chat_template_kwargs?.enable_thinking;
  response.end("data: " + JSON.stringify({ choices: [{ delta: { role: "assistant", content: say } }] }) + "\\n\\ndata: " + JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 9, completion_tokens: 3 } }) + "\\n\\ndata: [DONE]\\n\\n");
}).listen(Number(value("--port")), value("--host"));
`;
// Strata's command line as Ryoni uses it; its catalogue script is answered by the same program
const strataProgram = `#!${process.execPath}
const { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require("node:fs"), { spawn } = require("node:child_process"), { createServer } = require("node:http");
const args = process.argv.slice(2), value = name => args[args.indexOf(name) + 1], note = ${JSON.stringify(join(home, "strata-notes"))}, pid = note + ".pid";
const row = (model, more) => ({ family: "inkling", family_title: "Inkling", model, about: "", download_gb: 11.7, verdict: "ok", words: "", images: true, ...more });
appendFileSync(note, args.join(" ").slice(0, 300).replace(/\\n/g, " ") + "\\n");
if (args[0] === "-c") console.log(JSON.stringify([row("S", { recommended: true }), row("L", { verdict: "no", words: "needs 96 GB" }), row("M", { verdict: "disk", mem_verdict: "slower", words: "disk full" }), row("X", { offered: false })]));
else if (args[0] === "serve") createServer(async (request, response) => {
  let text = ""; for await (const chunk of request) text += chunk;
  response.end(text ? "data: " + JSON.stringify({ choices: [{ delta: { role: "assistant", content: "strata " + JSON.parse(text).reasoning_effort } }] }) + "\\n\\ndata: " + JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }) + "\\n\\ndata: [DONE]\\n\\n" : "{}");
}).listen(Number(args[1]), "127.0.0.1");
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
function pack(name: string, entries: Record<string, string>) {
  const root = join(home, "pack", name);
  for (const [path, text] of Object.entries(entries)) { mkdirSync(join(root, "top", path, ".."), { recursive: true }); writeFileSync(join(root, "top", path), text, { mode: 0o755 }); }
  execFileSync("tar", ["-czf", join(root, "out.tgz"), "-C", root, "top"]);
  return readFileSync(join(root, "out.tgz"));
}
const llamaPack = pack("llama", { "llama-server": llamaServer }), strataPack = pack("strata", { "bin/strata": strataProgram, "python/bin/python3": strataProgram });
const cpu = process.arch === "arm64" ? "arm64" : "x64", assetNames = [`llama-b1234-bin-ubuntu-${cpu}.tar.gz`, `llama-b1234-bin-ubuntu-vulkan-${cpu}.tar.gz`];
const github: string = await serve((request, response) => {
  if (request.url === "/latest/download/nightly-tag.txt") return void response.end("b1234\n");
  if (request.url === "/tags/b1234") return void response.end(JSON.stringify({ assets: assetNames.map(name => ({ name, size: llamaPack.length, digest: `sha256:${sha(llamaPack)}`, browser_download_url: `${github}/file/${name}` })) }));
  if (request.url === "/install-manifest.txt") return void response.end(`${["x86_64", "aarch64"].map(name => `linux-${name} 0.1.99 strata.tar.gz ${sha(strataPack)} ${strataPack.length}`).join("\n")}\n`);
  const data = request.url!.startsWith("/file/") ? llamaPack : request.url === "/strata.tar.gz" ? strataPack : undefined;
  if (!data) return void response.writeHead(404).end();
  response.writeHead(request.method === "HEAD" ? 200 : 206, { "content-length": data.length }).end(request.method === "HEAD" ? undefined : data);
});
Object.assign(process.env, { HOME: home, RYONI_HUB_URL: hub, RYONI_LLAMA_URL: github, RYONI_LLAMA_API: `${github}/tags`, RYONI_STRATA_URL: github });
for (const name of ["RYONI_LOCAL_PORT", "RYONI_STRATA_PORT"]) { const probe = createServer(); await new Promise<void>(resolve => probe.listen(0, "127.0.0.1", resolve)); process.env[name] = String((probe.address() as AddressInfo).port); await new Promise(resolve => probe.close(resolve)); }

const { localRequest, stopLocal, useModel } = await import("./src/local/local"), { config } = await import("./src/local/store");
const { selectedModel, providerRevision, probe } = await import("./src/harness/ryoni/providers");
after(async () => { await stopLocal(); rmSync(join(home, "pack"), { recursive: true, force: true }); });
const status = async (request: LocalRequest = { op: "local" }) => (await localRequest(request)).local!;
const answer = async (id: string, reasoning?: "medium") => {
  const heard: string[] = [], { modelRuntime, model } = await selectedModel({ provider: "this-computer", id }, undefined, text => { if (text) heard.push(text); });
  let text = "";
  for await (const event of modelRuntime.streamSimple(model, { messages: [{ role: "user", content: "Hello.", timestamp: 0 }] }, { maxRetries: 0, reasoning })) {
    if (event.type === "error") throw new Error(event.error.errorMessage);
    if (event.type === "text_delta") text += event.delta;
  }
  return { text, heard };
};
const id = `${repo}:UD-Q4_K_XL`;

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

test("chats load the model themselves and hear its settings change", async () => {
  const seen = await probe();
  assert.ok(seen.connections?.includes("this-computer"));
  assert.deepEqual(await answer(id), { text: "at home, thinking false", heard: ["Loading Tiny 9B"] });
  assert.deepEqual(await answer(id, "medium"), { text: "at home, thinking true", heard: [] });
  assert.equal((await status()).models[0].state, "loaded");

  const mine = providerRevision("this-computer"), others = providerRevision("ember");
  const set = await status({ op: "local-model-set", id, settings: { context: 8192 } });
  assert.equal(set.models[0].fit.context, 8192);
  assert.ok(providerRevision("this-computer") > mine, "an open chat on this model starts again with them");
  assert.equal(providerRevision("ember"), others, "no other chat is disturbed");
  await assert.rejects(localRequest({ op: "local-model-set", id, settings: { extra: "port = 1" } }), /Ryoni sets “port” itself/);

  await status({ op: "local-test", id });
  const tested = await until(async () => { const row = (await status()).models[0]; return typeof row.test === "object" && row; }, "the test");
  assert.deepEqual([(tested.test as { ok: boolean }).ok, tested.speed?.write, tested.speed?.read], [true, 40, 900]);
  const used = await useModel(id);
  await assert.rejects(localRequest({ op: "local-model", id, action: "delete" }), /answering now/);
  await assert.rejects(localRequest({ op: "local-engine", engine: "llama", action: "remove" }), /answering/);
  used.done();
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
