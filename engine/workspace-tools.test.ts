import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { chmod, mkdtemp, mkdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { chatFolder } from "../desktop/src/chat/chat-kind";
import { projectCitation } from "../desktop/src/chat/transcript-api";
import type { TerminalFrame } from "../desktop/src/workspace-tools-api";
import { closeTerminal, openTerminal, resizeTerminal, terminalsBusy, watchTerminal, writeTerminal } from "./src/terminal";
import { endTurn, rememberTurn, turnChanges, undoTurn } from "./src/turn-undo";
import { parsePatch } from "../desktop/src/lib/patch";
import { commitAsk, commitDraft, commitSubject, workspaceCommit, workspaceDiff, workspaceFile, workspaceFiles, workspacePush, workspaceRevert } from "./src/workspace-tools";

async function project(t: { after: (run: () => Promise<void>) => void }) {
  const root = await mkdtemp(join(tmpdir(), "ryoni-tools-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cwd = join(root, "app");
  await mkdir(join(cwd, "src"), { recursive: true });
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], { cwd, stdio: "pipe" }).toString();
  git("init", "--quiet", "-b", "main");
  await writeFile(join(cwd, "src/keep.ts"), "one\ntwo\nthree\n");
  await writeFile(join(cwd, "src/old name.ts"), Array.from({ length: 12 }, (_, i) => `line ${i}`).join("\n") + "\n");
  await writeFile(join(cwd, "gone.ts"), "bye\n");
  await writeFile(join(cwd, ".gitignore"), "ignored.log\n");
  git("add", "."); git("commit", "--quiet", "-m", "Start");
  return { root, cwd, git };
}

test("the diff pairs every file with its own patch, including renames, deletions and untracked files", async t => {
  const { cwd, git } = await project(t);
  await writeFile(join(cwd, "src/keep.ts"), "one\n2\nthree\ndiff --git a/fake b/fake\n");
  git("mv", "src/old name.ts", "src/new name.ts");
  await rm(join(cwd, "gone.ts"));
  await writeFile(join(cwd, "src/größe.ts"), "a\nb");
  await writeFile(join(cwd, "ignored.log"), "no");
  await writeFile(join(cwd, "blob.bin"), Buffer.from([1, 0, 2]));
  const diff = await workspaceDiff(cwd, "working");
  assert.equal(diff.repository, true);
  assert.equal(diff.branch, "main");
  const by = new Map(diff.files.map(file => [file.path, file]));
  assert.deepEqual([...by.keys()].sort(), ["blob.bin", "gone.ts", "src/größe.ts", "src/keep.ts", "src/new name.ts"].sort());
  assert.equal(by.get("src/new name.ts")!.status, "renamed");
  assert.equal(by.get("src/new name.ts")!.previousPath, "src/old name.ts");
  assert.equal(by.get("gone.ts")!.status, "deleted");
  assert.match(by.get("gone.ts")!.patch!, /^diff --git a\/gone\.ts[\s\S]*-bye/);
  assert.match(by.get("src/keep.ts")!.patch!, /\+diff --git a\/fake b\/fake/);
  assert.deepEqual([by.get("src/keep.ts")!.added, by.get("src/keep.ts")!.removed], [2, 1]);
  assert.equal(by.get("src/größe.ts")!.status, "untracked");
  assert.equal(by.get("src/größe.ts")!.added, 2);
  assert.equal(by.get("blob.bin")!.binary, true);
});

test("the branch diff starts where the branch left its base", async t => {
  const { cwd, git } = await project(t);
  git("switch", "--quiet", "-c", "feature");
  await writeFile(join(cwd, "src/added.ts"), "new\n");
  git("add", "."); git("commit", "--quiet", "-m", "Add");
  assert.equal((await workspaceDiff(cwd, "working")).files.length, 0);
  const diff = await workspaceDiff(cwd, "branch");
  assert.equal(diff.base, "main");
  assert.deepEqual(diff.files.map(file => [file.path, file.status]), [["src/added.ts", "added"]]);
});

test("a commit takes only the named files, and a push publishes the branch without forcing", async t => {
  const { root, cwd, git } = await project(t);
  git("config", "user.name", "Test"); git("config", "user.email", "test@example.invalid");
  execFileSync("git", ["init", "--quiet", "--bare", join(root, "remote.git")]);
  git("remote", "add", "origin", join(root, "remote.git"));
  // The owner staged work of their own, and the chat changed three files.
  await writeFile(join(cwd, "mine.ts"), "owner\n"); git("add", "mine.ts");
  await writeFile(join(cwd, "src/keep.ts"), "one\n2\nthree\n");
  git("mv", "src/old name.ts", "src/new name.ts");
  await rm(join(cwd, "gone.ts"));
  await writeFile(join(cwd, "src/fresh.ts"), "new\n");
  assert.equal((await workspaceDiff(cwd, "working")).unpushed, 1, "nothing is on the remote yet");

  // A computer where Git was never told a name says so in two commands, not a page of Git's text.
  // The settings of whoever runs the test are hidden for it, so it fails the same way everywhere.
  git("config", "user.useConfigOnly", "true"); git("config", "--unset", "user.email");
  process.env.GIT_CONFIG_GLOBAL = "/dev/null"; process.env.GIT_CONFIG_NOSYSTEM = "1";
  await assert.rejects(workspaceCommit(cwd, "Tidy", ["src/keep.ts"]), /Git does not know your name and email yet/);
  delete process.env.GIT_CONFIG_GLOBAL; delete process.env.GIT_CONFIG_NOSYSTEM;
  git("config", "user.email", "test@example.invalid"); git("reset", "--quiet", "--", "src/keep.ts");
  // Git reads ":/" as "everything in the repository". As a file name from the window it must match nothing.
  const staged = git("status", "--porcelain");
  await assert.rejects(workspaceCommit(cwd, "Everything", [":/"]));
  assert.equal(git("log", "--oneline").trim().split("\n").length, 1, "nothing was committed");
  assert.equal(git("status", "--porcelain"), staged, "and nothing was staged");
  const made = await workspaceCommit(cwd, "  Tidy the list  ", ["src/keep.ts", "src/new name.ts", "src/old name.ts", "gone.ts", "src/fresh.ts"]);
  assert.match(made, /^[0-9a-f]{7,} Tidy the list$/);
  assert.equal(git("show", "--stat", "--format=", "HEAD").split("\n").filter(line => line.includes("|") || line.includes("=>")).length, 4);
  assert.equal(git("status", "--porcelain").trim(), "A  mine.ts", "the owner's staged file is untouched and still staged");
  assert.equal((await workspaceDiff(cwd, "working")).unpushed, 2);

  assert.equal(await workspacePush(cwd), "origin/main", "a branch without an upstream is published");
  assert.equal((await workspaceDiff(cwd, "working")).unpushed, 0);
  assert.equal(git("rev-parse", "HEAD"), git("rev-parse", "origin/main"));
  assert.equal(git("rev-parse", "--abbrev-ref", "@{u}").trim(), "origin/main");

  // A hook's own words come back, and nothing is committed.
  await mkdir(join(cwd, ".git/hooks"), { recursive: true });
  await writeFile(join(cwd, ".git/hooks/pre-commit"), "#!/bin/sh\necho 'lint: mine.ts has a tab' >&2\nexit 1\n", { mode: 0o755 });
  await assert.rejects(workspaceCommit(cwd, "Mine", ["mine.ts"]), /lint: mine\.ts has a tab/);
  assert.equal(git("rev-parse", "HEAD"), git("rev-parse", "origin/main"));
  await assert.rejects(workspaceCommit(cwd, " ", ["mine.ts"]), /commit message/);
  for (const paths of [[], ["../outside"], ["/etc/passwd"], ["a\nb"]]) await assert.rejects(workspaceCommit(cwd, "x", paths), /Choose the changed files/);

  // A remote that moved on refuses the push, and Ryoni never forces it.
  await rm(join(cwd, ".git/hooks/pre-commit"));
  const other = join(root, "other");
  execFileSync("git", ["clone", "--quiet", "-b", "main", join(root, "remote.git"), other]);
  await writeFile(join(other, "theirs.ts"), "x\n");
  for (const args of [["add", "."], ["-c", "user.name=T", "-c", "user.email=t@example.invalid", "commit", "--quiet", "-m", "Theirs"], ["push", "--quiet", "origin", "main"]]) execFileSync("git", args, { cwd: other, stdio: "pipe" });
  await workspaceCommit(cwd, "Mine", ["mine.ts"]);
  await assert.rejects(workspacePush(cwd), /rejected|fetch first|non-fast-forward/);
  git("checkout", "--quiet", "--detach");
  await assert.rejects(workspacePush(cwd), /not on a branch/);
});

test("undo puts a turn's file changes back, leaves staging alone, and redo brings them again", async t => {
  const { root, cwd, git } = await project(t);
  const chat = "chat-undo-1", read = (file: string) => readFileSync(join(cwd, file), "utf8");
  await writeFile(join(cwd, "mine.ts"), "owner\n"); git("add", "mine.ts");
  await writeFile(join(cwd, "notes.txt"), "written before the turn, not in Git\n");
  assert.deepEqual(await turnChanges(chat, cwd), { files: [] }, "nothing is saved before the first message");
  await rememberTurn(chat, cwd);
  assert.deepEqual((await turnChanges(chat, cwd)).files, []);

  // The turn edits, deletes, creates, overwrites an untracked file and writes an ignored one.
  await writeFile(join(cwd, "src/keep.ts"), "agent\n");
  await rm(join(cwd, "gone.ts"));
  await mkdir(join(cwd, "src/deep"), { recursive: true });
  await writeFile(join(cwd, "src/deep/made.ts"), "made\n");
  await writeFile(join(cwd, "notes.txt"), "overwritten\n");
  await writeFile(join(cwd, "ignored.log"), "log\n");
  const staged = git("status", "--porcelain");
  const seen = await turnChanges(chat, cwd);
  assert.deepEqual(seen.files.map(file => `${file.status} ${file.path}`).sort(),
    ["added src/deep/made.ts", "deleted gone.ts", "modified notes.txt", "modified src/keep.ts"]);

  assert.equal(await undoTurn(chat, cwd, false), 4);
  assert.equal(read("src/keep.ts"), "one\ntwo\nthree\n");
  assert.equal(read("gone.ts"), "bye\n");
  assert.equal(read("notes.txt"), "written before the turn, not in Git\n");
  assert.equal(existsSync(join(cwd, "src/deep/made.ts")), false);
  assert.equal(read("ignored.log"), "log\n", "an ignored file is not part of undo");
  assert.equal(read("mine.ts"), "owner\n");
  assert.match(git("status", "--porcelain"), /^A  mine\.ts$/m, "the owner's staged file is still staged");
  assert.doesNotMatch(git("status", "--porcelain"), /^[AMD]  (?!mine)/m, "undo stages nothing");
  void staged;

  const again = await turnChanges(chat, cwd);
  assert.equal(again.redo, true);
  assert.equal(again.files.length, 4);
  assert.equal(await undoTurn(chat, cwd, true), 4);
  assert.equal(read("src/keep.ts"), "agent\n");
  assert.equal(existsSync(join(cwd, "gone.ts")), false);
  assert.equal(read("src/deep/made.ts"), "made\n");
  assert.equal(read("notes.txt"), "overwritten\n");
  assert.equal((await turnChanges(chat, cwd)).redo, undefined, "a redo is used once");
  await assert.rejects(undoTurn(chat, cwd, true), /nothing to redo/);

  // The next message starts over: its undo goes back to this point, and the old redo is gone.
  await undoTurn(chat, cwd, false);
  await rememberTurn(chat, cwd);
  assert.deepEqual(await turnChanges(chat, cwd), { files: [], more: undefined, redo: undefined });
  assert.equal(git("for-each-ref", "refs/ryoni").trim().split("\n").length, 1);
  assert.equal(git("log", "--oneline").trim().split("\n").length, 1, "no commit lands on the branch");

  const plain = join(root, "plain");
  await mkdir(plain);
  await rememberTurn(chat, plain);
  assert.deepEqual(await turnChanges(chat, plain), { files: [] }, "a folder without Git has no undo");
  await assert.rejects(turnChanges("../x", cwd), /Choose a conversation/);
});

/** A turn that edited keep.ts and added made.ts, and is over. */
async function finishedTurn(t: Parameters<typeof project>[0], chat: string) {
  const { cwd, git } = await project(t);
  const read = (file: string) => readFileSync(join(cwd, file), "utf8"), has = (file: string) => existsSync(join(cwd, file));
  await rememberTurn(chat, cwd);
  await writeFile(join(cwd, "src/keep.ts"), "one\n2\nthree\n");
  await writeFile(join(cwd, "made.ts"), "the turn made this\n");
  await endTurn(chat, cwd);
  return { cwd, git, read, has };
}

test("another file changed after the turn survives an undo", async t => {
  const chat = "chat-undo-other", { cwd, read, has } = await finishedTurn(t, chat);
  await writeFile(join(cwd, "gone.ts"), "the owner's later edit\n");
  assert.deepEqual((await turnChanges(chat, cwd)).files.map(file => file.path), ["made.ts", "src/keep.ts"]);
  assert.equal(await undoTurn(chat, cwd, false), 2);
  assert.equal(read("gone.ts"), "the owner's later edit\n");
  assert.equal(read("src/keep.ts"), "one\ntwo\nthree\n");
  assert.equal(has("made.ts"), false);
});

test("a file of the turn that was changed again stays and is counted", async t => {
  const chat = "chat-undo-again", { cwd, read, has } = await finishedTurn(t, chat);
  await writeFile(join(cwd, "src/keep.ts"), "one\n2\nthree\nfour\n");
  const seen = await turnChanges(chat, cwd);
  assert.deepEqual([seen.files.map(file => file.path), seen.kept], [["made.ts"], 1]);
  assert.equal(await undoTurn(chat, cwd, false), 1);
  assert.equal(read("src/keep.ts"), "one\n2\nthree\nfour\n");
  assert.equal(has("made.ts"), false);
});

test("a file somebody else added after the turn is not deleted", async t => {
  const chat = "chat-undo-added", { cwd, read } = await finishedTurn(t, chat);
  await writeFile(join(cwd, "mine.ts"), "not the turn's\n");
  await undoTurn(chat, cwd, false);
  assert.equal(read("mine.ts"), "not the turn's\n");
});

test("redo brings back only what undo changed and keeps an edit made in between", async t => {
  const chat = "chat-undo-redo", { cwd, read, has } = await finishedTurn(t, chat);
  await undoTurn(chat, cwd, false);
  await writeFile(join(cwd, "gone.ts"), "edited after the undo\n");
  await writeFile(join(cwd, "src/keep.ts"), "written again\n");
  const seen = await turnChanges(chat, cwd);
  assert.deepEqual([seen.redo, seen.files.map(file => file.path), seen.kept], [true, ["made.ts"], 1]);
  assert.equal(await undoTurn(chat, cwd, true), 1);
  assert.equal(read("gone.ts"), "edited after the undo\n");
  assert.equal(read("src/keep.ts"), "written again\n");
  assert.equal(has("made.ts"), true);
});

test("a redo with nothing left to bring back is spent", async t => {
  const chat = "chat-undo-spent", { cwd, read } = await finishedTurn(t, chat);
  await undoTurn(chat, cwd, false);
  await writeFile(join(cwd, "src/keep.ts"), "written again\n");
  await writeFile(join(cwd, "made.ts"), "somebody's new file\n");
  assert.equal(await undoTurn(chat, cwd, true), 0);
  assert.equal(read("made.ts"), "somebody's new file\n");
  assert.equal((await turnChanges(chat, cwd)).redo, undefined);
});

test("a path the turn removed and somebody filled again is not overwritten", async t => {
  const chat = "chat-undo-filled", { cwd, git } = await project(t);
  await rememberTurn(chat, cwd);
  await rm(join(cwd, "gone.ts"));
  await rm(join(cwd, "src/keep.ts"));
  await endTurn(chat, cwd);
  // Back again, but where a snapshot cannot see it.
  await writeFile(join(cwd, "gone.ts"), "the new one\n");
  await writeFile(join(cwd, ".gitignore"), "ignored.log\ngone.ts\n");
  git("rm", "--quiet", "--cached", "gone.ts");
  const seen = await turnChanges(chat, cwd);
  assert.deepEqual([seen.files.map(file => file.path), seen.kept], [["src/keep.ts"], 1]);
  await undoTurn(chat, cwd, false);
  assert.equal(readFileSync(join(cwd, "gone.ts"), "utf8"), "the new one\n");
});

test("a turn with no snapshot of its end undoes what changed up to now", async t => {
  const chat = "chat-undo-old", { cwd } = await project(t);
  await rememberTurn(chat, cwd);
  await writeFile(join(cwd, "src/keep.ts"), "the turn\n");
  await writeFile(join(cwd, "gone.ts"), "later\n");
  const seen = await turnChanges(chat, cwd);
  assert.deepEqual([seen.files.map(file => file.path), seen.kept], [["gone.ts", "src/keep.ts"], undefined]);
  assert.equal(await undoTurn(chat, cwd, false), 2);
});

test("the end of a turn is noted before the next one is remembered", async t => {
  const chat = "chat-undo-order", { root, cwd, git } = await project(t);
  await rememberTurn(chat, cwd);
  await writeFile(join(cwd, "src/keep.ts"), "first turn\n");
  // A git that takes its time over one snapshot, so the end is still being written when the next message goes.
  const path = process.env.PATH ?? "", real = execFileSync("/bin/sh", ["-c", "command -v git"]).toString().trim();
  await mkdir(join(root, "bin"));
  await writeFile(join(root, "bin/git"), `#!/bin/sh\ncase "$*" in *commit-tree*) if [ -e '${root}/slow' ]; then rm '${root}/slow'; sleep 1; fi ;; esac\nexec '${real}' "$@"\n`, { mode: 0o700 });
  await writeFile(join(root, "slow"), "");
  process.env.PATH = `${join(root, "bin")}:${path}`;
  t.after(() => { process.env.PATH = path; });
  const ending = endTurn(chat, cwd);
  await rememberTurn(chat, cwd);
  await ending;
  assert.throws(() => git("rev-parse", "--verify", "--quiet", `refs/ryoni/end/${chat}`), "the first turn's end does not outlive it");
});

test("undo does not take a file that was there before the turn for a new one", async t => {
  const chat = "chat-undo-unseen", { cwd } = await project(t), has = (file: string) => existsSync(join(cwd, file));
  await writeFile(join(cwd, ".gitignore"), ".env\nlocal/\n");
  await writeFile(join(cwd, ".env"), "SECRET\n");
  await mkdir(join(cwd, "local"));
  await writeFile(join(cwd, "local/db"), "data\n");
  await writeFile(join(cwd, "dump.sql"), Buffer.alloc(6 * 1024 * 1024));
  await rememberTurn(chat, cwd);
  await writeFile(join(cwd, ".gitignore"), "dist/\n");
  await writeFile(join(cwd, "dump.sql"), "trimmed\n");
  await writeFile(join(cwd, "made.ts"), "m\n");
  await endTurn(chat, cwd);
  const seen = await turnChanges(chat, cwd);
  assert.deepEqual([seen.files.map(file => file.path), seen.kept], [[".gitignore", "made.ts"], undefined]);
  await undoTurn(chat, cwd, false);
  assert.deepEqual([".env", "local/db", "dump.sql", "made.ts"].map(has), [true, true, true, false]);
});

test("redo does not delete a file the turn began to ignore", async t => {
  const chat = "chat-redo-unseen", { cwd } = await project(t), has = (file: string) => existsSync(join(cwd, file));
  await writeFile(join(cwd, ".env"), "SECRET\n");
  await rememberTurn(chat, cwd);
  await writeFile(join(cwd, ".gitignore"), ".env\n");
  await endTurn(chat, cwd);
  await undoTurn(chat, cwd, false);
  await undoTurn(chat, cwd, true);
  assert.equal(has(".env"), true);
});

test("undo keeps what would be removed to put a file of the turn back", async t => {
  const chat = "chat-undo-room", { cwd } = await project(t), has = (file: string) => existsSync(join(cwd, file));
  await writeFile(join(cwd, ".gitignore"), "*.log\nsrc\n");
  await rememberTurn(chat, cwd);
  // One file became a folder, one is gone, and so is a whole folder.
  await rm(join(cwd, "gone.ts"));
  await mkdir(join(cwd, "gone.ts"));
  await writeFile(join(cwd, "gone.ts/main"), "m\n");
  await writeFile(join(cwd, ".editorconfig"), "made\n");
  await rm(join(cwd, "src"), { recursive: true });
  await endTurn(chat, cwd);
  // What Git cannot see now stands where they were.
  await writeFile(join(cwd, "gone.ts/owner.log"), "precious\n");
  await writeFile(join(cwd, "src"), "precious too\n");
  assert.equal((await turnChanges(chat, cwd)).kept, 3);
  await undoTurn(chat, cwd, false);
  assert.equal(readFileSync(join(cwd, "gone.ts/owner.log"), "utf8"), "precious\n");
  assert.equal(readFileSync(join(cwd, "src"), "utf8"), "precious too\n");
  assert.equal(has(".editorconfig"), false);
});

test("a turn that swapped a file and a folder is undone and redone", async t => {
  const chat = "chat-undo-swap", { cwd } = await project(t), read = (file: string) => readFileSync(join(cwd, file), "utf8");
  await rememberTurn(chat, cwd);
  await rm(join(cwd, "gone.ts"));
  await mkdir(join(cwd, "gone.ts"));
  await writeFile(join(cwd, "gone.ts/a"), "in a folder now\n");
  await rm(join(cwd, "src"), { recursive: true });
  await writeFile(join(cwd, "src"), "a file now\n");
  await endTurn(chat, cwd);
  await undoTurn(chat, cwd, false);
  assert.deepEqual([read("gone.ts"), read("src/keep.ts")], ["bye\n", "one\ntwo\nthree\n"]);
  await undoTurn(chat, cwd, true);
  assert.deepEqual([read("gone.ts/a"), read("src")], ["in a folder now\n", "a file now\n"]);
});

test("a file whose name is not UTF-8 stays, and does not stop undo half way", async t => {
  const chat = "chat-undo-latin", { cwd, git } = await project(t);
  const old = Buffer.concat([Buffer.from(`${cwd}/caf`), Buffer.from([0xe9]), Buffer.from(".txt")]);
  await writeFile(old, "before\n");
  git("add", "."); git("commit", "--quiet", "-m", "Old name");
  await rememberTurn(chat, cwd);
  await writeFile(old, "the turn\n");
  await writeFile(join(cwd, "gone.ts"), "the turn\n");
  await writeFile(join(cwd, "fresh.ts"), "new\n");
  await endTurn(chat, cwd);
  const { files, kept } = await turnChanges(chat, cwd);
  assert.deepEqual([files.map(file => file.path), kept], [["fresh.ts", "gone.ts"], 1]);
  await undoTurn(chat, cwd, false);
  assert.equal(readFileSync(join(cwd, "gone.ts"), "utf8"), "bye\n");
  assert.equal(readFileSync(old, "utf8"), "the turn\n");
});

test("a repository made inside the project does not stop undo half way", async t => {
  const chat = "chat-undo-nested", { cwd } = await project(t);
  await rememberTurn(chat, cwd);
  await writeFile(join(cwd, "gone.ts"), "the turn\n");
  await mkdir(join(cwd, "tool"));
  await writeFile(join(cwd, "tool/f"), "f\n");
  const inner = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], { cwd: join(cwd, "tool"), stdio: "pipe" });
  inner("init", "--quiet"); inner("add", "."); inner("commit", "--quiet", "-m", "In");
  await endTurn(chat, cwd);
  await undoTurn(chat, cwd, false);
  assert.equal(existsSync(join(cwd, "tool/f")), true);
  await undoTurn(chat, cwd, true);
  assert.equal(readFileSync(join(cwd, "gone.ts"), "utf8"), "the turn\n");
});

test("an undo that fails half way still offers redo", async t => {
  const chat = "chat-undo-broke", { cwd } = await project(t);
  await rememberTurn(chat, cwd);
  await writeFile(join(cwd, "gone.ts"), "the turn\n");
  await writeFile(join(cwd, "src/made.ts"), "m\n");
  await endTurn(chat, cwd);
  await chmod(join(cwd, "src"), 0o500);
  t.after(() => chmod(join(cwd, "src"), 0o700).catch(() => undefined));
  await assert.rejects(undoTurn(chat, cwd, false));
  await chmod(join(cwd, "src"), 0o700);
  assert.equal((await turnChanges(chat, cwd)).redo, true);
});

test("a second undo from a window that has not seen the first is refused", async t => {
  const chat = "chat-undo-twice", { cwd } = await project(t);
  await rememberTurn(chat, cwd);
  await writeFile(join(cwd, "gone.ts"), "the turn\n");
  await undoTurn(chat, cwd, false);
  await writeFile(join(cwd, "mine.ts"), "the owner's\n");
  await assert.rejects(undoTurn(chat, cwd, false), /already undone/);
  assert.equal(existsSync(join(cwd, "mine.ts")), true);
  await undoTurn(chat, cwd, true);
  assert.equal(readFileSync(join(cwd, "gone.ts"), "utf8"), "the turn\n");
});

test("a change in the same tick as Git's index is still in the snapshot", async t => {
  const chat = "chat-undo-racy", { cwd, git } = await project(t);
  git("config", "core.trustctime", "false");
  const at = new Date(Math.floor(Date.now() / 1000) * 1000 - 100_000), file = join(cwd, "gone.ts");
  await utimes(file, at, at);
  git("add", "gone.ts");
  // Same size, same time as the index knows: only the index's own time says to read the file again.
  await writeFile(file, "BYE\n");
  await utimes(file, at, at);
  await utimes(join(cwd, ".git/index"), at, at);
  await rememberTurn(chat, cwd);
  await writeFile(file, "the turn, longer\n");
  await endTurn(chat, cwd);
  await undoTurn(chat, cwd, false);
  assert.equal(readFileSync(file, "utf8"), "BYE\n");
});

test("one change of a file is taken out and put back, and a file that moved on is refused", async t => {
  const { cwd: dir, git } = await project(t);
  const lines = Array.from({ length: 40 }, (_, at) => "line " + at);
  await writeFile(join(dir, "long.txt"), lines.join("\n") + "\n");
  git("add", "long.txt"); git("commit", "--quiet", "-m", "Long");
  const edited = [...lines];
  edited[2] = "top changed"; edited[35] = "bottom changed";
  await writeFile(join(dir, "long.txt"), edited.join("\n") + "\n");
  // The window sends a change the way it drew it, from the same parser the panel uses.
  const shown = async () => parsePatch((await workspaceDiff(dir, "working")).files.find(file => file.path === "long.txt")?.patch ?? "")
    .map(hunk => hunk.lines.map(line => ({ context: " ", add: "+", remove: "-" })[line.kind] + line.text).join("\n"));
  const hunks = await shown();
  assert.equal(hunks.length, 2);

  await workspaceRevert(dir, "long.txt", 1, hunks[1], false);
  const kept = [...lines]; kept[2] = "top changed";
  assert.equal(readFileSync(join(dir, "long.txt"), "utf8"), kept.join("\n") + "\n", "only the second change went");
  await workspaceRevert(dir, undefined, undefined, undefined, true);
  assert.equal(readFileSync(join(dir, "long.txt"), "utf8"), edited.join("\n") + "\n", "undo puts it back");
  await assert.rejects(workspaceRevert(dir, undefined, undefined, undefined, true), /nothing to put back/);

  edited[35] = "bottom changed again";
  await writeFile(join(dir, "long.txt"), edited.join("\n") + "\n");
  await assert.rejects(workspaceRevert(dir, "long.txt", 1, hunks[1], false), /changed since it was shown/);
  assert.equal(readFileSync(join(dir, "long.txt"), "utf8"), edited.join("\n") + "\n", "a refused revert touches nothing");
  await assert.rejects(workspaceRevert(dir, "../long.txt", 0, hunks[0], false), /in this project/);

  await workspaceRevert(dir, "long.txt", undefined, undefined, false);
  assert.equal(readFileSync(join(dir, "long.txt"), "utf8"), lines.join("\n") + "\n", "without a change named, the whole file goes back");
});

test("a new file is removed and a deleted one is restored, and each can be put back", async t => {
  const { cwd: dir } = await project(t);
  const has = (path: string) => existsSync(join(dir, path));
  // Asked from a folder inside the repository, where the file's name is not its path from the top.
  const src = join(dir, "src"), words = "#!/bin/sh\necho made by the agent";
  await writeFile(join(src, "new tool.sh"), words, { mode: 0o755 });
  await workspaceRevert(src, "new tool.sh", undefined, undefined, false);
  assert.equal(has("src/new tool.sh"), false, "reverting a file Git does not know removes it");
  assert.equal(readFileSync(join(src, "keep.ts"), "utf8"), "one\ntwo\nthree\n", "and nothing beside it");
  await workspaceRevert(src, undefined, undefined, undefined, true);
  assert.equal(readFileSync(join(src, "new tool.sh"), "utf8"), words, "undo writes it again, with no line end added");
  assert.equal(statSync(join(src, "new tool.sh")).mode & 0o111, 0o111, "and still runnable");

  await rm(join(dir, "gone.ts"));
  await workspaceRevert(dir, "gone.ts", undefined, undefined, false);
  assert.equal(readFileSync(join(dir, "gone.ts"), "utf8"), "bye\n", "reverting a deleted file brings it back");
  await workspaceRevert(dir, undefined, undefined, undefined, true);
  assert.equal(has("gone.ts"), false, "and undo deletes it again");

  await writeFile(join(dir, "big.bin"), Buffer.alloc(5 * 1024 * 1024 + 1, 7));
  await assert.rejects(workspaceRevert(dir, "big.bin", undefined, undefined, false), /over 5 MB/);
  assert.equal(has("big.bin"), true, "a new file too large to put back is left alone");
  await assert.rejects(workspaceRevert(dir, "src/keep.ts", undefined, undefined, false), /no changes to revert/);
  await assert.rejects(workspaceRevert(dir, "never.txt", undefined, undefined, false), /no longer there/);
});

test("the words a model gets for a commit hold the chosen files only, new ones too, without secrets", async t => {
  const { cwd } = await project(t);
  await writeFile(join(cwd, "src/keep.ts"), "one\n2\nthree\n");
  await writeFile(join(cwd, "gone.ts"), "bye for now\n");
  await writeFile(join(cwd, "src/fresh.ts"), "export const key = \"sk-test-1234567890abcdef\";\nexport const size = 3;\n");
  const draft = await commitDraft(cwd, ["src/keep.ts", "src/fresh.ts"]);
  assert.match(draft, /Recent commit subjects in this repository:\nStart/);
  assert.match(draft, /-two\n\+2/, "the change to a tracked file");
  assert.match(draft, /\+export const size = 3;/, "the content of a file Git does not know yet");
  assert.doesNotMatch(draft, /gone\.ts|bye for now/, "a file left out of the commit is left out of the words");
  assert.doesNotMatch(draft, /sk-test-1234567890abcdef/, "a key in the patch never reaches the model");
  await writeFile(join(cwd, "big.txt"), "x".repeat(60_000));
  const long = await commitDraft(cwd, ["big.txt", "src/keep.ts"]);
  assert.ok(long.length < 26_000 && long.includes("[cut here: the rest is not shown]"), "a large change is cut to fit");
  await assert.rejects(commitDraft(cwd, ["../outside.ts"]), /Choose the changed files/);
  await assert.rejects(commitDraft(cwd, ["src/old name.ts"]), /no changes to describe/);
  assert.match(commitAsk(draft), /at most 72 characters[\s\S]*Changes to commit:/);
  assert.equal(commitSubject("```\nFix the caret jump\n```\nIt keeps the caret."), "Fix the caret jump");
  assert.equal(commitSubject("Commit message: \"Add the size constant\"\n"), "Add the size constant");
  assert.equal(commitSubject("\n\n"), "");
});

test("folders without Git and repositories without commits still open", async t => {
  const root = await mkdtemp(join(tmpdir(), "ryoni-plain-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "node_modules/x"), { recursive: true });
  await writeFile(join(root, "node_modules/x/index.js"), "");
  await writeFile(join(root, "a.txt"), "hi");
  assert.equal((await workspaceDiff(root, "working")).repository, false);
  assert.deepEqual((await workspaceFiles(root)).files, ["a.txt"]);
  execFileSync("git", ["init", "--quiet"], { cwd: root });
  execFileSync("git", ["add", "a.txt"], { cwd: root });
  assert.equal((await workspaceDiff(root, "working")).files.find(file => file.path === "a.txt")?.status, "added");
});

test("project files list what Git sees, and reading stays inside the project", async t => {
  const { root, cwd } = await project(t);
  await writeFile(join(root, "secret.txt"), "outside");
  await symlink(join(root, "secret.txt"), join(cwd, "link.txt"));
  await symlink(join(cwd, "src/keep.ts"), join(cwd, "inside.ts"));
  await writeFile(join(cwd, "ignored.log"), "no");
  await rm(join(cwd, "gone.ts"));
  const { files } = await workspaceFiles(cwd);
  assert.ok(files.includes("src/keep.ts"));
  assert.ok(!files.includes("ignored.log") && !files.includes("gone.ts"));
  assert.equal((await workspaceFile(cwd, "src/keep.ts")).text, "one\ntwo\nthree\n");
  assert.equal((await workspaceFile(cwd, "inside.ts")).text, "one\ntwo\nthree\n");
  await assert.rejects(workspaceFile(cwd, "link.txt"), /outside the project/);
  await assert.rejects(workspaceFile(cwd, "../secret.txt"), /outside the project/);
  await assert.rejects(workspaceFile(cwd, "/etc/hostname"), /Choose a file/);
  await assert.rejects(workspaceFile(cwd, "src"), /regular file/);
});

test("a file a Chat chat wrote opens from its reply and from the Files panel", async t => {
  const home = await mkdtemp(join(tmpdir(), "ryoni-tools-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const workdir = join(home, "Ryoni/Chats/2026-12-23-ab12");
  await mkdir(workdir, { recursive: true });
  await writeFile(join(workdir, "lunch_menu_plan.md"), "# Lunch\n");
  const folder = chatFolder({ cwd: home, workdir })!;
  // A reply names the file on its own, or with the whole path it was written to.
  for (const href of ["lunch_menu_plan.md", join(workdir, "lunch_menu_plan.md")]) {
    const { path } = projectCitation(href, folder)!;
    assert.equal((await workspaceFile(folder, path)).text, "# Lunch\n", href);
  }
  assert.deepEqual((await workspaceFiles(folder)).files, ["lunch_menu_plan.md"], "and the panel lists that folder, not the home folder");
  assert.equal(chatFolder({ cwd: home }), home, "a project chat keeps its project");
  const view = readFileSync("src/components/chat/chats.tsx", "utf8");
  assert.match(view, /const cwd = chatFolder\(current\)/u, "the Files panel is on that folder");
  assert.match(view, /project: folder \? \{ cwd: folder, open: openFile \}/u, "and so are the links in a reply");
});

test("a terminal runs in its project, resizes, replays its output and closes", async t => {
  const { cwd } = await project(t);
  process.env.SHELL = "/bin/sh";
  const { id } = await openTerminal(cwd, 90, 21);
  t.after(() => closeTerminal(id));
  let text = "";
  const unwatch = watchTerminal(id, (frame: TerminalFrame) => { text += frame.replay ?? frame.data ?? ""; });
  const until = async (pattern: RegExp) => {
    for (let i = 0; i < 200 && !pattern.test(text); i++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.match(text, pattern);
  };
  writeTerminal(id, "echo \"at=$(pwd) size=$(stty size)\"\r");
  await until(/at=\S+\/app size=21 90/);
  await resizeTerminal(id, 120, 40);
  writeTerminal(id, "echo \"size=$(stty size)\"\r");
  await until(/size=40 120/);
  assert.equal(await terminalsBusy(), false);
  writeTerminal(id, "echo \"pid=$$ shell=$SHELL\"; sleep 1; echo fin\"ished\"\r");
  await until(/shell=\/bin\/sh/);
  assert.equal(await terminalsBusy(), true);
  await until(/finished/);
  unwatch();
  let replay = "";
  watchTerminal(id, frame => { replay += frame.replay ?? ""; })();
  assert.match(replay, /size=40 120/);
  closeTerminal(id);
  assert.throws(() => writeTerminal(id, "x"), /has closed/);
  const shell = text.match(/pid=(\d+)/)![1];
  for (let i = 0; i < 100 && existsSync(`/proc/${shell}`); i++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(!existsSync(`/proc/${shell}`), "closing the terminal ends its shell");
});
