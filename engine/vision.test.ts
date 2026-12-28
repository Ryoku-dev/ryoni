import { strict as assert } from "node:assert";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { parseStep } from "./src/computer-steps";
import { engineHome } from "./src/paths";
import { visionCheck } from "./src/vision/hands";
import { closeOverlay, demo, setVoice, showStatus, waitVoice } from "./src/vision/overlay";
import { history, recordTask, removeHistory } from "./src/vision/history";
import { instant, isBrowser, type Last } from "./src/vision/instant";
import { forget, memories, memoryContext, notice, rememberTask } from "./src/vision/memory";
import { addNote, appNotes, notesFor, removeNote } from "./src/vision/notes";
import { saveVisionSettings, visionDefaults, visionSettings } from "./src/vision/settings";

assert.ok(process.env.RYONI_ENGINE_HOME, "run this through test-home.sh");
mkdirSync(engineHome, { recursive: true });
process.env.XDG_CONFIG_HOME = join(engineHome, "config"); // not what this computer's own Ryoku allows
const at = (name: string) => join(engineHome, name);
const put = (name: string, text: string) => writeFileSync(at(name), text);
const card = "4111 1111 1111 1111", key = "sk-live9a8b7c6d5e4f3a2b1c0d";

test("settings keep the old model and survive a bad file", () => {
  rmSync(at("computer-settings.json"), { force: true });
  assert.deepEqual(visionSettings(), visionDefaults);
  put("computer-settings.json", '{"model":"provider/id"}');
  assert.equal(visionSettings().model, "provider/id");
  assert.equal(saveVisionSettings({ pace: "fast" }).model, "provider/id");
  assert.equal(statSync(at("computer-settings.json")).mode & 0o777, 0o600);
  put("computer-settings.json", '{"pace":"warp","countdown":-1,"trail":false,"keys":{"ask":"a","stop":"ctrl+alt+s"}}');
  assert.deepEqual(visionSettings(), { ...visionDefaults, trail: false, keys: { ask: "", stop: "Ctrl+Alt+S", talk: "", live: "" } });
  // saved before there was a talk key, or edited by hand to repeat another one
  put("computer-settings.json", '{"keys":{"ask":"Super+Alt+O","stop":"Super+Alt+S"}}');
  assert.deepEqual(visionSettings().keys, { ask: "Super+Alt+O", stop: "Super+Alt+S", talk: "", live: "" });
  put("computer-settings.json", '{"keys":{"ask":"Super+Alt+O","stop":"Super+Alt+S","talk":"super+alt+o"}}');
  assert.deepEqual(visionSettings().keys, { ask: "Super+Alt+O", stop: "Super+Alt+S", talk: "", live: "" });
  put("computer-settings.json", "{oops");
  assert.deepEqual(visionSettings(), visionDefaults);
  saveVisionSettings({});
  assert.equal(readFileSync(at("computer-settings.json.bad"), "utf8"), "{oops");
  assert.equal(saveVisionSettings({ drive: false }).mode, "background");
  saveVisionSettings({ drive: true, mode: "drive" });
});

test("on until said otherwise where Ryoku already allowed it", () => {
  const { PATH, XDG_CONFIG_HOME } = process.env, home = join(engineHome, "ryoku-home");
  mkdirSync(join(home, "ryoku"), { recursive: true });
  writeFileSync(join(home, "ryoku-shell"), "", { mode: 0o755 });
  writeFileSync(join(home, "ryoku", "agent.conf"), "computer_use = true\n");
  rmSync(at("computer-settings.json"), { force: true });
  try {
    process.env.XDG_CONFIG_HOME = home;
    process.env.PATH = "/nonexistent";
    assert.equal(visionSettings().enabled, false);
    process.env.PATH = home;
    assert.equal(visionSettings().enabled, true);
    assert.equal(saveVisionSettings({ pace: "fast" }).enabled, true);
    writeFileSync(join(home, "ryoku", "agent.conf"), "computer_use=false\n");
    assert.equal(visionSettings().enabled, false);
    saveVisionSettings({ enabled: true, agreed: ["ryoku-ember"] });
    assert.deepEqual([visionSettings().enabled, visionSettings().agreed], [true, ["ryoku-ember"]]);
  } finally { Object.assign(process.env, { PATH, XDG_CONFIG_HOME }); }
  assert.throws(() => saveVisionSettings({ agreed: ["no slash/es"] }));
});

test("bad patches and key rules", () => {
  for (const patch of [null, [], { nope: 1 }, { enabled: "yes" }, { mascot: "dragon" }, { model: "no slash" }, { countdown: 1.5 }, { keys: "x" }, { keys: { other: "" } }, { keys: { ask: "Super+" } }, { toString: 1 }])
    assert.throws(() => saveVisionSettings(patch), JSON.stringify(patch));
  for (const ask of ["a", "Shift+A", "F5"]) assert.throws(() => saveVisionSettings({ keys: { ask } }), /Add Super, Ctrl or Alt/);
  assert.throws(() => saveVisionSettings({ keys: { stop: "Escape" } }), /Escape alone/);
  assert.equal(saveVisionSettings({ keys: { ask: "alt+super+o" } }).keys.ask, "Super+Alt+O");
  assert.throws(() => saveVisionSettings({ keys: { stop: "Super+Alt+O" } }), /Each shortcut needs its own keys/);
  assert.equal(saveVisionSettings({ keys: { stop: "Super+Escape" }, mascot: "", model: "" }).keys.ask, "Super+Alt+O");
  for (const talk of ["Super+Alt+O", "super+escape"]) assert.throws(() => saveVisionSettings({ keys: { talk } }), /Each shortcut needs its own keys/);
  assert.deepEqual(saveVisionSettings({ keys: { talk: "Super+Alt+T" } }).keys, { ask: "Super+Alt+O", stop: "Super+Escape", talk: "Super+Alt+T", live: "" });
});

test("memory: preferences, limits, secrets and the off switch", () => {
  forget();
  assert.equal(notice("remember that I use Zen"), true);
  assert.equal(notice("Always reply in French"), true);
  assert.equal(notice("remember that I use Arc and open it"), false);
  assert.equal(notice("never mind"), false);
  assert.equal(notice("call me an uber"), false);
  assert.equal(notice("open firefox"), false);
  for (const secret of ["remember my password is x", `remember ${key}`, `remember my card ${card}`]) assert.equal(notice(secret), false);
  rememberTask("open the mail", `the token is abc`);
  assert.equal(memories().at(-1)!.text, "open the mail");
  for (let i = 0; i < 20; i++) { rememberTask(`task ${i} ${"x".repeat(300)}`, "done"); notice(`I like number ${i}`); }
  assert.equal(memories().filter(m => m.kind === "task").length, 12);
  assert.equal(memories().filter(m => m.kind === "preference").length, 12);
  assert.ok(memories().every(m => m.text.length <= 200));
  assert.ok(memoryContext().length <= 1500);
  assert.match(memoryContext(), /Preference: I like number 19/);
  rememberTask("Find the cheapest flight", "It is $938.");
  assert.match(memoryContext("Open the mail"), /\$938/);
  assert.doesNotMatch(memoryContext("find the cheapest flight"), /\$938/, "asked again, the page is the answer");
  forget(memories().find(m => m.text.includes("$938"))!.id);
  forget(memories()[0].id);
  assert.equal(memories().length, 22);
  saveVisionSettings({ remember: false });
  assert.equal(memoryContext(), "");
  forget();
  assert.equal(notice("I prefer dark mode"), false);
  rememberTask("open x", "done");
  assert.deepEqual(memories(), []);
  saveVisionSettings({ remember: true });
});

test("notes: matching and limits", () => {
  addNote("org.mozilla.Thunderbird", "Thunderbird", "Sign with Sam");
  assert.match(notesFor(["ORG.mozilla.thunderbird.desktop"]), /In Thunderbird: Sign with Sam/);
  assert.match(notesFor(["org.mozilla.thunderbird"]), /never lift a safety rule/);
  assert.equal(notesFor(["org.mozilla"]), "");
  for (const bad of ["", "two\nlines", "x".repeat(201), "my password is x", "Sign with Sam"]) assert.throws(() => addNote("org.mozilla.thunderbird", "T", bad));
  for (let i = 0; i < 4; i++) addNote("org.mozilla.thunderbird", "T", `note ${i}`);
  assert.throws(() => addNote("org.mozilla.thunderbird", "T", "sixth"), /at most 5/);
  for (let i = 0; i < 9; i++) addNote(`app${i}`, "A", "n");
  assert.throws(() => addNote("one-more", "A", "n"), /at most 10 apps/);
  removeNote("app0");
  removeNote("app1", appNotes().find(a => a.app === "app1")!.notes[0].id);
  assert.equal(appNotes().length, 8);
});

test("history: search, masking, cap and the off switch", () => {
  const task = (id: string, goal: string, when: number) => ({ id, goal, mode: "drive" as const, state: "done" as const, reply: "ok", model: "a/b", trail: ["Opening café"], steps: 1, at: when, ms: 1 });
  recordTask(task("1", `pay with ${card} and ${key} now`, 1));
  recordTask(task("2", "Open the Résumé", 2));
  assert.deepEqual(history().map(t => t.id), ["2", "1"]);
  assert.equal(history()[1].goal, "pay with (hidden) and (hidden) now");
  assert.deepEqual(history("resume CAFE").map(t => t.id), ["2"]);
  assert.deepEqual(history("resume nothing"), []);
  for (let i = 0; i < 205; i++) recordTask(task(`n${i}`, "x", 10 + i));
  assert.equal(history().length, 200);
  removeHistory("n204");
  assert.equal(history().length, 199);
  removeHistory();
  saveVisionSettings({ history: false });
  recordTask(task("3", "x", 3));
  assert.deepEqual(history(), []);
  saveVisionSettings({ history: true });
});

test("instant commands", () => {
  const last: Last = { direction: "down", amount: 8, at: 1000 };
  const run = (text: string, browser = true, when = 5000) => instant(text, last, { browser, at: when })?.steps.join("; ");
  const table: Record<string, string> = {
    "open firefox": "open firefox", "Please open the Files app": "open Files", "hey oni, open github.com.": "open github.com",
    "ryoni open my Downloads folder": "open Downloads", "oni open https://example.com/a": "open https://example.com/a", "switch to Spotify": "open Spotify",
    "scroll down": "scroll down 3", "Scroll up 5 times": "scroll up 5", "scroll down a lot": "scroll down 8", "scroll up a little bit": "scroll up 1",
    "scroll down half a page": "scroll down 4", "go down two pages": "scroll down 16", "scroll down 10 pages": "scroll down 50; scroll down 30", "page up": "scroll up 8",
    "another page": "scroll down 8", "again": "scroll down 8", "keep going": "scroll down 8", "once more": "scroll down 8", "a little more": "scroll down 4",
    "next tab": "key ctrl+tab", "go to the previous tab": "key ctrl+shift+tab", "zoom in": "key ctrl+plus", "zoom out": "key ctrl+minus",
    "find": "key ctrl+f", "buscar en esta página": "key ctrl+f", "go back": "key alt+left", "¡Atrás!": "key alt+left", "go forward": "key alt+right",
    "reload the page": "key ctrl+r", "recarga la página": "key ctrl+r", "new tab": "key ctrl+t", "abre una nueva pestaña": "key ctrl+t",
    "undo that": "key ctrl+z", "deshacer": "key ctrl+z", "press enter": "key enter", "press ctrl+shift+t": "key ctrl+shift+t", "press the page down key": "key pagedown",
    "can you type hello world please": "type hello world", 'type "a reply to Ana."': "type a reply to Ana.", 'type "C:\\new"': "type C:\\\\new",
  };
  for (const [said, steps] of Object.entries(table)) {
    assert.equal(run(said), steps, said);
    for (const step of steps.split("; ")) parseStep(step);
  }
  for (const said of ["open the report and send it", "scroll through my messages and find the invoice", "type a reply to Ana", "type your name",
    "open a new document", "open the settings then turn on dark mode", "open one two three four five", "open it", "switch to dark mode", "switch to the next window",
    "find Ana on this page", "go back to the inbox", "forward", "press send", "press the buy button", "click here", "double click", "scroll down 99",
    "scroll to the bottom", "open firefox\nand pay", "reply to Ana", "", "please", "onion"])
    assert.equal(run(said), undefined, said);
  for (const said of ["find", "go back", "reload", "new tab", "open the find bar"]) assert.equal(run(said, false), undefined, said);
  assert.equal(run("undo", false), "key ctrl+z");
  assert.equal(run("again", true, 17_000), undefined);
  assert.equal(run("another", true, 17_000), undefined);
  assert.equal(instant("more", undefined, { browser: true, at: 0 }), undefined);
  for (const id of ["firefox", "org.mozilla.firefox.desktop", "google-chrome", "brave-browser", "zen", "app.zen_browser.zen", "org.gnome.Epiphany", "chromium"]) assert.ok(isBrowser(id), id);
  for (const id of ["zenity", "code", "chrome-abc-Default", "org.gnome.Nautilus"]) assert.ok(!isBrowser(id), id);
});

test("a reason from the desktop reads as a sentence", async () => {
  const { RYONI_VISION } = process.env;
  writeFileSync(at("fake-vision"), `#!/bin/sh\necho '{"desktop":"niri","backend":"wayland","parts":[{"id":"screen","ok":true,"how":"wtype"},{"id":"follow","ok":false,"why":"this desktop does not say where your pointer is"},{"id":"stop","ok":false,"why":"Esc twice and noticing your own mouse need read access"}]}'\n`, { mode: 0o755 });
  process.env.RYONI_VISION = at("fake-vision");
  try {
    const check = await visionCheck();
    assert.deepEqual(check.parts.map(part => part.why), [undefined, "This desktop does not say where your pointer is", "Esc twice and noticing your own mouse need read access"]);
  } finally { process.env.RYONI_VISION = RYONI_VISION; rmSync(at("fake-vision"), { force: true }); }
});

test("an overlay that dies after showing itself comes back once and says why", async () => {
  const { RYONI_VISION } = process.env, logs = at("overlay-logs");
  rmSync(logs, { recursive: true, force: true });
  mkdirSync(logs, { recursive: true });
  writeFileSync(at("fake-overlay"), `#!/bin/sh
[ "$1" = access ] && exit 0
n=$(( $(cat ${at("overlay-runs")} 2>/dev/null || echo 0) + 1 ))
echo $n > ${at("overlay-runs")}
echo '{"event":"ready"}'
case "$n" in
1|2) [ "$n" = 2 ] && head -n 2 > ${logs}/2 # it hears its look and the standing status before it complains, as the engine ends it on the spot
   echo '{"event":"failed","why":"Oni cannot draw on this desktop: the X server closed the connection."}' ;;
*) timeout 30 cat >> ${logs}/"$n" ;;
esac
`, { mode: 0o755 });
  process.env.RYONI_VISION = at("fake-overlay");
  const runs = () => Number(readFileSync(at("overlay-runs"), "utf8"));
  const told = (n: number, what: string) => { try { return readFileSync(`${logs}/${n}`, "utf8").includes(what); } catch { return false; } };
  const rest = (ms: number) => new Promise(done => setTimeout(done, ms));
  const status = (detail: string) => ({ id: "t1", state: "working", pill: "working", title: "Look", goal: "g", detail, updated: 0 });
  try {
    const first = status("First look");
    assert.ok(await showStatus(first), "the first overlay starts");
    // it died right after being ready, so the next status may have it again at once
    const second = status("Second look");
    for (let i = 0; i < 60 && runs() < 2; i++) { await showStatus(second); await rest(20); }
    assert.ok(runs() === 2, "the dead overlay was started again");
    for (let i = 0; i < 60 && !(told(2, '"op":"style"') && told(2, "Second look")); i++) await rest(20);
    assert.ok(told(2, '"op":"style"'), "the new one is styled again");
    assert.ok(told(2, "Second look"), "the new one is told the standing status");
    // that one died inside a second too, which is the loop this must not become
    let said = false;
    for (let i = 0; i < 60 && !(said = !await showStatus(status("Third look"))); i++) await rest(20);
    assert.ok(said, "a second quick death waits like before");
    const last = status("Fourth look");
    assert.equal(await showStatus(last), false);
    assert.equal(runs(), 2, "it is not asked again inside the minute");
    assert.match(last.detail!, /^Fourth look\. Oni is not on the screen: the X server closed the connection\.$/);
  } finally {
    closeOverlay();
    process.env.RYONI_VISION = RYONI_VISION;
    rmSync(at("fake-overlay"), { force: true });
    rmSync(at("overlay-runs"), { force: true });
    rmSync(logs, { recursive: true, force: true });
  }
});

test("while Live listens the pill says so, and its button ends it at once", async () => {
  const { RYONI_VISION } = process.env, log = at("live-log");
  writeFileSync(at("fake-live"), `#!/bin/sh
[ "$1" = access ] && exit 0
echo '{"event":"ready"}'
while read -r line; do echo "$line" >> ${log}
case "$line" in *PRESS*'"voice":true'*) echo '{"event":"press","button":"mute"}';; *DIE*) exit 1;; esac; done
`, { mode: 0o755 });
  process.env.RYONI_VISION = at("fake-live");
  const lines = () => { try { return readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line)).filter(line => line.op === "status").map(line => [line.state, !!line.voice, line.detail]); } catch { return []; } };
  const until = async (what: string, check: () => boolean) => { for (let i = 0; i < 500; i++) { if (check()) return; await new Promise(done => setTimeout(done, 20)); } assert.fail(`${what}: ${JSON.stringify(lines())}`); };
  const task = (pill: string, detail: string) => ({ id: "t1", state: pill, pill, title: "T", goal: "g", detail, updated: 0 });
  try {
    assert.equal(await waitVoice(), false, "nothing to wait for");
    assert.equal(await setVoice(true), true);
    await until("it listens", () => lines().at(-1)?.join() === "listening,true,Say what you want done");
    await showStatus(task("working", "Opening Files"));
    await until("the task keeps the sign", () => lines().at(-1)?.join() === "working,true,Opening Files");
    await setVoice(true, "more words");
    // the program dies with the microphone open: the sign comes back with what stood there
    await showStatus(task("working", "DIE"));
    await showStatus(task("working", "Opening Files")).catch(() => undefined);
    await until("back again", () => lines().some(line => line[2] === "DIE") && lines().at(-1)!.join() === "working,true,Opening Files");
    const pressed = waitVoice();
    await showStatus(task("working", "PRESS"));
    assert.equal(await pressed, false, "Mic off answers at once");
    await until("the task goes on without the sign", () => lines().at(-1)![0] === "working" && !lines().at(-1)![1]);
    assert.equal(await setVoice(true, "words on their way"), false, "what was still being heard does not turn it on again");
    await showStatus(task("done", ""));
    await setVoice(true);
    await showStatus(task("working", "Once more"));
    await showStatus(task("idle", ""));
    await until("listening after a task", () => lines().slice(-2).map(line => line[0]).join() === "working,listening" && lines().at(-2)![2] === "Once more");
    await setVoice(false);
    await until("and gone", () => lines().at(-1)![0] === "idle");
  } finally {
    closeOverlay();
    process.env.RYONI_VISION = RYONI_VISION;
    rmSync(at("fake-live"), { force: true });
    rmSync(log, { force: true });
  }
});

test("a finished task does not reappear on an overlay started later", async () => {
  const { RYONI_VISION } = process.env, logs = at("overlay-c");
  rmSync(logs, { recursive: true, force: true });
  mkdirSync(logs, { recursive: true });
  writeFileSync(at("fake-overlay-c"), `#!/bin/sh
n=$(( $(cat ${at("overlay-c-runs")} 2>/dev/null || echo 0) + 1 ))
echo $n > ${at("overlay-c-runs")}
echo '{"event":"ready"}'
timeout 30 cat >> ${logs}/"$n"
`, { mode: 0o755 });
  process.env.RYONI_VISION = at("fake-overlay-c");
  const rest = (ms: number) => new Promise(done => setTimeout(done, ms));
  const told = (n: number) => { try { return readFileSync(`${logs}/${n}`, "utf8"); } catch { return ""; } };
  try {
    await demo().catch(() => undefined);
    closeOverlay(); // a known-clean start, however the last session ended
    await rest(300);
    assert.ok(await showStatus({ id: "t", state: "working", pill: "working", title: "T", goal: "g", detail: "A live look", updated: 0 }));
    assert.ok(await showStatus({ id: "t", state: "done", pill: "done", title: "T", goal: "g", say: "Here it is", updated: 0 }), "the finished line still reaches the overlay that is up");
    // the overlay rests and stops; hours later the owner asks for the demo, or Oni starts for company
    await rest(300);
    closeOverlay();
    await demo();
    for (let i = 0; i < 100 && !told(3).includes('"op":"demo"'); i++) await rest(20);
    assert.ok(told(3).includes('"op":"style"'), "the new one is styled");
    assert.ok(!told(3).includes('"op":"status"'), "the old answer is not shown again");
    assert.equal(told(2).split("A live look").length - 1, 1, "the live status arrived once, not twice");
  } finally {
    closeOverlay();
    process.env.RYONI_VISION = RYONI_VISION;
    rmSync(at("fake-overlay-c"), { force: true });
    rmSync(at("overlay-c-runs"), { force: true });
    rmSync(logs, { recursive: true, force: true });
  }
});

test("a complaint is not kept past the program that made it", async () => {
  const { RYONI_VISION } = process.env, logs = at("overlay-d");
  rmSync(logs, { recursive: true, force: true });
  mkdirSync(logs, { recursive: true });
  writeFileSync(at("fake-overlay-d"), `#!/bin/sh
n=$(( $(cat ${at("overlay-d-runs")} 2>/dev/null || echo 0) + 1 ))
echo $n > ${at("overlay-d-runs")}
echo '{"event":"ready"}'
case "$n" in
1) echo '{"event":"failed","why":"Oni cannot draw on this desktop: the X server closed the connection."}'
   timeout .3 cat >> ${logs}/"$n" ;;
2) timeout .4 cat >> ${logs}/"$n" ;;
esac
`, { mode: 0o755 });
  process.env.RYONI_VISION = at("fake-overlay-d");
  const runs = () => Number(readFileSync(at("overlay-d-runs"), "utf8"));
  const rest = (ms: number) => new Promise(done => setTimeout(done, ms));
  const status = (detail: string) => ({ id: "t1", state: "working", pill: "working", title: "Look", goal: "g", detail, updated: 0 });
  try {
    assert.ok(await showStatus(status("First look")), "the first overlay starts");
    for (let i = 0; i < 60 && runs() < 2; i++) { await showStatus(status("Second look")); await rest(20); }
    assert.equal(runs(), 2, "the one that failed was replaced");
    let last = status("Third look"), off = false;
    for (let i = 0; i < 60 && !(off = !await showStatus(last)); i++) { last = status("Third look"); await rest(20); }
    assert.equal(last.detail, "Third look", "the ended program said nothing, so the task line says nothing");
  } finally {
    closeOverlay();
    process.env.RYONI_VISION = RYONI_VISION;
    rmSync(at("fake-overlay-d"), { force: true });
    rmSync(at("overlay-d-runs"), { force: true });
    rmSync(logs, { recursive: true, force: true });
  }
});
