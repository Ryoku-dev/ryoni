import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { parseLaunchLink } from "./electron/chat-links-api.mts";
import { oniBrowserControls, oniBrowserInstruction, oniDefaultHint, oniHelper, oniNeedsPoll, oniNamedControls, oniQuestionBody, oniSetupFailure, renameOniChoice, updateOniOnStart } from "./electron/oni-helper.mts";
import { oniChoice, oniEmberRow, oniKeepLeft } from "./src/components/oni-helper-catalog.ts";

const home = await mkdtemp(join(tmpdir(), "ryoni-settings-"));
const previous = { HOME: process.env.HOME, PATH: process.env.PATH };
after(async () => {
  Object.assign(process.env, previous);
  await rm(home, { recursive: true, force: true });
});
process.env.HOME = home;
process.env.PATH = home;
const ryokuShell = join(home, "ryoku-shell");
await writeFile(ryokuShell, "", { mode: 0o700 });
const bin = join(home, ".local", "bin");
await mkdir(bin, { recursive: true });
const helper = join(bin, "oni-helper");

test("inline Oni sends only what was reviewed to the still enabled, unchanged helper model", () => {
  const model = { harness: "ryoni" as const, provider: "pool", model: "auto" };
  const prefs = { ...model, enabled: true, configured: true, browser: false };
  const question = { ...model, selection: "Return focus", question: "Explain briefly", history: "Unrelated chat" };
  const body = oniQuestionBody(question, prefs);
  assert.ok(body);
  assert.doesNotMatch(body, /Unrelated chat/);
  const { messages, ...chosen } = JSON.parse(body);
  assert.deepEqual(chosen, model);
  assert.deepEqual(messages.map((item: { role: string }) => item.role), ["system", "user"]);
  assert.deepEqual(JSON.parse(messages[1].content), { selection: question.selection, question: question.question });
  for (const changed of [{ enabled: false }, { configured: false }, { provider: "other" }, { model: "paid" }])
    assert.equal(oniQuestionBody(question, { ...prefs, ...changed }), undefined);
  for (const value of [undefined, null, {}, { ...question, question: " " }, { ...question, selection: "x".repeat(8001) },
    { ...question, question: "x".repeat(1001) }, { ...question, selection: ["unexpected"] }])
    assert.equal(oniQuestionBody(value, prefs), undefined);
});

test("what an install moved aside is told until it is dismissed, the newest file first", async () => {
  assert.deepEqual(await oniHelper("kept"), { kept: [] });
  const root = join(home, ".local/share/oni-helper-kept"), day = "2026-12-26 14.05.11", other = "2026-12-26 14.05.11-2";
  await mkdir(join(root, day, "ui/controls"), { recursive: true });
  await mkdir(join(root, "notes"), { recursive: true });
  for (const [index, name] of ["ui/A.qml", "ui/controls/B.qml", "ui/shell.qml", "oni-helper", "ui/C.qml"].entries()) {
    await writeFile(join(root, day, name), "x");
    await utimes(join(root, day, name), 1000 + index, name === "ui/shell.qml" ? 9000 : 1000 + index);
  }
  await mkdir(join(root, other));
  const row = { folder: day, path: `~/.local/share/oni-helper-kept/${day}`, files: ["shell.qml", "C.qml", "oni-helper"], more: 2 };
  assert.deepEqual(await oniHelper("kept"), { kept: [row] }, "an empty folder and one that is not the installer's say nothing");
  await writeFile(join(root, other, "shell.qml"), "x");
  assert.deepEqual((await oniHelper("kept")).kept?.map(kept => kept.folder), [other, day]);
  assert.deepEqual(await oniHelper("kept-seen", other), { kept: [row] });
  assert.deepEqual(await oniHelper("kept-seen", day), { kept: [] });
  assert.equal(await readFile(join(root, day, "ui/shell.qml"), "utf8"), "x", "dismissing deletes nothing");
  for (const bad of ["..", "../../x", "", undefined, day + "/ui"]) await assert.rejects(oniHelper("kept-seen", bad));
  await rm(root, { recursive: true });
});

test("Oni settings links open only the exact destination", () => {
  assert.deepEqual(parseLaunchLink("ryoni://view/oni-helper-settings"), { kind: "view", view: "oni-helper-settings" });
  assert.equal(parseLaunchLink("ryoni://view/oni-helper-settings?enabled=true"), undefined);
});

test("the picker only accepts enabled harnesses, exact Pi models and connected OMP providers", () => {
  const pi = { id: "pi" as const, enabled: true, installed: true, checkedAt: 0, models: [{ provider: "local", id: "fast" }] };
  for (const patch of [{ installed: false }, { enabled: false }, { signedIn: false }, { models: [] }, { problem: "Offline" }]) {
    const choice = oniChoice({ harnesses: [{ ...pi, ...patch }] }, "pi");
    assert.equal(choice.accepts, undefined);
    assert.equal(choice.destination, "harnesses");
  }
  assert.equal(oniChoice({ harnesses: [{ ...pi, enabled: false }] }, "pi").problem, "Turned off in Other agents.");
  const choice = oniChoice({ harnesses: [pi] }, "pi");
  assert.equal(choice.accepts?.("local", "fast"), true);
  assert.equal(choice.accepts?.("another", "fast"), false);
  assert.equal(choice.accepts?.("local", "missing"), false);
  const harnesses = [{ ...pi, id: "omp" as const, models: [] }];
  const account = { id: "local", name: "Local", connected: true, modelCount: 2 };
  const disconnected = { ...account, id: "other", connected: false };
  for (const providers of [[], [disconnected], [{ ...account, modelCount: 0 }]]) {
    assert.equal(oniChoice({ harnesses, providers }, "omp").destination, "credentials");
  }
  const omp = oniChoice({ harnesses, providers: [account, disconnected] }, "omp");
  assert.equal(omp.accepts?.("local", "fast"), true);
  assert.equal(omp.accepts?.("other", "fast"), false);
});

test("Ryoni offers Ember before any provider is connected, and keeps the user's own models", () => {
  const ryoni = { id: "ryoni" as const, enabled: true, installed: true, checkedAt: 0, models: [{ provider: "anthropic", id: "claude-sonnet-4-6" }] };
  for (const models of [[], ryoni.models]) assert.equal(oniChoice({ harnesses: [{ ...ryoni, models }] }, "ryoni").accepts?.("ember", "ember"), true);
  const choice = oniChoice({ harnesses: [ryoni] }, "ryoni");
  assert.equal(choice.accepts?.("anthropic", "claude-sonnet-4-6"), true);
  assert.equal(choice.accepts?.("anthropic", "missing"), false);
  // Ember is not the pool: Auto is not offered on it, but a saved Auto that Ember answers is not called unavailable
  const only = oniChoice({ harnesses: [{ ...ryoni, models: [{ provider: "ember", id: "ember" }] }] }, "ryoni");
  assert.equal(only.accepts?.("pool", "auto"), false);
  assert.equal(only.answers?.("pool", "auto"), true);
  assert.equal(only.answers?.("pool", "free"), false);
  assert.equal(choice.answers?.("pool", "auto"), false);
  assert.equal(oniChoice({ harnesses: [{ ...ryoni, enabled: false }] }, "ryoni").accepts, undefined);
});

test("Ember names the actual blocker and offers Auto without changing the model", async () => {
  await writeFile(helper, `#!${process.execPath}
console.log(process.argv[2] === "status" ? process.env.EMBER_STATUS : '{"enabled":true,"browser":true,"configured":true,"harness":"ryoni","provider":"ember","model":"ember"}');
`, { mode: 0o700 });
  try {
    for (const [ready, why, fixAction, button] of [
      [false, "Sign in to use Ember", "ember-sign-in", "Open Ryoku Account"],
      [false, "Ember needs a Ryoku Ember plan", "ember-plan", "See plans"],
      [true, "", "", undefined],
    ] as const) {
      process.env.EMBER_STATUS = JSON.stringify({ ready, why, fixAction });
      const prefs = (await oniHelper("preferences")).preferences;
      assert.ok(prefs);
      assert.equal(prefs.model, "ember");
      assert.deepEqual(oniEmberRow(prefs), {
        text: why || "Ready to use", button, offerAuto: !ready,
      });
      assert.equal(oniEmberRow(prefs, "Ember isn't available in your country yet.")?.text, ready ? "Ready to use" : "Ember isn't available in your country yet.");
    }
  } finally { delete process.env.EMBER_STATUS; await rm(helper); }
});

test("a missing helper installs from the copy Ryoni carries, then answers", async () => {
  assert.equal((await oniHelper("preferences")).missing, true);
  // the bug: Settings said install it and try again, with no way to install
  const bundle = join(home, "bundle");
  await mkdir(bundle);
  const prefs = { enabled: true, browser: false, configured: false, harness: "ryoni", provider: "", model: "" };
  await writeFile(join(bundle, "oni-helper"), `#!/bin/sh\necho '${JSON.stringify(prefs)}'\n`, { mode: 0o700 });
  await writeFile(join(bundle, "install.sh"), `#!/bin/sh\necho "$@" > "${join(bundle, "args")}"\necho "Oni Helper did not add these shortcuts: SUPER + ALT + Space." >&2\n/usr/bin/cp "${join(bundle, "oni-helper")}" "${helper}"\n`);
  process.env.RYONI_ONI_HELPER = bundle;
  try {
    const reply = await oniHelper("install");
    assert.deepEqual(reply.preferences, prefs);
    // Super+Alt+Space must be bound by the install, and a taken key reported, not fatal
    assert.match(await readFile(join(bundle, "args"), "utf8"), /--shortcuts/);
    assert.match(reply.notice ?? "", /did not add these shortcuts: SUPER \+ ALT \+ Space/);
  } finally { delete process.env.RYONI_ONI_HELPER; await rm(helper); }
  await assert.rejects(oniHelper("install", { enabled: true }));
});

test("without Ryoku there is nothing to install", async () => {
  await rm(ryokuShell);
  try {
    const status = await oniHelper("preferences");
    assert.deepEqual([status.missing, status.unavailable], [true, true]);
    const reply = await oniHelper("install");
    assert.equal(reply.unavailable, true);
    assert.match(reply.error ?? "", /Ryoku desktop only/);
  } finally { await writeFile(ryokuShell, "", { mode: 0o700 }); }
  assert.equal((await oniHelper("preferences")).unavailable, undefined);
});

test("startup updates an installed mismatched revision, not a missing or current helper", async () => {
  const bundle = join(home, "bundle-update");
  const share = join(home, ".local/share/oni-helper");
  const receipt = join(share, ".install.json");
  const revision = "c".repeat(40);
  await mkdir(bundle);
  await mkdir(share, { recursive: true });
  await writeFile(join(bundle, "REVISION"), revision + "\n");
  await writeFile(join(bundle, "install.sh"), `#!/bin/sh
printf '%s' "$*" > '${bundle}/args'
printf '%s' '{"revision":"${revision}"}' > '${receipt}'
`);
  process.env.RYONI_ONI_HELPER = bundle;
  try {
    assert.deepEqual(await updateOniOnStart(), {});
    await writeFile(receipt, JSON.stringify({ revision: "b".repeat(40) }));
    assert.equal((await updateOniOnStart()).notice, "Oni Helper updated.");
    assert.equal(JSON.parse(await readFile(receipt, "utf8")).revision, revision);
    // An update keeps the owner's shortcuts as they are: no --shortcuts, which
    // would bind again what the owner freed in Ryoku Settings.
    assert.doesNotMatch(await readFile(join(bundle, "args"), "utf8"), /--shortcuts/);
    assert.deepEqual(await updateOniOnStart(), {});
  } finally { delete process.env.RYONI_ONI_HELPER; await rm(receipt); }
});

test("a failed install says the sentence the installer wrote for people", async () => {
  const bundle = join(home, "bundle-fail");
  await mkdir(bundle);
  await writeFile(join(bundle, "install.sh"), '#!/bin/sh\necho "first line" >&2\necho "Oni Helper did not add these shortcuts. Free them in Ryoku Settings." >&2\nexit 1\n');
  process.env.RYONI_ONI_HELPER = bundle;
  try {
    const reply = await oniHelper("install");
    assert.equal(reply.error, "Oni Helper did not add these shortcuts. Free them in Ryoku Settings.");
    assert.equal(reply.preferences, undefined);
  } finally { delete process.env.RYONI_ONI_HELPER; }
});

test("a tool line from the installer never reaches the owner", () => {
  // Both lines came from a real install: a subprocess repr and a refused path.
  for (const raw of ["Command '['ryoku', 'owner', '/home/some/.config/systemd/user/oni-helper.service', '--json']' returned non-zero exit status 1.",
    "Refusing to overwrite an unrecognized or edited file at /home/some/.local/bin/oni-helper",
    "Traceback (most recent call last):"])
    assert.equal(oniSetupFailure("install", `noise\n${raw}\n`),
      "Oni Helper did not finish installing. Press Install Oni Helper again, or restart Ryoni.");
  assert.equal(oniSetupFailure("remove", "OSError: [Errno 13] Permission denied: '/home/some/x'"),
    "Oni Helper was not uninstalled. Press Uninstall again, or restart Ryoni.");
  // Every sentence ends in a control the owner can press on this page.
  assert.equal(oniSetupFailure("start", "boom"), "Oni Helper did not start. Press Start Oni Helper again, or restart Ryoni.");
  assert.equal(oniSetupFailure("update", "boom"), "Oni Helper did not update. Press Update Helper, or restart Ryoni to try again.");
});

test("remove runs the bundled uninstaller for a legacy account install", async () => {
  const bundle = join(home, "bundle-remove");
  await mkdir(bundle);
  await writeFile(join(bundle, "install.sh"), "");
  await writeFile(join(bundle, "uninstall.sh"), `printf '%s' removed > '${join(bundle, "out")}'\n`);
  process.env.RYONI_ONI_HELPER = bundle;
  try {
    assert.equal((await oniHelper("remove")).missing, true);
    assert.equal(await readFile(join(bundle, "out"), "utf8"), "removed");
    await assert.rejects(oniHelper("remove", "anything"));
  } finally { delete process.env.RYONI_ONI_HELPER; }
});

test("a stopped service and a helper older than Ryoni say so", async () => {
  await writeFile(helper, "#!/bin/sh\necho 'oni-helper: start oni-helper.service first' >&2; exit 1\n", { mode: 0o700 });
  assert.equal((await oniHelper("preferences")).stopped, true);
  await writeFile(helper, "#!/bin/sh\necho 'Usage: oni-helper serve'\n", { mode: 0o700 });
  assert.equal((await oniHelper("preferences")).outdated, true);
});

test("reject non-settings actions, incomplete selections and unintended fields before starting a process", async () => {
  await assert.rejects(oniHelper("serve"));
  for (const patch of [{ enabled: "true" }, { browser: null }, { model: "fast" }, { enabled: true, rules: "unexpected" },
    { harness: "custom", provider: "local", model: "fast" }, { harness: "pi", provider: "local", model: "--help" },
    { harness: "omp", provider: "local", model: "fast\nother" }]) {
    await assert.rejects(oniHelper("configure", patch));
  }
});

test("shortcuts and extension state distinguish a live connection, pending install and old helper", async () => {
  assert.equal((await oniHelper("integrations")).outdated, true);
  await writeFile(helper, `#!${process.execPath}
const args = process.argv.slice(2).join(" ");
if (args.startsWith("shortcuts ")) console.log(JSON.stringify({ available: true, ready: args.endsWith("repair"), keys: "SUPER + ALT + Space" }));
else if (args === "browser status") console.log(JSON.stringify({ connected: { chromium: true }, states: { chromium: "ready", firefox: "palette-only" }, preferences: { exclusions: ["private"] } }));
else if (["browser list", "browser install zen", "browser open zen", "browser remove zen"].includes(args)) {
  // A disconnect really ends the connection, so the rows the next read returns
  // say so: Ryoni answers from that read, not from the verb call.
  if (args === "browser remove zen") require("node:fs").writeFileSync(process.env.HOME + "/zen-off", "");
  const off = require("node:fs").existsSync(process.env.HOME + "/zen-off");
  console.log(JSON.stringify({
  browsers: [{ id: "zen", name: "Zen", family: "firefox", registered: !off, pending: !off, default: true, available: true, signed: true, path: "/private/file.xpi" },
    { id: "chromium", name: "Chromium", family: "chromium", registered: true, installed: true, available: true },
    { id: "firefox", name: "Firefox", registered: true, installed: true, family: "firefox", available: true },
    { id: "librewolf", name: "LibreWolf", family: "firefox", available: true, reason: "LibreWolf runs as a Flatpak, whose sandbox does not read this account's extension registration." },
    { id: "unknown", available: true }, { id: "brave", available: false }], message: args, history: "private" }));
}
else process.exit(1);
`);
  const result = await oniHelper("integrations");
  assert.equal(result.shortcut?.ready, false);
  assert.equal(result.shortcut?.keys, "SUPER + ALT + Space");
  assert.deepEqual(result.browsers?.map(row => [row.id, row.state, row.pending, row.reason ?? ""]),
    [["zen", undefined, true, ""], ["chromium", "ready", false, ""], ["firefox", "palette-only", false, ""],
     ["librewolf", undefined, false, "LibreWolf runs as a Flatpak, whose sandbox does not read this account's extension registration."]]);
  assert.doesNotMatch(JSON.stringify(result), /private/);
  assert.equal((await oniHelper("repair")).shortcut?.ready, true);
  for (const verb of ["install", "open", "remove"])
    assert.equal((await oniHelper("browser-" + verb, "zen")).notice, "browser " + verb + " zen");
  for (const value of [undefined, "unknown", "../zen", "--help", { id: "zen" }])
    await assert.rejects(oniHelper("browser-install", value));
  await assert.rejects(oniHelper("browser-host", "zen"));
  await assert.rejects(oniHelper("repair", "zen"));
});

test("exclusions can be removed without exposing the rest of settings", async () => {
  await writeFile(helper, `#!${process.execPath}
const body = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
if (process.argv[2] !== "include" || body.kind !== "sites" || body.value !== "example.org") process.exit(1);
console.log(JSON.stringify({ sites: ["other.example"], apps: ["editor"], selection: "private" }));
`);
  assert.deepEqual(await oniHelper("include", { kind: "sites", value: "example.org" }), {
    exclusions: { sites: ["other.example"], apps: ["editor"] },
  });
  await assert.rejects(oniHelper("include", { kind: "config", value: "example.org" }));
});

// One stub for both notice tests: rows and the CLI's own line come from files, so
// a test can say what the helper saw without waiting on a real desktop.
const browserStub = `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2).join(" ");
const read = name => { try { return fs.readFileSync(process.env.HOME + "/" + name, "utf8"); } catch { return ""; } };
if (args.startsWith("shortcuts ")) { console.log(JSON.stringify({ available: true, ready: true, keys: "SUPER + ALT + Space" })); process.exit(0); }
if (args === "browser status") { console.log(JSON.stringify({ connected: {}, states: {}, preferences: { enabled: true, browser: true } })); process.exit(0); }
if (!args.startsWith("browser ")) process.exit(1);
const message = read("climessage");
if (args === "browser remove librewolf" && read("failremove") === "1") { console.error(message); process.exit(1); }
console.log(JSON.stringify({ browsers: JSON.parse(read("rows.json") || "[]"), message }));
`;
const browserRow = (id, name, extra) => ({ id, name, family: "firefox", available: true, registered: true,
  installed: false, pending: false, signed: true, default: false, ...extra });

test("a failed start update leaves the button that finishes it", async () => {
  const bundle = join(home, "bundle-stale");
  const share = join(home, ".local/share/oni-helper");
  const receipt = join(share, ".install.json");
  await mkdir(bundle);
  await mkdir(share, { recursive: true });
  await writeFile(join(bundle, "REVISION"), "d".repeat(40) + "\n");
  await writeFile(receipt, JSON.stringify({ revision: "b".repeat(40) }));
  await writeFile(join(bundle, "install.sh"), `#!/bin/sh\necho "Oni Helper could not run systemctl --user. Try again." >&2\nexit 1\n`);
  process.env.RYONI_ONI_HELPER = bundle;
  try {
    const reply = await updateOniOnStart();
    // The sentence names a control, and the flag is what puts it on screen.
    assert.equal(reply.needsUpdate, true);
    assert.equal(reply.error, "Oni Helper could not run systemctl --user. Try again.");
    assert.doesNotMatch(reply.error ?? "", /settings/i);
    await writeFile(receipt, JSON.stringify({ revision: "d".repeat(40) }));
    assert.deepEqual(await updateOniOnStart(), {});
  } finally { delete process.env.RYONI_ONI_HELPER; await rm(receipt); }
});

test("Oni Helper's own default gets the name for Ryoni Local that 0.5.25 refuses", async () => {
  const kept = join(home, "oni-choice.json"), saved = async () => JSON.parse(await readFile(kept, "utf8"));
  await writeFile(helper, `#!${process.execPath}
const { readFileSync, writeFileSync } = require("node:fs"), at = ${JSON.stringify(kept)};
if (process.argv[2] === "configure") writeFileSync(at, JSON.stringify({ ...JSON.parse(readFileSync(at)), ...JSON.parse(readFileSync(0)) }));
console.log(readFileSync(at, "utf8"));
`, { mode: 0o700 });
  for (const [before, after] of [[["pool", "local"], ["this-computer", "ryoni-local"]], [["pool", "auto"], ["pool", "auto"]]]) {
    await writeFile(kept, JSON.stringify({ enabled: true, browser: false, configured: true, harness: "ryoni", provider: before[0], model: before[1] }));
    await renameOniChoice();
    assert.deepEqual([(await saved()).provider, (await saved()).model], after);
  }
});

// The start-up update used to be remembered and re-attached to every read, so the
// row and its failure came back after a manual update that worked.
test("a finished update clears the newer-helper row and the failure with it", async () => {
  const bundle = join(home, "bundle-clear");
  const share = join(home, ".local/share/oni-helper");
  const receipt = join(share, ".install.json");
  const revision = "e".repeat(40);
  await mkdir(bundle);
  await mkdir(share, { recursive: true });
  await writeFile(join(bundle, "REVISION"), revision + "\n");
  await writeFile(receipt, JSON.stringify({ revision: "b".repeat(40) }));
  await writeFile(helper, `#!${process.execPath}
if (process.argv.length !== 3) process.exit(1);
console.log('{"enabled":true,"browser":false,"configured":true,"harness":"ryoni","provider":"pool","model":"auto"}');
`, { mode: 0o700 });
  await writeFile(join(bundle, "install.sh"), `#!/bin/sh\necho "Oni Helper could not run systemctl --user. Try again." >&2\nexit 1\n`);
  process.env.RYONI_ONI_HELPER = bundle;
  try {
    const failed = await updateOniOnStart();
    assert.equal(failed.needsUpdate, true);
    let read = await oniHelper("preferences");
    assert.equal(read.needsUpdate, true);
    assert.equal(read.notice, failed.error);
    assert.equal(read.noticeRole, "error");
    // Press Update Helper. The same installer now works, and the receipt moves.
    await writeFile(join(bundle, "install.sh"), `#!/bin/sh\nprintf '%s' '{"revision":"${revision}"}' > '${receipt}'\n`);
    const reply = await oniHelper("install");
    assert.equal(reply.preferences?.model, "auto");
    assert.equal(reply.needsUpdate, undefined, "the row stayed after the update finished");
    assert.equal(reply.notice, undefined, "the old failure is still shown");
    read = await oniHelper("preferences");
    assert.equal(read.needsUpdate, undefined, "the row came back on the next read");
    assert.equal(read.notice, undefined, "the start-up failure came back on the next read");
  } finally { delete process.env.RYONI_ONI_HELPER; await rm(receipt, { force: true }); }
});

// A start-up failure other than the setup error (a corrupt receipt) used to reach
// nobody: only the setup failure was kept for the next Settings read.
test("a start-up failure with a broken install record is shown in Settings", async () => {
  const bundle = join(home, "bundle-broken");
  const share = join(home, ".local/share/oni-helper");
  const receipt = join(share, ".install.json");
  await mkdir(bundle);
  await mkdir(share, { recursive: true });
  await writeFile(join(bundle, "REVISION"), "e".repeat(40) + "\n");
  await writeFile(receipt, "[]");
  await writeFile(helper, `#!${process.execPath}
if (process.argv.length !== 3) process.exit(1);
console.log('{"enabled":true,"browser":false,"configured":true,"harness":"ryoni","provider":"pool","model":"auto"}');
`, { mode: 0o700 });
  await writeFile(join(bundle, "install.sh"), `#!/bin/sh\nprintf '%s' '{"revision":"${"e".repeat(40)}"}' > '${receipt}'\n`);
  process.env.RYONI_ONI_HELPER = bundle;
  try {
    assert.equal((await updateOniOnStart()).error, "Could not read the Oni Helper install record.");
    const read = await oniHelper("preferences");
    assert.equal(read.notice, "Could not read the Oni Helper install record.");
    assert.equal(read.noticeRole, "error");
    await oniHelper("install");
    assert.equal((await oniHelper("preferences")).notice, undefined, "a finished install ends the failure");
  } finally { delete process.env.RYONI_ONI_HELPER; await rm(receipt, { force: true }); }
});

test("a policy the uninstaller left behind is named, one browser at a time", async () => {
  const bundle = join(home, "bundle-left");
  await mkdir(bundle);
  // register.py prints one line per browser it could not take back and exits 0.
  await writeFile(join(bundle, "install.sh"), "");
  await writeFile(join(bundle, "uninstall.sh"), `#!/bin/sh
echo "Firefox still holds the Ryoku extension that Ryoku's system setup added. Run ryoku browser remove firefox to take it back." >&2
echo "Zen may still hold the Ryoku extension that Ryoku's system setup added. Run ryoku browser remove zen to take it back." >&2
`);
  // The read back after the privileged verb: Firefox answers, Zen does not.
  await writeFile(join(home, "ryoku"), `#!${process.execPath}
const args = process.argv.slice(2).join(" ");
if (args === "browser status firefox") console.log(JSON.stringify({ available: true, installed: false, held: false }));
else if (args === "browser remove firefox") console.log(JSON.stringify({ available: true, installed: false, held: false }));
else if (args === "browser status zen") { console.error("ryoku: no answer"); process.exit(1); }
else if (args === "browser remove zen") process.exit(126);
else process.exit(1);
`, { mode: 0o755 });
  process.env.RYONI_ONI_HELPER = bundle;
  try {
    const reply = await oniHelper("remove");
    assert.equal(reply.missing, true);
    assert.match(reply.notice ?? "", /Firefox still holds/);
    assert.match(reply.notice ?? "", /Zen may still hold/);
    // Each of these has a Take it back button, so the terminal command is not said too.
    assert.doesNotMatch(reply.notice ?? "", /ryoku browser remove|Run /);
    assert.deepEqual(reply.left, ["firefox", "zen"]);
    // One verb answers for one browser; the page keeps the others on the list.
    let done = await oniHelper("system-remove", "firefox");
    assert.equal(done.notice, "Firefox no longer holds the Ryoku extension.");
    assert.deepEqual(done.left, []);
    done = await oniHelper("system-remove", "zen");
    assert.match(done.notice ?? "", /Zen was not answered/);
    assert.match(done.notice ?? "", /may still hold/);
    assert.deepEqual(done.left, ["zen"]);
    await assert.rejects(oniHelper("system-remove", "brave"));
    await assert.rejects(oniHelper("system-remove", undefined));
  } finally { delete process.env.RYONI_ONI_HELPER; }
});

// The rows lived in the last notice, so an install, a later notice or reopening
// Settings hid a policy that was still on the machine. They come from Ryoku's own read
// now, which the page asks for when it opens.
test("the leftover rows come from Ryoku's own read", async () => {
  await writeFile(join(home, "ryoku"), `#!${process.execPath}
const args = process.argv.slice(2).join(" ");
if (args === "browser status firefox") console.log('{"available":true,"installed":false,"held":true}');
else if (args === "browser status zen") console.log('{"available":true,"installed":false,"held":false}');
else process.exit(1);
`, { mode: 0o755 });
  assert.deepEqual(await oniHelper("system-status"), { left: ["firefox"], foreign: [] });
  // No Ryoku here is no leftover: the read says nothing and the page shows nothing.
  await rm(join(home, "ryoku"));
  assert.deepEqual(await oniHelper("system-status"), { left: [], foreign: [] });
  await assert.rejects(oniHelper("system-status", "firefox"));
  // One browser answering does not hide the other one the page already knew about, and
  // a fresh read is the whole answer.
  const none = { held: [], foreign: [] };
  assert.deepEqual(oniKeepLeft({ ...none, held: ["zen", "firefox"] }, { left: [] }, "zen"), { ...none, held: ["firefox"] });
  assert.deepEqual(oniKeepLeft({ ...none, held: ["firefox", "zen"] }, { left: ["zen"] }), { ...none, held: ["zen"] });
});

// A policy Ryoku did not write is one plain line: no button, so no password prompt
// that changes nothing, whether the uninstaller named it or the page read it on load.
test("a policy Ryoku did not write gets a line and no button", async () => {
  const path = "/usr/lib/firefox/distribution/policies.json";
  const bundle = join(home, "bundle-foreign");
  await mkdir(bundle);
  await writeFile(join(bundle, "install.sh"), "");
  await writeFile(join(bundle, "uninstall.sh"), `#!/bin/sh
echo "Firefox still holds the Ryoku extension that Ryoku's system setup added. Run ryoku browser remove firefox to take it back." >&2
`);
  await writeFile(join(home, "ryoku"), `#!${process.execPath}
const args = process.argv.slice(2).join(" ");
if (args === "browser status firefox") console.log(JSON.stringify({ available: true, held: false, foreign: ${JSON.stringify(path)} }));
else if (args === "browser status zen") console.log('{"available":true,"held":false}');
else process.exit(1);
`, { mode: 0o755 });
  process.env.RYONI_ONI_HELPER = bundle;
  try {
    const reply = await oniHelper("remove");
    assert.deepEqual(reply.left, []);
    assert.deepEqual(reply.foreign, [{ id: "firefox", path }]);
    assert.deepEqual(await oniHelper("system-status"), { left: [], foreign: [{ id: "firefox", path }] });
  } finally { delete process.env.RYONI_ONI_HELPER; }
  assert.deepEqual(oniKeepLeft({ held: [], foreign: [] }, { foreign: [{ id: "firefox", path }] }), { held: [], foreign: [{ id: "firefox", path }] });
});

test("a status read that did not answer is read again, not installed over", async () => {
  await writeFile(helper, browserStub);
  const set = async rows => { await writeFile(join(home, "rows.json"), JSON.stringify(rows));
    await writeFile(join(home, "climessage"), ""); await writeFile(join(home, "failremove"), ""); };
  // A system policy the read could not answer for is still Ryoku's to take back, and
  // the one control on that row is the read itself.
  await set([browserRow("zen", "Zen", { registered: false, unknown: true, automatic: true, system: true })]);
  const reply = await oniHelper("browser-remove", "zen");
  assert.match(reply.notice ?? "", /Zen was not read, so it may still hold the Ryoku extension/);
  assert.match(reply.notice ?? "", /Press Check again/i);
  assert.doesNotMatch(reply.notice ?? "", /Disconnect again|Connect again|ryoku browser remove/);
  assert.deepEqual(oniBrowserControls(reply.browsers?.find(row => row.id === "zen")), ["Check again"]);
  assert.equal(reply.browsers?.find(row => row.id === "zen")?.unknown, true);
  await set([browserRow("zen", "Zen", { automatic: true, system: true })]);
  assert.doesNotMatch((await oniHelper("browser-remove", "zen")).notice ?? "", /may still hold/);
});

// The guard: the buttons a row renders and the sentence chosen for that row come from
// the same row object, and every control the sentence names is among those buttons.
test("no browser notice names a control its own row does not show", async () => {
  await writeFile(helper, browserStub);
  const kinds = {
    manual: browserRow("librewolf", "LibreWolf", { automatic: false }),
    system: browserRow("firefox", "Firefox", { registered: false, automatic: true, system: true }),
    unknown: browserRow("zen", "Zen", { unknown: true, automatic: true, system: true }),
    installed: browserRow("firefox", "Firefox", { installed: true, automatic: true, system: true }),
    absent: browserRow("brave", "Brave", { gecko: false, family: "chromium", registered: false, automatic: false }),
  };
  for (const [kind, row] of Object.entries(kinds)) {
    for (const verb of ["install", "remove"]) {
      for (const [message, fail] of [["", ""],
        ["Ryoku did not answer whether this browser holds the signed extension. Press Connect again and allow the administrator prompt.", "1"],
        ["This browser is still connected to Oni. Press Disconnect again and allow the administrator prompt, or run ryoku browser remove firefox.", "1"]]) {
        await writeFile(join(home, "rows.json"), JSON.stringify([row]));
        await writeFile(join(home, "climessage"), message);
        await writeFile(join(home, "failremove"), fail);
        const reply = await oniHelper(`browser-${verb}`, row.id);
        const shown = oniBrowserControls(reply.browsers?.find(entry => entry.id === row.id));
        // The line under the row's name is a notice too, and it is picked from the
        // same row object.
        const named = oniNamedControls(reply.notice ?? "").concat(oniNamedControls(oniBrowserInstruction(row)));
        for (const control of named)
          assert.ok(shown.includes(control),
            `${kind} after ${verb}: "${reply.notice}" names ${control}, the row shows ${shown.join(", ") || "nothing"}`);
      }
    }
  }
});

// An unread row answers with a plain read of Ryoku's own status, which is not the
// person's root half, and then shows the row its real action.
test("Check again reads the browser again and tells the row what it holds", async () => {
  await writeFile(helper, browserStub);
  await writeFile(join(home, "rows.json"), JSON.stringify(
    [browserRow("zen", "Zen", { unknown: true, automatic: true, system: true })]));
  await writeFile(join(home, "climessage"), "");
  await writeFile(join(home, "ryoku"), `#!${process.execPath}
const args = process.argv.slice(2).join(" ");
if (args === "browser status zen") console.log(process.env.CHECK_ANSWER || '{"available":true,"installed":false,"held":false}');
else process.exit(1);
`, { mode: 0o755 });
  process.env.CHECK_ANSWER = "";
  let reply = await oniHelper("browser-check", "zen");
  let shown = oniBrowserControls(reply.browsers?.find(entry => entry.id === "zen"));
  assert.deepEqual(shown, ["Connect"]);
  assert.match(reply.notice ?? "", /Zen holds no Ryoku extension/);
  for (const control of oniNamedControls(reply.notice ?? ""))
    assert.ok(shown.includes(control), `a clear read named ${control} beside ${shown}`);
  assert.deepEqual(reply.left, []);
  process.env.CHECK_ANSWER = JSON.stringify({ available: true, installed: true, held: true });
  reply = await oniHelper("browser-check", "zen");
  assert.match(reply.notice ?? "", /Zen still holds the Ryoku extension/);
  shown = oniBrowserControls(reply.browsers?.find(entry => entry.id === "zen"));
  assert.deepEqual(shown, ["Disconnect"]);
  for (const control of oniNamedControls(reply.notice ?? ""))
    assert.ok(shown.includes(control), `a held policy named ${control} beside ${shown}`);
  assert.deepEqual(reply.left, ["zen"]);
  process.env.CHECK_ANSWER = JSON.stringify({ available: true, held: false, foreign: "/usr/lib/firefox/distribution/policies.json" });
  reply = await oniHelper("browser-check", "zen");
  assert.match(reply.notice ?? "", /Ryoku did not write/);
  assert.match(reply.notice ?? "", /administrator/);
  assert.deepEqual(oniNamedControls(reply.notice ?? ""), [], "a file with no button of ours names one");
  assert.deepEqual(reply.foreign, [{ id: "zen", path: "/usr/lib/firefox/distribution/policies.json" }]);
  assert.equal(reply.left?.length, 0);
  // A read that does not answer again leaves the row unread and its control there.
  await rm(join(home, "ryoku"));
  reply = await oniHelper("browser-check", "zen");
  assert.match(reply.notice ?? "", /was not read/i);
  shown = oniBrowserControls(reply.browsers?.find(entry => entry.id === "zen"));
  assert.deepEqual(shown, ["Check again"]);
  for (const control of oniNamedControls(reply.notice ?? ""))
    assert.ok(shown.includes(control), `an unread row named ${control} beside ${shown}`);
  await assert.rejects(oniHelper("browser-check", "brave"));
  await assert.rejects(oniHelper("browser-check", undefined));
});

test("toggles leave the selection alone, choices are atomic, and only preferences cross IPC", async () => {
  await writeFile(helper, `#!${process.execPath}
const { readFileSync, writeFileSync } = require("node:fs");
const file = process.env.HOME + "/prefs.json";
if (process.argv.length !== 3) process.exit(1);
if (process.argv[2] === "summon") process.exit(0);
const prefs = JSON.parse(readFileSync(file));
if (process.argv[2] === "configure") {
  Object.assign(prefs, JSON.parse(readFileSync(0)));
  prefs.configured = !!prefs.model;
  writeFileSync(file, JSON.stringify(prefs));
}
console.log(JSON.stringify({ ...prefs, exclusions: ["private"] }));
`);
  const initial = { enabled: true, browser: false, configured: false, harness: "pi", provider: "", model: "" };
  const file = join(home, "prefs.json");
  await writeFile(file, JSON.stringify(initial));
  assert.deepEqual(await oniHelper("preferences"), { preferences: initial });
  for (const harness of ["ryoni", "pi", "omp"]) {
    const model = { harness, provider: "local", model: "vendor/chat:v1" };
    const saved = { ...initial, ...model, configured: true };
    assert.deepEqual((await oniHelper("configure", model)).preferences, saved);
    assert.deepEqual((await oniHelper("configure", { enabled: false })).preferences, { ...saved, enabled: false });
    assert.deepEqual((await oniHelper("configure", { enabled: true })).preferences, saved);
  }
  assert.equal((await oniHelper("configure", { browser: true })).preferences?.browser, true);
  assert.deepEqual(await oniHelper("summon"), {});
  assert.equal(JSON.parse(await readFile(file, "utf8")).model, "vendor/chat:v1");
});

test("a browser that has sent no selection yet is waiting, not connected", () => {
  const row = { id: "chromium", name: "Chromium", gecko: false, default: true, registered: true, installed: true, connected: true,
    pending: false, signed: false, state: "awaiting-selection" as const };
  assert.match(oniBrowserInstruction(row), /^Waiting for a selection\. Select text on a web page/);
  assert.doesNotMatch(oniBrowserInstruction({ ...row, state: "ready" }), /^Waiting/);
});

test("a browser whose add-on is too old to write is not called Ready", async () => {
  await writeFile(helper, `#!${process.execPath}
const args = process.argv.slice(2).join(" ");
if (args.startsWith("shortcuts ")) console.log(JSON.stringify({ available: true, ready: true, keys: "SUPER + ALT + Space" }));
else if (args === "browser status") console.log(JSON.stringify({ connected: { chromium: true }, states: { chromium: "ready" },
  write: { chromium: "update needed" }, notes: { chromium: "The Ryoku add-on needs an update." }, preferences: { enabled: true, browser: true } }));
else if (args === "browser list") console.log(JSON.stringify({ browsers: [{ id: "chromium", name: "Chromium", family: "chromium", registered: true, installed: true, available: true }] }));
else process.exit(1);
`, { mode: 0o700 });
  const row = (await oniHelper("integrations")).browsers?.[0];
  assert.ok(row);
  assert.equal(row.update, true);
  assert.match(oniBrowserInstruction(row), /^Update the Ryoku browser extension/);
  assert.doesNotMatch(oniBrowserInstruction(row), /^Ready/);
  assert.match(oniBrowserInstruction({ ...row, update: false }), /^Ready/);
});

test("one verb for the browser restart step, in the row and in the helper's notice", () => {
  const row = { id: "chromium", name: "Chromium", gecko: false, default: true, registered: true, installed: false, connected: false,
    pending: true, signed: false };
  assert.equal(oniBrowserInstruction(row), "Restart Chromium to load Ryoku. Confirm the extension when prompted.");
  assert.equal(oniBrowserInstruction({ ...row, id: "zen", name: "Zen", gecko: true }),
    "Restart Zen to load Ryoku. Then open the Ryoku menu in Zen and turn on Help with selections.");
});

test("two browsers to connect and none marked default get a hint", () => {
  const row = (id: string, name: string, extra = {}) => ({ id, name, gecko: false, default: false, registered: false, installed: false,
    connected: false, pending: false, signed: false, ...extra });
  const two = [row("chromium", "Chromium"), row("firefox", "Firefox", { gecko: true })];
  assert.match(oniDefaultHint(two) ?? "", /Press Connect on the one you use most/);
  assert.equal(oniDefaultHint([{ ...two[0], default: true }, two[1]]), undefined);
  assert.equal(oniDefaultHint([two[0]]), undefined);
  assert.equal(oniDefaultHint([{ ...two[0], registered: true, installed: true }, two[1]]), undefined);
});

test("Start Oni Helper says plainly when the service does not come up", async () => {
  // systemctl exits 0 but the helper never answers: the page used to say nothing
  await writeFile(helper, "#!/bin/sh\necho 'oni-helper: start oni-helper.service first' >&2; exit 1\n", { mode: 0o700 });
  await writeFile(join(home, "systemctl"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  try {
    const reply = await oniHelper("start");
    assert.equal(reply.stopped, true);
    assert.equal(reply.error, "Oni Helper did not start. Press Start Oni Helper again, or restart Ryoni.");
    await writeFile(join(home, "systemctl"), "#!/bin/sh\necho 'Failed to enable unit: boom' >&2\nexit 1\n", { mode: 0o755 });
    assert.equal((await oniHelper("start")).error, "Oni Helper did not start. Press Start Oni Helper again, or restart Ryoni.");
  } finally { await rm(join(home, "systemctl")); await rm(helper); }
});

test("Start Oni Helper waits for a service that takes a few seconds to open", async () => {
  const count = join(home, "reads");
  await writeFile(count, "0");
  await writeFile(helper, `#!${process.execPath}
const fs = require("node:fs");
const n = Number(fs.readFileSync(${JSON.stringify(count)}, "utf8")) + 1;
fs.writeFileSync(${JSON.stringify(count)}, String(n));
if (n < 6) { console.error("oni-helper: start oni-helper.service first"); process.exit(1); }
console.log(JSON.stringify({ enabled: true, browser: true, configured: false, harness: "ryoni", provider: "ember", model: "ember" }));
`, { mode: 0o700 });
  await writeFile(join(home, "systemctl"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  try {
    const reply = await oniHelper("start");
    assert.equal(reply.error, undefined);
    assert.equal(reply.stopped, undefined);
  } finally { await rm(join(home, "systemctl")); await rm(helper); await rm(count); }
});

test("the page polls only while something waits", () => {
  const row = { id: "chromium", name: "Chromium", gecko: false, default: true, registered: true, installed: true, connected: true,
    pending: false, signed: false };
  assert.equal(oniNeedsPoll([{ ...row, state: "awaiting-selection" }]), true);
  assert.equal(oniNeedsPoll([{ ...row, pending: true }]), true);
  assert.equal(oniNeedsPoll([{ ...row, state: "ready" }]), false);
  // palette-only and never-opened rows change only when the owner acts, so they do not poll
  assert.equal(oniNeedsPoll([{ ...row, state: "palette-only" }]), false);
  assert.equal(oniNeedsPoll([{ ...row, state: undefined }]), false);
  assert.equal(oniNeedsPoll([{ ...row, registered: false, installed: false }]), false);
  assert.equal(oniNeedsPoll([]), false);
});

test("a selection the helper dropped for its focus is said on the browser row", async () => {
  await writeFile(helper, `#!${process.execPath}
const args = process.argv.slice(2).join(" ");
if (args.startsWith("shortcuts ")) console.log(JSON.stringify({ available: true, ready: true, keys: "SUPER + ALT + Space" }));
else if (args === "browser status") console.log(JSON.stringify({ connected: { chromium: true, firefox: true }, states: { chromium: "awaiting-selection", firefox: "awaiting-selection" },
  focus: { firefox: "Oni could not read which window is focused, so it dropped a selection from the browser." }, preferences: { enabled: true, browser: true } }));
else if (args === "browser list") console.log(JSON.stringify({ browsers: [{ id: "chromium", name: "Chromium", family: "chromium", registered: true, installed: true, available: true }, { id: "firefox", name: "Firefox", family: "firefox", registered: true, installed: true, available: true }] }));
else process.exit(1);
`, { mode: 0o700 });
  const rows = (await oniHelper("integrations")).browsers ?? [];
  const [chromium, firefox] = rows;
  assert.ok(chromium && firefox);
  assert.match(oniBrowserInstruction(firefox), /^Oni could not read which window is focused/);
  assert.match(oniBrowserInstruction(chromium), /^Waiting for a selection/);
  assert.match(oniBrowserInstruction({ ...firefox, focus: undefined }), /^Waiting for a selection/);
});
