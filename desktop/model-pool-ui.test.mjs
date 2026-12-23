// Run with node --test model-pool-ui.test.mjs in an isolated virtual display. POOL_SHOTS=<dir> also saves screenshots.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runFixture } from "./electron-fixture.mjs";

// Five providers (Models; Usage shows the same flow); the page's 2.5 s poll serves a second request once the script sets window.poolStep.
const page = section => `
  import { createRoot } from "react-dom/client";
  import { AppSettings } from "./src/components/app-settings";
  import { TooltipProvider } from "./src/ui/tooltip";
  import "./src/styles.css";
  const today = { requests: 40, input: 0, output: 0, failures: 0, served: 38 };
  const member = (id, name, state, latency) => ({ id, name, tier: "free", on: true, direct: false, gateway: true, keyed: true, models: [], available: [],
    state, latency, today, until: state === "cooling" ? Date.now() + 90_000 : undefined });
  const members = [member("cerebras", "Cerebras", "ready", 182), member("groq", "Groq", "ready", 241), member("gemini", "Google AI Studio", "ready", 512),
    member("openrouter-free", "OpenRouter free", "cooling"), member("kilo", "Kilo Gateway", "ready", 690)];
  const ok = (provider, ms) => ({ provider, model: "m", status: 200, ms });
  const first = { id: "a", at: Date.now() - 60_000, model: "auto", ms: 200, ok: true, provider: "cerebras", input: 900, output: 300, attempts: [ok("cerebras", 182)] };
  const second = { id: "b", at: Date.now(), model: "free", ms: 420, ok: true, provider: "groq", input: 1200, output: 400,
    attempts: [{ provider: "cerebras", model: "m", status: 429, ms: 90 }, ok("groq", 241)] };
  const pool = () => ({ running: true, order: members.map(item => item.id), members, log: window.poolStep ? [second, first] : [first],
    totals: { requests: 128, rescued: 9, input: 410_000, output: 96_000, since: 0 } });
  const call = async request => request.op === "pool" ? { pool: pool() } : new Promise(() => {});
  createRoot(document.getElementById("root")).render(<TooltipProvider delay={0}>
    <AppSettings workspace={{ preferences: {}, bots: [], theme: "dark", hiddenOmpProjects: [] }}
      call={call} close={() => {}} project="/tmp/ryoni-notes" initialSection="${section}" />
  </TooltipProvider>);
`;
const fixture = page("models");

// Runs in the page: what the flow shows, and which of its animations are still running.
const look = `() => {
  const flow = document.querySelector(".pool-flow");
  if (!flow) return { flow: false };
  const paths = [...flow.querySelectorAll(".pool-flow-wires path")];
  const served = flow.querySelector("path[data-state=served]");
  const running = document.getAnimations().filter(item => flow.contains(item.effect?.target) && item.playState === "running").length;
  const svg = flow.querySelector(".pool-flow-wires");
  // each target node's middle sits on the end of its wire
  const offsets = paths.map(path => {
    const index = Number(path.style.getPropertyValue("--hop"));
    const end = path.getPointAtLength(path.getTotalLength()), matrix = path.getScreenCTM();
    const y = end.x * matrix.b + end.y * matrix.d + matrix.f;
    const box = flow.querySelectorAll(".pool-flow-targets .pool-node")[index].getBoundingClientRect();
    return Math.round(Math.abs(box.top + box.height / 2 - y));
  });
  const source = flow.querySelector(".pool-flow-source").getBoundingClientRect(), wires = svg.getBoundingClientRect();
  const targets = flow.querySelector(".pool-flow-targets").getBoundingClientRect(), outer = flow.getBoundingClientRect();
  return { flow: true, visible: flow.getClientRects().length > 0 && !flow.closest("details:not([open])"), paths: paths.length,
    served: served?.getAttribute("data-provider"), running, offsets: Math.max(...offsets),
    overlap: source.right > wires.left + 1 || wires.right > targets.left + 1 || targets.right > outer.right + 1,
    source: flow.querySelector(".pool-flow-source").textContent, last: paths.at(-1)?.getAttribute("data-state") };
}`;

const shots = process.env.POOL_SHOTS ? JSON.stringify(process.env.POOL_SHOTS) : "null";
const shoot = `async name => { if (!${shots}) return; const image = await web.capturePage();
  require("node:fs").writeFileSync(require("node:path").join(${shots}, name + ".png"), image.toPNG()); }`;

test("Models shows the provider flow without a click, and draws the served wire once per new request", async t => {
  const result = await runFixture(t, { name: "pool-flow", fixture, script: `
    const shot = ${shoot};
    const look = () => read(${look});
    await wait(900);
    const rest = await look();
    await read(() => { document.documentElement.classList.add("dark"); document.querySelector(".pool-flow").scrollIntoView({ block: "center" }); });
    await wait(200);
    await shot("dark-1200-rest");
    await read(() => { window.poolStep = 1; });
    // catch the frame the new request lands, while its wire is still drawing
    const drawing = await read(() => new Promise(resolve => { const end = Date.now() + 6000; const tick = () => {
      if (Date.now() > end) return resolve(null);
      const served = document.querySelector(".pool-flow path[data-state=served]");
      if (served?.getAttribute("data-provider") === "groq") resolve(document.getAnimations().filter(item =>
        document.querySelector(".pool-flow").contains(item.effect?.target) && item.playState === "running").map(item => item.animationName));
      else requestAnimationFrame(tick); }; tick(); }));
    await read(() => document.getAnimations().forEach(item => { item.pause(); item.currentTime = 300; }));
    await wait(150);
    await shot("dark-1200-mid-animation");
    await read(() => document.getAnimations().forEach(item => item.play()));
    await wait(1400);
    const after = await look();
    await shot("dark-1200-after-pulse");
    await read(() => document.documentElement.classList.remove("dark"));
    await wait(200);
    await shot("light-1200-rest");
    done({ rest, drawing, after });` });
  assert.equal(result.rest.flow, true, "the flow is on the Models page");
  assert.equal(result.rest.visible, true, "the flow is in view, not inside a closed disclosure");
  assert.equal(result.rest.paths, 5, "one wire per provider");
  assert.equal(result.rest.served, "cerebras", "the newest request's provider is marked at rest");
  assert.equal(result.rest.running, 0, "nothing moves when the page opens");
  assert.equal(result.rest.offsets <= 1, true, `nodes sit on their wires (off by ${result.rest.offsets}px)`);
  assert.equal(result.rest.overlap, false);
  assert.match(result.rest.source, /Ryoni/);
  assert.equal(result.rest.last, "served", "the served wire is painted over the others");
  assert.ok(result.drawing?.includes("pool-draw"), `the served wire draws itself (${result.drawing})`);
  assert.ok(result.drawing?.includes("pool-flash"), "the skipped provider flashes");
  assert.equal(result.after.served, "groq");
  assert.equal(result.after.running, 0, "at rest again after the pulse");
});

// Ryoku's own switch and the system setting each turn the draw off.
for (const [how, setup] of [["Ryoku's setting", `await read(() => document.documentElement.setAttribute("data-ryoku-reduced-motion", ""));`],
  ["the system setting", `web.debugger.attach();
    await web.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    if (!await read(() => matchMedia("(prefers-reduced-motion: reduce)").matches)) throw new Error("reduced motion not emulated");`]])
test(`reduced motion from ${how} shows the served wire with no animation`, async t => {
  const result = await runFixture(t, { name: "pool-flow-still", fixture, script: `
    await wait(900);
    ${setup}
    await read(() => { window.poolStep = 1; });
    const still = await read(() => new Promise(resolve => { const end = Date.now() + 6000; const tick = () => {
      if (Date.now() > end) return resolve(null);
      const served = document.querySelector(".pool-flow path[data-state=served]");
      if (served?.getAttribute("data-provider") === "groq") resolve(document.getAnimations().filter(item =>
        document.querySelector(".pool-flow").contains(item.effect?.target)).length);
      else requestAnimationFrame(tick); }; tick(); }));
    done({ still });` });
  assert.equal(result.still, 0);
});

test("at 760px the flow fits beside its nodes without overlap", async t => {
  const result = await runFixture(t, { name: "pool-flow-narrow", width: 760, fixture, script: `
    await wait(900);
    await read(() => { window.poolStep = 1; document.documentElement.classList.add("dark"); });
    await wait(3800);
    const narrow = await read(${look});
    await read(() => document.querySelector(".pool-flow").scrollIntoView({ block: "center" }));
    await wait(200);
    await (${shoot})("dark-760");
    done({ narrow, wide: await read(() => document.querySelector(".settings-page-scroll").scrollWidth <= document.querySelector(".settings-page-scroll").clientWidth) });` });
  assert.equal(result.narrow.visible, true);
  assert.equal(result.narrow.overlap, false);
  assert.equal(result.narrow.offsets <= 1, true, `nodes sit on their wires (off by ${result.narrow.offsets}px)`);
  assert.equal(result.wide, true, "no sideways scroll");
});

test("Usage shows the same flow above the allowances and plays a new request once", async t => {
  const result = await runFixture(t, { name: "pool-flow-usage", fixture: page("usage"), script: `
    await wait(900);
    const rest = await read(${look});
    const first = await read(() => document.querySelector(".pool-flow-panel").compareDocumentPosition(document.querySelector("[data-setting=usage-allowance], .usage-none, .settings-subtitle:nth-of-type(2)")) & Node.DOCUMENT_POSITION_FOLLOWING);
    await read(() => { window.poolStep = 1; document.documentElement.classList.add("dark"); });
    await wait(3800);
    const after = await read(${look});
    await read(() => document.querySelector(".pool-flow").scrollIntoView({ block: "center" }));
    await wait(200);
    await (${shoot})("dark-1200-usage");
    done({ rest, first, after });` });
  assert.equal(result.rest.visible, true, "the flow is on the Usage page");
  assert.equal(result.rest.paths, 5);
  assert.equal(result.rest.running, 0, "nothing moves when the page opens");
  assert.ok(result.first, "the flow comes before the allowances");
  assert.equal(result.after.served, "groq", "a new request reaches the Usage page too");
  assert.equal(result.after.running, 0);
});
