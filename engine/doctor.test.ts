import { strict as assert } from "node:assert";
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test, { after } from "node:test";

const root = await mkdtemp(join(tmpdir(), "ryoni-doctor-"));
process.env.RYONI_ENGINE_HOME = join(root, "engine");
process.env.XDG_STATE_HOME = join(root, "state");
process.env.XDG_RUNTIME_DIR = join(root, "run");
process.env.PATH = join(root, "bin") + delimiter + process.env.PATH;
const { doctorAvailable, doctorFindings, doctorRequest, doctorTool, runRepair, withDoctor } = await import("./src/integrations/ryoku/doctor");
const { answerConversationApproval, pendingConversationApprovals } = await import("./src/conversation-approvals");
const { answerSecretRequest } = await import("./src/secret-requests");
const { initialWorkspace, normalizeWorkspace } = await import("../desktop/src/fixtures");
const { doctorBotId, ryoniDefault } = await import("../desktop/src/model");
const { doctorSaved, doctorStart, newDoctor } = await import("../desktop/src/integrations/ryoku/doctor-bot");
const { followsDesktop, defaultRyokuPreferences, patchRyokuPreferences, ryokuCompanionOffer, ryokuDesktopConsent, ryoportConsent, ryokuChangeConsent } = await import("../desktop/src/integrations/ryoku/ryoku-native-api");
after(() => rm(root, { recursive: true, force: true }));

// Stands in for `ryoku doctor`: one finding, whose repair wants the password "open sesame".
await Promise.all(["bin", "state/ryoku", "run"].map(name => mkdir(join(root, name), { recursive: true })));
const finding = { id: "boot-images", name: "boot images", status: "todo", detail: "one image is stale" };
await writeFile(join(root, "bin/ryoku"), `#!/usr/bin/env bash
case "$*" in
  "agent manifest") [ -e "${root}/live" ] && echo '{"version":1,"live":true,"operations":[]}' || echo '{"version":1,"live":false,"operations":[]}';;
  *--json*) echo '[${JSON.stringify(finding)}]';;
  *--events*)
    echo '{"event":"password"}'; again=false
    while IFS= read -r p; do
      [ "$p" = "open sesame" ] && { echo '{"event":"line","text":"rebuilt"}'; echo '{"event":"finding","finding":${JSON.stringify({ ...finding, status: "fixed" })}}'; echo '{"event":"done","ok":true}'; exit; }
      [ -z "$p" ] && { echo '{"event":"finding","finding":${JSON.stringify({ ...finding, status: "warn" })}}'; echo '{"event":"done","ok":true}'; exit; }
      echo '{"event":"password","again":true}'
    done;;
esac
`, { mode: 0o755 });
const origin = { id: "t1", title: "Doctor", kind: "bot" as const };
const asked = async (action: string) => {
  for (let turn = 0; turn < 200; turn++) {
    const row = pendingConversationApprovals().find(item => item.action === action);
    if (row) return row;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error(`${action} was never asked`);
};

test("Settings opens allowed pages through the shell, including from Doctor", async () => {
  const { ryoportRequest } = await import("./src/integrations/ryoku/ryoport");
  const log = join(root, "settings.log");
  await writeFile(join(root, "bin/ryoku-shell"), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\n`, { mode: 0o755 });
  const tool = doctorTool(() => origin, () => false);
  const signal = new AbortController().signal;
  const { forgetRyokuManifest } = await import("./src/integrations/ryoku/ryoku-agent");
  // Without a desktop session the shell would exit 0 and show nothing, so the chip must hear a no.
  await assert.rejects(ryoportRequest({ op: "ryoku-settings", page: "style" }, false), /running Ryoku desktop session/);
  assert.equal(await readFile(log, "utf8").catch(() => ""), "");
  await writeFile(join(root, "live"), "");
  forgetRyokuManifest();
  await ryoportRequest({ op: "ryoku-settings", page: "style" }, false);
  await tool.run({ action: "settings", page: "displays" }, signal);
  await assert.rejects(tool.run({ action: "settings", page: "constructor" }, signal), /Choose a Ryoku Settings page/);
  await writeFile(join(root, "bin/ryostore-app"), `#!/bin/sh\nprintf '%s\\n' "Store args:$#" >> '${log}'\n`, { mode: 0o755 });
  await ryoportRequest({ op: "ryoku-settings", page: "ryostore" }, false);
  for (let i = 0; !(await readFile(log, "utf8")).includes("Store args:") && i < 50; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(await readFile(log, "utf8"), "hub open style\nhub open displays\nStore args:0\n");
});

test("the desktop's colours come from the files its shell writes, and a change reaches two readers", async t => {
  const { createRyokuWatch, forgetRyokuNative } = await import("./src/integrations/ryoku/ryoku-native");
  const { ryokuColours } = await import("./src/integrations/ryoku/ryoku-colours");
  const base = join(root, "colours"), config = join(base, "config/ryoku"), cache = join(base, "cache/ryoku");
  await Promise.all([config, cache].map(folder => mkdir(folder, { recursive: true })));
  const before = [process.env.XDG_CONFIG_HOME, process.env.XDG_CACHE_HOME];
  process.env.XDG_CONFIG_HOME = join(base, "config");
  process.env.XDG_CACHE_HOME = join(base, "cache");
  t.after(() => ["XDG_CONFIG_HOME", "XDG_CACHE_HOME"].forEach((key, i) => { if (before[i] === undefined) delete process.env[key]; else process.env[key] = before[i]; }));
  const put = (name: string, value: unknown) => writeFile(join(name === "colors" ? cache : config, `${name}.json`), typeof value === "string" ? value : JSON.stringify(value));

  // No file yet, or a broken one, is Ryoku as it ships: its signature colours, dark.
  const shipped = await ryokuColours();
  assert.deepEqual({ ...shipped, accent: "" }, { design: "lithic", dark: true, reduceMotion: false, surface: "#161514", accent: "" });
  await put("shell", "{ not json");
  assert.deepEqual(await ryokuColours(), shipped);

  await put("matugen", { mode: "light" });
  assert.deepEqual(await ryokuColours(), { ...shipped, dark: false, surface: "#f0eeec" });

  // Colours from the wallpaper: the palette the desktop made of it, light or dark by its own surface.
  await put("shell", { theme: { design: "material", colours: "wallpaper", motion: { reduce: true } } });
  await put("colors", { surface: "#fbf8ff", primary: "#4A5A92ff" });
  assert.deepEqual(await ryokuColours(), { design: "material", dark: false, reduceMotion: true, surface: "#fbf8ff", accent: "#4a5a92" });
  // A named palette wins over the picture.
  await put("shell", { theme: { design: "material", colours: "wallpaper" }, themePalette: { surface: "#1a1b26", primary: "#7aa2f7" } });
  assert.deepEqual(await ryokuColours(), { design: "material", dark: true, reduceMotion: false, surface: "#1a1b26", accent: "#7aa2f7" });
  // With the wallpaper switched off, the picture's palette must not leak in.
  await put("shell", { theme: { colours: "wallpaper" } });
  await put("theme", { followWallpaper: false });
  assert.equal((await ryokuColours()).surface, "#161514");

  await writeFile(join(root, "bin/ryoku-shell"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  await writeFile(join(root, "bin/ryoport"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  forgetRyokuNative();
  const watch = createRyokuWatch(60_000);
  const seen: string[][] = [[], []];
  for (const list of seen) t.after(watch(status => { if (status.colours) list.push(status.colours.surface); }));
  const until = async (surface: string) => { for (let i = 0; seen.some(list => list.at(-1) !== surface) && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 20)); };
  await until("#161514");
  await put("theme", { followWallpaper: true });
  await until("#fbf8ff");
  assert.deepEqual(seen.map(list => list.at(-1)), ["#fbf8ff", "#fbf8ff"], "the slow check is a minute away, so the file change told them");
});

test("light or dark follows the system until someone has picked", () => {
  const load = (theme: "dark" | "light", preferences: object) => normalizeWorkspace({ ...initialWorkspace(), theme, preferences } as never)!.preferences.systemTheme;
  assert.equal(load("dark", {}), true, "dark was only the default");
  assert.equal(load("light", {}), false);
  assert.equal(load("dark", { ryoku: { native: false, machines: false, agentDesktop: false } }), false, "dark picked over Ryoku's look");
  assert.equal(load("dark", { systemTheme: false }), false);
  assert.equal(load("light", { systemTheme: true }), true);
});

test("engine chat notifications are plain, clickable and respect alert settings", async t => {
  const { chatNotifications } = await import("./src/chat-notifications");
  const notes = join(root, "notifications.log"), opened = join(root, "opened.log");
  const read = (path: string) => readFile(path, "utf8").catch(() => "");
  await writeFile(join(root, "bin/notify-send"), `#!/bin/sh\nprintf '%s\\n' "$@" >> '${notes}'\nprintf '%s\\n' open\n`, { mode: 0o755 });
  await writeFile(join(root, "bin/ryoku-ryoni"), `#!/bin/sh\nprintf '%s\\n' "$@" >> '${opened}'\n`, { mode: 0o755 });
  let mode: import("../desktop/src/model").AlertMode = "off";
  const alerts = chatNotifications(true, () => mode);
  t.after(() => alerts.close());
  const link = { kind: "bot", botId: "bot-one", id: "thread-one" } as const;
  alerts.send(link, "finished");
  mode = "both";
  alerts.view(link.id);
  alerts.send(link, "finished");
  alerts.view();
  alerts.send({ ...link, id: "bad?message=text" }, "finished");
  alerts.send(link, "finished");
  alerts.send(link, "finished");
  for (let i = 0; !await read(opened) && i < 50; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(await read(opened), "ryoni://bot/bot-one/thread-one\n");
  assert.deepEqual((await read(notes)).trimEnd().split("\n"), ["--app-name=Ryoni", "--expire-time=30000", "-A", "open=Open chat",
    "--hint=boolean:suppress-sound:true", "--", "A chat finished"]);
  alerts.send(link, "attention");
  for (let i = 0; !(await read(notes)).includes("A chat needs you") && i < 50; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.match(await read(notes), /--\nA chat needs you\n$/);
});

test("file handoff uses fixed Ryoku roles and stays in the chat folder", async () => {
  const { resultFile } = await import("./src/result-file");
  const { ryoku } = await import("./src/integrations/ryoku");
  const folder = join(root, "project");
  const log = join(root, "apps.log");
  await writeFile(join(root, "bin/ryoku-app"), `#!/bin/sh\nprintf '%s\\n' "$@" >> '${log}'\n`, { mode: 0o755 });
  await mkdir(folder);
  const file = join(folder, "report with spaces.md");
  await writeFile(file, "# Report\n");
  await writeFile(join(folder, ".hidden"), "private");
  await writeFile(join(root, "outside"), "outside");
  await symlink(join(root, "outside"), join(folder, "link"));
  for (const unsafe of ["../outside", "link", ".hidden", ".", "missing", "a\0b"]) assert.equal(await resultFile(folder, unsafe), undefined);
  const path = await resultFile(folder, "report with spaces.md");
  assert.equal(path, await realpath(file));
  assert.equal(await ryoku.openFile(path!, "files"), true);
  const read = () => readFile(log, "utf8").catch(() => "");
  for (let i = 0; !(await read()).includes(folder) && i < 50; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(await ryoku.openFile(path!, "editor"), true);
  for (let i = 0; !(await read()).includes(file) && i < 50; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(await read(), `files\n--\n${folder}\neditor\n--\n${file}\n`);
  const programs = process.env.PATH;
  try {
    process.env.PATH = folder;
    assert.equal(await ryoku.openFile(path!, "editor"), false, "no app role to use");
  } finally { process.env.PATH = programs; }
});

test("a file outside the chat folder opens only when the bot read or wrote it", async () => {
  const { resultFile, touchedFiles } = await import("./src/result-file");
  const folder = join(root, "chat-folder");
  const elsewhere = join(root, "elsewhere");
  await mkdir(folder);
  await mkdir(join(elsewhere, ".dot"), { recursive: true });
  const found = join(elsewhere, "found.md"), untouched = join(elsewhere, "untouched.md"), hidden = join(elsewhere, ".dot", "x.md");
  for (const file of [found, untouched, hidden]) await writeFile(file, "x");
  await symlink(found, join(elsewhere, "link.md"));
  const touched = touchedFiles([{ activity: [{ touched: found }, { children: [{ touched: hidden }, { touched: join(elsewhere, "link.md") }] }] }]);
  assert.equal(await resultFile(folder, found, touched), await realpath(found));
  assert.equal(await resultFile(folder, found), undefined, "nothing touched, nothing opens");
  assert.equal(await resultFile(folder, untouched, touched), undefined, "never touched");
  assert.equal(await resultFile(folder, hidden, touched), undefined, "dot folder");
  assert.equal(await resultFile(folder, join(elsewhere, "link.md"), touched), undefined, "a link out");
  assert.equal(await resultFile(folder, elsewhere, new Set([elsewhere])), undefined, "folders are not files");
  let reads = 0;
  const lazy = async () => { reads++; return touched; };
  const inside = join(folder, "mine.md");
  await writeFile(inside, "x");
  assert.equal(await resultFile(folder, inside, lazy), await realpath(inside));
  assert.equal(reads, 0, "a file inside the folder never reads the transcript");
  assert.equal(await resultFile(folder, found, lazy), await realpath(found));
  assert.equal(reads, 1);
});

test("Doctor is added once, and stays away after the owner deletes it", async () => {
  assert.equal(await doctorAvailable(), true);
  const first = withDoctor(initialWorkspace())!;
  assert.equal(first.bots.filter(bot => bot.id === doctorBotId).length, 1);
  const doctor = first.bots.find(bot => bot.id === doctorBotId)!;
  assert.equal(doctor.provider, "auto");
  // Every change Doctor makes has to reach the owner as an approval card, so it never starts at Full.
  assert.equal(doctor.permission, "ask", "Doctor ships on Ask access");
  assert.equal(normalizeWorkspace({ ...first, bots: first.bots.map(bot => bot.id === doctorBotId ? { ...bot, permission: "full" } : bot) })!
    .bots.find(bot => bot.id === doctorBotId)?.permission, "full", "an owner's Full choice for Doctor stays Full");
  assert.match(doctor.systemPrompt, /report evidence action/);
  assert.doesNotMatch(doctor.systemPrompt, /ryoku doctor --report/);
  assert.doesNotMatch(doctor.systemPrompt, /ryoni_doctor/, "tool names stay out of Doctor's prompt");
  // A free model once answered "the full system check (`ryoni-doctor check`)": the rule covered only what it ran.
  assert.match(doctor.systemPrompt, /what you will do next in plain words/, "plain words cover the next step too");
  assert.match(doctor.systemPrompt, /Never name your tools or their actions, not even in brackets/);
  assert.equal(withDoctor(first), undefined);
  const gone = normalizeWorkspace({ ...first, bots: first.bots.filter(bot => bot.id !== doctorBotId) })!;
  assert.equal(withDoctor(gone), undefined);
  assert.ok(withDoctor(gone, true)!.bots.some(bot => bot.id === doctorBotId));
});

test("the look follows Ryoku, the legacy off is repaired once, and the other switches are left alone", () => {
  const fresh = initialWorkspace();
  // The file format stays at 2, so a released Ryoni still reads what this build saves.
  assert.equal(fresh.version, 2);
  // A new workspace names all three switches, so the engine and Settings agree from the first start.
  assert.deepEqual(fresh.preferences.ryoku, defaultRyokuPreferences);
  assert.equal(followsDesktop(fresh.preferences.ryoku), true);
  assert.deepEqual(fresh.preferences.sharedModel, ryoniDefault);
  const existing = normalizeWorkspace({ ...fresh, preferences: {} })!;
  assert.equal(existing.preferences.ryoku?.native, true);
  assert.equal(existing.preferences.ryoku?.machines, false, "a saved workspace with no Ryoport choice stays off");
  assert.equal(existing.preferences.ryoku?.agentDesktop, false, "a saved workspace with no desktop control choice stays off");
  assert.equal(existing.ryokuDefaults, 1, "the one-time look repair is marked");
  assert.deepEqual(existing.preferences.sharedModel, ryoniDefault);
  // Builds before this one wrote `native: false` into every workspace they loaded, so a stored
  // off cannot be told apart from the default. Only the look is repaired; desktop control and
  // Ryoport are permissions and keep their stored value, and the first chat screen offers them.
  const legacy = normalizeWorkspace({ ...fresh, preferences: {
    ryoku: { native: false, machines: false, agentDesktop: false },
  } })!;
  assert.equal(legacy.version, 2);
  assert.equal(legacy.ryokuDefaults, 1);
  assert.equal(legacy.preferences.ryoku?.native, true);
  assert.equal(legacy.preferences.ryoku?.machines, false);
  assert.equal(legacy.preferences.ryoku?.agentDesktop, false);
  assert.equal(followsDesktop(legacy.preferences.ryoku), true);
  const first = normalizeWorkspace({ ...fresh, version: 1, preferences: {
    ryoku: { native: false, machines: false, agentDesktop: false },
  } })!;
  assert.equal(first.preferences.ryoku?.native, true);
  assert.equal(first.preferences.ryoku?.agentDesktop, false);
  // Once marked, the look belongs to the owner and a stored off is respected.
  const chosen = { harness: "ryoni", provider: "pool", model: "free" };
  const saved = normalizeWorkspace({ ...fresh, ryokuDefaults: 1, preferences: {
    sharedModel: chosen, ryoku: { ...defaultRyokuPreferences, native: false, machines: false, agentDesktop: false },
  } })!;
  assert.equal(followsDesktop(saved.preferences.ryoku), false);
  assert.equal(saved.preferences.ryoku?.native, false);
  assert.equal(saved.preferences.ryoku?.machines, false);
  assert.equal(saved.preferences.ryoku?.agentDesktop, false);
  assert.equal(saved.preferences.sharedModel.model, "free");
  assert.equal(saved.preferences.sharedModel.provider, chosen.provider);
  assert.equal(saved.preferences.sharedModel.harness, chosen.harness);
});

test("a workspace saved by this build is still read by a released Ryoni", () => {
  const saved = normalizeWorkspace(initialWorkspace())!;
  // Released builds (unstable-dev desktop/src/fixtures.ts) load a workspace only when it passes
  // this gate, and they throw "Ryoni could not read the saved workspace." otherwise, which
  // stops the engine at startup. Everything this branch adds sits in fields they pass through.
  const passes = [1, 2].includes(saved.version) && Array.isArray(saved.bots)
    && [saved.threads, saved.tasks, saved.routines, saved.runs, saved.approvals].every(Array.isArray)
    && !!saved.selectedThreads && ["dark", "light"].includes(saved.theme);
  assert.ok(passes, `a released Ryoni would refuse version ${saved.version}`);
  // The old normalizer rebuilds preferences.ryoku, so a marker kept inside it would be lost on
  // a round-trip through an older engine. Top-level fields survive its `...state` spread.
  assert.equal(saved.ryokuDefaults, 1);
  const olderEngine = { ...saved };
  delete olderEngine.preferences.ryoku;
  assert.equal(normalizeWorkspace(olderEngine)!.ryokuDefaults, 1, "an older engine keeps the marker and does not repair twice");
});

test("a Settings choice answers the companion offer", () => {
  const host = { shell: true, desktop: true, ryoport: "1.0" };
  const changed = patchRyokuPreferences(initialWorkspace(), { agentDesktop: false });
  assert.deepEqual(ryokuCompanionOffer(changed, host), { agentDesktop: false, machines: false }, "turning desktop control off must not offer it again");
  assert.equal(patchRyokuPreferences(initialWorkspace(), { machines: false }).ryokuInvite, 1);
});

test("an integration edit against an older engine repairs the look unless explicitly overridden", () => {
  // A 0.4.0-style write rebuilds Ryoku switches but preserves unknown workspace fields.
  const oldWrite = (state: ReturnType<typeof initialWorkspace>) => ({ ...state, preferences: { ...state.preferences, ryoku: {
    native: state.preferences.ryoku?.native === true, machines: state.preferences.ryoku?.machines === true,
    agentDesktop: state.preferences.ryoku?.agentDesktop === true,
  } } });
  const legacy = oldWrite({ ...initialWorkspace(), preferences: { ...initialWorkspace().preferences, ryoku: undefined } });
  const saved = oldWrite(patchRyokuPreferences(legacy, { machines: true }));
  assert.equal(normalizeWorkspace(saved)?.preferences.ryoku?.native, true, "an old-engine integration edit must not freeze the legacy look off");
  assert.equal(normalizeWorkspace(oldWrite(patchRyokuPreferences(legacy, { native: false })))?.preferences.ryoku?.native, false);
});

test("the card only offers off switches available on this host", () => {
  const state = patchRyokuPreferences(initialWorkspace(), { machines: false, agentDesktop: false });
  const unanswered = { ...state, ryokuInvite: undefined };
  assert.deepEqual(ryokuCompanionOffer(unanswered, { shell: true, desktop: true }), { agentDesktop: true, machines: false });
  assert.deepEqual(ryokuCompanionOffer(unanswered, { shell: true, desktop: false, ryoport: "1.0" }), { agentDesktop: false, machines: true });
  assert.deepEqual(ryokuCompanionOffer(unanswered, { shell: true }), { agentDesktop: false, machines: false });
});

test("the desktop consent names what the turn shares and what chats can read", async () => {
  const { describeRyokuDesktop, isScreenControl } = await import("./src/integrations/ryoku/ryoku-agent");
  const line = describeRyokuDesktop({ design: "lithic", dark: true, reduceMotion: false, surface: "#161514", accent: "#ce5e32" }, {
    outputs: [{ name: "fixture", width: 1920, height: 1200, activeWorkspace: "2", focused: true }],
    workspaces: [{ id: "2", output: "fixture", active: true }],
    windows: [1, 2, 3, 4, 5].map(i => ({ workspace: "2", appId: `app-${i}`, focusOrder: i, title: `Private title ${i}` })),
  })!;
  const apps = line.match(/in front: ([^.]+)\./)![1].split(", ").length;
  // The companion card and both Settings rows show these sentences, so they are pinned whole.
  assert.equal(ryokuDesktopConsent, "Chats see your look, displays, workspace number and the apps open on it, with no window titles. They can read window titles and ask to look at your screen when they need to.");
  assert.equal(ryokuChangeConsent, "Every change asks first, unless the chat has Full access.");
  assert.equal(ryoportConsent, "Chats can read your saved SSH servers (names and ports), virtual machines and containers when they need them.");
  assert.match(line, /Lithic look, dark\. 1 display \(fixture 1920x1200 focused\)\. workspace 2\. in front: app-1, app-2, app-3, app-4\./);
  assert.equal(apps, 4, "the turn shares the apps open on the workspace, and only their ids");
  assert.doesNotMatch(line, /Private title/, "a window title never rides with the turn");
  // The look operations are the ones the second sentence says a chat has to ask for.
  for (const operation of ["screen.capture", "screen.capture-output", "ui.snapshot", "screen.zoom"])
    assert.ok(isScreenControl(operation), `${operation} must go through the ask gate`);
});

test("a first engine start has the same integration switches as Settings", async () => {
  const { openStore } = await import("./src/store");
  const store = await openStore();
  const { ryoku, sharedModel } = store.read().workspace.preferences;
  assert.deepEqual(sharedModel, ryoniDefault);
  await store.write(({ workspace }) => ({ workspace, result: undefined }));
  assert.deepEqual(JSON.parse(await readFile(join(process.env.RYONI_ENGINE_HOME!, "workspace.json"), "utf8")).workspace.preferences.sharedModel,
    { provider: "auto", model: "" }, "an older Ryoni reads this as Ryoni Auto");
  assert.deepEqual((await openStore()).read().workspace.preferences.sharedModel, ryoniDefault);
  // engine/src/server.ts reads `=== true`, Settings reads `!== false`: an unset group disagreed.
  assert.equal(ryoku?.native, true);
  assert.equal(ryoku?.machines === true, true, "the engine offers Ryoport on a fresh install");
  assert.equal(ryoku?.agentDesktop === true, true, "the engine offers desktop control on a fresh install");
});

test("a repair asks, takes the password in a private card, and never returns it", async () => {
  const tool = doctorTool(() => origin, () => false);
  const job = tool.run({ action: "repair", id: "boot-images" }, new AbortController().signal);
  const approval = await asked("doctor");
  assert.deepEqual([approval.target, approval.detail], ["boot images", "one image is stale"]);
  answerConversationApproval(approval.id, true);
  await answerSecretRequest((await asked("secret")).id, { value: "wrong one" });
  const second = await asked("secret");
  assert.match(second.detail ?? "", /not accepted/);
  await answerSecretRequest(second.id, { value: "open sesame" });
  const said = String(await job);
  assert.equal(JSON.parse(said).repaired, true);
  assert.doesNotMatch(said, /sesame/);
});

test("a declined password, a read-only chat and a bad id change nothing", async () => {
  const signal = new AbortController().signal;
  assert.equal(JSON.parse(await runRepair("boot-images", async () => undefined, signal)).repaired, false);
  await assert.rejects(doctorTool(() => origin, () => true).run({ action: "repair", id: "boot-images" }, signal), /read-only/);
  await assert.rejects(doctorTool(() => origin, () => false).run({ action: "repair", id: "--dismiss" }, signal), /id of a finding/);
  await assert.rejects(doctorTool(() => origin, () => false).run({ action: "evidence", source: "service", unit: "--all" }, signal), /unit name/);
});

test("Ask Doctor carries the open findings, or why the update failed", async () => {
  assert.match((await doctorRequest("checks")).text, /Check this computer/);
  await writeFile(join(root, "state/ryoku/doctor.json"), JSON.stringify({ at: 1, findings: [finding, { ...finding, id: "x", status: "ok" }] }));
  const { text } = await doctorRequest("checks");
  assert.match(text, /found a problem/);
  assert.match(text, /- boot images: one image is stale/);
  await writeFile(join(root, "run/ryoku-update.json"), JSON.stringify({ phase: "error", label: "Installing packages", error: "conflicting files" }));
  assert.match((await doctorRequest("update")).text, /Installing packages: conflicting files/);
});

test("Doctor opens on its own line, its start, and the check Ryoku already saved", async () => {
  assert.deepEqual([doctorStart.line, doctorStart.check], ["Doctor checks this desktop and repairs it with you.", "Check my desktop"]);
  assert.match(newDoctor().purpose ?? "", /Ryoku desktop/);
  // Reading the saved check is a file read. It never runs one, so opening Doctor costs nothing.
  await rm(join(root, "state/ryoku/doctor.json"), { force: true });
  assert.equal(await doctorFindings(), undefined, "nothing saved yet, so nothing to show");
  assert.equal(doctorSaved(undefined), "");
  const at = Date.now() - 2 * 3600_000;
  await writeFile(join(root, "state/ryoku/doctor.json"), JSON.stringify({ at, findings: [finding, { ...finding, id: "x", status: "ok" }] }));
  assert.deepEqual(await doctorFindings(), { at, checks: 2, open: 1 });
  assert.equal(doctorSaved(await doctorFindings()), "Last check: 1 of 2 need you, 2h ago.");
  await writeFile(join(root, "state/ryoku/doctor.json"), JSON.stringify({ at: Date.now(), findings: [{ ...finding, status: "ok" }] }));
  assert.equal(doctorSaved(await doctorFindings()), "Last check: all 1 pass.");
});

test("Doctor takes the current built-in instructions at start only where the owner never edited them", async () => {
  const { refreshDoctor } = await import("./src/integrations/ryoku/doctor");
  const { handleBotFiles, readBotDocuments, refreshBuiltInDocuments } = await import("./src/bot-files");
  const { createHash } = await import("node:crypto");
  const hash = (text: string) => createHash("sha256").update(text).digest("hex");
  const built = newDoctor();
  // The system prompt as released before 27e65f58, from an install older than the marker.
  const old = built.systemPrompt.replace(/^- Say what you did and what you will do next.*$/m,
    "- Say what you did in plain words, such as \"I checked the system\". Never name a tool, an action or a command you ran, and never show a file path or an error code unless the owner asks.");
  assert.equal(hash(old), "912545a6907be9efddb97c51bb0ccb11505d5627f7a1a76cd9e54f6e0dd7ee5c");
  const base = withDoctor(initialWorkspace())!;
  const saved = { ...base.bots.find(bot => bot.id === doctorBotId)!, systemPrompt: old, name: "Doc", model: "owner-pick", memory: "# Mine\n" };
  const other = { ...saved, id: "someone-else", name: "Other" };
  const workspace = { ...base, bots: [...base.bots.filter(bot => bot.id !== doctorBotId), saved, other] };
  await readBotDocuments(saved);

  const next = (await refreshDoctor(workspace))!;
  const doctor = next.bots.find(bot => bot.id === doctorBotId)!;
  assert.deepEqual(doctor, { ...saved, systemPrompt: built.systemPrompt }, "only the system prompt changes");
  assert.deepEqual(next.bots.find(bot => bot.id === other.id), other, "other bots are left alone");
  assert.deepEqual(next.threads, workspace.threads);
  const documents = await readBotDocuments(doctor);
  assert.equal(documents["SYSTEM.md"], built.systemPrompt);
  assert.equal(documents["SOUL.md"], built.instructions);
  assert.equal(documents["MEMORY.md"], "# Mine\n", "memory is never touched");
  assert.equal(await refreshDoctor(next), undefined, "a second start changes nothing");
  assert.deepEqual(await readBotDocuments(doctor), documents);

  // The owner's own words survive every later start.
  const read = await handleBotFiles(doctor, { op: "bot-file", path: "SYSTEM.md" } as never) as { botFile: { revision: string } };
  await handleBotFiles(doctor, { op: "bot-document-save", path: "SYSTEM.md", text: old + "\nAlways answer in Spanish.\n", revision: read.botFile.revision } as never);
  assert.equal(await refreshDoctor(next), undefined);
  assert.equal((await readBotDocuments(doctor))["SYSTEM.md"], old + "\nAlways answer in Spanish.\n");

  // After the marker, the text a bot got last counts as unedited even when no list names it.
  const bot = { ...saved, id: "built-in-probe", instructions: "v1", systemPrompt: "mine before any marker" };
  await readBotDocuments(bot);
  await refreshBuiltInDocuments(bot, { "SOUL.md": "v1", "SYSTEM.md": "v1" }, {});
  assert.equal((await readBotDocuments(bot))["SYSTEM.md"], "mine before any marker", "an unknown text from before the marker stays");
  await refreshBuiltInDocuments(bot, { "SOUL.md": "v2", "SYSTEM.md": "v2" }, {});
  const after = await readBotDocuments(bot);
  assert.equal(after["SOUL.md"], "v2");
  assert.equal(after["SYSTEM.md"], "mine before any marker");

  // Each document only knows its own earlier texts: SOUL.md's text pasted into SYSTEM.md is the owner's edit.
  const pasted = { ...saved, id: "built-in-paste", instructions: "soul v1", systemPrompt: "system v1" };
  await readBotDocuments(pasted);
  await refreshBuiltInDocuments(pasted, { "SOUL.md": "soul v1", "SYSTEM.md": "system v1" }, {});
  const file = await handleBotFiles(pasted, { op: "bot-file", path: "SYSTEM.md" } as never) as { botFile: { revision: string } };
  await handleBotFiles(pasted, { op: "bot-document-save", path: "SYSTEM.md", text: "soul v1", revision: file.botFile.revision } as never);
  await refreshBuiltInDocuments(pasted, { "SOUL.md": "soul v2", "SYSTEM.md": "system v2" }, {});
  assert.deepEqual(await readBotDocuments(pasted).then(row => [row["SOUL.md"], row["SYSTEM.md"]]), ["soul v2", "soul v1"]);

  // A deleted Doctor stays deleted: nothing is written and it is not added back.
  const gone = { ...workspace, doctorAdded: true, bots: workspace.bots.filter(row => row.id !== doctorBotId) };
  assert.equal(await refreshDoctor(gone), undefined);
});
