import { once } from "node:events";
import { PassThrough } from "node:stream";
import { followHubUpdate, hubUpdateError } from "./electron/hub-update.mjs";
import { engineWait } from "./electron/engine-wait.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { automaticCheckDue, cachedRelease, downloadRelease, installation, installedNewerThan, latestRelease, newer, parseRelease, releasePage, updateRoot } from "./electron/desktop-release.mjs";

const content = Buffer.from("Ryoni release");
const digest = createHash("sha256").update(content).digest("hex");
const name = "ryoni-linux-x86_64.tar.gz";
const asset = (file: string) => ({ name: file, size: content.length, digest: "sha256:" + digest, state: "uploaded",
  browser_download_url: "https://github.com/Ryoku-dev/ryoni/releases/download/ryoni-v0.1.10/" + file });
const metadata = { tag_name: "ryoni-v0.1.10", draft: false, prerelease: false, assets: [asset(name), asset("ryoni-0.1.10-1-x86_64.pkg.tar.zst")] };
const release = { version: "0.1.10", size: content.length, digest };

test("only a newer stable release on Ryoni's desktop channel is eligible", () => {
  assert.ok(newer("0.1.10", "0.1.9"));
  assert.ok(newer("1.0.0", "0.99.30"));
  for (const version of ["0.1.9", "0.1.10", "v0.1.11", "0.01.11", "1.0.0-rc", "../next"]) assert.ok(!newer(version, "0.1.10"));
  assert.deepEqual(parseRelease(metadata, "user"), release);
  assert.deepEqual(parseRelease(metadata, "hub"), release);
  assert.throws(() => releasePage("../foo"));
  for (const change of [{ tag_name: "v0.1.10" }, { tag_name: "ryoni-v0.1.10-beta" }, { draft: true }, { prerelease: true },
    { assets: [] }, { assets: [asset(name), asset(name)] }]) assert.throws(() => parseRelease({ ...metadata, ...change }, "user"));
  assert.throws(() => parseRelease({ ...metadata, assets: [asset(name)] }, "hub"));
  for (const change of [{ digest: "" }, { state: "open" }, { size: 0 }, { size: 2 ** 32 }, { browser_download_url: "https://example.com/" }]) {
    assert.throws(() => parseRelease({ ...metadata, assets: [{ ...asset(name), ...change }] }, "user"));
  }
});

test("a build from the unstable branch takes the newest prerelease and others never see one", async t => {
  const unstable = { ...metadata, prerelease: true };
  const list = [{ ...unstable, draft: true, tag_name: "ryoni-v0.1.12" }, { ...metadata, tag_name: "ryoni-v0.1.11" }, { ...unstable, tag_name: "ryoni-v0.1.9" }, unstable];
  list.push({ ...unstable, tag_name: "ryoni-v0.1.13", assets: [] }, { ...unstable, tag_name: "0.1.14" });
  t.mock.method(globalThis, "fetch", async (url: string) => Response.json(url.endsWith("/latest") ? metadata : list));
  assert.deepEqual(await latestRelease("user", true), release);
  assert.deepEqual(await latestRelease("user"), release);
  assert.throws(() => parseRelease(unstable, "user"));
  assert.throws(() => parseRelease(metadata, "user", true));
});

test("automatic checks respect the channel, recent failures and the opt-out", () => {
  const hour = 60 * 60_000;
  const now = 100 * hour;
  const settings = { automatic: true, lastCheck: now - hour };
  assert.ok(automaticCheckDue({ ...settings, unstable: true }, false, now));
  assert.ok(!automaticCheckDue({ ...settings, unstable: true }, false, now - 1));
  assert.ok(!automaticCheckDue(settings, false, now));
  assert.ok(automaticCheckDue(settings, false, now + 23 * hour));
  assert.ok(automaticCheckDue(settings, true, now));
  assert.ok(!automaticCheckDue({ ...settings, automatic: false }, true, now));
});

const repo = "https://github.com/Ryoku-dev/ryoni/releases";
const section = (version: string, label: string) => `<section id="release-ryoni-v${version}">
  <div><span><a href="/Ryoku-dev/ryoni/releases/tag/ryoni-v${version}">Ryoni v${version}</a></span>
  <span><span class="Label">${label}</span></span></div><div>Release notes</div></section>`;
const page = section("0.1.9", "Pre-release") + section("0.1.11", "Latest") + section("0.1.10", "Pre-release");
const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });
const sizeResponse = () => new Response(null, { headers: { "content-length": String(content.length) } });

test("a limited Hub check uses published prereleases and avoids the API until reset", async t => {
  const pkg = "ryoni-0.1.10-1-x86_64.pkg.tar.zst";
  const reset = Math.floor(Date.now() / 1000) + 1800;
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string | URL, init: RequestInit) => {
    requests.push((init.method || "GET") + " " + url);
    if (String(url).startsWith("https://api.github.com/")) return new Response(null, { status: 403, headers: {
      "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset),
    } });
    if (url === repo) return new Response(page);
    if (url === asset(pkg).browser_download_url) return redirect("https://release-assets.githubusercontent.com/package");
    if (String(url) === "https://release-assets.githubusercontent.com/package" && init.method === "HEAD") return sizeResponse();
    if (url === asset(pkg).browser_download_url + ".sha256") return new Response(digest + "  " + pkg + "\n");
    return new Response(null, { status: 404 });
  });
  const limit = { until: 0 };
  assert.deepEqual(await latestRelease("hub", true, limit), release);
  assert.equal(limit.until, reset * 1000);
  assert.deepEqual(await latestRelease("hub", true, limit), release);
  assert.equal(requests.filter(request => request.includes("api.github.com")).length, 1);
  assert.equal(requests.filter(request => request === "HEAD " + asset(pkg).browser_download_url).length, 2);
  assert.ok(!requests.includes("GET " + asset(pkg).browser_download_url));
});

test("stable fallback follows only Ryoni's latest tag and validates the exact archive and sidecar", async t => {
  let target = releasePage("0.1.10");
  let checksum = digest + "  " + name + "\n";
  let size: () => Response = sizeResponse;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url === repo + "/latest") return redirect(target);
    if (url === asset(name).browser_download_url && init.method === "HEAD") return size();
    if (url === asset(name).browser_download_url + ".sha256") return new Response(checksum);
    throw new Error("API offline");
  });
  assert.deepEqual(await latestRelease("user"), release);
  for (target of ["https://example.org/tag/ryoni-v0.1.10", releasePage("0.1.10") + "-rc", repo + "/tag/v0.1.10"]) {
    await assert.rejects(latestRelease("user"), /channel/);
  }
  target = releasePage("0.1.10");
  for (const invalid of [digest + "  other\n", "x".repeat(64) + "  " + name + "\n", checksum + checksum]) {
    const original = checksum;
    checksum = invalid;
    await assert.rejects(latestRelease("user"), /checksum/);
    checksum = original;
  }
  for (size of [() => new Response(null), () => new Response(null, { headers: { "content-length": String(2 ** 31) } }),
    () => redirect("https://example.org/archive")]) await assert.rejects(latestRelease("user"));
});

test("a release page cannot infer prereleases from notes or unrelated tags", async t => {
  const html = section("0.1.11", "Latest").replace("Release notes", "<span>Pre-release</span>") +
    section("../outside", "Pre-release") + section("0.1.12", "Pre-release").replace("tag/ryoni-v0.1.12", "tag/other");
  t.mock.method(globalThis, "fetch", async (url: string) => url === repo ? new Response(html) : new Response(null, { status: 503 }));
  await assert.rejects(latestRelease("hub", true), /channel/);
});

test("invalid API metadata fails closed and offline errors differ from a rate limit", async t => {
  let calls = 0;
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return Response.json({ ...metadata, assets: [] });
  });
  await assert.rejects(latestRelease("user"), /verified download/);
  await assert.rejects(latestRelease("hub", true), /no complete/);
  assert.equal(calls, 2);
  fetch.mock.mockImplementation(async () => { throw new Error("offline"); });
  await assert.rejects(latestRelease("hub", true), /connection/);
  fetch.mock.mockImplementation(async () => new Response(null, { status: 429, headers: { "retry-after": "300" } }));
  await assert.rejects(latestRelease("hub", true), /GitHub is limiting requests.*after/);
});

test("a local renderer only updates the Hub package it explicitly tracks", async t => {
  const home = await mkdtemp(join(tmpdir(), "ryoni-overlay-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const overlay = join(home, "local");
  const hub = join(home, "package");
  const manifest = "desktop/package.json";
  for (const app of [hub, overlay]) {
    await mkdir(join(app, "desktop"), { recursive: true });
    await writeFile(join(app, manifest), '{"version":"0.1.12"}');
  }
  await mkdir(join(hub, "electron"));
  await symlink(join(hub, "electron"), join(overlay, "electron"));
  assert.equal(updateRoot(overlay, hub), overlay);
  await symlink(hub, join(overlay, "update-owner"));
  assert.equal(updateRoot(overlay, hub), hub);
  assert.equal(updateRoot(overlay, join(home, "other")), overlay);
  await writeFile(join(hub, manifest), '{"version":"0.1.15"}');
  assert.equal(updateRoot(overlay, hub), overlay);
  await writeFile(join(overlay, manifest), '{"version":"0.1.15"}');
  await rm(join(overlay, "electron"));
  await mkdir(join(overlay, "electron"));
  assert.equal(updateRoot(overlay, hub), overlay);
  await rm(join(overlay, "electron"), { recursive: true });
  await symlink(join(hub, "electron"), join(overlay, "electron"));
  await mkdir(join(overlay, "desktop/src"));
  assert.equal(updateRoot(overlay, hub), overlay);
});

test("in-app updates require the active installer-owned release or the Hub path", async t => {
  const base = await mkdtemp(join(tmpdir(), "ryoni-owner-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, "releases/0.1.1-1234567812345678");
  await mkdir(join(root, "release"), { recursive: true });
  await writeFile(join(root, "release/install.sh"), "");
  await symlink(root, join(base, "app"));
  assert.equal(installation(root, base, true), "manual");
  await writeFile(join(base, ".installed"), "");
  assert.equal(installation(root, base, true), "user");
  assert.equal(installation("/opt/ryoni", base, false), "package");
  assert.equal(installation("/opt/ryoni", base, true), "hub");
  await mkdir(join(root, "desktop/src"), { recursive: true });
  assert.equal(installation(root, base, true), "development");
  assert.equal(installation(join(base, "releases/0.1.0-1234567812345678"), base, true), "manual");
});

test("the staged download survives a restart and must still match the fresh release digest", async t => {
  const base = await mkdtemp(join(tmpdir(), "ryoni-update-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  t.mock.method(globalThis, "fetch", async () => new Response(content));
  let count = 0;
  const path = await downloadRelease(base, release, new AbortController().signal, value => { count = value; });
  assert.equal(count, content.length);
  assert.deepEqual(await readFile(path), content);
  assert.equal(await cachedRelease(base, release), path);
  await writeFile(path, Buffer.alloc(content.length));
  assert.equal(await cachedRelease(base, release), undefined);
  assert.deepEqual(await readdir(base), []);
});

test("bad downloads and cancellation never leave an installable file", async t => {
  const base = await mkdtemp(join(tmpdir(), "ryoni-invalid-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  let response: Response;
  t.mock.method(globalThis, "fetch", async () => response);
  for (response of [new Response("short"), new Response(Buffer.alloc(content.length)), new Response(Buffer.alloc(content.length + 1)),
    new Response(null, { status: 302, headers: { location: "https://example.com/not-github" } }), new Response(null, { status: 404 })]) {
    await assert.rejects(downloadRelease(base, release, new AbortController().signal, () => {}));
    assert.deepEqual(await readdir(base), []);
  }
  response = new Response(content);
  const abort = new AbortController();
  await assert.rejects(downloadRelease(base, release, abort.signal, () => abort.abort()));
  assert.deepEqual(await readdir(base), []);
});

test("a Hub plan ends the approval prompt even when events arrive in fragments", async () => {
  const output = new PassThrough();
  const stages: string[] = [];
  const lines = followHubUpdate(output, stage => stages.push(stage));
  const closed = once(lines, "close");
  output.write('not JSON\nnull\n{"event":"pl');
  assert.deepEqual(stages, []);
  output.write('an","action":"upgrade","steps":[{"name":"ryoni"}]}\n{"event":"step","index":0,"phase":"start"}\n');
  assert.deepEqual(stages, ["package"]);
  output.write('{"event":"log","index":0,"line":"private package output"}\n'.repeat(3));
  output.end('{"event":"step","index":0,"phase":"done","exit":0}\n{"event":"done","ok":true}\n');
  await closed;
  assert.deepEqual(stages, ["package", "applying", "verifying"]);
});

test("a failed Hub step never implies installation or exposes privileged output", async () => {
  const output = new PassThrough();
  const stages: string[] = [];
  const lines = followHubUpdate(output, stage => stages.push(stage));
  const closed = once(lines, "close");
  output.end('{"event":"step","index":0,"phase":"start"}\n{"event":"step","index":0,"phase":"done","exit":1}\n');
  await closed;
  assert.deepEqual(stages, ["package"]);
  const failure = { stdout: '{"event":"done","ok":false,"error":"ryoni upgrade: root staging dir: context deadline exceeded"}', stderr: "private" };
  assert.match(hubUpdateError(failure, 0), /timed out checking/);
  assert.doesNotMatch(hubUpdateError(failure, 0), /private/);
  assert.equal(hubUpdateError({ code: 126 }, 0), "Authorization cancelled.");
});

test("a package updated from Ryoku Hub under a running window asks only for a restart", async t => {
  const root = await mkdtemp(join(tmpdir(), "ryoni-installed-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.equal(await installedNewerThan(root, "0.3.0"), undefined);
  await mkdir(join(root, "desktop"));
  await writeFile(join(root, "desktop/package.json"), JSON.stringify({ version: "0.3.2" }));
  assert.equal(await installedNewerThan(root, "0.3.0"), "0.3.2");
  assert.equal(await installedNewerThan(root, "0.3.2"), undefined);
  assert.equal(await installedNewerThan(root, "0.4.0"), undefined);
});

test("the window waits for a commit message as long as the engine lets the model write it", () => {
  // The engine gives the model 90 seconds. At the plain 22 the spark failed on every slow model.
  for (const op of ["workspace-commit-message", "workspace-commit", "workspace-push"]) assert.ok(engineWait(op) > 120_000, op);
  // npm may take five minutes to install an agent. At 22 seconds Settings said it did not install while it still ran.
  assert.ok(engineWait("harness-install") > 300_000);
  // /compact is one long model call. At 22 seconds the chat said "Ryoni did not respond." and shortened anyway.
  assert.ok(engineWait("omp-chat-action", "compact") >= 300_000);
  assert.equal(engineWait("omp-chat-action", "rename"), 22_000);
  assert.equal(engineWait("workspace-diff"), 22_000);
  assert.equal(engineWait("omp-send"), 34_000);
  assert.equal(engineWait("forge-list"), 34_000);
});
