// The Oni Vision section: consent, starting, answering, history, and the other places a task shows.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runFixture } from "./electron-fixture.mjs";

const fixture = `
  import { createRoot } from "react-dom/client";
  import { VisionPage } from "./src/vision/page";
  import { recipients, screenGoes, screenHelp, worksGoes } from "./src/vision/words";
  import { ComputerTask, DesktopTasks } from "./src/components/computer-task";
  import { ActivityRail } from "./src/components/sidebar";
  import { TooltipProvider } from "./src/ui/tooltip";
  import { parseLaunchLink } from "./electron/chat-links-api.mts";
  import "./src/styles.css";

  window.recipients = (keys, model = "") => recipients({ settings: { model }, models: { route: keys, automatic: null, connected: true } }, keys);
  // the sentences are functions of the state, so they can be spoken here without a rendered page
  window.sentences = (route, readers) => { const vision = { settings: { model: route[0] }, models: { route, automatic: null, connected: true,
    ...(readers ? { readers } : {}) } }; return [screenGoes(vision), worksGoes(vision, route), screenHelp(vision)]; };
  window.links = [parseLaunchLink("ryoni://vision"), parseLaunchLink("ryoni://view/vision")];
  const settings = { enabled: false, mode: "drive", drive: true, pace: "normal", model: "", mascot: "crown", pointer: "tail", size: "normal",
    pointerSpeed: "normal", trail: true, glow: true, labels: true, idle: false, follow: false, draw: true, privateApp: "", history: true, agreed: [] };
  const past = { id: "old", goal: "Find the biggest file", mode: "background", state: "done", reply: "It is a 1 GB image.", model: "ember/ember", trail: ["Opened Files"], steps: 1, at: Date.now(), ms: 9000,
    clocks: { look: 1000, think: 5000, act: 3000, owner: 0 } };
  let history = [past], fresh = [], emberOff = false, paidOff = false, freeOff = false, readers;
  window.actions = [];
  window.opened = [];
  // a frame may come between the preview leaving the page and React's late cleanup
  const frames = new Map(), ask = requestAnimationFrame, cancel = cancelAnimationFrame;
  window.late = [];
  window.requestAnimationFrame = draw => { const id = ask(now => { if (frames.delete(id)) draw(now); }); frames.set(id, draw); return id; };
  window.cancelAnimationFrame = id => { frames.delete(id); cancel(id); };
  const remove = Node.prototype.removeChild;
  Node.prototype.removeChild = function (node) {
    const gone = remove.call(this, node);
    if (node.querySelector?.(".vision-preview")) {
      for (const draw of [...frames.values()]) try { draw(performance.now()); } catch (error) { window.late.push(String(error)); }
      window.late.push("left");
    }
    return gone;
  };
  window.addEventListener("ryoni:open-thread", event => window.opened.push(event.detail));
  window.ryoni = {
    currentEnvironment: () => null,
    copyText: async () => true,
    visionLiveStart: async () => { window.live = (window.live ?? 0) + 1; },
    watchComputer: receive => { window.computer = receive; receive(null); return () => {}; },
    engine: async request => {
      window.actions.push(request);
      const vision = { settings: { ...settings }, models: { route: [readers ? "pool/paid" : "ember/ember"], readers, automatic: null, connected: true, off: paidOff ? "paid" : freeOff ? "free" : emberOff ? "ember" : undefined }, newRecipients: fresh, ryokuOff: false, ryoku: false };
      if (request.op === "vision-settings") return { vision };
      if (request.op === "vision-settings-set") {
        Object.assign(settings, request.patch);
        if (request.patch.agreed) fresh = request.patch.agreed.length ? [] : ["ember"];
        return { vision: { ...vision, settings: { ...settings }, newRecipients: fresh } };
      }
      if (request.op === "vision-apps") return { visionApps: [{ id: "firefox", name: "Firefox" }] };
      if (request.op === "vision-check") return { visionCheck: { desktop: "niri", backend: "wayland", parts: [{ id: "screen", ok: true }, { id: "stop", ok: false, why: "Bind a key." }] } };
      if (request.op === "vision-history") return { visionHistory: [...history] };
      if (request.op === "vision-history-remove") { history = history.filter(task => task.id !== request.id); return {}; }
      if (request.op === "computer-task") return { computerTask: { id: "t1", state: "working", goal: request.text, ms: 0, steps: 0, reply: "", model: "" } };
      if (request.op === "computer-control") return { computerTask: null };
      return {};
    },
  };
  window.forget = () => { settings.agreed = []; fresh = ["ember"]; window.dispatchEvent(new Event("focus")); };
  window.ember = off => { emberOff = off; window.dispatchEvent(new Event("focus")); };
  window.paid = off => { paidOff = off; window.dispatchEvent(new Event("focus")); };
  window.free = off => { freeOff = off; window.dispatchEvent(new Event("focus")); };
  window.pictureWaits = () => { settings.agreed = ["ember", "pool"]; fresh = ["pool.openai"]; readers = [{ key: "pool/paid", id: "pool.openai", name: "OpenAI", picture: true, asks: true }]; window.dispatchEvent(new Event("focus")); };
  window.pictureDone = () => { fresh = []; readers = undefined; window.dispatchEvent(new Event("focus")); };
  window.newRecipient = () => { fresh = ["openai"]; window.dispatchEvent(new Event("focus")); };
  createRoot(document.getElementById("root")).render(<TooltipProvider delay={0}><DesktopTasks enabled>
    <div style={{ display: "flex", height: "100%" }}>
      <ActivityRail activity="vision" waiting={0} onSelect={() => {}} onSettings={() => {}} />
      <VisionPage openSettings={() => {}} />
      <div style={{ width: 300 }}><ComputerTask /></div>
    </div>
  </DesktopTasks></TooltipProvider>);
`;

test("Oni Vision asks first, starts and steers tasks, and keeps history", { timeout: 90_000 }, async t => {
  const seen = await runFixture(t, { name: "vision-page", fixture, script: `
    const run = js => web.executeJavaScript(js);
    const until = async js => { for (let i = 0; i < 100; i++) { if (await run(js)) return; await wait(50); } throw new Error("never: " + js); };
    const press = async (words, scope = ".vision") => {
      const find = "[...document.querySelectorAll('" + scope + " button')].find(b => b.textContent.trim() === " + JSON.stringify(words) + ")";
      await until("!!" + find + " && !" + find + ".disabled");
      await run(find + ".click()");
    };
    const type = (label, text) => run("(() => { const box = document.querySelector('.vision [aria-label=" + JSON.stringify(label) + "]');"
      + "Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), 'value').set.call(box, " + JSON.stringify(text) + "); box.dispatchEvent(new Event('input', { bubbles: true })); box.focus(); })()");
    const enter = async modifiers => {
      web.sendInputEvent({ type: "keyDown", keyCode: "Enter", modifiers });
      web.sendInputEvent({ type: "char", keyCode: "\\r", modifiers });
      web.sendInputEvent({ type: "keyUp", keyCode: "Enter", modifiers });
      await wait(100);
    };
    const sent = op => run("window.actions.filter(a => a.op === '" + op + "')");
    const text = selector => run("document.querySelector('" + selector + "')?.innerText ?? ''");
    const out = {};

    await until("!!document.querySelector('.vision-welcome')");
    out.welcome = await text(".vision-welcome");
    out.links = await run("window.links");
    out.recipients = await run("[window.recipients(['ollama/x', 'llama/y', 'local/z', 'this-computer/q', 'pool/local']), window.recipients(['ollama-cloud/x', 'ember/ember'])]");

    await press("Turn on Oni Vision");
    await until("!!document.querySelector('.vision-ask') && document.querySelector('.vision-check')?.innerText.includes('Bind a key.')");
    out.turnOn = (await sent("vision-settings-set"))[0].patch;
    out.late = await run("window.late");
    await press("Live");
    out.live = await run("window.live");

    await press("Find the biggest file in Downloads and tell me its size");
    out.example = await run("document.querySelector('.vision textarea').value");
    await type("What should Oni do?", "Open my notes");
    await enter(["shift"]);
    out.afterShift = (await sent("computer-task")).length;
    await type("What should Oni do?", "Open my notes");
    await enter([]);
    await until("!!document.querySelector('.vision .desktop-live')");
    out.start = (await sent("computer-task"))[0];

    const task = { id: "t1", state: "working", goal: "Open my notes", ms: 4000, steps: 1, reply: "", model: "ember/ember", trail: ["Opening Notes"] };
    const show = extra => run("window.computer(" + JSON.stringify({ ...task, ...extra }) + ")");
    await show({});
    await press("Pause", ".vision");
    await type("Add an instruction", "Only the newest one");
    await press("Send");
    await show({ state: "paused", question: "Press Send?", approve: true, until: Date.now() + 9000 });
    await until("!!document.querySelector('.vision .desktop-ask')");
    out.rail = await run("[document.querySelector('.activity-rail [aria-label=\\"Oni Vision, Needs you\\"]')?.innerText, !!document.querySelector('.rail-oni[data-state=needs]')]");
    out.countdown = await text(".vision .desktop-countdown");
    await press("Yes, go on");
    await show({ state: "paused", question: "Press it yourself.", hand: true });
    await press("I did it");
    out.controls = (await sent("computer-control")).map(a => [a.action, a.expected.id, a.expected.question ?? null]);
    out.steer = (await sent("computer-task"))[1];

    await show({ state: "done", reply: "Your notes are open." });
    await until("!!document.querySelector('.vision-result')");
    out.result = await text(".vision-result");
    await press("Do another");
    await until("!!document.querySelector('.vision-ask')");
    out.emptied = await run("document.querySelector('.vision textarea').value");

    await run("document.querySelector('.vision-row').click()");
    await until("!!document.querySelector('.vision-row-detail')");
    out.detail = await text(".vision-row-detail");
    await press("Do it again");
    await until("window.actions.filter(a => a.op === 'computer-task').length === 3");
    await show({ state: "cancelled" });
    await press("Show me first");
    await until("window.actions.filter(a => a.op === 'computer-task').length === 4");
    out.again = (await sent("computer-task")).slice(2).map(a => [a.text, a.mode]);
    await show({ state: "cancelled" });
    await press("Delete");
    await until("!document.querySelector('.vision-row')");
    out.removed = (await sent("vision-history-remove"))[0].id;

    await run("window.newRecipient()");
    await until("!!document.querySelector('.vision-new')");
    out.newLine = await text(".vision-new");
    await press("Allow");
    await until("!document.querySelector('.vision-new')");
    out.agreed = (await sent("vision-settings-set")).at(-1).patch.agreed;

    // a paid provider that has the text and waits for its picture: the page says both, and Start does not wait
    await run("window.pictureWaits()");
    await until("document.querySelector('.vision-new')?.innerText.includes('OpenAI')");
    await type("What should Oni do?", "Open my mail");
    out.pictureWaits = [await text(".vision-under"), await text(".vision-new p"), await run("document.querySelector('.vision-composer [type=submit]').disabled")];
    await press("Allow");
    await until("!document.querySelector('.vision-new')");
    out.agreedPicture = (await sent("vision-settings-set")).at(-1).patch.agreed;
    await run("window.pictureDone()");
    await until("document.querySelector('.vision-under').innerText.includes('Ryoku Ember')");

    // Nobody was agreed to yet: Start waits for that.
    await run("window.forget()");
    await until("!!document.querySelector('.vision-new')");
    out.firstTime = await text(".vision-new");
    await type("What should Oni do?", "Open my mail");
    out.waits = await run("document.querySelector('.vision-composer [type=submit]').disabled");
    await press("Allow");
    await until("!document.querySelector('.vision-composer [type=submit]').disabled");
    out.agreedFirst = (await sent("vision-settings-set")).at(-1).patch.agreed;

    // Ember chosen by name and turned off: the page says so, and names nobody who would get the screen.
    await run("window.ember(true)");
    await until("document.querySelector('.vision-under').innerText.includes('Ryoku Ember is off')");
    out.off = [await text(".vision-under"), await run("document.querySelector('.vision-composer [type=submit]').disabled"), await run("!!document.querySelector('.vision-ask > .vision-quiet')")];
    await run("window.ember(false)");
    await until("!document.querySelector('.vision-composer [type=submit]').disabled");
    out.on = [await text(".vision-under"), await run("document.querySelector('.vision textarea').value"), await run("!!document.querySelector('.vision-ask > .vision-quiet')")];

    // Ryoni Paid chosen with no paid provider on: the same state with another sentence.
    await run("window.paid(true)");
    await until("document.querySelector('.vision-under').innerText.includes('Ryoni Paid has no paid provider on')");
    out.paid = [await text(".vision-under"), await run("document.querySelector('.vision-composer [type=submit]').disabled"), await run("document.querySelectorAll('.vision-under button').length")];
    await run("window.paid(false)");
    await until("!document.querySelector('.vision-composer [type=submit]').disabled");

    // Ryoni Free chosen with no free provider on: the third reason Start waits.
    await run("window.free(true)");
    await until("document.querySelector('.vision-under').innerText.includes('Ryoni Free has no free provider on')");
    out.free = [await text(".vision-under"), await run("document.querySelector('.vision-composer [type=submit]').disabled")];
    await run("window.free(false)");
    await until("!document.querySelector('.vision-composer [type=submit]').disabled");

    // who gets words only, who gets the picture: the same sentences in all three places
    out.quiet = await run("window.sentences(['pool/paid'], [{ key: 'pool/paid', name: 'OpenAI', picture: false }, { key: 'pool/paid', name: 'Anthropic', picture: false }])");
    out.oneQuiet = await run("window.sentences(['pool/paid'], [{ key: 'pool/paid', name: 'OpenAI', picture: false }])");
    out.someQuiet = await run("window.sentences(['pool/paid', 'ember/ember'], [{ key: 'pool/paid', name: 'OpenAI', picture: false }, { key: 'pool/paid', name: 'Anthropic', picture: false }])");
    out.plain = await run("window.sentences(['ember/ember'], undefined)");
    // both kinds, in both orders: who is asked first is who the screen goes to
    out.firstQuiet = await run("window.sentences(['pool/paid'], [{ key: 'pool/paid', name: 'OpenAI', picture: false }, { key: 'pool/paid', name: 'Anthropic', picture: true }])");
    // three: both that get a picture are named together. Asked twice, once with a picture, counts as with one
    out.three = await run("window.sentences(['pool/paid'], [{ key: 'pool/paid', name: 'Anthropic', picture: true }, { key: 'pool/paid', name: 'OpenAI', picture: false }, { key: 'pool/paid', name: 'xAI', picture: true }])");
    // who may take over: one, two and three names, never all at once
    out.over = await run("[['A'], ['A', 'B'], ['A', 'B', 'C']].map(names => window.sentences(['pool/auto'], [{ key: 'pool/auto', name: 'Groq', picture: false }, ...names.map(name => ({ key: 'pool/auto', name, picture: true }))])[0].split(' drawn. ')[1])");
    out.twice = await run("window.sentences(['pool/auto', 'openai/gpt-6-luna'], [{ key: 'pool/auto', name: 'Groq', picture: false }, { key: 'pool/auto', name: 'OpenAI', picture: false }, { key: 'openai/gpt-6-luna', picture: true }])");
    out.firstPicture = await run("window.sentences(['pool/paid'], [{ key: 'pool/paid', name: 'Anthropic', picture: true }, { key: 'pool/paid', name: 'OpenAI', picture: false }])");
    // a paid member whose picture still waits for its own yes counts as text where the page says what goes now, and as a picture where it says what allowing would mean
    out.named = await run("[['pool.openai'], ['pool.closed'], ['pool', 'pool.openai', 'pool.anthropic'], ['pool', 'pool.openai', 'pool.closed'], ['pool', 'pool/paid', 'pool.openai', 'pool.openai']].map(keys => window.recipients(keys, 'pool/paid'))");
    out.poolWaits = await run("window.sentences(['pool/paid'], [{ key: 'pool/paid', name: 'OpenAI', picture: true, id: 'pool.openai', asks: true }, { key: 'pool/paid', name: 'Anthropic', picture: true, id: 'pool.anthropic', asks: true }])");
    out.poolOne = await run("window.sentences(['pool/paid'], [{ key: 'pool/paid', name: 'OpenAI', picture: true, id: 'pool.openai' }, { key: 'pool/paid', name: 'Anthropic', picture: true, id: 'pool.anthropic', asks: true }])");
    out.poolAll = await run("window.sentences(['pool/paid'], [{ key: 'pool/paid', name: 'OpenAI', picture: true, id: 'pool.openai' }, { key: 'pool/paid', name: 'Anthropic', picture: true, id: 'pool.anthropic' }])");

    await press("Open Oni Vision", ".desktop-task");
    out.opened = await run("window.opened");
    done(out);
  ` });

  assert.equal(seen.live, 1, "Live starts from the page");
  assert.deepEqual(seen.links, [{ kind: "view", view: "vision" }, { kind: "view", view: "vision" }]);
  assert.deepEqual(seen.recipients, ["", "Ollama Cloud and Ryoku Ember"], "only local models keep the screen here");
  assert.match(seen.welcome, /go to Ryoku Ember/);
  assert.deepEqual(seen.late, ["left"], "the preview stops drawing when it leaves");
  assert.deepEqual(seen.turnOn, { enabled: true, agreed: ["ember"] });
  assert.match(seen.example, /biggest file/);
  assert.equal(seen.afterShift, 0, "Shift+Enter breaks the line");
  assert.deepEqual(seen.start, { op: "computer-task", text: "Open my notes", wait: 0, expected: null, reviewedModels: ["ember/ember"], mode: "drive" });
  assert.deepEqual(seen.rail, ["Needs you", true]);
  assert.match(seen.countdown, /^\d s$/);
  assert.deepEqual(seen.controls, [["pause", "t1", null], ["yes", "t1", "Press Send?"], ["yes", "t1", "Press it yourself."]]);
  assert.deepEqual(seen.steer, { op: "computer-task", expected: { id: "t1", state: "working" }, text: "Only the newest one", wait: 0 });
  assert.match(seen.result, /Your notes are open\./);
  assert.equal(seen.emptied, "");
  assert.match(seen.detail, /Thinking\s+5 s/);
  assert.deepEqual(seen.again, [["Find the biggest file", "background"], ["Find the biggest file", "dry"]]);
  assert.equal(seen.removed, "old");
  assert.match(seen.newLine, /New since you agreed: OpenAI/);
  assert.deepEqual(seen.agreed, ["ember", "openai"]);
  assert.match(seen.pictureWaits[0], /The text of the app .* go to OpenAI\. It gets no picture/);
  assert.deepEqual(seen.pictureWaits.slice(1), ["OpenAI gets no pictures of your screen until you allow it.", false]);
  assert.ok(seen.agreedPicture.includes("pool.openai"));
  assert.match(seen.firstTime, /pictures of your screen .* go to Ryoku Ember\. Nothing is sent until you allow it/);
  assert.equal(seen.waits, true);
  assert.deepEqual(seen.agreedFirst, ["ember"]);
  assert.match(seen.off[0], /Ryoku Ember is off\. Turn it on in Settings › Models, or choose another model for computer use in Ryoni Settings › Oni Vision\./);
  assert.doesNotMatch(seen.off[0], /Your screen goes to/);
  assert.deepEqual(seen.off.slice(1), [true, false], "Start waits, and no quick ones are promised");
  assert.match(seen.on[0], /Your screen goes to Ryoku Ember/);
  assert.deepEqual(seen.on.slice(1), ["Open my mail", true], "what was typed stays");
  assert.match(seen.paid[0], /Ryoni Paid has no paid provider on\. Add one in Ryoni Settings, or choose another model for computer use\./);
  assert.doesNotMatch(seen.paid[0], /Ryoku Ember|Your screen goes to|Turn it on in Settings/);
  assert.deepEqual(seen.paid.slice(1), [true, 1], "Start waits for the paid reason too, and Change leads to another model");
  assert.match(seen.free[0], /Ryoni Free has no free provider on\. Add one in Ryoni Settings, or choose another model for computer use\./);
  assert.doesNotMatch(seen.free[0], /paid provider|Ryoku Ember|Your screen goes to/);
  assert.equal(seen.free[1], true, "Start waits for the free reason too");
  const TEXT = "text of the app Oni works in and the titles of your open windows";
  assert.equal(seen.poolWaits[0], `The ${TEXT} go to OpenAI and Anthropic. They get no picture, so Oni can miss what is only drawn.`,
    "while every paid member waits for its own yes the screen goes nowhere");
  assert.equal(seen.poolWaits[1], "While Oni works, pictures of your screen and the text of the app in use go to OpenAI and Anthropic.", "what allowing would mean still names the picture");
  assert.match(seen.poolWaits[2], /OpenAI and Anthropic get no picture, only the/, "the help counts both as words only");
  assert.equal(seen.poolOne[0], `Your screen goes to OpenAI while Oni works. Anthropic gets no picture, only the ${TEXT}.`, "one of two allowed says who sees");
  assert.equal(seen.poolAll[0], "Your screen goes to OpenAI and Anthropic while Oni works.", "both allowed get the picture sentence");
  assert.deepEqual(seen.named, ["OpenAI", "Closed", "Ryoni Paid, OpenAI, and Anthropic", "Ryoni Paid, OpenAI, and Closed", "Ryoni Paid and OpenAI"], "every provider once, also one that is off");
  assert.deepEqual(seen.quiet, [
    `The ${TEXT} go to OpenAI and Anthropic. They get no picture, so Oni can miss what is only drawn.`,
    `OpenAI and Anthropic get no picture, only the ${TEXT}.`,
    `OpenAI and Anthropic get no picture, only the ${TEXT}.`], "everywhere the screen goes, when a name gets words only");
  assert.equal(seen.oneQuiet[0], `The ${TEXT} go to OpenAI. It gets no picture, so Oni can miss what is only drawn.`, "one name says it gets");
  assert.deepEqual(seen.someQuiet, [
    `The ${TEXT} go to OpenAI and Anthropic. They get no picture, so Oni can miss what is only drawn. If Ryoku Ember takes over, it gets your screen.`,
    `While Oni works, pictures of your screen and the text of the app in use go to Ryoku Ember. OpenAI and Anthropic get no picture, only the ${TEXT}.`,
    `Go to Ryoku Ember while Oni works, with the text of the app in use. OpenAI and Anthropic get no picture, only the ${TEXT}.`], "the ones that see pictures keep the sentence they had");
  assert.deepEqual(seen.plain, [
    "Your screen goes to Ryoku Ember while Oni works.",
    "While Oni works, pictures of your screen and the text of the app in use go to Ryoku Ember.",
    "Go to Ryoku Ember while Oni works, with the text of the app in use."], "as today when nobody is words-only");
  assert.deepEqual(seen.firstQuiet, [
    `The ${TEXT} go to OpenAI. It gets no picture, so Oni can miss what is only drawn. If Anthropic takes over, it gets your screen.`,
    `While Oni works, pictures of your screen and the text of the app in use go to Anthropic. OpenAI gets no picture, only the ${TEXT}.`,
    `Go to Anthropic while Oni works, with the text of the app in use. OpenAI gets no picture, only the ${TEXT}.`], "the first one asked gets words: the old sentence stands");
  assert.equal(seen.three[0], `Your screen goes to Anthropic and xAI while Oni works. OpenAI gets no picture, only the ${TEXT}.`);
  assert.deepEqual(seen.over, ["If A takes over, it gets your screen.", "If A or B takes over, it gets your screen.", "If A, B, or C takes over, it gets your screen."]);
  assert.equal(seen.twice[0], `The ${TEXT} go to Groq. It gets no picture, so Oni can miss what is only drawn. If OpenAI takes over, it gets your screen.`);
  assert.deepEqual(seen.firstPicture, [
    `Your screen goes to Anthropic while Oni works. OpenAI gets no picture, only the ${TEXT}.`,
    `While Oni works, pictures of your screen and the text of the app in use go to Anthropic. OpenAI gets no picture, only the ${TEXT}.`,
    `Go to Anthropic while Oni works, with the text of the app in use. OpenAI gets no picture, only the ${TEXT}.`], "the first one asked gets the picture: it is named as the screen's home");
  assert.deepEqual(seen.opened, [{ kind: "view", view: "vision" }]);
});
