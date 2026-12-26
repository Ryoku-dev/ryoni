import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { botCharacters, characterIds, characterOf, nextCharacters, readCharacter } from "./src/bot-characters";
import { initialWorkspace } from "./test-workspace";
import { repeatedRuns } from "./src/lib/calendar";
import { botSchedules, botTeams } from "./src/lib/bot-groups";
import { botSections } from "./src/lib/bot-rows";
import { routineLimit, chatWords, pausedRunWords, routineWords, runResult, runNote, runWords, runMark, scheduleMark } from "./src/lib/bot-runs";
import { goalProgress } from "./src/team-api";
import { botKit, botRun } from "../engine/src/bot-kit";
import { controllerWidth, deskKey, layoutCanvas, routePath, type DeskSize, type Point } from "./src/lib/canvas-layout";
import { controllerBotId, doctorBotId, settingsBotId, newBot, newRoutine, newTask, type Bot, type Permission, type Task } from "./src/model";
import { saveTeam } from "../engine/src/worker-teams";

const views = [{ width: 486, height: 420 }, { width: 1126, height: 626 }, { width: 1854, height: 1016 }];
const sizes: DeskSize[] = ["idle", "open", "ask"];
const staff = (counts: number[], size = (n: number) => sizes[n % 3]) => counts.map((count, t) => ({ id: `t${t}`, desks: Array.from({ length: count }, (_, n) => ({ id: `b${n}`, size: size(n + t) })) }));
/** True when an upright or level piece of line runs through the inside of a box. */
const crosses = (a: Point, b: Point, box: Point & { width: number; height: number }) =>
  Math.max(a.x, b.x) > box.x && Math.min(a.x, b.x) < box.x + box.width && Math.max(a.y, b.y) > box.y && Math.min(a.y, b.y) < box.y + box.height;

test("Desks never overlap and no line runs through one, from one bot to sixty", () => {
  for (const view of views) for (const counts of [[], [1], [3], [5, 4, 3], [12], [1, 24, 2, 7], [20, 15, 15, 10]]) {
    const teams = staff(counts), layout = layoutCanvas(teams, 340, view);
    const boxes = [...Object.values(layout.desks), { x: 0, y: 0, width: controllerWidth, height: 340 }];
    assert.equal(boxes.length, counts.reduce((sum, count) => sum + count, 1));
    for (const [i, a] of boxes.entries()) {
      assert.ok(a.x >= layout.x && a.y >= layout.y && a.x + a.width <= layout.x + layout.width && a.y + a.height <= layout.y + layout.height);
      for (const b of boxes.slice(0, i)) assert.ok(a.x >= b.x + b.width || b.x >= a.x + a.width || a.y >= b.y + b.height || b.y >= a.y + a.height);
    }
    for (const { route } of Object.values(layout.teams)) for (const [i, point] of route.slice(1).entries()) {
      assert.ok(point.x === route[i].x || point.y === route[i].y);
      for (const box of boxes) assert.ok(!crosses(route[i], point, box));
    }
  }
});

test("A bot that starts working keeps its column, and a moved team stays where it was put", () => {
  const quiet = layoutCanvas(staff([9, 4], () => "idle"), 64, views[1]), busy = layoutCanvas(staff([9, 4], n => n === 2 ? "ask" : "idle"), 64, views[1]);
  for (const [id, desk] of Object.entries(quiet.desks)) assert.equal(busy.desks[id].x, desk.x);
  const moved = layoutCanvas(staff([9, 4]), 64, views[1], { t1: { x: -600, y: 240 } });
  assert.equal(moved.desks[deskKey("t1", "b0")].x, -600);
  assert.equal(moved.x, -600);
  assert.deepEqual(moved.teams.t0, layoutCanvas(staff([9, 4]), 64, views[1]).teams.t0);
  assert.match(routePath(moved.teams.t1.route), /^M336 32L[^N]*$/);
});

test("Both worker creation paths can draw from a complete set of distinct portraits", () => {
  const ws = initialWorkspace();
  const manager = ws.bots.find(b => b.id === controllerBotId)!;
  assert.equal(characterOf(manager), "crown");
  const saved = { id: "saved", name: "Original" };
  const renamed = { ...saved, name: "Renamed" };
  assert.equal(characterOf(saved), characterOf(renamed));
  assert.equal(readCharacter("golden-hour"), "crown");
  assert.equal(readCharacter("toString"), undefined);
  assert.equal(characterOf({ id: manager.id, character: "mug" }), "mug");
  const used = new Set(ws.bots.map(characterOf));
  const next = nextCharacters(ws.bots, 3);
  assert.equal(new Set(next).size, 3);
  assert.ok(next.every(id => !used.has(id)));
  const full = characterIds.map(character => ({ id: character, character }));
  assert.notEqual(nextCharacters(full)[0], "crown");
  assert.notEqual(nextCharacters([...full, { id: "extra", character: "cloud" }])[0], "cloud");
});

test("Each pet has unique art and a name that maps back to its saved Kit character", () => {
  assert.equal(characterIds.length, 24);
  assert.equal(botCharacters[characterOf({ id: controllerBotId })].name, "Drop");
  assert.equal(readCharacter("Burr"), "cat");
  assert.equal(readCharacter("Moon"), "ghost");
  const portraits = new Set<string>();
  for (const id of characterIds) {
    assert.equal(readCharacter(id), id);
    assert.equal(readCharacter(botCharacters[id].name), id);
    const file = readFileSync(`src/assets/team/portraits/${id}.webp`);
    assert.equal(file.toString("ascii", 8, 12), "WEBP");
    portraits.add(file.toString("base64"));
  }
  assert.equal(portraits.size, characterIds.length);
});

test("Every bot has one place: its teams, or the group for the rest", () => {
  const ws = initialWorkspace();
  assert.deepEqual(botTeams(ws).map(team => team.title), ["Bots"]);
  const daily = { ...newTask("demo:memory"), title: "Check memory", status: "done" as const };
  const storage = { ...newTask("demo:disk"), title: "Check space" };
  const disabled = { ...newTask("demo:updates"), title: "Update", status: "canceled" as const };
  ws.tasks.push(daily, storage, disabled);
  ws.routines.push(
    { ...newRoutine(daily.botId, daily.id), paused: true },
    { ...newRoutine(daily.botId, daily.id), nextAt: 20 },
    { ...newRoutine(daily.botId, daily.id), completed: true },
    { ...newRoutine(storage.botId, storage.id), nextAt: 30 },
    newRoutine(disabled.botId, disabled.id),
  );
  const schedules = botSchedules(ws, {
    "demo:focus": { unit: "focus.timer", title: "Focus", active: true, nextAt: 10 },
    "demo:updates": { unit: "update.timer", title: "Update", active: false },
  });
  assert.deepEqual(schedules.map(s => s.title), ["Focus", "Check memory", "Check space", "Check memory", "Update"]);
  const ops = saveTeam(ws, { op: "team-save", name: "Ops", members: ["demo:focus", "demo:memory"].map(botId => ({ botId, research: false })) }).workspace;
  const shared = saveTeam(ops, { op: "team-save", name: "QA", members: ["demo:focus", "demo:updates"].map(botId => ({ botId, research: false })) }).workspace;
  for (const id of [controllerBotId, doctorBotId, settingsBotId]) assert.throws(() => saveTeam({ ...ws, bots: [...ws.bots, { ...newBot(), id }] },
    { op: "team-save", name: "Odd", members: ["demo:focus", id].map(botId => ({ botId, research: false })) }), /do not join teams/);
  const [first, second, rest] = botTeams(shared);
  assert.deepEqual([first.title, second.title, rest.title], ["Ops", "QA", "On their own"]);
  assert.ok(first.botIds.includes("demo:focus") && second.botIds.includes("demo:focus") && !rest.botIds.includes("demo:focus"));
  assert.equal(new Set([first, second, rest].flatMap(team => team.botIds)).size, shared.bots.length - 1);
  assert.ok(![first, second, rest].some(team => team.botIds.includes(controllerBotId)));
});

const thread = (id: string, botId: string, title: string, at = 0) => ({
  id, botId, title, draft: "", files: [],
  messages: at ? [{ id: id + "-m", role: "bot" as const, text: "Done.", at }] : [],
});

test("The bots list is one row per bot, with its chats nested and team chats in their own group", () => {
  const ws = initialWorkspace();
  ws.threads.push(thread("storage-second", "demo:disk", "Second look", 5));
  ws.threads.push(thread("memory-home", "demo:memory", "Home Chat", 9));
  ws.teams = [{ id: "team-docs", name: "Docs", members: [{ botId: "demo:memory", research: false }], replies: [], cleanupMinutes: 0,
    posts: [{ id: "post-1", at: 12, kind: "owner", text: "Ship the guide." }] }];
  const sections = botSections(ws, {});
  assert.deepEqual(sections.bots.map(row => row.bot.id).sort(), ws.bots.map(bot => bot.id).sort());
  assert.equal(new Set(sections.bots.map(row => row.bot.id)).size, ws.bots.length);
  assert.deepEqual(sections.teams.map(team => team.name), ["Docs"]);
  const disk = sections.bots.find(row => row.bot.id === "demo:disk")!;
  assert.deepEqual(disk.chats.map(chat => chat.title), ["Storage review", "Second look"]);
  assert.ok(!sections.teams.some(team => team.name === "Storage review"));
  assert.equal(disk.needsYou, false);
  assert.equal(sections.bots.filter(row => row.needsYou).length, 0);
});

test("A row shows one muted line with a relative time, and the amber dot only when the bot needs you", () => {
  const ws = initialWorkspace();
  const now = Date.now();
  ws.threads.push({ ...thread("storage-second", "demo:disk", "Second look"), messages: [{ id: "old", role: "bot", text: "Two folders are large.", at: now - 3 * 3_600_000 }] });
  const approval = { id: "ap-1", action: "tool" as const, target: "Downloads", origin: { kind: "bot" as const, id: "storage-second", title: "Second look" } };
  const asked = botSections({ ...ws, teams: [] }, { approvals: [approval], now });
  const disk = asked.bots.find(row => row.bot.id === "demo:disk")!;
  assert.equal(disk.needsYou, true);
  assert.equal(asked.bots.filter(row => row.needsYou).length, 1);
  assert.match(disk.line, /Downloads/);
  assert.match(`${disk.line} ${disk.ago}`, /3h$/);
  const quiet = botSections(ws, { now });
  assert.ok(quiet.bots.every(row => !row.needsYou));
  assert.ok(quiet.bots.every(row => row.line.trim().length > 0));
});

test("A bot row leads with what its chat is about and the latest reply comes second", () => {
  const ws = initialWorkspace();
  const now = Date.now();
  const reply = "I now have a clear picture. Let me check the bar config next.";
  ws.threads.push({ ...thread("doctor-bar", "demo:disk", "My bar disappeared after an update."),
    messages: [{ id: "q", role: "user", text: "My bar disappeared after an update.", at: now - 60_000 }, { id: "a", role: "bot", text: reply, at: now - 30_000 }] });
  ws.selectedThreads["demo:disk"] = "doctor-bar";
  const row = botSections(ws, { now }).bots.find(item => item.bot.id === "demo:disk")!;
  assert.ok(row.line.startsWith("My bar disappeared after an update."), row.line);
  assert.ok(row.line.endsWith(reply), "the reply is still there, second: " + row.line);
  // A chat that has no name of its own yet reads as the reply alone, as before.
  ws.threads.find(item => item.id === "doctor-bar")!.title = "New conversation";
  assert.equal(botSections(ws, { now }).bots.find(item => item.bot.id === "demo:disk")!.line, reply);
});

test("A weekly routine is named once in a month and then shows as its time", () => {
  const day = (n: number) => new Date(2026, 11, n);
  const friday = { key: "report" }, daily = { key: "pulse" };
  const days = [7, 8, 9, 10, 11, 12, 13, 14, 15, 16].map(n => ({ date: day(n), planned: n === 11 || n === 18 || n === 12 ? [friday] : [daily] }));
  const repeats = repeatedRuns(days);
  assert.equal(repeats.has("2026-12-11|report"), false, "the first run keeps its name");
  assert.equal(repeats.has("2026-12-12|report"), true, "the next one is a short mark");
  assert.equal(repeats.has("2026-12-08|pulse"), true);
  assert.equal(repeats.has("2026-12-07|pulse"), false);
});

test("A routine run says so on the row, a chat does not", () => {
  const ws = initialWorkspace();
  ws.tasks[0] = { ...ws.tasks[0], status: "working" };
  assert.equal(botSections(ws, {}).bots.find(row => row.bot.id === "demo:disk")!.run, "chat");
  ws.routines.push(newRoutine("demo:disk", ws.tasks[0].id));
  const routine = botSections(ws, {}).bots.find(row => row.bot.id === "demo:disk")!;
  assert.equal(routine.run, "routine");
  assert.match(routine.line, /^Routine/);
});

test("The header counts the routines that can run, and a week out it gives a date", () => {
  const ws = initialWorkspace();
  const bot = ws.bots.find(row => row.id === "demo:disk")!;
  const day = 86_400_000, now = Date.now();
  const week = new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });
  const dated = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const step = (id: string, status: Task["status"]) => ({ ...newTask("demo:disk"), id, botId: "demo:disk", title: id, status });
  const live = step("run me", "planned"), dead = step("took it back", "canceled");
  ws.tasks.push(live, dead);
  ws.routines.push(
    { ...newRoutine("demo:disk", live.id), nextAt: now + 2 * day },
    { ...newRoutine("demo:disk", dead.id), nextAt: now + day },
    { ...newRoutine("demo:disk", "no such task"), nextAt: now + day },
    { ...newRoutine("demo:memory", live.id), nextAt: now + day, goalId: "goal-1" },
  );
  // The system timer runs sooner than the routine. It is not a routine, so the header must not name it.
  const timers = { "demo:disk": { unit: "focus.timer", title: "Focus", active: true, nextAt: now + day } };
  assert.equal(runNote(ws, bot, undefined, timers).note, `1 routine, next ${week.format(now + 2 * day)}`);
  assert.deepEqual(botSchedules(ws, timers).filter(row => row.kind === "routine").map(row => row.title), ["run me"]);
  ws.routines[0] = { ...ws.routines[0], nextAt: now + 10 * day };
  assert.equal(runNote(ws, bot, undefined, timers).note, `1 routine, next ${dated.format(now + 10 * day)}`);
});

test("A paused bot says paused in the header, never a next run", () => {
  const ws = initialWorkspace();
  const bot = ws.bots.find(row => row.id === "demo:disk")!;
  const task = { ...newTask("demo:disk"), id: "nightly", title: "Check space", status: "planned" as const };
  ws.tasks.push(task);
  ws.routines.push({ ...newRoutine("demo:disk", task.id), nextAt: Date.now() + 3_600_000 });
  assert.match(runNote(ws, bot).note, /^1 routine, next /);
  const paused = runNote(ws, { ...bot, paused: true });
  assert.equal(paused.note, "1 routine, paused");
  assert.ok(!paused.title.includes("next"), paused.title);
});

test("A row's time belongs to the thing its line describes", () => {
  const ws = initialWorkspace();
  const now = Date.now();
  ws.threads[0] = { ...ws.threads[0], messages: [{ id: "old", role: "bot", text: "Two folders are large.", at: now - 4 * 86_400_000 }] };
  ws.tasks[0] = { ...ws.tasks[0], status: "working", running: { at: now - 2 * 3_600_000, threadId: "storage-review" } };
  const row = botSections(ws, { now }).bots.find(item => item.bot.id === "demo:disk")!;
  assert.match(row.line, /is working/);
  assert.equal(row.ago, "2h");
});

test("A bot answering in a plain chat reads as working, and a paused bot stays visible", () => {
  const ws = initialWorkspace();
  const now = Date.now();
  ws.threads.push(thread("disk-live", "demo:disk", "Second look", now - 60_000));
  const row = botSections(ws, { working: ["disk-live"], now }).bots.find(item => item.bot.id === "demo:disk")!;
  assert.equal(row.working, true);
  assert.match(row.line, /^Working/);
  assert.equal(botSections(ws, { working: ["disk-live"], now }).bots.find(item => item.bot.id === "demo:memory")!.working, false);
  const held = {
    ...ws,
    bots: ws.bots.map(bot => bot.id === "demo:disk" ? { ...bot, paused: true } : bot),
    tasks: ws.tasks.map(task => task.id === "downloads-pass" ? { ...task, status: "working" as const } : task),
  };
  const job = botSections(held, { now }).bots.find(item => item.bot.id === "demo:disk")!;
  assert.match(job.line, /is working/);
  assert.match(job.line, /Paused/);
});

test("The header never promises the screen: the renderer cannot see whether the Ryoku agent is live", () => {
  const ws = initialWorkspace();
  const on = { ...ws, preferences: { ...ws.preferences, ryoku: { ...ws.preferences.ryoku, agentDesktop: true } } };
  const bot = ws.bots.find(row => row.id === "demo:disk")!;
  assert.doesNotMatch(runNote(on, bot).title, /screen control asks|look at the screen/i);
});

test("A chat with its own access is described by that access, and its routines by the bot's", () => {
  const ws = initialWorkspace();
  const bot = ws.bots.find(row => row.id === "demo:disk")!;
  const chat = { id: "c-quiet", botId: bot.id, title: "Careful chat", draft: "", files: [], messages: [], permission: "read-only" as const };
  const head = runNote(ws, bot, chat);
  assert.equal(head.use, "reads files and searches the web");
  assert.match(head.title, /Chat: reads files/);
  assert.match(head.title, /Routine: runs on its own\. Runs commands/);
  const strict = { ...bot, permission: "read-only" as const };
  const open = runNote(ws, strict, { ...chat, permission: "full" as const });
  assert.equal(open.use, "runs commands and searches the web");
  assert.match(open.title, /Chat: runs commands/);
  assert.match(open.title, /Routine: runs on its own\. Reads files/);
});

test("The controller line matches the controller kit: no shell, no web, no screen", () => {
  for (const permission of ["full", "ask", "read-only"] as Permission[]) {
    const kit = botKit(botRun(true, false, true, false), permission);
    assert.equal(kit.shell, false, `controller shell ${permission}`);
    assert.equal(kit.web, false, `controller web ${permission}`);
    assert.equal(kit.screen, "off", `controller screen ${permission}`);
    for (const run of ["chat", "routine"] as const) {
      const said = runWords({ id: controllerBotId, permission } as Bot, run);
      assert.match(said, /plans the steps/);
      assert.ok(!/command|shell|web|screen/i.test(said), said);
    }
  }
  // The same for the Settings bot, which holds one app's tools and no shell or web.
  const settingsKit = botKit("app", "full");
  assert.deepEqual([settingsKit.builtins, settingsKit.shell, settingsKit.web], ["none", false, false]);
  assert.doesNotMatch(runWords({ id: settingsBotId, permission: "full" } as Bot, "chat"), /commands|web|files/);
  const head = runNote({ ...initialWorkspace(), selectedBot: controllerBotId }, { id: controllerBotId, permission: "full" } as Bot);
  assert.match(head.use, /plans the steps/);
  assert.ok(!/commands|searches the web|screen/i.test(head.title), head.title);
});

test("Run words come from the kit's own grants, so a row never promises more than a turn can do", () => {
  for (const permission of ["full", "ask", "read-only"] as Permission[]) {
    const chat = botKit(botRun(false, false, true, false), permission);
    const said = chatWords(permission, true);
    assert.equal(/command/.test(said), chat.shell, `chat command ${permission}`);
    assert.equal(said.includes("before each command"), chat.approvalUi && permission !== "full", `chat approval ${permission}`);
    assert.equal(said.includes("web"), chat.web, `chat web ${permission}`);
    assert.equal(/screen/i.test(said), chat.screen === "ask", `chat screen ${permission}`);
    assert.ok(!/screen/i.test(chatWords(permission)), `screen without the desktop ${permission}`);
    const own = botKit(botRun(false, false, false, false), permission);
    const ran = routineWords(permission);
    assert.equal(/command/.test(ran), own.shell, `routine shell ${permission}`);
    assert.equal(ran.includes("web"), own.web, `routine web ${permission}`);
    assert.match(ran, /never the screen/);
    assert.equal(own.screen, "off");
    assert.match(ran, /^Routine:/);
    assert.match(said, /^Chat:/);
    assert.ok(!/ and [A-Z]/.test(ran), ran);
  }
});

test("A routine result names the tools it used and the ones it was never given", () => {
  const full = { permission: "full" } as Bot, quiet = { permission: "read-only" } as Bot;
  const used = [{ kind: "tool", name: "bash", state: "complete" }, { kind: "tool", name: "web_search", state: "complete" },
    { kind: "tool", name: "read", state: "error" }];
  assert.equal(runResult(full, used), "Ran a command, searched the web. A step failed. Runs alone: no screen control, nobody is there to answer.");
  assert.match(runResult(quiet), /^Runs alone: no commands, this bot reads only; no screen control/);
  assert.match(runResult(full, [{ kind: "reasoning", name: "think", state: "complete" }]), /^Runs alone:/);
});

test("Setup says what an Ask bot cannot do in a routine, and Full bots get no warning", () => {
  const ask = { permission: "ask" } as Bot, full = { permission: "full" } as Bot, quiet = { permission: "read-only" } as Bot;
  assert.match(routineLimit(ask), /asks before each command.*nobody is there.*files and search the web/);
  assert.match(routineLimit(quiet), /reads only/);
  assert.equal(routineLimit(full), "");
  assert.match(runResult(ask), /no commands, it asks first and nobody is there to answer/);
});

test("A goal says its status in plain words, with no bare fraction", () => {
  const goal = { id: "g", teamId: "t", title: "Ship", brief: "", dueAt: 0, pace: "now" as const, turns: 10,
    web: false, members: [], createdAt: 0, status: "paused" as const, usage: { turns: 1, tokens: 1, dollars: 0 } };
  const steps = ["done", "done", "working", "planned"].map((status, i) => ({
    id: `s${i}`, botId: "b", title: `Step ${i}`, detail: "", status: status as Task["status"], threadId: "",
    assignment: { goalId: "g", phase: "Build", research: false, criteria: "", attempts: 0 },
  }));
  assert.equal(goalProgress(goal, steps), "Paused, 2 of 4 steps done");
  assert.equal(goalProgress({ ...goal, status: "done" }, steps), "Completed, 2 of 4 steps done");
  assert.equal(goalProgress({ ...goal, status: "active" }, []), "Planning, no steps yet");
  assert.ok(!goalProgress(goal, steps).includes("/"));
  // A step Controller took back leaves the count, and one word names it in the list and the header.
  const dead = [...steps, { ...steps[0], id: "s4", status: "canceled" as const }];
  assert.equal(goalProgress(goal, dead), "Paused, 2 of 4 steps done");
  assert.ok(!/accepted/i.test(goalProgress(goal, dead)));
  const nearly = [{ ...steps[2], status: "done" as const }, steps[0], steps[1], { ...steps[3], status: "canceled" as const }];
  assert.equal(goalProgress(goal, nearly), "Paused, 3 of 3 steps done");
  assert.equal(goalProgress(goal, [{ ...steps[0], status: "canceled" as const }]), "Paused, no steps yet");
});

test("a scheduled answer is marked with the routine the owner named", () => {
  assert.equal(scheduleMark("Check nightly builds"), "From schedule: Check nightly builds");
  assert.equal(scheduleMark(), "From schedule", "a run saved before the name existed still says where it came from");
});

test("a Run now answer is marked Run now, not From schedule", () => {
  assert.equal(runMark("manual", "Check nightly builds"), "Run now: Check nightly builds");
  assert.equal(runMark("scheduled", "Check nightly builds"), "From schedule: Check nightly builds");
  assert.equal(runMark("scheduled"), "From schedule");
  assert.equal(runMark("manual"), null, "a plain manual message carries no mark");
  assert.equal(runMark(undefined), null);
});

test("a held bot names itself and the way out", () => {
  assert.equal(pausedRunWords("Otto"), "Otto is paused. Resume it to run this now.");
});
