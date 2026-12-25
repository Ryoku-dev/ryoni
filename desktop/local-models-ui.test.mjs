// Run with node --test local-models-ui.test.mjs in an isolated virtual display. LOCAL_SHOTS=<dir> also saves screenshots.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runFixture } from "./electron-fixture.mjs";

// A laptop with an 8 GB card. The sizes run through the same rules the engine uses, so the page and the engine cannot disagree.
const fixture = (start, first = {}) => `
  import { createRoot } from "react-dom/client";
  import { AppSettings } from "./src/components/app-settings";
  import { TooltipProvider } from "./src/ui/tooltip";
  import { fit, groupQuants, recommend } from "./src/harness/local-api";
  import "./src/styles.css";
  const GB = 1024 ** 3, first = ${JSON.stringify(first)};
  const machine = { cpu: "AMD Ryzen 9 7940HS w/ Radeon 780M Graphics", cuda: "13.5", reserve: GB / 2, ram: { total: 42 * GB, free: 30 * GB }, disk: { total: 237e9, free: 96e9 },
    gpus: [{ name: "GeForce RTX 4060 Laptop GPU", vendor: "nvidia", total: 8188 * 1024 ** 2, used: 700 * 1024 ** 2 }, { name: "Radeon 780M", vendor: "amd", total: 21 * GB, used: 0, shared: true }] };
  const shape = { arch: "qwen35", context: 262144, perToken: 34000 }, moeShape = { arch: "qwen4moe", context: 262144, perToken: 48000, moe: true };
  const model = (id, name, quant, size, more = {}) => ({ id, name, engine: "llama", repo: id.split(":")[0], quant, size, folder: "/home/me/models", shape, tools: true, thinking: "switch", vision: false, settings: {}, state: "ready",
    fit: fit(size, more.shape ?? shape, machine, { eyes: more.eyes }), ...more });
  const strata = { id: "strata/inkling-2-mini:SQ-10", name: "Inkling-2-Mini SQ-10", engine: "strata", size: 11.7e9, folder: "", tools: true, vision: true, settings: {}, state: "ready", fit: { place: "split", context: 32768, kv: "f16", need: 0, onGpu: 0 }, speed: { write: 18.2, at: 1 } };
  window.local = { machine, models: first.empty ? [] : [
      model("unsloth/Qwen3.5-9B-GGUF:Q4_K_M", "Qwen3.5 9B", "Q4_K_M", 5.7e9, { vision: true, eyes: 9e8, state: "loaded", speed: { write: 43.2, read: 866, at: 1 } }),
      model("unsloth/Qwen4-35B-A3B-GGUF:UD-IQ4_XS", "Qwen4 35B A3B", "UD-IQ4_XS", 17e9, { shape: moeShape }), strata,
      model("lmstudio/gemma-3-1b-it-GGUF:Q8_0", "gemma 3 1b it", "Q8_0", 1.07e9, { external: "LM Studio", tools: false }),
      { ...model("ollama/library/gpt-oss:20b", "gpt-oss:20b", "MXFP4", 14e9, { off: true }), engine: "ollama", repo: undefined },
      { id: "ollama/library/glm-5.3:cloud", name: "glm-5.3:cloud", engine: "ollama", size: 0, folder: "", tools: true, vision: false, cloud: true, settings: {}, state: "ready", fit: { place: "split", context: 202752, kv: "f16", need: 0, onGpu: 0 } },
    ],
    account: first.empty ? undefined : {},
    jobs: first.empty ? [] : [{ id: "unsloth/gemma-4-E2B-it-GGUF:Q8_0", kind: "model", engine: "llama", title: "gemma 4 E2B it Q8_0", state: "running", received: 1.9e9, size: 5e9, speed: 11e6 }],
    engines: [{ id: "llama", installed: !first.empty, version: first.empty ? undefined : "b13368", build: first.empty ? undefined : "vulkan", running: !first.empty, devices: first.empty ? [] : ["NVIDIA GeForce RTX 4060 Laptop GPU"],
        builds: [{ id: "cuda-13.5", name: "CUDA 13.5", about: "Made for NVIDIA cards", size: 671e6, recommended: true }, { id: "vulkan", name: "Vulkan", about: "For any graphics card, and a small download", size: 29e6 }, { id: "cpu", name: "Processor only", about: "No graphics card needed", size: 24e6 }] },
      { id: "strata", installed: !first.empty, version: first.empty ? undefined : "0.1.93", running: false },
      { id: "ollama", installed: !first.empty, version: first.empty ? undefined : "0.40.26", size: 1757318934, running: false }],
    settings: { folder: "/home/me/.local/share/ryoni-local/models", folders: ["/data/models"], reserve: GB / 2, idle: 10, loaded: 1, serve: false, hasToken: false }, pick: first.empty ? undefined : "unsloth/Qwen3.5-9B-GGUF:Q4_K_M" };
  const files = [["Q2_K", 3.8], ["Q3_K_M", 4.6], ["Q4_0", 5.4], ["Q4_K_M", 5.7], ["Q5_K_M", 6.6], ["Q6_K", 7.5], ["Q8_0", 9.5], ["BF16", 17.9]].map(([name, size]) => ({ path: "Qwen3.5-9B-" + name + ".gguf", size: size * 1e9 }));
  const hit = { repo: "unsloth/Qwen3.5-9B-GGUF", name: "Qwen3.5 9B", author: "unsloth", params: 8.95e9, context: 262144, downloads: 1250000, gated: false, tools: true, thinking: true, vision: true, moe: false, place: "gpu" };
  const quants = groupQuants(files).map(row => ({ ...row, fit: fit(row.size, shape, machine, { eyes: 9e8 }) })), best = recommend(quants);
  const pick = (more, name, size, why, s = shape) => ({ ...hit, ...more, quant: name, size, why, fit: fit(size, s, machine) });
  window.asked = [];
  window.opened = [];
  window.ryoni = { currentEnvironment: () => undefined, openDocumentLink: async url => { window.opened.push(url); return true; } };
  const call = async request => {
    if (request.op.startsWith("local") && request.op !== "local") window.asked.push(request);
    const local = window.local;
    if (request.op === "local-search" && request.source === "ollama") return { localHits: [{ repo: "library/qwen3.5", name: "qwen3.5", author: "", about: "Qwen 3.5 is a family of open-source multimodal models.", sizes: ["0.8b", "9b", "27b"], params: 9e9, place: "gpu", downloads: 31430047, gated: false, tools: true, thinking: true, vision: true, moe: false },
      { repo: "library/gpt-oss", name: "gpt-oss", author: "", about: "OpenAI’s open-weight models.", sizes: ["20b", "120b"], place: "split", downloads: 9e6, gated: false, tools: true, thinking: true, vision: false, moe: false, cloud: true }] };
    if (request.op === "local-repo" && request.source === "ollama") return { localRepo: { ...hit, repo: request.repo, name: "gpt-oss", quants: [["20b", 14e9], ["20b-q8_0", 22e9], ["120b", 65e9]].map(([name, size], index) => ({ name, size, bits: 0, files: [], recommended: !index || undefined, fit: fit(size, moeShape, machine, { kv: "f16" }) }))
      .concat({ name: "120b-cloud", size: 0, bits: 0, files: [], cloud: true, fit: { place: "split", context: 131072, kv: "f16", need: 0, onGpu: 0 } }) } };
    if (request.op === "local-ollama") local.account = request.action === "sign-in" ? { url: "https://ollama.com/connect?name=pc&key=abc" } : {};
    if (request.op === "local-model" && request.action !== "delete") { const row = local.models.find(item => item.id === request.id); row.off = request.action === "off" || undefined; row.state = request.action === "on" ? "loading" : "ready"; }
    if (request.op === "local-search") return { localHits: request.query === "zzz" ? [] : [hit, { ...hit, repo: "bartowski/Qwen_Qwen3.5-9B-GGUF", author: "bartowski", downloads: 64000 }, { ...hit, repo: "unsloth/Qwen3.5-397B-GGUF", name: "Qwen3.5 397B", params: 397e9, place: "none" }] };
    if (request.op === "local-repo") return { localRepo: { ...hit, license: "apache-2.0", quants: quants.map(row => ({ ...row, recommended: row === best || undefined })) } };
    if (request.op === "local-picks") return { localPicks: [pick({ repo: "unsloth/gemma-4-12b-it-GGUF", name: "gemma 4 12b it", params: 12e9 }, "Q3_K_M", 6.1e9, "The most able one your graphics card holds"),
      pick({}, "Q4_K_M", 5.7e9, "A second opinion, also all on the graphics card"), pick({ repo: "unsloth/Qwen4-35B-A3B-GGUF", name: "Qwen4 35B A3B", params: 35e9, moe: true }, "UD-IQ4_XS", 17e9, "Larger, and still quick when it shares with system memory", moeShape)] };
    if (request.op === "local-strata") return { local, strata: [["inkling-2-mini", "Inkling-2-Mini", "SQ-15", 15.5e9, "good"], ["inkling-2-mini", "Inkling-2-Mini", "SQ-10", 11.7e9, "good"], ["glimmer", "Muse Glimmer 1.5", "GSQ-RCO-IQ3_S", 17.1e9, "slow"], ["qwen", "Qwen3.8 235B", "IQ2_XS", 168e9, "disk"], ["deepseek41", "DeepSeek V4.1", "GSQ-RCO-IQ1_S", 224e9, "no"]]
      .map(([family, familyTitle, model, download, verdict]) => ({ family, familyTitle, model, about: "", download, verdict, words: verdict === "no" ? "needs 96 GB of memory" : "", images: true, installed: false, recommended: model === "SQ-15" })) };
    if (request.op === "local-model-set" && request.settings.extra?.includes("port")) return { localProblem: "Ryoni sets “port” itself. Remove that line." };
    if (request.op === "local-model-set") { const row = local.models.find(item => item.id === request.id); row.settings = request.settings; row.fit = fit(row.size, row.shape, machine, { ...request.settings, eyes: row.eyes }); }
    if (request.op === "local-test") local.models.find(item => item.id === request.id).test = { ok: true, text: "Hello! Your words stay on your own computer.", write: 41.9, read: 866, ms: 900 };
    if (request.op === "local-model" && request.action === "delete") local.models = local.models.filter(item => item.id !== request.id);
    if (request.op === "local-download") local.jobs = [...local.jobs, { id: (request.source ? "ollama/" : "") + request.repo + ":" + request.quant, kind: "model", engine: "llama", title: "Qwen3.5 9B " + request.quant, state: "running", received: 0, size: 5.7e9 }];
    if (request.op === "local-set") Object.assign(local.settings, request.patch, request.patch.pick === "" && { pick: undefined });
    if (request.op.startsWith("local")) { window.local = { ...local, models: [...local.models], endpoint: local.settings.serve ? { url: "http://127.0.0.1:7742/v1", key: "sk-ryoni-fixture" } : undefined }; return { local: window.local }; }
    if (request.op === "harnesses") return { defaultHarness: "ryoni", harnesses: [{ id: "ryoni", installed: true, enabled: true, connections: [], models: [] }] };
    return new Promise(() => {});
  };
  createRoot(document.getElementById("root")).render(<TooltipProvider delay={0}>
    <AppSettings workspace={{ preferences: {}, bots: [], theme: "dark", hiddenOmpProjects: [] }} call={call} close={() => {}} project="/tmp/ryoni-notes" initialSection="${start}" />
  </TooltipProvider>);
`;

const shots = process.env.LOCAL_SHOTS ? JSON.stringify(process.env.LOCAL_SHOTS) : "null";
const helpers = `
  const shot = async name => { if (!${shots}) return; await wait(250); require("node:fs").writeFileSync(require("node:path").join(${shots}, name + ".png"), (await web.capturePage()).toPNG()); };
  const press = label => web.executeJavaScript("(" + (async label => {
    for (let i = 0; i < 80; i++) {
      const found = [...document.querySelectorAll("button, [role=tab], summary")].find(el => (el.ariaLabel || el.textContent).trim().startsWith(label) && el.getClientRects().length && !el.disabled);
      if (found) { found.scrollIntoView({ block: "nearest" }); found.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 })); found.click(); return; }
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw Error("No button " + label);
  }) + ")(" + JSON.stringify(label) + ")");
  const text = selector => web.executeJavaScript("[...document.querySelectorAll(" + JSON.stringify(selector) + ")].map(el => el.innerText.replace(/\\\\s+/g, ' ').trim())");
  const type = (selector, value) => web.executeJavaScript("(" + ((selector, value) => { const el = document.querySelector(selector); el.focus();
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); }) + ")(" + JSON.stringify(selector) + "," + JSON.stringify(value) + ")");
  const asked = () => web.executeJavaScript("window.asked");
  const spills = () => read(() => { const page = document.querySelector(".settings-page-scroll"); return page.scrollWidth - page.clientWidth; });
`;

test("local models load, take settings, answer a test and are deleted from their own page", async t => {
  const result = await runFixture(t, { name: "local-models", fixture: fixture("local-models"), script: `${helpers}
    await wait(900);
    const rows = await text(".local-list[aria-label='Your models'] > li"), machine = await text(".local-machine > div"), jobs = await text(".local-list[aria-label=Downloads] small");
    await shot("models-light");
    await read(() => document.documentElement.classList.add("dark"));
    await shot("models-dark");
    const named = await text("[data-setting=local-pick]");
    await press("Model for Ryoni Local");
    await wait(200);
    await shot("pick-dark");
    const offered = await text("[role=option]");
    await web.executeJavaScript("[...document.querySelectorAll('[role=option]')].find(el => el.innerText.includes('A3B')).click()");
    await wait(200);
    const chosen = await text("[data-setting=local-pick]");
    await press("Test Qwen3.5 9B");
    await wait(200);
    const answer = await text(".local-answer");
    const switches = () => read(() => [...document.querySelectorAll("[aria-label='Your models'] [role=switch]")].map(el => [el.ariaLabel, el.getAttribute("aria-checked"), el.getAttribute("aria-busy")]));
    const first = await switches();
    await press("Use Qwen3.5 9B");
    await press("Use gpt-oss:20b");
    await wait(300);
    const turned = await switches(), after = await text(".local-list[aria-label='Your models'] > li");
    await shot("switched-dark");
    await press("Settings for Qwen3.5 9B");
    await wait(300);
    const before = await text(".local-verdict");
    await press("More settings");
    await type(".local-form textarea", "port = 1");
    await shot("settings-dark");
    await press("Save");
    await wait(200);
    const refused = await text(".local-form [role=alert]");
    await type(".local-form textarea", "threads = 6");
    await type(".local-form input[type=number]", "0.4");
    await press("Save");
    await wait(300);
    const closed = await read(() => !document.querySelector(".local-form"));
    await press("Delete gemma 3").catch(() => undefined);
    await press("Delete Qwen4 35B A3B");
    await wait(200);
    await press("Delete model");
    await wait(300);
    done({ named, offered, chosen, rows, machine, jobs, first, turned, after, testable: await read(() => !document.querySelector("[aria-label='Test Qwen3.5 9B']").disabled), answer, before, refused, closed, left: await text(".local-list[aria-label='Your models'] strong"), asked: await asked(), spills: await spills() });` });
  assert.equal(result.rows.length, 6);
  assert.match(result.named[0], /Ryoni Local uses .*Automatic: Qwen3\.5 9B/);
  assert.deepEqual(result.offered.map(row => row.replace(/^✓ ?/, "")), ["Automatic: Qwen3.5 9B", "Qwen3.5 9B Q4_K_M", "Qwen4 35B A3B UD-IQ4_XS", "Inkling-2-Mini SQ-10", "gemma 3 1b it Q8_0"], "nothing that is off or runs on someone else’s servers");
  assert.match(result.chosen[0], /Qwen4 35B A3B UD-IQ4_XS/);
  assert.deepEqual(result.asked.find(row => row.op === "local-set"), { op: "local-set", patch: { pick: "unsloth/Qwen4-35B-A3B-GGUF:UD-IQ4_XS" } });
  assert.match(result.rows[0], /Qwen3\.5 9B Q4_K_M · 5\.7 GB In memory · Runs on your graphics card · 32K conversation · 43 tokens a second/);
  assert.match(result.rows[1], /Shares with system memory, still quick/);
  assert.match(result.rows[3], /LM Studio.*cannot use tools/);
  assert.match(result.machine[0], /Graphics memory .* free of 8 GB GeForce RTX 4060/);
  assert.match(result.machine[1], /System memory .* of 42 GB/, "the chip in the processor is not counted as a card");
  assert.match(result.jobs[0], /1\.9 GB of 5 GB · 11 MB\/s · 5 min left/);
  assert.match(result.answer[0], /Writes 41\.9 tokens a second, reads 866/);
  assert.match(result.before[0], /Runs on your graphics card\. Needs [67]/);
  assert.match(result.refused[0], /sets “port” itself/);
  assert.equal(result.closed, true, "saving closes the dialog");
  const set = result.asked.filter(row => row.op === "local-model-set").at(-1);
  assert.deepEqual(set.settings, { temperature: 0.4, extra: "threads = 6" });
  assert.deepEqual(result.first.map(row => row[1]), ["true", "true", "true", "true", "false", "true"], "one switch on every model");
  assert.match(result.rows[4], /gpt-oss:20b .*Off · /);
  assert.match(result.rows[5], /Runs on Ollama’s servers .*Sign in to Ollama/);
  assert.deepEqual([result.turned[0], result.turned[4]], [["Use Qwen3.5 9B Q4_K_M", "false", null], ["Use gpt-oss:20b MXFP4", "true", "true"]], "a model that loads says so on its switch");
  assert.match(result.after[0], /5\.7 GB Off · /);
  assert.match(result.after[4], /Loading · /);
  assert.equal(result.testable, false, "a model that is off is not started by a test");
  assert.deepEqual(result.asked.filter(row => row.op === "local-model").slice(0, 2).map(row => [row.id, row.action]), [["unsloth/Qwen3.5-9B-GGUF:Q4_K_M", "off"], ["ollama/library/gpt-oss:20b", "on"]]);
  assert.ok(result.asked.every(row => !(row.action === "delete" && row.id.startsWith("lmstudio"))), "a file of another app has no delete button");
  assert.equal(result.left.length, 5);
  assert.equal(result.spills, 0);
});

test("finding a model shows what fits, suggests one size and downloads it", async t => {
  const result = await runFixture(t, { name: "local-find", fixture: fixture("local-models", { empty: true }), script: `${helpers}
    await wait(900);
    const picks = await text(".local-list[aria-label='Suggested for this computer'] > li");
    await shot("find-light");
    await type(".local-search input", "qwen3.5");
    await wait(700);
    const hits = await text(".local-hit > button");
    await press("Qwen3.5 9B unsloth");
    await wait(400);
    const sizes = await text(".local-sizes li"), best = await text(".local-sizes li:has(.local-best) strong");
    await shot("sizes-light");
    await read(() => document.documentElement.classList.add("dark"));
    await shot("sizes-dark");
    await press("All 8 sizes");
    const all = await read(() => document.querySelectorAll(".local-sizes li").length);
    await press("Download Qwen3.5 9B Q4_K_M");
    await wait(300);
    const busy = await text(".local-sizes li:has(.local-best) .local-actions");
    await type(".local-search input", "zzz");
    await wait(700);
    await read(() => { const { machine } = window.local; window.local = { ...window.local, machine: { ...machine, gpus: [{ ...machine.gpus[0], used: 3.2 * 1024 ** 3 }] } }; });
    await wait(1500);
    done({ picks, hits, sizes, best, all, busy, none: await text(".local-note"), asked: await asked(), spills: await spills() });` });
  assert.equal(result.picks.length, 3, "an empty page opens on the suggestions");
  assert.match(result.hits[2], /Probably too big/);
  assert.equal(result.sizes.length, 5, "the sizes around the suggested one");
  assert.match(result.best[0], /^Q4_K_M/);
  assert.equal(result.all, 8);
  assert.match(result.busy[0], /Downloading/);
  assert.ok(result.none.some(line => /Other apps hold 3\.2 GB of your graphics memory now/.test(line)), "why less is suggested than the card could take");
  assert.ok(result.none.some(line => /No GGUF model matches “zzz”/.test(line)));
  assert.deepEqual(result.asked.find(row => row.op === "local-download"), { op: "local-download", repo: "unsloth/Qwen3.5-9B-GGUF", quant: "Q4_K_M" });
  assert.equal(result.spills, 0);
});

test("Ollama’s library and account sit beside the others", async t => {
  const result = await runFixture(t, { name: "local-ollama", fixture: fixture("local-models"), script: `${helpers}
    await wait(900);
    await press("Find models");
    await press("Ollama");
    await wait(600);
    const popular = await text(".local-list[aria-label='Popular on Ollama'] > li");
    await press("gpt-oss");
    await wait(400);
    const sizes = await text(".local-sizes li");
    await shot("ollama-light");
    await press("Add gpt-oss 120b-cloud");
    await press("All 4 sizes");
    const all = await read(() => document.querySelectorAll(".local-sizes li").length);
    await press("Engine and settings");
    await wait(300);
    const engines = await text("[aria-label=Engines] li strong"), account = () => text("[aria-label='Ollama account'] .local-row"), out = await account();
    await press("Sign in to Ollama");
    await wait(300);
    const pending = await account();
    await shot("ollama-account-light");
    await read(() => { window.local = { ...window.local, account: { name: "someone", plan: "pro" } }; });
    await wait(1500);
    const signedIn = await account();
    await press("Sign out");
    await wait(300);
    done({ popular, sizes, all, engines, out, pending, signedIn, after: await account(), opened: await read(() => window.opened), asked: await asked(), spills: await spills() });` });
  assert.match(result.popular[0], /^qwen3\.5 Qwen 3\.5 is a family .* 0\.8b, 9b, 27b · tools · thinks · pictures · 31(\.4)?M downloads · Fits your graphics card$/);
  assert.match(result.popular[1], /available on Ollama’s servers/);
  assert.deepEqual(result.sizes.map(row => row.split(" ")[0]), ["20bBest", "120b", "120b-cloud"], "plain sizes first, variants behind a button");
  assert.match(result.sizes[2], /Runs on Ollama’s servers, with an Ollama account · 128K conversation Add$/);
  assert.equal(result.all, 4);
  assert.deepEqual(result.asked.find(row => row.op === "local-download"), { op: "local-download", repo: "library/gpt-oss", quant: "120b-cloud", source: "ollama" });
  assert.deepEqual(result.engines.map(row => row.split(" ")[0]), ["llama.cpp", "Ollama", "Strata"]);
  assert.match(result.out[0], /Not signed in/);
  assert.match(result.pending[0], /Approve this computer on ollama\.com .* Cancel Open the page again/);
  assert.deepEqual(result.opened, ["https://ollama.com/connect?name=pc&key=abc"]);
  assert.match(result.signedIn[0], /^someone pro .* Sign out$/);
  assert.match(result.after[0], /Not signed in/);
  assert.equal(result.spills, 0);
});

test("Strata’s list, the engines and the server form live on the same page", async t => {
  const result = await runFixture(t, { name: "local-engine", width: 620, fixture: fixture("local-models#local-idle"), script: `${helpers}
    await wait(900);
    const engines = await text("[aria-label=Engines] li"), narrow = await spills();
    await shot("engine-narrow-light");
    await press("Keep llama.cpp running");
    await wait(200);
    const endpoint = await text(".local-endpoint code");
    const form = await read(() => !!document.querySelector(".local-server [name=baseUrl]"));
    win.setSize(1200, 900);
    await wait(300);
    await shot("engine-light");
    await press("Find models");
    await press("Strata’s list");
    await wait(400);
    const families = await text("[aria-label='Strata models'] > li > button");
    await press("Inkling-2-Mini");
    await wait(200);
    await shot("strata-light");
    await press("Download Inkling-2-Mini SQ-15");
    await wait(100);
    done({ engines, narrow, endpoint, form, families, buttons: await text("[aria-label='Strata models'] .local-sizes .local-actions"), asked: await asked() });` });
  assert.match(result.engines[0], /llama\.cpp b13368 · Vulkan .*Running/);
  assert.match(result.engines[1], /Ollama 0\.40\.26/);
  assert.match(result.engines[2], /Strata 0\.1\.93/);
  assert.equal(result.narrow, 0, "nothing spills sideways in a narrow window");
  assert.deepEqual(result.endpoint, ["http://127.0.0.1:7742/v1", "sk-ryoni-••••••••"], "the key is hidden until asked for");
  assert.equal(result.form, true);
  assert.match(result.families[0], /Inkling-2-Mini from 11\.7 GB Fits this computer/);
  assert.match(result.families.at(-1), /DeepSeek V4\.1/, "what cannot run comes last");
  assert.deepEqual(result.buttons, ["On this computer", "Download"]);
  assert.deepEqual(result.asked.find(row => row.op === "local-strata-get"), { op: "local-strata-get", family: "inkling-2-mini", model: "SQ-15" });
});
