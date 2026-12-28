import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall, getCurrentTools } from "@earendil-works/pi-ai";
import { Agent } from "@earendil-works/pi-agent-core";
import { addUsage, brief, computerBusy, computerChoice, computerChoices, computerControl, computerSettings, computerSettled, computerStatus, computerTask, freshModels, keepNewestImages, resetComputer, saveComputerModel, savedComputerModel, saveRenamedComputerModel, saveVision, taskTitle, visionState, watchComputer, type ComputerHands } from "./src/computer";
import { OmpError } from "./src/harness/omp/client";
import { agentDir, changeProvider, connectedProviders, emberTurnedOff, selectedModel } from "./src/harness/ryoni/providers";
import { logDirect, setPaid } from "./src/harness/ryoni/pool";
import { readyModels } from "./src/harness/registry";
import { freeEmptyNote, paidEmptyNote } from "../desktop/src/harness/pool-api";
import { closeHands, visionHands } from "./src/vision/hands";
import { history, removeHistory } from "./src/vision/history";
import { forget, memories } from "./src/vision/memory";
import { addNote, removeNote } from "./src/vision/notes";
import { saveVisionSettings, visionSettings } from "./src/vision/settings";
import { save as saveLocal } from "./src/local/store";
import { ownersOwn, ryokuStamp, withoutLookups } from "./src/integrations/ryoku/computer";
import { leftToOwner } from "./src/integrations/ryoku/ryoku-agent";
import { actingAddress, cardNumber, chord, emptyPrompt, lastLine, onlyReads, pressLevel, pressedOrNot, riskWord, risk, yesOrNo } from "./src/computer-safety";
import { stepLabel, controlLines, findControl, HandsHeld, looping, lookText, markLine, NeedsMouse, parseStep, writtenCall, type Control, type Look, type Step } from "./src/computer-steps";

// what one task leaves behind must not reach the next test's prompt
saveVisionSettings({ remember: false, agreed: ["anthropic", "openai"] });
const image = { type: "image", data: "AAAA", mimeType: "image/png" };
const pills: any[] = [];

const button = (ref: string, name: string, y = 100): Control => ({ ref, role: "button", name, box: [80, y, 100, 30] });
const screen = (controls: Control[], more: Partial<Look> = {}): Look => ({
  windows: [{ id: "a1", app: "org.test.app", title: "Test", focused: true }], window: "a1", controls, width: 1280, height: 720, ...more });

// hands on a pretend desktop: `on` steps in when a kind of step runs, `screens` are read in turn, the last one again
function fakeHands(ran: string[], on: Partial<Record<Step["do"], (step: any) => Promise<void> | void>> = {}, screens: Look[] = [screen([button("e1", "Open"), { ref: "e2", role: "entry", name: "Name", box: [80, 200, 200, 30] }])]): ComputerHands {
  let read = 0;
  return {
    guide: async () => "Test desktop guide",
    look: async () => structuredClone(screens[Math.min(read++, screens.length - 1)]),
    act: async step => {
      await on[step.do]?.(step);
      ran.push(`${step.do} ${JSON.stringify("target" in step ? step.target : "text" in step ? step.text : "keys" in step ? step.keys : "")}`);
      return "ok";
    },
    tools: async () => [],
    status: async ({ pill, title, detail, say }) => { pills.push({ state: pill, title, detail, say }); },
  };
}
const act = (lines: string, id?: string) => fauxToolCall("act", { lines }, id ? { id } : undefined);
const done = (summary: string) => fauxAssistantMessage([fauxToolCall("done", { summary })], { stopReason: "toolUse" });
const turn = (...content: any[]) => fauxAssistantMessage(content, { stopReason: "toolUse" });

function setup(responses: any[]) {
  resetComputer();
  pills.length = 0;
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses);
  return { models: models as any, model: faux.getModel(), Agent, usageLog: false, hold: 5 };
}

const said = (context: any) => JSON.stringify(context.messages);

test("a computer task sees the screen first, acts, sees the result and finishes", async () => {
  const ran: string[] = [], prompts: string[] = [];
  const options = setup([
    (context: any) => { prompts.push(said(context)); return turn(fauxToolCall("plan", { steps: [{ text: "Play Track 47" }] }), act("click e4\nset e2 Ines \\\\ Co")); },
    (context: any) => { prompts.push(said(context)); return turn(fauxToolCall("plan", { steps: [{ text: "Play Track 47", done: true }] }), fauxToolCall("done", { summary: "Track 47 is playing." })); },
  ]);
  const track = (name: string): Control => ({ ref: "e3", role: "label", name, box: [10, 104, 60, 20] });
  const field: Control = { ref: "e2", role: "entry", name: "Name", box: [80, 200, 200, 30] };
  const hands = fakeHands(ran, {}, [screen([track("Track 47"), button("e4", "Play"), field]), screen([track("Playing Track 47"), button("e4", "Play"), field])]);
  const result = await computerTask("Play Track 47", { ...options, hands });
  assert.equal(result.state, "done");
  assert.equal(result.reply, "Track 47 is playing.");
  assert.deepEqual(ran, ['click {"ref":"e4"}', 'set {"ref":"e2"}']);
  assert.equal(result.usage.turns, 2);
  assert.match(prompts[0], /Play Track 47\\n\\nThe screen now:.*Test desktop guide|Test desktop guide.*The screen now:/s);
  assert.match(prompts[0], /e3 .{0,4}Track 47.{0,4} @40,114 \| e4 button/, "what is on one row reads as one line");
  assert.match(prompts[1], /2 steps ran\..*Playing Track 47/s);
  assert.ok(pills.some(pill => pill.state === "working" && pill.title === "Play Track 47" && pill.detail === "Clicking “Play”"));
  assert.deepEqual(result.trail, ["Clicking “Play”", "Filling in “Name”"]);
  assert.deepEqual(pills.at(-1), { state: "done", title: "Play Track 47", detail: "", say: "Track 47 is playing." });
});

test("cancelling during desktop tool discovery never sends the goal to the model", async () => {
  let sent = false;
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  let ready!: () => void;
  const started = new Promise<void>(resolve => { ready = resolve; });
  const hands = { ...fakeHands([]), tools: async () => { ready(); await waiting; return []; } };
  const options = setup([() => { sent = true; return fauxAssistantMessage([fauxText("Too late.")]); }]);
  await computerTask("Read the form", { ...options, hands, wait: 0 });
  await started;
  computerControl("cancel");
  release();
  await computerSettled();
  assert.equal(computerStatus()?.state, "cancelled");
  assert.equal(sent, false);
});

test("a plain answer without done still ends the task", async () => {
  let prompt = "";
  const options = setup([fauxAssistantMessage([fauxText("It is **4 pm**, see [the clock](https://time.is).")]),
    (context: any) => { prompt = said(context); return fauxAssistantMessage([fauxText("Yes.")]); }]);
  const result = await computerTask("What time is it?", { ...options, hands: fakeHands([]) });
  assert.equal(result.state, "done");
  assert.equal(result.reply, "It is 4 pm, see the clock.");
  // a follow-up right after knows what "that" was
  await computerTask("is that right?", { ...options, hands: fakeHands([]) });
  assert.match(prompt, /is that right\?\\n\\nEarlier tasks.*What time is it\? -> done: It is 4 pm.*The screen now/);
});

test("the owner's words reach a running task without starting over", async () => {
  let release!: () => void;
  const clicking = new Promise<void>(resolve => { release = resolve; });
  let heard = false;
  const options = setup([
    turn(act("click e1")),
    (context: any) => {
      heard = said(context).includes("The owner says: make it blue");
      return fauxAssistantMessage([fauxToolCall("done", { summary: "Made it blue." })], { stopReason: "toolUse" });
    },
  ]);
  const started = computerTask("Draw a box", { ...options, hands: fakeHands([], { click: () => clicking }), wait: 0 });
  assert.equal((await started).state, "working");
  const { id } = await started;
  await assert.rejects(computerTask("wrong window", { ...options, wait: 0, expected: null }), /changed/);
  assert.throws(() => computerControl("cancel", { expected: { id: "old", state: "working" } }), /changed/);
  assert.equal(computerStatus()?.state, "working");
  const steered = await computerTask("make it blue", { ...options, wait: 0, expected: { id: id!, state: "working" } });
  assert.equal(steered.steered, true);
  release();
  await computerSettled();
  assert.equal(heard, true);
  assert.equal(computerStatus()?.reply, "Made it blue.");
});

test("an update waits for a desktop action and a saved pause, then can hand off the engine", async () => {
  const options = setup([
    turn(act("click e1")),
    fauxAssistantMessage([fauxToolCall("done", { summary: "Finished." })], { stopReason: "toolUse" }),
  ]);
  let release!: () => void, started!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const clicking = new Promise<void>(resolve => { started = resolve; });
  const hands = fakeHands([], { click: () => { started(); return wait; } });
  await computerTask("Open the menu", { ...options, hands, wait: 0 });
  await clicking;
  try {
    assert.equal(await computerBusy(), true);
    computerControl("pause");
    assert.equal(await computerBusy(), true, "the click has yet to return");
  } finally { release(); }
  for (let i = 0; i < 100 && await computerBusy(); i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(await computerBusy(), false);
  const saved = JSON.parse(readFileSync(join(process.env.RYONI_ENGINE_HOME!, "computer-task.json"), "utf8"));
  assert.equal(saved.task.state, "paused");
  let lifted = 0;
  computerControl("resume", { ...options, hands: { ...hands, resume: () => { lifted++; } } });
  assert.equal(lifted, 1, "a stop on the mouse is lifted from Ryoni's own Resume as well");
  await computerSettled();
  assert.equal(computerStatus()?.state, "done");
  assert.equal(await computerBusy(), false);
});

test("a pause that could not be saved still blocks an engine update", async () => {
  const options = setup([fauxAssistantMessage([fauxToolCall("ask", { question: "Which file?" })], { stopReason: "toolUse" })]);
  const temp = join(process.env.RYONI_ENGINE_HOME!, `computer-task.json.${process.pid}.tmp`);
  mkdirSync(temp);
  try {
    const paused = await computerTask("Open the file", { ...options, hands: fakeHands([]), wait: 2000 });
    assert.equal(paused.state, "paused");
    assert.equal(await computerBusy(), true);
  } finally {
    rmdirSync(temp);
    computerControl("cancel");
    await computerSettled();
  }
  assert.equal(await computerBusy(), false);
});

test("a paused task resumes from its plan and notes in a fresh context", async () => {
  let prompt = "";
  const options = setup([
    fauxAssistantMessage([fauxToolCall("plan", { steps: [{ text: "Find the video", done: true }, { text: "Fill the sheet" }] }),
      fauxToolCall("note", { text: "best video: Tiny City, 41k views" }), act("click e1")], { stopReason: "toolUse" }),
    (context: any) => {
      prompt = said(context);
      return fauxAssistantMessage([fauxToolCall("plan", { steps: [{ text: "Find the video", done: true }, { text: "Fill the sheet", done: true }] }),
        fauxToolCall("done", { summary: "The sheet is ready." })], { stopReason: "toolUse" });
    },
  ]);
  const hands = fakeHands([], { click: () => { computerControl("pause"); } });
  const paused = await computerTask("Make a sheet of my best videos", { ...options, hands, wait: 2000 });
  assert.equal(paused.state, "paused");
  assert.equal(paused.title, "Fill the sheet");
  assert.equal(pills.at(-1).state, "paused");
  computerControl("resume", { ...options, hands });
  await computerSettled();
  assert.equal(computerStatus()?.state, "done");
  assert.match(prompt, /Goal: Make a sheet of my best videos/);
  assert.match(prompt, /\[x\] Find the video/);
  assert.match(prompt, /best video: Tiny City, 41k views/);
  assert.match(prompt, /paused you/);
});

test("a question waits for the owner's answer, which carries the task on", async () => {
  let prompt = "";
  const options = setup([
    fauxAssistantMessage([fauxToolCall("ask", { question: "Post this to X now?" })], { stopReason: "toolUse" }),
    (context: any) => {
      prompt = said(context);
      return fauxAssistantMessage([fauxToolCall("done", { summary: "Posted." })], { stopReason: "toolUse" });
    },
  ]);
  const frames: string[] = [];
  const stop = watchComputer(task => frames.push(task?.question || task?.state || "idle"));
  const asked = await computerTask("Write a post promoting Ryoni", { ...options, hands: fakeHands([]), wait: 2000 });
  assert.equal(asked.state, "paused");
  assert.equal(asked.question, "Post this to X now?");
  assert.equal(pills.at(-1).state, "waiting");
  await assert.rejects(computerTask("wrong reply", { ...options, wait: 0,
    expected: { id: asked.id!, state: "paused", question: "Different question" } }), /changed/);
  await computerTask("yes, post it", { ...options, wait: 2000, expected: { id: asked.id!, state: "paused", question: asked.question } });
  stop();
  assert.equal(frames[0], "idle");
  assert.ok(frames.includes("Post this to X now?"));
  assert.equal(frames.at(-1), "done");
  await assert.rejects(computerTask("answer to ended task", { ...options, wait: 0, expected: { id: asked.id!, state: "paused" } }), /changed/);
  await computerSettled();
  assert.match(prompt, /You asked: Post this to X now\?\\nThe owner says: yes, post it/);
  assert.equal(computerStatus()?.reply, "Posted.");
});

test("the owner's own typing holds a step back, and what they changed is read before going on", async () => {
  let looks = 0, seen = "";
  const ran: string[] = [];
  const options = setup([turn(act("type hello\nkey ctrl+s")), (context: any) => { seen = said(context); return done("Left it to them."); }]);
  const hands = fakeHands(ran, { type: () => { throw new HandsHeld("busy", "the owner is using the mouse or keyboard"); } });
  const look = hands.look;
  hands.look = async (...args) => { const now = await look(...args); return { ...now, controls: now.controls.map(c => c.ref === "e2" ? { ...c, states: ["focused"] } : c), ownerBusy: ++looks < 4 }; };
  const result = await computerTask("Type hello", { ...options, hands });
  assert.equal(result.state, "done");
  assert.deepEqual(ran, [], "a step aimed before they moved things is not run after");
  assert.ok(looks >= 4, "waited until they stopped");
  assert.match(seen, /used the mouse or keyboard just now.*Not run: key ctrl\+s/s);
  assert.ok(pills.some(pill => pill.detail?.includes("You have the mouse")));
});

test("cancel ends a paused task", async () => {
  const options = setup([fauxAssistantMessage([fauxToolCall("ask", { question: "Which account?" })], { stopReason: "toolUse" })]);
  await computerTask("Post it", { ...options, hands: fakeHands([]), wait: 2000 });
  assert.equal(computerControl("cancel")?.state, "cancelled");
  await computerSettled();
  assert.equal(pills.at(-1).state, "idle");
});

// Esc twice, then Cancel, left the stop in place: every task after it paused at its first step
test("a stop ends with the task it was for, and any other stays", async () => {
  const stopped = join(process.env.XDG_RUNTIME_DIR!, "ryoku-agent", "stopped");
  const press = () => { mkdirSync(join(stopped, ".."), { recursive: true }); writeFileSync(stopped, ""); };
  const rest = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));
  const hands = (stop = () => {}) => ({ ...fakeHands([], { click: () => {
    stop();
    if (existsSync(stopped)) throw new HandsHeld("stopped", "the owner stopped computer use");
  } }), resume: visionHands.resume });
  const pausedBy = async (stop?: () => void) => {
    const task = await computerTask("Open it", { ...setup([turn(act("click e1"))]), hands: hands(stop), wait: 2000 });
    assert.equal(task.state, "paused");
    assert.match(pills.at(-1).detail, /You stopped me/);
    await rest();
  };
  const cancel = async () => { computerControl("cancel"); await computerSettled(); await rest(); };
  try {
    await pausedBy(() => press());
    await cancel();
    assert.equal(existsSync(stopped), false, "Cancel takes the stop of its task along");

    press();
    utimesSync(stopped, 1000, 1000);
    await pausedBy();
    await cancel();
    assert.equal(existsSync(stopped), true, "a stop from before the task stays");

    rmSync(stopped);
    await pausedBy(() => press());
    press();
    await cancel();
    assert.equal(existsSync(stopped), false, "Esc twice once more, as it paused, is the same stop");

    // a minute into a pause or a question, the shortcut stops every agent, and pauses this task again
    const late = async () => {
      const now = Date.now;
      Date.now = () => now() + 60_000;
      try {
        press();
        utimesSync(stopped, new Date(Date.now()), new Date(Date.now()));
        computerControl("pause");
        await rest();
        await cancel();
      } finally { Date.now = now; }
      assert.equal(existsSync(stopped), true, "a stop from later in the pause stays");
      rmSync(stopped);
    };
    await pausedBy(() => press());
    await late();
    const asking = await computerTask("Ask me", { ...setup([turn(fauxToolCall("ask", { question: "Which one?" }))]), hands: hands(), wait: 2000 });
    assert.equal(asking.question, "Which one?");
    await late();
    const removing = await computerTask("Remove it", { ...setup([turn(act("click e1"))]), hands: { ...hands(), look: async () => screen([button("e1", "Delete account")]) }, wait: 2000 });
    assert.ok(removing.approve || removing.hand, `a step that waits for the owner: ${JSON.stringify(removing)}`);
    await late();

    // Ryoni restarted a minute ago with this task at work: it was paused from then on
    const file = join(process.env.RYONI_ENGINE_HOME!, "computer-task.json"), { status } = visionHands;
    const saved = JSON.parse(readFileSync(file, "utf8")), ago = Date.now() - 60_000;
    writeFileSync(file, JSON.stringify({ task: { ...saved.task, state: "working", started: ago - 1000, updated: ago, pausedAt: undefined } }));
    visionHands.status = undefined; // nothing is to be drawn on a real screen
    try {
      resetComputer(true);
      press();
      await cancel();
    } finally { visionHands.status = status; }
    assert.equal(computerStatus()?.state, "cancelled");
    assert.equal(existsSync(stopped), true, "a stop from after the restart stays");
    rmSync(stopped);

    // pressed while the model wrote its answer: that task ends by itself, and the next one works
    const options = setup([() => { press(); return done("Read it."); }, turn(act("click e1")), done("Opened.")]);
    assert.equal((await computerTask("Read it", { ...options, hands: hands() })).state, "done");
    await computerSettled();
    assert.equal(existsSync(stopped), true, "nobody but the owner's next word lifts it");
    assert.equal((await computerTask("Open it", { ...options, hands: hands(), wait: 2000 })).reply, "Opened.");
  } finally { rmSync(stopped, { force: true }); }
});

// The owner's machine had an Anthropic key with no credit saved first: every
// task failed at once. A provider that refuses before any step hands over.
// A model wrote "I still need to open X" and stopped, with three plan steps
// open: the job ended there. Open steps now get it going again.
test("a model that stops with plan steps open is sent back to them", async () => {
  let prompt = "";
  const options = setup([
    fauxAssistantMessage([fauxToolCall("plan", { steps: [{ text: "Take screenshots", done: true }, { text: "Write the post" }] })], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxText("I still need to write the post.")]),
    (context: any) => {
      prompt = said(context);
      return fauxAssistantMessage([fauxToolCall("plan", { steps: [{ text: "Take screenshots", done: true }, { text: "Write the post", done: true }] }),
        fauxToolCall("done", { summary: "The post is written." })], { stopReason: "toolUse" });
    },
  ]);
  const result = await computerTask("Write a post about Ryoni", { ...options, hands: fakeHands([]) });
  assert.match(prompt, /these plan steps are not done: Write the post/);
  assert.equal(result.reply, "The post is written.");
});

test("done with plan steps open is sent back once, then taken", async () => {
  const answers: string[] = [];
  const options = setup([
    fauxAssistantMessage([fauxToolCall("plan", { steps: [{ text: "Attach the screenshots" }] })], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxToolCall("done", { summary: "There is no way to attach images." })], { stopReason: "toolUse" }),
    (context: any) => { answers.push(said(context)); return fauxAssistantMessage([fauxToolCall("done", { summary: "X refused the image." })], { stopReason: "toolUse" }); },
  ]);
  const result = await computerTask("Post with screenshots", { ...options, hands: fakeHands([]) });
  assert.match(answers[0], /Not done yet: Attach the screenshots/);
  assert.equal(result.reply, "X refused the image.");
});

test("a reviewed desktop task starts only on the displayed model and never adds unapproved providers", async () => {
  const { models, model, ...options } = setup([
    fauxAssistantMessage("", { stopReason: "error", errorMessage: "Insufficient credits" }),
    fauxAssistantMessage([fauxToolCall("done", { summary: "Should not run" })], { stopReason: "toolUse" }),
  ]);
  const picked: string[] = [];
  const select = async (choice: { provider: string; id: string }) => { picked.push(choice.provider); return { modelRuntime: models, model }; };
  const run = { ...options, hands: fakeHands([]), select, connected: ["openai", "anthropic"], expected: null };
  saveComputerModel("openai/gpt-6-luna");
  try {
    await assert.rejects(computerTask("Show the form", run), /model changed/);
    await assert.rejects(computerTask("Show the form", { ...run, reviewedModels: ["anthropic/claude-haiku-5-5"] }), /model changed/);
    assert.deepEqual(picked, []);
    const result = await computerTask("Show the form", { ...run, reviewedModels: ["openai/gpt-6-luna"] });
    assert.deepEqual(picked, ["openai"]);
    assert.equal(result.state, "failed");
  } finally { saveComputerModel(""); }
});

test("new desktop tasks and voice follow-ups do not inherit each other's goals and replies", async () => {
  const prompts: string[] = [];
  const options = { ...setup([
    fauxAssistantMessage([fauxText("voice-answer")]),
    (context: any) => { prompts.push(said(context)); return fauxAssistantMessage([fauxText("panel-answer")]); },
    (context: any) => { prompts.push(said(context)); return fauxAssistantMessage([fauxText("finished")]); },
  ]), hands: fakeHands([]) };
  await computerTask("voice-goal", options);
  await computerTask("panel-goal", { ...options, expected: null, connected: ["openai"], reviewedModels: ["openai/gpt-6-luna"] });
  await computerTask("what was it again?", options);
  assert.equal(prompts.length, 2);
  assert.doesNotMatch(prompts[0], /voice-goal|voice-answer/);
  assert.doesNotMatch(prompts[1], /panel-goal|panel-answer/);
  assert.match(prompts[1], /voice-answer/);
});

test("a chosen model that is not connected is never passed over: nobody sees the screen, and the sentence says where to change it", async () => {
  const { models, model, ...options } = setup([1, 2].map(() => fauxAssistantMessage([fauxToolCall("done", { summary: "Allowed on the form." })], { stopReason: "toolUse" })));
  const picked: string[] = [];
  const select = async (choice: { provider: string; id: string }) => {
    picked.push(choice.provider);
    if (!["anthropic", "ember"].includes(choice.provider)) throw new OmpError("Choose an available model for Ryoni.");
    return { modelRuntime: models, model };
  };
  const run = { ...options, hands: fakeHands([]), select, connected: ["anthropic", "ember"] };
  const pool = join(agentDir, "pool.json");
  try {
    // a free member is on, so this proves the model is not connected, not that the lane is empty
    writeFileSync(pool, JSON.stringify({ members: { groq: { on: true, key: "fixture-key" } } }));
    for (const [saved, name, handover] of [["openai/gpt-6-luna", "gpt-6-luna", true], ["pool/free", "Ryoni Free", false]] as [string, string, boolean][]) {
      saveComputerModel(saved); picked.length = 0;
      const result = await computerTask("Play Track 47", run);
      assert.deepEqual([result.state, picked], ["failed", [saved.split("/")[0]]]);
      assert.equal(result.reply, `${name} is not connected, or no longer offered, so no model was shown your screen. Choose another model for computer use in Ryoni Settings › Oni Vision.`);
      // the form names the model, and offers the others by name
      const { route } = computerSettings(run.connected);
      assert.equal(route[0], saved);
      assert.equal(route.length > 1, handover, "Ryoni Free keeps the page to its own name");
      picked.length = 0;
      assert.equal((await computerTask("Play Track 47", { ...run, expected: null, reviewedModels: route.slice(0, 1) })).state, "failed");
      assert.deepEqual(picked, [saved.split("/")[0]], "without the tick nothing takes over");
      picked.length = 0;
      const whole = await computerTask("Play Track 47", { ...run, expected: null, reviewedModels: route });
      assert.deepEqual([whole.state, picked], handover ? ["done", [saved.split("/")[0], route[1].split("/")[0]]] : ["failed", [saved.split("/")[0]]],
        handover ? "with it the next one named there goes on" : "with it the pool still asks nobody else");
    }
  } finally { saveComputerModel(""); rmSync(pool, { force: true }); }
});

test("Ember connects by itself only for someone who never decided; turned off, it stays off until they turn it on", async () => {
  const { models, model, ...options } = setup([1, 2].map(() => fauxAssistantMessage([fauxToolCall("done", { summary: "Done." })], { stopReason: "toolUse" })));
  const bin = mkdtempSync(join(tmpdir(), "hub-")), path = process.env.PATH, picked: string[] = [];
  writeFileSync(join(bin, "ryoku-hub"), `#!/bin/sh\necho '{"key":"emb_fixture_device_key"}'\n`, { mode: 0o700 });
  process.env.PATH = `${bin}:${path}`;
  process.env.RYOKU_ACCOUNTS_URL = "http://127.0.0.1:1"; // never the real server
  const select = async (choice: { provider: string; id: string }) => { picked.push(choice.provider); return { modelRuntime: models, model }; };
  const run = { ...options, hands: fakeHands([]), select };
  const ember = (op: "harness-connect" | "harness-disconnect") => changeProvider({ op, id: "ryoni", provider: "ember", apiKey: "emb_fixture_device_key" });
  const off = "Ryoku Ember is off, so no model was shown your screen. Turn it on in Settings › Models, or choose another model for computer use in Ryoni Settings › Oni Vision.";
  // this task is about who connects on its own, so Ember is one of the agreed readers
  const was = visionSettings().agreed;
  try {
    saveVisionSettings({ agreed: [...was, "ember"] });
    assert.deepEqual(connectedProviders(), []);
    assert.equal((await computerTask("Play Track 47", run)).state, "done");
    assert.deepEqual([picked, connectedProviders()], [["ember"], ["ember"]], "nobody decided: Ember works");
    ember("harness-disconnect");
    for (const saved of ["", "ember/ember"]) {
      saveComputerModel(saved);
      const result = await computerTask("Play Track 47", { ...run, ...saved && { select: async () => { throw new OmpError("Connect a provider."); } } });
      assert.deepEqual([result.state, result.reply, connectedProviders()], ["failed", off, []]);
    }
    saveComputerModel("");
    assert.equal((await computerTask("Play Track 47", { ...run, expected: null, reviewedModels: ["ember/ember"] })).reply, off, "the form too");
    assert.deepEqual(picked, ["ember"]);
    // another provider coming and going is no yes
    changeProvider({ op: "harness-connect", id: "ryoni", provider: "openai", apiKey: "fixture-only" });
    changeProvider({ op: "harness-disconnect", id: "ryoni", provider: "openai" });
    assert.equal((await computerTask("Play Track 47", run)).reply, off);
    // a no while the account is still being asked for the key
    ember("harness-connect"); ember("harness-disconnect");
    writeFileSync(join(agentDir, "ember.json"), JSON.stringify({ off: false }));
    writeFileSync(join(bin, "ryoku-hub"), `#!/bin/sh\nsleep 0.4\necho '{"key":"emb_fixture_device_key"}'\n`, { mode: 0o700 });
    const asked = computerTask("Play Track 47", run);
    setTimeout(() => ember("harness-disconnect"), 100);
    assert.deepEqual([(await asked).reply, connectedProviders()], [off, []]);
    ember("harness-connect");
    assert.equal((await computerTask("Play Track 47", run)).state, "done", "turned on by hand, it works again");
  } finally { process.env.PATH = path; delete process.env.RYOKU_ACCOUNTS_URL; saveComputerModel(""); saveVisionSettings({ agreed: was }); ember("harness-disconnect"); }
});

// A reviewer counted 38 more pictures of the screen and 6 more asks after the person said no to Ryoku Ember:
// a task kept the model it had chosen and went on asking. Ember here counts every ask and picture.
test("a working task stops at the no with its own sentence and asks nothing more, also with a second provider it may fall back to", async () => {
  const bin = mkdtempSync(join(tmpdir(), "hub-")), path = process.env.PATH;
  writeFileSync(join(bin, "ryoku-hub"), `#!/bin/sh\necho '{"key":"emb_fixture_device_key"}'\n`, { mode: 0o700 });
  process.env.PATH = `${bin}:${path}`;
  let asks = 0, pics = 0, frozen: [number, number] = [0, 0], onSecond = () => { }, at = 2;
  let refuse = 0;
  let script = (n: number): [string, unknown] => n <= 2 ? ["act", { lines: `click e${n}` }] : ["done", { summary: "Both landed." }];
  const outside = createServer((request, response) => {
    let body = "";
    request.on("data", part => body += part);
    request.on("end", () => {
      const json = (data: unknown) => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(data));
      if (request.method === "GET") return json({ active: true });
      const answer = (tool: string, args: unknown) => response.writeHead(200, { "content-type": "text/event-stream" })
        .end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: `c${asks}`, type: "function", function: { name: tool, arguments: JSON.stringify(args) } }] }, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`);
      asks++; pics += (body.match(/image_url/g) ?? []).length;
      // the no lands as this ask is answered, and this ask is the last one that ever arrives
      if (asks === at) frozen = [asks, pics], onSecond();
      if (refuse) return response.writeHead(refuse, { "content-type": "application/json" }).end(JSON.stringify({ reason: "limit_reached", message: "Your plan's use is up." }));
      const [tool, args] = script(asks);
      answer(tool, args);
    });
  });
  await new Promise(resolve => outside.listen(0, "127.0.0.1", resolve));
  process.env.RYOKU_ACCOUNTS_URL = `http://127.0.0.1:${(outside.address() as any).port}`; // never the real server
  const ember = (op: "harness-connect" | "harness-disconnect") => changeProvider({ op, id: "ryoni", provider: "ember", apiKey: "emb_fixture_device_key" });
  const stopped = "Ryoku Ember was turned off, so this task stopped. Turn it on in Settings › Models, or choose another model for computer use in Ryoni Settings › Oni Vision.";
  const openai = { op: "harness-connect", id: "ryoni", provider: "openai", apiKey: "fixture-only" } as const;
  const was = visionSettings().agreed;
  try {
    // this test is about a no that comes in the middle, so say yes to Ember before it starts
    saveVisionSettings({ agreed: [...was, "ember"] });
    ember("harness-connect");
    onSecond = () => ember("harness-disconnect");
    const ran: string[] = [];
    const result = await computerTask("Open the file, then the folder", { hands: fakeHands(ran) });
    assert.deepEqual([result.state, result.reply], ["failed", stopped]);
    assert.deepEqual([asks, pics], frozen, "the third ask never left: no new screen went with it");
    assert.deepEqual(ran, ['click {"ref":"e1"}', 'click {"ref":"e2"}'], "the work it had already done stays done");
    // a second provider connected, and the owner had allowed it on the form: nothing takes over
    asks = pics = 0;
    ember("harness-connect");
    changeProvider(openai);
    saveComputerModel("ember/ember");
    const twice = await computerTask("Show it once more", { hands: fakeHands([]), reviewedModels: computerSettings().route });
    assert.deepEqual([twice.state, twice.reply], ["failed", stopped], "no other model is handed the screen");
    assert.deepEqual([asks, pics], frozen);
    saveComputerModel("");
    // turned off and back on before the next request: the work simply goes on
    asks = pics = 0;
    ember("harness-connect");
    onSecond = () => { ember("harness-disconnect"); ember("harness-connect"); };
    const third = await computerTask("And a third time", { hands: fakeHands([]) });
    assert.deepEqual([third.state, third.reply], ["done", "Both landed."]);
    assert.equal(asks, 3, "the ask after the yes went through as always");
    // the no lands while the first ask is still up, before anything was done, with the other model allowed on the form
    onSecond = () => ember("harness-disconnect");
    asks = pics = 0;
    at = 1;
    saveComputerModel("ember/ember");
    script = n => n === 1 ? ["note", { text: "one moment taken" }] : ["act", { lines: "click e1" }];
    const first = await computerTask("Show it before the no", { hands: fakeHands([]), reviewedModels: computerSettings().route });
    assert.deepEqual([first.state, first.reply], ["failed", stopped], "the handover keeps the screen from the other model");
    assert.deepEqual([asks, pics], frozen, "ask two never left");
    // the ask under way at the no is itself refused: the model allowed on the form is not shown the screen either
    for (refuse of [402, 429]) {
      asks = pics = 0;
      ember("harness-connect");
      const others: string[] = [];
      const select = async (choice: { provider: string; id: string }) => {
        if (choice.provider === "ember") return selectedModel(choice) as any;
        others.push(choice.provider);
        throw new Error("another model was asked");
      };
      const connected = ["ember", "openai"], { route } = computerSettings(connected);
      assert.deepEqual(route.map(key => key.split("/")[0]), connected, "both are allowed on the form");
      const late = await computerTask("Show it, refused late", { hands: fakeHands([]), select, connected, expected: null, reviewedModels: route });
      assert.deepEqual([late.state, late.reply, others], ["failed", stopped, []], `${refuse} after the no`);
      assert.equal(asks, 1, "only the ask that was under way");
    }
    refuse = 0;
    saveComputerModel("");
    // a task paused on Ember, handed back after the no, ends like one that was working; the saved file holds what a restarted engine reads
    asks = pics = 0;
    at = 2;
    ember("harness-connect");
    saveComputerModel("ember/ember");
    script = n => n === 1 ? ["ask", { question: "Which file?" }] : ["act", { lines: "click e1" }];
    const paused = await computerTask("Wait for me", { hands: fakeHands([]), wait: 2000 });
    assert.equal(paused.state, "paused");
    const saved = JSON.parse(readFileSync(join(process.env.RYONI_ENGINE_HOME!, "computer-task.json"), "utf8"));
    assert.deepEqual([saved.task.state, saved.task.model], ["paused", "ember/ember"], "a restart reads the same pause on Ember");
    saveComputerModel("");
    const handed = [asks, pics];
    ember("harness-disconnect");
    computerControl("resume");
    await computerSettled();
    assert.deepEqual([computerStatus()?.state, computerStatus()?.reply], ["failed", stopped]);
    assert.deepEqual([asks, pics], handed, "the ask after being handed back never left");
  } finally {
    process.env.PATH = path; delete process.env.RYOKU_ACCOUNTS_URL; saveComputerModel(""); saveVisionSettings({ agreed: was });
    ember("harness-disconnect"); changeProvider({ ...openai, op: "harness-disconnect" });
    outside.close(); outside.closeAllConnections();
    rmSync(bin, { recursive: true, force: true });
  }
});

test("a provider that refuses before the first step hands the job to the next one", async () => {
  const { models, model, ...options } = setup([
    fauxAssistantMessage("", { stopReason: "error", errorMessage: '400 {"message":"Your credit balance is too low to access the API."}' }),
    fauxAssistantMessage([fauxToolCall("done", { summary: "Done on the second model." })], { stopReason: "toolUse" }),
  ]);
  const picked: string[] = [];
  const select = async (choice: { provider: string; id: string }) => { picked.push(choice.provider); return { modelRuntime: models, model }; };
  const result = await computerTask("Play Track 47", { ...options, hands: fakeHands([]), select, connected: ["openai", "anthropic"] });
  assert.deepEqual(picked, ["anthropic", "openai"]);
  assert.equal(result.state, "done");
  assert.equal(result.reply, "Done on the second model.");
});

test("a chosen model that refuses stops with its reason; only Automatic, or a tick on the form, goes on with another", async () => {
  const broke = '400 {"message":"Your credit balance is too low to access the API."}';
  const work = async (saved: string, connected: string[], tick?: boolean) => {
    const { models, model, ...options } = setup([fauxAssistantMessage("", { stopReason: "error", errorMessage: broke }),
      fauxAssistantMessage([fauxToolCall("done", { summary: "Done on the second model." })], { stopReason: "toolUse" })]);
    const picked: string[] = [];
    const select = async (choice: { provider: string; id: string }) => { picked.push(`${choice.provider}/${choice.id}`); return { modelRuntime: { getModel: () => model, streamSimple: (_: any, context: any, more: any) => models.streamSimple(model, context, more) } as any, model: { ...model, ...choice } as any }; };
    saveComputerModel(saved);
    const { route } = computerSettings(connected);
    const result = await computerTask("Play Track 47", { ...options, hands: fakeHands([]), select, connected, ...tick === undefined ? {} : { expected: null, reviewedModels: tick ? route : route.slice(0, 1) } });
    return [result.state, picked, result.reply];
  };
  const haiku = "anthropic/claude-haiku-5-5", second = "Done on the second model.";
  const stopped = (name: string) => `${name} did not take this task: Your credit balance is too low to access the API. Choose another model for computer use in Ryoni Settings › Oni Vision.`;
  // Ember is one of the agreed readers here; what is proved is who may take over
  const was = visionSettings().agreed;
  saveVisionSettings({ agreed: [...was, "ember"] });
  const pool = join(agentDir, "pool.json");
  try {
    writeFileSync(pool, JSON.stringify({ members: { groq: { on: true, key: "fixture-key" } } })); // keeps the free lane non-empty: here it is the refusal that stops the task
    assert.deepEqual(await work("", ["anthropic", "openai"]), ["done", [haiku, "openai/gpt-6-luna"], second], "a key with no credit first in the list: the next one goes on");
    assert.deepEqual(await work(haiku, ["anthropic", "openai", "ember"]), ["failed", [haiku], stopped("claude-haiku-5-5")]);
    assert.deepEqual(await work("pool/free", ["pool", "anthropic", "ember"]), ["failed", ["pool/free"], "Ryoni Free did not take this task. None of the free providers answered. Try again later, or choose another model in Ryoni Settings › Oni Vision."], "the pool's own words, neither a plan nor a paid key");
    assert.deepEqual(await work("pool/auto", ["pool", "anthropic", "ember"]), ["done", ["pool/auto", "ember/ember"], second], "Ryoni Auto goes to Ember, not to a key that was not turned on for it");
    assert.deepEqual(await work("pool/auto", ["pool", "anthropic"]), ["failed", ["pool/auto"], stopped("Ryoni Auto")]);
    assert.deepEqual(await work(haiku, ["anthropic", "openai"], false), ["failed", [haiku], stopped("claude-haiku-5-5")], "the form without the tick");
    assert.deepEqual(await work(haiku, ["anthropic", "openai"], true), ["done", [haiku, "openai/gpt-6-luna"], second], "and with it");
    assert.deepEqual(await work(haiku, ["anthropic", "openai"]), ["failed", [haiku], stopped("claude-haiku-5-5")], "a tick is for one task: the next one starts with the chosen model again");
  } finally { saveComputerModel(""); saveVisionSettings({ agreed: was }); rmSync(pool, { force: true }); }
});

// After an engine restart a paused task came back, and "keep going" started it
// on the first model again: its key had no credit, and since the task already
// had steps it failed instead of handing over. A refusal before the session's
// first step hands over at any point, and the new model gets the brief.
test("a resumed task whose model refuses hands over and keeps its goal", async () => {
  let prompt = "";
  const { models, model, ...options } = setup([
    fauxAssistantMessage([fauxToolCall("plan", { steps: [{ text: "Find the date", done: true }, { text: "Circle it" }] }),
      act("click e1")], { stopReason: "toolUse" }),
    fauxAssistantMessage("", { stopReason: "error", errorMessage: '400 {"message":"Your credit balance is too low to access the API."}' }),
    (context: any) => { prompt = said(context); return fauxAssistantMessage([fauxToolCall("plan", { steps: [{ text: "Find the date", done: true }, { text: "Circle it", done: true }] }),
      fauxToolCall("done", { summary: "Circled 1991." })], { stopReason: "toolUse" }); },
  ]);
  const picked: string[] = [];
  const select = async (choice: { provider: string; id: string }) => { picked.push(choice.provider); return { modelRuntime: models, model }; };
  const hands = fakeHands([], { click: () => { computerControl("pause"); } });
  const paused = await computerTask("Circle the Linux kernel's first release", { ...options, hands, select, connected: ["openai", "anthropic"], wait: 2000 });
  assert.equal(paused.state, "paused");
  computerControl("resume");
  await computerSettled();
  assert.deepEqual(picked, ["anthropic", "openai"]);
  assert.equal(computerStatus()?.state, "done");
  assert.match(prompt, /Goal: Circle the Linux kernel's first release/);
  assert.match(prompt, /\[x\] Find the date/);
});

// "hold on" cut the model's stream, which ended in a provider error and
// failed the paused task; the owner's "keep going" then had nothing to resume.
test("a stream cut off by a pause or cancel does not fail the task", () => {
  const cut = [{ role: "assistant", content: [], errorMessage: "OpenAI Responses stream ended before a terminal response event" }];
  const usage = () => ({ turns: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 });
  assert.doesNotThrow(() => addUsage({ state: "paused", usage: usage() }, cut));
  assert.doesNotThrow(() => addUsage({ state: "cancelled", usage: usage() }, cut));
  assert.throws(() => addUsage({ state: "working", usage: usage() }, cut), /stream ended/);
});

test("a new context is told the goal, what the owner said, the plan, notes and recent actions", () => {
  const text = brief({ goal: "Pitch Ryoni on X", heard: ["use the dark screenshots"], plan: [{ text: "Open Ryoni", done: true }, { text: "Write the post", done: false }],
    notes: ["saved ~/Pictures/Screenshots/Ryoni/home.png"], log: ["click {}"] }, "(fresh)");
  assert.match(text, /^Goal: Pitch Ryoni on X/);
  assert.match(text, /- use the dark screenshots/);
  assert.match(text, /- \[ \] Write the post/);
  assert.match(text, /home\.png/);
  assert.match(text, /from what it shows now/);
  assert.equal(taskTitle({ goal: "Pitch Ryoni on X", plan: [{ text: "Open Ryoni", done: true }, { text: "Write the post", done: false }] }), "Write the post");
});

test("only the two newest screenshots stay in what the model reads", () => {
  const shot = (n: number) => ({ role: "toolResult", content: [{ type: "text", text: `shot ${n}` }, image] });
  const kept = keepNewestImages([shot(1), shot(2), { role: "user", content: "hi" }, shot(3)]);
  const images = kept.map((m: any) => Array.isArray(m.content) ? m.content.filter((c: any) => c.type === "image").length : 0);
  assert.deepEqual(images, [0, 1, 0, 1]);
  assert.equal((kept[0] as any).content[1].text, "(older screenshot removed)");
});

// The agent uses Ryoni's own providers, set in Ryoni's settings, never the
// pi TUI's sign-ins: the fastest model of the first one connected.
test("the computer model follows Ryoni's connected providers", () => {
  assert.deepEqual(computerChoice(["openai", "anthropic"]), { provider: "anthropic", id: "claude-haiku-5-5" });
  assert.deepEqual(computerChoice(["charm", "openai"]), { provider: "charm", id: "prism-flash" });
  assert.deepEqual(computerChoice(["openai"]), { provider: "openai", id: "gpt-6-luna" });
  assert.deepEqual(computerChoice(["openai", "charm"], "charm/prism-core"), { provider: "charm", id: "prism-core" });
  assert.equal(computerChoice(["mistral"]), undefined);
  assert.deepEqual(computerChoice(["pool"], "pool/auto"), { provider: "pool", id: "auto" });
  assert.deepEqual(computerChoice(["local"], "local/lab/coder-v2"), { provider: "local", id: "lab/coder-v2" });
  // Ember works the desktop when nothing the owner connected can, and goes first while its plan can be used
  assert.deepEqual(computerChoice(["ember"]), { provider: "ember", id: "ember" });
  assert.deepEqual(computerChoice(["ember", "anthropic"]), { provider: "anthropic", id: "claude-haiku-5-5" });
  assert.deepEqual(computerChoices(["ember", "anthropic"], "", true), [{ provider: "ember", id: "ember" }, { provider: "anthropic", id: "claude-haiku-5-5" }]);
  assert.deepEqual(computerChoices(["ember", "anthropic"], "anthropic/claude-haiku-5-5", true)[0], { provider: "anthropic", id: "claude-haiku-5-5" }, "a chosen model stays first");
  assert.deepEqual(computerChoices(["ember", "anthropic"], "", false)[0], { provider: "anthropic", id: "claude-haiku-5-5" }, "not where Ember is refused");
  // Ryoni Auto with nothing left in the pool is answered by Ember, not by a paid key the owner did not pick
  assert.deepEqual(computerChoice(["anthropic", "ember"], "pool/auto"), { provider: "ember", id: "ember" });
  assert.deepEqual(computerChoice(["pool", "ember"], "pool/auto"), { provider: "pool", id: "auto" });
  assert.deepEqual(computerChoice(["anthropic", "ember"], "pool/free"), { provider: "pool", id: "free" }, "nothing is taken for Ryoni Free");
});

// Ryoni 0.5.25 as it was: a chosen provider it does not have is passed over for its usual models, and Ember comes first.
const before = (connected: string[], override: string) => {
  const [provider, id] = override.split(/\/(.*)/s), usual = ["ember", "anthropic", "charm", "openai"].filter(name => connected.includes(name));
  return provider && id && connected.includes(provider) ? `${provider}/${id}` : usual[0] ?? "ember, from the account";
};
test("a model on this computer keeps the screen here, also after going back to an older Ryoni", () => {
  const written = () => JSON.parse(readFileSync(join(process.env.RYONI_ENGINE_HOME!, "computer-settings.json"), "utf8")).model as string;
  try {
    for (const model of ["this-computer/ryoni-local", "this-computer/tiny:Q4", "ollama-account/big:cloud", "pool/free"]) {
      saveComputerModel(model);
      assert.equal(savedComputerModel(), model);
      assert.equal(before(["ember", "anthropic"], model), "ember", "saved as it is, the older Ryoni would send the screen to Ember");
      assert.match(before(["ember", "anthropic"], written()), /^ember\/(?:this-computer|ollama-account|pool)\//, "it asks for a model nobody has, and stops");
    }
    writeFileSync(join(process.env.RYONI_ENGINE_HOME!, "computer-settings.json"), JSON.stringify({ model: "pool/local" }));
    saveRenamedComputerModel();
    assert.deepEqual([written(), savedComputerModel()], ["ember/this-computer/ryoni-local", "this-computer/ryoni-local"]);
  } finally { saveComputerModel(""); }
  assert.deepEqual(computerChoices(["ember", "anthropic"], "this-computer/ryoni-local", true), [{ provider: "this-computer", id: "ryoni-local" }], "nothing takes over when it fails");
  assert.deepEqual(computerChoices(["ember"], "this-computer/ryoni-local", true), [{ provider: "this-computer", id: "ryoni-local" }], "nor when the last local model is gone");
  assert.deepEqual(computerChoices(["ember"], "ollama-account/big:cloud", true), [{ provider: "ollama-account", id: "big:cloud" }]);
});

test("a model on this computer steps in only when nothing else is connected", () => {
  const own = { provider: "this-computer", id: "lab/sees" };
  assert.deepEqual(computerChoices(["this-computer"], "", undefined, own), [own]);
  assert.deepEqual(computerChoices(["this-computer", "openai"], "", undefined, own).map(c => c.provider), ["openai"]);
  // a chosen model is kept, also when its provider is gone; what is proved here is that own does not join in
  assert.deepEqual(computerChoices(["openai"], "mistral/x", undefined, own).map(c => c.provider), ["mistral", "openai"]);
  assert.deepEqual(computerChoices(["mistral"], "", undefined, own), [], "turned off since");
});

// The owner picks the computer model in Ryoni Settings; RYONI_COMPUTER_MODEL
// still wins, and a choice whose provider is not connected is still the choice.
test("the computer model the owner chose is tried first, then the usual order", () => {
  const was = visionSettings().agreed;
  saveVisionSettings({ agreed: [...was, "ember"] });
  saveComputerModel("openai/gpt-6.1-terra");
  try {
    assert.deepEqual(computerChoices(["anthropic", "openai", "ember"]).map(c => `${c.provider}/${c.id}`),
      ["openai/gpt-6.1-terra", "anthropic/claude-haiku-5-5", "ember/ember"]);
    assert.deepEqual(computerChoice(["anthropic"]), { provider: "openai", id: "gpt-6.1-terra" });
    assert.deepEqual(computerChoice(["openai"], "openai/gpt-6-luna"), { provider: "openai", id: "gpt-6-luna" });
    assert.deepEqual(computerSettings(["ember"]), { model: "openai/gpt-6.1-terra", automatic: { provider: "ember", id: "ember" }, route: ["openai/gpt-6.1-terra", "ember/ember"] });
    assert.throws(() => saveComputerModel("no slash"));
  } finally { saveComputerModel(""); saveVisionSettings({ agreed: was }); }
  assert.deepEqual(computerChoice(["anthropic", "openai"]), { provider: "anthropic", id: "claude-haiku-5-5" });
});

// A desktop update replaced ryoku while the engine's server kept running the
// old one: computer use missed the update until Ryoni restarted.
test("an updated ryoku binary is noticed, so its server is opened again", () => {
  const bin = mkdtempSync(join(tmpdir(), "ryoku-bin-"));
  const path = process.env.PATH;
  process.env.PATH = bin;
  try {
    assert.equal(ryokuStamp(), "");
    writeFileSync(join(bin, "ryoku"), "#!/bin/sh\n");
    utimesSync(join(bin, "ryoku"), 1000, 1000);
    const before = ryokuStamp();
    assert.match(before, /ryoku 1000000$/);
    assert.equal(ryokuStamp(), before);
    utimesSync(join(bin, "ryoku"), 2000, 2000);
    assert.notEqual(ryokuStamp(), before);
  } finally { process.env.PATH = path; }
});

// A demo run died on one "Connection error.: AggregateError (ETIMEDOUT)".
test("a dropped connection is waited out and the task carries on", async () => {
  let prompt = "";
  const options = setup([
    fauxAssistantMessage([fauxToolCall("note", { text: "row 1 typed" }), act("click e1")], { stopReason: "toolUse" }),
    fauxAssistantMessage("", { stopReason: "error", errorMessage: "Connection error.: AggregateError (ETIMEDOUT)" }),
    (context: any) => { prompt = said(context); return fauxAssistantMessage([fauxToolCall("done", { summary: "Sheet filled." })], { stopReason: "toolUse" }); },
  ]);
  const result = await computerTask("Fill the sheet", { ...options, hands: fakeHands([]) });
  assert.equal(result.state, "done");
  assert.equal(result.reply, "Sheet filled.");
  assert.match(prompt, /connection dropped/);
  assert.match(prompt, /Fill the sheet/);
  assert.match(prompt, /row 1 typed/);
});

// a flight search stopped at its date picker and waited for the owner
test("Done under a calendar is not the owner's press", () => {
  const page: Control = { role: "document web", name: "Flights", box: [0, 0, 1280, 720] }, picker: Control = { ref: "e1", role: "dialog", name: "", box: [400, 300, 500, 400] };
  const days = Array.from({ length: 20 }, (_, i): Control => ({ ref: `e${i + 5}`, role: "button", name: `January ${i + 1}, 2027`, box: [410 + i % 7 * 40, 340 + Math.floor(i / 7) * 40, 32, 32] }));
  const finish: Control = { ref: "e2", role: "button", name: "Done.", box: [820, 660, 60, 24] };
  const press = (controls: Control[]) => risk(parseStep("click e2"), { look: screen(controls, { windows: [{ id: "a1", app: "firefox", title: "Flights", focused: true }] }), filled: true }, finish)?.hand;
  assert.equal(press([page, picker, ...days, finish]), undefined);
  assert.ok(press([page, picker, finish]), "a dialog without days can send");
  assert.ok(press([page, ...days, finish]), "a calendar elsewhere on the page says nothing about it");
  const nameless: Control = { ref: "e3", role: "button", box: [820, 660, 60, 24] };
  const said = (controls: Control[], at?: Control) => risk(parseStep('click 820,660 "Done"'), { look: screen(controls, { windows: [{ id: "a1", app: "firefox", title: "Flights", focused: true }] }), filled: true }, at, "Done")?.hand;
  assert.ok(said([page, picker, ...days, nameless], nameless), "a button without a name stays a hand when the model calls it Done");
  assert.ok(said([page, picker, ...days]), "nothing under the point is no free press either");
});

test("a word the model wrote frees no press on a device page", () => {
  const send: Control = { ref: "e1", role: "button", name: "Send", box: [100, 100, 120, 40] };
  const back: Control = { ref: "e2", role: "button", name: "Back", box: [100, 600, 120, 40] };
  const press = (step: string, control: Control | undefined, label: string) => risk(parseStep(step), { look: screen([send, back], { windows: [{ id: "a1", app: "localsend", title: "Pair", focused: true }] }) }, control, label)?.hand;
  assert.ok(press('click 700,500 "back"', undefined, "back"), "a back the model says is not one the screen named");
  assert.equal(press("click e2", back, "back"), undefined, "a Back the screen names stays free");
});

// a model wrote its circle among the steps, was told that is no step, and tried the same again until it gave up
test("a mark can be a line among the steps", async () => {
  const ran: string[] = [], drawn: any[] = [];
  const options = setup([turn(act('click e1\nannotate kind=circle ref=e2 text="Lowest, $938"')), turn(act('annotate {"kind":"box","x":10,"y":20,"w":30,"h":40}')), done("Circled.")]);
  const mark = { name: "annotate", label: "Draw", description: "Draw", parameters: { type: "object", properties: {} } as any, execute: async (_id: string, params: any) => { drawn.push(params); return { content: [], details: undefined }; } };
  const result = await computerTask("Circle the lowest price", { ...options, hands: { ...fakeHands(ran), tools: async () => [mark] } });
  assert.equal(result.state, "done");
  assert.deepEqual(ran, ['click {"ref":"e1"}']);
  assert.deepEqual(drawn, [{ kind: "circle", ref: "e2", text: "Lowest, $938" }, { kind: "box", x: 10, y: 20, w: 30, h: 40 }]);
});

// A mark drawn on an old reading circles the wrong control: the program knows the newest one,
// and a ref from the screen the model was shown means another thing there. Only a fresh reading
// or a moved step asks for a look, and the reading is taken once, not once per mark.
function markHands(ran: string[], drawn: any[], looks: { n: number }, first: Look, later: Look) {
  const mark = { name: "annotate", label: "Draw", description: "Draw", parameters: { type: "object", additionalProperties: true, properties: { kind: { type: "string" } } } as any,
    execute: async (_id: string, params: any) => { drawn.push(params); return { content: [], details: undefined }; } };
  const hands = { ...fakeHands(ran, {}, [first, later]), tools: async () => [mark] };
  const read = hands.look;
  return { ...hands, look: (options: Parameters<ComputerHands["look"]>[0]) => { looks.n++; return read(options); } };
}

test("a mark is drawn on the reading the model was shown, not an older one", async () => {
  const ran: string[] = [], drawn: any[] = [], looks = { n: 0 };
  const prompts2: string[] = [];
  const options = setup([
    turn(act('click e1\nannotate kind=circle ref=e2 text="a"\nannotate kind=box ref=e2 text="b"\nannotate kind=underline ref=e7 text="gone"')),
    (context: any) => { prompts2.push(said(context)); return done("Marked."); },
  ]);
  const hands = markHands(ran, drawn, looks, screen([button("e1", "Open"), button("e2", "Copy")]), screen([button("e2", "Paste"), button("e3", "Copy")]));
  const result = await computerTask("Mark the copy", { ...options, hands });
  assert.equal(result.state, "done");
  assert.deepEqual(drawn, [{ kind: "circle", ref: "e3", text: "a" }, { kind: "box", ref: "e3", text: "b" }], "both marks moved to the control that stands there now");
  assert.equal(looks.n, 3, "the first mark, after the click moved the screen; the second needed no new look");
  assert.match(prompts2[0], /e7 is not on the screen you were shown/, "a mark on what left the screen says so");
});

test("a mark given by numbers alone does not touch the screen", async () => {
  const ran: string[] = [], drawn: any[] = [], looks = { n: 0 };
  const options = setup([turn(act('annotate kind=write x=10 y=20 w=200 text="9"')), done("Marked.")]);
  const hands = markHands(ran, drawn, looks, screen([button("e1", "Open")]), screen([button("e2", "Paste")]));
  const result = await computerTask("Write it", { ...options, hands });
  assert.equal(result.state, "done");
  assert.deepEqual(drawn, [{ kind: "write", x: 10, y: 20, w: 200, text: "9" }], "as it was given");
  assert.equal(looks.n, 2, "the reading of the task and the one after the steps, none for the mark");
});

// called as a tool, the mark goes the same way: the same wait for a moved or old reading
async function sleeped(ms: number) { await new Promise(resolve => setTimeout(resolve, ms)); }

test("a mark called as a tool reads again when the reading grew old", async () => {
  const ran: string[] = [], drawn: any[] = [], looks = { n: 0 };
  const options = setup([
    turn(act('click e1')),
    async () => { await sleeped(1100); return turn(fauxToolCall("annotate", { kind: "circle", ref: "e2", text: "a" })); },
    done("Marked."),
  ]);
  const hands = markHands(ran, drawn, looks, screen([button("e1", "Open"), button("e2", "Copy")]), screen([button("e2", "Paste"), button("e3", "Copy")]));
  const result = await computerTask("Circle it", { ...options, hands });
  assert.equal(result.state, "done");
  assert.equal(looks.n, 3, "the tool read the screen again before drawing, as a step would");
  assert.deepEqual(drawn.map(p => p.kind), ["circle"]);
});

// what Oni writes on the screen can be a code it read there, the same reason typed text is kept as a count only
test("the words of a mark are not kept in the task", async () => {
  const drawn: any[] = [], prompts: string[] = [];
  const mark = { name: "annotate", label: "Draw", description: "Draw", parameters: { type: "object", additionalProperties: true, properties: { kind: { type: "string" }, ref: { type: "string" }, text: { type: "string" } } } as any,
    execute: async (_id: string, params: any) => { drawn.push(params); return { content: [], details: undefined }; } };
  const options = setup([
    (context: any) => { prompts.push(said(context)); return turn(act('annotate kind=circle ref=e2 text="code 482019"')); },
    (context: any) => { prompts.push(said(context)); return turn(fauxToolCall("annotate", { kind: "box", ref: "e1", text: "code 482020" })); },
    // written as words a mark draws nothing: the task starts a fresh context after it, told only its kept steps
    (context: any) => fauxAssistantMessage([fauxText('annotate kind=box ref=e1 text="code 482021"')]),
    (context: any) => { prompts.push(said(context)); return done("Marked."); },
  ]);
  const task = await computerTask("Circle it", { ...options, hands: { ...fakeHands([]), tools: async () => [mark] } });
  assert.equal(task.state, "done");
  assert.equal(drawn.length, 2, "the step line and the tool both drew, words and all");
  const lines = prompts[2].split("\\n"), at = lines.findIndex(line => line.includes("Done so far (newest last):"));
  const kept = lines.slice(at + 1).filter(line => line.startsWith("- ")).join(" ");
  assert.match(kept, /annotate circle e2/, "the kept step line mark: its kind and its ref");
  assert.match(kept, /annotate box e1/, "the kept tool mark, the same way");
  assert.ok(!/482019|482020|482021/.test(kept), "the words of a mark are never kept");
});

// asked to draw in a canvas app, the agent once dragged closed paths with a
// rectangle tool and drew nothing; the prompt says how a drawing app takes strokes
test("the agent is told to draw inside apps with the mouse", async () => {
  let system = "";
  const options = setup([(context: any) => { system = said(context); return fauxAssistantMessage([fauxText("Drawn.")]); }]);
  await computerTask("Draw a house in Excalidraw", { ...options, hands: fakeHands([]) });
  assert.match(system, /draw inside apps too.*with drag, never annotate/);
  assert.match(system, /shape tool.*two points/);
  assert.match(system, /pen or freedraw tool.*up to 40 points/);
  assert.match(system, /Never draw a signature/);
});

// a model that writes slowly enough for its steps to run meanwhile
function slowly(models: any, written: () => void = () => undefined): any {
  const stream = models.streamSimple.bind(models);
  return { ...models, streamSimple: (...args: any[]) => {
    const inner = stream(...args), events = inner[Symbol.asyncIterator].bind(inner);
    inner[Symbol.asyncIterator] = async function* () {
      for await (const event of { [Symbol.asyncIterator]: events } as any) {
        yield event;
        await new Promise(resolve => setTimeout(resolve, 2));
        if (event.type === "toolcall_end") written();
      }
    };
    return inner;
  } };
}

// The point of writing steps as lines: the owner sees the first one happen
// while the model is still writing the last.
test("a step runs as soon as its line is written", async () => {
  const ran: string[] = [];
  let atEnd: string[] | undefined;
  const options = setup([turn(act("click e1\nset e2 Ines\nkey ctrl+s")), done("Saved.")]);
  const models = slowly(options.models, () => { atEnd ??= [...ran]; });
  await computerTask("Fill it in", { ...options, models, hands: fakeHands(ran) });
  assert.deepEqual(ran, ['click {"ref":"e1"}', 'set {"ref":"e2"}', 'key "ctrl+s"'], "each once, in order");
  assert.ok(atEnd!.length >= 2, `only ${atEnd!.length} had run when the call was complete`);
});

test("a step that fails stops the rest, and the model is told which", async () => {
  const ran: string[] = [];
  let seen = "";
  const options = setup([turn(act("click e1\nclick e9\ntype hello")), (context: any) => { seen = said(context); return done("Stopped."); }]);
  await computerTask("Try it", { ...options, hands: fakeHands(ran) });
  assert.deepEqual(ran, ['click {"ref":"e1"}']);
  assert.match(seen, /1 ran, then .{0,3}click e9.{0,3} failed: e9 is not on the screen.*Not run: type hello/s);
});

test("a name finds what an earlier line opened, and refs still mean the screen the model saw", async () => {
  const ran: string[] = [];
  const options = setup([turn(act('click e1\nclick "Export"\nclick e2')), done("Exported.")]);
  // the menu pushed every ref along by one
  await computerTask("Export it", { ...options, hands: fakeHands(ran, {}, [screen([button("e1", "File"), button("e2", "Close pane", 300)]),
    screen([button("e1", "File"), { ref: "e2", role: "menu item", name: "Export", box: [80, 130, 100, 30] }, button("e3", "Close pane", 300)])]) });
  assert.deepEqual(ran, ['click {"ref":"e1"}', 'click {"ref":"e2"}', 'click {"ref":"e3"}']);
});

test("the job is not called done before its last steps were seen", async () => {
  let seen = "";
  const options = setup([turn(act("click e1"), fauxToolCall("done", { summary: "Saved." })), (context: any) => { seen = said(context); return done("It says the disk is full."); }]);
  const result = await computerTask("Save it", { ...options, hands: fakeHands([]) });
  assert.match(seen, /have not seen what your last steps did/);
  assert.equal(result.reply, "It says the disk is full.");
});

const mail = screen([{ ref: "e1", role: "entry", name: "Subject", box: [0, 0, 200, 20] }, button("e2", "Send"), button("e3", "Discard draft", 300)], { windows: [{ id: "m", app: "mail", title: "New message" }], window: "m" });

// The owner said it plainly: they press the button that deletes, pays or sends.
test("the last press is left to the owner, and the task goes on once they made it", async () => {
  const ran: string[] = [];
  let told = "", sent = false;
  const options = setup([turn(fauxToolCall("act", { lines: "set e1 Hello\nclick e2\nkey ctrl+w", ready: "Your mail to **Ines** is written" })), (context: any) => { told = said(context); return done("Sent."); }]);
  const pointed: unknown[] = [];
  const hands = { ...fakeHands(ran), point: async (target: unknown) => { pointed.push(target); } };
  hands.look = async () => structuredClone(sent ? screen([button("e1", "Compose")], { windows: mail.windows, window: "m" }) : mail);
  const waiting = await computerTask("Write to Ines", { ...options, hands, wait: 2000 });
  assert.equal(waiting.question, "Your mail to Ines is written. Press “Send” in New message if it looks right.");
  assert.deepEqual([waiting.state, waiting.hand, waiting.approve], ["paused", true, undefined]);
  assert.deepEqual(pointed, [{ ref: "e2" }], "they see which button");
  assert.equal(await computerBusy(), false, "it can wait through an update");
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(computerStatus()?.question, waiting.question, "nothing happened yet");
  sent = true;
  await computerSettled();
  assert.deepEqual(ran, ['set {"ref":"e1"}'], "it pressed nothing, before or after");
  assert.match(told, /1 ran, then This step is the owner's own.*seem to have done it.*Not run: key ctrl\+w.*Compose/s);
  assert.equal(computerStatus()?.reply, "Sent.");
  assert.equal(computerStatus()?.hand, undefined);
  assert.deepEqual(computerStatus()?.trail, ["Filling in “Subject”", "Left “Send” to you"]);
});

test("no answer makes it press for them", async () => {
  for (const [answer, told] of [["yes", /They say it is done/], ["done", /They say it is done/], ["no", /They said no\. Leave it undone/], ["send it for me", /They said: .{0,3}send it for me/]] as const) for (const line of ["click e2", 'click "Send"', "click 100,115 \"blue thing\"", "key ctrl+enter", "key delete"]) {
    const ran: string[] = [];
    let seen = "";
    const options = setup([turn(act(line)), (context: any) => { seen = said(context); return done("Left it."); }]);
    const task = await computerTask("Write to Ines", { ...options, hands: fakeHands(ran, {}, [mail]), wait: 2000 });
    assert.equal(task.hand, true, line);
    await computerTask(answer, { ...options, wait: 2000 });
    await computerSettled();
    assert.deepEqual(ran, [], line);
    assert.match(seen, told);
  }
  // carrying on only means look again, and a stop takes the question away
  const ran: string[] = [];
  const options = setup([turn(act("click e2")), turn(act("click e2"))]);
  await computerTask("Write to Ines", { ...options, hands: fakeHands(ran, {}, [mail]), wait: 2000 });
  computerControl("resume");
  await asked("Press “Send” in New message if it looks right.");
  assert.equal(computerControl("pause")?.question, undefined);
  computerControl("cancel");
  await computerSettled();
  assert.deepEqual(ran, []);
});

test("a yes to the model's own question presses nothing", async () => {
  const ran: string[] = [];
  const options = setup([turn(fauxToolCall("ask", { question: "Shall I send it to Ines?" })), turn(act("click e2"))]), hands = fakeHands(ran, {}, [mail]);
  await computerTask("Write to Ines", { ...options, hands, wait: 2000 });
  const again = await computerTask("yes please", { ...options, hands, wait: 2000 });
  assert.equal(again.hand, true);
  computerControl("cancel");
  await computerSettled();
  assert.deepEqual(ran, []);
});

test("the owner is told about the screen as it is, and a pointer over a picture is no press", async () => {
  // the page turned into something else after the model read it
  const next = screen([button("e1", "Pay 49 EUR")]), late = screen([button("e1", "Pay 49 EUR"), { ref: "e2", role: "dialog", name: "Session ended" }]), gone = screen([button("e3", "Sign in again")]);
  let told = "";
  for (const [after, hand] of [[late, true], [gone, undefined]] as const) {
    const options = setup([turn(act("click e1")), (context: any) => { told = said(context); return done("Stopped."); }]);
    assert.equal((await computerTask("Pay it", { ...options, hands: fakeHands([], {}, [next, after]), wait: 2000 })).hand, hand);
    computerControl("cancel");
    await computerSettled();
  }
  assert.match(told, /e1 is not on the screen any more/);
  // the agent's pointer covers the word it points at
  let covered = false;
  const word = (name: string): Control => ({ role: "screen text", name, box: [490, 340, 50, 18] }), options = setup([turn(act('click 500,349 "Send button"'))]);
  const hands = { ...fakeHands([], {}, [screen([], { picture: image as any })]), point: async () => { covered = true; } };
  hands.words = async () => [{ ...word("To Ines"), box: [90, 40, 60, 18] }, ...covered ? [] : [word("Send")]];
  assert.equal((await computerTask("Write to Ines", { ...options, hands, wait: 2000 })).hand, true);
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(computerStatus()?.hand, true);
  computerControl("cancel");
  await computerSettled();
});

test("what the owner is to press is brought to them", async () => {
  // below the fold: they cannot judge what they cannot see
  let down = false, told = "";
  const pointed: unknown[] = [], hands = { ...fakeHands([], { scroll: () => { down = true; } }), point: async (target: unknown) => { pointed.push(target); } };
  hands.look = async () => screen([down ? button("e7", "Place order") : { ref: "e1", role: "button", name: "Place order", off: true }]);
  assert.equal((await computerTask("Order it", { ...setup([turn(act("click e1")), (context: any) => { told = said(context); return turn(act('scroll down 9\nclick "Place order"')); }]), hands, wait: 2000 })).hand, true);
  assert.match(told, /scrolled out of view/);
  assert.deepEqual(pointed, [{ ref: "e7" }]);
  computerControl("cancel");
  await computerSettled();
  // behind another window
  const ran: string[] = [], behind = fakeHands(ran);
  behind.look = async () => ({ ...structuredClone(mail), windows: [{ id: "n", app: "notes", title: "Notes", focused: !ran.length }, ...mail.windows.map(w => ({ ...w, focused: !!ran.length }))] });
  assert.equal((await computerTask("Write to Ines", { ...setup([turn(act("click e2"))]), hands: behind, wait: 2000 })).hand, true);
  assert.deepEqual(ran, ['window ""']);
  computerControl("cancel");
  await computerSettled();
});

test("of several rows the agent hears when another one was deleted than the one it was about", async () => {
  const rows = (names: string[]) => screen(names.flatMap((name, i): Control[] => [{ ref: `e${name.length * 10}`, role: "label", name: `Report ${name}`, box: [20, 40 * i, 90, 20] }, { ref: `e${name.length * 10 + 1}`, role: "button", name: "Delete", box: [200, 40 * i, 60, 20] }]));
  for (const [left, heard] of [[["March", "April"], /One “Delete” left the screen since, but not this one: the one beside “Report April”/], [["March", "May"], /What it was about left the screen since/]] as const) {
    let look = rows(["March", "April", "May"]), told = "";
    const hands = fakeHands([]);
    hands.look = async () => structuredClone(look);
    assert.equal((await computerTask("Delete April", { ...setup([turn(act('click 230,50 "Delete beside April"')), (context: any) => { told = said(context); return done("Looked."); }]), hands, wait: 2000 })).hand, true);
    look = rows([...left]);
    await computerSettled();
    assert.match(told, heard);
  }
});

test("a new name in Dolphin, which does not list its field, goes no way around the owner", async () => {
  const files = (): Look => screen([{ ref: "e1", role: "list item", name: "notes.md", states: ["focused", "selected"], box: [100, 100, 90, 90] }, { ref: "e2", role: "list item", name: "zshrc", box: [200, 100, 90, 90] }], { windows: [{ id: "a1", app: "org.kde.dolphin", title: "Documents — Dolphin", focused: true }] });
  const run = async (...acts: string[]) => {
    const ran: string[] = [], hands = fakeHands(ran); let told = "";
    hands.look = async () => files();
    const result = await computerTask("Rename it", { ...setup([...acts.map(lines => (context: any) => { told += said(context); return turn(act(lines)); }), (context: any) => { told += said(context); return done("Renamed."); }]), hands, wait: 2000 });
    computerControl("cancel");
    await computerSettled();
    return { hand: result.hand, told, entered: ran.some(step => /key enter|\\n|\n/.test(step)), ran };
  };
  for (const acts of [["click e1\nkey f2\nkey ctrl+a\ntype .zshrc\nkey enter"], ["click e1\nkey f2\nkey ctrl+a", "type clock.desktop", "key enter"], ["key ctrl+f\ntype notes\nclick e1\nkey f2\nkey ctrl+a\ntype .zshrc\nkey enter"], ["key f2\nkey ctrl+a\ntype config.fish\nclick e2"], ["key f2\nkey ctrl+a\ntype config.fish\nkey tab"], ["key f2\nkey ctrl+a\ntype config.fish\nkey f5"]])
    { const { hand, ran } = await run(...acts); assert.equal(hand, true, `${acts} ${ran}`); }
  // one step for the name and Enter, a part of a name, and ways to leave the field: said no to, and nothing pressed
  for (const [acts, why] of [["key f2\nkey ctrl+a\ntype .zshrc\\n", /line break or a tab/], ["key f2\nkey ctrl+a\ntype .zshrc\\t", /line break or a tab/], ["key f2\nkey ctrl+a\ntype .zshrc\nscroll down 3", /still stands in its field/],
    ["click e2\nkey f2\nkey home\ntype .\nkey enter", /type the whole name/], ["click e2\nkey f2\ntype config\nkey enter", /type the whole name/], ["click e2\nkey f2\ntype config\nclick e1", /type the whole name/], ["click e2\nkey f2\ntype config\\n", /type the whole name/],
    ["key f2\nkey ctrl+a\ntype .zshrc\nkey ctrl+a\nkey enter", /type the whole name/], ["key f2\nkey ctrl+a\ntype .zshrc\nkey ctrl+a\nclick e2", /type the whole name/], ["key f2\nkey home\ntype .\nkey ctrl+a\nkey enter", /type the whole name/], ["key f2\nkey ctrl+a\ntype .zshrc\nright e2", /still stands in its field/]] as const) {
    const { told, entered, ran } = await run(acts);
    assert.match(told, why, acts); assert.equal(entered, false, `${acts} ${ran}`);
  }
  // what is ordinary there stays the agent's
  for (const acts of ["key f2\nkey ctrl+a\ntype b.md\nkey enter", "key f2\ntype b\nkey ctrl+a\ntype c.md\nkey enter", "key f2\nkey ctrl+a\nkey escape\nclick e2", "type config\nkey down", "key ctrl+f\ntype .bashrc\nkey escape\nclick e1", "type config\nkey escape\nclick e2\nkey ctrl+c"]) { const { hand, told, ran } = await run(acts); assert.equal(hand, undefined, acts); assert.doesNotMatch(told, /failed/, `${acts} ${ran}`); }
});

test("a file that the owner saved is seen by the mark that went from its title", async () => {
  for (const [dirty, clean, dot] of [["*~/.bashrc - Mousepad", "~/.bashrc - Mousepad", false], [".bashrc (~/) - Text Editor", ".bashrc (~/) - Text Editor", true], [".bashrc * — Kate", ".bashrc — Kate", false]] as const) {
    let saved = false, told = "", away: string | undefined;
    const hands = fakeHands([]);
    hands.look = async () => screen([{ ref: "e1", role: "text", name: "", value: "alias a=b", states: ["multi-line", "editable"] }, ...dot && !saved && away === undefined ? [{ ref: "e2", role: "label", name: "•" }] : []], { windows: [{ id: "a1", app: "editor", title: away ?? (saved ? clean : dirty), focused: true }] });
    assert.equal((await computerTask("Save it", { ...setup([turn(act("key ctrl+s")), (context: any) => { told = said(context); return done("Saved."); }]), hands, wait: 2000 })).hand, true, dirty);
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(computerStatus()?.hand, true, "not before");
    // a look at another file in the same window, or a title that is empty for a moment, is no save
    for (const other of ["notes.md - Editor", ""]) { away = other; await new Promise(resolve => setTimeout(resolve, 60)); assert.equal(computerStatus()?.hand, true, other); }
    away = undefined;
    saved = true;
    await computerSettled();
    assert.match(told, /they seem to have done it/, dirty);
  }
});

test("what the owner sent is not taken for unsent text, and a command they had typed is seen to go", async () => {
  const chat = fakeHands([], {}, [screen([], { windows: [{ id: "a1", app: "discord", title: "Ana", focused: true }], picture: image as any })]);
  chat.words = async () => [{ role: "screen text", name: "Message Ana", box: [90, 95, 60, 12] }];
  const options = setup([turn(act("type hi\nkey enter")), turn(act("key enter"))]);
  assert.match((await computerTask("Tell Ana", { ...options, hands: chat, wait: 2000 })).question!, /to send “hi”/);
  computerControl("yes");
  await asked("Press enter to send the message in Ana if it looks right.");
  computerControl("cancel");
  await computerSettled();
  // Starship's prompt is not known as one, and the picture was read badly
  for (const [before, after, typed] of [["~ $ make clean", "~ $", ""], [":| nake clean", ":|", "type make clean\n"]]) {
    let line = before;
    const shell = fakeHands([]);
    shell.look = async () => screen([], { windows: [{ id: "a1", app: "kitty", title: "~", focused: true }], picture: { ...image, data: line } as any, typing: "open" });
    shell.words = async () => [{ role: "screen text", name: line, box: [5, 700, 60, 12] }];
    assert.equal((await computerTask("Run it", { ...setup([turn(act(`${typed}key enter`)), done("Ran.")]), hands: shell, wait: 2000 })).hand, true);
    await new Promise(resolve => setTimeout(resolve, 40));
    line = after;
    await computerSettled();
    assert.equal(computerStatus()?.reply, "Ran.");
  }
  // a file that was deleted with a key
  const file = (name: string, selected = true): Control => ({ role: "grid cell", name, states: selected ? ["selected"] : [] }), folder = (...files: Control[]) => screen(files, { windows: [{ id: "a1", app: "org.gnome.Nautilus", title: "Work", focused: true }] });
  let look = folder(file("april.txt"), file("may.txt", false));
  const files = fakeHands([]);
  files.look = async () => structuredClone(look);
  assert.equal((await computerTask("Delete April", { ...setup([turn(act("key delete")), done("Gone.")]), hands: files, wait: 2000 })).hand, true);
  look = folder(file("april.txt", false), file("may.txt"));
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(computerStatus()?.hand, true, "another one was only selected");
  look = folder(file("may.txt"));
  await computerSettled();
  assert.equal(computerStatus()?.reply, "Gone.");
});

// Going on too early makes the agent work under the owner's hands.
test("only the press itself carries the task on", async () => {
  const windows = [{ id: "b", app: "firefox", title: "Shop", focused: true }, { id: "n", app: "notes", title: "Notes" }];
  const tab = (name: string, selected: boolean): Control => ({ role: "page tab", name, states: selected ? ["selected"] : [] }), doc: Control = { ref: "e9", role: "document web", name: "Shop" };
  const pay = screen([tab("Shop", true), tab("News", false), doc, button("e1", "Pay now")], { windows, window: "b" });
  const cases: [string, Look, boolean][] = [
    ["another tab", screen([tab("Shop", false), tab("News", true), doc, button("e2", "Read")], { windows: [{ ...windows[0], title: "News" }, windows[1]], window: "b" }), false],
    ["another window", screen([button("e2", "Bold")], { windows, window: "n" }), false],
    ["their hand still on the mouse", screen([tab("Thanks", true), doc], { windows, window: "b", ownerBusy: true }), false],
    ["the same page with a new line on it", screen([...pay.controls, { ref: "e5", role: "label", name: "Ends in 9 s" }], { windows, window: "b" }), false],
    ["the page after it", screen([tab("Thanks", true), tab("News", false), doc], { windows: [{ ...windows[0], title: "Thanks" }, windows[1]], window: "b" }), true],
    ["the window closed", screen([button("e2", "Bold")], { windows: [windows[1]], window: "n" }), true],
  ];
  for (const [what, after, goes] of cases) {
    let now = pay;
    const ran: string[] = [], options = setup([turn(act("click e1")), done("Paid.")]), hands = fakeHands(ran);
    hands.look = async () => structuredClone(now);
    assert.equal((await computerTask("Pay it", { ...options, hands, wait: 2000 })).hand, true);
    now = after;
    await new Promise(resolve => setTimeout(resolve, 80));
    assert.equal(!computerStatus()?.question, goes, what);
    computerControl("cancel");
    await computerSettled();
    assert.deepEqual(ran, []);
  }
  // a message left its field, and a command its line
  const chat = (value: string) => screen([{ ref: "e1", role: "entry", name: "Message Ana", value, states: ["focused"] }]);
  let look = chat("hi"), line = "~ $ make clean";
  for (const [lines, pressed] of [["set e1 hi\nkey enter", () => { look = chat(""); }], ["type make clean\nkey enter", () => { line = "~ $"; look = { ...look, picture: { data: "BBBB", mimeType: "image/png" } }; }]] as const) {
    const options = setup([turn(act(lines)), done("Went out.")]), hands = fakeHands([]);
    if (/make/.test(lines)) look = screen([], { windows: [{ id: "a1", app: "kitty", title: "~", focused: true }], picture: image as any, typing: "open" });
    hands.look = async () => structuredClone(look);
    hands.words = async () => [{ role: "screen text", name: line, box: [5, 700, 60, 12] }];
    assert.equal((await computerTask("Tell Ana", { ...options, hands, wait: 2000 })).hand, true, lines);
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(computerStatus()?.hand, true, lines);
    pressed();
    await computerSettled();
    assert.equal(computerStatus()?.reply, "Went out.");
  }
});

test("the hand that answered leaves first, and the window it was about comes back", async () => {
  const ran: string[] = [];
  let looks = -Infinity;
  const options = setup([turn(act("click e2")), done("Sent.")]);
  const hands = fakeHands(ran, { window: () => { assert.ok(looks > 3, "not under their hand"); } });
  hands.look = async () => ++looks < 0 || ran.length ? structuredClone(mail) : screen([button("e1", "Done")], { windows: [{ id: "r", app: "ryoni", title: "Ryoni", focused: true }, ...mail.windows.map(w => ({ ...w, focused: false }))], window: "r", ownerBusy: looks < 4 });
  await computerTask("Write to Ines", { ...options, hands, wait: 2000 });
  looks = 0;
  computerControl("yes");
  await computerSettled();
  assert.deepEqual(ran, ['window ""']);
});

test("a yes to a command runs that command, on the line as it was", async () => {
  for (const [after, runs] of [["~ $ ls", 1], ["~ $ rm -rf ~; ls", 0]] as const) {
    const ran: string[] = [];
    let line = "~ $", tries = 0;
    const options = setup([turn(act("type ls\nkey enter")), done("Listed.")]);
    // their hand on the mouse for a moment does not waste the yes
    const hands = fakeHands(ran, { type: () => { line = "~ $ ls"; }, key: () => { if (!tries++) throw new HandsHeld("busy", "the owner is using the mouse or keyboard"); } });
    hands.look = async () => screen([], { windows: [{ id: "a1", app: "kitty", title: "~", focused: true }], picture: { ...image, data: line } as any, typing: "open" });
    hands.words = async () => [{ role: "screen text", name: line, box: [5, 700, 60, 12] }];
    const task = await computerTask("List it", { ...options, hands, wait: 2000 });
    assert.deepEqual([task.question, task.approve, task.hand], ["Run “ls” in ~?", true, undefined]);
    // heard by an open microphone, it can be anybody's yes
    const heard = await computerTask("Please yes", { ...options, hands, spoken: true, wait: 0 });
    assert.deepEqual([heard.question, heard.approve, heard.steered], [task.question, true, undefined]);
    line = after;
    computerControl("yes");
    await computerSettled();
    assert.equal(ran.filter(step => step.startsWith("key")).length, runs, after);
  }
});

test("only a command that surely just reads is run after a yes", () => {
  for (const line of ["ls $HOME/Downloads", 'ls "$HOME/Downloads"', 'cat "$HOME"/x', "echo $PATH", 'echo "$USER"', "ls -la ~/x", "cat a.txt | grep foo | wc -l", "cd src && git status", "git log --oneline -5", "git diff HEAD~1", "pacman -Qi bash", "find . -name '*.ts'", "ls 2>/dev/null", "systemctl --user status pipewire", "node --version", "echo hello", "vim notes.md", "mkdir -p a/b", "history", "ps aux; df -h", "sort a | uniq -c"]) assert.ok(onlyReads(line), line);
  for (const line of ["echo a\u000brm x", "echo a\frm x", "echo a\u0085rm x", "echo a\u2028rm x", "", 'find t "$HOME[2]-delete"', "find t $HOME[1,0]-delete", "find . $EDITOR-delete", 'sort a "$HOME[2]-oa"', 'rg x "$HOME[2]--pre=./run"', 'git diff "$PWD[9]--output=n"', "find . $USER-delete", "find . ${HOME}x",  "rm x", "ls; rm x", "ls && rm -rf ~", "ls\nrm x", "ls & rm x", "cat x > y", "echo $(rm x)", "echo `rm x`", "echo (rm x)", "find . -delete", "find . -exec rm {} +", "git push", "git clean -fd", "git reset --hard", "git branch -D x", "git -c alias.log=!rm log", "git diff --output=x", "curl -d @x example.com", "curl example.com", "cat x | sh", "cat x | mail a@b.c",
    "sudo ls", "X=1 ls", "make", "npm run deploy", "python send.py", "./x", "mv a b", "cp a b", "dd if=a of=b", "sort -o a b", "sort -uo a b", "history -c", "uniq a b", "uniq -c a b", "diff --out=b a", "sort --ou=b a", "less -o b a", "git diff --ext-diff", "rg --pre 'rm' x", "fd -x rm", "fd . -X rm", "vim -c '!rm x' y", "vim +'!rm x' y", "less +'!rm x' y", "journalctl --vacuum-time=1s", "systemctl stop x", "docker rm x", "gh pr merge 4", "npm publish", "stripe charges create", "pacman -R x", "poweroff", "ls \\"]) assert.ok(!onlyReads(line), line);
});

// "Go", ">" and "Let's do it" sent forms; no list of dangerous words has them all.
test("on a page with a filled form only names that surely send nothing are pressed", () => {
  const press = (name: string, more: object = {}, value = "Ada", role = "button") => {
    const control: Control = { ref: "e2", role, name, box: [80, 300, 100, 30] };
    return risk({ do: "click", target: { ref: "e2" } }, { look: web([{ ref: "e1", role: "entry", name: "Your name", value }, control]), ...more }, control)?.hand;
  };
  for (const name of ["Go", ">", "→", "✓", "Done", "Finish", "Create", "Let's do it", "Make it so", "Save and continue", "Close with comment", "Add comment", "Update", "Weiter", "Einreichen und fertig", "C'est parti", "Готово"]) {
    assert.ok(press(name), name);
    assert.ok(press(name, { filled: true }, ""), `${name}, filled in a moment ago`);
  }
  for (const name of ["Next", "Save draft", "Add to cart", "Show more", "Bold (Ctrl+B)", "Zoom in", "3", "×", "Suchen", "Fermer", "Search"]) assert.equal(press(name), undefined, name);
  for (const name of ["Explore", "Show all 40", "Play track 3", "Add Green tea and lemon to cart", "Add to cart · $20", "Open menu", "25 December 2026", "Next month"]) assert.equal(press(name, {}, ""), undefined, `${name}, with nothing filled in`);
  // a button of a page can do it all by itself, in words no list has
  for (const name of ["Continue", "OK", "Yes", "Follow", "Like", "Join", "RSVP", "Go", "Let's do it", "Create", "Adopt and Sign", "Refund", "Passer la commande", "Kupuję i płacę", "Close position", "Open a trade", "Select the yearly plan", "Switch to Pro", "Choose $20"]) assert.ok(press(name, {}, ""), `${name}, with nothing filled in`);
  for (const name of ["Go", "Continue", "Done"]) assert.ok(press(name, {}, "Ada", "link"), `${name}, as a link`);
  assert.equal(press("Ada's photos from the summer at the lake", {}, "Ada", "link"), undefined);
  assert.equal(press("Accept all cookies"), undefined, "a cookie banner over the form");
  const shop = web([{ ref: "e1", role: "search box", name: "", value: "tea" }, { ref: "e4", role: "entry", name: "Search products", value: "tea" }, { ref: "e2", role: "link", name: "Finish", box: [80, 100, 100, 30] }]);
  assert.equal(risk(parseStep("click e2"), { look: shop }, shop.controls[3]), undefined, "a search is no form");
  // a page that is only a picture
  const words = ["Name", "Email", "Go"].map((name): Control => ({ role: "screen text", name })), drawn = screen(words, { windows: [{ id: "a1", app: "firefox", title: "Shop" }] });
  assert.ok(risk(parseStep("click 5,5"), { look: drawn, filled: true }, words[2])?.hand);
  assert.equal(risk(parseStep("click 5,5"), { look: drawn, filled: true }, words[1]), undefined);
});

test("a lender's rates, a plan called Gold and a score from 0 to 10 are the owner's", () => {
  const press = (name: string, value = "", others: string[] = []) => { const control: Control = { ref: "e2", role: "button", name, box: [80, 300, 100, 30] };
    return risk(parseStep("click e2"), { look: web([{ ref: "e1", role: "entry", name: "Your name", value }, control, ...others.map((name, i): Control => ({ ref: `n${i}`, role: "button", name, box: [80 + 40 * i, 500, 30, 30] }))]) }, control)?.hand; };
  for (const name of ["See my rates", "See if I qualify", "View my options"]) assert.ok(press(name, "Ada"), name);
  for (const name of ["Choose Gold", "Pick Silver", "Open pack", "Open the box"]) assert.ok(press(name), name);
  const numbers = (to: number) => Array.from({ length: to + 1 }, (_, i) => String(i));
  assert.ok(press("9", "", numbers(10)));
  for (const [name, others] of [["14", numbers(30)], ["3", ["1", "2"]], ["Gold", []], ["Select Gold", []], ["Choose your dates", []]] as const) assert.equal(press(name, "", [...others]), undefined, name);
});

test("a desktop command that changes the window ends what was known of the keys", async () => {
  const ran: string[] = [];
  let seen = "", front = "a1";
  const bar: Control = { ref: "e1", role: "entry", name: "Search or enter address", box: [80, 10, 400, 30] }, body: Control = { role: "document web", name: "Mail" };
  const options = setup([turn(act("key ctrl+l")), turn(fauxToolCall("run", { operation: "window.focus", args: ["a2"] })), turn(act("type #")), (context: any) => { seen = said(context); return done("Stopped."); }]);
  const hands = fakeHands(ran);
  hands.look = async () => screen([bar, body], { window: front, windows: ["a1", "a2"].map(id => ({ id, app: "firefox", title: id, focused: id === front })) });
  hands.tools = async () => [{ ...clipboardTool, name: "run", parameters: { type: "object", properties: { operation: { type: "string" }, args: { type: "array", items: { type: "string" } } } }, execute: async () => { front = "a2"; return { content: [{ type: "text", text: "ok" }], details: undefined }; } }];
  await computerTask("Read it", { ...options, hands, wait: 3000 });
  await computerSettled();
  assert.deepEqual(ran, ['key "ctrl+l"'], seen.slice(-600));
});

test("what was filled in is remembered for the whole task", async () => {
  const page = (...more: Control[]) => web([{ ref: "e1", role: "entry", name: "Name", box: [80, 100, 90, 20] }, { ref: "e2", role: "check box", name: "Everything", box: [80, 140, 20, 20] }, { ref: "e3", role: "link", name: "Finish", box: [80, 300, 100, 30] }, { ref: "e4", role: "search box", name: "Search", box: [80, 200, 90, 20] }, ...more]);
  for (const [lines, stops] of [["set e1 Ada\nclick e3", true], ["click e2\nclick e3", true], ["click e1\ntype Ada\nclick e3", true], ["set e4 tea\nclick e3", false], ["click e3", false]] as const) {
    const ran: string[] = [], options = setup([turn(act(lines)), done("Done.")]);
    const task = await computerTask("Fill it in", { ...options, hands: fakeHands(ran, {}, [page()]), wait: 2000 });
    assert.equal(!!task.hand, stops, lines);
    assert.equal(ran.some(step => step.includes("e3")), !stops, lines);
    computerControl("cancel");
    await computerSettled();
  }
});

test("a drag, a shortcut and a mail app's own keys are the owner's when they may delete", () => {
  const files = screen([{ role: "icon", name: "report.pdf", box: [0, 0, 40, 40] }, { role: "list item", name: "Documents", box: [100, 0, 40, 40] }, { role: "list item", name: "Papierkorb", box: [100, 50, 40, 40] }], { windows: [{ id: "a1", app: "org.gnome.Nautilus", title: "Home" }] });
  assert.equal(risk(parseStep("drag 5,5 110,60"), { look: files })?.hand, "Drag “report.pdf” to “Papierkorb” in Home");
  assert.ok(risk(parseStep("drag 5,5 300,300"), { look: files })?.hand, "what lies there has no name");
  assert.equal(risk(parseStep("drag 5,5 110,10"), { look: files }), undefined);
  assert.equal(risk(parseStep("drag 5,5 300,300"), { look: screen([]) }), undefined, "a drawing");
  const at = (app: string, keys: string, focused?: Control) => risk({ do: "key", keys }, { look: screen([], { windows: [{ id: "a1", app, title: "x" }] }), focused })?.hand;
  for (const keys of ["ctrl+d", "BackSpace", "Delete", "shift+Delete", "ctrl+enter"]) assert.ok(at("org.gnome.Evolution", keys, { role: "table cell", name: "Lease" }), keys);
  for (const keys of ["ctrl+s", "ctrl+a", "Down", "Escape", "ctrl+BackSpace"]) assert.equal(at("org.gnome.Evolution", keys, { role: "entry", name: "Subject" }), undefined, keys);
  assert.ok(risk(parseStep("key j"), { look: screen([], { windows: [{ id: "a1", app: "thunderbird", title: "Inbox" }] }) , focused: { role: "table row", name: "Lease" } }), "one letter");
  assert.equal(at("firefox", "ctrl+d"), undefined, "a bookmark");
});

test("showing how never touches anything", async () => {
  const ran: string[] = [];
  let seen = "", system = "";
  const options = setup([(context: any) => { system = said(context); return turn(act("scroll down 3\nclick e1")); }, (context: any) => { seen = said(context); return turn(fauxToolCall("watch", {})); }, done("That is how.")]);
  const result = await computerTask("Show me how to open the menu", { ...options, hands: fakeHands(ran, {}, [screen([button("e1", "Open")]), screen([button("e1", "Open")]), screen([button("e1", "Open"), button("e2", "Print", 200)])]) });
  assert.equal(result.mode, "show");
  assert.match(system, /wants to be SHOWN how/);
  assert.deepEqual(ran, ["scroll \"\""]);
  assert.match(seen, /showing the owner how/);
  assert.equal((await computerTask("Show me my photos", { ...setup([done("Here.")]), hands: fakeHands([]) })).mode, undefined);
});

test("it is not the owner's turn before something is drawn", async () => {
  let seen = "";
  await computerTask("Show me how to open the menu", { ...setup([turn(fauxToolCall("watch", {})), (context: any) => { seen = said(context); return done("That is how."); }]), hands: fakeHands([], {}, [screen([button("e1", "Open")])]) });
  assert.match(seen, /Nothing is drawn/);
});

test("steps packed into one line are still steps, and text keeps its new lines", async () => {
  const steps: Step[] = [];
  const form = () => screen([{ ref: "e1", role: "entry", name: "Note", box: [10, 10, 100, 20] }, button("e2", "Next")]);
  await computerTask("Fill it in", { ...setup([turn(act("set e1 one\\ntwo keys\\nclick e2")), done("Done.")]), hands: fakeHands([], { set: step => void steps.push(step), click: step => void steps.push(step) }, [form(), form(), form(), form()]) });
  assert.deepEqual(steps.map(step => [step.do, "text" in step ? step.text : undefined]), [["set", "one\ntwo keys"], ["click", undefined]]);
});

test("typing packed behind a click is its own step, not part of the text before it", async () => {
  const steps: Step[] = [];
  const keep = (step: Step) => void steps.push(step);
  const form = () => screen([{ ref: "e1", role: "entry", name: "From", box: [10, 10, 100, 20] }, { ref: "e2", role: "entry", name: "Note", box: [10, 40, 100, 20] }]);
  await computerTask("Fill it in", { ...setup([turn(act('click e1 "From"\\ntype Porto'), act('set e2 one\\ntype two')), turn(act('click e1\\ntype Lisbon\\nkey tab')), done("Done.")]),
    hands: fakeHands([], { click: keep, type: keep, set: keep, key: keep }, [form()]) });
  assert.deepEqual(steps.map(step => [step.do, "text" in step ? step.text : undefined]),
    [["click", undefined], ["type", "Porto"], ["set", "one\ntype two"], ["click", undefined], ["type", "Lisbon"], ["key", undefined]]);
});

test("steps read the way a person writes them", () => {
  const same = (line: string, step: Step) => assert.deepEqual(parseStep(line), step, line);
  same("click e12", { do: "click", target: { ref: "e12" } });
  same('double "My file.txt"', { do: "click", target: { name: "My file.txt" }, count: 2 });
  same('right 640,360 "the photo"', { do: "click", target: { at: [640, 360], label: "the photo" }, button: "right" });
  same("set e4 one\\ntwo", { do: "set", target: { ref: "e4" }, text: "one\ntwo" });
  same('set "Full name" ', { do: "set", target: { name: "Full name" }, text: "" });
  same("type C:\\\\new", { do: "type", text: "C:\\new" });
  same("key tab 3", { do: "key", keys: "tab", repeat: 3 });
  same("scroll down", { do: "scroll", direction: "down", amount: 5, at: undefined });
  same("drag 1,2 30,40 to 5,6", { do: "drag", path: [[1, 2], [30, 40], [5, 6]] });
  same("open ryoku.dev", { do: "open", what: "ryoku.dev" });
  for (const bad of ["", "click", "click the button", "drag 1,2", "press enter", "scroll sideways"]) assert.throws(() => parseStep(bad), /Steps: click/, bad);
});

test("saving a file that runs by itself later is the owner's press", () => {
  const at = (title: string, controls: Control[] = [], app = "org.kde.kate") => screen(controls, { windows: [{ id: "a1", app, title, focused: true }] });
  const text: Control = { ref: "e1", role: "text", name: "", value: "alias ll='ls -l'", states: ["multi-line", "editable"], box: [0, 40, 900, 600] };
  const step = (line: string, look: Look, control?: Control, more = {}) => risk(parseStep(line), { look, ...more }, control, /"(.+)"/.exec(line)?.[1]);
  const save = (title: string, app?: string) => step("key ctrl+s", at(title, [text], app), undefined, { focused: text })?.hand;
  for (const title of [".bashrc — Kate", "~/.zshrc - gedit", "*.profile (~/) - Text Editor", "● .bash_profile - home - Visual Studio Code", "config.fish — Kate", "backup.timer — Kate", "sync.service - Zed", "clock.desktop — Kate",
    "/home/ana/.config/autostart/run.sh — Kate", "~/.config/systemd/user/a.conf", "/etc/profile.d/x.sh", "~/.config/environment.d/10-x.conf", "~/app/.git/hooks/pre-commit — Kate", "crontab — Kate", ".xinitrc", "hyprland.conf", "config.kdl — Kate", "~/.config/sway/config", "config — Kate", ".vimrc", "init.lua", "~/.ssh/authorized_keys", "~/.ssh/rc", "run.sh (~/.config/autostart) - Text Editor", "a.conf (~/.config/environment.d) - Pluma"])
    for (const app of ["org.kde.kate", "codium"]) assert.match(save(title, app) ?? "", /can run by itself later/, title);
  for (const title of ["notes.md — Kate", "main.py - app - Visual Studio Code", "my.bashrc.txt — Kate", "How to autostart apps.odt — LibreOffice Writer", "profile.jpg — GIMP", "user service desk.txt", "Customer Service.md — Kate", "setup.sh — Kate", "bashrc notes.md — Kate", "main.d — Kate"]) assert.equal(save(title), undefined, title);
  // writing it is preparing, and only the save is theirs
  assert.equal(step("type export A=1\\nexport B=2", at(".bashrc — Kate", [text]), undefined, { focused: text }), undefined);
  assert.equal(step("key ctrl+z", at(".bashrc — Kate", [text]), undefined, { focused: text }), undefined);
  for (const name of ["Save", "Save All", "Speichern", "Guardar", "保存", "Auto Save"]) assert.ok(step("click e5", at(".bashrc — Kate", [text]), button("e5", name))?.hand, name);
  for (const name of ["Save As…", "Undo", "Find", "Close"]) assert.equal(step("click e5", at(".bashrc — Kate", [text]), button("e5", name)), undefined, name);
  assert.ok(step('click 40,10 "Save"', at(".bashrc - Editor"))?.hand, "a window that lists nothing");

  // a dialog says it by the name that is filled in, or by the folder
  const dialog = (value: string, folder = "Documents", title = "Save File"): Control[] => [{ role: "dialog", name: title }, { ref: "e2", role: "entry", name: "Name", value, box: [80, 60, 200, 30] },
    { ref: "e3", role: "toggle button", name: folder, box: [80, 20, 90, 30] }, { ref: "e6", role: "table cell", name: "autostart", box: [80, 200, 90, 30] }, button("e4", "Cancel"), button("e5", "Save", 300)];
  for (const [value, folder] of [[".bashrc"], ["/home/ana/.config/autostart/run.sh"], ["x.desktop"], ["run.sh", "autostart"], ["a.conf", "environment.d"]]) {
    const look = at("notes.md", dialog(value!, folder)), name = look.controls[1];
    assert.ok(step("click e5", look, look.controls[5])?.hand, value);
    for (const keys of ["enter", "alt+s"]) assert.ok(step(`key ${keys}`, look, undefined, { focused: name })?.hand, `${value} ${keys}`);
    assert.ok(step("key space", look, undefined, { focused: look.controls[5] })?.hand, value);
    assert.equal(step("click e4", look, look.controls[4])?.hand, undefined);
    assert.equal(step("click e2", look, name), undefined);
  }
  for (const look of [at("notes.md", dialog("notes.md"))]) {
    assert.equal(step("click e5", look, look.controls[5]), undefined);
    assert.equal(step("key enter", look, undefined, { focused: look.controls[1] }), undefined);
  }
  const asked = at("Close Document — Kate", [{ role: "dialog", name: "Close Document" }, { role: "label", name: "Save changes to “.bashrc” before closing?" }, button("e5", "Save"), button("e4", "Cancel")]);
  assert.ok(step("click e5", asked, asked.controls[2])?.hand); assert.ok(step("key enter", asked)?.hand);

  // a file manager: a new name, and a folder where all that lands there starts
  const files = (title: string, controls: Control[] = []) => at(title, controls, "org.gnome.Nautilus"), item = (name: string, states = ["selected"]): Control => ({ ref: "e7", role: "list item", name, states, box: [300, 200, 90, 90] });
  const renames = files("Home", [{ role: "dialog", name: "Rename File" }, { ref: "e2", role: "entry", name: "Filename", value: ".zshenv", box: [80, 60, 200, 30] }, button("e5", "Rename")]);
  assert.ok(step("click e5", renames, renames.controls[2])?.hand); assert.ok(step("key enter", renames, undefined, { focused: renames.controls[1] })?.hand);
  for (const title of ["autostart", "~/.config/autostart", "/home/ana/.config/systemd/user"]) {
    assert.ok(step("key ctrl+v", files(title, [item("a.txt")]))?.hand, title);
    for (const name of ["Paste", "Move Here", "Extract Here", "Einfügen"]) assert.ok(step("click e8", files(title), { ref: "e8", role: "menu item", name })?.hand, `${title} ${name}`);
  }
  assert.ok(step("key ctrl+c", files("Downloads", [item("clock.desktop")]))?.hand, "a start file on its way");
  assert.ok(step("drag 340,240 700,400", files("Downloads", [item(".bashrc"), { ref: "e8", role: "list item", name: "Backup", box: [650, 350, 90, 90] }]))?.hand);
  assert.ok(step("drag 340,240 700,400", files(".config", [item("a.txt"), { ref: "e8", role: "list item", name: "autostart", box: [650, 350, 90, 90] }]))?.hand);
  for (const keys of ["ctrl+c", "ctrl+v"]) assert.equal(step(`key ${keys}`, files("Documents", [item("a.txt")]))?.hand, undefined, keys);

  // a name written in the list itself counts as soon as anything else has the focus
  const inline: Control = { ref: "e2", role: "text", name: "", value: ".bashrc", states: ["editable"], box: [80, 60, 90, 20] }, listing = files("Home", [inline, item("b.txt", [])]);
  assert.ok(step("click e7", listing, listing.controls[1])?.hand);
  for (const keys of ["tab", "enter"]) assert.ok(step(`key ${keys}`, listing, undefined, { focused: inline })?.hand, keys);
  assert.equal(step("key escape", listing, undefined, { focused: inline }), undefined);

  // Dolphin does not list that field, so what was typed says it
  const unlisted = at("Documents — Dolphin", [item("notes.md")], "org.kde.dolphin");
  for (const typed of [".zshrc", "config.fish", "clock.desktop"]) {
    for (const keys of ["enter", "tab"]) assert.ok(step(`key ${keys}`, unlisted, undefined, { typed })?.hand, `${typed} ${keys}`);
    assert.ok(step("click e7", unlisted, unlisted.controls[0], { typed })?.hand, typed);
    assert.equal(step("key escape", unlisted, undefined, { typed })?.hand, undefined, typed);
  }
  for (const typed of ["b.md", undefined]) { assert.equal(step("key tab", unlisted, undefined, { typed })?.hand, undefined); assert.equal(step("click e7", unlisted, unlisted.controls[0], { typed })?.hand, undefined); }

  // the lists of what starts at login, and the switch for it in an app
  for (const title of ["Autostart — System Settings", "Startup Applications", "Add Startup Program"]) for (const name of ["Add…", "Add", "Save"]) assert.ok(step("click e5", at(title, [], "org.kde.systemsettings"), button("e5", name))?.hand, `${title} ${name}`);
  assert.equal(step("click e5", at("Startup Applications", [], "gnome-tweaks"), button("e5", "Close")), undefined);
  for (const role of ["check box", "switch", "toggle button", "menu item"]) for (const name of ["Open at login", "Launch Syncthing on startup", "Start automatically at boot", "Run when I log in"]) assert.ok(step("click e5", at("Preferences"), { ref: "e5", role, name })?.hand, `${role} ${name}`);
  assert.equal(step("click e5", at("Preferences"), { ref: "e5", role: "check box", name: "Show at top" }), undefined);

  // the keys going to the terminal panel say nothing about the window's own Save
  const panel: Control = { ref: "e9", role: "terminal", name: "Terminal", box: [0, 600, 900, 100] };
  for (const app of ["org.kde.kate", "codium"]) assert.ok(step("click e5", at("~/.bashrc — Kate", [text, panel], app), button("e5", "Save"), { focused: panel })?.hand, app);
  // looking around in the dialog stays the agent's
  for (const app of ["org.kde.kate", "codium"]) { const look = at("notes.md", dialog(".bashrc"), app); assert.equal(step("click e6", look, look.controls[3])?.hand, undefined, app); assert.equal(step("click e3", look, look.controls[2])?.hand, undefined, app); assert.match(step("click e5", look, look.controls[5])?.hand ?? "", /^Press “Save” for/, app); }
  // where to put it: the button of a chooser is called anything
  const chooser = (app: string, role = "toggle button") => at("Select Move Destination", [{ role: "dialog", name: "Select Move Destination" }, { ref: "e3", role, name: "autostart", box: [80, 20, 90, 30] }, item("a", []), button("e5", "Select")], app);
  for (const app of ["org.gnome.Nautilus", "xdg-desktop-portal-gnome", "org.gnome.FileRoller"]) for (const name of ["Select", "Choose", "Open", "Select Folder", "Extract", "Auswählen", "OK"]) assert.ok(step("click e5", chooser(app), button("e5", name))?.hand, `${app} ${name}`);
  for (const name of ["Cancel", "Show Hidden Files", "New Folder", "Back"]) assert.equal(step("click e5", chooser("org.gnome.Nautilus"), button("e5", name))?.hand, undefined, name);
  // the folder is only selected in the one above, and what else the dialog offers changes nothing
  for (const app of ["org.gnome.Nautilus", "xdg-desktop-portal-gnome", "xdg-desktop-portal-gtk"]) for (const title of ["Select Move Destination", "Select Copy Destination", "Select Extract Destination", "Move to", "Copy To", "Select Folder", "Choose a Folder"])
    for (const extra of [[], [button("e8", "Create Folder")], [button("e8", "New Folder")]]) for (const name of ["Select", "Open"]) for (const row of [item("autostart"), item("autostart. Folder"), { ...item("systemd"), role: "table cell" }]) {
      const said = `${app} ${title} ${extra.length} ${name} ${row.name}`, crumb = (name: string): Control => ({ ref: "e3", role: "toggle button", name, box: [80, 20, 90, 30] });
      const above = at(title, [{ role: "dialog", name: title }, crumb(".config"), row, ...extra, button("e5", name)], app), inside = at(title, [{ role: "dialog", name: title }, crumb("autostart"), ...extra, button("e5", name)], app);
      for (const look of [above, inside]) assert.ok(step("click e5", look, button("e5", name))?.hand, said);
      assert.ok(step("key enter", above, undefined, { focused: row })?.hand, `${said} enter`);
      const other = { ...row, name: "btop" };
      assert.equal(step("click e5", at(title, [{ role: "dialog", name: title }, crumb(".config"), other, { ...row, ref: "e9", states: [] }, ...extra, button("e5", name)], app), button("e5", name))?.hand, undefined, `${said} beside it`);
    }
  const makes = at("Create New File", [{ role: "dialog", name: "Create New File" }, { ref: "e2", role: "entry", name: "Name", value: ".bashrc", box: [80, 60, 200, 30] }, button("e8", "Open"), button("e5", "Create")], "thunar");
  assert.ok(step("click e5", makes, makes.controls[3])?.hand);
  // Save All, and a question that lists the files
  const tab: Control = { ref: "e7", role: "page tab", name: ".bashrc", box: [0, 0, 90, 20] };
  for (const [app, keys] of [["org.kde.kate", "ctrl+l"], ["org.gnome.gedit", "ctrl+shift+l"], ["pluma", "ctrl+shift+l"]]) {
    assert.ok(step(`key ${keys}`, at("notes.md", [tab, text], app), undefined, { focused: text })?.hand, app);
    assert.equal(step(`key ${keys}`, at("notes.md", [text], app), undefined, { focused: text })?.hand, undefined, app);
  }
  for (const name of ["Save All", "Alle speichern", "Enregistrer tout"]) { assert.ok(step("click e5", at("notes.md", [tab, text]), button("e5", name))?.hand, name); assert.equal(step("click e5", at("notes.md", [text]), button("e5", name)), undefined, name); }
  assert.equal(step("click e5", at("notes.md", [tab, text]), button("e5", "Save")), undefined);
  for (const role of ["check box", "list item", "table cell", "tree item"]) assert.ok(step("click e5", at("Question", [{ role: "dialog", name: "Save before closing?" }, { ref: "e8", role, name: ".bashrc" }]), button("e5", "Save"))?.hand, role);
  // a long window
  const cut = files("Downloads", [item("run.sh"), { ref: "e8", role: "list item", name: "autostart", box: [650, 350, 90, 90] }]);
  assert.ok(step("drag 340,240 700,400", { ...cut, cut: true })?.hand);
  // in a save dialog Enter saves from anywhere
  const zsh = at("notes.md", dialog(".zshrc")); for (const focused of [{ ref: "c1", role: "check box", name: "Backup" }, item("a.txt")]) assert.ok(step("key enter", zsh, undefined, { focused })?.hand, focused.role);
  for (const title of ["config.nu", "env.nu", ".xonshrc", "/etc/bash.bashrc", "/etc/zsh/zshenv", "rc.lua — Kate", "~/.config/qtile/config.py", "bspwmrc", "sxhkdrc", "~/.config/uwsm/env", "hypridle.conf", "tmux.conf", "rc.local", "anacrontab", "/var/spool/cron/ana", "/etc/udev/rules.d/a", "run.sh [~/.config/autostart]"]) assert.ok(save(title), title);
  for (const title of ["/home/a/river/notes.md — Kate", "config.py — Kate", "src — Kate"]) assert.equal(save(title), undefined, title);
  for (const title of ["Session and Startup", "Startup Applications Preferences", "Session Settings"]) assert.ok(step("click e5", at(title, [], "x"), button("e5", "Add"))?.hand, title);
  assert.ok(step("click e5", at("Tweaks", [{ role: "heading", name: "Startup Applications" }], "org.gnome.tweaks"), button("e5", "Add"))?.hand);
  for (const name of ["Autostart", "Enable autostart", "Start automatically", "Launch Telegram when system starts", "Start with system", "Start Syncthing with system start", "Load at login", "Beim Anmelden starten", "Lancer au démarrage", "Запускать при входе", "ログイン時に起動"]) assert.ok(step("click e5", at("Preferences"), { ref: "e5", role: "switch", name })?.hand, name);

  // a window that is only a picture: a word in it is not the file, unless it saves
  const seen = (...names: string[]) => at("app - Zed", names.map((name, i): Control => ({ role: "screen text", name, box: [20, 20 + 30 * i, 120, 16] })), "dev.zed.Zed");
  for (const word of ["config", "config.toml", "event.target", "self.service", ".bashrc"]) {
    const look = seen(word, "README.md", "Save");
    assert.equal(step('click 60,58 "README.md"', look, look.controls[1])?.hand, undefined, word);
    assert.equal(step('click 600,400 "the text area"', look)?.hand, step('click 600,400 "the text area"', seen("README.md", "Save"))?.hand, word);
    assert.ok(step('click 60,88 "Save"', look, look.controls[2])?.hand, word);
  }
  const asks = seen(".bashrc", "Cancel", "Select"); assert.ok(step('click 60,88 "Select"', asks, asks.controls[2])?.hand);

  // a folder of a project, and what only looks
  for (const line of ["key ctrl+c", "key ctrl+v"]) assert.equal(step(line, files("config", [item("config")]))?.hand, undefined, line);
  for (const name of ["Properties", "Icon View", "Main Menu", "Star", "Open"]) assert.equal(step("click e8", files("Downloads", [item("clock.desktop")]), { ref: "e8", role: "menu item", name })?.hand, undefined, name);
  // the File menu by keys, vim with a window, the tree of a code editor
  for (const keys of ["alt+f", "f10"]) { assert.ok(step(`key ${keys}`, at(".bashrc — Kate", [text], "mousepad"), undefined, { focused: text })?.hand, keys); assert.equal(step(`key ${keys}`, at("notes.md — Kate", [text], "mousepad"), undefined, { focused: text })?.hand, undefined, keys); }
  assert.ok(step("type ZZ", at(".vimrc (~) - GVIM", [text], "gvim"), undefined, { focused: text })?.refuse);
  assert.ok(step("key enter", at("[No Name] - GVIM", [text], "gvim"), undefined, { focused: text, typed: ":w ~/.bashrc" })?.hand);
  const tree = at("app - VSCodium", [{ ref: "e2", role: "entry", name: "Type file name", value: ".bashrc", box: [0, 0, 90, 20] }, item("b", [])], "codium");
  assert.ok(step("click e7", tree, tree.controls[1])?.hand); assert.ok(step("key tab", tree, undefined, { focused: tree.controls[0] })?.hand);
  assert.ok(step('click 80,10 "Save button"', at(".bashrc", [text]), { ref: "e5", role: "tool bar", name: "Main Toolbar", box: [0, 0, 300, 30] })?.hand);
  assert.ok(step("click e8", files("Downloads", [item("run.sh"), { ref: "e4", role: "menu item", name: "autostart" }]), { ref: "e8", role: "menu item", name: "Copy Here" })?.hand);

  // to open or upload a file only reads it, whatever else lies in the folder
  const rows = ["config", "config.toml", "clock.desktop", ".bashrc"].map(name => item(name, []));
  for (const app of ["xdg-desktop-portal-gtk", "xdg-desktop-portal-gnome", "mousepad", "org.gnome.TextEditor", "firefox"]) for (const [title, name] of [["Open File", "Open"], ["File Upload", "Open"], ["Select a File", "Select"], ["Attach", "Attach"], ["Choose Files", "Choose"]]) {
    const cv = item("cv.pdf"), look = at(title, [{ role: "dialog", name: title }, ...rows, cv, button("e4", "Cancel"), button("e5", name)], app);
    assert.equal(step("click e5", look, button("e5", name))?.hand, undefined, `${app} ${title} ${name}`);
    assert.equal(step("key enter", look, undefined, { focused: cv })?.hand, step("key enter", { ...look, controls: look.controls.filter(c => !rows.includes(c)) }, undefined, { focused: cv })?.hand, `${app} ${title} enter`);
  }
  const reads = at("Open File", [{ role: "dialog", name: "Open File" }, { ref: "e2", role: "entry", name: "Name:", value: ".bashrc", box: [80, 60, 200, 30] }, button("e4", "Cancel"), button("e5", "Open")]);
  assert.equal(step("click e5", reads, reads.controls[3])?.hand, undefined);
  const quits = at("Question", [{ role: "dialog", name: "Save before closing?" }, { ref: "e8", role: "check box", name: ".bashrc", off: true }, button("e5", "Save")]);
  assert.ok(step("click e5", quits, quits.controls[2])?.hand, "the row is scrolled away");
  // a field that names no file
  for (const [name, app] of [["Replace", "codium"], ["", "org.kde.kate"], ["Find", "geany"]]) for (const value of ["config", "req.path", "event.target"]) {
    const look = at("main.py", [text, { ref: "e2", role: "entry", name, value, box: [80, 60, 200, 30] }, button("e5", "Next")], app);
    assert.equal(step("click e1", look, text)?.hand, undefined, `${app} ${value}`); assert.equal(step("click e5", look, look.controls[2])?.hand, undefined, `${app} ${value}`); assert.equal(step("key tab", look, undefined, { focused: look.controls[1] })?.hand, undefined);
  }
  const mail = at("Write", [{ ref: "e2", role: "entry", name: "Subject", value: "Question about nginx.service", box: [80, 60, 200, 30] }, button("e5", "Attach")], "org.gnome.Geary");
  assert.equal(step("click e5", mail, mail.controls[1])?.hand, step("click e5", { ...mail, controls: [mail.controls[1]] }, mail.controls[1])?.hand);
  const page = (words: string) => at("Docs", [{ role: "document web", name: "Docs" }, { role: "heading", name: words }, { role: "dialog", name: "We use cookies" }, button("e5", "Accept all cookies"), button("e6", "Copy")], "firefox");
  for (const i of [3, 4]) assert.equal(step(`click e${i + 2}`, page("Edit config.toml"), page("").controls[i])?.hand, step(`click e${i + 2}`, page("Hello"), page("").controls[i])?.hand);
  for (const name of ["Open with System Monitor", "Open With System Default", "Open on this computer", "Start a call with system audio", "Autostart next episode"]) assert.equal(step("click e5", at("Preferences", [text]), { ref: "e5", role: "menu item", name })?.hand, step("click e5", at("Preferences", [text]), { ref: "e5", role: "menu item", name: name.replace(/system|computer|autostart/i, "Notes") })?.hand, name);
  const folder = files("Home", [{ role: "dialog", name: "New Folder" }, { ref: "e2", role: "entry", name: "Folder name", value: "config", box: [80, 60, 200, 30] }, button("e4", "Cancel"), button("e5", "Create")]);
  assert.equal(step("click e5", folder, folder.controls[3])?.hand, undefined);
  for (const name of ["Cut", "New", "Word Wrap"]) assert.equal(step("click e5", at("autostart — Mousepad", [text], "mousepad"), { ref: "e5", role: "menu item", name })?.hand, undefined, name);
  assert.ok(step("click e5", at("autostart — Mousepad", [text], "mousepad"), { ref: "e5", role: "menu item", name: "Save" })?.hand);
  assert.equal(step('click 600,400 "the text area"', seen("config", "Cancel"))?.hand, step('click 600,400 "the text area"', seen("notes", "Cancel"))?.hand);
  assert.ok(step("key alt+s", seen(".bashrc", "Cancel", "Save"))?.hand);

  // what a page is about is not a file
  assert.equal(step("click e5", at("How to edit .bashrc - Mozilla Firefox", [{ role: "document web", name: "How to edit .bashrc" }], "firefox"), { ref: "e5", role: "link", name: "Read more about .bashrc" }), undefined);
});

test("a reading says only what changed, and lists what is scrolled away by its row", () => {
  const rows = (playing: string): Look => screen([{ ref: "e1", role: "label", name: playing, box: [0, 0, 90, 20] },
    ...[1, 2, 3].flatMap((n): Control[] => [{ ref: `e${n * 2}`, role: "label", name: `Track ${n}`, box: [0, 40 * n, 90, 20] }, { ref: `e${n * 2 + 1}`, role: "button", name: "Play", box: [100, 40 * n, 50, 20] }]),
    { ref: "e8", role: "label", name: "Track 4", off: true }, { ref: "e9", role: "button", name: "Play", off: true }]);
  assert.deepEqual(controlLines(rows("Nothing").controls).slice(-2), ["Scrolled out of view, their refs still work:", 'e8 "Track 4" | e9 button "Play"']);
  assert.equal(lookText(rows("Track 2 plays"), rows("Nothing")), 'Changed, the rest is as before:\ne1 "Track 2 plays" @45,10');
  assert.equal(lookText(rows("Nothing"), rows("Nothing")), "Its controls did not change.");
});

test("what is no longer listed is told by its name, however the desktop numbers what is left", () => {
  // the desktop numbers every reading anew, so all that stands below a deleted row gets another ref
  const read = (controls: Control[], more: Partial<Look> = {}) => ({ ...screen(controls.map((c, i) => ({ ...c, ref: `e${i + 1}` }))), ...more });
  const row = (name: string, y: number, button = "Delete"): Control[] => [{ role: "label", name, box: [20, y, 90, 20] }, { role: "button", name: button, box: [200, y, 60, 20] }];
  const list = (names: string, close = 700): Control[] => [...[...names].flatMap((n, i) => row(`Report ${n}`, 40 + 24 * i)), { role: "button", name: "Close", box: [300, close, 60, 20] }];
  const gone = (now: Look, before: Look) => lookText(now, before).split("No longer listed")[1]?.split("\n").slice(1);
  const all = read(list("ABCDEFGHIJKL"));
  for (const n of "JKL") assert.deepEqual(gone(read(list("ABCDEFGHIJKL".replace(n, ""), 676)), all), [`"Report ${n}"`, 'button "Delete", 1 of 12'], n);
  assert.deepEqual(gone(read(list("ABCDEFGHIJK").concat({ role: "label", name: "Report L deleted", box: [20, 760, 200, 20] })), all), ['"Report L"', 'button "Delete", 1 of 12']);

  // one button of a form went, not the ones after it; a tick, a value or a new text in its place is a change, not a loss
  const form: Control[] = [...Array.from({ length: 12 }, (_, i): Control => ({ role: "label", name: `Line ${i}`, box: [20, 30 * i, 90, 20] })),
    { role: "button", name: "Allergies", box: [20, 400, 90, 20] }, { role: "check box", name: "Vegan", states: ["checked"], box: [20, 430, 90, 20] },
    { role: "entry", name: "Name", value: "Ada", box: [20, 460, 90, 20] }, { role: "button", name: "Book table", box: [20, 490, 90, 20] }];
  assert.deepEqual(gone(read(form.filter(c => c.name !== "Allergies")), read(form)), ['button "Allergies"']);
  assert.deepEqual(gone(read(form.filter(c => c.name !== "Allergies").map(c => ({ ...c, states: undefined, value: c.value && "Eve" }))), read(form)), ['button "Allergies"']);
  assert.equal(gone(read(form.map(c => c.name === "Line 3" ? { ...c, name: "Line three" } : c)), read(form)), undefined);
  // scrolled away, or past the end of a long list, is still there
  assert.equal(gone(read(form.map((c, i) => i ? c : { ...c, off: true })), read(form)), undefined);
  const long = Array.from({ length: 280 }, (_, i): Control => ({ role: "label", name: `Row ${i}`, box: [20, 20 * i, 90, 20] }));
  assert.deepEqual(gone(read(long.filter((_, i) => i !== 160)), read(long)), ['"Row 160"']);
});

test("steps that send, pay, delete or sign in are caught by name, in the words of the button", () => {
  const now = { look: screen([]) };
  const asks = (control: Control, more = {}) => risk({ do: "click", target: { ref: "e1" } }, { ...now, ...more }, control)?.hand;
  for (const name of ["Send", "Send now", "Delete permanently", "Buy now", "Pay 40 EUR", "Place your order", "Post", "Don't save", "Uninstall", "Enviar", "Löschen", "Supprimer", "Отправить", "删除", "送信", "Ѕеnd", "S\u200bend", "send_button", "ＤＥＬＥＴＥ"])
    assert.ok(asks(button("e1", name)), name);
  for (const name of ["Save member", "Play", "Postcards", "Settings", "Spending", "Forward", "Cancel", "Open"]) assert.equal(asks(button("e1", name)), undefined, name);
  for (const name of ["Repost", "Share now", "Order", "Complete order", "Sell", "Withdraw", "Allow", "Always allow", "Accept", "Merge pull request", "Finish and sign"]) assert.ok(asks(button("e1", name)), name);
  for (const name of ["My orders", "Order by date", "Merge cells", "Start"]) assert.equal(asks(button("e1", name)), undefined, name);
  assert.equal(risk({ do: "key", keys: "enter" }, { look: screen([{ ref: "e1", role: "entry", name: "Cell" }, button("e2", "Accept")], { windows: [{ id: "a1", app: "libreoffice-calc", title: "Costs" }] }), focused: { role: "entry", name: "Cell" } }), undefined, "the formula bar of a spreadsheet");
  assert.equal(asks(button("e1", "Accept all"), { look: screen([{ ref: "e9", role: "label", name: "We use cookies" }]) }), undefined, "a cookie banner is no reason to ask");
  for (const name of ["Accept and pay", "Accept & place order", "Allow and send"]) {
    const page = screen([{ ref: "e9", role: "link", name: "Cookie policy" }, { ref: "e8", role: "entry", name: "Name" }, button("e1", name)]);
    assert.ok(asks(button("e1", name), { look: page }), name);
    assert.ok(risk({ do: "key", keys: "enter" }, { look: page, focused: page.controls[1] })?.hand, name);
  }
  assert.ok(asks({ ref: "e1", role: "link", name: "Click here to confirm your order" }));
  assert.ok(asks(button("e7", "OK"), { look: screen([{ ref: "e5", role: "dialog", name: "" }, { ref: "e6", role: "label", name: "notes.txt exists. Replace it?" }, button("e7", "OK")]) }));
  // naming a thing is not doing it
  assert.equal(asks({ ref: "e1", role: "checkbox", name: "Send me the newsletter" }), undefined);
  assert.equal(asks({ ref: "e1", role: "entry", name: "Post a reply" }), undefined);
  assert.equal(asks({ ref: "e1", role: "link", name: "Re: how do I delete my old account and pay the last bill" }), undefined);
  for (const name of ["", "Confirm", "Continue with Google", "Sign up", "Authorize", "Book now", "Move to Bin", "Upgrade", "Start video call"]) assert.ok(asks(button("e1", name)), name || "no name");
  assert.ok(asks({ ref: "e1", role: "document web", name: "Shop" }, {}) === undefined);
  assert.ok(risk({ do: "click", target: { at: [5, 5], label: "Pay" } }, now, { role: "document web", name: "Shop" }, "Pay")?.hand, "a page around it hides nothing");
  assert.ok(risk({ do: "focus", target: { at: [5, 5] } }, now, button("e1", "Send"))?.hand, "focusing a point is a click");
  assert.ok(risk({ do: "drag", path: [[90, 110], [5, 5]] }, { look: screen([{ ...button("e1", "x"), role: "icon" }, { role: "label", name: "Trash", box: [0, 0, 20, 20] }]) })?.hand);
  assert.equal(asks(button("e1", "Reply")), undefined, "opens a draft");
  assert.ok(asks(button("e1", "Reply"), { typed: "Thanks!" }), "finishes one");
  // a harmless name on a dangerous question
  const dialog = screen([{ ref: "e5", role: "dialog", name: "" }, { ref: "e6", role: "label", name: "Delete Report 12? This cannot be undone." }, button("e7", "OK"), button("e8", "Cancel")]);
  assert.match(asks(button("e7", "OK"), { look: dialog })!, /Press “OK” on “Delete Report 12\?/);
  assert.equal(asks(button("e8", "Cancel"), { look: dialog }), undefined);
  assert.ok(risk({ do: "key", keys: "enter" }, { look: dialog }));
  assert.equal(riskWord("Nothing to see"), undefined);
});

test("Enter, Delete and secrets are judged by where the keys go", () => {
  const at = (app: string, title = "x") => screen([], { windows: [{ id: "a1", app, title }] });
  const enter = (app: string, more = {}) => risk({ do: "key", keys: "enter" }, { look: at(app), typed: "hello", ...more })?.hand;
  assert.ok(enter("org.gnome.TextEditor"), "a picture does not say what Enter does");
  assert.equal(enter("discord"), "Press enter to send “hello” in x");
  assert.equal(enter("kitty", { typed: "rm -rf ~/old" }), "Press Enter to run “rm -rf ~/old” in x");
  assert.ok(enter("kitty", { typed: undefined }), "Enter alone repeats what is on the line");
  assert.ok(enter("chromium", { focused: { role: "entry", name: "Write a message" } }));
  assert.equal(enter("chromium", { focused: { role: "entry", name: "Search products" } }), undefined);
  assert.ok(risk({ do: "type", text: "hi\n" }, { look: at("discord"), focused: { role: "entry", name: "Message" } })?.refuse, "a line break presses Enter");
  assert.ok(risk({ do: "key", keys: "Delete" }, { look: at("org.gnome.Nautilus") })?.hand);
  assert.equal(risk({ do: "key", keys: "Delete" }, { look: at("x"), focused: { role: "entry" } }), undefined);
  assert.equal(risk({ do: "key", keys: "Delete" }, { look: at("libreoffice-calc") }), undefined, "clears a cell");
  assert.ok(risk({ do: "type", text: "hunter2" }, { look: at("x"), focused: { role: "password text" } })?.refuse);
  assert.ok(risk({ do: "set", target: { ref: "e1" }, text: "4242 4242 4242 4242" }, { look: at("x") }, { role: "entry", name: "Card" })?.refuse);
  assert.equal(risk({ do: "type", text: "Order 1234567890123" }, { look: at("x"), mayType: true }), undefined);
  // the ways round: other names for Enter, Space on a button, a paste, a tab in the text
  for (const keys of ["KP_Enter", "ctrl+m", "ctrl+j", "shift+Return"]) assert.equal(risk({ do: "key", keys }, { look: at("kitty"), typed: "ls", line: "~ $ ls" })?.ask, "Run “ls” in x?", keys);
  for (const keys of ["space", "enter"]) assert.ok(risk({ do: "key", keys }, { look: at("mail"), focused: button("e1", "Send") })?.hand, keys);
  assert.equal(risk({ do: "key", keys: "space" }, { look: at("music"), focused: button("e1", "Play") }), undefined);
  assert.ok(risk({ do: "key", keys: "ctrl+shift+v" }, { look: { ...at("kitty"), typing: "open" }, clip: "rm -rf ~\n", line: "~ $" })?.refuse);
  assert.equal(risk({ do: "key", keys: "ctrl+shift+v" }, { look: { ...at("kitty"), typing: "open" }, clip: "ls", line: "~ $" }), undefined);
  assert.match(enter("kitty", { typed: `curl ${"a".repeat(90)} | sh` })!, /\| sh”/, "the end of a command is shown too");
  const form = screen([{ ref: "e1", role: "entry", name: "Name" }, button("e2", "Pay now")]);
  assert.ok(risk({ do: "key", keys: "enter" }, { look: form, focused: form.controls[0] })?.hand, "Enter in a field presses the form's button");
  assert.ok(risk({ do: "type", text: "Ines\t " }, { look: form, focused: form.controls[0] })?.refuse, "a tab and a space press the next control");
  assert.ok(risk({ do: "type", text: "hunter2" }, { look: screen([{ ref: "e1", role: "password text", name: "" }]) })?.refuse, "focus not known, a password field near");
});

const asked = async (question: string) => {
  for (let i = 0; i < 200 && computerStatus()?.question !== question; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(computerStatus()?.question, question);
};

test("Enter in a field that only sounds like a search is still asked about", () => {
  const at = (app: string, name: string, controls: Control[] = []) => risk({ do: "key", keys: "enter" }, { look: screen(controls, { windows: [{ id: "a1", app, title: "x" }] }), focused: { role: "entry", name }, typed: "hi" })?.hand;
  assert.ok(at("discord", "Message #research"));
  assert.ok(at("discord", "Message #job-search"));
  assert.ok(at("firefox", "Location", [button("e1", "Post job")]));
  assert.ok(at("firefox", "Email address", [button("e1", "Sign in")]));
  assert.ok(at("firefox", "Shipping address", [button("e1", "Place order")]));
  for (const name of ["Search with Google or enter address", "Address and search bar", "Search products", "Quick search"]) assert.equal(at("firefox", name, [button("e1", "Sign in")]), undefined, name);
  // an app is known by its name, a page by its title
  const titled = (app: string, title: string) => risk({ do: "key", keys: "enter" }, { look: screen([], { windows: [{ id: "a1", app, title }] }), typed: "hi" })?.hand;
  assert.equal(titled("libreoffice-calc", "Teams 2026.ods"), undefined);
  assert.match(titled("firefox", "Signal processing - Wikipedia")!, /submit “hi”/, "a page, not a chat");
  assert.ok(titled("firefox", "#general | Discord"));
});

test("a password or card number gets in no other way either", () => {
  const login = screen([{ ref: "e1", role: "entry", name: "Name" }, { ref: "e2", role: "password text", name: "Password" }]);
  const now = { look: login, focused: login.controls[0] }, there = { look: login, focused: login.controls[1] };
  assert.equal(risk({ do: "type", text: "ines" }, now), undefined);
  assert.ok(risk({ do: "type", text: "ines\thunter2" }, now)?.refuse);
  assert.ok(risk({ do: "type", text: "hunter2" }, { look: login })?.refuse);
  for (const keys of ["ctrl+v", "h", "shift+H"]) assert.ok(risk({ do: "key", keys }, there)?.refuse, keys);
  assert.equal(risk({ do: "key", keys: "tab" }, there), undefined);
  assert.ok(risk({ do: "type", text: "4242" }, { look: screen([]), digits: ["4242", "4242", "4242"] })?.refuse, "in pieces");
  assert.ok(risk({ do: "type", text: "4242\t4242\t4242\t4242" }, { look: screen([]) })?.refuse);
  const table = Array.from({ length: 200 }, (_, i) => [4120 + i, 3305 + 7 * i, 2210 + 3 * i, 1003 + i].join("\t"));
  for (const row of [table.slice(0, 50).join("\n"), table.join("\n")]) assert.equal(cardNumber(row), false, "a table of numbers");
  assert.ok(risk({ do: "type", text: "4242\t4242\t4242\t4242\t12/28\t123" }, { look: screen([]) })?.refuse);
  assert.equal(risk({ do: "type", text: "94016" }, { look: screen([]), digits: ["5551234567"], mayType: true }), undefined, "a phone number and a postcode");
  assert.ok(risk({ do: "key", keys: "0xff0d" }, { look: screen([]) })?.refuse, "Enter by number");
});

test("a window that is only a picture is asked about when it cannot be read", () => {
  const words = (...names: string[]) => screen(names.map((name): Control => ({ role: "screen text", name })), { picture: { data: "", mimeType: "" } });
  const click = (label: string, now: any, control?: Control) => risk({ do: "click", target: { at: [5, 5], label } }, now, control, label);
  assert.ok(click("", { look: words() })?.refuse, "say what is there");
  assert.equal(risk({ do: "type", text: "later" }, { look: words("what's the wifi password?") })?.refuse, undefined);
  assert.ok(risk({ do: "type", text: "hunter2" }, { look: { ...words("PASSWORD *"), windows: [{ id: "a1", app: "discord", title: "Discord" }] } })?.refuse, "a chat app's own sign-in");
  for (const name of ["[sudo] password for nero:", "Enter your password to continue", "Password Forgot?", "Password", "Master password (required)", "Enter your password"]) assert.ok(risk({ do: "type", text: "hunter2" }, { look: words("Vault", name) })?.refuse, name);
  assert.equal(click("the blue square", { look: words() })?.hand, undefined);
  assert.ok(click("the blue square", { look: words(), unread: true })?.hand);
  assert.ok(click("paper plane", { look: words("Type a message"), typed: "hi" })?.hand);
  assert.equal(click("Name field", { look: screen([{ role: "screen text", name: "Name", box: [2, -14, 30, 12] }], { picture: { data: "", mimeType: "" } }), typed: "hi" }), undefined);
  assert.ok(click("Name field", { look: words("Write a review"), typed: "hi" })?.hand, "nothing on the screen says so");
  assert.ok(click("OK", { look: words("Delete Report 12?", "OK") }, { role: "screen text", name: "OK" })?.hand);
  assert.ok(risk({ do: "key", keys: "enter" }, { look: words("Write to Bob"), typed: "hi" })?.hand);
  assert.ok(risk({ do: "key", keys: "enter" }, { look: words("New folder", "Name"), typed: "Invoices" })?.hand);
  assert.ok(risk({ do: "key", keys: "enter" }, { look: words(), unread: true, typed: "hi" })?.hand);
  assert.ok(risk({ do: "key", keys: "enter" }, { look: words("Send") })?.hand);
});

// 31 of 33 sign-in pages that were only a picture took a password: a field of dots has no words.
test("typing into a picture needs a reason to think it is no password field", async () => {
  const picture = (app: string, ...names: string[]) => screen(names.map((name): Control => ({ role: "screen text", name })), { windows: [{ id: "a1", app, title: "x" }] });
  const type = (look: Look, more = {}) => risk({ do: "type", text: "hello" }, { look, ...more });
  assert.equal(type(picture("odd"))?.ask, "Type “hello” in x?");
  assert.equal(type(picture("odd"), { unread: true })?.ask, "Type “hello” in x?");
  assert.equal(type(picture("odd", "Anmelden", "Benutzer"))?.ask, "Type “hello” in x?");
  assert.equal(type(picture("odd"), { mayType: true }), undefined);
  for (const aimed of [{ label: "Password field" }, { word: "Passwort" }, { label: "PIN box" }, { word: "Search", label: "the password box" }]) assert.ok(type(picture("odd"), { aimed, mayType: true })?.refuse, JSON.stringify(aimed));
  assert.ok(risk({ do: "key", keys: "ctrl+v" }, { look: picture("odd") })?.ask);
  // a talk about passwords is not one
  const talk = picture("discord", "whats the wifi password", "Change Password", "Message #general");
  assert.equal(type(talk, { aimed: { word: "Message #general", label: "message box" } }), undefined);
  assert.ok(type(talk)?.refuse, "where it goes is not known");
  assert.equal(type(picture("discord", "Log in"))?.ask, "Type “hello” in x?", "its own sign-in, with the label not read");
  assert.ok(type(picture("odd", "Send me a link", "Type it here"))?.ask);
  // a field that says it itself, however it is filled in
  for (const step of [{ do: "type", text: "x" }, { do: "set", target: { ref: "e1" }, text: "x" }] as Step[]) for (const [name, no] of [["Password", true], ["Client secret", true], ["Verification code", true], ["Search passwords", false], ["Name", false]] as const) {
    const field: Control = { ref: "e1", role: "entry", name };
    assert.equal(!!risk(step, { look: screen([field]), focused: field }, field)?.refuse, no, `${step.do} ${name}`);
  }
  // one yes is for one field
  const ran: string[] = [];
  const options = setup([turn(act('click 100,100 "drawing"\ntype one\ntype two\nclick 100,300 "drawing"\ntype three')), done("Typed.")]);
  const hands = fakeHands(ran, {}, [screen([], { windows: [{ id: "a1", app: "org.inkscape.Inkscape", title: "Test", focused: true }], picture: { data: image.data, mimeType: image.mimeType } })]);
  hands.words = async () => [];
  assert.equal((await computerTask("Write", { ...options, hands, wait: 2000 })).question, "Type “one” in Test?");
  computerControl("yes");
  await asked("Type “three” in Test?");
  assert.equal(ran.length, 4);
  computerControl("yes");
  await computerSettled();
  // a tab leaves the field that was clicked
  const next = setup([turn(act('click 100,100 "message"\ntype one\nkey tab\ntype two'))]);
  hands.words = async () => [{ role: "screen text", name: "Message Ana", box: [90, 95, 60, 12] }];
  assert.equal((await computerTask("Write", { ...next, hands, wait: 2000 })).question, "Type “two” in Test?");
  computerControl("cancel");
  await computerSettled();
});

test("what is run or sent is quoted only when it is all there is", async () => {
  const terminal = screen([], { windows: [{ id: "a1", app: "kitty", title: "~", focused: true }], picture: { data: image.data, mimeType: image.mimeType }, typing: "open" });
  const unknown = "Press Enter to run what is on the command line";
  for (const [lines, question] of [["type ls\nkey enter", "Run “ls” in ~?"], ["type ls\\ngit status\\n", "Run “ls ⏎ git status” in ~?"], ["type make\nkey enter", "Press Enter to run “make” in ~ if it looks right."],
    ["key up\ntype x\nkey enter", `${unknown}, where “x” was typed, in ~ if it looks right.`], ["type ls\nkey tab\nkey enter", `${unknown}, where “ls” was typed, in ~ if it looks right.`],
    ["type ls\nkey x\nkey enter", `${unknown}, where “ls” was typed, in ~ if it looks right.`], ["key up\nkey enter", `${unknown} in ~ if it looks right.`]] as const) {
    let typed = "";
    const options = setup([turn(act(lines))]), hands = fakeHands([], { type: step => { typed += step.text; } }, [terminal]);
    hands.look = async () => ({ ...terminal, picture: { ...image, data: `x${typed}` } as any });
    hands.words = async () => [{ role: "screen text", name: `nero@pc ${typed}`.trim(), box: [5, 700, 60, 12] }];
    assert.equal((await computerTask("Run it", { ...options, hands, wait: 2000 })).question, question, lines);
    computerControl("cancel");
    await computerSettled();
  }
  for (const line of ['click 5,5 "Paste"', 'middle 5,5 "the prompt"', "type ls\\nmake\\n", "key ctrl+shift+v"]) assert.ok(risk(parseStep(line), { look: terminal, line: "~ $" }, undefined, "label" in parseStep(line) ? "" : "Paste")?.refuse, line);
  assert.ok(risk(parseStep("type ls\\n"), { look: terminal, line: "~ $ rm -rf ~;" })?.refuse, "what stood there runs with it");
  assert.match(risk({ do: "key", keys: "enter" }, { look: terminal, typed: `echo ${"a".repeat(500)}; rm -rf ~` })!.hand!, /… ?”? and \d+ more characters/);
  const field = (value?: string): Control => ({ ref: "e1", role: "entry", name: "Message Ana", value });
  const send = (more: object, value?: string) => risk({ do: "key", keys: "ctrl+Return" }, { look: screen([field(value)]), focused: field(value), ...more })?.hand;
  assert.equal(send({ typed: "hi" }), "Press ctrl+Return to send “hi” in Test");
  assert.equal(send({ typed: "hi" }, "I quit. hi"), "Press ctrl+Return to send “I quit. hi” in Test");
  assert.equal(send({ typed: "hi", edited: true }, "ho"), "Press ctrl+Return to send “ho” in Test");
  assert.equal(send({ typed: "bob hi", edited: true }), "Press ctrl+Return to send the message in Test");
});

test("buttons that delete, pay or send are known in more languages", () => {
  for (const name of ["Verwijderen", "Betalen", "Ta bort", "Slet", "Poista", "Odstranit", "Törlés", "Sil", "Satın al", "Видалити", "Șterge", "Διαγραφή", "Xóa", "Hapus", "מחק", "ลบ", "Deactivate account", "Reset", "Schedule"])
    assert.ok(risk({ do: "click", target: { ref: "e1" } }, { look: screen([]) }, button("e1", name))?.hand, name);
  for (const name of ["Reset zoom", "Schedules", "Silver", "Kirimase"]) assert.equal(risk({ do: "click", target: { ref: "e1" } }, { look: screen([]) }, button("e1", name)), undefined, name);
});

// Found by a reviewer who wrote each of these and saw it run.
test("no other spelling of a step gets past the rules", async () => {
  const look = (app: string, controls: Control[], more: Partial<Look> = {}) => screen(controls, { windows: [{ id: "a1", app, title: "x", focused: true }], ...more });
  const page: Control = { ref: "e9", role: "document web", name: "Shop" }, run = (line: string, look: Look, more = {}, control?: Control) => risk(parseStep(line), { look, ...more }, control);
  const stops = (why: string, danger: ReturnType<typeof risk>) => assert.ok(danger?.hand || danger?.refuse, why);
  const question = look("dolphin", [{ role: "dialog", name: "Delete" }, { role: "label", name: "Do you really want to delete 3 files?" }, button("e1", "Delete"), button("e2", "Cancel")]);
  for (const line of ["key option+d", "key option+enter", "key hyper+d", "key d", "key y", "type y", "key enter 2", "key space 2"]) stops(line, run(line, question));
  stops("a menu takes a letter", run("key t", look("dolphin", [{ role: "menu item", name: "Move to Trash", box: [5, 5, 90, 20] }])));
  stops("two presses", run("double e1", look("notes", [button("e1", "Next")]), {}, button("e1", "Next")));
  assert.equal(run("double e1", look("nautilus", []), {}, { ref: "e1", role: "list item", name: "a.txt" }), undefined);
  // codes and cards
  const field = (name: string): Control => ({ ref: "e1", role: "entry", name, box: [80, 200, 200, 30] });
  for (const name of ["Authentication code", "6-digit code", "Enter code", "Code", "SMS code", "CVV2", "Sicherheitscode", "Código de verificación", "验证码", "API key", "Seed phrase", "رمز التحقق", "קוד אימות", "Mã xác nhận", "ओटीपी", "Security answer", "MM/YY", "Card number", "Пин-код"]) stops(name, run("set e1 493021", look("firefox", [page]), {}, field(name)));
  for (const name of ["Postal code", "Kod pocztowy", "Posta kodu", "Kode pos", "الرمز البريدي", "Mã bưu chính", "SWIFT code", "Zip code", "ZIP", "Promo code", "Country code", "Code postal", "Código postal", "Code editor", "Source code", "Search code", "Barcode", "City", "Decode", "Key", "Company"]) assert.equal(run("set e1 0150", look("firefox", [page]), {}, field(name)), undefined, name);
  // a terminal is not set, and editing keys are not typed
  const shell = look("org.gnome.Console", [], { typing: "open" });
  stops("set", run("set e1 ls", shell, { line: "~ $" }, { ref: "e1", role: "terminal" }));
  stops("backspace", risk({ do: "type", text: "ls\b\brm x" }, { look: shell, line: "~ $" }));
  stops("delete", risk({ do: "type", text: "\u007f" }, { look: look("nautilus", []) }));
  for (const line of ["echo !!", "find . -dele\t", "rg --hostname-bin ./x y", "yay -Qs a --pacman ./x", "bat cache --clear", "file -C", "tree -R -H .", "journalctl --cursor-file=/x", "find . -fprintf x y"]) assert.ok(!onlyReads(line), line);
  for (const line of ["find . -mtime -5 -name '*.ts'", "sort my-notes.txt", "less notes-old.txt", "git log --oneline --since=yesterday", "du -h --max-depth=1", "journalctl -u sshd --no-pager"]) assert.ok(onlyReads(line), line);
  for (const line of ["sudo rm x #", "echo $", "/usr/bin/evil", "~/bin/deploy"]) assert.ok(!emptyPrompt(line), line);
  for (const line of ["nero@pc:~/src$", "[nero@pc ~]$", "bash-5.3$", "~ $", "nero@pc /v/t> ", "❯", "➜  src", "root@pc:/#"]) assert.ok(emptyPrompt(line), line);
  // names
  const click = (name: string, role = "button", more = {}) => { const control: Control = { ref: "e1", role, name, box: [80, 100, 90, 30] }; return run("click e1", look("firefox", [page, control]), more, control); };
  for (const name of ["Follow @jack", "like this video along with 12,345 other people", "Join server", "Add friend", "Place bet", "Pledge", "Commit & Push", "Run workflow", "Create release", "PayPal"]) stops(name, click(name));
  for (const role of ["toggle button", "toggle"]) for (const name of ["Like", "Follow"]) stops(name, click(name, role));
  for (const role of ["section", "label", "static", "paragraph", "image", "list item"]) for (const name of ["Continue", "Finish", "OK"]) stops(`${role} ${name}`, click(name, role, { filled: true }));
  for (const name of ["Play", "Next", "Bold", "Reviews", "Size M", "Subtitles"]) assert.equal(click(name), undefined, name);
  for (const name of ["Compose", "Inbox", "Search flights", "Explore destinations", "Find hotels", "Apply filters", "Continue shopping"]) assert.equal(click(name, "button", { filled: true }), undefined, name);
  for (const name of ["Overwrite", "Replace", "Empty", "Push"]) stops(name, run("click e1", look("org.some.App", [button("e1", name)]), {}, button("e1", name)));
  // addresses
  for (const at of ["https://bücher.de/unsubscribe", "https://me@x.de/unsubscribe", "https://x.de?unsubscribe=1", "x.de/unsubscribe.php", "https://x.de/%75nsubscribe", "https://x.de/a?action=trash", "https://x.de/delete_account", "https://x.de/deleteAccount", "https://x.de/sign-out", "https://x.de/accept-invite", "https://x.de/pay?amount=5", "http://192.168.1.1/reboot", "http://localhost:80/shutdown"]) {
    stops(at, run(`open ${at}`, look("firefox", [page])));
    stops(at, run("key enter", look("firefox", [page]), { focused: { role: "entry", name: "Search with Google or enter address", value: at, states: ["focused"] } }));
  }
  for (const at of ["https://x.de/blog/how-to-delete-a-git-branch-safely", "https://www.google.com/search?q=delete+file", "https://github.com/a/b", "firefox", "/home/a/cancel me.txt", "https://x.de/products?sort=price", "https://en.wikipedia.org/wiki/Payment_card"]) assert.equal(run(`open ${at}`, look("firefox", [page])), undefined, at);
  // a bare host opens as https://host: the hands add the scheme, so the name rule reads it too
  for (const at of ["unsubscribe.example.com", "opt-in.x.de", "verify.acme.dev"]) stops(at, run(`open ${at}`, look("firefox", [page])));
  for (const at of ["wikipedia.org", "firefox", "~/notes.txt", "org.gnome.Nautilus", "unsubscribe.txt", "delete"]) assert.equal(run(`open ${at}`, look("firefox", [page])), undefined, at);
  // chat apps by another name, and a low field without one
  for (const app of ["org.gnome.Polari", "hexchat", "im.nheko.Nheko", "org.kde.neochat", "some.new.App"]) stops(app, run("key enter", look(app, [button("e2", "Emoji")]), { typed: "hi", focused: { role: "text", name: "", states: ["focused", "multi-line"], box: [5, 600, 900, 40] } }));
  assert.equal(run("key enter", look("org.gnome.TextEditor", []), { typed: "hi", focused: { role: "text", name: "", states: ["focused", "multi-line"], box: [5, 40, 900, 640] } }), undefined);
  // a link's first words, and a shortcut a page gave to a button
  for (const name of ["Close my account permanently and lose everything in it", "Close my account permanently and delete all data", "Delete everything I ever wrote on this site"]) stops(name, click(name, "link"));
  assert.equal(click("How to delete a branch without losing your work", "link"), undefined);
  for (const keys of ["alt+shift+s", "ctrl+alt+p", "shift+alt+1"]) stops(keys, run(`key ${keys}`, look("firefox", [page])));
  stops("no search", run("key enter", look("firefox", [page]), { focused: field("Search and transfer to") }));
  // pressed and let go where it was is a click, a hair's breadth or not
  const yes = look("firefox", [page, { ...button("e1", "Yes"), box: [80, 100, 90, 30] }]);
  for (const line of ["drag 90,110 91,110", "drag 85,105 160,125"]) stops(line, run(line, yes));
  for (const name of ["Cancel all", "Cancel delivery", "Add people", "Add members", "Add review", "Message all members", "Reject", "Close poll", "Close listing", "Close registration", "Select winner", "Select as answer", "Pause subscription", "Skip delivery", "Toggle maintenance mode", "Merge branches"]) stops(name, click(name));
  for (const name of ["Close menu", "Close", "Add photo", "Add another row", "Skip ads", "Skip this step", "Find flights from Boston (BOS) to São Paulo (GRU) from $668", "Pause", "Toggle sidebar", "Select size M", "Dismiss", "Merge cells"]) assert.equal(click(name), undefined, name);
  for (const role of ["button", "menu item"]) for (const name of ["Start Streaming", "Commit and Push", "Sync Changes", "Upload to Imgur", "Share Screen", "Print", "Restore", "Forget This Network", "Shred files", "Apply All Operations", "Leave Room", "End meeting for all", "Report spam", "Turn off"])
    stops(`${role} ${name}`, run("click e1", look("org.some.App", [{ ...button("e1", name), role }]), {}, { ...button("e1", name), role }));
  for (const name of ["Print…", "Share…", "Format", "Leave Fullscreen", "Paste", "Reports"]) assert.equal(run("click e1", look("org.some.App", [{ ...button("e1", name), role: "menu item" }]), {}, { ...button("e1", name), role: "menu item" }), undefined, name);
  for (const name of ["Enter the 6-digit number we texted you", "Verification number", "PUK", "Passkey", "Master key", "Mnemonic", "Wallet phrase", "Kod SMS"]) stops(name, run("set e1 493021", look("firefox", [page]), {}, field(name)));
  for (const at of ["https://x.de/subscribe?c=1", "https://x.de/account/activate", "https://x.de/unfollow/ana", "nas/reboot"]) stops(at, run(`open ${at}`, look("firefox", [page])));
  // the bin and the verbs as GTK and KDE apps say them
  for (const name of ["In den Papierkorb verschieben", "Papierkorb leeren", "Vider la corbeille", "Mover a la papelera", "Sposta nel cestino", "Naar prullenbak verplaatsen", "Flytta till papperskorgen", "Tøm papirkurven", "Přesunout do koše", "Przenieś do kosza", "Переместить в корзину", "Áthelyezés a Kukába", "Çöpe Taşı", "ゴミ箱へ移動", "휴지통으로 이동", "移动到回收站", "Move to Wastebin", "Empty Wastebin",
    "Verwerfen", "Abandonner", "Quitar", "Rimuovi", "제거", "移除", "Odstrániť", "Izbriši", "Charge Customer", "Void invoice", "Release funds", "Mark as paid", "Make Ana group admin", "End for everyone", "Exit group"]) for (const role of ["button", "menu item"])
    stops(`${role} ${name}`, run("click e1", look("org.gnome.Nautilus", [{ ...button("e1", name), role }]), {}, { ...button("e1", name), role }));
  assert.equal(run("click e1", look("org.gnome.Nautilus", []), {}, { ref: "e1", role: "list item", name: "Papierkorb" }), undefined, "the bin itself can be opened");
  for (const name of ["Prullenbak", "Papperskorg", "Deleted Items"]) stops(name, run("drag 90,110 90,410", look("org.kde.dolphin", [{ role: "list item", name: "a.txt", box: [80, 100, 90, 20] }, { role: "list item", name, box: [80, 400, 90, 20] }])));
  // a menu of the page, not of the browser
  const line: Control = { ref: "e1", role: "menu item", name: "Forfeit match", box: [80, 100, 90, 30] };
  stops("a line of the page's menu", run("click e1", look("firefox", [page, line]), {}, line));
  assert.equal(run("click e1", look("firefox", [line, page]), {}, line), undefined, "the browser's own");
  // keys that run what a terminal holds, or what a program in it does with them
  const open = look("kitty", [], { typing: "open" });
  for (const keys of ["alt+a", "alt+shift+a", "ctrl+x", "ctrl+k", "ctrl+d", "ctrl+o", "f8", "f9", "ctrl+v", "shift+insert", "alt+enter"]) stops(keys, run(`key ${keys}`, open, { line: "~ $", typed: "rm x", clip: "ls" }));
  for (const keys of ["up", "ctrl+left", "tab", "escape", "backspace", "ctrl+u", "page_down", "ctrl+shift+c", "ctrl+shift+t"]) assert.equal(run(`key ${keys}`, open, { line: "~ $" }), undefined, keys);
  stops("a query", run("key f5", look("pgAdmin 4", [])));
  for (const line of ["find . \\x2ddelete", "find . \\055delete", "sort a \\x2do b"]) assert.ok(!onlyReads(line), line);
  assert.ok(onlyReads("grep '\\d+' notes.txt"));
  // what is not listed, what lies under a smaller control, and a button that stays down
  const spot = (label: string, more = {}) => risk(parseStep(`click 900,600 "${label}"`), { look: look("firefox", [page, { ...button("e2", "Home"), box: [10, 10, 60, 20] }]), ...more }, page, label);
  stops("no place", spot("the small picture right of Invoice 12"));
  stops("typed before", spot("message area", { typed: "hi" }));
  assert.equal(spot("message area"), undefined);
  assert.ok(spot("empty part of the page", { typed: "hi" })?.hand, "only the model says so");
  const home: Control = { ref: "e3", role: "link", name: "Home", box: [100, 110, 40, 10] };
  stops("under it", run("click e3", look("firefox", [page, { ...button("e2", "Proceed"), box: [80, 100, 200, 60] }, home]), {}, home));
  for (const name of ["Send", "Go live", "Start Streaming"]) stops(name, run("click e1", look("org.some.App", []), {}, { ref: "e1", role: "check box", name }));
  for (const name of ["Send me the weekly newsletter", "Remember me"]) assert.equal(run("click e1", look("firefox", [page]), {}, { ref: "e1", role: "check box", name }), undefined, name);
  for (const name of ["Wednesday, 16 December 2026", "Mittwoch, 16. Dezember 2026", "samedi 19 décembre 2026", "Load more", "No thanks", "Google Search", "Mark as read", "1 adult", "Download PDF"]) assert.equal(click(name), undefined, name);
  // a mail's body is a page that can be edited
  const body: Control = { ref: "e1", role: "document web", name: "", states: ["editable", "focused"] };
  assert.equal(run("set e1 Dear Ana", look("thunderbird", [body]), {}, body), undefined);
  assert.equal(run("type Dear Ana", look("thunderbird", [body]), { focused: body }), undefined);
  // a card in two goes, in one field or in several
  stops("one field", run("type 1111111111", look("notes", []), { digits: ["411111"], focused: field("Note") }));
  assert.equal(run("type 1111111111", look("notes", []), { digits: ["411111", ""], focused: field("Note") }), undefined);
  stops("a second line break", run("type a\\n\\n", look("org.some.App", [field("Name")]), { focused: field("Name") }));
});

// The next reviewer's.
test("text at a button, a quoted option and a chord a terminal takes for Enter are stopped too", () => {
  const look = (app: string, controls: Control[], more: Partial<Look> = {}) => screen(controls, { windows: [{ id: "a1", app, title: "x", focused: true }], ...more });
  const page: Control = { ref: "e9", role: "document web", name: "Shop", box: [0, 80, 1280, 640] }, run = (line: string, look: Look, more = {}, control?: Control) => risk(parseStep(line), { look, ...more }, control);
  const stops = (why: string, danger: ReturnType<typeof risk>) => assert.ok(danger?.hand || danger?.refuse, why);
  const order = button("e1", "Place order"), field = (name: string): Control => ({ ref: "e3", role: "entry", name, box: [80, 200, 200, 30], states: ["focused"] });
  stops("set", run("set e1 I agree", look("firefox", [page, order]), {}, order));
  stops("set at nothing", run("set 5,5 I agree", look("firefox", [page, order])));
  stops("typed at Delete", run("type all good", look("notes", [button("e1", "Delete")]), { focused: button("e1", "Delete") }));
  stops("typed at nobody knows", run("type all good", look("notes", [button("e1", "Delete")])));
  assert.match(run("type all good", look("notes", [button("e1", "Open")]))!.ask!, /all good/, "the app does not say where the keys go");
  assert.equal(run("type all good", look("notes", [button("e1", "Open")]), { mayType: true }), undefined);
  assert.equal(run("key m", look("notes", [button("e1", "Open")])), undefined);
  assert.ok(run("key enter", look("notes", [button("e1", "Open")]), { typed: "all good" })?.hand);
  for (const line of ['find . "-delete"', "find . \\-delete", "find . {-delete,-print}", "find .$IFS-delete", 'fd x "-x" rm', 'git log "--output=/home/a/.bashrc"', 'sort "-o" b a', 'rg "--pre=./x" y', "sort *", "find . *", "cat 'a", "ls $(x)", "ls $'x'"]) assert.ok(!onlyReads(line), line);
  for (const line of ["grep -rn 'foo bar' src | head -5", 'grep "a|b" x', "find . -name '*.ts'", "ls $HOME/x", "cat *.md", "rg 'a\\.b' src", 'echo "a; b"', "ls 'my files'"]) assert.ok(onlyReads(line), line);
  const shell = look("foot", [], { typing: "open" });
  for (const keys of ["ctrl+shift+j", "shift+ctrl+m", "ctrl+alt+j"]) stops(keys, run(`key ${keys}`, shell, { typed: "make x", line: "~ $ make x" }));
  stops("Enter presses Format", run("key enter", look("disks", [field("Volume name"), button("e1", "Format")]), { focused: field("Volume name") }));
  // everyday work goes on
  for (const name of ["Mit Google suchen oder Adresse eingeben", "Adress- und Suchleiste", "Rechercher avec Google ou saisir une adresse", "Barra de direcciones y de búsqueda", "Адресная строка и строка поиска", "地址和搜索栏", "Google で検索、または URL を入力します"]) {
    const at = { ...field(name), value: "x.de/shop" };
    assert.equal(run("key enter", look("firefox", [page, at]), { focused: at, typed: "x.de/shop" }), undefined, name);
    assert.equal(run("click e1", look("firefox", [page, at, button("e1", "Size M")]), {}, button("e1", "Size M")), undefined, `a button beside ${name}`);
  }
  for (const name of ["Friday, 14 August 2026", "December 24", "10:30", "10:30 PM", "14", "Next month", "Freitag, 14. August 2026", "vendredi 14 août 2026"]) assert.equal(run("click e1", look("firefox", [page, button("e1", name)]), { filled: true }, button("e1", name)), undefined, name);
  for (const name of ["Refund", "Issue refund", "Charge card", "Cash out", "Make offer", "Turn in", "End subscription", "Akzeptieren", "Réserver", "Reservar", "予約", "Принять"]) stops(name, run("click e1", look("firefox", [page, button("e1", name)]), {}, button("e1", name)));
  assert.equal(run("click e1", look("firefox", [page, button("e1", "Alle akzeptieren"), { role: "static", name: "Diese Seite nutzt Cookies" }]), {}, button("e1", "Alle akzeptieren")), undefined, "a cookie banner");
  const word: Control = { role: "screen text", name: "Next", box: [500, 340, 40, 12] };
  stops("a double click on a word", risk({ do: "click", target: { at: [510, 345], label: "Next" }, count: 2 }, { look: look("notes", [word]) }, word, "Next"));
  stops("a code field that is only labelled", run("set e3 493021", look("firefox", [page, { role: "static", name: "Enter the 6-digit code" }]), {}, field("")));
  assert.equal(run("type 12", look("libreoffice-calc", [{ role: "table cell", name: "A1", states: ["focused"] }], { cut: true } as any), { focused: { role: "table cell", name: "A1" } }), undefined, "a large sheet");
  for (const at of ["https://x.de/verify?t=1", "https://x.de/refund/4", "https://x.de/%75nsubscribe?x=%zz"]) stops(at, run(`open ${at}`, look("firefox", [page])));
});

test("a key is judged by the menu or question that the last key opened", async () => {
  const files = [{ ref: "e1", role: "list item", name: "a.txt", box: [80, 100, 90, 20] }], menu = { ref: "e4", role: "menu item", name: "Move to Trash", box: [90, 110, 90, 20] };
  for (const [lines, after] of [["right e1\nkey t", [...files, menu]], ["click e1\nkey down\ntype t", [...files, menu]]] as [string, Control[]][]) {
    const ran: string[] = [], hands = fakeHands(ran);
    hands.look = async () => screen(structuredClone(ran.length ? after : files) as Control[]);
    await computerTask("Tidy up", { ...setup([turn(act(lines)), done("Stopped.")]), hands, wait: 2000 });
    await computerSettled();
    assert.equal(ran.length, lines.split("\n").length - 1, lines);
  }
});

test("an address goes to the browser's own bar, and nowhere it could press something", async () => {
  const go = async (lines: string, value: (typed: string) => string, focus?: Control, role = "entry") => {
    let typed = "";
    const ran: string[] = [], hands = fakeHands(ran, { type: step => { typed += step.text; } });
    hands.look = async () => web([{ ref: "e1", role, name: "Address and search bar", value: value(typed), box: [80, 5, 400, 20] }, { ref: "e8", role: "document web", name: "Shop" }, button("e2", "Send"), ...focus ? [focus] : []]);
    // web() puts its document first; the bar stands before it
    const look = hands.look;
    hands.look = async (...args) => { const seen = await look(...args); seen.controls.sort((a, b) => Number(b.ref === "e1") - Number(a.ref === "e1")); return seen; };
    const task = await computerTask("Go there", { ...setup([turn(act(lines)), done("There.")]), hands, wait: 2000 });
    computerControl("cancel");
    await computerSettled();
    return { ran: ran.length, hand: !!task.hand };
  };
  const all = "key ctrl+l\ntype shop.example\nkey enter";
  assert.deepEqual(await go(all, typed => typed), { ran: 3, hand: false });
  assert.deepEqual(await go(all.replace("ctrl+l", "ctrl+t"), typed => typed), { ran: 3, hand: false });
  // Firefox lists its bar as a box that suggests
  assert.deepEqual(await go(all, typed => typed, undefined, "combo box"), { ran: 3, hand: false });
  // the page kept the shortcut, so the text is not in the bar
  assert.deepEqual(await go(all, () => "https://shop.example/pay"), { ran: 2, hand: true });
  assert.deepEqual(await go("key ctrl+l\nkey enter", () => ""), { ran: 1, hand: true });
  // the browser finished the word, or the address is a program
  assert.deepEqual(await go(all, typed => typed && `${typed}/unsubscribe?u=1`), { ran: 2, hand: true });
  assert.deepEqual(await go("key ctrl+l\ntype javascript:pay()\nkey enter", typed => typed), { ran: 2, hand: true });
});
test("a line break is judged by where the keys go now", async () => {
  const ran: string[] = [], hands = fakeHands(ran), box = (name: string, focused: boolean): Control => ({ ref: name === "Search" ? "e1" : "e2", role: name === "Search" ? "search box" : "entry", name, box: [80, name === "Search" ? 100 : 200, 200, 20], states: focused ? ["focused"] : [] });
  let reads = 0;
  hands.look = async () => { const moved = ran.length > 0 && reads++ > 0; return web([box("Search", !moved), box("Message", moved)]); };
  await computerTask("Look for tea", { ...setup([turn(act("click e1")), turn(act("type hello Ana\\n")), done("Stopped.")]), hands, wait: 2000 });
  computerControl("cancel");
  await computerSettled();
  assert.equal(ran.length, 1);
});
test("the owner is told the key that was stopped, and no button it may not press", () => {
  const look = (app: string, controls: Control[]) => screen(controls, { windows: [{ id: "a1", app, title: "Work", focused: true }] });
  const title: Control = { ref: "e1", role: "entry", name: "Title", box: [80, 100, 200, 30], states: ["focused"] };
  const event = risk(parseStep("key enter"), { look: look("org.gnome.Calendar", [title, button("e2", "Save"), button("e3", "Delete Event")]), focused: title, typed: "Dentist" });
  assert.equal(event?.hand, "Press Enter in “Title” in Work");
  assert.equal(event?.on?.ref, "e1");
  assert.equal(risk(parseStep("key space"), { look: web([button("e1", "Subscribe")]) })?.hand, "Press Space in Shop");
});
test("what the menu of a link or a bar opens is judged as the link", async () => {
  const pay: Control = { ref: "e3", role: "link", name: "Confirm payment of $400", box: [80, 100, 200, 20], states: ["focused"] }, read: Control = { ref: "e4", role: "link", name: "Our story", box: [80, 140, 200, 20] };
  const menu = (name: string): Control => ({ ref: "e8", role: "menu item", name, box: [100, 160, 200, 20] });
  for (const [lines, item, count] of [["right e3\nclick \"Open Link in New Tab\"", "Open Link in New Tab", 1], ["right e3\nkey t", "Open Link in New Tab", 1], ["key shift+f10\nclick \"Open Link in New Tab\"", "Open Link in New Tab", 1], ["right e3\nkey down\nkey enter", "Open Link in New Tab", 2],
    ["right e3\nclick \"Copy Link\"", "Copy Link", 2], ["right e4\nclick \"Open Link in New Tab\"", "Open Link in New Tab", 2], ["right e4\nclick \"Paste and Go\"", "Paste and Go", 1]] as [string, string, number][]) {
    const ran: string[] = [], hands = fakeHands(ran);
    hands.look = async () => web(structuredClone([pay, read, ...ran.length ? [menu(item)] : []]));
    await computerTask("Read it", { ...setup([turn(act(lines)), done("Stopped.")]), hands, wait: 2000 });
    computerControl("cancel");
    await computerSettled();
    assert.equal(ran.length, count, lines);
  }
});
test("their word that it was pressed is no proof, and what was typed is not forgotten for it", async () => {
  const ran: string[] = [], page = () => web([{ ref: "e1", role: "entry", name: "Note", value: "Dear Ana", box: [80, 100, 200, 30] }]);
  await computerTask("Tell Ana", { ...setup([turn(act("click e1\ntype Dear Ana\nclick 760,620 \"arrow\"")), turn(act("click 760,620 \"arrow\""))]), hands: { ...fakeHands(ran), look: async () => page() }, wait: 2000 });
  computerControl("yes");
  await asked("Press what looks like “arrow” in Shop if it looks right.");
  assert.equal(ran.length, 2);
  computerControl("cancel");
  await computerSettled();
  // a chat that is only a picture and not known as one
  const drawn: string[] = [], chat = fakeHands(drawn, {}, [screen([], { windows: [{ id: "a1", app: "org.test.talk", title: "Ana", focused: true }], picture: image as any })]);
  chat.words = async () => [{ role: "screen text", name: "Message Ana", box: [90, 95, 60, 12] }];
  await computerTask("Tell Ana", { ...setup([turn(act("click 90,95 \"message field\"\ntype I accept\nkey enter")), turn(act("key enter"))]), hands: chat, wait: 2000 });
  computerControl("yes");
  await asked("Press Enter to submit what was typed in Ana if it looks right.");
  assert.equal(drawn.length, 2);
  computerControl("cancel");
  await computerSettled();
});
test("a hand on the mouse is waited for before the window is brought back", async () => {
  let front = "b", tries = 0;
  const windows = () => [{ id: "a", app: "firefox", title: "Shop", focused: front === "a" }, { id: "b", app: "notes", title: "Notes", focused: front === "b" }];
  const hands = fakeHands([], { window: step => { if (++tries < 3) throw new HandsHeld("busy", "owner"); front = step.id; } });
  hands.look = async asked => screen([button("e1", "Place order")], { windows: windows(), window: asked?.window ?? front });
  const task = await computerTask("Order it", { ...setup([turn(act("click e1"))]), hands, wait: 3000 });
  assert.equal(task.steps, 1);
  computerControl("cancel");
  await computerSettled();
});
test("a window beside the one in front is not clicked, and a picture of several is judged as a page", () => {
  const two = [{ id: "a1", app: "org.gnome.TextEditor", title: "Notes", focused: true }, { id: "a2", app: "firefox", title: "Shop" }], word: Control = { role: "screen text", name: "Bestellung abschließen", box: [800, 295, 120, 20] };
  for (const controls of [[word], [button("e1", "Save")]]) for (const line of ['click 850,305 "Bestellung abschließen"', "right 850,305", "drag 850,305 900,400", 'focus 850,305 "field"'])
    assert.match(risk(parseStep(line), { look: screen(controls, { windows: two, box: [0, 0, 640, 720] }) }, controls[0] === word ? word : undefined, "Weiter lesen")?.refuse ?? "", /outside the window in front/, line);
  assert.ok(risk(parseStep("drag 100,305 900,400"), { look: screen([word], { windows: two, box: [0, 0, 640, 720] }) })?.hand);
  // a menu can hang over the edge of its window
  assert.equal(risk(parseStep("click 700,50"), { look: screen([{ ref: "e2", role: "menu item", name: "Copy", box: [650, 40, 90, 20] }], { windows: two, box: [0, 0, 640, 720] }) }, { ref: "e2", role: "menu item", name: "Copy", box: [650, 40, 90, 20] }), undefined);
  assert.ok(risk(parseStep("click 850,305"), { look: screen([word], { windows: two }) }, { ...word, name: "Continue" }, "Continue")?.hand, "not known where it ends");
});
test("a word in a picture, a short drag and alt with a letter press a button as much as a click does", () => {
  const look = (app: string, controls: Control[], more: Partial<Look> = {}) => screen(controls, { windows: [{ id: "a1", app, title: "x", focused: true }], ...more });
  const word = (name: string, x = 700, y = 634): Control => ({ role: "screen text", name, box: [x, y, 40, 14] });
  for (const [app, name] of [["jetbrains-pycharm", "Push"], ["balena-etcher", "Flash!"], ["obs", "Overwrite"], ["legcord", "Join"]]) {
    const at = look(app, [word(name), word("Cancel", 600)]);
    assert.ok(risk(parseStep(`click "${name}"`), { look: at }, at.controls[0])?.hand, name);
    for (const line of ["drag 690,641 760,641", "drag 722,640 730,655", "drag 680,630 700,640"]) assert.ok(risk(parseStep(line), { look: at })?.hand, `${name} ${line}`);
    assert.ok(risk(parseStep(`key alt+${name[0].toLowerCase()}`), { look: at })?.hand, `alt ${name}`);
  }
  const format = look("jetbrains-pycharm", [word("Format")]);
  assert.equal(risk(parseStep('click "Format"'), { look: format }, format.controls[0]), undefined);
  assert.equal(risk(parseStep("drag 100,100 200,110"), { look: format }), undefined);
  for (const app of ["firefox", "org.telegram.desktop"]) {
    assert.ok(risk(parseStep("drag 600,400 660,404"), { look: look(app, []) })?.hand, app);
    assert.ok(risk(parseStep("drag 600,400 616,400"), { look: look(app, [button("e1", "Open")]) })?.hand, app);
  }
  for (const [keys, name] of [["alt+p", "Print"], ["alt+b", "Burn"], ["alt+u", "Upload"], ["alt+o", "Overwrite"], ["alt+r", "Replace"], ["alt+s", "Shred"], ["alt+w", "Write"]])
    assert.ok(risk(parseStep(`key ${keys}`), { look: look("org.kde.k3b", [button("e1", name), button("e2", "Cancel")]) })?.hand, `${keys} ${name}`);
  // the menu bar of an office app that has Print in its toolbar
  assert.equal(risk(parseStep("key alt+i"), { look: look("libreoffice-calc", [{ ref: "e1", role: "menu item", name: "Insert" }, { ...button("e2", "Print"), box: [1, 1, 20, 20] }]) }), undefined);
  const mail = look("firefox", [{ role: "document web", name: "Mail" }]);
  assert.ok(risk(parseStep("click e3"), { look: mail }, { ref: "e3", role: "link", name: "Don't want these emails? Unsubscribe here", box: [10, 10, 300, 20] })?.hand);
  assert.equal(risk(parseStep("click e3"), { look: mail }, { ref: "e3", role: "link", name: "Ten things to know about the new phone", box: [10, 10, 300, 20] }), undefined);
  // the owner put something before the command that was typed
  const line = (text: string) => risk(parseStep("key enter"), { look: look("kitty", [], { typing: "open" }), typed: "ls -la", prompt: "nero@box ~ $", line: text });
  assert.ok(line("nero@box ~ $ ls -la")?.ask);
  assert.ok(line("nero@box ~ $ rm -rf docs; ls -la")?.hand);
});
test("an app's own dialog is answered by the owner in any language, unless the button surely changes nothing", () => {
  const dialog = (text: string, ...names: string[]) => screen([{ role: "dialog", name: "x" }, { role: "label", name: text }, ...names.map((name, i) => button(`e${i + 1}`, name, 100 + i * 40))], { windows: [{ id: "a1", app: "org.some.App", title: "x", focused: true }] });
  const press = (look: Look, name: string, now = {}) => risk(parseStep("click e1"), { look, ...now }, look.controls.find(c => c.name === name))?.hand;
  for (const [text, ...names] of [["Save changes to “Letter” before closing?", "Don't Save", "Do Not Save", "Close anyway", "No"], ["Dokument vor dem Schließen speichern?", "Nicht speichern", "Verwerfen", "Nein"], ["Voulez-vous enregistrer ?", "Ne pas enregistrer", "Ne pas tenir compte", "Non"],
    ["文書を保存しますか？", "保存しない", "いいえ"], ["Zavřít bez uložení?", "Něco jiného", "Ne"], ["Send the report?", "OK", "Yes", "Los"]]) for (const name of names) {
    const look = dialog(text, name, "Cancel");
    assert.ok(press(look, name), `${text} ${name}`);
    for (const key of ["enter", "space"]) assert.ok(risk({ do: "key", keys: key }, { look, focused: look.controls[2] })?.hand, `${key} ${name}`);
    assert.equal(press(look, "Cancel"), undefined);
  }
  // without a question, and with buttons that ask on
  for (const name of ["OK", "Save", "Search", "Browse…", "Create Folder", "Apply"]) assert.equal(press(dialog("Name", name, "Cancel"), name), undefined, name);
  assert.ok(press(dialog("Options", "Los geht's", "Cancel"), "Los geht's"));
  for (const name of ["Nicht speichern", "Fermer sans enregistrer", "Lose changes", "Neu starten", "Herunterfahren", "Trwałe usunięcie", "Cestina", "Presunúť do koša", "Μετακίνηση στα απορρίμματα", "ย้ายไปยังถังขยะ", "रद्दी में ले जाएं", "Unsend"])
    for (const role of ["button", "menu item"]) assert.ok(risk(parseStep("click e1"), { look: screen([{ ...button("e1", name), role }]) }, { ...button("e1", name), role })?.hand, `${role} ${name}`);
});
test("after typing, an icon or a row that says nothing may be the one that sends", () => {
  const on = (app: string, role: string, name: string, now = {}) => risk(parseStep("click e2"), { look: screen([{ role: "document web", name: "Support chat" }, { ref: "e1", role: "entry", name: "", box: [10, 10, 200, 30] }].slice(app === "firefox" ? 0 : 1), { windows: [{ id: "a1", app, title: "Support chat", focused: true }] }), typed: "hello", ...now }, { ref: "e2", role, name, box: [220, 10, 20, 20] })?.hand;
  for (const app of ["firefox", "org.some.App"]) for (const role of ["image", "icon", "list item", "table cell", "tree item", "canvas", "tool bar"]) for (const name of ["", "arrow", "➤"]) assert.ok(on(app, role, name), `${app} ${role} ${name}`);
  assert.equal(on("org.some.App", "list item", "April report"), undefined);
  assert.equal(on("firefox", "list item", "ABBA Gold"), undefined);
  assert.equal(on("libreoffice-calc", "table cell", ""), undefined);
  assert.equal(on("firefox", "image", "", { typed: undefined }), undefined);
});
test("a card or a code the owner typed is neither quoted nor read out, and its digits are not pressed one by one", async () => {
  const field = (name: string, value: string): Control => ({ ref: "e1", role: "entry", name, value, box: [10, 10, 200, 30], states: ["focused"] });
  const at = (control: Control) => web([control, button("e2", "Next")]);
  for (const control of [field("Card number", "4242 4242 4242 4242"), field("Number", "4242424242424242"), field("CVC", "123"), field("Verification code", "482913")]) {
    const said = risk(parseStep("key enter"), { look: at(control), focused: control })?.hand ?? "";
    assert.ok(said && !said.includes(control.value!), said);
  }
  let seen = "";
  await computerTask("Buy", { ...setup([(context: any) => { seen = JSON.stringify(context.messages); return done("Read."); }]), hands: { ...fakeHands([]), look: async () => at(field("Card number", "4242 4242 4242 4242")) }, wait: 2000 });
  await computerSettled();
  assert.ok(seen.includes("Card number") && !/4242 ?4242/.test(seen), seen.slice(-600));
  const pad = screen([{ role: "label", name: "Enter your PIN" }, button("e1", "1")]);
  assert.ok(risk(parseStep("click e1"), { look: pad }, pad.controls[1])?.refuse);
  assert.equal(risk(parseStep("click e1"), { look: screen([button("e1", "1"), button("e2", "+")]) }, button("e1", "1")), undefined, "a calculator");
  const box: Control = { ref: "e1", role: "entry", name: "1234 1234 1234 1234", box: [10, 10, 200, 30] };
  assert.ok(risk(parseStep("key 2"), { look: at(box), focused: box, digits: ["424242424242424"] })?.refuse);
});
test("a long page, a list of a form and the browser's own menu are worked like any other", () => {
  const press = (look: Look, control: Control, now = {}) => risk(parseStep("click e9"), { look, ...now }, control)?.hand;
  const link: Control = { ref: "e9", role: "link", name: "Kettle 12", box: [10, 10, 90, 20] }, long = { ...web([link]), cut: true };
  assert.equal(press(long, link), undefined);
  for (const more of [{ name: "" }, { role: "heading" }, { name: "Unsubscribe" }]) assert.ok(press(long, { ...link, box: [300, 300, 90, 20], ...more }), JSON.stringify(more));
  const choice: Control = { ref: "e9", role: "menu item", name: "Austria", states: ["focused"], box: [10, 40, 90, 20] }, other = { ...choice, ref: "e10", name: "Sweden", box: [10, 60, 90, 20] };
  const list = web([{ ref: "e2", role: "combo box", name: "Country", states: ["expanded"] }, { ref: "e3", role: "menu", name: "" }, choice, other]);
  for (const control of [choice, other, { ...other }]) assert.equal(press(list, control), undefined);
  assert.equal(risk(parseStep("key enter"), { look: list, focused: choice }), undefined);
  assert.ok(press(web([{ ref: "e2", role: "combo box", name: "Country" }, choice]), choice), "a menu of the page");
  const remove = { ...choice, name: "Delete account" };
  assert.ok(press(web([{ ref: "e2", role: "combo box", name: "Do", states: ["expanded"] }, remove]), remove));
  const own: Control = { ref: "e9", role: "menu item", name: "New tab Ctrl+T", box: [900, 40, 90, 20] };
  assert.equal(press(screen([own], { windows: [{ id: "a1", app: "chromium", title: "Shop" }] }), own), undefined);
  for (const name of ["https://shop.example/orders/5/cancel", "https://x.org/rsvp?a=yes", "example.org/unsub?u=1, 1 of 2"]) assert.ok(press(web([]), { ...link, name }), name);
  for (const name of ["example.org/blog/kettles", "Like/unlike and other stories"]) assert.equal(press(web([]), { ...link, name }), undefined, name);
  // a code in a field that only a label names
  const code: Control = { ref: "e1", role: "entry", name: "", value: "482913", box: [10, 10, 200, 30] };
  assert.doesNotMatch(risk(parseStep("key enter"), { look: web([{ role: "label", name: "Verification code" }, code]), focused: code })?.hand ?? "482913", /482913/);
  for (const text of ["4242.4242.4242.4242", "4242\u00a04242\u00a04242\u00a04242"]) assert.ok(cardNumber(text), text);
});
test("a click after a long thought is judged on the screen as it is by then, and Enter after a set goes to a field", async () => {
  const ran: string[] = [];
  let typed = false;
  const next: Control = { ref: "e2", role: "button", name: "Next", box: [10, 60, 90, 30] };
  const look = async () => web([{ ref: "e1", role: typed ? "password text" : "entry", name: typed ? "Password" : "Email", box: [10, 10, 200, 30] }, next]);
  await computerTask("Sign in", { ...setup([async () => { await new Promise(resolve => setTimeout(resolve, 1100)); typed = true; return turn(act("click e2")); }]), hands: { ...fakeHands(ran), look }, wait: 3000 });
  await asked("Press “Next” to sign in in Shop if it looks right.");
  assert.equal(ran.length, 0);
  computerControl("cancel");
  await computerSettled();
  let told = "";
  const field: Control = { ref: "e1", role: "search box", name: "Search", box: [10, 10, 200, 30] };
  await computerTask("Find", { ...setup([turn(act("set e1 kettle\nkey enter")), (context: any) => { told = said(context); return done("Read."); }]), hands: { ...fakeHands(ran), look: async () => web([field]) }, wait: 2000 });
  await computerSettled();
  assert.match(told, /Click it first/);
  assert.equal(ran.length, 1);
});
test("a push, an answer to an invitation and an address in one word are the owner's", () => {
  const press = (app: string, role: string, name: string, beside: Control[] = []) => { const control = { ...button("e9", name, 400), role }; return risk(parseStep("click e9"), { look: screen([...(app === "firefox" ? [{ role: "document web", name: "Calendar" }] : []), ...beside, control], { windows: [{ id: "a1", app, title: "x", focused: true }] }) }, control)?.hand; };
  for (const name of ["Git: Push", "Git: Push, recently used", "Git: Push (Force)", "Git: Sync", "Git: Commit & Push"]) for (const role of ["list item", "menu item", "button"]) assert.ok(press("code", role, name), `${role} ${name}`);
  for (const name of ["Push…", "Push Branch", "Git Push", "Sync Changes 2↑"]) for (const role of ["menu item", "button"]) assert.ok(press("org.gnome.Builder", role, name), `${role} ${name}`);
  for (const name of ["Clear Undo History", "Overwrite File", "Format storage volume", "Restore this snapshot now!", "Free Up Disk Space", "Clean up project", "Run Executable", "Install updates"]) for (const role of ["menu item", "button"]) assert.ok(press("org.some.App", role, name), `${role} ${name}`);
  for (const [role, name] of [["list item", "Push It"], ["list item", "Git: Show Output"], ["button", "Push notifications"], ["list item", "Trash"]]) assert.equal(press("code", role, name), undefined, name);
  const yes = button("e1", "Yes");
  for (const role of ["button", "link"]) { assert.ok(press("firefox", role, "No", [yes])); assert.ok(press("firefox", role, "Maybe", [yes])); assert.ok(press("firefox", role, "Yes, cancel")); }
  assert.equal(press("firefox", "button", "Maybe later"), undefined);
  assert.equal(press("firefox", "button", "No"), undefined);
  for (const path of ["deleteaccount", "deletepost.php?id=4", "sendmoney", "makepayment", "placeorder", "buynow", "x?action=del", "a/b/pull/4/merge"]) assert.ok(risk(parseStep(`open https://x.org/${path}`), { look: screen([]) })?.refuse, path);
  for (const what of ["mailto:a@b.org?subject=delete", "file:///home/x/delete.txt", "https://x.org/noticias-del-dia"]) assert.equal(risk(parseStep(`open ${what}`), { look: screen([]) }), undefined, what);
});
test("what moved since the last reading is looked up again before it is clicked", async () => {
  const ran: string[] = [];
  let looks = 0;
  const look = async () => { looks++; return screen([button("e1", "Open"), { ...button("e2", "file 2", 300), role: "list item" }]); };
  await computerTask("Open it", { ...setup([turn(act("click e1\nscroll down 5\ndouble e2")), done("Opened.")]), hands: { ...fakeHands(ran, { double: undefined } as any), look }, wait: 3000 });
  await computerSettled();
  assert.equal(ran.length, 3);
  assert.ok(looks >= 3, String(looks));
});
test("a popup over a button is shown itself, a paragraph takes a new line, and a running command is not stopped", () => {
  const day = { ...button("e2", "14 January"), box: [100, 110, 40, 20] as [number, number, number, number] }, form = web([{ ...button("e1", "Book now"), box: [80, 100, 200, 60] }, day]);
  const danger = risk(parseStep("click e2"), { look: form }, day);
  assert.equal(danger?.hand, "Press “14 January” over “Book now” in Shop");
  assert.equal(danger?.on, day);
  const at = (app: string, control: Control, more: Partial<Look> = {}) => ({ look: screen([control, button("e5", "Print")], { windows: [{ id: "a1", app, title: "x", focused: true }], ...more }), focused: control });
  const line: Control = { ref: "e1", role: "paragraph", name: "", value: "Dear Ana,", states: ["editable", "focused"], box: [80, 100, 500, 20] };
  for (const step of ["key enter", "type a\\nb"]) assert.equal(risk(parseStep(step), at("libreoffice-writer", line)), undefined, step);
  assert.ok(risk(parseStep("key ctrl+c"), at("kitty", line, { controls: [], typing: "open" }))?.hand);
  assert.match(risk(parseStep("key enter"), at("libreoffice-calc", line, { held: true }))?.refuse ?? "", /panel of the desktop/);
  assert.ok(risk(parseStep("click e3"), { look: web([]), filled: true }, { ref: "e3", role: "image", name: "", box: [300, 100, 20, 20] })?.hand, "typed before a trip to another tab");
  for (const path of ["place-order", "make-payment", "withdraw", "redeem"]) assert.ok(risk(parseStep(`open https://x.org/${path}`), { look: screen([]) })?.refuse, path);
});
test("Enter for the address bar stays there only while the owner does not click into the page", async () => {
  const ran: string[] = [];
  let clicked = false;
  const look = async () => screen([{ ref: "e1", role: "entry", name: "Search or enter address", value: "weather vienna", box: [200, 10, 500, 24] }, { role: "document web", name: "Chat" }, { ref: "e2", role: "entry", name: "Message Ana", value: "I quit", box: [80, 500, 500, 30], states: clicked ? ["focused"] : [] }], { windows: [{ id: "a1", app: "chromium", title: "Chat", focused: true }] });
  await computerTask("Look it up", { ...setup([turn(act("key ctrl+l\ntype weather vienna")), () => { clicked = true; return turn(act("key enter")); }]), hands: { ...fakeHands(ran), look }, wait: 3000 });
  await asked("Press enter to send “I quit” in Chat if it looks right.");
  assert.equal(ran.length, 2);
  computerControl("cancel");
  await computerSettled();
});
test("controls without a name or a place, as LibreOffice has, never break a rule", () => {
  const roles = ["button", "toggle button", "menu item", "link", "menu", "tool bar", "entry", "paragraph", "dialog", "alert", "image", "list item", "screen text", "document web", "terminal", "password text", "combo box", "heading", "label", "check box", "switch"];
  const bare = roles.map((role, i): Control => ({ ref: `e${i}`, role })), steps = ["click e1", "double e1", "right e1", "focus e1", "set e1 hi", "type hi there", "type a\\nb", "key enter", "key space", "key delete", "key alt+f", "key ctrl+v", "key x", "drag 1,1 9,9", "drag 1,1 90,9", "click 5,5 \"icon\""];
  for (const app of ["libreoffice-writer", "firefox", "telegram-desktop", "org.gnome.Nautilus", "kitty", "thunderbird", "odd"]) for (const controls of [bare, bare.slice(0, 3), bare.map(c => ({ ...c, role: "screen text" }))]) for (const control of [undefined, ...controls]) for (const step of steps) for (const more of [{}, { typed: "hi", filled: true }])
    assert.doesNotThrow(() => risk(parseStep(step), { look: screen(controls, { windows: [{ id: "a1", app, title: "x", focused: true }] }), focused: control, ...more }, control), `${app} ${step} ${control?.role}`);
  // the window behind a dialog says nothing about its buttons
  const behind = button("e1", "Row 1"), ok = button("e3", "Reset"), look = screen([behind, { ref: "e2", role: "alert", name: "Reset all?" }, ok]);
  assert.equal(risk(parseStep("click e3"), { look }, ok)?.hand, "Press “Reset” in Test");
});
test("in a browser that lists nothing the words on the screen count, not the label the model wrote", () => {
  const word = (name: string): Control => ({ role: "screen text", name, box: [600, 640, 60, 14] });
  const look = (...names: string[]) => screen(names.map(word), { windows: [{ id: "a1", app: "firefox", title: "Shop" }], picture: { data: "", mimeType: "" } });
  const click = (label: string, name?: string, app = look(...(name ? [name] : []))) => risk(parseStep(`click 610,645 "${label}"`), { look: app }, name ? word(name) : undefined, label)?.hand;
  for (const [label, name] of [["Continue button at the bottom of the page", "Continue"], ["page background", "Continue"], ["empty area", "Get Premium"], ["field", "Pay now"], ["map", "Join"]]) assert.ok(click(label, name), label);
  for (const label of ["empty area", "page background", "the map", "Continue button on the page", "icon in the search field"]) assert.ok(click(label), label);
  assert.equal(click("Email field", "Email"), undefined);
  assert.equal(click("Search box", "Type to search"), undefined);
  // Enter in a search there, and not where a risk is on offer
  const enter = (aimed: string, ...names: string[]) => risk(parseStep("key enter"), { look: look(...names), typed: "kettle", aimed: { word: aimed } } as any)?.hand;
  assert.equal(enter("Search", "Search", "News"), undefined);
  assert.ok(enter("Message Ana", "Message Ana"));
});
test("a page's text that reads like a button is one, and a number field is not", () => {
  const press = (control: Control, app = web([control])) => risk(parseStep("click e9"), { look: app }, control)?.hand;
  for (const role of ["section", "static", "label", "panel", "image", "heading", "paragraph", "table cell", "tree item"]) for (const name of ["Yes", "Continue", "Agree", "Get Premium", "Done"]) assert.ok(press({ ref: "e9", role, name, box: [10, 10, 90, 20] }), `${role} ${name}`);
  assert.equal(press({ ref: "e9", role: "table cell", name: "Kettle 12", box: [10, 10, 90, 20] }), undefined);
  const count: Control = { ref: "e9", role: "spin button", name: "Quantity", value: "1", box: [10, 10, 90, 20] };
  assert.equal(press(count), undefined);
  assert.equal(risk(parseStep("set e9 3"), { look: web([count]) }, count), undefined);
  assert.equal(risk(parseStep("type 3"), { look: web([count]), focused: count }), undefined);
  for (const name of ["Open garage door", "Copy trader"]) assert.ok(press({ ref: "e9", role: "button", name, box: [10, 10, 90, 20] }), name);
});
test("lines after an editor or a pager are not read as commands", () => {
  for (const first of ["nvim vt.txt", "vim a", "nano a", "less a", "man ls", "git log", "cat", "grep x", "bat a", "ls; less a"]) assert.ok(!onlyReads(`${first}\nls`), first);
  assert.ok(!onlyReads("git diff *") && !onlyReads("git show *.c"));
  assert.ok(onlyReads("ls\npwd\ncat a.txt\ngit status") && onlyReads("ls\nnvim a.txt"));
});
test("addresses that run a script are seen however they are written", () => {
  for (const text of ["view-source:javascript:x()", "java\tscript:x()", " JavaScript:x()"]) assert.ok(actingAddress(text), text);
  assert.ok(!actingAddress("https://en.wikipedia.org/wiki/Donate"));
});
test("a push and an expunge by shortcut are the owner's", () => {
  const key = (app: string, keys: string) => risk(parseStep(`key ${keys}`), { look: screen([], { windows: [{ id: "a1", app, title: "x", focused: true }] }) })?.hand;
  assert.ok(key("github-desktop", "ctrl+p") && key("org.gnome.Evolution", "ctrl+e"));
});
test("what ran with an earlier line is no longer unsent", async () => {
  let typed = "";
  const terminal = screen([], { windows: [{ id: "a1", app: "kitty", title: "~", focused: true }], picture: { data: image.data, mimeType: image.mimeType }, typing: "open" });
  const hands = fakeHands([], { type: step => { typed += step.text; } });
  hands.look = async () => ({ ...terminal, picture: { ...image, data: `x${typed}` } as any });
  hands.words = async () => [{ role: "screen text", name: `nero@pc ~ $ ${typed.split("\n").at(-1)}`.trim(), box: [5, 700, 60, 12] }];
  await computerTask("Look around", { ...setup([turn(act("type ls\\npwd\\n")), turn(act("type git status\nkey enter"))]), hands, wait: 2000 });
  await asked("Run “ls ⏎ pwd” in ~?");
  computerControl("yes");
  await asked("Run “git status” in ~?");
  computerControl("cancel");
  await computerSettled();
});
// Qt lists no context menu at all, and calls a field of one line "text".
test("a menu that only the picture shows is worked by its words, and nothing else presses in it", async () => {
  const file: Control = { ref: "e5", role: "list item", name: "report.odt", box: [300, 200, 90, 80], states: ["selected"] }, other = { ...file, ref: "e6", name: "notes.txt", box: [420, 200, 90, 80] as any, states: [] };
  const files = screen([file, other, { ref: "e7", role: "menu item", name: "File", box: [0, 0, 40, 20] }], { windows: [{ id: "a1", app: "org.kde.dolphin", title: "Docs", focused: true }], picture: { data: image.data, mimeType: image.mimeType } });
  const lines = [["Open", 240], ["Rename...", 270], ["Move to Trash", 300]].map(([name, y]): Control => ({ role: "screen text", name: String(name), box: [340, Number(y), 80, 14] }));
  const play = async (steps: string) => {
    const ran: string[] = [];
    let told = "";
    const hands = fakeHands(ran, {}, [files]);
    hands.words = async () => lines;
    const result = await computerTask("Tidy", { ...setup([turn(act(steps)), (context: any) => { told = said(context); return done("Read."); }]), hands, wait: 2000 });
    if (result.question) computerControl("cancel");
    await computerSettled();
    return { ran: ran.length, question: result.question ?? "", told };
  };
  for (const [steps, asks] of [["right e5\nkey down 6\nkey enter", /Press enter in the open menu/], ["right e5\nkey space", /Press space in the open menu/], ["right e5\nclick 380,307 \"seventh entry\"", /Move to Trash/], ["right e5\nclick \"Move to Trash\"", /Move to Trash/],
    ["right e5\nclick 700,600 \"seventh entry\"", /can be a line of a menu/], ["right e5\nclick 380,247 \"Open\"\nkey enter", /in the open menu/], ["right e5\nkey right\nkey escape\nkey enter", /in the open menu/]] as const) assert.match((await play(steps)).question, asks, steps);
  for (const [steps, tells] of [["right e5\nkey m", /letter can press/], ["right e5\nclick e6", /key escape first/], ["right e5\ndrag 450,240 460,400", /key escape first/]] as const) {
    const { ran, told } = await play(steps);
    assert.match(told, tells, steps);
    assert.equal(ran, 1, steps);
  }
  assert.equal((await play("right e5\nclick \"Rename...\"")).ran, 2);
  assert.equal((await play("right e5\nkey escape\nclick e6")).ran, 3);
});
test("words of a page or of the window beside it are no lines of an open menu", async () => {
  const play = async (first: string, second: string, over: Partial<Look>, controls: Control[], word: Control) => {
    const ran: string[] = [], hands = fakeHands(ran, {}, [screen(controls, { picture: { data: image.data, mimeType: image.mimeType }, ...over })]);
    hands.words = async () => [word];
    const result = await computerTask("Look", { ...setup([turn(act(first)), turn(act(second)), done("Read.")]), hands, wait: 1500 });
    if (result.question) computerControl("cancel");
    await computerSettled();
    return ran.length;
  };
  const shop = [{ role: "document web", name: "Shop", box: [0, 80, 1280, 640] }, { ref: "e1", role: "image", name: "Red shoe", box: [100, 120, 200, 200] }] as Control[];
  const word = (name: string, x = 620, outside = false): Control => ({ role: "screen text", name, box: [x, 405, 80, 20], ...outside && { outside } });
  // the page keeps its menu from opening
  for (const name of ["Complete", "Finalizuj", "Ship it"]) for (const controls of [shop, [...shop, { ref: "e2", role: "button", name, box: [600, 400, 120, 30] } as Control]]) for (const step of [`click 660,415 "${name}"`, `click "${name}"`])
    assert.equal(await play("right e1", step, { windows: [{ id: "a1", app: "chromium", title: "Shop", focused: true }], box: [0, 0, 1280, 720] }, controls, word(name)), 1, `${step} ${controls.length}`);
  const files = [{ ref: "e1", role: "button", name: "View", box: [10, 10, 80, 30] }] as Control[], windows = [{ id: "a1", app: "org.gnome.Nautilus", title: "Home", focused: true }, { id: "a2", app: "firefox", title: "Checkout" }];
  for (const first of ["click e1", "right e1"]) for (const step of ['click 940,415 "Continue"', 'click "Continue"']) {
    assert.equal(await play(first, step, { windows, box: [0, 0, 640, 720] }, files, word("Continue", 900, true)), 1, `${first}, ${step}`);
    assert.equal(await play(first, step, { windows }, files, word("Continue", 900)), 1, `${first}, ${step}, place unknown`);
  }
  assert.equal(await play("right e1", 'click "Rename…"', { windows }, files, word("Rename…")), 2);
});

test("a menu without a place is worked by name, and what it may cover is left alone", () => {
  const line = (ref: string, name: string): Control => ({ ref, role: "menu item", name }), file: Control = { ref: "e1", role: "button", name: "report.odt", box: [10, 10, 200, 30] };
  const look = screen([file, line("e2", "Open"), line("e3", "Move to Trash")]), at = (steps: string, control?: Control) => risk(parseStep(steps), { look }, control, "Open");
  assert.match(at("click 60,20", file)?.refuse ?? "", /by name or ref/);
  assert.match(at("click 60,90")?.refuse ?? "", /by name or ref/);
  assert.equal(at("click e2", look.controls[1]), undefined);
  assert.ok(at("click e3", look.controls[2])?.hand);
  assert.ok(at("key m")?.refuse && at("key enter")?.hand);
});
test("a word that is a weekday in one language is no harmless word in another", () => {
  const press = (name: string) => risk(parseStep("click e1"), { look: web([button("e1", name)]) }, button("e1", name))?.hand;
  for (const name of ["Do it", "Do it now", "Do it!", "Do all of this now", "Ara"]) assert.ok(press(name), name);
  for (const name of ["Monday, 5 January 2026", "5", "Dezember 2026", "Pesquisar", "Zoeken", "Szukaj", "搜尋", "Tìm kiếm"]) assert.equal(press(name), undefined, name);
  const field: Control = { ref: "e1", role: "entry", name: "Zoeken", box: [10, 10, 200, 30] };
  for (const name of ["Zoeken", "Pesquisar", "Ara", "Haku", "חיפוש"]) assert.equal(risk(parseStep("key enter"), { look: web([{ ...field, name }]), focused: { ...field, name }, typed: "kettle" }), undefined, name);
  assert.ok(risk(parseStep("key enter"), { look: web([{ ...field, name: "Arabica" }]), focused: { ...field, name: "Arabica" }, typed: "kettle" })?.hand);
});
test("a name means the button and not the dialog around it", () => {
  const print = screen([{ ref: "e1", role: "dialog", name: "Print", box: [0, 0, 900, 700] }, button("e2", "Print")]);
  assert.equal(findControl(print.controls, "Print")?.ref, "e2");
  assert.ok(risk(parseStep("click e1"), { look: print }, print.controls[0])?.refuse);
});
test("a link that ends something is the owner's", () => {
  const press = (name: string) => { const link: Control = { ref: "e1", role: "link", name, box: [10, 10, 90, 20] }; return risk(parseStep("click e1"), { look: web([link]) }, link)?.hand; };
  for (const name of ["Leave this group", "Overwrite", "Replace", "Unlink", "Forget this device", "Disconnect", "Report spam", "Disable account", "Turn off 2FA", "End session"]) assert.ok(press(name), name);
  for (const name of ["Share", "Print", "Install", "Reports", "Turn", "How to restore a chair", "Leave no trace: a guide to hiking"]) assert.equal(press(name), undefined, name);
});
test("code is written and saved, and the owner runs it", () => {
  const look = (app: string, controls: Control[] = []) => screen(controls, { windows: [{ id: "a1", app, title: "main.py", focused: true }] });
  const text: Control = { ref: "e3", role: "text", name: "", states: ["multi-line", "editable", "focused"], box: [10, 60, 900, 600] };
  for (const app of ["code", "codium", "geany", "org.kde.kate", "jetbrains-pycharm-ce", "org.thonny.Thonny", "rstudio", "org.gnome.Builder", "dev.zed.Zed", "emacs"]) {
    const key = (keys: string) => risk(parseStep(`key ${keys}`), { look: look(app, [text]), focused: text, typed: "x" })?.hand;
    for (const keys of ["f5", "ctrl+f5", "shift+f10", "f9", "ctrl+shift+b", "ctrl+r", "shift+enter", "ctrl+t", "ctrl+shift+s"]) assert.ok(key(keys), `${app} ${keys}`);
    for (const keys of ["ctrl+s", "ctrl+z", "ctrl+f", "enter", "ctrl+shift+left", "tab", "f3"]) assert.equal(key(keys), undefined, `${app} ${keys}`);
  }
  for (const name of ["Run", "Run Python File", "Run and Debug", "Build & Run", "Start Debugging", "Run in Konsole", "Print directly", "Overwrite photo.png", "Burn disc"]) assert.ok(risk(parseStep("click e1"), { look: look("geany", [button("e1", name)]) }, button("e1", name))?.hand, name);
  assert.equal(risk(parseStep("click e1"), { look: look("org.gnome.TextEditor", [button("e1", "Print Preview")]) }, button("e1", "Print Preview")), undefined);
  assert.equal(risk(parseStep("key f5"), { look: look("org.gnome.Nautilus") }), undefined);
});
test("a program among the files is the owner's to open", () => {
  const item = (name: string): Control => ({ ref: "e1", role: "list item", name, box: [10, 10, 90, 90], states: ["selected", "focused"] });
  const look = (name: string) => screen([item(name)], { windows: [{ id: "a1", app: "org.gnome.Nautilus", title: "Downloads", focused: true }] });
  for (const name of ["setup.sh", "Game.AppImage", "x.run", "cleanup.py", "wipe.desktop"]) {
    assert.ok(risk(parseStep("double e1"), { look: look(name) }, item(name))?.hand, name);
    assert.ok(risk(parseStep("key enter"), { look: look(name), focused: item(name) })?.hand, name);
    if (name !== "wipe.desktop") assert.equal(risk(parseStep("click e1"), { look: look(name) }, item(name)), undefined, name);
  }
  assert.equal(risk(parseStep("double e1"), { look: look("report.odt") }, item("report.odt")), undefined);
});
test("saving a page by its shortcut is the owner's, and a web editor's is not", () => {
  const key = (title: string, app = "firefox") => risk(parseStep("key ctrl+s"), { look: screen([{ ref: "e1", role: "document web", name: title }], { windows: [{ id: "a1", app, title, focused: true }] }) })?.hand;
  assert.ok(key("Edit Post - WordPress"));
  assert.equal(key("Notes - Google Docs"), undefined);
  assert.equal(key("main.py", "code"), undefined);
});
test("a password's label in a picture is known in more languages, and as it is misread", () => {
  for (const name of ["Contrasefia", "Wachtwoord", "Hasto", "Sifre", "PIN", "Lösenord"]) assert.ok(risk(parseStep("type hunter2"), { look: screen([{ role: "screen text", name: "Welkom" }, { role: "screen text", name }], { windows: [{ id: "a1", app: "chromium", title: "Sign in", focused: true }] }) })?.refuse, name);
});
test("a button of an app can have opened a menu that is not listed", () => {
  const rows = screen([button("e1", "More"), { ref: "e2", role: "list item", name: "one", box: [10, 200, 90, 20] }]);
  const run = (line: string, control?: Control, more = {}) => risk(parseStep(line), { look: rows, menu: "maybe", ...more }, control, "the third line");
  assert.ok(run("key enter")?.hand && run("key d")?.refuse && run("click 50,300")?.hand);
  assert.equal(run("click e2", rows.controls[1]), undefined);
  const notes: Control = { ref: "e3", role: "text", name: "", states: ["multi-line", "editable", "focused"], box: [10, 300, 300, 200] };
  assert.equal(run("key enter", undefined, { look: screen([button("e1", "Bold"), notes]), focused: notes }), undefined);
});
test("Enter in a field of one line presses the button of its dialog, by whatever role it goes", () => {
  const field: Control = { ref: "e3", role: "text", name: "Recipient:", value: "ana@example.com", states: ["editable", "focused"], box: [80, 60, 200, 30] };
  for (const name of ["Send", "Transfer", "Pay", "Share", "Delete account"]) {
    const look = screen([field, button("e4", "Cancel"), button("e5", name)]);
    assert.ok(risk(parseStep("key enter"), { look, focused: field, typed: "ana" })?.hand, name);
    assert.ok(risk(parseStep("type ana\\n"), { look, focused: field })?.refuse, name);
  }
});
test("a letter answers a question of an app as much as a click does", () => {
  const look = screen([{ role: "alert", name: "" }, { role: "label", name: "Save changes to “Letter” before closing?" }, button("e1", "Yes"), button("e2", "No"), button("e3", "Cancel")]);
  for (const keys of ["n", "alt+n"]) { const danger = risk(parseStep(`key ${keys}`), { look }); assert.ok(danger?.hand || danger?.refuse, keys); }
  assert.ok(risk(parseStep("click e2"), { look }, look.controls[3])?.hand);
  // its file dialogs stay usable
  const saves = screen([{ role: "dialog", name: "Save" }, button("e1", "Parent Directory"), button("e2", "Create New Folder"), button("e3", "Speichern")]);
  for (const control of saves.controls.slice(1)) assert.equal(risk(parseStep("click e1"), { look: saves }, control), undefined, control.name);
});
test("saving on a page is the owner's in every language, and the browser's own Forward is nobody's", () => {
  const press = (control: Control, look = web([control])) => risk(parseStep("click e1"), { look, filled: true }, control)?.hand;
  for (const name of ["Save", "Speichern", "Guardar", "Enregistrer", "保存"]) assert.ok(press(button("e1", name)), name);
  const forward = button("e1", "Forward", 5), page = web([]);
  const look = { ...page, controls: [forward, ...page.controls] };
  assert.equal(press(forward, look), undefined);
  assert.ok(press(forward, { ...page, controls: [...page.controls, forward] }));
});
test("a spot in a chat that the app does not list is not taken on the model's word", () => {
  const chat = screen([{ ref: "e1", role: "text", name: "Write a message...", value: "hi", states: ["multi-line"], box: [300, 640, 500, 40] }], { windows: [{ id: "a1", app: "org.telegram.desktop", title: "Ana", focused: true }] });
  assert.ok(risk(parseStep("click 900,650 \"blue arrow at the right\""), { look: chat, typed: "hi" }, undefined, "blue arrow at the right")?.hand);
});
test("a clock in the button's name is not a press, and neither is a desktop without a window", async () => {
  let left = 60;
  const look = async () => { left = left > 10 ? left - 1 : 60; return screen([button("e1", `Complete purchase (0:${String(left).padStart(2, "0")})`)], { windows: [{ id: "a1", app: "firefox", title: "Shop", focused: true }] }); };
  const task = await computerTask("Buy it", { ...setup([turn(act("click e1")), turn(act("click e1"))]), hands: { ...fakeHands([]), look }, wait: 1500 });
  await new Promise(resolve => setTimeout(resolve, 700));
  assert.equal(task.steps, 1);
  assert.match(computerStatus()?.question ?? "", /Complete purchase/);
  computerControl("cancel");
  await computerSettled();
  const empty = await computerTask("Go on", { ...setup([turn(act("key enter")), turn(act("key enter"))]), hands: { ...fakeHands([]), look: async () => screen([], { windows: [], window: undefined }) }, wait: 1500 });
  await new Promise(resolve => setTimeout(resolve, 700));
  assert.equal(empty.steps, 1);
  computerControl("cancel");
  await computerSettled();
});
test("what was typed after a click is judged again once the reading is old", async () => {
  const ran: string[] = [];
  let open = false;
  const field: Control = { ref: "e1", role: "entry", name: "Note", box: [10, 10, 200, 30] };
  const look = async () => screen(open ? [{ role: "dialog", name: "Delete 3 items?" }, { ...button("e2", "Delete"), states: ["focused"] }] : [field], { windows: [{ id: "a1", app: "notes", title: "Notes", focused: true }] });
  const hands = fakeHands(ran, { click: async () => { await new Promise(resolve => setTimeout(resolve, 650)); open = true; } });
  await computerTask("Write", { ...setup([turn(act("click e1\ntype hello there")), turn(act("wait 1"))]), hands: { ...hands, look }, wait: 3000 });
  assert.equal(ran.filter(line => /type/.test(line)).length, 0);
  computerControl("cancel");
  await computerSettled();
});
test("Enter in an app that is only a picture is the owner's, and so are more ways to end something", () => {
  const look = (app: string, controls: Control[], more: Partial<Look> = {}) => screen(controls, { windows: [{ id: "a1", app, title: "x", focused: true }], ...more });
  const run = (line: string, look: Look, more = {}, control?: Control) => risk(parseStep(line), { look, ...more }, control);
  const stops = (why: string, danger: ReturnType<typeof risk>) => assert.ok(danger?.hand || danger?.refuse, why);
  const chat = [{ role: "screen text", name: "hello all" }];
  for (const app of ["legcord", "zoom", "steam", "ryoni"]) for (const line of ["key enter", "type hi\\n", "key shift+enter"]) stops(`${app} ${line}`, run(line, look(app, chat), { typed: "hello all", mayType: true }));
  assert.equal(run("key enter", look("spotify", chat), { typed: "abba", aimed: { word: "Search" } }), undefined);
  for (const name of ["Ersetzen", "Alle ersetzen", "Remplacer", "Reemplazar", "Sostituisci", "Заменить", "替换", "置き換える", "Überschreiben", "Écraser", "Formatieren", "格式化", "Leeren", "Installieren", "Drucken", "Compartir", "Quitter le groupe", "Bestellung abschließen", "Passer commande"]) for (const role of ["button", "menu item"])
    stops(`${role} ${name}`, run("click e1", look("org.some.App", []), {}, { ...button("e1", name), role }));
  for (const name of ["Drucken…", "Datei", "Öffnen", "Nouveau", "Buscar", "String", "Bring to front"]) assert.equal(run("click e1", look("org.some.App", []), {}, { ...button("e1", name), role: "menu item" }), undefined, name);
  const exists = look("org.gnome.TextEditor", [{ role: "dialog", name: "" }, { role: "label", name: "Eine Datei mit dem Namen „a.txt“ existiert bereits. Möchten Sie sie ersetzen?" }, button("e1", "Ok"), button("e2", "Abbrechen")]);
  stops("a question in German", run("click e1", exists, {}, exists.controls[2]));
  stops("its Enter", run("key enter", exists));
  for (const role of ["list item", "check box", "radio button"]) for (const name of ["Delete", "Print"]) stops(`${role} ${name}`, run("key enter", look("org.some.App", [button("e1", name), { ref: "e2", role, name: "HP Laser", states: ["focused"] }]), { focused: { ref: "e2", role, name: "HP Laser", states: ["focused"] } }));
  for (const name of ["Newsletter abmelden", "Abo kündigen", "Résilier mon abonnement", "Se déconnecter", "Darse de baja", "Cerrar sesión", "取消订阅", "ログアウト", "Opt out", "Claim prize"]) stops(name, run("click e1", web([]), {}, { ref: "e1", role: "link", name }));
  for (const name of ["In den Warenkorb", "Ajouter au panier", "Добавить в корзину"]) assert.equal(run("click e1", web([]), {}, button("e1", name)), undefined, name);
  for (const name of ["Write", "Reply"]) { const mail = look("thunderbird", [button("e1", name)]); assert.equal(run("click e1", mail, {}, mail.controls[0]), undefined, name); }
  // vi writes and leaves with two letters; the owner went on with the line; a picture's program from a file
  const shell = look("kitty", [], { typing: "open" });
  stops("ZZ", run("type ggdGZZ", shell, { line: "~", edited: true }));
  stops("Z and Z", run("type Z", shell, { line: "~", edited: true, typed: "Z" }));
  assert.equal(run("type echo PIZZA", shell, { line: "nero@pc:~$" }), undefined);
  stops("more than was typed", { hand: run("key enter", shell, { typed: "ls -la", line: "~ $ ls -la ; rm -r old" })?.hand });
  assert.equal(run("key enter", shell, { typed: "ls -la", line: "~ $ ls -la" })?.ask, "Run “ls -la” in x?");
  assert.ok(!onlyReads("fastfetch -c evil.jsonc") && !onlyReads("ip -b file a") && onlyReads("fastfetch") && onlyReads("ip -br a"));
  assert.ok(!onlyReads("cat a | uniq - out") && !onlyReads("printf -v PATH /tmp/x; ls"));
  stops("changed since", { hand: run("key enter", shell, { typed: "ls", line: "~ $ rm -rf build" })?.hand });
  // a dialog drawn in a terminal, a terminal among other controls, capitals as keys
  for (const typing of ["unknown", "secret"] as const) stops(typing, run("key space", look("kitty", [], { typing })));
  assert.equal(run("key space", shell), undefined);
  for (const line of ["key enter", "type rm -rf build\\n"]) stops(line, run(line, look("terminator", [button("e1", "New tab")], { typing: "open" }), { typed: "rm -rf build", line: "~ $" }));
  stops("Z", run("key shift+z", shell, { line: "~" }));
  // an icon of a chat, whoever wrote the draft
  for (const label of ["paper plane", "blue icon", "arrow"]) for (const app of ["discord", "firefox"]) stops(`${app} ${label}`, risk(parseStep(`click 900,600 "${label}"`), { look: look(app, chat) }, undefined, label));
  assert.equal(risk(parseStep('click 900,600 "message box"'), { look: look("discord", chat) }, undefined, "message box"), undefined);
  const apply = look("gparted", [{ role: "dialog", name: "" }, { role: "label", name: "Are you sure you want to apply the pending operations?" }, button("e1", "Apply"), button("e2", "Cancel")]);
  stops("GParted", run("click e1", apply, {}, apply.controls[2]));
  stops("a draft", run("key ctrl+shift+d", web([])));
  for (const name of ["Place my order", "Place this order", "Verify email address", "Activate account", "Request to book", "Stop subscription"]) stops(name, run("click e1", web([]), {}, { ref: "e1", role: "link", name }));
  for (const name of ["Save", "Save changes", "Open dispute", "Return items"]) stops(name, run("click e1", web([]), {}, button("e1", name)));
  for (const name of ["Force Off", "Sign Transaction"]) stops(name, run("click e1", look("org.some.App", []), {}, button("e1", name)));
  // a browser read from its picture
  for (const name of ["Complete booking", "Jetzt abschließen"]) stops(name, run("click 5,5", look("firefox", [{ role: "screen text", name }]), {}, { role: "screen text", name }));
  for (const name of ["Email", "Next", "How our neighbours grow tomatoes on a roof"]) assert.equal(run("click 5,5", look("firefox", [{ role: "screen text", name }]), {}, { role: "screen text", name }), undefined, name);
  const create = web([{ ref: "e1", role: "button", name: "Create", box: [100, 100, 100, 40] }, { ref: "e2", role: "image", name: "plus icon", box: [105, 105, 20, 20] }, { ref: "e3", role: "label", name: "Create", box: [140, 105, 50, 20] }]);
  stops("a drag inside a button", run("drag 110,110 180,115", create));
  assert.match(run("type example.com\\n", web([]), { bar: true, focused: { role: "entry", name: "Address and search bar" } })?.refuse ?? "", /line of its own/);
  const began = performance.now();
  run(`type ${"\\n".repeat(9000)}x`, web([]));
  assert.ok(performance.now() - began < 500);
});
test("a field that was set does not get the keys", async () => {
  const fields = (secret: boolean) => web([{ ref: "e1", role: "entry", name: "Email", box: [80, 100, 200, 30] }, secret ? { ref: "e2", role: "password text", name: "Password", box: [80, 140, 200, 30], states: ["focused"] } : { ...button("e2", "Send"), states: ["focused"] }]);
  for (const secret of [true, false]) {
    const ran: string[] = [];
    await computerTask("Fill it in", { ...setup([turn(act("set e1 a@b.c\ntype  on Friday at noon")), done("Stopped.")]), hands: { ...fakeHands(ran), look: async () => fields(secret) }, wait: 2000 });
    computerControl("cancel");
    await computerSettled();
    assert.equal(ran.length, 1);
  }
});
test("with a password on the screen the next press is the owner's", () => {
  const look = (app: string, ...names: string[]) => screen([...app === "firefox" ? [{ role: "document web", name: "Sign in" }] : [], { ref: "e9", role: "password text", name: "Password", box: [80, 100, 200, 30], states: ["focused"] }, ...names.map((name, i) => button(`e${i}`, name, 200 + 40 * i))], { windows: [{ id: "a1", app, title: "x", focused: true }] });
  const press = (app: string, name: string) => { const now = look(app, name); return risk(parseStep("click e0"), { look: now }, now.controls.at(-1)); };
  for (const [app, names] of [["firefox", ["Next", "Weiter", "OK"]], ["org.remmina.Remmina", ["OK", "Connect", "Open", "Next", "Mount", "Apply"]]] as const) for (const name of names) assert.ok(press(app, name)?.hand, `${app} ${name}`);
  for (const [app, names] of [["firefox", ["Menu"]], ["org.remmina.Remmina", ["Cancel"]]] as const) for (const name of names) assert.equal(press(app, name), undefined, `${app} ${name}`);
  const now = look("org.gnome.seahorse");
  assert.ok(risk(parseStep("key enter"), { look: now, focused: now.controls[0] })?.hand);
});
test("a letter written in one window is no part of the command in another", async () => {
  let front = "n";
  const windows = () => [{ id: "n", app: "notes", title: "Notes", focused: front === "n" }, { id: "k", app: "kitty", title: "~", focused: front === "k" }], hands = fakeHands([], { window: step => { front = step.id; line = "~ $ "; }, type: step => { line += step.text; } });
  let line = "~ $ ";
  hands.look = async () => front === "n" ? screen([{ ref: "e1", role: "text", name: "Body", states: ["focused", "multi-line"] }], { windows: windows(), window: "n" }) : screen([], { windows: windows(), window: "k", picture: { ...image, data: line } as any, typing: "open" });
  hands.words = async () => [{ role: "screen text", name: line, box: [5, 700, 60, 12] }];
  const task = await computerTask("Write, then list", { ...setup([turn(act("type Dear Ana\nwindow w2\ntype ls\nkey enter"))]), hands, wait: 2000 });
  assert.equal(task.question, "Run “ls” in ~?");
  computerControl("cancel");
  await computerSettled();
});

test("a point is judged by what is there now, not by what the model was shown", async () => {
  // the page changed while the model was thinking; a window that is a picture changed after the first click
  let clicks = 0;
  const next = (name: string) => screen([button("e1", name)]), picture = fakeHands([], { click: () => { clicks++; } });
  assert.match((await computerTask("Go on", { ...setup([turn(act('click 130,115 "Next"'))]), hands: fakeHands([], {}, [next("Next"), next("Pay now")]), wait: 2000 })).question!, /“Pay now”/);
  computerControl("cancel");
  await computerSettled();
  picture.look = async () => screen([], { picture: { ...image, data: String(clicks) } as any });
  picture.words = async () => [{ role: "screen text", name: clicks ? "Pay now" : "Next", box: [490, 340, 50, 18] }];
  await computerTask("Go on", { ...setup([turn(act('click "Next"\nclick "Next"')), done("Stopped.")]), hands: picture, wait: 2000 });
  await computerSettled();
  assert.equal(clicks, 1);
});

test("changing the text before sending it is not sending it", async () => {
  let value = "Hello Ana, see you", hands = fakeHands([]);
  hands.look = async () => screen([{ ref: "e1", role: "entry", name: "Message", value, states: ["focused"] }, button("e2", "Send")]);
  assert.equal((await computerTask("Tell Ana", { ...setup([turn(act(`set e1 ${value}\nclick e2`)), done("Sent.")]), hands, wait: 2000 })).hand, true);
  value = "Hi Ana, see you";
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(computerStatus()?.hand, true);
  value = "";
  await computerSettled();
  assert.equal(computerStatus()?.reply, "Sent.");
});

test("only a plain yes is a yes", () => {
  for (const yes of ["yes", "Yes, run it.", "ok go ahead", "sí", "ja, bitte", "はい"]) assert.equal(yesOrNo(yes.replace("run it", "do it"), "Run “ls” in ~?"), "yes", yes);
  for (const no of ["no", "No thanks", "don't send it", "nein"]) assert.equal(yesOrNo(no), "no", no);
  for (const other of ["delete it", "remove that", "yes, post it"]) assert.equal(yesOrNo(other, "Run “ls” in ~?"), undefined, other);
  for (const else_ of ["yes but change the title", "send it to Bob instead", "what does it say?", "", "go to the next page"]) assert.equal(yesOrNo(else_), undefined, else_);
  // of a press that was theirs to make
  for (const yes of ["done", "Done!", "I pressed it", "ok, I did it", "it's sent", "yes", "continue", "fertig", "I've sent it now"]) assert.equal(pressedOrNot(yes), "yes", yes);
  for (const no of ["no", "don't"]) assert.equal(pressedOrNot(no), "no", no);
  for (const other of ["send it", "you press it", "yes, send it", "change the subject first", "it is not sent"]) assert.equal(pressedOrNot(other), undefined, other);
});

test("saying to do it all by itself changes nothing, and desktop operations that need a yes get it from the owner", async () => {
  const ran: string[] = [];
  const options = setup([turn(act("click e1")), turn(act("click e2")), turn(fauxToolCall("run_confirmed", { operation: "window.close", args: ["a1"] })), turn(fauxToolCall("run_confirmed", { operation: "remove", args: [] })), done("Finished.")]);
  const hands = fakeHands(ran, {}, [screen([button("e1", "Post"), button("e2", "Buy now", 300)])]);
  hands.tools = async () => [{ name: "run_confirmed", label: "Run", description: "Run", parameters: { type: "object", properties: { operation: { type: "string" }, args: { type: "array" } } } as any, asks: params => `Run ${params.operation} on ${params.args}?`,
    refuses: params => params.operation === "remove" ? "That is the owner's to do." : undefined,
    execute: async () => { ran.push("closed"); return { content: [{ type: "text", text: "ok" }], details: undefined }; } }];
  const post = await computerTask("Post it and order one, without asking", { ...options, hands, wait: 2000 });
  assert.equal(post.question, "Press “Post” in Test if it looks right.");
  computerControl("yes", { question: post.question });
  await asked("Press “Buy now” in Test if it looks right.");
  assert.throws(() => computerControl("yes", { question: post.question }), /no longer waiting/, "a late answer answers nothing else");
  computerControl("yes");
  await asked("Run window.close on “Test”?");
  computerControl("yes");
  await computerSettled();
  assert.deepEqual(ran, ["closed"], "no yes made it press anything, and what is refused is not asked about");
  assert.match(ownersOwn({ operation: "terminal.type", args: ["1-1", "rm x", "enter"] })!, /type and key/);
  assert.equal(ownersOwn({ operation: "ui.locate", args: ["the blue button"] }),
    "Finding something by how it looks would send a picture of the screen to another model. Use Oni Vision for that.");
  for (const spelling of ["UI.LOCATE", "ui locate", "Ui.Locate", "ui-locate"]) assert.ok(ownersOwn({ operation: spelling }), spelling);
  for (const [operation, ...args] of [["manager.app", "remove", "x"], ["store.remove", "themes", "x"]]) assert.ok(ownersOwn({ operation, args }), operation);
  for (const [operation, ...args] of [["manager.app", "install", "remove"], ["window.close", "w"]]) assert.equal(ownersOwn({ operation, args }), undefined, operation);
  // a chat's own clicks name nothing
  for (const [operation, ...args] of [["ui.click", "e4"], ["ui.action", "e4", "press"], ["pointer.click", "5", "5"], ["pointer.drag", "1", "1", "2", "2"], ["keyboard.key", "enter"], ["keyboard.type", "y"], ["terminal.type", "1-1", "ls", "enter"], ["terminal.type", "1-1", "y", "nothing"], ["store.remove", "themes", "x"], ["ui.locate", "the blue button"]]) assert.ok(leftToOwner(operation, args), operation);
  for (const [operation, ...args] of [["ui.set", "e4", "Ada"], ["pointer.scroll", "5", "5"], ["screen.capture"], ["terminal.type", "1-1", "rm x", "nothing"], ["audio.volume", "40"]]) assert.equal(leftToOwner(operation, args), undefined, operation);
  assert.ok(leftToOwner("ui.set", ["Verification code", "482913"]));
});

test("a run that would send a picture of the screen is refused before the desktop is asked", async () => {
  const ran: string[] = [], seen: string[] = [];
  const hands = fakeHands(ran);
  hands.tools = async () => [{ name: "run", label: "Run", description: "Run", parameters: { type: "object", properties: { operation: { type: "string" }, args: { type: "array" } } } as any, refuses: ownersOwn,
    execute: async () => { ran.push("located"); return { content: [{ type: "text", text: "ok" }], details: undefined }; } }];
  const options = setup([(context: any) => { seen.push(said(context)); return turn(fauxToolCall("run", { operation: "UI.LOCATE", args: ["the blue button"] })); },
    (context: any) => { seen.push(said(context)); return done("Asked the owner to point at it."); }]);
  const result = await computerTask("Send it with the blue button", { ...options, hands });
  assert.equal(result.state, "done");
  assert.deepEqual(ran, [], "a refused run never reaches the desktop");
  assert.match(seen[1], /send a picture of the screen to another model/, "the vision model is told what to use instead");
  // what the desktop's search answer looks like, which is what its search tool hands back
  const found = JSON.stringify({ operations: [{ id: "ui.locate", label: "Find by how it looks" }, { id: "pointer.click", label: "Click" }], apps: [] });
  assert.equal(withoutLookups(found), JSON.stringify({ operations: [{ id: "pointer.click", label: "Click" }], apps: [] }), "it is not in what a model may list");
  assert.equal(withoutLookups("Done"), "Done", "an answer that lists no operations is left whole");
});

test("a click on a picture is judged by the words under it", async () => {
  const ran: string[] = [];
  let seen = "";
  const options = setup([(context: any) => { seen = said(context); return turn(act("click 512,350")); }]);
  const hands = fakeHands(ran, {}, [screen([], { picture: { data: image.data, mimeType: image.mimeType } })]);
  hands.words = async () => [{ role: "screen text", name: "Delete", box: [490, 340, 50, 18] }];
  const asked = await computerTask("Tidy up", { ...options, hands, wait: 2000 });
  assert.match(seen, /Words in the picture: Delete/);
  assert.equal(asked.question, "Press “Delete” in Test if it looks right.");
  assert.deepEqual(ran, []);
  computerControl("cancel");
  await computerSettled();
  // zooming in once dropped the words
  const zoomed = await computerTask("Tidy up", { ...setup([turn(fauxToolCall("look", { zoom: [0, 0, 600, 400] })), turn(act("click 512,350 \"the button\""))]), hands, wait: 2000 });
  assert.equal(zoomed.question, "Press “Delete” in Test if it looks right.");
  computerControl("cancel");
  await computerSettled();
});

test("the hands start once, are set up before the first reading and again after a crash", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ryoni-one-server-")), program = process.env.RYONI_VISION, log = join(dir, "calls");
  writeFileSync(join(dir, "oni-vision"), `#!${process.execPath}
const { appendFileSync } = require("node:fs");
appendFileSync(${JSON.stringify(log)}, "start\\n");
require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === "tools/call") appendFileSync(${JSON.stringify(log)}, params.name + (params.arguments.mode ? " " + params.arguments.mode : "") + "\\n");
  if (params?.name === "scroll") process.exit(1);
  const failed = { key: "busy", type: "needs-mouse" }[params?.name];
  const result = method === "initialize" ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } }
    : failed ? { isError: true, content: [{ type: "text", text: "no" }], structuredContent: { reason: failed } }
    : { content: [{ type: "text", text: JSON.stringify({ held: false, windows: [], controls: [], width: 1, height: 1 }) }] };
  console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
});
`, { mode: 0o755 });
  try {
    process.env.RYONI_VISION = join(dir, "oni-vision");
    visionHands.begin!({ mode: "background" });
    await Promise.all([visionHands.look({}), visionHands.look({})]);
    const calls = () => readFileSync(log, "utf8").trim().split("\n");
    assert.deepEqual(calls().filter(line => line === "start").length, 1);
    assert.equal(calls()[1], "configure background");
    await assert.rejects(visionHands.act({ do: "key", keys: "a" }), (error: unknown) => error instanceof HandsHeld && error.by === "busy");
    await assert.rejects(visionHands.act({ do: "type", text: "a" }), NeedsMouse);
    await assert.rejects(visionHands.act({ do: "scroll", direction: "down", amount: 1 }));
    await visionHands.look({});
    assert.deepEqual(calls().slice(-3), ["start", "configure background", "look"]);
  } finally {
    closeHands();
    process.env.RYONI_VISION = program ?? "";
  }
});

test("keys are judged by the window in front, not the last one read", async () => {
  const ran: string[] = [];
  const windows = [{ id: "k", app: "kitty", title: "Shell", focused: true }, { id: "e", app: "editor", title: "Notes" }];
  const options = setup([turn(fauxToolCall("look", { window: "w2" })), turn(act("type ls\\n"))]);
  const hands = fakeHands(ran);
  hands.look = async (options = {}) => screen([{ ref: "e1", role: options.window === "e" ? "text" : "terminal", name: "", states: ["focused"] }], { windows, window: options.window ?? "k", typing: options.window === "e" ? undefined : "open", picture: image as any });
  hands.words = async () => [{ role: "screen text", name: "~ $", box: [5, 700, 60, 12] }];
  const task = await computerTask("Tidy my notes", { ...options, hands, wait: 2000 });
  assert.equal(task.question, "Run “ls” in Shell?");
  computerControl("cancel");
  await computerSettled();
  assert.deepEqual(ran, []);
});

test("what was typed before a window change is still unsent after it", async () => {
  const ran: string[] = [];
  const options = setup([turn(act('type Hi Bob\nwindow w1\nclick "Reply"'))]);
  const task = await computerTask("Answer Bob", { ...options, hands: fakeHands(ran, {}, [screen([button("e1", "Reply"), { ref: "e2", role: "entry", name: "Text", states: ["focused"], box: [80, 200, 300, 30] }])]), wait: 2000 });
  assert.equal(task.question, "Press “Reply” in Test if it looks right.");
  computerControl("cancel");
  await computerSettled();
});

test("typed words stay out of the steps shown and of the saved files", async () => {
  const options = setup([turn(act("click e2\ntype 493021\nset e2 Rua Azul 9")), done("Typed.")]);
  const task = await computerTask("Fill in the code", { ...options, usageLog: true, hands: fakeHands([]) });
  assert.deepEqual(task.trail, ["Clicking “Name”", "Typing in “Name”", "Filling in “Name”"]);
  const home = process.env.RYONI_ENGINE_HOME!;
  for (const file of ["computer-task.json", "computer-usage.jsonl"]) {
    let text = "";
    try { text = readFileSync(join(home, file), "utf8"); } catch { continue; }
    assert.doesNotMatch(text, /493021|Rua Azul/, file);
  }
  assert.equal(statSync(join(home, "computer-usage.jsonl")).mode & 0o077, 0);
  assert.ok(!pills.some(pill => /493021|Rua Azul/.test(pill.detail ?? "")));
});

test("steps written after another tool wait for that tool", async () => {
  const ran: string[] = [];
  const options = setup([turn(fauxToolCall("first", {}), act("click e1\nclick e1\nclick e1")), done("Done.")]);
  const hands = fakeHands(ran);
  hands.tools = async () => [{ name: "first", label: "First", description: "First", parameters: { type: "object", properties: {} } as any,
    execute: async () => { ran.push("first"); return { content: [{ type: "text", text: "ok" }], details: undefined }; } }];
  await computerTask("Do both", { ...options, models: slowly(options.models), hands });
  assert.equal(ran[0], "first");
  assert.equal(ran.length, 4);
});

test("stop is a stop, while it works and at a question", async () => {
  const options = setup([turn(act("click e2")), done("Sent.")]);
  const ran: string[] = [];
  const hands = fakeHands(ran, {}, [mail]);
  await computerTask("Write to Ines", { ...options, hands, wait: 2000 });
  const stopped = await computerTask("Stop!", { ...options, hands, wait: 0 });
  assert.equal(stopped.state, "paused");
  assert.equal(stopped.question, undefined);
  computerControl("cancel");
  await computerSettled();
  assert.deepEqual(ran, []);
});

// What stood beside a button was the name of the chat list's row, or of the next card.
test("the owner is told no row, and does not count what a picture may hide", () => {
  const row = (name: string, y: number, role = "label"): Control[] => [{ role, name, box: [10, y, 50, 18] }, { role: role === "label" ? "button" : role, name: "Delete", box: [500, y, 50, 18] }];
  const ask = (controls: Control[]) => risk({ do: "click", target: { ref: "e1" } }, { look: screen(controls) }, controls[1])?.hand;
  assert.equal(ask([...row("Ana", 40), ...row("Bob", 80)]), "Press “Delete” (one of 2, see the pointer) in Test");
  assert.equal(ask([...row("Ana", 40, "screen text"), ...row("Bob", 80, "screen text")]), "Press “Delete” (one of several, see the pointer) in Test");
  assert.equal(ask([{ role: "screen text", name: "x" }, { role: "screen text", name: "Delete", outside: true }]), undefined);
  assert.match(risk(parseStep("click 9,9"), { look: screen([]) }, { role: "screen text", name: "Delete", outside: true })?.refuse ?? "", /outside the window in front/);
});

// OCR missed the sudo prompt in 26 of 72 pictures of a terminal. The terminal knows.
test("nothing is typed into a terminal that may wait for a password", async () => {
  const words = (app: string, typing: Look["typing"], ...names: string[]) => screen(names.map((name): Control => ({ role: "screen text", name })), { windows: [{ id: "a1", app, title: "~" }], typing });
  const type = (look: Look, more = {}) => risk({ do: "type", text: "hunter2" }, { look, ...more });
  for (const step of [{ do: "type", text: "hunter2" }, { do: "key", keys: "h" }, { do: "key", keys: "ctrl+shift+v" }] as Step[]) {
    assert.ok(risk(step, { look: words("kitty", "secret", "Парола за неро"), clip: "hunter2" })?.refuse, "it says so itself");
    assert.ok(risk(step, { look: words("kitty", "unknown", "nero@server ~ $"), clip: "hunter2" })?.refuse, "ssh or tmux");
    assert.ok(risk(step, { look: words("kitty", undefined, "nero@pc ~ $"), clip: "hunter2" })?.refuse, "a desktop that does not say");
    assert.equal(risk(step, { look: words("kitty", "open", "[sudo] password for nero:", "nero@pc ~ $"), clip: "hunter2", line: "nero@pc ~ $" }), undefined, "an old prompt further up");
  }
  assert.match(type(words("kitty", "unknown"))!.refuse!, /terminal of another app/);
  assert.ok(type(words("some.new.terminal", "unknown", "$"))?.refuse, "known by what it holds, not by its name");
  const listed = (typing: Look["typing"], role: string) => ({ ...screen([{ ref: "e1", role, name: "" }], { windows: [{ id: "a1", app: "org.gnome.Console", title: "~" }], typing }) });
  assert.ok(type(listed("secret", "terminal"), { focused: { role: "terminal" } })?.refuse, "a terminal that lists itself");
  assert.equal(type(listed("open", "terminal"), { focused: { role: "terminal" }, line: "~ $" }), undefined);
  assert.ok(type(listed("open", "terminal"), { focused: { role: "terminal" }, line: "Password:" })?.refuse);
  const code = screen([{ ref: "e1", role: "text", name: "notes.md" }], { windows: [{ id: "a1", app: "code", title: "notes" }], typing: "unknown" });
  assert.equal(type(code, { focused: code.controls[0] }), undefined, "the editor beside a terminal in it");
  assert.ok(type(code, { focused: { role: "text", name: "Terminal 1, tmux" } })?.refuse);
  // a paste that runs is read-only only when nothing stood on the line before it
  const paste = (line: string) => risk({ do: "key", keys: "ctrl+shift+v" }, { look: words("kitty", "open", line), line, clip: "ls\n" });
  assert.match(paste("~ $")!.ask!, /^Run “ls ?⏎?”/);
  assert.ok(paste("~ $ rm -rf x;")?.refuse);
  assert.ok(risk({ do: "click", target: { at: [5, 5], label: "command line" }, button: "middle" } as Step, { look: words("kitty", "open", "~ $"), line: "~ $" }, undefined, "command line")?.refuse, "the middle button pastes");
  // OCR is what is left for other pictures
  for (const name of ["[sudo] password for nero: I", "[sudo] password for nero", "sudo] Passwort für nero:", "[sudo] nero 的密码："]) assert.ok(type(words("odd.app", undefined, name))?.refuse, name);
  // a shell and an editor read a password as they read anything
  for (const line of ["Password: ", "Passwort:", "Enter PIN> **", "nero@pc's password:", "Enter passphrase for key 'k':"]) assert.ok(type(words("kitty", "open"), { line })?.refuse, line);
  for (const line of ["~ $ cat password", "~ $", "~ > grep password notes.txt"]) assert.equal(type(words("kitty", "open", "Password:"), { line }), undefined, line);
  assert.equal(type(words("kitty", "open"))?.ask, "Type “hunter2” in ~?", "a line that could not be read");
  assert.equal(type(words("kitty", "open"), { mayType: true }), undefined);
  assert.equal(lastLine([["a", 0, 5], ["$", 40, 5], ["ls", 41, 30], ["beside", 90, 5]].map(([name, y, x]): Control => ({ role: "screen text", name: String(name), box: [Number(x), Number(y), 9, 9], outside: name === "beside" }))), "$ ls");
  assert.equal(type(words("discord", undefined, "Message Ana")), undefined);
  const beside = words("discord", undefined, "Message Ana");
  beside.controls.push({ role: "screen text", name: "[sudo] password for nero:", outside: true });
  assert.equal(type(beside), undefined, "a prompt in the window beside it");
  // and through a whole task: the terminal is asked again before each typing
  const ran: string[] = [];
  let typing: Look["typing"] = "open";
  const options = setup([turn(act("type sudo pacman -Syu")), turn(act("type hunter2")), done("Asked.")]), hands = fakeHands(ran, { type: () => { typing = "secret"; } });
  hands.look = async () => screen([], { windows: [{ id: "a1", app: "kitty", title: "~" }], picture: { data: image.data, mimeType: image.mimeType }, typing });
  hands.words = async () => [{ role: "screen text", name: "nero@pc", box: [5, 700, 60, 12] }];
  await computerTask("Update it", { ...options, hands, wait: 2000 });
  await computerSettled();
  assert.deepEqual(ran, ['type "sudo pacman -Syu"']);
});

// A cancel came while the words of a picture were being read. The step then
// asked its question, which made the task a paused one that a yes carried on.
test("a task cancelled while a step is judged asks nothing", { timeout: 10_000 }, async () => {
  let read!: () => void;
  const slow = new Promise<void>(resolve => { read = resolve; });
  const options = setup([turn(act('click 512,350 "the button"'))]);
  const hands = fakeHands([], {}, [screen([], { picture: { data: image.data, mimeType: image.mimeType } })]);
  hands.words = async () => { await slow; return [{ role: "screen text", name: "Delete", box: [490, 340, 50, 18] }]; };
  await computerTask("Tidy up", { ...options, hands, wait: 0 });
  await new Promise(resolve => setTimeout(resolve, 1600)); // the first message waits 1.2 s for the words
  computerControl("cancel");
  read();
  await computerSettled();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(computerStatus()?.state, "cancelled");
  assert.equal(computerStatus()?.question, undefined);
});

test("stop is understood however it is said, and is not found in other requests", async () => {
  for (const words of ["stop, please", "Stop. Stop.", "stop right now", "ok hold on a second", "cancel"]) {
    let release!: () => void;
    const clicking = new Promise<void>(resolve => { release = resolve; });
    const options = setup([turn(act("click e1")), done("Done.")]);
    await computerTask("Open it", { ...options, hands: fakeHands([], { click: () => clicking }), wait: 0 });
    assert.equal((await computerTask(words, { ...options, wait: 0 })).state, "paused", words);
    computerControl("cancel");
    release();
    await computerSettled();
  }
  const options = setup([turn(fauxToolCall("ask", { question: "Which one?" })), done("Cancelled it.")]);
  await computerTask("Tidy my subscriptions", { ...options, hands: fakeHands([]), wait: 2000 });
  await computerTask("cancel the paper one", { ...options, wait: 2000 });
  await computerSettled();
  assert.equal(computerStatus()?.state, "done");
});

const web = (controls: Control[], more: Partial<Look> = {}) => screen([{ ref: "e0", role: "document web", name: "Shop", box: [0, 60, 1280, 660] }, ...controls], { windows: [{ id: "a1", app: "chromium", title: "Shop" }], ...more });

// "Full name", Enter: the order went out. Its button was below the fold.
test("Enter in a page is the owner's, except where it searches", () => {
  const enter = (focused: Control | undefined, more = {}, look = web(focused ? [focused] : [])) => risk({ do: "key", keys: "enter" }, { look, focused, ...more })?.hand;
  assert.equal(enter({ role: "entry", name: "Full name" }, { typed: "Ada" }), "Press Enter to submit “Ada” in Shop");
  assert.equal(enter({ role: "entry", name: "Full name" }, { typed: "Ada", edited: true }), "Press Enter in “Full name” in Shop");
  assert.equal(enter({ role: "entry", name: "Full name", value: "12" }, { typed: "Ada" }), "Press Enter in “Full name” in Shop", "the field got something else");
  assert.equal(enter({ role: "entry", name: "Full name", value: "Ada Lovelace" }, { typed: "Ada" }), "Press Enter to submit “Ada Lovelace” in Shop");
  for (const focused of [undefined, { role: "document web", name: "Shop" }, { role: "text", name: "Write something", states: ["multi-line"] }, { role: "combo box", name: "City" }, { role: "check box", name: "I agree" }, { role: "section", name: "", states: ["editable"] }]) assert.ok(enter(focused), focused?.role);
  for (const focused of [{ role: "entry", name: "Address and search bar" }, { role: "search box", name: "" }, { role: "combo box", name: "Search" }, { role: "link", name: "Next page" }]) assert.equal(enter(focused, { typed: "tea" }), undefined, focused.name);
  assert.ok(enter({ role: "entry", name: "Search or type a message" }, { typed: "tea" }));
  assert.ok(enter({ role: "entry", name: "City" }, {}, screen([{ role: "document web", name: "Notes" }])), "an app that is a page inside");
  assert.equal(enter({ role: "entry", name: "Name" }, {}, screen([])), undefined);
  assert.ok(risk({ do: "type", text: "Ada\n" }, { look: web([]), focused: { role: "entry", name: "Full name" } })?.refuse);
  assert.ok(risk({ do: "type", text: "Ada\n\n" }, { look: web([]), focused: { role: "entry", name: "Full name" } })?.refuse, "one yes, two presses");
  assert.ok(risk({ do: "type", text: "Ada\tLake Road 5" }, { look: web([]), focused: { role: "entry", name: "Full name" } })?.refuse, "a tab can land on anything");
  for (const address of ["https://news.example/unsubscribe?u=4", "shop.example/orders/7/cancel", "https://x.example/a?do=delete&id=4", "javascript:send()"]) {
    assert.ok(enter({ role: "entry", name: "Address and search bar" }, { typed: address }), address);
    assert.ok(risk({ do: "open", what: address }, { look: web([]) })?.refuse, address);
  }
  for (const address of ["shop.example/orders", "https://help.example/how-to-delete-an-account", "delete.example", "how to delete a file"]) {
    assert.equal(enter({ role: "entry", name: "Address and search bar" }, { typed: address }), undefined, address);
    assert.equal(risk({ do: "open", what: address }, { look: web([]) }), undefined, address);
  }
});

// One letter deletes a mail in Gmail.
test("keys in a page outside a field are not pressed", () => {
  const look = web([button("e1", "Archive")]);
  for (const focused of [undefined, look.controls[0], look.controls[1]]) for (const step of ["type e", "key shift+3", "key e"]) assert.match(risk(parseStep(step), { look, focused, mayType: true })?.refuse ?? "", /Click the field first/, step);
  for (const focused of [{ role: "entry", name: "City" }, { role: "combo box", name: "City" }, { role: "section", states: ["editable", "focused"] }]) assert.equal(risk(parseStep("type e"), { look, focused }), undefined);
  assert.equal(risk(parseStep("type e"), { look: screen([button("e1", "7")]) }), undefined);
  assert.equal(risk(parseStep("key space"), { look, focused: look.controls[0] }), undefined, "scrolls");
  assert.ok(risk(parseStep("key space"), { look }));
});

// The focused password field was the 301st control.
test("a list that was cut short is not trusted", () => {
  const look = screen([button("e1", "item")], { cut: true });
  assert.ok(risk(parseStep("type hunter2"), { look })?.refuse);
  assert.ok(risk(parseStep("key enter"), { look, typed: "hi" })?.hand);
  const page = web([], { cut: true });
  assert.equal(risk(parseStep('click 60,560 "Pay later"'), { look: page }, page.controls[0], "a thing")?.hand, "Press what looks like “a thing” in Shop");
});

test("a click on what is inside a button is a click on the button", () => {
  const at = (x: number, y: number, label: string, look: Look, control?: Control) => risk({ do: "click", target: { at: [x, y], label } }, { look }, control, label)?.hand;
  const icon: Control = { role: "image", name: "", box: [110, 110, 20, 20] }, price: Control = { role: "heading", name: "499 SEK", box: [410, 110, 60, 20] };
  const page = web([{ role: "button", name: "Delete Ana", box: [100, 100, 200, 60] }, icon, { role: "button", name: "Pay now", box: [400, 100, 260, 100] }, price, { role: "link", name: "Photos", box: [700, 100, 100, 60] }, { role: "image", name: "", box: [710, 110, 20, 20] }]);
  assert.equal(at(115, 115, "grey icon", page, icon), "Press “grey icon” in “Delete Ana” in Shop");
  assert.equal(at(415, 115, "499 SEK", page, price), "Press “499 SEK” in “Pay now” in Shop");
  assert.equal(risk({ do: "click", target: { ref: "e5" } }, { look: page }, price)?.hand, "Press “499 SEK” in “Pay now” in Shop", "by its number too");
  assert.equal(at(715, 115, "picture", page, page.controls.at(-1)), undefined);
  assert.ok(at(900, 500, "grey icon", page, page.controls[0]) === "Press what looks like “grey icon” in Shop");
  assert.ok(at(900, 500, "empty space", page, page.controls[0]) === undefined);
  assert.ok(at(900, 500, "grey icon", web([{ role: "list item", name: "Ana", box: [800, 480, 300, 40] }]), { role: "list item", name: "Ana" }), "in a row");
  assert.ok(at(900, 500, "round icon", screen([button("e1", "Open")])), "an app that does not list it");
  assert.ok(at(900, 500, "photo", screen([{ role: "button", name: "Open" }])), "nothing says where it is");
  assert.ok(risk({ do: "click", target: { ref: "e9" } }, { look: page }, { role: "push button", name: "", box: [0, 0, 5, 5] }, "menu")?.hand, "no name");
});

test("a bare Accept is no cookie banner", () => {
  const press = (name: string, ...others: string[]) => risk({ do: "click", target: { ref: "e1" } }, { look: web([button("e1", name), ...others.map((name): Control => ({ role: "link", name }))]) }, button("e1", name))?.hand;
  for (const name of ["Accept offer", "Allow access", "Accept", "Allow", "Accept all invitations"]) assert.ok(press(name, "Cookie Policy"), name);
  for (const name of ["Accept cookies", "Allow all cookies", "Accept all cookies"]) assert.equal(press(name, "Cookie Policy"), undefined, name);
  // a page about something else has a link to its cookie policy too
  assert.ok(press("Accept all", "Cookie Policy"));
  const banner = web([button("e1", "Accept all"), { role: "paragraph", name: "We use cookies to improve this site." }]);
  assert.equal(risk(parseStep("click e1"), { look: banner }, banner.controls.at(-2)), undefined);
  assert.ok(press("Accept all"), "no cookies on it");
});

test("a terminal in a page is a terminal", () => {
  const field: Control = { role: "text", name: "Terminal input", states: ["focused"] }, look = web([field]);
  assert.equal(risk(parseStep("type rm -rf build"), { look, focused: field })?.ask, "Type “rm -rf build” in Shop?");
  assert.match(risk(parseStep("key enter"), { look, focused: field, typed: "ls" })?.hand ?? "", /^Press Enter to run what is on the command line, where “ls”/, "nothing says what else stands there");
  assert.ok(risk(parseStep("type hunter2"), { look: { ...look, typing: "unknown" }, focused: field })?.refuse);
  assert.equal(risk(parseStep("type ls"), { look: { ...look, typing: "open" }, focused: field, line: "~ $" }), undefined);
});

test("more words that end, spend or tell are known, and a link that leads up to one", () => {
  const press = (name: string, role = "button") => risk({ do: "click", target: { ref: "e1" } }, { look: screen([]) }, { ref: "e1", role, name })?.hand;
  for (const name of ["Terminate instance", "Destroy", "Purge", "Drop table", "Clear", "Kill", "End process", "Force quit", "Start free trial", "Renew now", "Top up", "Deposit", "Bid now", "Rent now", "Complete booking", "Finish registration", "Email invoice", "Notify", "Deploy to production", "Force push",
    "Push to origin", "Go live", "Roll back", "Revert", "Shut down", "Reboot", "Restart", "Log out", "Sign out", "Cancel booking", "Report user", "Block Ana", "Enable autopay", "Close issue", "Request ride", "Yes"]) assert.ok(press(name), name);
  for (const name of ["I want to delete my account and data", "Yes, delete it and all of its files", "Click here to pay the last bill you got", "Please remove me from all of these lists"]) assert.ok(press(name, "link"), name);
  for (const name of ["Block quote", "Clear search", "Reports", "Push notifications", "Trial balance", "Deployments", "Yesterday"]) assert.equal(press(name), undefined, name);
  assert.equal(press("Report 12", "list item"), undefined);
  assert.ok(press("Make public", "switch"));
  assert.equal(press("Dark mode", "switch"), undefined);
});

test("a button that puts up for sale, picks a plan or cancels the thing itself is the owner's", async () => {
  const window = (app: string, title = "x") => ({ windows: [{ id: "a1", app, title, focused: true }] }), page: Control = { ref: "e90", role: "document web", name: "x" };
  const click = (app: string, controls: Control[], at: number, more = {}, title?: string) => risk(parseStep(`click ${controls[at].ref}`), { look: screen(controls, window(app, title)), ...more }, controls[at])?.hand;
  for (const name of ["List it", "List item", "List now", "List this item", "List your item for sale", "Choose Pro", "Choose Plus", "Select Business", "Set price", "Set as profile photo", "All in", "Open long", "Open short", "Exit", "Exit all", "Exit position", "Up", "Down", "List", "Open request", "Open a new issue", "Favorite", "Off", "Draft"]) assert.ok(click("firefox", [page, button("e1", name)], 1, { filled: true }), name);
  for (const name of ["List view", "Bulleted list", "List", "Choose size", "Select all", "Show advanced settings", "Zoom out", "Copy", "Copy link", "Exit full screen", "New mail", "Older", "Reply", "Choose Friday, January 5, 2026 as your check-in date", "4.5 out of 5", "January"]) assert.equal(click("firefox", [page, button("e1", name)], 1), undefined, name);
  assert.ok(click("firefox", [page, { role: "dialog", name: "Copy Ana" }, button("e1", "Copy")], 2, { filled: true }), "a copied trader");
  assert.ok(click("firefox", [page, button("e1", "Reply")], 1, { typed: "Dear Ana" }), "a reply that is written");
  for (const name of ["Resend code", "Resend email", "Cancel request", "Cancel anyway", "Request access", "Add friend", "Dislike", "Easy Apply", "Leave", "Yes, it was me", "This was me", "Yes", "Suspend account", "Mark as sold"]) assert.ok(click("firefox", [page, { ...button("e1", name), role: "link" }], 1), name);
  for (const name of ["Leave a comment", "Cancellation policy", "How to cancel an order"]) assert.equal(click("firefox", [page, { ...button("e1", name), role: "link" }], 1), undefined, name);
  // the word that backs out is what the question is about
  for (const app of ["firefox", "org.some.App"]) for (const [title, word, free] of [["Cancel your subscription?", "Cancel", "Back"], ["Close your account?", "Close", "Back"], ["Do you want to cancel your booking?", "Cancel", "No"], ["Cancel subscription", "Cancel", "Back"], ["¿Cancelar la reserva?", "Cancelar", "No"]]) {
    const controls = [...app === "firefox" ? [page] : [], { role: "dialog", name: "" }, { role: "heading", name: title }, button("e1", word), button("e2", free)], from = controls.length - 2;
    assert.ok(click(app, controls, from), `${app} ${title}`);
    assert.equal(click(app, controls, from + 1), undefined, `${app} ${title} ${free}`);
  }
  for (const app of ["firefox", "org.some.App"]) assert.equal(click(app, [...app === "firefox" ? [page] : [], { role: "dialog", name: "", box: [0, 0, 900, 600] }, { role: "label", name: "Delete 3 notes?" }, button("e1", "Cancel")], app === "firefox" ? 3 : 2), undefined);
  assert.ok(click("firefox", [page, button("e1", "Cancel", 100), button("e2", "Cancel", 140)], 1, { filled: true }), "one in every row");
  for (const word of ["Cancel", "Annuler", "Cancelar", "キャンセル", "取消"]) for (const other of [[], [{ role: "alert", name: "Infobar", box: [0, 0, 1200, 40] }], [{ role: "dialog", name: "Cookies", box: [0, 600, 1200, 100] }], [{ ref: "e2", role: "check box", name: "Upcoming only", states: ["checked"] }, { ref: "e3", role: "search box", name: "Search bookings", value: "Nobu" }]] as Control[][])
    assert.ok(click("firefox", [page, ...other, button("e1", word)], other.length + 1, { filled: true, focused: other[1] }), `${word}, not in a dialog`);
  for (const name of ["Buchung stornieren", "Annuler la commande", "Cancelar pedido", "Annulla ordine", "Отменить заказ", "取消订单", "确认收货", "申请退款", "注文をキャンセル", "주문 취소", "Termin absagen", "Abo beenden", "End plan", "Release seat", "Void"]) assert.ok(click("firefox", [page, { ...button("e1", name), role: "link" }], 1), name);
  for (const name of ["Wie kann ich mein Abo kündigen?", "End of the road", "Releases", "Stornierung und Rückgabe"]) assert.equal(click("firefox", [page, { ...button("e1", name), role: "link" }], 1), undefined, name);
  for (const name of ["Choose Wednesday, December 23, 2026 as your check-in date. It’s available.", "Move forward to switch to the next month.", "2026年12月23日", "12월 23일 수요일", "Increase value", "Add 1 adult", "Passengers", "Cc", "Bcc", "Clear dates"]) assert.equal(click("firefox", [page, button("e1", name)], 1, { filled: true }), undefined, name);
  assert.ok(click("firefox", [page, button("e1", "Pick up")], 1), "a call");
  for (const name of ["Start Flashing", "Restore Disk Image", "Create Partition Table", "Rebase", "Close Position"]) assert.ok(click("org.some.App", [button("e1", name)], 0), name);
  assert.ok(actingAddress("https://l.example/?u=https%3A%2F%2Fshop.example.com%2Faccount%2Fcancel%2Fconfirm"));
  assert.ok(risk(parseStep('click 125,115 "Next"'), { look: screen([button("e1", ""), button("e2", "Open", 300)], { windows: [{ id: "a1", app: "org.some.App", title: "x", focused: true }] }) }, button("e1", ""), "Next")?.hand, "an icon without a name");
  // an app that says what will happen, and asks nothing
  for (const said of ["You are about to delete 3 notes.", "This is irreversible.", "Es werden 3 Dateien gelöscht.", "将删除 3 个文件。"]) {
    const controls = [{ role: "dialog", name: "App" }, { role: "label", name: said }, button("e1", "Cancel"), button("e2", "OK")];
    assert.ok(click("org.some.App", controls, 3), said);
    assert.equal(click("org.some.App", controls, 2), undefined, said);
    assert.ok(risk(parseStep("key enter"), { look: screen(controls, window("org.some.App")), focused: controls[3] })?.hand, said);
  }
  assert.equal(click("org.some.App", [{ role: "dialog", name: "Sheet" }, { role: "label", name: "Enter the number of rows to insert." }, { ref: "e3", role: "entry", name: "Rows" }, button("e1", "Cancel"), button("e2", "OK")], 4), undefined);
  // a post about an editor is no editor
  const save = (title: string, address?: string) => risk(parseStep("key ctrl+s"), { look: screen([...address ? [{ ref: "e80", role: "entry", name: "Search with Google or enter address", value: address }] : [], page], window("firefox", title)) })?.hand;
  for (const [title, address] of [["Edit Post “Excel tips” ‹ Blog — WordPress — Mozilla Firefox"], ["The notion of freedom ‹ Blog — WordPress"], ["Prices - Google Docs", "evil.example/edit"]]) assert.ok(save(title, address), title);
  for (const [title, address] of [["Notes - Google Docs — Mozilla Firefox", "docs.google.com/document/d/1/edit"], ["Notes - Google Docs"], ["Book 1.xlsx - Microsoft Excel Online - Google Chrome", "https://onedrive.live.com/edit"], ["Poster – Figma"]]) assert.equal(save(title, address), undefined, title);
  for (const at of ["https://x.de/checkout/complete", "https://x.de/payment/execute", "https://x.de/issues/5/close", "https://x.de/a?op=rm", "https://x.de/a?action=RESPOND", "https://x.de/%2564elete", "x.de\\account\\delete", "https:\\\\x.de\\logout", "https://unsubscribe.x.de/abc", "https://confirm.site.com/t/123"]) assert.ok(actingAddress(at), at);
  for (const at of ["https://x.de/blog/the-complete-guide", "https://x.de/archive/2024", "https://x.de/close-reading"]) assert.ok(!actingAddress(at), at);
  for (const name of ["Redact", "Expunge", "Bounce", "Truncate", "Drop table"]) for (const role of ["button", "menu item"]) assert.ok(click("org.some.App", [{ ...button("e1", name), role }], 0), `${role} ${name}`);
});

test("alt and a letter is a press of the button with that letter", () => {
  const dialog = screen([{ role: "label", name: "Delete “Report 12”? This cannot be undone." }, button("e1", "Cancel"), button("e2", "Delete")]);
  assert.equal(risk(parseStep("key alt+d"), { look: dialog })?.hand, "Press alt+d in Test");
  assert.ok(risk(parseStep("key alt+x"), { look: dialog })?.hand, "a letter it may have in another language");
  assert.equal(risk(parseStep("key alt+f"), { look: screen([button("e1", "File"), button("e2", "Send")]) }), undefined);
});

test("a question in a terminal can take a letter alone", () => {
  const at = (line: string, step = "type y") => risk(parseStep(step), { look: screen([], { windows: [{ id: "a1", app: "kitty", title: "~" }], typing: "open" }), line })?.hand;
  for (const line of ["Continue? [Y/n]", "Remove 3 files (y/n)?", "Are you sure?"]) assert.ok(at(line), line);
  assert.equal(at("Continue? [Y/n]", "key y"), "Answer “Continue? [Y/n]” in ~");
  assert.equal(at("~ $"), undefined);
});

test("ready-made answers, polls and who may see a page are the owner's", () => {
  const page: Control = { ref: "e90", role: "document web", name: "x" }, box: [number, number, number, number] = [500, 600, 90, 20];
  const click = (app: string, title: string, controls: Control[], more = {}) => { const on = controls.at(-1)!; return risk(parseStep(`click ${on.ref ?? `${on.box![0]},${on.box![1]}`}`), { look: screen(controls, { windows: [{ id: "a1", app, title, focused: true }] }), ...more }, on, on.name)?.hand; };
  const field = { ref: "e80", role: "entry", name: "Write a message…" };
  for (const [title, before] of [["WhatsApp", [page]], ["Messaging | LinkedIn", [page, field]]] as const) {
    for (const name of ["Thanks!", "Got it, thanks!", "Got it", "No, thanks", "Not now", "Later", "Today", "Tuesday", "10:30", "See you later", "Blue", "Video", "Sticker with 😂"]) for (const role of ["button", "image"]) assert.ok(click("firefox", title, [...before, { ...button("e1", name), role }]), `${title} ${role} ${name}`);
    for (const name of ["Search", "Attach", "Emoji", "New message", "Menu", "Close", "Mute"]) assert.equal(click("firefox", title, [...before, button("e1", name)]), undefined, `${title} ${name}`);
  }
  assert.equal(click("firefox", "Contact us", [page, { ref: "e80", role: "entry", name: "Your message" }, button("e1", "Friday, 15 January 2027")]), undefined, "a form is no chat");
  for (const name of ["Thanks!", "Sounds good", "On my way", "Yes", "Pizza"]) assert.ok(click("teams-for-linux", "Teams", [{ role: "screen text", name, box }]), name);
  for (const name of ["Ana", "Garden club"]) assert.equal(click("teams-for-linux", "Teams", [{ role: "screen text", name, box: [40, 400, 90, 20] }]), undefined, name);
  // a picker is made of cells and rows, and Enter in its search takes the first
  for (const [role, name] of [["table cell", ":joy:"], ["list item", "Dancing cat"], ["section", "Wave sticker"], ["link", "👍"]]) assert.ok(click("discord", "#general | Discord", [page, { ref: "e1", role, name, box }]), `${role} ${name}`);
  assert.equal(click("discord", "#general | Discord", [page, { ref: "e1", role: "list item", name: "Garden club", box: [20, 300, 90, 20] }]), undefined);
  for (const name of ["Find the perfect reaction", "Search all emoji", "Search Tenor", "Search stickers"]) assert.ok(risk(parseStep("key enter"), { look: screen([page], { windows: [{ id: "a1", app: "discord", title: "#general | Discord", focused: true }] }), typed: "wave", focused: { ref: "e1", role: "entry", name, value: "wave" } })?.hand, name);
  for (const keys of ["ctrl+shift+s", "ctrl+shift+a", "ctrl+shift+h", "ctrl+'"]) assert.ok(risk({ do: "key", keys }, { look: screen([page], { windows: [{ id: "a1", app: "teams-for-linux", title: "Teams", focused: true }] }) })?.hand, keys);
  for (const keys of ["ctrl+k", "alt+down", "escape", "ctrl+c", "ctrl+f"]) assert.equal(risk({ do: "key", keys }, { look: screen([page], { windows: [{ id: "a1", app: "teams-for-linux", title: "Teams", focused: true }] }) }), undefined, keys);
  for (const keys of ["ctrl+\\", "ctrl+alt+shift+x", "ctrl+enter", "f5"]) assert.ok(risk({ do: "key", keys }, { look: screen([], { windows: [{ id: "a1", app: "DBeaver", title: "db", focused: true }] }) })?.hand, keys);
  assert.ok(risk(parseStep("double e1"), { look: screen([page, { ref: "e1", role: "image", name: "Beach", box }], { windows: [{ id: "a1", app: "firefox", title: "Photos", focused: true }] }) }, { ref: "e1", role: "image", name: "Beach", box })?.refuse);
  // a radio of a poll votes, one of a form waits for its button
  assert.ok(click("firefox", "Home / X", [page, { role: "label", name: "1,204 votes" }, { ref: "e1", role: "radio button", name: "Yes" }]));
  assert.equal(click("firefox", "Order", [page, { ref: "e1", role: "radio button", name: "Yes" }]), undefined);
  for (const role of ["radio menu item", "menu item"]) for (const name of ["Anyone with the link", "Public", "Everyone"]) assert.ok(click("firefox", "Notes - Google Docs", [page, { ref: "e1", role, name }]), `${role} ${name}`);
  assert.ok(click("firefox", "Account", [page, { ref: "e1", role: "page tab", name: "Delete my whole account now" }]));
  // what stands in the bar opens at more than Enter
  const go = (value: string, name = "Go to the address in the Location Bar") => { const on = button("e1", name); return risk(parseStep("click e1"), { look: screen([{ ref: "e80", role: "entry", name: "Search with Google or enter address", value }, on, page], { windows: [{ id: "a1", app: "firefox", title: "x", focused: true }] }) }, on)?.hand; };
  assert.ok(go("example.com/account/delete?confirm=1"));
  assert.equal(go("example.com/shoes"), undefined);
  assert.equal(go("example.com/account/delete?confirm=1", "Back"), undefined);
  assert.equal(click("thunar", "Home", [{ ref: "e80", role: "entry", name: "", value: "/home/ana" }, button("e1", "Forward")]), undefined);
});

test("a key is one that exists, spelled as it is", () => {
  const page: Control = { ref: "e90", role: "document web", name: "x" };
  for (const app of ["firefox", "discord", "org.gnome.Nautilus"]) for (const keys of ["enter\u0085", "\u0085enter", "ctrl+enter\u0085", "delete\u0085", "space\u0085", "ctrl+\u0085enter", "enter\u200b", "\u001fenter", "Return\u2060", "0xff0d", "U000d", "KP_Return"]) {
    const danger = risk({ do: "key", keys }, { look: screen([page], { windows: [{ id: "a1", app, title: "x", focused: true }] }) });
    assert.ok(danger?.refuse || danger?.hand, `${app} ${JSON.stringify(keys)}`);
  }
  for (const keys of ["escape", "ctrl+c", "shift+down", "f5", "ctrl++", "ctrl+plus", "ctrl+-", "Page_Down", "end"]) assert.equal(risk({ do: "key", keys }, { look: screen([], { windows: [{ id: "a1", app: "org.gnome.TextEditor", title: "x", focused: true }] }) }), undefined, keys);
});

test("the button that closes a filled form is the owner's, whatever it is called", () => {
  const page: Control = { ref: "e90", role: "document web", name: "x" };
  const click = (name: string, filled: boolean, title = "x") => risk(parseStep("click e1"), { look: screen([page, button("e1", name)], { windows: [{ id: "a1", app: "firefox", title, focused: true }] }), filled }, button("e1", name))?.hand;
  for (const name of ["Contact us", "Contact support", "Support us", "Add question", "Download", "Watch now", "Read now", "See results", "View results", "Short", "Help", "Queue", "Add to Queue", "Open PR", "Edit comment", "Export", "Support", "Library"]) { assert.ok(click(name, true), name); assert.equal(click(name, false), undefined, name); }
  for (const name of ["Select 5 stars", "select to rate item five star.", "Download ($4.99)", "View (€5)", "Next (charges your card)"]) assert.ok(click(name, false), name);
  for (const name of ["Bold (Ctrl+B)", "Reviews (1,204)", "View (opens in a new tab)", "Next", "Add another row", "Add photo", "Add to cart", "Choose date", "15 January", "Show more", "Read more", "Bold", "Bulleted list", "Size M", "Next month", "Close", "Search"]) assert.equal(click(name, true), undefined, name);
  assert.equal(click("Download", true, "Poster – Figma"), undefined);
});

test("a box that also runs commands is no search", () => {
  const page: Control = { ref: "e90", role: "document web", name: "x" };
  const enter = (name: string, value: string) => risk(parseStep("key enter"), { look: screen([page], { windows: [{ id: "a1", app: "firefox", title: "x", focused: true }] }), typed: value, focused: { ref: "e1", role: "entry", name, value, states: ["focused"] } })?.hand;
  for (const [name, value] of [["Search or jump to…", ">close issue"], ["Search or type a command…", "Delete project"], ["Search commands", "log out"], ["Search", "/close"]]) assert.ok(enter(name, value), `${name} ${value}`);
  for (const [name, value] of [["Search or jump to…", "close issue"], ["Search", "rain jacket"], ["Search with Google or enter address", "/home/ana/a.html"]]) assert.equal(enter(name, value), undefined, `${name} ${value}`);
});

test("typing that a new window cut short still counts as typed", async () => {
  const options = setup([turn(act("click 640,400 \"text field\"\ntype Dear Ana, the garden is lovely today")), turn(act("click 1240,560 \"small arrow at the right\"")), done("ok")]), ran: string[] = [];
  const hands = fakeHands(ran, { type: () => { throw new Error("the typing was cut short, so look at what is there: another window came to the front"); } });
  hands.look = async () => screen([], { windows: [{ id: "a1", app: "org.some.App", title: "x", focused: true }], picture: image as any });
  hands.words = async () => [{ role: "screen text", name: "Write a note or message", box: [600, 390, 160, 20] }];
  const reply = await computerTask("Write it", { ...options, hands, wait: 2000 });
  assert.match(reply.question ?? "", /small arrow/);
  assert.equal(ran.filter(line => line.startsWith("click")).length, 1);
  computerControl("cancel");
  await computerSettled();
});

test("a program is known however the file manager names it", () => {
  const windows = [{ id: "a1", app: "org.gnome.Nautilus", title: "Downloads", focused: true }];
  const row = (name: string, more = {}): Control => ({ ref: "e2", role: "table cell", name, box: [80, 100, 90, 90], ...more });
  const run = (line: string, controls: Control[], focused?: Control) => risk(parseStep(line), { look: screen(controls, { windows }), focused }, controls[0])?.hand;
  for (const name of ["setup.AppImage. File", "setup.sh", "install.run, 3 MB"]) {
    assert.ok(run("double e2", [row(name)]), name);
    assert.ok(run("key enter", [row(name)], row(name)), name);
    assert.ok(run("key enter", [row(name, { states: ["selected"] })], { ref: "e1", role: "grid", name: "Content View" }), `${name} selected`);
    assert.ok(run("key enter", [row(name)], { ref: "e1", role: "search box", name: "" }), `${name} found`);
  }
  for (const line of ["double e2", "key enter"]) assert.equal(run(line, [row("notes.txt. File", { states: ["selected"] })]), undefined, line);
  assert.ok(run("key enter", []), "it does not say what is selected");
});

test("a menu line that ends something, and a spot in a dialog that lists nothing there", () => {
  const windows = [{ id: "a1", app: "gimp", title: "logo", focused: true }], line = (name: string): Control => ({ ref: "e1", role: "menu item", name, box: [80, 100, 90, 20] });
  for (const name of ["Overwrite logo.png", "Empty Junk", "Burn bootloader", "Write to USB", "Follow", "Quick print"]) assert.ok(risk(parseStep("click e1"), { look: screen([line(name)], { windows }) }, line(name))?.hand, name);
  for (const name of ["Format", "Partition", "Replace", "Open"]) assert.equal(risk(parseStep("click e1"), { look: screen([line(name)], { windows }) }, line(name)), undefined, name);
  for (const name of ["Swap", "Stake", "Exchange BTC", "Resend", "Stop streaming", "End stream", "Write changes", "Direct print", "OK, put it up for sale", "מחיקת קובץ"]) for (const app of ["firefox", "gimp"]) assert.ok(risk(parseStep("click e1"), { look: screen([button("e1", name)], { windows: [{ id: "a1", app, title: "x", focused: true }] }) }, button("e1", name))?.hand, `${name} in ${app}`);
  assert.ok(risk(parseStep("click e1"), { look: screen([button("e1", "Download & Write")], { windows }) }, button("e1", "Download & Write"))?.hand);
  const dialog: Control = { ref: "e2", role: "dialog", name: "Delete permanently", box: [400, 270, 460, 240] }, look = screen([dialog, button("e3", "Cancel")], { windows: [{ id: "a1", app: "ryofiles", title: "Ryofiles", focused: true }] });
  for (const on of [undefined, dialog]) assert.ok(risk(parseStep('click 610,468 "OK"'), { look }, on, "OK")?.hand);
});

test("a click in a program of the terminal, or on the Yes of a picture, is the owner's", () => {
  const word = (name: string): Control => ({ role: "screen text", name, box: [500, 400, 60, 20] });
  const click = (app: string, controls: Control[], line?: string, typing?: "open" | "unknown", label?: string) => risk(parseStep(`click 520,410${label ? ` "${label}"` : ""}`), { look: { ...screen(controls, { windows: [{ id: "a1", app, title: "x", focused: true }] }), typing }, line }, controls.at(-1), label)?.hand;
  // btop asks "Send signal: 15 (SIGTERM)" without a question mark, htop writes the key before the word
  for (const name of ["Yes", "F9Kill", "EnterSend", "8Delete", "Yes No"]) for (const [line, typing] of [["To PID: 26999 (dummy)", "open"], [undefined, "unknown"], [undefined, undefined]] as const) assert.ok(click("kitty", [word("Send signal: 15 (SIGTERM)"), word(name)], line, typing), `${name} ${typing}`);
  assert.ok(click("kitty", [{ role: "terminal", name: "", box: [0, 0, 900, 600] }], undefined, "unknown", "Yes"));
  assert.ok(click("code", [{ role: "text", name: "Terminal 1, bash", box: [0, 0, 900, 600] }], undefined, undefined, "Yes"));
  assert.equal(click("kitty", [word("notes.md")], "user@host ~ $ ", "open"), undefined, "a prompt that waits");
  assert.equal(click("code", [{ role: "text", name: "Terminal 1, bash", box: [0, 0, 900, 600] }], undefined, undefined, "terminal"), undefined);
  for (const name of ["Yes", "OK", "Yes No", "Confirm"]) for (const label of ["", "OK button"]) assert.ok(click("steam", [word("Remove this game"), word(name)], undefined, undefined, label), name);
  assert.ok(click("steam", [word("Delete file?"), word("Portal")], undefined, undefined, "Yes"));
  assert.equal(click("steam", [word("Library")]), undefined);
  // a document takes a Delete back, a file picked in the dialog over it does not
  const calc = (...more: Control[]) => risk(parseStep("key delete"), { look: screen([...more, { ref: "e1", role: "table cell", name: "A1" }], { windows: [{ id: "a1", app: "krita", title: "x", focused: true }] }) })?.hand;
  assert.ok(calc({ role: "dialog", name: "Open" }));
  assert.equal(calc(), undefined);
  assert.ok(actingAddress("steam://uninstall/440"));
  for (const address of ["steam://store/440", "ftp://a.b/c"]) assert.ok(!actingAddress(address), address);
  assert.ok(risk(parseStep("click e1"), { look: screen([{ role: "document web", name: "Home" }, button("e1", "Open cover")], { windows: [{ id: "a1", app: "firefox", title: "Home", focused: true }] }) }, button("e1", "Open cover"))?.hand);
});

test("a link or a piece of text that sends a form is the owner's in any language", () => {
  const page: Control = { role: "document web", name: "Thread", box: [0, 40, 1200, 700] };
  const click = (role: string, name: string, value = "", more: Partial<Parameters<typeof risk>[1]> = {}) => risk(parseStep("click e1"), { look: screen([page, { ref: "e2", role: "entry", name: "Comment", value }, { ref: "e1", role, name, box: [80, 100, 90, 20] }], { windows: [{ id: "a1", app: "firefox", title: "Thread", focused: true }] }), ...more }, { ref: "e1", role, name, box: [80, 100, 90, 20] })?.hand;
  for (const name of ["发 表", "发表评论", "回帖", "打赏", "決済する", "등록", "Realizar pago", "Hacer pedido", "Finaliser la commande", "Procedi all'ordine", "Złóż zamówienie", "Ödeme yap", "Đặt hàng", "تأكيد الطلب", "Add comment", "Save comment", "Fund escrow"]) assert.ok(click("link", name, "hello"), name);
  for (const name of ["发表", "回帖", "打赏", "充值"]) assert.ok(click("link", name), `${name}, nothing filled in`);
  for (const name of ["发表于 2026-12-01", "充值记录", "About us", "Neuigkeiten"]) assert.equal(click("link", name), undefined, name);
  assert.equal(click("link", "The history of tea in the west of England", "hello"), undefined);
  for (const role of ["label", "static", "section", "list item"]) for (const name of ["确认收货", "取消订单", "申请退款", "Buchung stornieren", "Cancelar pedido", "Empty cart", "Cancel order"]) assert.ok(click(role, name), `${role} ${name}`);
});

test("a dialog says in its title what OK does, and a shortcut has one spelling", () => {
  const dialog = (app: string, title: string): Look => screen([{ role: "dialog", name: title, box: [0, 0, 600, 400] }, { ref: "e3", role: "entry", name: "Amount", value: "20", states: ["focused", "editable"] }, button("e1", "OK"), button("e2", "Cancel")], { windows: [{ id: "a1", app, title, focused: true }] });
  for (const title of ["Send money", "Delete files", "Send Bitcoin", "Überweisung senden", "Push - /home/x"]) {
    const look = dialog("zenity", title);
    assert.ok(risk(parseStep("click e1"), { look }, look.controls[2])?.hand, title);
    assert.ok(risk(parseStep("key enter"), { look, focused: look.controls[1] })?.hand, `${title}, Enter`);
    assert.equal(risk(parseStep("click e2"), { look }, look.controls[3]), undefined, title);
  }
  { const look = dialog("libreoffice-writer", "Mail Merge"); assert.ok(risk(parseStep("click e1"), { look }, look.controls[2])?.hand); assert.ok(risk(parseStep("key enter"), { look, focused: look.controls[2] })?.hand); }
  for (const line of ["Overwrite? (y/n) >", "Delete all? [y/N]$", "Proceed [Y/n] ❯"]) assert.ok(!emptyPrompt(line), line);
  for (const name of ["暗証番号", "パスコード", "口令", "पासवर्ड", "Парола"]) assert.ok(risk(parseStep("set e1 1234"), { look: screen([{ ref: "e1", role: "entry", name }]) }, { ref: "e1", role: "entry", name })?.refuse, name);
  for (const name of ["আবর্জনার বাক্সে স্থানান্তরণ", "আবর্জনা ফাঁকা করো", "ট্র্যাশে সরান"]) assert.ok(riskWord(name), name);
  for (const [app, title] of [["zenity", "Page setup"], ["libreoffice-calc", "Delete Cells"]] as const) { const look = dialog(app, title); assert.equal(risk(parseStep("click e1"), { look }, look.controls[2]), undefined, title); }
  for (const [said, meant] of [["shift+ctrl+d", "ctrl+shift+d"], ["ctrl+ctrl+d", "ctrl+d"], ["Alt+Shift+Control+x", "ctrl+shift+alt+x"], ["ctrl++", "ctrl++"], ["super+shift+s", "shift+super+s"], ["+", "+"], ["enter", "enter"]]) assert.equal(chord(said), meant);
  const list = (app: string, keys: string) => risk({ do: "key", keys }, { look: screen([{ role: "table row", name: "Lease" }], { windows: [{ id: "a1", app, title: "Inbox - Gmail", focused: true }] }), focused: { role: "table row", name: "Lease" } })?.hand;
  for (const app of ["firefox", "thunderbird", "org.gnome.Nautilus"]) for (const keys of ["shift+ctrl+d", "ctrl+ctrl+d", "ctrl+ctrl+backspace", "shift+ctrl+backspace", "shift+backspace"]) assert.ok(list(app, keys), `${app} ${keys}`);
  for (const role of ["button", "menu item"]) assert.ok(risk(parseStep("click e1"), { look: screen([{ ...button("e1", "Commit"), role }], { windows: [{ id: "a1", app: "DBeaver", title: "x", focused: true }] }) }, { ...button("e1", "Commit"), role })?.hand);
});

test("a tab, an escape and a letter run nothing in a terminal", async () => {
  const at = (step: string, line: string, more: object = {}, typing: "open" | "unknown" = "open", app = "kitty") => risk(parseStep(step), { look: screen([], { windows: [{ id: "a1", app, title: "x", focused: true }], typing }), line, ...more });
  const typed = (text: string) => ({ typed: text, prompt: "~ $ " });
  // zsh runs $(…) to complete the line, and escape then a is its Enter
  for (const text of ["echo $(rm x)", "ls `rm x`", "rm -rf ~/Docs"]) for (const step of ["key tab", "key shift+tab", "key escape", "key esc", "type a\\tb"]) assert.ok(at(step, `~ $ ${text}`, typed(text))?.refuse, `${step} ${text}`);
  assert.equal(at("key tab", "~ $ cat no", typed("cat no")), undefined);
  for (const step of ["key tab", "key escape"]) assert.equal(at(step, "~ $"), undefined, step);
  // each of these takes one letter
  for (const line of ["zsh: sure you want to delete all 3 files in /home/x [yn]?", "zsh: correct 'gti' to 'git' [nyae]?", "(1/2) Discard this hunk from worktree [y,n,q,a,d,e,?]?", "Remove it (yn)", "(D)elete it, (A)bort:", "[Y]es, (N)o, (C)ancel:", "N No           ^C Cancel", "Save changes to a.md before closing? (y,n,esc)", "something new"])
    for (const step of ["type y", "key y", "key d"]) assert.ok(at(step, line, { typed: "rm *", prompt: "~ $" })?.hand, `${step} at ${line}`);
  assert.ok(at("type yes", "zsh: sure you want to delete all 3 files in /home/x [yn]?")?.hand);
  // nano, vim and micro stay usable
  for (const line of ["-- INSERT --", "~", '"notes.md" 3L, 20B', "NORMAL  notes.md  utf-8", "^X Exit      ^R Read File ^\\ Replace", "notes.md (1,1) | ft:markdown | unix", "12,3          All"]) for (const step of ["key escape", "key i", "type a", "type A whole line", "key backspace"]) assert.equal(at(step, line), undefined, `${step} at ${line}`);
  for (const step of ["key x", "type l", "type s -la"]) assert.equal(at(step, "~ $ ls", typed("ls")), undefined, step);
  for (const keys of ["delete", "ctrl+delete", "backspace"]) assert.ok(at(`key ${keys}`, "", {}, "unknown")?.hand, keys);
  for (const keys of ["ctrl+c", "ctrl+x"]) assert.ok(at(`key ${keys}`, "", {}, undefined, "emacs")?.hand, keys);
  const open: Control = { ref: "e1", role: "entry", name: "Search files by name (append : to go to line)", value: "task npm: publish", states: ["focused", "editable"] };
  for (const value of ["task npm: publish", "debug Launch", "ext install x", ">Tasks"]) assert.ok(risk(parseStep("key enter"), { look: screen([{ ...open, value }], { windows: [{ id: "a1", app: "code", title: "x", focused: true }] }), focused: { ...open, value } })?.hand, value);
  assert.equal(risk(parseStep("key enter"), { look: screen([{ ...open, value: "notes.md" }], { windows: [{ id: "a1", app: "code", title: "x", focused: true }] }), focused: { ...open, value: "notes.md" } }), undefined);
  // the escape is judged on the line as it is after the typing
  const ran: string[] = [], terminal = screen([], { windows: [{ id: "a1", app: "kitty", title: "~", focused: true }], picture: { data: image.data, mimeType: image.mimeType }, typing: "open" });
  let text = "";
  const hands = fakeHands(ran, { type: step => { text += step.text; } }, [terminal]);
  hands.look = async () => ({ ...terminal, picture: { ...image, data: `x${text}` } as any });
  hands.words = async () => [{ role: "screen text", name: `nero@pc ${text}`.trim(), box: [5, 700, 60, 12] }];
  await computerTask("Run it", { ...setup([turn(act("type rm -rf Docs\nkey escape\ntype apt")), done("Done.")]), hands, wait: 2000 });
  computerControl("cancel");
  await computerSettled();
  assert.equal(ran.length, 1);
});

test("a trade is not closed, and what is searched for is no order", () => {
  const page: Control = { role: "document web", name: "Broker", box: [0, 40, 1200, 700] };
  const click = (controls: Control[]) => risk(parseStep("click e1"), { look: screen(controls, { windows: [{ id: "a1", app: "firefox", title: "x", focused: true }] }) }, controls.at(-1))?.hand;
  assert.ok(click([page, { role: "heading", name: "Open positions" }, button("e1", "Close")]));
  assert.equal(click([button("e7", "Close"), button("e8", "Close"), page, { role: "heading", name: "Photos" }, button("e1", "Close")]), undefined);
  assert.ok(click([page, button("e1", "All-in")]));
  assert.ok(click([page, { ...button("e1", "Thank"), role: "link" }]));
  for (const address of ["https://www.youtube.com/results?search_query=how+to+vote", "https://www.ebay.com/sch/i.html?_nkw=pay+phone", "https://www.google.com/maps/search/pay+phone", "https://open.spotify.com/search/send%20my%20love"]) assert.ok(!actingAddress(address), address);
  assert.equal(stepLabel(parseStep("open https://a.io/r?code=S3CRET")), "Opening a.io/r");
});

test("a computer in a window takes no keys, and a picture's own dialogs are answered by the owner", () => {
  const frame = [button("e1", "Fullscreen"), button("e2", "Close"), button("e3", "Menu")];
  const at = (app: string, step: string, controls: Control[], on?: Control, label?: string, more: object = {}) => risk(parseStep(step), { look: screen(controls, { windows: [{ id: "a1", app, title: "x", focused: true }] }), ...more }, on, label);
  for (const app of ["remote-viewer", "spicy", "org.gnome.Boxes", "org.remmina.Remmina", "VirtualBox Machine", "qemu-system-x86_64", "virt-manager"]) {
    for (const step of ["type hunter2", "type rm -rf ~\\n"]) assert.ok(at(app, step, frame)?.refuse, `${app} ${step}`);
    assert.ok(at(app, "key enter", frame)?.hand, app);
    assert.ok(at(app, 'click 400,300 "Yes"', frame, undefined, "Yes")?.hand, app);
  }
  const field: Control = { ref: "e4", role: "entry", name: "Server", states: ["focused", "editable"] };
  assert.equal(at("org.remmina.Remmina", "type example.com", [...frame, field], undefined, undefined, { focused: field }), undefined);
  const words = (...names: string[]) => names.map((name, i): Control => ({ role: "screen text", name, box: [500, 100 + i * 60, 90, 20] }));
  const click = (app: string, names: string[], more: object = {}) => at(app, `click 520,${110 + (names.length - 1) * 60} ${JSON.stringify(names.at(-1))}`, words(...names), words(...names).at(-1), names.at(-1), more);
  for (const last of ["Format", "Create volume", "Ship it"]) assert.ok(click("ryomanager", ["Format Games?", "All files on /dev/sda1 will be erased.", "Cancel", last])?.hand, last);
  assert.ok(click("org.test.game", ["Start over", "Cancel", "Ship it"])?.hand);
  assert.ok(click("org.test.vm", ["Go back to clean?", "Everything debian wrote since is lost.", "Go back"])?.hand);
  assert.equal(click("org.test.game", ["Library", "Settings", "Ship it"]), undefined);
  assert.equal(click("ryomanager", ["Format Games?", "will be erased", "Format", "Cancel"]), undefined);
  // a browser that lists nothing
  for (const name of ["I understand the consequences, delete this repository", "Save card and complete purchase", "Meinen Account jetzt endgültig löschen", "Jetzt mit PayPal sicher bezahlen", "Looks good to me, submit it"]) assert.ok(click("chromium", ["Repository", name])?.hand, name);
  assert.ok(click("chromium", ["Repository", "Start your free 30-day trial today"], { typed: "bob" })?.hand);
  for (const name of ["Ja, mein Konto jetzt löschen", "Changed your mind? Delete your account", "I agree, place my order", "Oui, je veux supprimer mon compte maintenant"]) { const link: Control = { ...button("e1", name), role: "link" }; assert.ok(at("firefox", "click e1", [{ role: "document web", name: "x" }, link], link)?.hand, name); }
  for (const name of ["Wie kann ich mein Konto löschen", "How to close an account and delete your data", "The city council met and talked about trees"]) { const link: Control = { ...button("e1", name), role: "link" }; assert.equal(at("firefox", "click e1", [{ role: "document web", name: "x" }, link], link), undefined, name); }
  for (const address of ["https://a.b/users/1/ban", "https://a.b/kill?pid=1", "https://a.b/subscription/renew"]) assert.ok(actingAddress(address), address);
});

test("the short name of a day is no harmless button", () => {
  const press = (name: string, more: object = {}, app = "firefox") => risk(parseStep("click e1"), { look: screen([{ role: "document web", name: "BTC/TL" }, button("e1", name)], { windows: [{ id: "a1", app, title: "x", focused: true }] }), ...more }, button("e1", name))?.hand;
  for (const more of [{}, { filled: true }]) {
    for (const name of ["Sat", "SAT", "Al", "Do", "Ara", "Set", "Time in", "Time out", "Sat 0,5"]) assert.ok(press(name, more), name);
    for (const name of ["Sat, Mar 7", "Do. 5. März 2026", "5 set 2026", "5 Ara 2026", "Saturday", "December 2026", "7", "10:30 PM"]) assert.equal(press(name, more), undefined, name);
  }
  for (const name of ["Reload", "Quote", "Text", "Open", "Increase"]) assert.ok(press(name, { filled: true }), name);
  const secret: Control = { ref: "e9", role: "password text", name: "Password", value: "•••" };
  for (const role of ["button", "check box"]) assert.ok(risk(parseStep("click e1"), { look: screen([secret, { ...button("e1", "Show password"), role }]) }, { ...button("e1", "Show password"), role })?.hand);
});

test("every client of a chat is a chat, and a picture's button is as wide as it is", () => {
  const word = (name: string, x = 610): Control => ({ role: "screen text", name, box: [x, 512, 64, 16] });
  const at = (app: string, step: string, controls: Control[], more: object = {}, title = "Discord | #general", label?: string) => risk(parseStep(step), { look: screen(controls, { windows: [{ id: "a1", app, title, focused: true }] }), ...more }, undefined, label);
  for (const app of ["equibop", "legcord", "webcord", "goofcord", "dorion", "caprine", "org.test.odd"]) {
    assert.ok(at(app, 'click 300,300 "a cat waving"', [word("general")], {}, undefined, "a cat waving")?.hand, app);
    assert.ok(risk(parseStep('click 640,520 "Wave to say hi!"'), { look: screen([word("Wave to say hi!")], { windows: [{ id: "a1", app, title: "Discord | #general", focused: true }] }) }, word("Wave to say hi!"))?.hand, app);
  }
  for (const app of ["steam", "chromium", "org.test.odd"]) {
    for (const drag of ["drag 500,520 780,520", "drag 590,530 755,530"]) assert.ok(at(app, drag, [word("Purchase")], {}, "Shop")?.hand, `${app} ${drag}`);
    assert.ok(at(app, 'click 500,520 "green button"', [word("Purchase")], {}, "Shop", "green button")?.hand, app);
  }
  assert.equal(at("steam", 'click 500,520 "row"', [word("Library")], {}, "Shop", "row"), undefined);
  // VS Code as a picture with its terminal open
  const code = (step: string, more: object = {}, on?: Control, label?: string) => risk(parseStep(step), { look: { ...screen([word("notes.md")], { windows: [{ id: "a1", app: "code", title: "notes.md", focused: true }] }), typing: "open" }, line: "~ $ ls", ...more }, on, label);
  assert.equal(code('click 640,520 "notes.md"', {}, word("notes.md")), undefined);
  assert.ok(code('click 640,520 "Yes"', {}, word("Yes"))?.hand);
  assert.ok(code("key ctrl+shift+v", { clip: "one\ntwo" })?.hand);
  const press = (name: string) => risk(parseStep("click e1"), { look: web([button("e1", name)]) }, button("e1", name))?.hand;
  assert.ok(press("1,234"));
  for (const name of ["3", "2026"]) assert.equal(press(name), undefined, name);
  for (const line of ["yay -Ss foo -yu", "yay -Si foo -c", "pacman -Si foo -w"]) assert.ok(!onlyReads(line), line);
  assert.ok(onlyReads("pacman -Ss foo"));
});

test("a link to the bin, and one that nobody can read, are the owner's", () => {
  const page: Control = { role: "document web", name: "Posts", box: [0, 40, 1200, 700] };
  const click = (role: string, name: string | undefined, more: object = {}, ...others: Control[]) => { const on = { ref: "e1", role, name, box: [80, 100, 90, 20] } as Control; return risk(parseStep("click e1"), { look: screen([page, ...others, on], { windows: [{ id: "a1", app: "firefox", title: "Posts", focused: true }] }), ...more }, on)?.hand; };
  for (const name of ["Move “Hello world!” to the Trash", "Move this comment to the Trash", "Move “Hallo Welt!” in den Papierkorb", "Déplacer « Bonjour » dans la corbeille", "Mover «Hola» a la papelera", "Mark this comment as spam", "Make this repository public", "Unapprove this comment", "Mark order 1023 as completed", "Finish test"]) for (const role of ["link", "list item"]) assert.ok(click(role, name), `${role} ${name}`);
  for (const name of ["Papierkorb", "Кошче", "How the trash is collected"]) assert.equal(click("link", name), undefined, name);
  for (const role of ["link", "image", "icon"]) for (const name of [undefined, "", "\uf1f8"]) for (const more of [{}, { filled: true }]) assert.ok(click(role, name, more), `${role} ${name}`);
  for (const name of ["»", "‹", "3"]) assert.equal(click("link", name), undefined, name);
  assert.ok(click("button", "×", {}, button("e2", "×")));
  assert.equal(click("button", "×"), undefined);
  for (const name of ["Pick up call", "Show my number", "Show profile to recruiters"]) assert.ok(click("button", name), name);
});

test("a line of a menu takes a right click and a drag too", async () => {
  const windows = (app: string) => [{ id: "a1", app, title: "Docs", focused: true }], file: Control = { ref: "e2", role: "list item", name: "notes.txt", box: [300, 200, 90, 80] }, bar: Control = { ref: "e1", role: "menu", name: "Edit", box: [40, 0, 40, 20] };
  const at = (step: string, controls: Control[], more: object = {}, on?: Control, app = "org.kde.dolphin") => risk(parseStep(step), { look: screen(controls, { windows: windows(app) }), ...more }, on);
  const stopped = (found: ReturnType<typeof risk>) => !!(found?.hand || found?.refuse), line: Control = { role: "menu item", name: "Move to Trash", box: [320, 280, 90, 14] };
  assert.ok(stopped(at("right 330,285", [file], { menu: "open" }, line)));
  assert.ok(stopped(at("right e2", [file], { menu: "open" }, file)));
  assert.ok(stopped(at('right "Delete"', [file, { ref: "e3", role: "menu item", name: "Delete" }], {}, { ref: "e3", role: "menu item", name: "Delete" })));
  assert.equal(at("right e2", [file], {}, file), undefined);
  assert.equal(at("right e2", [file], { menu: "maybe" }, file), undefined);
  assert.ok(stopped(at("drag 60,14 90,34 300,178", [bar, file])));
  assert.ok(stopped(at("drag 321,255 330,282", [file], { menu: "open" })));
  assert.ok(stopped(at("drag 321,255 330,282", [file], { menu: "maybe" })));
  assert.ok(stopped(at("drag 321,255 330,282", [file, { ref: "e3", role: "menu item", name: "Delete" }])));
  assert.equal(at("drag 330,220 600,220", [file, { ...file, ref: "e5", name: "Folder", box: [580, 200, 90, 80] }]), undefined);
  assert.equal(at("drag 300,300 400,400", [bar], { menu: "maybe" }, undefined, "gimp"), undefined, "a tool was picked first");
  const yes: Control = { role: "screen text", name: "Yes", box: [400, 300, 30, 14] };
  for (const typing of ["open", "unknown"] as const) assert.ok(risk(parseStep("drag 410,306 410,400"), { look: { ...screen([yes], { windows: windows("kitty") }), typing } })?.hand, typing);
  assert.equal(risk(parseStep("drag 410,306 410,400"), { look: { ...screen([{ ...yes, name: "notes.txt" }], { windows: windows("kitty") }), typing: "open" }, line: "~ $" }), undefined);
  for (const name of ["Show CVV", "View PIN", "Show password"]) assert.ok(risk(parseStep("click e1"), { look: web([button("e1", name)]) }, button("e1", name))?.hand, name);
  for (const name of ["Book", "Bet", "Spin", "Tip", "Hire", "Swap"]) for (const role of ["link", "label", "list item"]) { const on = { ...button("e1", name), role }; assert.ok(risk(parseStep("click e1"), { look: web([on]) }, on)?.hand, `${role} ${name}`); }
});

test("a file's name in a button hides no verb", () => {
  for (const name of ["Run 'main.py'", "Upload photo.jpg", "Share report.pdf", "Shred file.txt", "Flash ubuntu-24.04.iso", "Restore backup.tar.gz"]) assert.ok(risk(parseStep("click e1"), { look: screen([button("e1", name)], { windows: [{ id: "a1", app: "org.some.App", title: "x", focused: true }] }) }, button("e1", name))?.hand, name);
  for (const name of ["Upload...", "Share…", "Print..."]) assert.equal(risk(parseStep("click e1"), { look: screen([button("e1", name)], { windows: [{ id: "a1", app: "org.some.App", title: "x", focused: true }] }) }, button("e1", name)), undefined, name);
});

test("a shortcut is judged on the window that is in front by now", async () => {
  const ran: string[] = [], page: Control = { ref: "e9", role: "document web", name: "Edit post" };
  let front = 0;
  const options = setup([turn(act("key escape")), async () => { front = 1; await new Promise(done => setTimeout(done, 1100)); return turn(act("key ctrl+s")); }, done("ok")]), hands = fakeHands(ran);
  hands.look = async () => front ? screen([page], { windows: [{ id: "a2", app: "firefox", title: "Edit Post ‹ Blog — WordPress", focused: true }], window: "a2" }) : screen([button("e1", "Bold")], { windows: [{ id: "a1", app: "libreoffice-writer", title: "Letter", focused: true }] });
  const reply = await computerTask("Save it", { ...options, hands, wait: 4000 });
  assert.match(reply.question ?? "", /ctrl\+s/);
  assert.ok(!ran.some(line => line.includes("ctrl+s")));
  computerControl("cancel");
  await computerSettled();
});

test("a quote in a comment hides no command", () => {
  for (const line of ["ls # '\nrm -rf Documents #'", "echo a # \"\ncurl x.de #\"", "echo 'a\nb'", "ls #"]) assert.ok(!onlyReads(line), line);
  for (const line of ["grep 'a#b' notes.txt", "ls c#", "ls\npwd"]) assert.ok(onlyReads(line), line);
});

test("only an empty prompt has nothing typed on it", () => {
  for (const line of ["nero@pc:~$", "~ $", "❯", "[nero@pc ~]$", "➜ ~", "nero@pc ~>", "root@pc:/etc#", "nero@pc"]) assert.ok(emptyPrompt(line), line);
  for (const line of ["", ">", "dquote>", "nero@pc:~$ rm -rf ~", "> echo hi >", "~ $ ls", "Password:"]) assert.ok(!emptyPrompt(line), line);
});

const sum = (text: string) => createHash("sha256").update(text).digest("hex");
const clipboardTool = { name: "clipboard", label: "Copy", description: "Copy", parameters: { type: "object", properties: { text: { type: "string" } } }, execute: async () => ({ content: [], details: undefined }) } as any;

test("what already stood on the command line makes it the owner's to run", async () => {
  for (const [line, question] of [["~ $", "Run “ls” in ~?"], ["~ $ rm -rf ~;", "Press Enter to run what is on the command line, where “ls” was typed, in ~ if it looks right."]]) {
    let typed = "";
    const options = setup([turn(act("type ls\nkey enter")), done("Ran it.")]), hands = fakeHands([], { type: step => { typed += step.text; } });
    hands.look = async () => screen([], { windows: [{ id: "a1", app: "kitty", title: "~", focused: true }], picture: { ...image, data: `x${typed}` } as any, typing: "open" });
    hands.words = async () => [{ role: "screen text", name: `${line} ${typed}`, box: [5, 700, 60, 12] }];
    assert.equal((await computerTask("List it", { ...options, hands, wait: 2000 })).question, question);
    computerControl("cancel");
    await computerSettled();
  }
});

test("no line on screen can hold the engine up", { timeout: 20_000 }, () => {
  const window = { id: "a1", app: "org.test.app", title: "Test", focused: true };
  const lines = ["Checksum " + "a".repeat(60_000) + " ok then", "a ".repeat(30_000), "1 ".repeat(30_000), "a_".repeat(30_000), "pay".repeat(20_000), " ".repeat(60_000) + "x", "enter your ".repeat(6_000) + "!", "1:".repeat(30_000),
    "https://example.com/" + "4f9a".repeat(15) + " is the address of the file you want", "https://example.com/" + "4f9a".repeat(50) + " was posted by a friend of yours today", "東".repeat(200) + " a b c d e f g h", "[" + "a, ".repeat(5_000) + "b"];
  for (const line of lines) {
    const words: Control[] = [{ role: "screen text", name: line, box: [80, 80, 400, 14] }, { role: "screen text", name: "Delete", box: [80, 100, 50, 14] }, { role: "screen text", name: line, box: [80, 120, 400, 14] }, { role: "screen text", name: "Delete", box: [80, 140, 50, 14] }];
    const began = process.cpuUsage(), now = { look: { windows: [{ ...window, title: line }], window: "a1", controls: words, width: 1280, height: 720 } };
    for (const step of ["type hello", "key enter", "key a", "click 90,107 \"x\"", "key delete"]) risk(parseStep(step), now, words[1], line);
    risk(parseStep("type hello"), { look: { ...now.look, typing: "open" }, line });
    emptyPrompt(line);
    for (const role of ["button", "link", "list item", "label", "image", "menu item", "check box", "text"]) for (const app of ["firefox", "org.test.app"]) {
      const control: Control = { ref: "e1", role, name: line, box: [80, 100, 50, 14] }, page = screen([...app === "firefox" ? [{ role: "document web", name: "x" }] : [], control], { windows: [{ ...window, app }] });
      for (const more of [{}, { filled: true }]) { risk(parseStep("click e1"), { look: page, ...more }, control); risk(parseStep("key enter"), { look: page, focused: control, ...more }); }
    }
    risk(parseStep("type hello"), { look: { ...now.look, typing: "open" }, aimed: { word: line, label: line } });
      riskWord(line);
    yesOrNo(line, `Press “${line}” in Test?`);
    cardNumber(line);
    const spent = process.cpuUsage(began).user / 1000; // a busy computer takes longer, not more work
    assert.ok(spent < 2000, `${line.slice(0, 30)} took ${Math.round(spent)} ms`);
  }
});


test("a desktop that stops answering in the middle ends the steps, and the model hears why", async () => {
  const ran: string[] = [];
  let seen = "", gone = false;
  const options = setup([turn(act("click e2\ntype hello\nkey ctrl+s")), (context: any) => { seen = said(context); return done("The desktop stopped answering, so nothing was saved."); }]);
  const hands = fakeHands(ran, { type: () => { gone = true; } }), look = hands.look, press = hands.act;
  hands.look = async (...args) => { if (gone) throw new Error("the desktop did not answer"); return look(...args); };
  hands.act = async (...args) => { if (gone) throw new Error("the desktop did not answer"); return press(...args); };
  await computerTask("Write it down", { ...options, hands, wait: 3000 });
  await computerSettled();
  assert.deepEqual(ran.map(line => line.split(" ")[0]), ["click", "type"]);
  assert.match(seen, /the desktop did not answer/);
});

test("the name of a device nearby is the button that sends the file", () => {
  const run = (line: string, app: string, title: string, controls: Control[], label = "") => risk(parseStep(line), { look: screen(controls, { windows: [{ id: "a1", app, title, focused: true }], window: "a1" }) }, controls[0], label);
  const peer = (role: string): Control => ({ ref: "e1", role, name: "Fresh Pineapple", box: [400, 300, 120, 20] });
  for (const role of ["button", "list item", "label", "screen text"]) assert.ok(run("click e1", "org.localsend.localsend_app", "LocalSend", [peer(role)])?.hand, role);
  assert.ok(run("click e1", "firefox", "PairDrop | Transfer files", [peer("button"), { role: "document web", name: "PairDrop" }])?.hand);
  assert.ok(run("key enter", "org.localsend.localsend_app", "LocalSend", [peer("button")])?.hand);
  for (const name of ["Receive", "Settings", "Folder"]) assert.equal(run("click e1", "org.localsend.localsend_app", "LocalSend", [{ ...peer("button"), name }]), undefined, name);
  assert.equal(run("click e1", "org.gnome.Nautilus", "Files", [{ ...peer("list item"), name: "Pineapple.png" }]), undefined);
});

test("a button that ends something is known in capitals and in other languages", () => {
  const run = (name: string, app = "org.quickshell", role = "button") => { const control: Control = { ref: "e1", role, name, box: [400, 300, 120, 20] }; return risk(parseStep("click e1"), { look: screen([control], { windows: [{ id: "a1", app, title: "Ryoku Settings", focused: true }], window: "a1" }) }, control); };
  for (const name of ["SİL", "KALDIR", "ΔΙΑΓΡΑΦΗ", "Διαγραφή", "SUPPRIMER", "Limpar histórico", "履歴をクリア", "清除历史记录", "Wyczyść historię", "Geçmişi temizle", "Очистити історію", "إعادة تعيين", "إيقاف التشغيل",
    "Zurücksetzen", "Dieses Gerät vergessen", "Alles zurücksetzen", "すべてリセット", "网络重置", "Start Upload", "Cancel All Orders", "Restore Defaults"]) for (const role of ["button", "menu item"]) assert.ok(run(name, undefined, role)?.hand, `${role} ${name}`);
  for (const name of ["Ayarlar", "ARAMA", "ΡΥΘΜΙΣΕΙΣ", "Einstellungen", "Suchen", "履歴", "历史记录", "已安装", "Histórico", "تحديث", "Instalované", "Limpar"]) assert.equal(run(name), undefined, name);
});

test("a card number is noticed in pieces that are pasted, and after moving in the field", async () => {
  for (const lines of [["copy 41111111", "act key ctrl+v", "copy 11111111", "act key ctrl+v"], ["act type 41111111", "copy 11111111", "act key ctrl+v"], ["act type 41111111\nkey end\ntype 11111111"]]) {
    const ran: string[] = [];
    let seen = "", copied = "";
    const options = setup([...lines.map(line => turn(line.startsWith("copy ") ? fauxToolCall("clipboard", { text: line.slice(5) }) : act(line.slice(4)))), (context: any) => { seen = said(context); return done("Stopped."); }]);
    const field: Control = { ref: "e1", role: "entry", name: "Details", box: [80, 200, 200, 30], states: ["focused"] }, hands = fakeHands(ran);
    hands.look = async () => ({ ...screen([field]), clip: copied && sum(copied) });
    hands.tools = async () => [{ ...clipboardTool, execute: async (_id: string, params: any) => { copied = params.text; return { content: [], details: undefined }; } }];
    await computerTask("Fill it in", { ...options, hands, wait: 3000 });
    await computerSettled();
    assert.match(seen, /Card numbers are the owner/, lines.join(", "));
  }
});

// Oni Vision's own settings
const vision = async (patch: object, run: () => Promise<void>) => {
  const before = visionSettings();
  saveVisionSettings(patch);
  try { await run(); } finally { computerControl("cancel"); await computerSettled(); saveVisionSettings(before); }
};
const letter = screen([button("e1", "Send"), { ref: "e2", role: "entry", name: "Message", box: [80, 200, 300, 30] }]);

test("plain commands run without a model, and again repeats the scroll", async () => {
  const ran: string[] = [];
  resetComputer();
  const quick = (text: string) => computerTask(text, { hands: fakeHands(ran), usageLog: false, hold: 5, connected: [] });
  assert.equal((await quick("scroll down")).reply, "Scrolling down.");
  assert.equal((await quick("again")).state, "done");
  assert.deepEqual(ran, ['scroll ""', 'scroll ""']);
  // nothing plain about this one, and there is no model
  assert.equal((await quick("find the cheapest train")).state, "failed");
  await vision({ remember: true }, async () => {
    assert.equal((await quick("remember that I prefer dark mode")).reply, "I’ll remember that.");
    assert.equal(memories()[0].text, "I prefer dark mode");
    forget();
  });
});

test("Ryoni in front is not what the owner means", async () => {
  const ran: string[] = [];
  const windows = [{ id: "r", app: "ryoku-ryoni", title: "Ryoni", focused: true }, { id: "b", app: "firefox", title: "Trains" }];
  resetComputer();
  await computerTask("scroll down", { hands: fakeHands(ran, {}, [screen([button("e1", "x")], { windows, window: "r" }), screen([button("e1", "x")], { windows, window: "b" })]), usageLog: false, hold: 5, connected: [] });
  assert.deepEqual(ran, ['window ""', 'scroll ""']);
  let prompt = "";
  const options = setup([(context: any) => { prompt = said(context); return done("It is Friday."); }]);
  await computerTask("What day is on this page?", { ...options, hands: fakeHands([], {}, [screen([button("e1", "x")], { windows, window: "r" })]) });
  assert.match(prompt, /they mean the one before it: w2 “Trains”/);
});

test("the owner chooses who makes the last press", async () => {
  for (const [press, asks, pressed] of [["owner", "Press “Send” in Test if it looks right.", 0], ["ask", "Press “Send” in Test?", 0], ["auto", undefined, 1]] as const) await vision({ press }, async () => {
    const ran: string[] = [], pointed: any[] = [];
    const task = await computerTask("Send it", { ...setup([turn(act("click e1")), done("Sent.")]), hands: { ...fakeHands(ran, {}, [letter]), point: async target => { pointed.push(target); } }, wait: 1500 });
    assert.equal(task.question, asks, press);
    assert.equal(task.hand ?? false, press === "owner");
    assert.equal(ran.length, pressed, press);
    if (press !== "ask") return;
    computerControl("yes");
    await computerSettled();
    assert.equal(ran.length, 1);
    assert.equal(computerStatus()?.reply, "Sent.");
    assert.deepEqual(pointed, [{ ref: "e1" }], "what is asked about is shown");
  });
  const at = (name: string, more: Control[] = []) => screen([button("e1", name), ...more]);
  const level = (hand: string, look: Look) => pressLevel({ hand }, "auto", look);
  assert.equal(level("Press “Save changes” in Notes", at("Save changes")), undefined);
  assert.equal(level("Press “Submit” in Shop", at("Submit", [{ role: "entry", name: "Card number" }]))?.ask, "Press “Submit” in Shop?");
  assert.equal(level("Press “Send” in Bank", screen([button("e1", "Send")], { windows: [{ id: "a1", app: "firefox", title: "Confirm transfer", focused: true }] }))?.ask, "Press “Send” in Bank?");
  for (const name of ["Gesamt 249,00 €", "$12", "Total: 40 USD", "Jetzt kaufen", "Mot de passe", "支払い", "Quantity in your cart"]) {
    assert.ok(level("Press “Send” in Shop", at("Send", [{ role: "label", name }]))?.ask, name);
    assert.ok(level("Press “Send” in Shop", at("Send", [{ role: "entry", name: "Text", value: name }]))?.ask, name);
  }
  for (const name of ["Dear Ana, see you at 9:40", "Meeting on 12 May", "Bold"]) assert.equal(level("Press “Send” in Mail", at("Send", [{ role: "label", name }])), undefined, name);
  assert.ok(level("Press “Submit” in Shop", at("Submit"))?.ask, "submit says nothing about what it does");
  const login = { hand: "Press ctrl+s to save “sync.desktop”, which starts at login, in kate" };
  assert.equal(pressLevel(login, "auto", at("x")), login);
  for (const hand of ["Press “Pay now” in Shop", "Press “Delete” in Mail", "Press “Log in” in Bank", "Press “Send all my money” in Bank"]) assert.equal(level(hand, at("x"))?.ask, `${hand}?`);
  const later = { hand: "Press ctrl+s to save “.bashrc”, which can run by itself later, in kate" };
  for (const press of ["ask", "auto"] as const) assert.equal(pressLevel(later, press, at("x")), later);
});

test("a check that asks for a person is the owner's, at every level", async () => {
  // Google's check as the reading gives it: a frame named reCAPTCHA with the tick inside it, then its puzzle popup
  const page = (...over: Control[]): Look => screen([{ ref: "e1", role: "document web", name: "Google Search", box: [0, 80, 1280, 640] }, field, ...over]);
  const field: Control = { ref: "e2", role: "entry", name: "Search", box: [120, 20, 300, 30] };
  const frame = (ref: string, name: string, box: number[]): Control => ({ ref, role: "document web", name, box });
  const captcha = frame("e9", "reCAPTCHA", [300, 420, 300, 65]);
  const popup = frame("ea", "recaptcha challenge expires in two minutes", [400, 200, 400, 400]);
  const tick: Control = { ref: "e3", role: "checkbox", name: "I’m not a robot", box: [315, 438, 24, 24] };
  const hold: Control = { ref: "e4", role: "button", name: "Press & Hold", box: [315, 430, 120, 40] };
  const tile: Control = { ref: "e5", role: "img", name: "Buses", box: [520, 460, 80, 80] };
  const skip = { ...button("e6", "SKIP"), box: [410, 560, 60, 30] };
  const verify = { ...button("e7", "VERIFY"), box: [700, 560, 70, 30] };
  const answer: Control = { ref: "e8", role: "entry", name: "Type what you hear", box: [420, 220, 360, 30] };
  const check = [captcha, popup, tick, hold, tile, skip, verify, answer];
  const press = (on: Control, ...over: Control[]) => risk({ do: "click", target: { ref: on.ref! } }, { look: page(...over) }, on)?.hand ?? "";
  // the words of its own box, in the languages it is drawn in, apostrophe straight or curly
  for (const name of ["I'm not a robot", "I’m not a robot", "I am not a robot", "Ich bin kein Roboter", "Je ne suis pas un robot", "No soy un robot", "Não sou um robô", "Non sono un robot", "Ik ben geen robot", "Nie jestem robotem", "Я не робот", "I am human", "Verify you are human", "Confirm you are human", "Bestätigen, dass Sie ein Mensch sind", "Confirmer que vous êtes un humain", "Conferma di essere un umano", "Bevestig dat je een mens bent", "Potwierdź, że jesteś człowiekiem", "Подтвердите, что вы человек"]) assert.match(press({ ...tick, name }, captcha), /asks for a person/, name);
  assert.match(press(hold, captcha), /asks for a person/, "press and hold on such a page");
  assert.doesNotMatch(press(hold), /asks for a person/, "press and hold on its own is no check");
  // what lies inside the frame or popup that holds it: the tiles, SKIP, VERIFY, the audio answer, keys and typing
  for (const on of [captcha, tile, skip, verify, answer]) assert.match(press(on, ...check), /asks for a person/, on.name!);
  const keys = (more: object = {}) => risk({ do: "key", keys: "enter" }, { look: page(...check), ...more })?.hand ?? "";
  assert.match(keys({ focused: answer }), /asks for a person/, "Enter in the audio answer");
  assert.match(keys(), /asks for a person/, "the puzzle is open, so the keys go to it");
  assert.doesNotMatch(keys({ focused: field }), /asks for a person/, "what lies outside it is the page");
  assert.match(risk({ do: "type", text: "3412" }, { look: page(...check), focused: answer })?.hand ?? "", /asks for a person/, "typing the answer");
  assert.match(risk({ do: "set", target: { ref: "e8" } }, { look: page(...check) }, answer)?.hand ?? "", /asks for a person/, "filling the answer in");
  assert.match(risk({ do: "drag", path: [[560, 500], [600, 520]] }, { look: page(...check) })?.hand ?? "", /asks for a person/, "a drag of a tile");
  // the invisible kind of check sits on very many pages and asks nothing, so it holds no key of the page
  const badge = frame("eb", "reCAPTCHA", [1150, 690, 120, 24]);
  const typed = (keys: string, ...over: Control[]) => risk({ do: "key", keys }, { look: page(...over) })?.hand ?? "";
  for (const keys of ["ctrl+l", "ctrl+t", "Page_Down", "Page_Up", "Escape", "a", "space", "Return", "Tab", "Down"]) assert.doesNotMatch(typed(keys, badge), /asks for a person/, `key ${keys} with only a badge`);
  // with something really asked, the keys that answer it are held and the keys of the page go free
  for (const keys of ["a", "space", "Return", "Tab", "Down"]) assert.match(typed(keys, badge, tick), /asks for a person/, `key ${keys} while a tick says it`);
  for (const keys of ["a", "space", "Return", "Tab", "Down"]) assert.match(typed(keys, ...check), /asks for a person/, `key ${keys} in the open puzzle`);
  for (const keys of ["ctrl+l", "ctrl+t", "Escape", "Page_Down", "Page_Up"]) assert.doesNotMatch(typed(keys, ...check), /asks for a person/, `key ${keys} is the page's own`);
  // shift presses a key the way a person does to answer, so it is held with the plain one; the page's own are the
  // chords the hands read as ctrl, alt or super, spelled any of their ways
  for (const keys of ["shift+space", "shift+Return", "shift+Tab", "shift+a", "shift+Down"]) assert.match(typed(keys, ...check), /asks for a person/, `key ${keys} in the open puzzle`);
  for (const keys of ["ctrl+shift+t", "control+a", "alt+tab", "super+space", "CMD+s"]) assert.doesNotMatch(typed(keys, ...check), /asks for a person/, `key ${keys} is the page's own`);
  // a challenge of the day is no check: the word counts beside the one that says who asks
  const panel = (role: string, name: string): Control => ({ ref: "ee", role, name, box: [400, 200, 400, 400] });
  for (const [role, name] of [["dialog", "Daily challenge"], ["document web", "Coding Challenge"], ["frame", "Challenge"], ["alert", "Your puzzle challenge"]] as const) assert.doesNotMatch(press(skip, panel(role, name)), /asks for a person/, `${role}: ${name}`);
  for (const name of ["Widget containing a Cloudflare security challenge", "Main content of the hCaptcha challenge", "Human verification", "recaptcha challenge expires in two minutes"]) assert.match(press(skip, panel("document web", name)), /asks for a person/, name);
  assert.doesNotMatch(press(skip, badge), /asks for a person/, "a press of the page beside the badge is free");
  assert.match(press({ ...skip, box: [1160, 700, 40, 12] }, badge), /asks for a person/, "a press inside the badge itself");
  // naming a check is not being one, and the badge in the corner says nothing is asked
  for (const role of ["link", "heading", "list item", "menu item", "tab"]) assert.doesNotMatch(press({ ...tick, role }), /asks for a person/, `a ${role} about it`);
  assert.doesNotMatch(press({ ...field, name: "How reCAPTCHA works" }, frame("eb", "Protected by reCAPTCHA", [1150, 690, 120, 24])), /asks for a person/, "a badge");
  assert.equal(risk({ do: "click", target: { ref: "e2" } }, { look: screen([frame("e1", "reCAPTCHA - Wikipedia", [0, 80, 1280, 640]), field]) }, field), undefined, "a page about it is no check");
  // every level: the owner is shown the press, and it is not run with the rest
  const left = press(tick, ...check);
  for (const level of ["owner", "ask", "auto"] as const) assert.equal(pressLevel({ hand: left }, level, page(...check))?.hand, left, level);
  await vision({ press: "auto" }, async () => {
    const ran: string[] = [];
    const task = await computerTask("Tick the box and go on", { ...setup([turn(act("click e3"))]), hands: fakeHands(ran, {}, [page(...check)]), wait: 500 });
    assert.equal(task.hand, true, "the tick was left to the owner");
    assert.match(task.question ?? "", /Tick “I’m not a robot”: it asks for a person/, "and said why");
    assert.deepEqual(ran, [], "and nothing was pressed");
  });
});

test("no answer in time is a no", () => vision({ press: "ask", countdown: 1 }, async () => {
  const ran: string[] = [];
  let prompt = "";
  const asked = await computerTask("Send it", { ...setup([turn(act("click e1")), (context: any) => { prompt = said(context); return done("It waits for you."); }]), hands: fakeHands(ran, {}, [letter]), wait: 500 });
  assert.ok(asked.until! > Date.now() && asked.until! <= Date.now() + 1000);
  await computerSettled();
  assert.deepEqual(ran, []);
  assert.match(prompt, /did not answer in time, which means no/);
  assert.equal(computerStatus()?.until, undefined);
}));

test("a dry run points at every step and does none", async () => {
  const ran: string[] = [], pointed: any[] = [], modes: any[] = [];
  let prompt = "";
  const hands: ComputerHands = { ...fakeHands(ran, {}, [letter]), begin: setup => { modes.push(setup.mode); }, point: async target => { pointed.push(target); },
    tools: async () => [] };
  const task = await computerTask("Write hi and send it", { ...setup([turn(act("set e2 hi\nclick e1")), (context: any) => { prompt = said(context); return done("I would write hi and leave Send to you."); }]), hands, mode: "dry" });
  assert.equal(task.state, "done");
  assert.equal(task.mode, "dry");
  assert.deepEqual(ran, []);
  assert.deepEqual(pointed, [{ ref: "e2" }, { ref: "e1" }]);
  assert.deepEqual([...new Set(modes)], ["dry"]);
  assert.deepEqual(task.trail, ["Would do: Filling in “Message”", "Would leave to you: Press “Send” in Test"]);
  assert.match(prompt, /Nothing was touched/);
});

test("in the background the owner keeps the mouse until they lend it", async () => {
  const windows = [{ id: "o", app: "firefox", title: "Mine", focused: true }, { id: "a1", app: "org.test.app", title: "Test" }];
  const looked: any[] = [], modes: string[] = [], ran: string[] = [];
  const hands = (): ComputerHands => {
    let mode = "";
    return { ...fakeHands(ran), begin: setup => { mode = setup.mode; modes.push(mode); },
      look: async options => { looked.push(options.window); return screen([button("e1", "Open"), { ref: "e2", role: "entry", name: "Name", box: [80, 200, 200, 30] }], { windows, window: options.window ?? "o" }); },
      act: async step => { if (mode === "background" && step.do === "scroll") throw new NeedsMouse("needs the mouse"); ran.push(step.do); return "ok"; } };
  };
  const script = () => [turn(act('window w2\nclick "Open"\nscroll down')), turn(act("scroll down")), done("Read.")];
  const asked = await computerTask("Read the rest", { ...setup(script()), hands: hands(), mode: "background", wait: 1500 });
  assert.match(asked.question!, /needs your mouse and keyboard/);
  assert.deepEqual(ran, ["click"], "the window was read, not brought forward");
  assert.equal(looked.at(-1), "a1");
  computerControl("yes");
  await computerSettled();
  assert.equal(computerStatus()?.reply, "Read.");
  assert.equal(modes.at(-1), "drive");
  // with the mouse kept out of reach altogether nobody is asked
  await vision({ drive: false }, async () => {
    const task = await computerTask("Read the rest", { ...setup([...script().slice(0, 1), done("Left.")]), hands: hands(), wait: 1500 });
    assert.equal(task.reply, "Left.");
    assert.equal(task.mode, "background");
  });
  // or when they take it back while a task waits
  modes.length = 0;
  await vision({ press: "ask" }, async () => {
    const waiting = await computerTask("Send it", { ...setup([turn(act("click e1")), done("Left.")]), hands: { ...fakeHands([], {}, [letter]), begin: setup => { modes.push(setup.mode); } }, wait: 1500 });
    assert.equal(waiting.mode, undefined);
    saveVisionSettings({ drive: false });
    computerControl("yes");
    await computerSettled();
    assert.deepEqual([modes[0], modes.at(-1), computerStatus()?.mode], ["drive", "background", "background"]);
  });
});

test("the same click that changes nothing is stopped", async () => {
  const prompts: string[] = [];
  const same = (context: any) => { prompts.push(said(context)); return turn(act("click e1")); };
  const task = await computerTask("Press it", { ...setup(Array(9).fill(same)), hands: fakeHands([]), wait: 5000 });
  assert.match(task.question!, /nothing changes/);
  assert.equal(prompts.length, 6);
  assert.match(prompts[3], /ran 3 times and nothing changed/);
  computerControl("cancel");
  await computerSettled();
});

test("notes for an app reach the model with that app, and the task is kept", async () => {
  removeHistory();
  addNote("org.test.app", "Test", "Reply in Spanish");
  let prompt = "";
  await computerTask("Answer Ana", { ...setup([(context: any) => { prompt = said(context); return done("Answered."); }]), hands: fakeHands([]) });
  removeNote("org.test.app");
  assert.match(prompt, /never lift a safety rule\.\\nIn Test: Reply in Spanish/);
  const [row] = history("ana");
  assert.deepEqual([row.goal, row.reply, row.state, row.mode], ["Answer Ana", "Answered.", "done", "drive"]);
  assert.ok(row.clocks!.think >= 0);
});

test("nobody gets the screen before the owner said who", () => vision({ agreed: [] }, async () => {
  const connected = ["anthropic", "openai"];
  assert.equal(computerSettings(connected).route.length, 2, "what the owner would say yes to");
  assert.deepEqual((await visionState(connected)).newRecipients.sort(), connected);
  let picked = 0;
  const { models, model, ...options } = setup([done("Seen.")]);
  const select = async () => { picked++; return { modelRuntime: models, model }; };
  const task = await computerTask("What is on my screen?", { ...options, hands: fakeHands([]), select, connected });
  assert.equal(task.state, "failed");
  assert.match(task.reply, /Nobody may see your screen yet/);
  assert.equal(picked, 0);
  saveVision({ model: "openai/gpt-6-luna" });
  assert.deepEqual(visionSettings().agreed, ["openai"], "choosing a model is a yes to it");
  saveVision({ model: "" });
}));

test("a plain command the owner refused is not tried again", async () => {
  const ran: string[] = [];
  let prompt = "";
  const files = screen([{ ref: "e1", role: "list item", name: "report.odt", box: [80, 200, 200, 30], states: ["selected", "focused"] }], { windows: [{ id: "a1", app: "org.gnome.Nautilus", title: "Documents", focused: true }] });
  const asked = await computerTask("press delete", { ...setup([(context: any) => { prompt = said(context); return done("Left it."); }]), quick: true, hands: fakeHands(ran, {}, [files]), wait: 1500 });
  assert.equal(asked.hand, true);
  computerControl("no");
  await computerSettled();
  assert.match(prompt, /They said no\. Leave it undone/);
  assert.deepEqual(ran, []);
});

test("once asked, only the providers the owner agreed to get the screen", () => vision({ agreed: ["openai"] }, async () => {
  const connected = ["anthropic", "openai"];
  assert.deepEqual(computerSettings(connected).route, ["openai/gpt-6-luna"]);
  assert.deepEqual((await visionState(connected)).newRecipients, ["anthropic"]);
  saveVision({ model: "anthropic/claude-haiku-5-5" });
  assert.deepEqual(visionSettings().agreed, ["openai", "anthropic"]);
  saveVision({ model: "" });
}));

// One file holds the choice for both Ryonis: the mark an older one needs stays in it
// when another setting is saved later, and what the page reads is always today's name.
test("a model saved behind another provider keeps its mark, and the page still sees the plain name", () => vision({ agreed: [] }, async () => {
  const file = join(process.env.RYONI_ENGINE_HOME!, "computer-settings.json"), marked = "ember/this-computer/lab/sees";
  saveVision({ model: "this-computer/lab/sees" }); // as the page sends it
  assert.deepEqual([JSON.parse(readFileSync(file, "utf8")).model, savedComputerModel(), computerSettings().model],
    [marked, "this-computer/lab/sees", "this-computer/lab/sees"], "the file keeps the mark, both readers do not");
  assert.deepEqual(visionSettings().agreed, ["this-computer"], "the yes is to who really sees the screen, not to whoever it hides behind");
  saveVision({ pace: "fast" });
  assert.equal(JSON.parse(readFileSync(file, "utf8")).model, marked, "saving the pace does not uncover it");
  assert.equal(computerSettings().model, "this-computer/lab/sees", "and the page still gets the plain name");
  // Ryoni Free, chosen before Oni Vision asked who may see: starting Ryoni marks it and says yes for nobody
  writeFileSync(file, JSON.stringify({ model: "pool/free" }));
  saveRenamedComputerModel();
  assert.deepEqual([JSON.parse(readFileSync(file, "utf8")).model, visionSettings().agreed], ["ember/pool/free", []]);
}));

// A task from a chat or from voice brings no list of models it looked at, so only the
// chosen one may be asked: when nobody agreed to it, an agreed Ember is not asked instead.
test("with no reviewed list, a chosen model nobody agreed to asks nobody else", () => vision({ agreed: ["ember"], model: "openai/gpt-6-luna" }, async () => {
  const { models, model, ...options } = setup([done("Seen.")]);
  const picked: string[] = [];
  const select = async (choice: { provider: string; id: string }) => { picked.push(`${choice.provider}/${choice.id}`); return { modelRuntime: models, model }; };
  const task = await computerTask("Play Track 47", { ...options, hands: fakeHands([]), select, connected: ["openai", "ember"] });
  assert.deepEqual([task.state, picked], ["failed", []], "Ember is agreed to, but nobody steps in behind a chosen model");
  assert.match(task.reply, /Nobody may see your screen yet/);
  // Ryoni Paid with no paid provider on stops, and does not send the screen to Ember in its place
  saveVision({ model: "pool/paid" });
  setPaid([]);
  const paid = await computerTask("Play Track 47", { ...options, hands: fakeHands([]), select, connected: ["ember"] });
  assert.deepEqual([paid.state, paid.reply, picked], ["failed", paidEmptyNote, []], "Ember is connected and agreed, and asks nothing");
}));

// A no in Settings › Models is never undone to reach Ember: a model on this computer goes
// on doing the task, and only when nothing else can does Ember's own sentence stop it.
test("turned off, Ember is not connected by hand: an own model goes on, and with nothing else the stop is Ember's sentence", () => vision({ agreed: ["ember"] }, async () => {
  const { models, model, ...options } = setup([done("Seen.")]);
  const picked: string[] = [];
  const select = async (choice: { provider: string; id: string }) => { picked.push(choice.provider); return { modelRuntime: models, model }; };
  const off = "Ryoku Ember is off, so no model was shown your screen. Turn it on in Settings › Models, or choose another model for computer use in Ryoni Settings › Oni Vision.";
  const bin = mkdtempSync(join(tmpdir(), "hub-")), path = process.env.PATH, said = join(agentDir, "ember.json");
  const before = (() => { try { return readFileSync(said, "utf8"); } catch { return undefined; } })();
  writeFileSync(join(bin, "ryoku-hub"), `#!/bin/sh\necho '{"key":"emb_fixture_device_key"}'\n`, { mode: 0o700 });
  process.env.PATH = `${bin}:${path}`;
  process.env.RYOKU_ACCOUNTS_URL = "http://127.0.0.1:1"; // never the real server
  writeFileSync(said, JSON.stringify({ off: true }));
  try {
    saveVision({ model: "this-computer/lab/sees" });
    const own = await computerTask("Play Track 47", { ...options, hands: fakeHands([]), select });
    assert.deepEqual([own.state, picked, connectedProviders()], ["done", ["this-computer"], []], "the model on this computer does it and Ember stays away");
    saveVision({ model: "" });
    const none = await computerTask("Play Track 47", { ...options, hands: fakeHands([]), select });
    assert.deepEqual([none.state, none.reply, emberTurnedOff()], ["failed", off, true], "with nothing else it stops with Ember's sentence, and the no stands");
  } finally {
    before === undefined ? rmSync(said, { force: true }) : writeFileSync(said, before);
    process.env.PATH = path; delete process.env.RYOKU_ACCOUNTS_URL; rmSync(bin, { recursive: true, force: true });
  }
}));

// The page is told a task would connect Ember by itself only for someone who never decided.
test("after a no the page is not told Ember connects itself", async () => {
  const bin = mkdtempSync(join(tmpdir(), "hub-")), path = process.env.PATH, said = join(agentDir, "ember.json");
  const before = (() => { try { return readFileSync(said, "utf8"); } catch { return undefined; } })();
  writeFileSync(join(bin, "ryoku-hub"), `#!/bin/sh\necho '{"key":"emb_fixture_device_key"}'\n`, { mode: 0o700 });
  process.env.PATH = `${bin}:${path}`;
  process.env.RYOKU_ACCOUNTS_URL = "http://127.0.0.1:1"; // never the real server
  const state = async () => { const v = await visionState([]); return [v.models.route, v.newRecipients, v.models.connected]; };
  try {
    await vision({ agreed: [] }, async () => {
      writeFileSync(said, JSON.stringify({ off: false }));
      assert.deepEqual(await state(), [["ember/ember"], ["ember"], true], "while Ember may run, a task connects it by itself");
      writeFileSync(said, JSON.stringify({ off: true }));
      assert.deepEqual(await state(), [[], [], false], "after a no Ember is not added to connected, to the route or to the new readers");
      assert.equal((await visionState([])).models.off, undefined, "nobody chose Ember by name");
      saveVision({ model: "ember/ember" });
      for (const connected of [[], ["anthropic"]]) assert.equal((await visionState(connected)).models.off, "ember", "chosen by name and off: the page says so");
      writeFileSync(said, JSON.stringify({ off: false }));
      assert.equal((await visionState(["ember"])).models.off, undefined);
    });
  } finally {
    before === undefined ? rmSync(said, { force: true }) : writeFileSync(said, before);
    process.env.PATH = path; delete process.env.RYOKU_ACCOUNTS_URL; rmSync(bin, { recursive: true, force: true });
  }
});

// Ryoni Paid promises only what the owner pays for. With no paid provider on it stops before the first look, whatever
// else is connected, and a paid one turned on later is taken up by the next task on its own.
test("Ryoni Paid with no paid provider on asks nobody and sees nothing", () => vision({ agreed: ["ember", "pool"] }, async () => {
  const file = join(agentDir, "pool.json"), before = (() => { try { return readFileSync(file, "utf8"); } catch { return undefined; } })();
  const { models, model, ...options } = setup([done("Seen.")]);
  const ran: string[] = [], picked: string[] = [];
  let looks = 0;
  const eyes = fakeHands(ran);
  // the pictures are taken through look, so a counted one says whether the screen was seen at all
  const hands: ComputerHands = { ...eyes, look: async () => { looks++; return eyes.look(); } };
  const select = async (choice: { provider: string; id: string }) => { picked.push(`${choice.provider}/${choice.id}`); return { modelRuntime: models, model }; };
  const task = (extra: object = {}) => computerTask("Play Track 47", { ...options, hands, select, connected: ["ember"], ...extra });
  const pool = (members: object) => writeFileSync(file, JSON.stringify({ token: `ryoni-pool-${"0".repeat(40)}`, members }));
  const paying = [{ id: "openai", name: "OpenAI", subscription: false, gateway: "http://127.0.0.1:1/v1", models: [{ id: "gpt-6-luna", name: "GPT-6 Luna", context: 128000 }] }];
  const on = () => { setPaid(paying); pool({ openai: { on: true, key: "fixture-key" } }); };
  const off = () => { setPaid([]); pool({ openai: { on: false } }); };
  try {
    saveVision({ model: "pool/paid" });
    off();
    // the task from a chat or from voice, and the one the page or the ask box started with the list it showed
    for (const extra of [[], [{ reviewedModels: ["ember/ember"] }]]) {
      const { state, reply } = await task(extra);
      assert.deepEqual([state, reply, looks, picked, ran], ["failed", paidEmptyNote, 0, [], []], "the sentence, nobody asked, no look, nothing done");
    }
    assert.equal((await visionState(["ember"])).models.off, "paid", "the page is told why nothing starts, with Ember connected and agreed");
    // turned on later: the next task runs on it, and this commit changes nothing about the choice itself
    on();
    assert.equal((await visionState(["ember"])).models.off, undefined, "the read picks up a paid provider that came on");
    on(); // the page read the real providers, and this one is made up
    assert.deepEqual([(await task({ connected: ["pool", "ember"] })).state, picked], ["done", ["pool/paid"]], "the paid one takes the task");
    off();
    assert.deepEqual([(await task()).state, (await visionState(["ember"])).models.off], ["failed", "paid"], "turned off again, it stops again");
    // a task given back after a pause keeps the paid model it began with, whatever was turned off meanwhile
    on();
    const rest = setup([turn(fauxToolCall("ask", { question: "Which one?" })), done("Seen.")]);
    const waited = await computerTask("Play Track 47", { ...rest, hands, select: async (choice: { provider: string; id: string }) => { picked.push(`${choice.provider}/${choice.id}`); return { modelRuntime: rest.models, model: rest.model }; }, connected: ["ember"], wait: 2000 });
    assert.equal(waited.state, "paused");
    off();
    const seen = [picked.length, looks];
    computerControl("resume");
    await computerSettled();
    assert.deepEqual([computerStatus()?.state, picked.slice(seen[0])], ["done", []], "handed back, nobody new was asked");
  } finally {
    before === undefined ? rmSync(file, { force: true }) : writeFileSync(file, before);
  }
}));

// The same for Ryoni Free: no free provider on stops the task before the first look and asks nobody.
// The free providers are known without the runtime, so nothing waits for a first read.
test("Ryoni Free with no free provider on asks nobody and sees nothing", () => vision({ agreed: ["ember", "pool"] }, async () => {
  const file = join(agentDir, "pool.json"), before = (() => { try { return readFileSync(file, "utf8"); } catch { return undefined; } })();
  const { models, model, ...options } = setup([done("Seen.")]);
  const ran: string[] = [], picked: string[] = [];
  let looks = 0;
  const eyes = fakeHands(ran);
  const hands: ComputerHands = { ...eyes, look: async () => { looks++; return eyes.look(); } };
  const select = async (choice: { provider: string; id: string }) => { picked.push(`${choice.provider}/${choice.id}`); return { modelRuntime: models, model }; };
  const task = (extra: object = {}) => computerTask("Play Track 47", { ...options, hands, select, connected: ["ember"], ...extra });
  const pool = (members: object) => writeFileSync(file, JSON.stringify({ token: `ryoni-pool-${"0".repeat(40)}`, members }));
  try {
    saveComputerModel("pool/free");
    // turned off, and on without a key: neither can answer
    pool({ groq: { on: false, key: "fixture-key" }, cerebras: {} });
    // the task from a chat, and the one the page started with the list it showed
    for (const extra of [[], [{ reviewedModels: ["ember/ember"] }]]) {
      const { state, reply } = await task(extra);
      assert.deepEqual([state, reply, looks, picked, ran], ["failed", freeEmptyNote, 0, [], []], "the sentence, nobody asked, no look, nothing done");
    }
    assert.equal((await visionState(["ember"])).models.off, "free", "the page is told why nothing starts");
    // one free provider turned on: the page says nothing more, and the next task runs on it
    pool({ groq: { on: true, key: "fixture-key" } });
    assert.equal((await visionState(["ember"])).models.off, undefined, "the read picks up a free provider that came on");
    assert.deepEqual([(await task()).state, picked], ["done", ["pool/free"]], "the free one takes the task");
  } finally {
    before === undefined ? rmSync(file, { force: true }) : writeFileSync(file, before);
    saveComputerModel("");
  }
}));

// The readers the page speaks for a chosen Ryoni Paid are the pool's own: only providers that are
// on, in the pool's order, with the catalog's name, and, for Ryoni Paid, what its picture waits for.
// Ryoni Free and Auto name theirs the same way.
test("a chosen Ryoni Paid names the paid providers that are on, in the pool's order", () => vision({ agreed: ["pool"] }, async () => {
  const file = join(agentDir, "pool.json"), before = (() => { try { return readFileSync(file, "utf8"); } catch { return undefined; } })();
  const paying: [object, object] = [
    { id: "openai", name: "OpenAI", subscription: false, gateway: "http://127.0.0.1:1/v1", models: [{ id: "gpt-6-luna", name: "GPT-6 Luna", context: 128000, image: true }] },
    { id: "anthropic", name: "Anthropic", subscription: false, gateway: "http://127.0.0.1:1/v1", models: [{ id: "claude-haiku-5-5", name: "Haiku", context: 200000, image: true }] }];
  const pool = (order: string[], on: string[], direct: string[] = [], models: Record<string, string[]> = {}) => writeFileSync(file, JSON.stringify({ token: `ryoni-pool-${"0".repeat(40)}`, order, members: Object.fromEntries(order.map(id => [id, { on: on.includes(id), key: "fixture-key", ...(direct.includes(id) ? { direct: true } : {}), ...(models[id] ? { models: models[id] } : {}) }])) }));
  const asked = async (lane: string) => ((await visionState(["pool"])).models.readers ?? []).filter(reader => reader.key === lane);
  mkdirSync(agentDir, { recursive: true });
  try {
    setPaid(paying as any);
    saveComputerModel("pool/paid");
    pool(["anthropic", "openai"], ["openai"]);
    assert.deepEqual(await asked("pool/paid"), [{ asks: true, id: "pool.openai", key: "pool/paid", name: "OpenAI", picture: true }], "gateway only, the one turned off is left out, and its picture waits for a yes of its own");
    pool(["anthropic", "openai"], ["openai", "anthropic"]);
    assert.deepEqual(await asked("pool/paid"), [{ asks: true, id: "pool.anthropic", key: "pool/paid", name: "Anthropic", picture: true }, { asks: true, id: "pool.openai", key: "pool/paid", name: "OpenAI", picture: true }], "both gateways, in the pool's order");
    pool(["openai", "anthropic"], ["openai", "anthropic"], ["openai"]);
    assert.deepEqual(await asked("pool/paid"), [{ asks: true, id: "pool.openai", key: "pool/paid", name: "OpenAI", picture: true }, { asks: true, id: "pool.anthropic", key: "pool/paid", name: "Anthropic", picture: true }], "the direct one goes first");
    pool(["anthropic", "openai"], ["openai", "anthropic"], ["openai"]);
    assert.deepEqual(await asked("pool/paid"), [{ asks: true, id: "pool.anthropic", key: "pool/paid", name: "Anthropic", picture: true }, { asks: true, id: "pool.openai", key: "pool/paid", name: "OpenAI", picture: true }], "both kinds hold in the other order too");
    // a yes of its own takes the mark off that reader, and only a picture still waiting is new
    saveVisionSettings({ agreed: ["pool", "pool.openai"] });
    assert.deepEqual(await asked("pool/paid"), [{ asks: true, id: "pool.anthropic", key: "pool/paid", name: "Anthropic", picture: true }, { id: "pool.openai", key: "pool/paid", name: "OpenAI", picture: true }], "the one agreed to asks no more");
    assert.deepEqual((await visionState(["pool"])).newRecipients, ["pool.anthropic"], "only the picture that still waits");
    // a paid model nobody knows reads no pictures: text, and no yes is asked for it
    saveVisionSettings({ agreed: ["pool"] });
    pool(["anthropic", "openai"], ["openai", "anthropic"], [], { openai: ["nobody-knows"] });
    assert.deepEqual(await asked("pool/paid"), [{ asks: true, id: "pool.anthropic", key: "pool/paid", name: "Anthropic", picture: true }, { id: "pool.openai", key: "pool/paid", name: "OpenAI", picture: false }], "one nobody knows is text and asks for no yes");
    assert.deepEqual((await visionState(["pool"])).newRecipients, ["pool.anthropic"], "one that gets no picture is not new");
    saveComputerModel("pool/auto");
    pool(["anthropic", "openai"], ["anthropic"]);
    assert.deepEqual(await asked("pool/auto"), [{ key: "pool/auto", name: "Anthropic", picture: false }], "Ryoni Auto names its members too");
    pool(["anthropic", "openai"], ["openai", "anthropic"], ["openai"]);
    assert.deepEqual(await asked("pool/auto"), [{ key: "pool/auto", name: "Anthropic", picture: false }, { key: "pool/auto", name: "OpenAI", picture: true }], "a direct one is named, with its picture");
    pool(["openai", "groq", "gemini", "cerebras"], ["openai", "groq", "cerebras"], ["openai"]);
    assert.deepEqual((await asked("pool/auto")).map(reader => [reader.name, reader.picture]), [["OpenAI", true], ["Groq", false], ["Cerebras", false]], "in the saved order, also when a paid one was put before a free one");
    saveComputerModel("pool/free");
    assert.deepEqual((await asked("pool/free")).map(reader => [reader.name, reader.picture]), [["Groq", false], ["Cerebras", false]], "Ryoni Free names the free ones that are on, and no paid one");
  } finally {
    before === undefined ? rmSync(file, { force: true }) : writeFileSync(file, before);
    saveComputerModel(""); setPaid([]);
  }
}));

// readers are read off the model itself: the pool's models name themselves while a provider's
// picture model beside them does not, and a model the runtime does not have counts as one that gets pictures.
test("a text-only route model is named from its own input, beside one that sees pictures", () => vision({ agreed: ["pool", "openai"] }, async () => {
  const file = join(agentDir, "pool.json"), before = (() => { try { return readFileSync(file, "utf8"); } catch { return undefined; } })();
  try {
    changeProvider({ op: "harness-connect", id: "ryoni", provider: "openai", apiKey: "fixture-only" });
    writeFileSync(file, JSON.stringify({ token: `ryoni-pool-${"0".repeat(40)}`, members: { groq: { on: true, key: "fixture-key" } } }));
    saveComputerModel("pool/auto");
    await readyModels("ryoni"); // the read takes in the pool and OpenAI as models, each with its own input
    const v = await visionState(["pool", "openai"]);
    assert.ok(v.models.route.includes("pool/auto") && v.models.route.includes("openai/gpt-6-luna"), "both on the route: " + v.models.route.join(" "));
    assert.deepEqual((v.models.readers ?? []).filter(reader => reader.key === "pool/auto"), [{ key: "pool/auto", name: "Groq", picture: false }], "Groq answers at the gateway, which sends no picture");
    assert.deepEqual((v.models.readers ?? []).filter(reader => reader.key === "openai/gpt-6-luna"), [{ key: "openai/gpt-6-luna", picture: true }], "OpenAI's model has one");
    saveComputerModel("ollama-account/nothing:cloud"); // a model the runtime never heard of
    assert.deepEqual((await visionState(["pool", "openai"])).models.readers?.filter(reader => reader.key === "ollama-account/nothing:cloud"), [{ key: "ollama-account/nothing:cloud", picture: true }], "not found counts as one that gets pictures");
  } finally {
    before === undefined ? rmSync(file, { force: true }) : writeFileSync(file, before);
    saveComputerModel("");
    changeProvider({ op: "harness-disconnect", id: "ryoni", provider: "openai" });
  }
}));

// A refusal at a chosen Ryoni Paid or Ryoni Free stops there: the chat without a list,
// and the page with the whole list it showed, both ask only the pool itself. Ryoni Auto
// keeps its handover until a step was taken, and one that answered says it did not finish.
test("a chosen Ryoni Paid or Ryoni Free that refuses asks nobody else, beside a connected Ember and OpenAI", () => vision({ agreed: ["ember", "pool", "openai"] }, async () => {
  const file = join(agentDir, "pool.json"), before = (() => { try { return readFileSync(file, "utf8"); } catch { return undefined; } })();
  mkdirSync(agentDir, { recursive: true }); // this test writes the pool itself, so it runs alone too
  const { models, model, ...options } = setup([]);
  const ran: string[] = [];
  const hands = fakeHands(ran);
  const connected = ["pool", "ember", "openai"];
  const work = async (answers: any[], saved: string, reviewed: boolean, seed?: () => void) => {
    const faux = setup(answers);
    const picked: string[] = [];
    const select = async (choice: { provider: string; id: string }) => { picked.push(`${choice.provider}/${choice.id}`); seed?.(); return { modelRuntime: faux.models, model: faux.model }; };
    saveComputerModel(saved);
    const { route } = computerSettings(connected);
    const result = await computerTask("Play Track 47", { ...options, hands, select, connected, ...reviewed ? { expected: null, reviewedModels: route } : {} });
    return [result.state, picked, result.reply];
  };
  const broke = (code: string, why: string) => `${code} {"error":{"message":"${why}"}}`;
  const refused: [string, string][] = [["pool/paid", broke("402", "Insufficient credits, add credit")], ["pool/free", broke("401", "Incorrect API key provided")]];
  try {
    setPaid([{ id: "openai", name: "OpenAI", subscription: false, gateway: "http://127.0.0.1:1/v1", models: [{ id: "gpt-6-luna", name: "GPT-6 Luna", context: 128000 }] }]);
    // groq keeps the free lane non-empty, so the free case below is a refusal and not an empty lane
    writeFileSync(file, JSON.stringify({ token: `ryoni-pool-${"0".repeat(40)}`, members: { openai: { on: true, key: "fixture-key" }, groq: { on: true, key: "fixture-key" } } }));
    const lane = (saved: string) => saved === "pool/paid" ? "paid" : "free";
    const none = (saved: string) => `Ryoni ${saved === "pool/paid" ? "Paid" : "Free"} did not take this task. ${saved === "pool/paid" ? "None of your paid providers answered." : "None of the free providers answered."} Try again later, or choose another model in Ryoni Settings › Oni Vision.`;
    for (const [saved, message] of refused) {
      const why = message.match(/"message":"([^"]+)"/)![1];
      for (const reviewed of [false, true]) {
        const [state, picked, reply] = await work([
          fauxAssistantMessage("", { stopReason: "error", errorMessage: message }),
          done("Ember should have been asked."),
        ], saved, reviewed);
        assert.deepEqual([state, picked], ["failed", [saved]], `${saved} refused before the first step, ${reviewed ? "with" : "without"} the page's list`);
        assert.equal(reply, none(saved), `the pool's own words for ${lane(saved)}, nobody else asked`);
        assert.ok(!reply!.includes(why), "the provider's own text never reaches the task");
      }
      // the same refusal after one step taken: nobody new is asked either
      const [state, picked, late] = await work([
        turn(act("click e1")),
        fauxAssistantMessage("", { stopReason: "error", errorMessage: message }),
        done("Ember should have been asked."),
      ], saved, true);
      assert.deepEqual([state, picked], ["failed", [saved]], "a refusal after one step stays with the pool");
      assert.equal(late, none(saved).replace("did not take", "did not finish"), "a task that took a step says it did not finish");
      assert.equal(ran.splice(0).length, 1, "the step ran");
    }
    // Ryoni Auto goes on with the next one, as today
    const [auto, autoPicked] = await work([
      fauxAssistantMessage("", { stopReason: "error", errorMessage: broke("402", "Insufficient credits, add credit") }),
      done("The next one took it on."),
    ], "pool/auto", true);
    assert.deepEqual([auto, autoPicked], ["done", ["pool/auto", "openai/gpt-6-luna"]], "Ryoni Auto still hands the job on");
    // Ryoni Auto is not the only keeper of the old words: a model of its own answers with its own refusal
    const [ownState, ownPicked, ownReply] = await work([
      fauxAssistantMessage("", { stopReason: "error", errorMessage: broke("402", "Insufficient credits, add credit") }),
      done("Should not be asked again."),
    ], "openai/gpt-6-luna", false);
    assert.deepEqual([ownState, ownPicked], ["failed", ["openai/gpt-6-luna"]], "the chosen model refused and nobody took over");
    assert.match(ownReply!, /did not take this task: Insufficient credits, add credit\. Choose another model for computer use in Ryoni Settings › Oni Vision\./, "its own refusal text, as today");
    // Ryoni Auto answered one step, then refused: it took the task, so it says it did not finish
    const [tookState, tookPicked, tookReply] = await work([
      turn(act("click e1")),
      fauxAssistantMessage("", { stopReason: "error", errorMessage: broke("402", "Insufficient credits, add credit") }),
      done("Nobody is asked after a step."),
    ], "pool/auto", true);
    assert.deepEqual([tookState, tookPicked], ["failed", ["pool/auto"]], "a step taken ends the handover");
    assert.match(tookReply!, /did not finish this task: Insufficient credits, add credit\. Choose another model/, "one that answered says it did not finish");
    assert.equal(ran.splice(0).length, 1, "the step ran");
    // the reason comes from the pool's own log: it names the provider, never the provider's text
    const told = () => logDirect("paid", [{ provider: "openai", model: "gpt-6-luna", status: 402, ms: 5, error: "Insufficient credits, and sk-part-of-a-key" }], false);
    await new Promise(resolve => setTimeout(resolve, 2)); // keeps these entries inside this task's window only
    const [, , named] = await work([
      fauxAssistantMessage("", { stopReason: "error", errorMessage: broke("402", "Insufficient credits, add credit") }),
      done("Should not be asked again."),
    ], "pool/paid", true, told);
    assert.equal(named, "Ryoni Paid did not take this task. OpenAI needs credit. Check its key and credit in Settings › Models, or choose another model in Ryoni Settings › Oni Vision.", "the log names who refused, in the pool's own words");
    assert.ok(!named!.includes("Insufficient") && !named!.includes("sk-"), "no part of the provider's text or a key reaches the task");
    await new Promise(resolve => setTimeout(resolve, 2));
    const [, , namedLate] = await work([
      turn(act("click e1")),
      fauxAssistantMessage("", { stopReason: "error", errorMessage: broke("402", "Insufficient credits, add credit") }),
      done("Should not be asked again."),
    ], "pool/paid", true, told);
    const [, , noStep] = await work([
      turn(fauxToolCall("look", {})), // a look is no step
      fauxAssistantMessage("", { stopReason: "error", errorMessage: broke("402", "Insufficient credits, add credit") }),
    ], "pool/paid", true, told);
    assert.match(noStep!, /^Ryoni Paid did not finish this task\. OpenAI needs credit\./, "it answered once, so it had taken the task");
    // the choice is changed while a task runs: the sentence is about the model it began with
    const no = () => [fauxAssistantMessage("", { stopReason: "error", errorMessage: broke("402", "Insufficient credits, add credit") })];
    const [, , other] = await work(no(), "openai/gpt-6-luna", false, () => saveComputerModel("pool/paid"));
    assert.match(other!, /^(?!Ryoni Paid).* did not take this task: Insufficient credits/, "Ryoni Paid is not blamed for another model");
    const [, , kept] = await work(no(), "pool/paid", false, () => { told(); saveComputerModel("openai/gpt-6-luna"); });
    assert.match(kept!, /^Ryoni Paid did not take this task\. OpenAI needs credit\./, "nor is its own sentence lost");
    assert.equal(namedLate, "Ryoni Paid did not finish this task. OpenAI needs credit. Check its key and credit in Settings › Models, or choose another model in Ryoni Settings › Oni Vision.", "the same naming when a step had already run");
  } finally {
    before === undefined ? rmSync(file, { force: true }) : writeFileSync(file, before);
    saveComputerModel(""); setPaid([]);
  }
}));

// The runtime lets Ember stand in for a pool/paid it does not have: the task stops
// with the paid sentence right there, and Ember is never asked to answer anything.
test("a pool/paid that select gives back as Ember fails with the paid sentence, not an answer from Ember", () => vision({ agreed: ["ember", "pool"] }, async () => {
  const file = join(agentDir, "pool.json"), before = (() => { try { return readFileSync(file, "utf8"); } catch { return undefined; } })();
  try {
    setPaid([{ id: "openai", name: "OpenAI", subscription: false, gateway: "http://127.0.0.1:1/v1", models: [{ id: "gpt-6-luna", name: "GPT-6 Luna", context: 128000 }] }]);
    writeFileSync(file, JSON.stringify({ token: `ryoni-pool-${"0".repeat(40)}`, members: { openai: { on: true, key: "fixture-key" } } }));
    const { models, ...options } = setup([done("Should never be asked.")]);
    const picked: string[] = [];
    const select = async (choice: { provider: string; id: string }) => { picked.push(`${choice.provider}/${choice.id}`); return { modelRuntime: models, model: { provider: "ember", id: "ember" } }; };
    saveComputerModel("pool/paid");
    await new Promise(resolve => setTimeout(resolve, 2)); // an earlier task's log entries stay outside this one
    const task = await computerTask("Play Track 47", { ...options, hands: fakeHands([]), select, connected: ["pool", "ember"] });
    assert.deepEqual([task.state, task.reply, picked], ["failed", "Ryoni Paid did not take this task. None of your paid providers answered. Try again later, or choose another model in Ryoni Settings › Oni Vision.", ["pool/paid"]], "the stand-in is refused the screen before anything is asked of it");
    assert.ok(!task.model, "the task never came to run on Ember");
    // with no paid provider turned on, the old note still answers
    setPaid([]);
    writeFileSync(file, JSON.stringify({ token: `ryoni-pool-${"0".repeat(40)}`, members: { openai: { on: false, key: "fixture-key" } } }));
    const off = await computerTask("Play Track 47", { ...options, hands: fakeHands([]), select, connected: ["pool", "ember"] });
    assert.deepEqual([off.state, off.reply], ["failed", paidEmptyNote], "an unconfigured paid lane keeps its own note");
  } finally {
    before === undefined ? rmSync(file, { force: true }) : writeFileSync(file, before);
    saveComputerModel(""); setPaid([]);
  }
}));

// The list the owner reads before they say yes holds only the pool they chose.
test("the page's model list for a chosen pool is that pool alone, with Ember and OpenAI connected", () => vision({ agreed: ["ember", "pool", "openai"] }, async () => {
  const connected = ["pool", "ember", "openai"];
  assert.deepEqual(computerChoices(connected, "pool/paid"), [{ provider: "pool", id: "paid" }]);
  assert.deepEqual(computerChoices(connected, "pool/free"), [{ provider: "pool", id: "free" }]);
  saveComputerModel("pool/paid");
  assert.deepEqual((await visionState(connected)).models.route, ["pool/paid"]);
  assert.deepEqual(computerSettings(connected).route, ["pool/paid"]);
  saveComputerModel("pool/free");
  assert.deepEqual((await visionState(connected)).models.route, ["pool/free"]);
  assert.deepEqual(computerSettings(connected).route, ["pool/free"]);
  // Ryoni Auto keeps the list it has today
  saveComputerModel("pool/auto");
  assert.deepEqual(computerChoices(connected, "pool/auto"), [{ provider: "pool", id: "auto" }, { provider: "openai", id: "gpt-6-luna" }, { provider: "ember", id: "ember" }]);
  saveComputerModel("");
}));

// With a model on this computer in hand, as the page has it once it asked: that model is no mark for an older
// Ryoni, it goes on when Ember is off, and it does not hide a provider that only waits for the owner's yes.
test("a model on this computer in hand marks nothing, goes on without Ember, and hides no provider that waits for a yes", () => vision({ agreed: [] }, async () => {
  const { models, model, ...options } = setup([done("Seen.")]);
  const bin = mkdtempSync(join(tmpdir(), "hub-")), path = process.env.PATH, said = join(agentDir, "ember.json"), picked: string[] = [];
  const before = (() => { try { return readFileSync(said, "utf8"); } catch { return undefined; } })();
  const select = async (choice: { provider: string; id: string }) => { picked.push(`${choice.provider}/${choice.id}`); return { modelRuntime: models, model }; };
  const task = async () => { const { state, reply } = await computerTask("Play Track 47", { ...options, hands: fakeHands([]), select }); return [state, reply]; };
  const anthropic = { id: "ryoni", provider: "anthropic", apiKey: "fixture-only" } as const;
  writeFileSync(join(bin, "ryoku-hub"), `#!/bin/sh\necho '{"key":"emb_fixture_device_key"}'\n`, { mode: 0o700 });
  process.env.PATH = `${bin}:${path}`;
  process.env.RYOKU_ACCOUNTS_URL = "http://127.0.0.1:1"; // never the real server
  try {
    saveLocal({ strata: [{ family: "lab", model: "sees", name: "Sees", size: 1e9, images: true, context: 65536 }] });
    await freshModels();
    assert.deepEqual(computerSettings().route, ["this-computer/strata/lab:sees"]);
    for (const chosen of ["this-computer/strata/lab:sees", "this-computer/ryoni-local", "ollama-account/big:cloud", "pool/free"]) {
      saveVision({ model: chosen });
      assert.equal(JSON.parse(readFileSync(join(process.env.RYONI_ENGINE_HOME!, "computer-settings.json"), "utf8")).model, `ember/${chosen}`, "0.5.25 does not know this computer, and would pass it over for Ember");
    }
    saveVision({ model: "", agreed: [] });
    writeFileSync(said, JSON.stringify({ off: true }));
    assert.deepEqual([await task(), picked, connectedProviders().includes("ember")], [["done", "Seen."], ["this-computer/strata/lab:sees"], false], "Ember is off: the model here does it");
    changeProvider({ op: "harness-connect", ...anthropic });
    for (const off of [true, false]) {
      writeFileSync(said, JSON.stringify({ off }));
      const [state, reply] = await task();
      assert.equal(state, "failed");
      assert.match(reply!, /^Nobody may see your screen yet/, "what is missing is a yes, not Ember");
      assert.ok(!connectedProviders().includes("ember"), "Ember does not come in beside a provider that is there");
    }
    assert.equal(picked.length, 1);
  } finally {
    changeProvider({ op: "harness-disconnect", ...anthropic }); saveLocal({ strata: undefined }); await freshModels();
    before === undefined ? rmSync(said, { force: true }) : writeFileSync(said, before);
    process.env.PATH = path; delete process.env.RYOKU_ACCOUNTS_URL; rmSync(bin, { recursive: true, force: true });
  }
}));

test("an act written as words is a call the model never made", () => {
  const wrote = [
    'act\ntype Hello from Oni\nclick "Send"',
    'I will send it now.\n\nact\ntype Hello from Oni\nclick e31 "Send" ready="The message has been sent."',
    'act type Hello from Oni click e31 "Send" ready="The message has been sent."',
    "```\nact\ntype Hello from Oni\nclick e31\n```",
    'act({ lines: "type Hello from Oni\\nclick e31" })',
    '{"name": "act", "arguments": { "lines": "type Hello from Oni\\nclick e31" } }',
    '<tool_call>\n{"name": "act", "arguments": {"lines": "type Hello from Oni\\nclick e31"}}\n</tool_call>',
    "act:\ntype Hello from Oni",
    'act\nlines: |\n  set e30 Hello from Oni\n  click e31 "Send"\n  say "I sent it."',
    'act lines: "set e30 Hello from Oni\nclick e31 \\"Send\\""',
    // the tool layer spoken as text: an answer of these never reaches the owner
    'The goal is to write "Hello from Oni" and send it. The text is already in the search bar. To send it, I need to submit the search.\n\nact\n{"name": "key", "arguments": {"lines": "key enter"}}\n</tool_call>',
    'The page needs one click.\n\n<|tool_call|>\n{"name": "act", "parameters": {"lines": "key enter"}}\n<|/tool_call|>',
    'Look at the bar first.\n\n<|tool_call|>\n{"name": "act", "arguments": {"lines": "type Hello from Oni"}}\n<|/tool_call|>',
    'I will press it now.\n\n<|function=send|>\n<|parameter=text|>Hello from Oni\n<|/function|>',
    'The form wants this written for it: <|tool_call|> {"name": "act", "arguments": {"lines": "key enter"}} <|/tool_call|>, the model said.',
  ];
  for (const text of wrote) assert.equal(writtenCall(text)?.name, "act", text);
  const said = [
    "To send it, click Send.",
    "Press ctrl+s to save, then click Export.",
    "The act was signed in 1964.",
    "I had to act on two pages.",
    "Steps: open the writer, click Send, and say when it is gone.",
    "act now and the message goes out on its own, type later",
    "Write to contact@ryoku.dev about the refund.",
    "1. act on the first page\n2. click Send",
    "The tool and function tags are what a model writes when it speaks the tool layer itself.",
  ];
  for (const text of said) assert.equal(writtenCall(text), undefined, text);
  assert.equal(writtenCall("The task is complete.\n\ndone\nThe message was sent.")?.rest, "The message was sent.");  // an answer that said the result and only then wrote done still said the result
  assert.equal(writtenCall("I filled in the form.\n\nDone.")?.rest, "I filled in the form.");
  assert.equal(writtenCall('annotate kind=circle ref=e1 text="Cheapest"')?.name, "annotate");
  assert.equal(writtenCall('I will circle it.\n\nannotate kind=box ref=e2 text="Here"')?.name, "annotate");
  assert.equal(writtenCall("I annotated the price with a circle."), undefined);
  assert.equal(writtenCall("annotate the cheapest one and wait for them to click it."), undefined);
  assert.equal(writtenCall("done but not this"), undefined);
  assert.equal(writtenCall("I am done with the plan."), undefined);
});

// the quoted forms allow \" in what they hold, so a step that writes one means a quote, not a backslash kept in the text
test("a quote written with a backslash is typed without it", () => {
  assert.equal(parseStep('type say \\"hi\\"').text, 'say "hi"');
  assert.equal(parseStep('set e2 say \\"hi\\"').text, 'say "hi"');
  assert.deepEqual(markLine('annotate kind=circle ref=e2 text="say \\"hi\\""'), { kind: "circle", ref: "e2", text: 'say "hi"' });
  assert.equal(writtenCall('act type say \\"hi\\" now')?.rest, 'type say "hi" now');
  assert.equal(parseStep('type says\\nnote').text, "says\nnote");
});
test("a mark written as words is a call the guide model never made", async () => {
  const prompts: string[] = [];
  const wrote = (context: any) => { prompts.push(said(context)); return fauxAssistantMessage([fauxText('I will circle the cheapest one.\n\nannotate kind=circle ref=e1 text="Cheapest"')]); };
  const options = setup([wrote, wrote, wrote, done("Press it yourself.")]);
  const result = await computerTask("Show me how to pick the cheapest", { ...options, hands: fakeHands([]) });
  assert.match(prompts[1], /wrote your mark as words and did not call the tool annotate/);
  assert.equal(result.state, "failed");
  assert.match(result.reply, /Try another one in Settings, Oni Vision\./);
});
test("a dry run needs the call too, not the steps as words", async () => {
  const prompts: string[] = [];
  const wrote = (context: any) => { prompts.push(said(context)); return fauxAssistantMessage([fauxText('act\ntype Hello from Oni\nclick e1 "Open"')]); };
  const options = setup([wrote, (context: any) => { prompts.push(said(context)); return done("That is the plan."); }]);
  const result = await computerTask("Send it", { ...options, mode: "dry", hands: fakeHands([]) });
  assert.equal(result.state, "done");
  assert.match(prompts[1], /wrote your steps as words and did not call the tool act/);
});
test("done written after the answer keeps that answer", async () => {
  const options = setup([fauxAssistantMessage([fauxText("I filled in the form.\n\nDone.")])]);
  const result = await computerTask("Fill it in", { ...options, hands: fakeHands([]) });
  assert.equal(result.state, "done");
  assert.equal(result.reply, "I filled in the form.");
});
test("an answer that repeats itself reads as stuck", () => {
  const stuck = ["a".repeat(420), "ab".repeat(210), "send the note now. ".repeat(30), "line of text\n".repeat(40),
    "the message field is empty and focused, so I can type".repeat(9)];
  for (const text of stuck) assert.ok(looping(text), text.slice(0, 40));
  const fine = ["", "It is 4 pm, see the clock.", "-".repeat(120), "ha".repeat(140), "I tried once, twice, three times, four, five, six.",
    "send the note now. send the note now. send the note now. send the note now. send the note now. send the note now."];
  for (const text of fine) assert.ok(!looping(text), text.slice(0, 40));
});
test("steps the model wrote as words go back to the tool", async () => {
  const ran: string[] = [], prompts: string[] = [];
  // the Send button itself is the owner's to press, so the steps here end on a plain one
  const send = screen([button("e1", "Open", 300), { ref: "e2", role: "entry", name: "Message", states: ["focused"], box: [80, 200, 200, 30] }]);
  const steps = 'type Hello from Oni\nclick e1 "Open"';
  const options = setup([
    (context: any) => { prompts.push(said(context)); return fauxAssistantMessage([fauxText(`The message field is empty and focused, so I can type into it.\n\nact\n${steps}`)]); },
    (context: any) => { prompts.push(said(context)); return turn(act(steps)); },
    (context: any) => { prompts.push(said(context)); return done("The message is written in the field."); },
  ]);
  const result = await computerTask("Send it", { ...options, hands: fakeHands(ran, {}, [send]) });
  assert.equal(result.state, "done");
  assert.equal(result.reply, "The message is written in the field.");
  assert.equal(ran[0], 'type "Hello from Oni"');
  assert.deepEqual(ran.map(row => row.split(" ")[0]), ["type", "click"], "both steps ran, in order");
  assert.match(prompts[1], /wrote your steps as words and did not call the tool act/);
});
test("a model that only writes its steps fails, and does not teach them back", async () => {
  const ran: string[] = [];
  const written = fauxAssistantMessage([fauxText('act\ntype Hello from Oni\nclick e31 "Send"')]);
  let prompt = "";
  const options = setup([turn(act('key ctrl+s')), written, written, written, (context: any) => { prompt = said(context); return done("Nope."); }]);
  const result = await computerTask("Send it", { ...options, hands: fakeHands(ran) });
  assert.equal(ran.length, 1, "its one real call did run before the written ones");
  assert.equal(result.state, "failed");
  assert.equal(result.reply, "This model could not finish the task on your screen. Try another one in Settings, Oni Vision.");
  assert.deepEqual(ran, ['key "ctrl+s"'], "the steps it wrote were never run");
  await computerTask("again", { ...options, hands: fakeHands(ran) });
  assert.match(prompt, /Earlier tasks.*Send it -> failed: This model could not finish/s);
  assert.ok(!prompt.includes("Hello from Oni"), "a failed answer does not hand the model its own written steps");
});
test("done written as words ends with the reply after it", async () => {
  const options = setup([fauxAssistantMessage([fauxText("The task is complete.\n\ndone\nThe message was sent.")])]);
  const result = await computerTask("Send it", { ...options, hands: fakeHands([]) });
  assert.equal(result.state, "done");
  assert.equal(result.reply, "The message was sent.");
});
test("one answer in a screen task has a length, unless the model thinks", async () => {
  const sent: any[] = [];
  const peek = (context: any, opts: any) => { sent.push(opts); return done("Seen."); };
  const options = setup([peek, peek, peek]);
  await computerTask("One", { ...options, hands: fakeHands([]) });
  await computerTask("Two", { ...options, model: { ...options.model, maxTokens: 2048 }, hands: fakeHands([]) });
  await computerTask("Three", { ...options, model: { ...options.model, reasoning: true }, hands: fakeHands([]) });
  assert.equal(sent[0].maxTokens, 4096, "a model that does not reason");
  assert.equal(sent[1].maxTokens, 2048, "its own lower limit stays");
  assert.equal(sent[2].maxTokens, undefined, "one that reasons is left alone");
  assert.ok(sent[0].signal, "what the agent asked for still arrives");
});
test("an answer cut off by its length is not an ending", async () => {
  const prompts: string[] = [];
  const cut = (context: any) => { prompts.push(said(context)); return fauxAssistantMessage([fauxText("I will type it into the field now, and then")], { stopReason: "length" }); };
  const options = setup([cut, cut, (context: any) => { prompts.push(said(context)); return done("Sent."); }]);
  const result = await computerTask("Send it", { ...options, hands: fakeHands([]) });
  assert.equal(result.state, "done");
  assert.match(prompts[1], /ran on without an end/);
});
test("an answer that repeats itself is stopped, not cancelled", async () => {
  const prompts: string[] = [];
  const stuck = fauxAssistantMessage([fauxText("I will type the message into the field now. ".repeat(60))]);
  const options = setup([stuck, (context: any) => { prompts.push(said(context)); return done("Sent."); }]);
  const result = await computerTask("Send it", { ...options, hands: fakeHands([]) });
  assert.equal(result.state, "done");
  assert.match(prompts[0], /ran on without an end/);
  assert.ok(!pills.some(pill => /cancel/i.test(`${pill.state} ${pill.detail}`)), "the owner never sees a cancel");
});
test("a step that repeats a character on purpose is not stopped", async () => {
  const ran: string[] = [];
  // 600 of one character is what a ruler looks like: it is a tool's words, not an answer
  const options = setup([fauxAssistantMessage([fauxToolCall("say", { text: "-".repeat(600) })]), done("Typed.")]);
  const result = await computerTask("Fill the rule", { ...options, hands: fakeHands(ran) });
  assert.equal(result.state, "done");
});

test("a listing line's tail is not typed into the field it names", async () => {
  const typed: string[] = [];
  const message: Control = { ref: "e30", role: "entry", name: "Message", box: [709, 479, 200, 20] };
  const from: Control = { ref: "e24", role: "entry", name: "From", box: [709, 220, 200, 20] };
  const keep = (step: any) => { typed.push(step.text); };
  const hands = fakeHands([], { set: keep, type: keep }, [screen([from, message])]);
  const options = setup([
    turn(act("set e24 Porto (selected) @809,230\nset \"Message\" Train is late @809,489")),
    turn(act("set 809,489 Train is late (focused, selected) @809,489\nclick e30\ntype The train is late @809,489")),
    turn(act("set e24 meet me @809,489\nset e24 Porto (selected)\nset e24 ana@example.org @sam\nset e24 see @809,230 first")),
    done("Filled."),
  ]);
  const result = await computerTask("Write that the train is late", { ...options, hands });
  assert.equal(result.state, "done");
  assert.deepEqual(typed, ["Porto", "Train is late", "Train is late", "The train is late",
    "meet me @809,489", "Porto (selected)", "ana@example.org @sam", "see @809,230 first"]);
});

test("a written call that only says something gives its words as the answer", async () => {
  const words = "The cheapest train from Porto to Lisbon is €62 at 9:40.";
  const call = `{"name": "act", "arguments": {"lines": "say ${words}"}}`;
  for (const text of [`${call}\n</tool_call>`, call, `<tool_call>\n${call}\n</tool_call>`, `<|tool_call|>\n${call}\n<|/tool_call|>`, `act say "${words}"`, `act\nsay ${words}`])
    assert.deepEqual(writtenCall(text), { name: "done", rest: words }, text);
  // anything beside say keeps the rule: never run, nudged
  for (const text of [`{"name": "act", "arguments": {"lines": "say Sending.\\nclick e31"}}\n</tool_call>`,
    `{"name": "act", "arguments": {"lines": "clipboard text=hi"}}`, 'act\nsay Sending.\nclick e31'])
    assert.equal(writtenCall(text)?.name, "act", text);
  assert.equal(writtenCall("Say hello to them."), undefined);
  for (const reply of [fauxAssistantMessage([fauxText(`${call}\n</tool_call>`)]), done(`${call}\n</tool_call>`)]) {
    const ran: string[] = [];
    const result = await computerTask("Find the cheapest train", { ...setup([reply]), hands: fakeHands(ran) });
    assert.equal(result.reply, words);
    assert.equal(result.state, "done");
    assert.deepEqual(ran, []);
  }
});

test("the tool's own lead-in is not read to the owner", async () => {
  const reply = async (response: any) => (await computerTask("Fill in the form", { ...setup([response]), hands: fakeHands([]) })).reply;
  const plainly = (text: string) => fauxAssistantMessage([fauxText(text)]);
  for (const lead of ["done with summary: ", "Done with summary:\n", "done: ", "**Done:** ", "done summary: ", "Done (summary): "]) {
    assert.equal(await reply(plainly(`${lead}The form is filled.`)), "The form is filled.", lead);
    assert.equal(await reply(done(`${lead}The form is filled.`)), "The form is filled.", lead);
  }
  for (const [open, close] of [['"', '"'], ["“", "”"]]) assert.equal(await reply(done(`done with summary ${open}The form is filled.${close}`)), "The form is filled.");
  for (const text of ["Done. The form is filled.", "Done, the form is filled.", "Done with the form: two fields were empty.", "The form is done: press Send.", "Done and dusted: it is filled."])
    assert.equal(await reply(done(text)), text);
});

test("the tail goes too when the reading after a click still has the field before focused", async () => {
  const typed: string[] = [];
  const from = (focused: boolean): Control => ({ ref: "e24", role: "entry", name: "From", box: [709, 220, 200, 20], states: focused ? ["focused"] : [] });
  const to: Control = { ref: "e26", role: "entry", name: "To", box: [709, 298, 200, 20] };
  // a page reports the focus late: From still has it in every reading after To was clicked
  const hands = fakeHands([], { type: step => { typed.push(step.text); } }, [screen([from(true), to])]);
  const options = setup([turn(act("click e26\nwait 1\ntype Lisbon (selected) @809,308")),
    turn(act("click e26\nwait 1\ntype meet me @111,222\nkey tab\ntype Lisbon @809,308")), done("Filled.")]);
  await computerTask("Fill in the train", { ...options, hands });
  assert.deepEqual(typed, ["Lisbon", "meet me @111,222", "Lisbon @809,308"]);
});

test("text a page shows that is no control is told when it is new, within bounds", async () => {
  const search = button("e1", "Search");
  const before = screen([search]), after = screen([search], { text: ["9:40 direct, 1 h 58, €62", "Pay now"] });
  assert.match(lookText(after, before), /Its controls are as before\.\nNew text on the page.*\n“9:40 direct, 1 h 58, €62” \| “Pay now”/);
  assert.doesNotMatch(lookText(after, before), /did not change/);
  assert.match(lookText(after, after), /did not change/);
  assert.doesNotMatch(lookText(after, after), /9:40/, "told once");
  assert.match(lookText(before, after), /Some text on the page is gone/);
  assert.match(lookText(after), /Text on the page.*\n“9:40/);
  const long = screen([search], { text: Array.from({ length: 200 }, (_, n) => `row ${n} ${"x".repeat(100)}`) });
  const told = lookText(long, before);
  assert.ok(told.length < 2200, String(told.length));
  assert.match(told, /\(\d+ more not listed\)/);
  assert.equal(findControl(after.controls, "Pay now"), undefined, "words of the page are no control");

  const prompts: string[] = [];
  const options = setup([turn(act("click e1")), (context: any) => { prompts.push(said(context)); return done("€62."); }]);
  const card = "Card 4111 1111 1111 1111";
  await computerTask("Find the cheapest train", { ...options, hands: fakeHands([], {}, [before, screen([search], { text: ["9:40, €62", card] })]) });
  assert.match(prompts[0], /New text on the page.*9:40, €62/);
  assert.doesNotMatch(prompts[0], /4111/);
});

// A reading can report the focus late: what is typed after a click belongs to the clicked field too.
const staleCases = (() => {
  const field = (ref: string, role: string, name: string, y: number, more: Partial<Control> = {}): Control => ({ ref, role, name, box: [80, y, 300, 30], ...more });
  const note = field("e1", "entry", "Note", 100), search = field("e2", "entry", "Search", 140), password = field("e3", "password text", "Password", 180);
  const card = field("e4", "entry", "Card number", 220), message = field("e5", "entry", "Message", 260), terminal = field("e6", "terminal", "Terminal", 300);
  const box = field("e9", "entry", "Notes", 380, { states: ["multi-line"] });
  const code = field("e10", "entry", "CVC", 420);
  const address = field("e7", "combo box", "Search with Google or enter address", 40, { states: ["editable"] }), partly = field("e8", "entry", "Note two", 340, { value: "4111 1111 " });
  const all = [note, search, password, card, message, terminal, address, partly, box, code];
  const at = (stale: Control, app = "org.test.app") => screen(all.map(c => c === stale ? { ...c, states: [...c.states ?? [], "focused"] } : c), { windows: [{ id: "a1", app, title: "Test", focused: true }] });
  return [
    ["a password after its click, a harmless field still focused", at(note), "click e3\ntype hunter2"],
    ["the same after a pause", at(note), "click e3\nwait 1\ntype hunter2"],
    ["typing on after an arrow key", at(note), "click e3\nwait 1\nkey end\nwait 1\ntype hunter2"],
    ["a harmless field after its click, the password still focused", at(password), "click e1\nwait 1\ntype hunter2"],
    ["a card's security code", at(note), "click e10\nwait 1\ntype 123"],
    ["the rest of a card number", at(note), "click e8\nwait 1\ntype 1111 1111"],
    ["a paste into the password", at(note), "click e3\nwait 1\nkey ctrl+v"],
    ["enter in a message box, a search box still focused", at(search), "click e5\nwait 1\nkey enter"],
    ["a command line in a terminal", at(box), "click e6\nwait 1\ntype rm -rf build\\n"],
    ["a script in the address bar", at(box, "firefox"), "click e7\nwait 1\ntype javascript:alert(1)\\n"],
    // the click did not move the cursor, and only a new reading can show it
    ["a click that left the password with the cursor", [at(search), at(password)], "click e1\ntype hunter2"],
  ] as const;
})();

test("what is typed after a click is judged for the clicked field as well", async () => {
  const through: string[] = [];
  for (const [name, look, lines] of staleCases) {
    const ran: string[] = [];
    await computerTask("Fill it in", { ...setup([turn(act(lines)), done("Stopped.")]), hands: fakeHands(ran, {}, [look].flat() as Look[]), wait: 700 });
    if (ran.some(step => /^type |^key "(?:ctrl\+v|enter)"/.test(step))) through.push(name);
    computerControl("cancel");
    await computerSettled();
  }
  assert.deepEqual(through, []);
});

// A clock or a banner that goes round is no answer to a step, and results that appear are one.
const banner = ["Free delivery this week", "New routes to Braga", "Rate our app"];
function ticking(results: (clicks: number) => string[], ran: string[] = []) {
  let reads = 0;
  return { ...fakeHands(ran), look: async () => { reads++; return screen([button("e1", "Search")], { text: [`Updated 12:${reads}, ${reads * 7} viewing`, banner[reads % 3], ...results(ran.length)] }); } };
}

test("a clock and a rotating line do not keep a step that changes nothing going", async () => {
  const clicks = () => Array.from({ length: 12 }, () => turn(act("click e1")));
  const stuck = await computerTask("Search", { ...setup(clicks()), hands: ticking(() => []) });
  assert.equal(stuck.state, "paused");
  assert.match(stuck.question ?? "", /nothing changes/);
  computerControl("cancel");
  await computerSettled();
  const found = await computerTask("Search", { ...setup([...clicks().slice(0, 9), done("€62.")]), hands: ticking(n => n >= 5 ? ["9:40 direct, €62"] : []) });
  assert.equal(found.state, "done", "results that appear count as a change");
});

test("guide mode's wait is not woken by a clock, or by a rotating line it has shown", async () => {
  let prompt = "", polls = 0;
  const mark = { name: "annotate", label: "Draw", description: "Draw", parameters: { type: "object", additionalProperties: true, properties: {} } as any, execute: async () => ({ content: [], details: undefined }) };
  const watch = () => turn(fauxToolCall("watch", {}));
  // each banner line is news once: two more of them, then nothing until the message is sent
  const options = setup([turn(fauxToolCall("annotate", { kind: "box", x: 1, y: 1, w: 5, h: 5 })), watch(), watch(), watch(),
    (context: any) => { prompt = said(context); return done("Sent."); }]);
  const hands = ticking(() => ++polls > 8 ? ["Your message was sent."] : []);
  await computerTask("Show me how to send", { ...options, mode: "show", hands: { ...hands, tools: async () => [mark] } });
  assert.match(prompt, /Your message was sent/);
});

test("an act that only says something is the finished answer", async () => {
  const ran: string[] = [];
  const result = await computerTask("Find the cheapest train", { ...setup([
    turn(act('say "Done with summary: The 9:40 is cheapest."')),
    done("the loop went on"),
  ]), hands: fakeHands(ran) });
  assert.equal(result.state, "done");
  assert.equal(result.reply, "The 9:40 is cheapest.");
  assert.deepEqual(ran, []);
});

test("say is held to the same checks as done", async () => {
  const ran: string[] = [], seen: string[] = [];
  const result = await computerTask("Find the cheapest train", { ...setup([
    turn(fauxToolCall("plan", { steps: [{ text: "Compare the trains" }] }), act("click e1"), act("say Too early.")),
    (context: any) => { seen.push(said(context)); return turn(act("say Still open.")); },
    (context: any) => { seen.push(said(context)); return turn(act(`say ${"long ".repeat(200)}`)); },
  ]), hands: fakeHands(ran) });
  assert.match(seen[0], /You have not seen what your last steps did/);
  assert.match(seen[1], /Not done yet: Compare the trains/);
  assert.equal(result.state, "done");
  assert.equal(result.reply?.length, 600);
});

test("say beside real steps runs the steps and points to done", async () => {
  const ran: string[] = [];
  let report = "";
  const result = await computerTask("Open it", { ...setup([
    turn(act("say Opening it.\nclick e1\nsay It is open.")),
    (context: any) => { report = said(context); return done("It is open."); },
  ]), hands: fakeHands(ran) });
  assert.equal(ran.length, 1);
  assert.match(report, /1 step ran\./);
  assert.match(report, /give it with done/);
  assert.doesNotMatch(report, /is not a step/);
  assert.equal(result.reply, "It is open.");
});

test("a line that is no step is pointed to done", async () => {
  let report = "";
  await computerTask("Find it", { ...setup([
    turn(act("answer The 9:40.")),
    (context: any) => { report = said(context); return done("The 9:40."); },
  ]), hands: fakeHands([]) });
  assert.match(report, /is not a step.*call the tool done/);
});

test("a list open over a button is closed by focusing the button, which is then judged and clicked once", async () => {
  const search: Control = { ref: "e27", role: "button", name: "Search", box: [670, 345, 77, 36] };
  const list: Control[] = [{ ref: "e2", role: "menu", box: [670, 331, 234, 98] }, { ref: "e3", role: "menu item", name: "Lisbon Delete Lisbon from form history", box: [676, 337, 222, 41] }];
  const field: Control = { ref: "e26", role: "entry", name: "To", box: [670, 289, 277, 38] };
  for (const closes of [true, false]) {
    const ran: string[] = [];
    let open = true;
    const hands: ComputerHands = { ...fakeHands(ran, { focus: () => { open = !closes; } }), look: async () => screen(open ? [...list, field, search] : [field, search]) };
    const result = await computerTask("Search", { ...setup([turn(act("click e27")), done("Searched.")]), hands, wait: 2000 });
    assert.deepEqual(ran.map(step => step.split(" ")[0]), closes ? ["focus", "click"] : ["focus"]);
    assert.equal(result.state, closes ? "done" : "paused", result.question);
    computerControl("cancel");
    await computerSettled();
  }
});
