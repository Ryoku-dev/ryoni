// Run with node --test answer-selection-ui.test.mjs, under Xvfb when this computer has it.
// The card over a selected answer: it belongs to a selection the owner is still working with. A
// press anywhere else takes it away at once, and only a press that could have drawn a selection
// offers it again — a drag, or the repeat press of a double click. A click on a control leaves the
// document selection alive, the app can re-apply one mid-press, and that selection change is
// delivered a frame late, after the press has ended; a selection event alone is therefore not proof
// that the owner drew anything. Copying, Escape and leaving the window end the request as well.
// JOURNEY_DUMP=1 prints the whole journey, step by step, with the events behind each one.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import electron from "electron";
import { build } from "vite";

const fixture = `
  import { useRef, useState } from "react";
  import { createRoot } from "react-dom/client";
  import { AnswerSelection } from "./src/components/chat-reading";
  import "./src/styles.css";

  function Harness() {
    const scroll = useRef<HTMLDivElement | null>(null);
    const editor = useRef<HTMLDivElement | null>(null);
    const [draft, setDraft] = useState("");
    const [remembered, setRemembered] = useState("");
    // The app appends the quote and hands the caret to its composer on the next frame.
    const quote = (text: string) => {
      setDraft(previous => previous + text);
      requestAnimationFrame(() => {
        const node = editor.current;
        if (!node) return;
        node.focus();
        const range = document.createRange();
        range.selectNodeContents(node);
        range.collapse(false);
        const selection = document.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      });
    };
    // A rebuilt view can touch the selection while a press is in flight, as this one does.
    const reapply = () => {
      const selection = document.getSelection();
      const range = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : undefined;
      if (range) { selection.removeAllRanges(); selection.addRange(range); }
    };
    return <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <div className="omp-transcript-viewport">
        <div className="conversation-scroll" ref={scroll} style={{ overflow: "auto", height: "100%" }}>
          <div className="reading-thread">
            <article className="bot-message"><div className="message-body">
              <div className="message-content omp-native-response" data-answer>
                <p>Done — I have handed this to Researcher for a read-only check of each model's documented input types.</p>
                <p>The task is waiting on their review; I will report back here once Researcher delivers the definitive list, evidence, and recommendation.</p>
              </div>
            </div></article>
          </div>
        </div>
        <AnswerSelection scroll={scroll} quote={quote} remember={setRemembered} helperSettings={() => {}} />
      </div>
      <div style={{ padding: "10px 14px" }}>
        <div id="composer" ref={editor} contentEditable suppressContentEditableWarning style={{ minHeight: 40, width: "60%", border: "1px solid #888" }}>{draft}</div>
        <button id="elsewhere" type="button" style={{ marginInlineStart: 10 }}>Some control</button>
        <button id="reapplying" type="button" style={{ marginInlineStart: 10 }} onMouseDown={reapply}>Panel tab</button>
      </div>
      <output id="draft">{draft}</output>
    </div>;
  }
  createRoot(document.getElementById("root")).render(<Harness />);
  // Each step reports the events just before it: a selection change that arrives after a release is
  // what a stuck card is made of, and the order is the only place that shows.
  const seen: string[] = [];
  (window as unknown as { events: string[] }).events = seen;
  for (const type of ["pointerdown", "pointermove", "pointerup", "selectionchange", "copy", "mousedown", "mouseup"])
    document.addEventListener(type, event => seen.push(type + "@" + Math.round(event.timeStamp)), true);
`;

// The owner's own gestures, through the same input path a hand uses, read back from the card itself.
const journey = String.raw`
  const { app, BrowserWindow, clipboard } = require("electron");
  const { setTimeout: wait } = require("node:timers/promises");
  app.whenReady().then(async () => {
    const win = new BrowserWindow({ width: 1100, height: 760, show: true, webPreferences: { backgroundThrottling: false } });
    const web = win.webContents;
    web.on("console-message", event => console.log("RENDERER " + event.level + " " + event.message));
    await win.loadFile(__dirname + "/index.html");
    win.setContentSize(1100, 760);
    await wait(500);
    const read = (fn, ...args) => web.executeJavaScript("(" + fn.toString() + ")(" + args.map(a => JSON.stringify(a)).join(",") + ")");
    const state = () => read(() => {
      const bar = document.querySelector(".answer-selection");
      const selection = document.getSelection();
      return { card: !!bar, buttons: bar ? [...bar.querySelectorAll("button")].map(b => b.textContent.trim()) : [],
        selection: selection.toString().slice(0, 20), collapsed: selection ? selection.isCollapsed : null,
        draft: document.getElementById("draft").textContent,
        events: (window.events || []).slice(-10) };
    });
    const box = await read(() => {
      const rect = node => { const r = node.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; };
      const answer = document.querySelector("[data-answer]");
      return { answer: rect(answer), paragraphs: [...answer.querySelectorAll("p")].map(rect),
        composer: rect(document.getElementById("composer")), elsewhere: rect(document.getElementById("elsewhere")),
        reapplying: rect(document.getElementById("reapplying")),
        pane: rect(document.querySelector(".conversation-scroll")) };
    });
    const move = async point => web.sendInputEvent({ type: "mouseMove", x: Math.round(point.x), y: Math.round(point.y) });
    const drag = async (from, to) => {
      await move(from);
      web.sendInputEvent({ type: "mouseDown", x: Math.round(from.x), y: Math.round(from.y), button: "left", clickCount: 1 });
      for (let step = 1; step <= 8; step++)
        web.sendInputEvent({ type: "mouseMove", x: Math.round(from.x + (to.x - from.x) * step / 8), y: Math.round(from.y + (to.y - from.y) * step / 8),
          button: "left", modifiers: ["leftButtonDown"] });
      web.sendInputEvent({ type: "mouseUp", x: Math.round(to.x), y: Math.round(to.y), button: "left", clickCount: 1 });
      await wait(140);
    };
    const click = async (point, button = "left") => {
      await move(point);
      web.sendInputEvent({ type: "mouseDown", x: Math.round(point.x), y: Math.round(point.y), button, clickCount: 1 });
      web.sendInputEvent({ type: "mouseUp", x: Math.round(point.x), y: Math.round(point.y), button, clickCount: 1 });
      await wait(170);
    };
    const doubleClick = async point => {
      await move(point);
      for (const count of [1, 2]) {
        web.sendInputEvent({ type: "mouseDown", x: Math.round(point.x), y: Math.round(point.y), button: "left", clickCount: count });
        web.sendInputEvent({ type: "mouseUp", x: Math.round(point.x), y: Math.round(point.y), button: "left", clickCount: count });
        await wait(40);
      }
      await wait(160);
    };
    // Across a paragraph's own line, the way a hand drags over a sentence.
    const over = index => drag({ x: box.paragraphs[index].x + 6, y: box.paragraphs[index].y + box.paragraphs[index].h / 2 },
      { x: box.paragraphs[index].x + Math.min(box.paragraphs[index].w - 4, 240), y: box.paragraphs[index].y + box.paragraphs[index].h / 2 });
    const middle = area => ({ x: area.x + area.w / 2, y: area.y + area.h / 2 });
    const cardButton = match => read(match => { const node = [...document.querySelectorAll(".answer-selection button")].find(b => b.textContent.includes(match));
      const r = node.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, match);
    // A press on a plain control first, so the next drag never starts under the card it left behind.
    const select = async index => { await click({ x: box.paragraphs[index].x + 6, y: box.paragraphs[index].y + box.paragraphs[index].h / 2 }); await over(index); };
    const steps = { start: await state() };

    await select(0);
    steps.dragged = await state();
    // Copy is what the owner does next, and it ends that interaction.
    try { web.copy(); } catch (error) { steps.copyError = String(error && error.message); }
    await wait(220);
    try { steps.copied = clipboard.readText().slice(0, 20); } catch (error) { steps.copied = "unavailable"; }
    steps.copy = await state();

    // A press on a control that re-applies the selection mid-press still puts the card away.
    await select(0);
    steps.beforeReapplying = await state();
    await click(middle(box.reapplying));
    steps.reapplying = await state();

    // A plain control, for the same reason.
    await select(0);
    steps.beforeElsewhere = await state();
    await click(middle(box.elsewhere));
    steps.elsewhere = await state();

    // A right press, the way the owner opens the copy menu, on a control that re-applies the
    // selection: a coordinate inside the text can sit under the card itself, which ignores presses.
    await select(0);
    steps.beforeRightClick = await state();
    await click(middle(box.reapplying), "right");
    steps.rightClick = await state();

    // A word selected with a double click is a selection the owner drew.
    await select(0);
    await doubleClick({ x: box.paragraphs[0].x + 200, y: box.paragraphs[0].y + 8 });
    steps.doubleClick = await state();
    await click(middle(box.reapplying));
    steps.afterDoubleClick = await state();

    // A selection made without a pointer, as the keys make one. It follows the click above by more
    // than the moment in which a release ignores selection changes.
    await wait(320);
    await read(() => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelectorAll("[data-answer] p")[1]);
      const selection = document.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    });
    await wait(120);
    steps.keys = await state();
    web.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
    web.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
    await wait(170);
    steps.escape = await state();

    // Leaving the window ends it too, for a press the page never sees.
    await select(0);
    steps.beforeBlur = await state();
    await read(() => window.dispatchEvent(new Event("blur")));
    await wait(120);
    steps.blur = await state();

    // The card's own button quotes the selection and takes the card away.
    await select(0);
    steps.beforeQuote = await state();
    await click(await cardButton("Quote"));
    steps.quote = await state();
    // The app hands the caret to its composer; leaving that editor must not offer the card again.
    await wait(220);
    steps.quoteWithCaret = await state();
    await click(middle(box.elsewhere));
    steps.afterLeavingTheEditor = await state();

    // Empty space in the pane's own scroll box, and the composer the owner lands in after a copy.
    await select(0);
    await click({ x: box.pane.x + box.pane.w / 2, y: box.answer.y + box.answer.h + 80 });
    steps.emptyClick = await state();
    await select(0);
    await click({ x: box.composer.x + 40, y: box.composer.y + 16 });
    steps.composer = await state();

    console.error("STEPS " + JSON.stringify({ reapplying: steps.reapplying, beforeReapplying: steps.beforeReapplying, copy: steps.copy }));
    console.log("JOURNEY " + JSON.stringify(steps));
    app.exit(0);
  }).catch(error => { console.error("JOURNEY FAILED", error); app.exit(1); });
`;

test("the card over a selected answer goes away when the owner moves on", async t => {
  const home = await mkdtemp(join(tmpdir(), "answer-selection-"));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const entry = join(import.meta.dirname, "answer-selection-test-entry.tsx");
  await build({
    root: import.meta.dirname, logLevel: "error", define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "answer-selection-test", resolveId: id => id === entry ? entry : null, load: id => id === entry ? fixture : null }],
    build: { outDir: home, lib: { entry, name: "AnswerSelectionTest", formats: ["iife"], fileName: () => "render.js", cssFileName: "render" } },
  });
  await writeFile(join(home, "index.html"), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="render.css"><div id="root"></div><script src="render.js"></script>');
  await writeFile(join(home, "journey.cjs"), journey);
  const script = join(home, "journey.cjs");
  const xvfb = (() => { try { return execFileSync("which", ["xvfb-run"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return ""; } })();
  // Without an X server to borrow, the same renderer runs on the headless platform: layout, hit
  // testing and the input path are the same, and the window needs its content size set by hand.
  const [command, args] = xvfb
    ? [xvfb, ["-a", "-s", "-screen 0 1280x1024x24", electron, "--disable-gpu", "--ozone-platform=x11", script]]
    : [electron, ["--disable-gpu", "--no-sandbox", "--ozone-platform=headless", script]];
  const output = execFileSync(command, args, { timeout: 120_000, env: { PATH: process.env.PATH, HOME: home, XDG_RUNTIME_DIR: home, MESA_SHADER_CACHE_DISABLE: "true" }, encoding: "utf8", stdio: "pipe" });
  const line = output.trim().split("\n").filter(l => l.startsWith("JOURNEY ")).at(-1);
  assert.ok(line, `the journey printed no result:\n${output}`);
  const steps = JSON.parse(line.slice(8));
  if (process.env.JOURNEY_DUMP) console.error(output); // the whole journey, with each step's event order
  const names = ["start", "dragged", "copy", "beforeReapplying", "reapplying", "beforeElsewhere", "elsewhere", "beforeRightClick", "rightClick",
    "doubleClick", "afterDoubleClick", "keys", "escape", "beforeBlur", "blur", "beforeQuote", "quote", "quoteWithCaret", "afterLeavingTheEditor",
    "emptyClick", "composer"];
  for (const name of names) assert.ok(steps[name] && typeof steps[name] === "object", `${name}: no state was read`);
  const alive = step => { assert.equal(step.collapsed, false, "the selection under test had already gone"); return step; };

  assert.equal(steps.start.card, false, "a card was painted before anything was selected");
  assert.equal(steps.dragged.card, true, "the drag over an answer offered no card");
  assert.deepEqual(steps.dragged.buttons, ["Quote", "Oni", "Remember"], "the card did not offer its actions");
  assert.equal(steps.dragged.selection.length > 4, true, "the drag selected nothing");

  // Copying ends the interaction; the selection itself may stay on screen.
  assert.equal(steps.copy.card, false, "the card outlived the copy that ended the interaction");
  assert.equal(steps.copy.collapsed, false, "the copy cleared the selection, so this proves nothing about the card");

  // A press on a control takes the card away, even when the app re-applies the selection under it.
  for (const [name, before, after] of [["a control that re-applies the selection", "beforeReapplying", "reapplying"], ["a plain control", "beforeElsewhere", "elsewhere"]]) {
    assert.equal(steps[before].card, true, `${name}: no card was offered before the press`);
    alive(steps[after]);
    assert.equal(steps[after].card, false, `the card stayed after a press on ${name}`);
    assert.equal(steps[after].selection, steps[before].selection, `${name}: the press changed the selection under test`);
  }
  alive(steps.rightClick);
  assert.equal(steps.rightClick.card, false, "the card stayed after a right press");
  assert.equal(steps.rightClick.selection, steps.beforeRightClick.selection, "the right press changed the selection under test");

  // Selections the owner draws are still offered: a double click takes a word.
  assert.equal(steps.doubleClick.card, true, "a word selected with a double click offered no card");
  assert.equal(steps.doubleClick.selection.trim().length >= 2, true, `the double click selected no word: ${JSON.stringify(steps.doubleClick.selection)}`);
  assert.equal(steps.afterDoubleClick.card, false, "the card stayed after a press on the panel tab");

  assert.equal(steps.keys.card, true, "a selection made with the keys offered no card");
  assert.equal(steps.escape.card, false, "the card stayed after Escape");
  assert.equal(steps.blur.card, false, "the card stayed after the window lost focus");

  assert.equal(steps.beforeQuote.card, true, "no card was offered before its own button was pressed");
  assert.equal(steps.quote.card, false, "the card stayed after its own Quote");
  assert.equal(steps.quote.draft.includes(`> ${steps.beforeQuote.selection}`), true,
    `the card's Quote did not quote the selection: ${JSON.stringify({ draft: steps.quote.draft, selection: steps.beforeQuote.selection })}`);
  assert.equal(steps.quote.collapsed, true, "the card's Quote left the selection behind");
  assert.equal(steps.quoteWithCaret.card, false, "the card came back while the composer held the caret");
  assert.equal(steps.afterLeavingTheEditor.card, false, "the card came back after the composer gave up the caret");
  assert.equal(steps.emptyClick.card, false, "the card stayed after a press on empty pane space");
  assert.equal(steps.composer.card, false, "the card stayed after a press in the composer");
});

// The live bot view can have two cards mounted at once: the newer effect takes the listeners, so a
// card whose own state was left behind could never be dismissed — the owner reports that as "the
// card stays" after pressing Quote or Remember. The state is shared, so one press takes all away.
const twinFixture = `
  import { useRef, useState } from "react";
  import { createRoot } from "react-dom/client";
  import { AnswerSelection } from "./src/components/chat-reading";
  import "./src/styles.css";

  function Harness() {
    const scroll = useRef<HTMLDivElement | null>(null);
    const [draft, setDraft] = useState("");
    return <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <div className="omp-transcript-viewport">
        <div className="conversation-scroll" ref={scroll} style={{ overflow: "auto", height: "100%" }}>
          <div className="reading-thread">
            <article className="bot-message"><div className="message-body">
              <div className="message-content omp-native-response" data-answer>
                <p>Done — I have handed this to Researcher for a read-only check of each model's documented input types.</p>
              </div>
            </div></article>
          </div>
        </div>
        <AnswerSelection scroll={scroll} quote={setDraft} remember={setDraft} helperSettings={() => {}} />
        <AnswerSelection scroll={scroll} quote={setDraft} remember={setDraft} helperSettings={() => {}} />
      </div>
      <div style={{ padding: "10px 14px" }}><textarea id="composer" rows={3} style={{ width: "60%" }} />
        <button id="elsewhere" type="button" style={{ marginInlineStart: 10 }}>Some control</button></div>
      <output id="draft">{draft}</output>
    </div>;
  }
  createRoot(document.getElementById("root")).render(<Harness />);

`;

const twinJourney = String.raw`
  const { app, BrowserWindow } = require("electron");
  const { setTimeout: wait } = require("node:timers/promises");
  app.whenReady().then(async () => {
    const win = new BrowserWindow({ width: 1100, height: 760, show: true, webPreferences: { backgroundThrottling: false } });
    const web = win.webContents;
    web.on("console-message", event => console.log("RENDERER " + event.level + " " + event.message));
    await win.loadFile(__dirname + "/index.html");
    win.setContentSize(1100, 760);
    await wait(500);
    const read = (fn, ...args) => web.executeJavaScript("(" + fn.toString() + ")(" + args.map(a => JSON.stringify(a)).join(",") + ")");
    const cards = () => read(() => JSON.stringify({ visible: document.querySelectorAll(".answer-selection:not([hidden])").length,
      present: document.querySelectorAll(".answer-selection").length }));
    const box = await read(() => { const r = document.getElementById("elsewhere").getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    const click = async point => {
      web.sendInputEvent({ type: "mouseMove", x: Math.round(point.x), y: Math.round(point.y) });
      web.sendInputEvent({ type: "mouseDown", x: Math.round(point.x), y: Math.round(point.y), button: "left", clickCount: 1 });
      web.sendInputEvent({ type: "mouseUp", x: Math.round(point.x), y: Math.round(point.y), button: "left", clickCount: 1 });
      await wait(200);
    };
    // A view that stops rendering leaves its card exactly as it was; nothing updates it again.
    const leaveCardBehind = () => read(() => {
      const live = document.querySelector(".answer-selection");
      if (!live) return 0;
      const copy = live.cloneNode(true);
      copy.removeAttribute("hidden");
      (document.querySelector(".bot-transcript-viewport, .omp-transcript-viewport") || document.body).appendChild(copy);
      return document.querySelectorAll(".answer-selection").length;
    });
    const steps = { start: JSON.parse(await cards()) };
    await read(() => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelector("[data-answer] p"));
      const selection = document.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    });
    await wait(200);
    steps.selected = JSON.parse(await cards());
    steps.leftBehind = await leaveCardBehind();
    steps.withLeftover = JSON.parse(await cards());
    await click(box);
    steps.afterControlPress = JSON.parse(await cards());
    // And the card's own button, the way the owner pressed it. The second selection differs from the
    // first (re-applying an identical range fires no selection change) and follows the press by more
    // than the moment in which a release ignores selection changes.
    await wait(320);
    await read(() => {
      const node = document.querySelector("[data-answer] p").firstChild;
      const range = document.createRange();
      range.setStart(node, 0);
      range.setEnd(node, 28);
      const selection = document.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    });
    await wait(200);
    steps.selectedAgain = JSON.parse(await cards());
    const quote = await read(() => { const node = document.querySelector(".answer-selection button");
      const r = node.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    await click(quote);
    steps.afterQuote = JSON.parse(await cards());
    console.log("JOURNEY " + JSON.stringify(steps));
    app.exit(0);
  }).catch(error => { console.error("JOURNEY FAILED", error); app.exit(1); });
`;

test("two mounted cards over one transcript go away together", async t => {
  const home = await mkdtemp(join(tmpdir(), "answer-selection-twin-"));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const entry = join(import.meta.dirname, "answer-selection-twin-entry.tsx");
  await build({
    root: import.meta.dirname, logLevel: "error", define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "answer-selection-twin", resolveId: id => id === entry ? entry : null, load: id => id === entry ? twinFixture : null }],
    build: { outDir: home, lib: { entry, name: "AnswerSelectionTwin", formats: ["iife"], fileName: () => "render.js", cssFileName: "render" } },
  });
  await writeFile(join(home, "index.html"), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="render.css"><div id="root"></div><script src="render.js"></script>');
  await writeFile(join(home, "journey.cjs"), twinJourney);
  const script = join(home, "journey.cjs");
  const xvfb = (() => { try { return execFileSync("which", ["xvfb-run"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return ""; } })();
  const [command, args] = xvfb
    ? [xvfb, ["-a", "-s", "-screen 0 1280x1024x24", electron, "--disable-gpu", "--ozone-platform=x11", script]]
    : [electron, ["--disable-gpu", "--no-sandbox", "--ozone-platform=headless", script]];
  const output = execFileSync(command, args, { timeout: 120_000, env: { PATH: process.env.PATH, HOME: home, XDG_RUNTIME_DIR: home, MESA_SHADER_CACHE_DISABLE: "true" }, encoding: "utf8", stdio: "pipe" });
  const line = output.trim().split("\n").filter(l => l.startsWith("JOURNEY ")).at(-1);
  assert.ok(line, `the journey printed no result:\n${output}`);
  const steps = JSON.parse(line.slice(8));

  assert.equal(steps.start.present, 0, "a card existed before anything was selected");
  assert.equal(steps.selected.visible, 1, "the selection should show exactly one card");
  // The leftover looks exactly like a card, which is what the owner sees after a dead view.
  assert.equal(steps.leftBehind, steps.selected.present + 1,
    `the card should have been left behind: ${JSON.stringify({ before: steps.selected.present, after: steps.leftBehind })}`);
  assert.equal(steps.withLeftover.visible, 2, "the leftover card was not showing before the press");
  assert.equal(steps.afterControlPress.visible, 0, "a press on a control left a card showing");
  assert.equal(steps.selectedAgain.visible, 1, "the second selection should show exactly one card");
  assert.equal(steps.afterQuote.visible, 0, "the card's own Quote left a card showing");
});
