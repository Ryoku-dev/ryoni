import { strict as assert } from "node:assert";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { folderReplies, foldLiveSteps, foldRepeated, foldTurns, splitWork, labelsForActivity, stays, repeatPhrase, retryTurn, type TimelineRow } from "./src/lib/turn-fold";
import { actionPhrase, commandExit, commandPhrase, deniedPhrase, deniedTitle, doctorTarget, doctorTitle, failureDetail, failureReason, stepPath, stopped, toolPhrase, waitingPhrase, withoutTools } from "./src/lib/tool-phrase";
import { chatBrowserUrl, ompSourceUrl, projectCitation, shownLinkUrl, type OmpActivity, type OmpPick, type OmpSource, type OmpTranscriptMessage } from "./src/chat/transcript-api";

const tool = (id: string, state: OmpActivity["state"] = "complete", name = "bash"): OmpActivity => ({ id, name, state, kind: "tool" }) as OmpActivity;
const row = (id: string, role: "user" | "bot", at: number, rest: Partial<OmpTranscriptMessage> = {}): TimelineRow => ({ key: id, message: { id, role, text: id, at, ...rest } });
const shape = (rows: ReturnType<typeof foldTurns>): unknown[] => rows.map(item => "worked" in item ? [item.ms, ...shape(item.worked)]
  : "activity" in item ? item.activity.map(step => step.id).join("+") : "message" in item ? item.message.text || "steps" : item.key);

test("live progress keeps failures, subagents, answers and the current operation in order", () => {
  const activity = (row: OmpActivity) => ({ kind: "activity" as const, id: row.id, activity: row });
  const thought = (id: string) => ({ id, kind: "thinking" as const, text: id });
  const rows = foldLiveSteps([thought("a"), activity(tool("b")), thought("c"), activity(tool("d", "error")), thought("e"),
    { id: "f", kind: "text", text: "Ready." }, activity(tool("g", "running")),
    activity({ ...tool("parent"), children: [{ ...tool("worker"), kind: "subagent" }] }),
    activity({ ...tool("source"), sources: [{ title: "Docs", url: "https://example.org" }] }), thought("h")], true);
  assert.deepEqual(rows.map(row => row.kind === "steps" ? row.parts.map(part => part.id) : row.id),
    [["a", "b", "c"], "d", ["e"], "f", "g", "parent", "source", "h"]);
});

test("a file the turn wrote folds into its step group and is counted with it", () => {
  const wrote = { ...tool("w", "complete", "write"), summary: "notes.md", resultFile: "/work/notes.md" };
  const rows = foldTurns([row("ask", "user", 0), row("step", "bot", 1000, { activity: [tool("r"), wrote] }), row("answer", "bot", 5000)]);
  const group = rows.find(item => "worked" in item);
  assert.ok(group && "worked" in group);
  assert.ok(!rows.some(item => "activity" in item && item.activity.some(step => step.id === "w")), "the write does not sit after the group");
  assert.match(labelsForActivity(group.worked.flatMap(item => "message" in item ? item.message.activity ?? [] : [])), /Edited 1 file/);
  const answer = rows.at(-1)!;
  assert.deepEqual("message" in answer && answer.message.made, ["/work/notes.md"], "the answer still knows which file it may link");
});

test("Retry sends the unanswered message again, and goes on when part of the work is there", () => {
  const said = (id: string, role: "user" | "bot") => ({ id, role, text: id, at: 1 });
  const saved = (message: { id: string }) => !message.id.includes(":");
  assert.deepEqual(retryTurn([said("old", "bot"), said("ask", "user")], saved), said("ask", "user"));
  assert.equal(retryTurn([said("ask", "user"), said("half", "bot")], saved), "Continue");
  assert.equal(retryTurn([said("live:1", "user")], saved), "Continue", "a row with no saved id cannot be sent from its place");
  const shortened = { ...said("note", "bot"), role: "event" as const };
  assert.deepEqual(retryTurn([said("ask", "user"), shortened], saved), said("ask", "user"), "Ryoni's own line is not an answer");
  assert.equal(retryTurn([], saved), undefined);
});

test("saving a note says so, and no tool name reaches the owner", () => {
  assert.equal(toolPhrase("ryoni_memory", undefined, false, "remember"), "Saved to memory");
  assert.equal(toolPhrase("ryoni_memory", undefined, false, "read"), "Checked memory");
  assert.equal(withoutTools("SSH credentials (declined via ryoni_secret), plus the username"), "SSH credentials (declined), plus the username");
});

test("a denied step is counted as denied, never as failed", () => {
  const denied = { ...tool("no"), denied: true as const };
  assert.equal(labelsForActivity([tool("ran"), denied]), "Ran 1 command, 1 denied");
  assert.equal(labelsForActivity([denied]), "1 denied");
  assert.equal(labelsForActivity([tool("ran"), denied, tool("bad", "error")], 1), "Ran 2 commands, 1 failed, 1 denied");
});

test("activity counts distinct files without hiding other calls", () => {
  const file = (id: string, summary: string, name = "read") => ({ ...tool(id, "complete", name), summary });
  const reads = [file("1", "Menu.tsx"), file("2", "./Menu.tsx")];
  const edits = [file("3", "Menu.tsx", "edit"), file("4", "Menu.tsx", "write")];
  assert.equal(labelsForActivity([...reads, ...edits]), "Edited 1 file · Read 1 file");
  assert.equal(labelsForActivity([...reads, file("5", "other/Menu.tsx"), ...edits, tool("run")]), "Edited 1 file · Ran 1 command · Read 2 files");
  const many = [...Array(6)].map((_, at) => tool(`run${at}`)).concat(["a.ts", "b.ts", "c.ts", "d.ts"].map(name => file(name, name, "edit")),
    [...Array(2)].map((_, at) => tool(`todo${at}`, "complete", "todo")), reads);
  assert.equal(labelsForActivity(many), "Edited 4 files · Ran 6 commands · Read 1 file · 2 other actions");
  assert.equal(labelsForActivity([file("1", "truncated…"), file("2", "truncated…")]), "Read 2 files");
  assert.equal(labelsForActivity([tool("a"), tool("b")]), "Ran 2 commands");
});

test("a finished turn keeps its answer, and what failed or was shown", () => {
  const rows: TimelineRow[] = [row("ask", "user", 1_000), { key: "a", activity: [tool("read"), tool("broke", "error"), tool("chart", "complete", "ryoni_show")] },
    row("On it", "bot", 4_000), row("done", "bot", 9_000, { endedAt: 11_000 })];
  assert.deepEqual(shape(foldTurns(rows)), ["ask", [10_000, "read", "On it"], "broke+chart", "done"]);
  const running = rows.slice(0, 3);
  running.push(row("Next", "bot", 5_000, { activity: [tool("run", "running")], sequence: [{ kind: "text", text: "Next" }, { kind: "activity", id: "run" }] }));
  assert.deepEqual(foldTurns(running), running, "the running turn is left as it is");
});

test("a folded answer keeps the pages its steps read, so their links stay links", () => {
  const search = { ...tool("find", "complete", "web_search"), sources: [{ url: "https://example.org/guide", title: "Guide" }] };
  const rows: TimelineRow[] = [row("ask", "user", 1_000), row("done", "bot", 9_000, { endedAt: 11_000, activity: [tool("read"), search] })];
  const answer = foldTurns(rows).at(-1);
  assert.ok(answer && "message" in answer);
  assert.equal(answer.message.activity, undefined, "the steps moved under Worked for");
  assert.deepEqual(answer.message.sources?.map(source => source.url), ["https://example.org/guide"]);
});

test("text written before the last tool call is a step too", () => {
  const rows = [row("ask", "user", 1_000), row("Looking done", "bot", 3_000, { activity: [tool("read")],
    sequence: [{ kind: "text", text: "Looking" }, { kind: "activity", id: "read" }, { kind: "text", text: "done" }] })];
  assert.deepEqual(shape(foldTurns(rows)), ["ask", [2_000, "steps"], "done"]);
});

test("a prose reply that the build nudge turned into work stays under the work", () => {
  // Ryoni merges the steps taken after a nudge into the reply that only described a plan, so the
  // plan reads as one of the steps and the real answer is the only line left outside.
  const rows = [row("ask", "user", 1_000),
    row("Here is the script", "bot", 3_000, { activity: [tool("write", "complete", "write")],
      sequence: [{ kind: "text", text: "Here is the script" }, { kind: "activity", id: "write" }] }),
    row("wrote it", "bot", 9_000, { endedAt: 10_000 })];
  assert.deepEqual(shape(foldTurns(rows)), ["ask", [9_000, "Here is the script"], "wrote it"]);
});

test("a plain answer, a turn without an answer and several turns stay readable", () => {
  const plain = [row("hi", "user", 1_000), row("hello", "bot", 2_000)];
  assert.deepEqual(foldTurns(plain), plain);
  const stopped: TimelineRow[] = [row("go", "user", 3_000), { key: "b", activity: [tool("cut", "cancelled")] }];
  assert.deepEqual(foldTurns([...plain, ...stopped]), [...plain, ...stopped]);
});

test("file links stay inside the current project and never accept external URL schemes", () => {
  assert.deepEqual(projectCitation("src/index.ts:23"), { path: "src/index.ts", line: 23 });
  assert.deepEqual(projectCitation("./docs/Read%20me.md#L7-L9"), { path: "docs/Read me.md", line: 7 });
  assert.deepEqual(projectCitation("/project/src/menu.ts", "/project"), { path: "src/menu.ts", line: undefined });
  for (const url of ["/projects/other", "//host/share", "file:///file", "../key", "./%2e%2e/other", "https://site.test/a.js",
    "data:text/plain,a", "javascript:alert(1)", "bad%00file", "bad%zz", "notes.md?x=1", "#heading"]) {
    assert.equal(projectCitation(url, "/project"), undefined, url);
  }
  assert.equal(ompSourceUrl("https://example.org/news?a=123#value"), "https://example.org/news?a=123#value");
  assert.equal(ompSourceUrl("https://example.org/news?token=abc12345#value"), "https://example.org/news");
  assert.equal(shownLinkUrl("https://example.org/news?a=123#value"), "https://example.org/news");
  assert.equal(ompSourceUrl("https://user@example.org/news"), undefined);
});

test("a chat link opens the address as written, and plain http only where the name is public", () => {
  for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
    const origin = "http://" + host + ":4173";
    assert.equal(chatBrowserUrl(origin + "/about?user=abc#heading"), origin + "/about?user=abc#heading");
    assert.equal(ompSourceUrl(origin), undefined);
  }
  assert.equal(chatBrowserUrl("http://example.org"), "http://example.org/");
  assert.equal(chatBrowserUrl("https://93.184.216.34/news?d=3"), "https://93.184.216.34/news?d=3");
  for (const url of ["http://localhost.bad.test", "http://user@localhost", "ftp://127.0.0.1", "http://localhost/" + "a".repeat(80),
    "http://192.168.1.1", "http://10.1.2.3", "http://169.254.169.254/latest", "http://[fd00::8]/x", "http://printer/setup",
    "file:///tmp/test"]) assert.equal(chatBrowserUrl(url), undefined, url);
  assert.equal(chatBrowserUrl("https://example.org/a?next=%74oken%3Dabc12345"), "https://example.org/a");
  assert.equal(chatBrowserUrl("https://example.org/a?b=1&sig=AAA"), "https://example.org/a");
});

test("completed tool parents cannot hide a failed child or visual output behind a work summary", () => {
  const items = [{ ...tool("tool"), children: [tool("bad", "error")] }, { ...tool("browser"), images: [{ id: "screen" }] } as OmpActivity];
  const rows = [row("ask", "user", 100), row("done", "bot", 200, { activity: items })];
  assert.deepEqual(foldTurns(rows), rows);
});

test("a finished web search keeps its listing on screen with the snippet and price", () => {
  const listing: OmpSource = { title: "Best budget mechanical keyboards", url: "https://example.org/keys",
    snippet: "Ten tested picks under $100.", site: "Tom's Hardware", price: 89.99, currency: "USD", rating: 4.6,
    favicon: { id: "a".repeat(64), mimeType: "image/png", name: "Site icon" } };
  const search: OmpActivity = { ...tool("search", "complete", "web_search"), summary: "keyboards", sources: [listing] };
  const rows: TimelineRow[] = [row("ask", "user", 100), { key: "a", activity: [tool("read"), search] },
    row("done", "bot", 900, { endedAt: 1000 })];
  assert.deepEqual(shape(foldTurns(rows)), ["ask", [900, "read"], "search", "done"]);
  const kept = foldTurns(rows).find(item => "activity" in item);
  assert.deepEqual(kept && "activity" in kept ? kept.activity[0].sources : undefined, [listing]);
});

test("a finished turn keeps its recommended picks on screen, above the answer", () => {
  const cards: OmpPick[] = [{ name: "Fuunji", why: "Tsukemen worth the queue.", url: "https://example.org/fuunji",
    price: 1200, currency: "JPY", rating: 4.5, badge: "Best value", image: { id: "b".repeat(64), mimeType: "image/jpeg", name: "Pick image" } }];
  const picks: OmpActivity = { ...tool("picks", "complete", "show_picks"), summary: "Ramen in Shinjuku", picks: cards };
  const rows: TimelineRow[] = [row("ask", "user", 100), { key: "a", activity: [tool("read"), picks] },
    row("done", "bot", 900, { endedAt: 1000 })];
  assert.deepEqual(shape(foldTurns(rows)), ["ask", [900, "read"], "picks", "done"], "the cards are not a step to fold away");
  const kept = foldTurns(rows).find(item => "activity" in item);
  assert.deepEqual(kept && "activity" in kept ? kept.activity[0].picks : undefined, cards);
  assert.deepEqual(foldLiveSteps([{ id: "p", kind: "activity", activity: picks }, { id: "t", kind: "text", text: "Go early." }], false)
    .map(part => part.kind === "steps" ? part.parts.map(step => step.id) : part.id), ["p", "t"], "live too");
});

test("a wall of the same failed step folds into one counted line", () => {
  const click = (id: string, state: OmpActivity["state"]): OmpActivity =>
    ({ id, name: "ryoni_browser", kind: "tool", state, visual: "browser", summary: "click" }) as OmpActivity;
  const rows = [...Array.from({ length: 20 }, (_, index) => click(`c${index}`, "error")), click("c20", "complete"), click("c21", "complete")];
  const folded = foldRepeated(rows);
  assert.equal(folded.length, 1, "the whole run of the same step folds into one line");
  const group = folded[0];
  assert.ok("items" in group);
  if (!("items" in group)) return;
  assert.equal(group.items.length, 22);
  assert.equal(group.failed, 20);
  assert.equal(group.action, "clicked");
  assert.equal(repeatPhrase(group.items.length, group.action), "clicked 22 times");
  assert.deepEqual(foldRepeated([click("a", "error"), click("b", "error")]).length, 2, "two failures stay two rows");
  const shown = { ...click("s", "complete"), shown: { kind: "page", url: "https://example.org" } } as unknown as OmpActivity;
  assert.equal(foldRepeated([shown, shown, shown]).length, 3, "a step that shows a result never folds away");
});

test("a folded group keeps its target when the step has no action word", () => {
  const run = (id: string): OmpActivity => ({ id, name: "bash", kind: "tool", state: "complete", summary: "npm test" }) as OmpActivity;
  const [group] = foldRepeated([run("1"), run("2"), run("3")]);
  assert.ok("items" in group);
  if (!("items" in group)) return;
  assert.equal(group.action, "");
  assert.equal(repeatPhrase(3, group.action), "3 times");
});

test("the turn header counts the steps that failed", () => {
  assert.equal(labelsForActivity([tool("a"), tool("b")], 3), "Ran 2 commands, 3 failed");
  const browser = (id: string, state: OmpActivity["state"]): OmpActivity =>
    ({ id, name: "ryoni_browser", kind: "tool", state, visual: "browser", summary: "click" }) as OmpActivity;
  const rows: TimelineRow[] = [row("ask", "user", 1_000), { key: "a", activity: [browser("b1", "complete"), browser("b2", "error")] },
    row("done", "bot", 9_000, { endedAt: 11_000 })];
  const [asked, worked] = foldTurns(rows);
  assert.equal((asked as { key: string }).key, "ask");
  assert.ok("worked" in worked);
  if (!("worked" in worked)) return;
  assert.equal(worked.failed, 1);
  assert.equal(worked.ms, 10_000);
  const held = foldTurns([row("ask", "user", 1_000, { waited: 8_000 }), ...rows.slice(1)])[1];
  assert.equal("worked" in held && held.ms, 2_000, "a wait for a limit is not work");
});

test("a running step reads in the present tense and a finished one in the past", () => {
  assert.equal(toolPhrase("bash", undefined, true), "Running a command");
  assert.equal(toolPhrase("bash", undefined, false), "Ran a command");
  assert.equal(toolPhrase("ryoni_goal", undefined, false), "Checked the goal");
  assert.equal(toolPhrase("web_search", undefined, true), "Searching the web");
  assert.equal(actionPhrase("click", true), "clicking");
  assert.equal(actionPhrase("click", false), "clicked");
  assert.equal(actionPhrase("reload", false), "reloaded");
  assert.equal(actionPhrase("src/app.tsx", false), "");
});

test("every tool the engine registers has a phrase, and an unknown one still reads as words", () => {
  const dir = "../engine/src/";
  const names = new Set<string>();
  const walk = (folder: string) => { for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (entry.isDirectory()) walk(folder + entry.name + "/");
    else if (entry.name.endsWith(".ts")) for (const [, name] of readFileSync(folder + entry.name, "utf8").matchAll(/(?:\bname: |\btool\()"(ryoni_[a-z_]+)"/g)) names.add(name);
  } };
  walk(dir);
  assert.ok(names.size > 10, "found the engine's tools");
  for (const name of names) {
    assert.doesNotMatch(toolPhrase(name, undefined, true), /^Tool ·/, name);
    assert.doesNotMatch(toolPhrase(name, undefined, false), /^Tool ·/, name);
  }
  assert.equal(toolPhrase("fixture_thing", undefined, true), "Using fixture thing");
  assert.equal(toolPhrase("fixture_thing", undefined, false), "Used fixture thing");
  assert.equal(toolPhrase("ryoni_workspace", undefined, false), "Looked at your workspace");
});

// m5: "Ran a comma..." cut the command, which is the half the owner reads for.
test("a command row is the verb plus the command, and a run exit code is not a failure", () => {
  assert.equal(commandPhrase(false, "ryoku-shell bar list --json"), "Ran");
  assert.equal(commandPhrase(true, "ryoku-shell bar list --json"), "Running");
  assert.equal(commandPhrase(false), "Ran a command", "with no command to show the words stay whole");
  assert.equal(commandExit("bash", "complete", 1), "exit 1");
  assert.equal(commandExit("bash", "complete", 137), "exit 137");
  assert.equal(commandExit("bash", "complete", 0), "", "a clean run needs no note");
  assert.equal(commandExit("bash", "error", undefined), "", "a tool that could not run is shown as failed");
  assert.equal(commandExit("bash", "cancelled", 2), "", "an interrupted command says interrupted");
  assert.equal(commandExit("read", "complete", 1), "", "only a command has an exit code");
});

test("the reply that ends a turn which wrote files is the one that opens the folder", () => {
  const folder = "/home/nero/Ryoni/Chats/2026-12-21-ab12cd34";
  const wrote = { ...tool("w1", "complete", "write"), resultFile: "notes.md" };
  const rows = [row("ask", "user", 1_000),
    row("Looked", "bot", 3_000, { activity: [tool("read"), wrote] }),
    row("done", "bot", 9_000, { endedAt: 10_000 })];
  const folded = foldTurns(rows);
  const keys = folderReplies(folded, folder);
  const replies = folded.filter(row => "message" in row && row.message.role === "bot" && row.message.text).map(row => row.key);
  assert.deepEqual([...keys], replies.slice(-1), "the answer after the write opens the folder");
  const plain = foldTurns([row("ask2", "user", 20_000), row("quiet", "bot", 22_000, { endedAt: 23_000 })]);
  assert.deepEqual([...folderReplies(plain, folder)], [], "a turn that only answered gets no folder action");
  // The live shape: one message that wrote the file and answered in the same breath.
  const single = foldTurns([row("ask3", "user", 40_000),
    row("wrote and said", "bot", 42_000, { endedAt: 44_000, activity: [wrote], sequence: [{ kind: "activity", id: "w1" }, { kind: "text", text: "wrote and said" }] })]);
  assert.deepEqual([...folderReplies(single, folder)], ["wrote and said"], "the reply that wrote opens the folder");
});

test("only a write or a command that lands in the chat folder opens it", () => {
  const folder = "/home/nero/Ryoni/Chats/2026-12-21-ab12cd34";
  const turn = (steps: OmpActivity[]) => foldTurns([row("ask", "user", 1_000), { key: "a", activity: steps },
    row("done", "bot", 9_000, { endedAt: 10_000 })]);
  const ran = (id: string, command: string) => ({ ...tool(id, "complete", "bash"), summary: command });
  const wrote = (id: string, path: string) => ({ ...tool(id, "complete", "write"), resultFile: path });
  assert.deepEqual([...folderReplies(turn([wrote("w1", "notes.md")]), folder)], ["done"], "a relative write is in the chat folder");
  assert.deepEqual([...folderReplies(turn([wrote("w2", `${folder}/notes.md`)]), folder)], ["done"], "and so is the same path written in full");
  assert.deepEqual([...folderReplies(turn([wrote("w3", "/home/nero/.config/ryoku/shell.json")]), folder)], [], "a write elsewhere opens nothing");
  assert.deepEqual([...folderReplies(turn([{ ...tool("w4", "complete", "edit"), summary: "../keep/notes.md" }]), folder)], [], "a climb out of the folder opens nothing");
  assert.deepEqual([...folderReplies(turn([{ ...tool("w4b", "complete", "write"), summary: `${folder}/../../etc/x` }]), folder)], [], "an absolute path that climbs out opens nothing");
  assert.deepEqual([...folderReplies(turn([ran("b1", `python3 ${folder}/build.py`)]), folder)], ["done"], "a command naming a file in the folder counts");
  assert.deepEqual([...folderReplies(turn([ran("b2", "npm test")]), folder)], [], "a command with no path counts as nothing");
  assert.deepEqual([...folderReplies(turn([ran("b3", "curl -O https://example.org/build.sh")]), folder)], [], "a link is not a file it made");
  assert.deepEqual([...folderReplies(turn([ran("b4", "cat /etc/hosts")]), folder)], [], "reading elsewhere is not a build");
  assert.deepEqual([...folderReplies(turn([ran("b5", "sleep 0.5 && echo done")]), folder)], [], "a number is not a file name");
  assert.deepEqual([...folderReplies(turn([wrote("w5", "notes.md")]), "")], [], "a chat with no folder of its own offers nothing");
});

test("a listing tool reads like the command it is", () => {
  assert.equal(toolPhrase("ls", undefined, false), "Ran ls");
  assert.equal(toolPhrase("ls", undefined, true), "Running ls");
});

test("a step that never ran, never started or was refused does not read as done or running", () => {
  assert.equal(commandPhrase(false, "rm -rf x", "cancelled"), "Stopped, did not run");
  assert.equal(stopped, "Stopped, did not run");
  assert.equal(commandPhrase(false, "sleep 90", "cancelled", true), "Stopped", "a command that had started did run");
  assert.equal(commandPhrase(false, "ls", "complete"), "Ran");
  assert.equal(deniedPhrase("write"), "Did not write a file");
  assert.equal(deniedPhrase("bash"), "Did not run a command");
  assert.equal(waitingPhrase("bash"), "Waiting to run");
  assert.equal(waitingPhrase("ryoni_show"), "Waiting to use ryoni show");
});

test("the load tool reads as a sentence, not a raw name", () => {
  assert.equal(toolPhrase("load", undefined, false), "Loaded context");
  assert.equal(toolPhrase("load"), "Loading context");
});

test("a failed Prowl card kept outside the fold has room above the answer", () => {
  const css = readFileSync("src/components/chat/transcript.css", "utf8");
  assert.match(css, /\.omp-prowl-row\[data-state=error\]\s*\{[^}]*margin-block/);
});

test("a Doctor row names what it did, not 'Checked Ryoku check'", () => {
  assert.equal(doctorTitle("check", false), "Checked the system");
  assert.equal(doctorTitle("check boot-images", true), "Checking the system");
  assert.equal(doctorTitle("findings", false), "Read the last check");
  assert.equal(doctorTitle("settings updates", false), "Opened Settings");
  assert.equal(doctorTitle("nonsense", false), "Checked Ryoku");
  assert.equal(doctorTarget("check boot-images"), "boot images");
  assert.equal(doctorTarget("settings system-check"), "System check");
  assert.equal(doctorTarget("settings wallpaper-colours"), "Wallpaper & colours");
  assert.equal(doctorTarget("findings"), "");
});

test("a denied step is a row that says Denied by you", () => {
  assert.equal(deniedTitle, "Denied by you");
  assert.equal(stays({ ...tool("no"), denied: true as const }), true, "the row stays out of the fold");
  assert.equal(stays(tool("ran")), false);
});

test("steps you refused are not folded behind one tick", () => {
  const no = (id: string): OmpActivity => ({ ...tool(id, "denied"), summary: "rm -rf build", denied: true });
  assert.equal(foldRepeated([no("a"), no("b"), no("c")]).length, 3, "each no keeps its own row");
  const ran = (id: string): OmpActivity => ({ ...tool(id), summary: "rm -rf build" });
  assert.equal(foldRepeated([ran("a"), ran("b"), no("c")]).length, 3, "a refused step is not one of the times it ran");
});

test("a failed Doctor or workspace row hides the sandbox and tool names", () => {
  assert.equal(failureReason("ryoni_doctor", "this sandbox may only read /home"), "Doctor could not run here");
  assert.equal(failureReason("ryoni_doctor", "ENOENT: no such file or directory, open '/x/y'"), "Doctor could not run here");
  assert.equal(failureReason("ryoni_doctor", "This chat has read-only access, so nothing can be repaired here."), undefined);
  assert.equal(failureReason("ryoni_workspace", 'Validation failed for tool "ryoni_workspace": - topic: must be'), "Could not read the workspace");
  assert.equal(failureReason("bash", "Validation failed for tool bash"), "Could not run that step");
  assert.equal(failureReason("bash", "exit 1"), undefined);
});

test("a file step shows its path inside the project and keeps the file name whole", () => {
  const cwd = "/home/nero/ryoku-dev/public/apps/ryoni";
  assert.equal(stepPath("edit", `${cwd}/desktop/src/app.tsx`, cwd), "desktop/src/app.tsx");
  const long = `${cwd}/desktop/src/components/chat/settings-panel-with-a-long-name.tsx`;
  const shown = stepPath("write", long, cwd);
  assert.ok(shown.length <= 44 && shown.startsWith("…/") && shown.endsWith("/settings-panel-with-a-long-name.tsx"), shown);
  assert.equal(stepPath("read", "/etc/hosts", cwd), "/etc/hosts", "outside the project it stays as it is when short");
  assert.equal(stepPath("bash", "npm run a very long command line that is not a path at all", cwd), "npm run a very long command line that is not a path at all");
});

test("a failed show_picks that a later call made good leaves no red row, and a bare validation line is never shown", () => {
  const picks = { ...tool("good", "complete", "show_picks"), picks: [{ name: "A", why: "x" }, { name: "B", why: "y" }] } as OmpActivity;
  const miss = { ...tool("miss", "error", "show_picks"), error: 'Validation failed for tool "show_picks":' } as OmpActivity;
  const other = { ...tool("other", "error", "web_fetch"), error: "Timed out" } as OmpActivity;
  assert.deepEqual(splitWork([miss, picks]).kept.map(row => row.id), ["good"], "the retry is kept, the miss folds");
  assert.deepEqual(splitWork([picks, miss]).kept.map(row => row.id), ["good", "miss"], "a failure after the result is news");
  assert.deepEqual(splitWork([other, picks]).kept.map(row => row.id), ["other", "good"], "another tool's failure stays");
  const rows = foldTurns([row("ask", "user", 0), row("steps", "bot", 1000, { activity: [miss, picks] }), row("answer", "bot", 5000)]);
  const group = rows.find(item => "worked" in item);
  assert.ok(group && "worked" in group && group.failed === 0, "the folded miss is not counted as a failure");
  assert.equal(failureDetail('Validation failed for tool "show_picks":\n'), undefined);
  assert.match(failureDetail('Validation failed for tool "show_picks":\n- items: required') ?? "", /items: required/);
});
