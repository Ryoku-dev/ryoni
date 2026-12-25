import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import type { OmpClient } from "./src/harness/omp/client";

// The engine folders are read when the modules load, so they are set first.
const root = await mkdtemp(join(tmpdir(), "ryoni-show-"));
process.env.RYONI_ENGINE_HOME = join(root, "engine");
const { byteRange, serveShown, showCode, shownFromAnswer, shownText, showMedia } = await import("./src/shown-media");
const { answerSecretRequest, clearSecretFiles, endSecretTurn, requestSecret } = await import("./src/secret-requests");
const { answerConversationApproval, pendingConversationApprovals } = await import("./src/conversation-approvals");
const { approveOwnTool } = await import("./src/chat/host-tools");
const { maskSecrets, parseMasked } = await import("./src/secret-mask");
const { applyTranscriptEvent, nativeTranscript } = await import("./src/chat/transcript");
const { parseCsv } = await import("../desktop/src/lib/csv");
const { justTyped, mayAnswer, noteTyping } = await import("../desktop/src/lib/typing-guard");
const { claimSound } = await import("../desktop/src/lib/alert-sounds");
const { runHome } = await import("./src/paths");
after(() => rm(root, { recursive: true, force: true }));

const cwd = join(root, "project");
const shown = join(root, "engine/shown");
const png = Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), Buffer.alloc(64, 1)]);
const origin = { id: "chat-1", title: "Chat", kind: "project" as const };
const open = () => new AbortController().signal;
await mkdir(join(cwd, ".private"), { recursive: true });
await writeFile(join(cwd, "plot.png"), png);

test("a page and a file are copied once, under their content hash", async () => {
  const page = await showMedia({ title: " A\nchart ", html: "<p>Hi</p>", height: 300 }, cwd);
  assert.deepEqual([page.kind, page.title, page.height, page.size], ["html", "A chart", 300, 9]);
  assert.equal((await stat(join(shown, page.id))).mode & 0o777, 0o600);
  const first = await showMedia({ title: "Plot", path: "plot.png" }, cwd);
  const second = await showMedia({ title: "Again", path: join(cwd, "plot.png") }, cwd);
  assert.equal(first.id, second.id);
  await rm(join(cwd, "plot.png"));
  assert.deepEqual(await readFile(join(shown, first.id)), png);
  await writeFile(join(cwd, "plot.png"), png);
  assert.equal((await readdir(shown)).filter(name => name.endsWith(".new")).length, 0);
});

test("an inline page with remote resources is rejected before saving", async () => {
  const copies = async () => existsSync(shown) ? (await readdir(shown)).sort() : [];
  const before = await copies();
  const remote = "https://example.invalid/picture.png";
  for (const html of [
    `<img src="${remote}">`,
    "<IMG SRC = '//example.invalid/picture.png'>",
    `<img srcset="data:image/png;base64,AAAA 1x, ${remote} 2x">`,
    `<video poster=${remote}></video>`,
    `<table background="${remote}"></table>`,
    `<object data="${remote}"></object>`,
    `<div style="background-image: url( '${remote}' )"></div>`,
    "<style>.picture { background: URL(//example.invalid/picture.png); }</style>",
    `<LINK rel=stylesheet href=${remote}>`,
  ]) {
    await assert.rejects(showMedia({ title: "Picture", html }, cwd), {
      message: "A shown page cannot load remote images or files. Use web_images to show pictures, or pass path to an image file.",
    }, html);
  }
  assert.deepEqual(await copies(), before);
});

test("page code from an answer can be previewed, whatever it links, and text that is no page cannot", async () => {
  // The owner asked to see it, and the frame has no network: a stylesheet from a CDN just stays unloaded.
  const page = await showCode('<link rel="stylesheet" href="https://cdn.example/app.css"><button>Save</button>', " html\npreview ");
  assert.deepEqual({ kind: page?.kind, title: page?.title }, { kind: "html", title: "html preview" });
  assert.match(page!.id, /^[0-9a-f]{64}\.html$/);
  assert.equal(await showCode("just words", "t"), undefined);
  assert.equal(await showCode("<p>" + "x".repeat(3 * 1024 * 1024), "t"), undefined, "over the page limit");
  assert.equal(await showCode(undefined, "t"), undefined);
});

test("an inline page keeps data images and inert links", async () => {
  const html = `<a href="https://example.invalid/" data-note="src='https://example.invalid/'">Source</a>
    <img src="data:image/png;base64,AAAA" srcset="data:image/png;base64,//AA 1x, data:image/png;base64,AAAA 2x">
    <div style="background-image: url(data:image/png;base64,AAAA)"></div>
    <!-- <img src="https://example.invalid/"> -->`;
  const page = await showMedia({ title: "Picture", html }, cwd);
  assert.equal(page.kind, "html");
  assert.equal(await readFile(join(shown, page.id), "utf8"), html);
});

test("relative images use the shown document's own folder, including on a cache hit", async () => {
  const reports = join(cwd, "reports"), path = join(reports, "summary.md");
  await mkdir(reports);
  await writeFile(path, "![Menu](menu.png)");
  assert.equal((await showMedia({ title: "Report", path }, cwd)).documentPath, "reports/summary.md");
  assert.equal((await showMedia({ title: "Report", path }, reports)).documentPath, "summary.md");
  const other = join(cwd, "other");
  await mkdir(other);
  const approved = await showMedia({ title: "Report", path }, other, async () => undefined);
  assert.equal(approved.documentPath, undefined, "approving one external file does not include its neighbours");
});

test("unsafe, mismatched and missing files are refused", async () => {
  await writeFile(join(cwd, ".env"), "KEY=1");
  await writeFile(join(cwd, ".private/note.txt"), "x");
  await writeFile(join(cwd, "fake.png"), "<html>");
  await writeFile(join(cwd, "fake.mp3"), png);
  await writeFile(join(cwd, "binary.txt"), Buffer.from([65, 0, 66]));
  await writeFile(join(cwd, "app.exe"), "MZ");
  await writeFile(join(cwd, "empty.txt"), "");
  await writeFile(join(root, "outside.txt"), "outside");
  await symlink(join(root, "outside.txt"), join(cwd, "link.txt"));
  const refuse = (input: Record<string, unknown>, reason: RegExp) => assert.rejects(showMedia({ title: "T", ...input }, cwd), reason);
  await refuse({}, /either html or path/);
  await refuse({ html: "<p>", path: "plot.png" }, /either html or path/);
  await refuse({ html: "<p>", title: "  " }, /title/);
  await refuse({ html: "<p>", height: 1e6 }, /Height/);
  await refuse({ path: ".env" }, /hidden/);
  await refuse({ path: ".private/note.txt" }, /hidden/);
  await refuse({ path: "link.txt" }, /outside the working folder/);
  await refuse({ path: "fake.png" }, /not a \.png/);
  await refuse({ path: "fake.mp3" }, /not a \.mp3/);
  await refuse({ path: "binary.txt" }, /plain text/);
  await refuse({ path: "app.exe" }, /can show/);
  await refuse({ path: "empty.txt" }, /empty/);
  await refuse({ path: "gone.txt" }, /does not exist/);
  await refuse({ path: "/dev/null" }, /can show/);
});

test("a file outside the folder is shown only after the user allows it", async () => {
  const outside = join(root, "outside.txt");
  let asked = "";
  await assert.rejects(showMedia({ title: "T", path: "../outside.txt" }, cwd, async path => { asked = path; throw new Error("No"); }), /No/);
  assert.equal(asked, outside);
  assert.equal(await shownText((await showMedia({ title: "T", path: outside }, cwd, async () => undefined)).id), "outside");
  assert.equal(await shownFromAnswer(outside, cwd), undefined);
  assert.equal((await shownFromAnswer(join(cwd, "plot.png"), cwd))?.kind, "image");
});

test("the engine serves byte ranges, and nothing but shown copies", async t => {
  assert.deepEqual(byteRange("bytes=2-5", 10), { start: 2, end: 5 });
  assert.deepEqual(byteRange("bytes=-3", 10), { start: 7, end: 9 });
  assert.deepEqual(byteRange("bytes=4-", 10), { start: 4, end: 9 });
  assert.equal(byteRange("bytes=10-", 10), "invalid");
  assert.equal(byteRange("bytes=0-1,3-4", 10), undefined);
  const { id } = await showMedia({ title: "T", path: "plot.png" }, cwd);
  const server = createServer((req, res) => void serveShown(req.url!.slice(1), req.headers.range, res)).listen(0, "127.0.0.1");
  t.after(() => server.close());
  await new Promise(resolve => server.once("listening", resolve));
  const get = (path: string, range?: string) => new Promise<{ status?: number; range?: string; data: Buffer }>((resolve, reject) => {
    request({ port: (server.address() as { port: number }).port, path: `/${path}`, headers: range ? { range } : {} }, response => {
      const parts: Buffer[] = [];
      response.on("data", part => parts.push(part)).on("end", () => resolve({ status: response.statusCode, range: response.headers["content-range"], data: Buffer.concat(parts) }));
    }).on("error", reject).end();
  });
  assert.deepEqual((await get(id)).data, png);
  assert.deepEqual(await get(id, "bytes=1-3"), { status: 206, range: `bytes 1-3/${png.length}`, data: Buffer.from("PNG") });
  assert.equal((await get(id, "bytes=999-")).status, 416);
  assert.equal((await get("../../project/plot.png")).status, 404);
  assert.equal((await get(`${"0".repeat(64)}.png`)).status, 404);
});

test("what was shown survives in a long turn and after a reload", () => {
  const value = { id: `${"a".repeat(64)}.html`, kind: "html", title: "Chart", size: 9 };
  const detail: Parameters<typeof applyTranscriptEvent>[0] = {};
  const call = (toolCallId: string, toolName: string, details?: unknown) => applyTranscriptEvent(detail, { type: "tool_execution_end", toolCallId, toolName, result: { content: [], details } });
  call("show-1", "ryoni_show", { shown: value });
  for (let index = 0; index < 30; index++) call(`read-${index}`, "read");
  assert.deepEqual(detail.streamActivity?.[0].shown, value);
  assert.equal(detail.streamActivity?.length, 21);
  const saved = nativeTranscript([
    { role: "assistant", timestamp: 1, content: [{ type: "toolCall", id: "show-1", name: "ryoni_show", arguments: { title: "Chart" } }] },
    { role: "toolResult", toolCallId: "show-1", toolName: "ryoni_show", content: [], details: { shown: value } },
  ], "chat");
  assert.deepEqual(saved[0].activity?.[0].shown, value);
});

async function ask(input: Record<string, unknown>) {
  const reply = requestSecret({ label: "Harbor login", reason: "To deploy.", ...input }, origin, open());
  await Promise.resolve();
  return { reply, request: pendingConversationApprovals().at(-1)! };
}

test("a secret reaches the agent only as a private file that ends with the turn", async () => {
  const { reply, request } = await ask({ fields: [{ name: "user", label: "User name", secret: false }, { name: "password", label: "Password" }] });
  assert.equal(request.action, "secret");
  await assert.rejects(answerSecretRequest(request.id, { user: "mika" }), /Enter a value for Password/);
  const value = "correct \"horse\" 42";
  await answerSecretRequest(request.id, { user: "mika", password: value });
  await assert.rejects(answerSecretRequest(request.id, { user: "mika", password: value }), /expired|already/);
  const text = await reply;
  assert.ok(!text.includes("horse"));
  const path = /^Password: (.+)$/m.exec(text)![1];
  assert.ok(path.startsWith(join(runHome, "secrets")));
  assert.equal(await readFile(path, "utf8"), value);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.equal((await stat(join(runHome, "secrets"))).mode & 0o777, 0o700);
  assert.ok(!JSON.stringify(pendingConversationApprovals()).includes("horse"));

  assert.equal(maskSecrets(`it is ${value}.`), "it is ••••••.");
  assert.deepEqual(parseMasked(JSON.stringify({ n: 42, a: [value], nested: JSON.stringify({ value }) })), { n: 42, a: ["••••••"], nested: "{\"value\":\"••••••\"}" });
  assert.equal(maskSecrets("mika"), "mika");

  await endSecretTurn("another chat", []);
  assert.ok(existsSync(path));
  await endSecretTurn(origin.id, []);
  assert.ok(!existsSync(path));
});

test("a numeric secret is masked without breaking the line that holds it", async () => {
  const { reply, request } = await ask({});
  await answerSecretRequest(request.id, { value: "123456" });
  await reply;
  assert.deepEqual(parseMasked("{\"timestamp\":1234567890,\"text\":\"pin 123456\"}"), { timestamp: 1234567890, text: "pin ••••••" });
  clearSecretFiles();
  assert.ok(!existsSync(join(runHome, "secrets")));
});

test("a printed secret is written over in OMP's saved session, and nothing else moves", async () => {
  const { reply, request } = await ask({});
  await answerSecretRequest(request.id, { value: "päss\"123456" });
  await reply;
  const path = join(root, "session.jsonl");
  const line = (text: string) => JSON.stringify({ type: "message", timestamp: 1234567890, message: { role: "toolResult", content: [{ type: "text", text }] } });
  const before = [line("plain"), line("got päss\"123456 é"), line("after"), "{\"half"].join("\n");
  await writeFile(path, before);
  await endSecretTurn("another chat", [path]);
  assert.equal(await readFile(path, "utf8"), before);
  await endSecretTurn(origin.id, [path]);
  const after = await readFile(path, "utf8");
  assert.equal(Buffer.byteLength(after), Buffer.byteLength(before));
  assert.deepEqual(after.split("\n"), [line("plain"), line("got ************* é"), line("after"), "{\"half"]);
  clearSecretFiles();
});

test("only Ryoni's own asking tools skip OMP's question", () => {
  const sent: unknown[] = [];
  const answer = (title: string) => approveOwnTool({ send: (frame: unknown) => sent.push(frame) } as unknown as OmpClient,
    { type: "extension_ui_request", id: "1", method: "select", approval: true, title, options: ["Approve Once", "Deny"] });
  assert.equal(answer("Allow tool: ryoni_secret\nArguments:\n{}"), true);
  assert.deepEqual(sent, [{ id: "1", type: "extension_ui_response", value: "Approve Once" }]);
  for (const title of ["Allow tool: bash\nArguments:\nAllow tool: ryoni_show", "Allow tool: ryoni_show_all", "Allow tool: ryoni_show\nReason: Restricted folder: /x"]) assert.equal(answer(title), false);
  assert.equal(sent.length, 1);
});

test("declined, abandoned and malformed requests give no file", async () => {
  const declined = await ask({});
  answerConversationApproval(declined.request.id, false);
  assert.match(await declined.reply, /declined/);
  // A plain approval carries no value, so it cannot pass for one.
  const empty = await ask({});
  answerConversationApproval(empty.request.id, true);
  assert.match(await empty.reply, /declined/);
  const stop = new AbortController();
  const stopped = requestSecret({ label: "Key", reason: "Why" }, origin, stop.signal);
  const { id } = pendingConversationApprovals().at(-1)!;
  stop.abort();
  await assert.rejects(stopped);
  await assert.rejects(answerSecretRequest(id, { value: "too late" }), /expired/);
  for (const input of [{ reason: "" }, { url: "file:///etc/passwd" }, { url: "https://a:b@example.com" }, { fields: [] }, { fields: [{ name: "../x", label: "X" }] },
    { fields: [{ name: "a", label: "A" }, { name: "A", label: "B" }] }]) {
    await assert.rejects(requestSecret({ label: "Key", reason: "Why", ...input }, origin, open()));
  }
  assert.equal(pendingConversationApprovals().length, 0);
  assert.ok(!existsSync(join(runHome, "secrets")));
});

test("a table reads quotes, line breaks and other separators", () => {
  assert.deepEqual(parseCsv("a,\"b, \"\"c\"\"\"\r\n1,\"two\nlines\"\r\n", 9), [["a", "b, \"c\""], ["1", "two\nlines"]]);
  assert.deepEqual(parseCsv("a;b\n1,5;2", 9), [["a", "b"], ["1,5", "2"]]);
  assert.equal(parseCsv("a\n".repeat(9), 3).length, 3);
});

test("a question that interrupts typing ignores the keyboard, and any question ignores a double click", () => {
  noteTyping(1000);
  assert.ok(justTyped(2499));
  assert.ok(!justTyped(2500));
  const key = { detail: 0 }, click = { detail: 1 };
  assert.ok(!mayAnswer({ at: 0, typing: true }, key, 1499));
  assert.ok(mayAnswer({ at: 0, typing: true }, key, 1500));
  assert.ok(mayAnswer({ at: 0, typing: false }, key, 450));
  assert.ok(!mayAnswer({ at: 0, typing: true }, click, 449));
  assert.ok(mayAnswer({ at: 0, typing: true }, click, 450));
});

test("the same sound waits for itself, not for the other one", () => {
  assert.ok(claimSound("finished", 0));
  assert.ok(!claimSound("finished", 200));
  assert.ok(claimSound("attention", 200));
  assert.ok(claimSound("finished", 1000));
});
