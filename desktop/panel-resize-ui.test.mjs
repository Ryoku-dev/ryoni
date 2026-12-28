// What one drag of a divider really costs: frame gaps, style/layout time and how often React
// rebuilt the panel. The limits are counts per frame, so a busy machine cannot fail this by chance.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import electron from "electron";
import { build } from "vite";

// The same scene the owner complains about: a long chat, the Changes tab on a 2000-line diff, then files.
const fixture = String.raw`
  import { initialWorkspace } from "./src/fixtures";
  import { newBot, newThread } from "./src/model";
  import { environmentStorageKey } from "./src/ssh-environment-api";

  const [scene, style] = location.search.slice(1).split(",");
  const now = Date.now(), model = { harness: "ryoni", provider: "pool", id: "auto", name: "Ryoni Auto" };
  const palette = (dark, surface, accent, design) => ({ design, dark, reduceMotion: !dark, surface, accent });
  window.looks = { "ryoku-dark": palette(true, "#161514", "#ce5e32", "lithic"), "ryoku-light": palette(false, "#f0eeec", "#ce5e32", "adwaita") };

  // 150 turns, each with a fence, a list and a table: the transcript a real chat grows into.
  const code = Array.from({ length: 18 }, (_, i) => "  const row" + i + " = register(" + "longIdentifier".repeat(8) + ");").join("\n");
  const table = "| Column one | Column two | Column three |\n| --- | --- | --- |\n"
    + Array.from({ length: 4 }, (_, i) => "| value " + i + " | " + "a description that wraps when it is narrow. ".repeat(2) + " | last " + i + " |").join("\n");
  const messages = Array.from({ length: 150 }, (_, i) => i % 3 === 0
    ? { role: "user", id: "u" + i, at: now - (150 - i) * 60000,
      text: "Check the resize of part " + i + " of " + "src/components/Module" + i + ".tsx:" + (i + 4) + " against the guide.\n\n- first point\n- second point" }
    : { role: "bot", id: "b" + i, at: now - (150 - i) * 60000 + 30000, model,
      text: "### Step " + i + "\n\nRoute the write to the one element that owns the measure.\n\n~~~ts\nfunction resize" + i + "() {\n" + code + "\n}\n~~~\n\n" + table
        + "\n\n- [x] keep the divider under the pointer\n- [ ] measure again" });

  // 20 files, 100 patch lines each: under the panel's 2400-line budget, so all of it is open.
  const changed = Array.from({ length: 20 }, (_, n) => ({
    path: "src/modules/module" + n + "/part" + n + ".ts", status: "modified", added: 33, removed: 34,
    patch: "@@ -1,67 +1,66 @@ " + "describe the hunk ".repeat(3) + "\n" + Array.from({ length: 100 }, (_, i) => i % 3 === 0
      ? "-old call(" + n + ", " + i + ")" : i % 3 === 1 ? "+new call(" + n + ", " + i + ") " + "pad".repeat(14) : " context line " + i + " of module " + n).join("\n"),
  }));
  const filePaths = Array.from({ length: 240 }, (_, i) => (i % 9 ? "part" + i + ".ts" : "src/modules/module" + (i % 20) + "/part" + i + ".tsx"));
  const fileText = Array.from({ length: 700 }, (_, i) => "export const row" + i + " = " + "value".repeat(6) + ";").join("\n");

  const chat = { id: "sample-chat", cwd: "/workspace/garden", title: "Resize measure", updated: now, harness: "ryoni", own: true, model };
  const bot = { ...newBot(), harness: "ryoni", provider: "pool", model: "auto", id: "scout", name: "Scout", character: "rocket", purpose: "Review changes.", jobTitle: "Code reviewer" };
  const thread = { ...newThread(bot.id), id: "bot-thread", title: chat.title, messages };
  const ws = initialWorkspace();
  ws.bots.push(bot); ws.threads.push(thread); ws.selectedBot = bot.id; ws.selectedThreads[bot.id] = thread.id;
  window.state = ws;
  window.actions = [];

  const canvas = document.createElement("canvas");
  canvas.width = 900; canvas.height = 650;
  const paint = canvas.getContext("2d");
  paint.fillStyle = "#f2f5fd"; paint.fillRect(0, 0, canvas.width, canvas.height);
  const browser = { active: "page", tabs: [{ id: "page", title: "Guide", url: "https://example.org/guide" }],
    width: canvas.width, height: canvas.height, viewport: "fit", revision: 1, control: "user", frame: canvas.toDataURL("image/jpeg").split(",")[1] };
  const tabs = [{ id: "diff", kind: "diff" }, { id: "files", kind: "files" }, { id: "browser", kind: "browser", ref: "page", title: "Guide" }];
  localStorage.setItem(environmentStorageKey("ryoni.right-panel.v1"),
    JSON.stringify({ "omp-sample-chat": { open: true, tabs, active: scene === "float" ? "browser" : scene } }));

  const engine = async request => {
    window.actions.push(request.op);
    // A poll that lands mid-drag would render the panel for a reason the drag has nothing to do with.
    if (window.hold) await new Promise(resolve => window.gated.push(resolve));
    const result = { revision: window.actions.length, workspace: window.state, active: [], conversationApprovals: [],
      ompChats: [chat], ompChat: { ...chat, messages, connected: true, commands: [] },
      botModel: model, harnesses: [{ id: "ryoni", installed: true, enabled: true, models: [model] }], botHome: "/workspace/scout" };
    if (request.op === "workspace-diff") result.workspaceDiff = { repository: true, scope: request.scope, branch: "main", unpushed: 3, added: 660, removed: 680, files: changed };
    if (request.op === "workspace-files") result.workspaceFiles = { files: filePaths };
    if (request.op === "workspace-file") result.workspaceFile = { path: request.path, text: fileText, size: fileText.length };
    if (request.op === "visual-browser-action") {
      // The browser page that sits over the panel is moved by a viewport action; the drag may not ask more than once a frame.
      if (request.action === "viewport") (window.__fits = window.__fits || []).push({ w: request.width, h: request.height });
      result.visualBrowser = { ...browser, revision: ++browser.revision };
    }
    if (request.op === "ryoku-native") result.ryokuNative = { shell: true, colours: window.looks[style] ?? window.looks["ryoku-dark"] };
    return result;
  };
  const recovery = new Map([["view", JSON.stringify({ activity: "omp", chat: chat.id })]]);
  window.ryoni = new Proxy({ currentEnvironment: () => undefined, isFirstLaunch: false, initialTarget: async () => undefined,
    desktopRecovery: (key, ...args) => args.length ? !!recovery.set(key, args[0]) : recovery.get(key),
    askOni: () => () => {}, oniHelper: async () => ({ preferences: { enabled: false } }),
    selectOmpDirectory: async () => "/workspace/garden", revealWorkspace: () => true, copyText: async () => true, engine,
    watchVisualBrowser: (scope, respond) => { respond({ visualBrowser: { ...browser } }); return () => {}; },
  }, { get: (obj, id) => obj[id] ?? (/^(watch|on)/.test(id) ? () => () => {} : async () => ({})) });
  window.gated = [];

  // --- the measuring probe: style writes, laid-out widths, component renders, frame gaps ---
  window.onerror = message => { window.__err = String(message); };
  window.__rc = {};
  const named = () => {
    const panel = document.getElementById("visual-workspace");
    return new Map([["root", document.documentElement], ["sidebar", document.querySelector(".sidebar")],
      ["panel", panel], ["divider", document.querySelector(".visual-split")]].filter(([, node]) => node));
  };
  const observe = () => {
    window.__mo?.disconnect(); window.__ro?.disconnect();
    const nodes = named(), panel = nodes.get("panel");
    window.__style = { root: 0, sidebar: 0, panel: 0, divider: 0 }; window.__log = [];
    // A batch counts once per node, and only when it moved a size-driving declaration: one step of a drag also nudges the panel's top.
    const size = text => ["--sidebar-width", "width", "flex-basis"].map(prop => (text.match(new RegExp("(?:^|;)\\s*" + prop + ":\\s*([^;]*)")) || ["", ""])[1]).join("|");
    const digest = rows => { const seen = new Set();
      for (const row of rows) { const name = [...nodes.keys()].find(key => nodes.get(key) === row.target);
        if (!name || seen.has(name)) continue;
        seen.add(name);
        if (size(row.oldValue || "") !== size(row.target.getAttribute("style") || "")) window.__style[name]++; } };
    window.__mo = new MutationObserver(digest);
    window.__flush = () => digest(window.__mo.takeRecords());
    for (const node of nodes.values()) window.__mo.observe(node, { attributes: true, attributeFilter: ["style"], attributeOldValue: true });
    window.__size = { sidebar: 0, panel: 0 };
    window.__ro = new ResizeObserver(rows => { for (const row of rows) { if (row.target === nodes.get("sidebar")) window.__size.sidebar = row.contentRect.width; else if (row.target === panel) window.__size.panel = row.contentRect.width; } });
    for (const key of ["sidebar", "panel"]) { const node = nodes.get(key); if (node) window.__ro.observe(node); }
  };
  window.__release = () => { window.hold = false; const waiting = window.gated.splice(0); for (const done of waiting) done(); };

  // Far turns and diff files are kept out of layout, which also clips what draws outside their box.
  // Rule off is the page without that, to compare pixels against. Behaviour is asked with the rule on.
  window.__shown = () => window.__shot?.checkVisibility({ contentVisibilityAuto: true }) ?? null;
  window.__rule = on => {
    let style = document.getElementById("rule-off");
    if (!style) {
      style = document.createElement("style");
      style.id = "rule-off";
      style.textContent = ".reading-thread > :is(.bot-message, .user-message), .diff-file, .diff-code { content-visibility: visible !important; }";
      document.head.appendChild(style);
    }
    style.disabled = on;
  };

  const frames = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
  // A fade or a caret between two shots is not a clipped pixel: hold the page still while it is photographed.
  window.__still = on => {
    let style = document.getElementById("still-toggle");
    if (on && !style) {
      style = document.createElement("style");
      style.id = "still-toggle";
      style.textContent = "*, *::before, *::after { transition: none !important; animation: none !important; caret-color: transparent !important; }";
      document.head.appendChild(style);
    }
    if (style) style.disabled = !on;
  };
  const late = (node, ms) => new Promise(done => setTimeout(() => { node.width = 380; node.height = 220; done(); }, ms));
  window.__behaviour = async () => {
    const out = {};
    const pane = document.querySelector(".conversation-scroll");
    // a turn is the outermost message box, however the app nests it, so the find target can be placed in the list
    const turns = () => [...pane.querySelectorAll(".bot-message, .user-message")].filter(n => !n.parentElement?.closest(".bot-message, .user-message"));
    const atEnd = () => Math.round(pane.scrollHeight - pane.scrollTop - pane.clientHeight);
    const inView = node => { const a = node.getBoundingClientRect(), b = pane.getBoundingClientRect(); return a.bottom > b.top + 4 && a.top < b.bottom - 4; };
    const put = node => Object.getOwnPropertyDescriptor(node.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, "value").set;
    pane.scrollTop = pane.scrollHeight;
    for (let i = 0; i < 8; i++) await frames();
    out.land = atEnd();
    // a picture that gets its size late, and a code block that grows, must not push the end out of view
    const last = turns().at(-1);
    const img = document.createElement("img");
    img.src = "data:image/gif;base64,R0lGODlhAQABAIAAAP8AAP///ywAAAAAAQABAAACAkQBADs=";
    last.appendChild(img);
    await late(img, 80);
    for (let i = 0; i < 8; i++) await frames();
    out.afterPicture = atEnd();
    const pre = last.querySelector("pre");
    if (pre) { pre.style.minHeight = "320px"; for (let i = 0; i < 8; i++) await frames(); out.afterCode = atEnd(); pre.style.minHeight = ""; }
    img.remove();
    for (let i = 0; i < 4; i++) await frames();
    // find in chat has to reach a turn that was never on screen
    const before = turns().length;
    const matchTurn = () => {
      const current = CSS.highlights.get("chat-find-current");
      const node = current ? [...current][0].startContainer.parentElement : null;
      const turn = node?.closest(".bot-message, .user-message");
      out.turnClass = node ? String((turn || node).className || node.nodeName).slice(0, 40) : "no highlight";
      return turn ? turns().indexOf(turn) : -1;
    };
    pane.scrollTop = pane.scrollHeight;
    for (let i = 0; i < 4; i++) await frames();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, code: "KeyF", bubbles: true }));
    await frames();
    const box = document.querySelector(".chat-find input");
    out.findOpens = !!box;
    if (box) {
      put(box).call(box, "resize7");
      box.dispatchEvent(new Event("input", { bubbles: true }));
      for (let i = 0; i < 6; i++) await frames();
      out.matches = CSS.highlights.has("chat-find") ? CSS.highlights.get("chat-find").size : -1;
      const current = CSS.highlights.get("chat-find-current");
      out.marked = current ? [...current][0].toString().slice(0, 20) : "";
      // The reader sat at the last turn, so a match that many turns back was never on screen.
      out.far = matchTurn() > 0 && matchTurn() < 40;
      out.turn = matchTurn();
      const top = pane.scrollTop;
      const next = [...document.querySelectorAll(".chat-find button")].find(node => /next/i.test(node.getAttribute("aria-label") || node.title));
      out.hasNext = !!next;
      // going to the match is what has to bring a turn that was never laid out into view
      if (next) { next.click(); for (let i = 0; i < 20; i++) await frames(); out.nextMoved = Math.abs(pane.scrollTop - top) > 6; const index = matchTurn(); out.reached = index >= 0 && inView(turns()[index]); out.reachedBy = index >= 0 ? Math.round(turns()[index].getBoundingClientRect().top - pane.getBoundingClientRect().top) : -9999; }
      // Two clicks before a frame goes by: the queued centre of the first must not land after the second.
      if (next) {
        next.click(); next.click();
        for (let i = 0; i < 10; i++) await frames();
        const index = matchTurn();
        out.nextLands = index >= 0 && inView(turns()[index]);
      }
      // Next, then Previous one frame later: the centring still queued for Next must not pull the page back.
      const previous = [...document.querySelectorAll(".chat-find button")].find(node => /prev/i.test(node.getAttribute("aria-label") || node.title));
      if (next && previous) {
        for (let n = 0; n < 8 && matchTurn() !== out.turn; n++) { previous.click(); for (let i = 0; i < 8; i++) await frames(); }
        const one = () => new Promise(done => requestAnimationFrame(done));
        next.click(); await one(); previous.click(); await one();
        const index = matchTurn();
        out.noStale = index === out.turn && inView(turns()[index]);
        for (let i = 0; i < 8; i++) await frames();
      }
      const close = [...document.querySelectorAll(".chat-find button")].find(node => /close|clear/i.test(node.getAttribute("aria-label") || node.title));
      if (close) close.click();
      await frames();
      out.findCloses = !document.querySelector(".chat-find input");
    }
    // a reply that streams while the reader sits at the end keeps the end in view
    const field = document.querySelector('.composer-group textarea, .composer-group [contenteditable="true"], [aria-label="Write a follow-up"]');
    out.composer = !!field;
    pane.scrollTop = pane.scrollHeight;
    await frames();
    const reply = document.createElement("div");
    reply.className = "bot-message";
    reply.innerHTML = "<div class=\"message-body\"></div>";
    document.querySelector(".reading-thread").appendChild(reply);
    let gap = 0;
    for (let i = 0; i < 40; i++) {
      reply.firstElementChild.append(document.createElement("p"));
      [...reply.querySelectorAll("p")].at(-1).textContent = "streamed line " + i + " of the answer, long enough to wrap once or twice at this width.";
      await frames();
      gap = Math.max(gap, atEnd());
    }
    out.streamGap = gap;
    out.grew = turns().length > before;
    reply.remove();
    // jump back to the end from the middle of a long chat: a reader scrolls up in steps, the way a wheel does
    for (let i = 0; i < 8; i++) { pane.scrollTop -= 700; await frames(); }
    const back = document.querySelector(".omp-jump-latest");
    out.jumpButton = !!back;
    out.fade = document.querySelector(".omp-transcript-viewport")?.dataset.fade ?? "";
    out.placed = Math.round(pane.scrollTop);
    if (back) { back.click(); for (let i = 0; i < 12; i++) await frames(); out.jumpEnd = atEnd(); }
    // a selection that crosses a diff file edge, and what the clipboard carries
    const files = [...document.querySelectorAll(".diff-file")];
    if (files.length > 1) {
      files[1].scrollIntoView({ block: "start", behavior: "instant" });
      for (let i = 0; i < 4; i++) await frames();
      const a = files[0].querySelector(".diff-line"), b = files[1].querySelector(".diff-line");
      // the line number is user-select: none, so it is in textContent but never in the selection
      const word = node => [...node.childNodes].filter(n => !(n.nodeType === 1 && n.classList.contains("diff-number")))
        .map(n => n.textContent || "").join("").replace(/[^A-Za-z0-9_]/g, "").slice(0, 18);
      out.from = word(a); out.to = word(b);
      const range = document.createRange();
      range.setStartBefore(a); range.setEndAfter(b);
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
      const text = sel.toString();
      out.span = text.length;
      // The line numbers and the markup spacing are not part of what word() keeps, so compare on the same letters.
      const flat = text.replace(/[^A-Za-z0-9_]/g, "");
      out.bothFrom = flat.includes(out.from);
      out.bothTo = flat.includes(out.to);
      out.both = out.bothFrom && out.bothTo;
      document.execCommand("copy");
      let clip = "";
      try { clip = await navigator.clipboard.readText(); } catch { clip = ""; }
      out.clipboard = clip ? (clip.replace(/[^A-Za-z0-9_]/g, "").includes(out.from) && clip.replace(/[^A-Za-z0-9_]/g, "").includes(out.to)) : "unreadable";
      sel.removeAllRanges();
    }
    return out;
  };

  // One step of scrolling up by hand: where the reader is, against the turn they are looking at.
  window.__step = () => {
    const pane = document.querySelector(".conversation-scroll");
    const list = [...document.querySelectorAll(".reading-thread > :is(.bot-message, .user-message)")];
    const top = pane.getBoundingClientRect().top;
    let index = 0;
    for (let i = 0; i < list.length; i++) { if (list[i].getBoundingClientRect().bottom > top + 2) { index = i; break; } }
    return [Math.round(pane.scrollTop), index, Math.round(list[index].getBoundingClientRect().top - top)];
  };

  // Photograph one kind of turn, with the state that draws outside its box. Middle of the thread, so a
  // scroll to it is never clamped by the top of the page, which would move the window between the two shots.
  window.__pose = async (kind, dark) => {
    document.documentElement.classList.toggle("dark", !!dark);
    const pane = document.querySelector(".conversation-scroll");
    const turns = [...document.querySelectorAll(".reading-thread > :is(.bot-message, .user-message)")];
    // the shot is taken in viewport coordinates, so a box that sits on a whole pixel rasterises the same way twice
    const clip = node => { const r = node.getBoundingClientRect(); return { x: Math.round(r.left) - 18, y: Math.round(r.top) - 18, width: Math.round(r.width) + 36, height: Math.round(r.height) + 36 }; };
    const snap = (node, scroller) => { const r = node.getBoundingClientRect(); scroller.scrollTop += r.top - Math.round(r.top); scroller.scrollLeft += r.left - Math.round(r.left); };
    if (kind.startsWith("diff")) {
      const file = [...document.querySelectorAll(".diff-file")][1];
      const list = file.closest(".diff-scroll") || file.parentElement;
      // Files kept out of layout get their real height as they come near, and a half pixel of scroll moves every glyph:
      // place the file at a whole offset from the top of its scroller and let the page settle there.
      for (let i = 0; i < 8; i++) {
        list.scrollTop = Math.round(list.scrollTop + file.getBoundingClientRect().top - list.getBoundingClientRect().top - 60);
        await frames();
        if (Math.abs(file.getBoundingClientRect().top - list.getBoundingClientRect().top - 60) < 0.6) break;
      }
      snap(file, list);
      window.__shot = file;
      if (kind === "diff-focus") {
        const button = file.querySelector("header button");
        button.focus({ focusVisible: true, preventScroll: true });
      button.style.outlineColor = "rgb(255, 0, 255)";   // a colour nothing else draws, so the ring can be counted
        await frames();
        return { rect: clip(button), tall: Math.round(button.getBoundingClientRect().height), shown: true };
      }
      return { rect: clip(file.querySelector("header") || file), tall: Math.round(file.getBoundingClientRect().height), shown: file.checkVisibility({ contentVisibilityAuto: true }) };
    }
    // The buttons under a turn sit on its edge, where a focus ring has to draw outside the box.
    const role = kind === "user" ? ".user-message" : kind === "focus" ? ".bot-message" : "";
    let turn = role ? turns.slice(70).find(node => node.matches(role)) : turns[70];
    if (kind === "find") {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, code: "KeyF", bubbles: true }));
      await frames();
      const box = document.querySelector(".chat-find input");
      if (box) {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(box, "resize");
        box.dispatchEvent(new Event("input", { bubbles: true }));
      }
      for (let i = 0; i < 6; i++) await frames();
      const current = CSS.highlights.get("chat-find-current");
      const start = current ? [...current][0].startContainer.parentElement : null;
      turn = start ? start.closest(".reading-thread > :is(.bot-message, .user-message)") || turns[70] : turns[70];
    } else {
      pane.scrollTop = pane.scrollHeight;
    }
    // Turns kept out of layout hold a guessed height until they are near, so the thread shifts as they settle:
    // centre the turn until its place stops moving, and at a whole pixel, or the two shots differ on every glyph edge.
    for (let i = 0; i < 10; i++) {
      pane.scrollTop = Math.round(pane.scrollTop + turn.getBoundingClientRect().top - pane.getBoundingClientRect().top - 60);
      await frames();
      if (Math.abs(turn.getBoundingClientRect().top - pane.getBoundingClientRect().top - 60) < 0.6) break;
    }
    snap(turn, pane);
    if (kind === "code") { const pre = turn.querySelector("pre"); if (pre) { pre.style.overflowX = "auto"; pre.scrollLeft = 160; } }
    if (kind === "table") { const grid = turn.querySelector("table"); if (grid && grid.parentElement) grid.parentElement.scrollLeft = 120; }
    for (let i = 0; i < 5; i++) await frames();
    window.__shot = turn;
    // A ring is a few pixels wide: photograph the button alone, so a cut side cannot hide in a tall turn.
    if (role) {
      const button = [...turn.querySelectorAll("button")].at(-1);
      button.scrollIntoView({ block: "center", behavior: "instant" });
      button.focus({ focusVisible: true, preventScroll: true });
      button.style.outlineColor = "rgb(255, 0, 255)";   // a colour nothing else draws, so the ring can be counted
      snap(button, pane);
      for (let i = 0; i < 5; i++) await frames();
      return { rect: clip(button), tall: Math.round(button.getBoundingClientRect().height), shown: true };
    }
    return { rect: clip(turn), tall: Math.round(turn.getBoundingClientRect().height), shown: turn.checkVisibility({ contentVisibilityAuto: true }) };
  };

  // The number the app would use now, read its own way: a key nobody wrote yet still carries its default.
  window.__saved = (suffix, kind) => {
    let raw = null;
    for (const key of Object.keys(localStorage)) if (key.endsWith(suffix)) raw = localStorage.getItem(key);
    const value = Number(raw);
    return kind === "split" ? (value >= 15 && value <= 85 ? String(value) : "46") : (value >= 220 && value <= 440 ? String(value) : "272");
  };

  // The press has to be real for pointer capture to exist, so the harness learns the pointer id here.
  const box2 = sel => Math.round(document.querySelector(sel)?.getBoundingClientRect().width || 0);
  window.__arm = spec => {
    for (const key of Object.keys(window.__rc)) delete window.__rc[key];
    observe();
    window.__spec = spec;
    if (spec.hide) document.head.appendChild(Object.assign(document.createElement("style"), { textContent: spec.hide + " { display: none }" }));
    const node = document.querySelector(spec.el);
    const box = node.getBoundingClientRect();
    const area = (spec.parent ? document.querySelector(spec.parent) : node.parentElement).getBoundingClientRect();
    window.__place = { x: Math.round(box.left + spec.from), to: Math.round(box.left + spec.to), y: Math.round(box.top + (spec.dy ?? Math.min(140, box.height / 2))),
      left: area.left, right: area.right, width: area.width,
      side: box2(".sidebar"), panel: box2("#visual-workspace"), stage: box2(".visual-stage"), aria: node.getAttribute("aria-valuenow") };
    window.__fits = []; window.__err = ""; window.__lp = 0;
    document.addEventListener("lostpointercapture", event => { window.__lp++; window.__lpt = (window.__lpt || []).concat(String(event.target?.className)); }, true);
    window.__count = { files: document.querySelectorAll(".diff-file").length, lines: document.querySelectorAll(".diff-line").length,
      turns: document.querySelectorAll(".bot-message, .user-message").length, rows: document.querySelectorAll(".tree-row").length,
      tall: Math.round(document.querySelector(".panel-scroll")?.scrollHeight || 0),
      thread: Math.round(document.querySelector(".conversation-scroll")?.scrollHeight || 0) };
    // Every press marks where the render count stood, so the drag can be charged only for what it caused.
    const learn = event => { window.__pid = event.pointerId; window.__down = window.__all || 0; window.__downRc = { ...window.__rc }; };
    node.addEventListener("pointerdown", learn, true);
    return window.__place;
  };

  // Long content that skips its layout has to keep its place, its selection and its jump target.
  // Jump into the middle of a long chat and settle, so the probe reads content that has already been measured.
  window.__mark = () => {
    const pane = document.querySelector(".conversation-scroll");
    const turns = [...pane.querySelectorAll(".reading-thread > :is(.bot-message, .user-message)")];
    pane.scrollTop = Math.round(pane.scrollHeight * .35);
    const view = pane.getBoundingClientRect();
    window.__anchor = turns.find(turn => { const box = turn.getBoundingClientRect(); return box.bottom > view.top + 30 && box.top < view.bottom - 30; });
    return window.__where();
  };

  // the first line in view stays put, the ones below it move down as they wrap anew
  window.__hold = () => {
    const top = el => el.getBoundingClientRect().top;
    const view = document.querySelector(".conversation-scroll").getBoundingClientRect();
    const lines = [...document.querySelectorAll(".reading-thread > :is(.bot-message, .user-message) *")].filter(el => {
      const box = el.getBoundingClientRect(); return !el.children.length && el.textContent.trim() && box.top < view.bottom && box.bottom > view.top;
    }).map(el => [el, top(el)]);
    window.__held = () => lines.map(([el, was]) => Math.round(top(el) - was))[0];
  };

  window.__where = () => {
    const pane = document.querySelector(".conversation-scroll");
    const view = pane.getBoundingClientRect();
    return { top: pane.scrollTop, height: pane.scrollHeight, wide: Math.round(document.querySelector(".reading-thread").getBoundingClientRect().width),
      anchor: Math.round(window.__anchor.getBoundingClientRect().top - view.top) };
  };

  // Something that goes wrong while a divider is held: a reply arrives, or the panel it belongs to is closed.
  window.__mid = kind => {
    const pane = document.querySelector(".conversation-scroll");
    const gap = () => Math.round(pane.scrollHeight - pane.scrollTop - pane.clientHeight);
    if (kind === "stream") {
      const last = pane.querySelector(".reading-thread > :last-child");
      for (let i = 0; i < 12; i++) last.appendChild(Object.assign(document.createElement("p"), { textContent: "A line arrives while the divider is held. ".repeat(4) }));
      return { grew: true };
    }
    // Ctrl+Alt+B closes the panel and Ctrl+Alt+E maximises it, which takes the divider out from under the pointer.
    if (kind === "close" || kind === "maximize") {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: kind === "close" ? "b" : "e", ctrlKey: true, altKey: true, bubbles: true, cancelable: true }));
      return { [kind]: true };
    }
    return { gap: gap() };
  };

  window.__check = mark => {
    const pane = document.querySelector(".conversation-scroll");
    const turns = [...pane.querySelectorAll(".reading-thread > :is(.bot-message, .user-message)")];
    const view = pane.getBoundingClientRect();
    const held = window.__held();
    const pick = (from, to) => {
      const range = document.createRange();
      range.setStart(from, 0); range.setEnd(to, 0);
      const sel = document.getSelection();
      sel.removeAllRanges(); sel.addRange(range);
      const length = sel.toString().trim().length;
      sel.removeAllRanges();
      return length;
    };
    const near = pick(turns[60], turns[62]), far = pick(turns[2], turns[20]);
    const last = turns[turns.length - 1];
    pane.scrollTop = 0;
    last.scrollIntoView({ block: "center", behavior: "instant" });
    const box = last.getBoundingClientRect();
    const jumped = box.top < view.bottom - 4 && box.bottom > view.top + 4;
    pane.scrollTop = mark.top;
    return { held, idle: mark.idle || 0, grew: pane.scrollHeight - mark.height - (mark.idleHeight || 0), wide: window.__where().wide - mark.wide, kept: pane.scrollTop === mark.top, near, far, jumped, height: pane.scrollHeight - mark.height,
      back: window.__where().anchor - mark.anchor };
  };

  window.__run = () => new Promise(resolve => {
    const spec = window.__spec, place = window.__place;
    const node = document.querySelector(spec.el), pid = window.__pid ?? 1;
    // Only what the drag itself renders counts: the page settles on its own before this.
    // What the press alone rebuilt, counted before these lines clear the names: a drag should start with nothing.
    const started = (window.__all || 0) - (window.__down || 0);
    const startedBy = Object.fromEntries(Object.entries(window.__rc).filter(([name, value]) => value > ((window.__downRc || {})[name] || 0)));
    for (const key of Object.keys(window.__rc)) delete window.__rc[key];
    const captured = node.hasPointerCapture(pid);
    const frames = [], start = performance.now();
    let last = start, step = 0, x = place.x, aria = 0, renders = 0;
    const mid = [];
    const gap = () => { const pane = document.querySelector(".conversation-scroll"); return pane ? Math.round(pane.scrollHeight - pane.scrollTop - pane.clientHeight) : 0; };
    const count = () => Object.values(window.__rc).reduce((total, value) => total + value, 0);
    const writes = () => Object.values(window.__style).reduce((total, value) => total + value, 0);

    const frame = at => {
      window.__flush();
      for (let i = 0; i < spec.perFrame && step < spec.steps; i++, step++) {
        x = place.x + (place.to - place.x) * (step / Math.max(1, spec.steps - 1));
        node.dispatchEvent(new PointerEvent("pointermove", { pointerId: pid, bubbles: true, cancelable: true, isPrimary: true, pointerType: "mouse", buttons: 1, clientX: x, clientY: place.y }));
        // Each real pointer event is its own task, so each gets its own look at what the drag wrote.
        window.__flush();
      }
      if (step === Math.round(spec.steps / 2)) {
        aria = Number(node.getAttribute("aria-valuenow") ?? 0);
        if (spec.mid) mid.push(["mid", window.__mid(spec.mid)]);
      }
      frames.push({ dt: at - last, x, side: window.__size.sidebar, panel: window.__size.panel, writes: writes(), renders: count(), away: spec.mid ? gap() : 0 });
      last = at;
      if (step < spec.steps) requestAnimationFrame(frame);
      else requestAnimationFrame(() => {
        const gaps = frames.map(row => row.dt).slice(1).sort((a, b) => a - b);
        const at = q => gaps.length ? gaps[Math.min(gaps.length - 1, Math.floor(q * gaps.length))] : 0;
        // Where the laid-out edge should have been if it followed the pointer, in the same frame. The drag keeps the
        // offset of the press, so the width is the one at press plus how far the pointer travelled.
        // The laid-out width is sampled before this frame's layout, so allow exactly one tick of lag.
        const want = row => spec.mode === "sidebar" ? Math.max(220, Math.min(440, place.side + row.x - place.x))
          : spec.mode === "split" ? place.panel + place.x - row.x : place.panel + row.x - place.x + 1;
        const got = row => spec.mode === "sidebar" ? row.side : row.panel;
        const drift = frames.slice(1).map((row, i) => got(row) - want(frames[i]));
        resolve({ captured, ticks: frames.length, moves: step, from: place.x, end: x, area: Math.round(place.width), count: window.__count, mid,
          away: spec.mid ? frames.map(row => row.away) : [],
          // The real browser page sits over the panel, so it has to be told to move with every width the drag settles on.
          lag: drift.map(value => +value.toFixed(1)).filter((_, i) => i < 6 || i > frames.length - 4),
          hot: frames.slice(1).map((row, i) => [i + 1, row.writes - frames[i].writes]).filter(pair => pair[1] > 1),
          gap: { median: +at(.5).toFixed(2), p95: +at(.95).toFixed(2), worst: +(gaps.at(-1) ?? 0).toFixed(2),
            worstAt: gaps.length ? frames.slice(1).findIndex(row => row.dt === gaps.at(-1)) + 1 : 0 },
          per: frames.map(row => [Math.round(row.dt * 10) / 10, row.renders, row.writes]),
          writes: { ...window.__style, total: writes(), perFrameMax: Math.max(0, ...frames.slice(1).map((row, i) => row.writes - frames[i].writes)) },
          renders: { ...window.__rc }, rendersTotal: count() - renders, startRenders: started, startBy: startedBy,
          track: { error: +Math.max(0, ...drift.map(Math.abs)).toFixed(2), start: spec.mode === "sidebar" ? place.side : place.panel,
            end: box2(spec.mode === "sidebar" ? ".sidebar" : "#visual-workspace"), stage: box2(".visual-stage") },
          stage0: place.stage,
          aria: { start: place.aria, mid: aria, now: node.getAttribute("aria-valuenow") } });
      });
    };
    window.hold = true;
    requestAnimationFrame(frame);
  });

  void import("./src/main");
`;

// Count the renders of the panel contents: a re-render of a 2000-line diff is the cost this measures.
const counted = { "right-panel.tsx": ["RightPanel"], "diff-panel.tsx": ["DiffPanel"], "files-panel.tsx": ["FilesPanel"], "sidebar-frame.tsx": ["SidebarResizer"] };
const countRenders = () => ({
  name: "count-resize-renders",
  transform(code, id) {
    const names = counted[id.replace(/[?#].*$/, "").split(/[\\/]/).pop()];
    if (!names?.some(name => code.includes("export function " + name))) return null;
    return { code: code + names.filter(name => code.includes("export function " + name)).map(name =>
      "try { const counted = " + name + "; " + name + " = function (props) { window.__all = (window.__all || 0) + 1; window.__rc[" + JSON.stringify(name) +
      "] = (window.__rc[" + JSON.stringify(name) + "] || 0) + 1; return counted(props); }; } catch { /* Measuring aid only. */ }").join("\n"), map: null };
  },
});

const scenes = [
  { name: "sidebar over the diff", scene: "diff", el: ".sidebar-resizer", mode: "sidebar", from: 4, to: 150, steps: 165, perFrame: 3, check: true, press: true, watch: ".sidebar", store: "ryoni.sidebar.width" },
  { name: "panel divider over the diff", scene: "diff", el: ".visual-split", mode: "split", from: 1, to: -123, steps: 165, perFrame: 3, press: true, watch: "#visual-workspace", store: "ryoni.visual.split" },
  { name: "panel divider over the files", scene: "files", el: ".visual-split", mode: "split", from: 1, to: -123, steps: 165, perFrame: 3, press: true, watch: "#visual-workspace", store: "ryoni.visual.split" },
  { name: "a reply streams while the divider is held", scene: "diff", el: ".visual-split", mode: "split", from: 4, to: -120, steps: 60, perFrame: 3, mid: "stream" },
  { name: "a drag that loses its panel gives the marks back", scene: "diff", el: ".visual-split", mode: "split", from: 4, to: -120, steps: 60, perFrame: 3, mid: "close" },
  { name: "a drag whose divider is maximised away ends", scene: "diff", el: ".visual-split", mode: "split", from: 4, to: -120, steps: 60, perFrame: 3, mid: "maximize" },
  { name: "sidebar over the files", scene: "files", el: ".sidebar-resizer", mode: "sidebar", from: 4, to: 150, steps: 165, perFrame: 3, check: true, press: true, watch: ".sidebar", store: "ryoni.sidebar.width" },
  { name: "floating browser corner", scene: "float", el: ".floating-resize", mode: "float", from: 8, to: 208, dy: 8, steps: 120, perFrame: 3,
    setup: { el: ".floating-handle", dx: -420 } },
  // Not a drag: what the paint containment rule must still allow, and the same pixels with the rule on and off.
  { name: "the transcript and the diff stay usable", scene: "diff", behaviour: true, wheel: 150,
    states: ["rest", "hover", "focus", "user", "find", "code", "table", "diff", "diff-focus"] },
  // Last, because it leaves the divider somewhere else.
  { name: "a flick on the divider ends at the pointer", scene: "diff", el: ".visual-split", mode: "split", from: 1, to: -60, flick: true },
];

// RESIZE_DIAG=1 adds runs that hide one part of the scene, to say which part pays for a frame.
if (process.env.RESIZE_DIAG) for (const part of [["chat hidden", ".conversation"], ["diff lines hidden", ".diff-code"]]) {
  scenes.push({ name: "diag: " + part[0], scene: "diff", el: ".visual-split", mode: "split", from: 4, to: -120, steps: 165, perFrame: 3, hide: part[1], diagnostic: true });
}

const run = process.env.RESIZE_SCENES ? scenes.filter(scene => process.env.RESIZE_SCENES.split(",").includes(scene.name)) : scenes;

test("a divider drag pays for one frame of work, not one per pointer event", async t => {
  const home = await mkdtemp(join(tmpdir(), "panel-resize-"));
  console.log("[drag] home " + home);
  if (!process.env.RESIZE_KEEP) t.after(() => rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const entry = join(import.meta.dirname, "panel-resize-test-entry.tsx");
  await build({
    root: import.meta.dirname, logLevel: "error", define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "panel-resize-test", resolveId: id => id === entry ? entry : null, load: id => id === entry ? fixture : null }, countRenders()],
    build: { outDir: home, lib: { entry, name: "ResizeTest", formats: ["iife"], fileName: () => "render.js", cssFileName: "render" } },
  });
  const looks = JSON.stringify({ "ryoku-dark": { design: "lithic", dark: true, reduceMotion: false, surface: "#161514", accent: "#ce5e32" } });
  await writeFile(join(home, "index.html"), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="render.css">'
    + "<div id=\"root\"></div><script>location.search.length||(location.search=\"diff\");window.looks=" + looks + ";"
    + "for (const key of Object.keys(localStorage)) { if (key.endsWith('ryoni.visual.split')) localStorage.setItem(key, '46');"
    + " else if (key.endsWith('ryoni.sidebar.width')) localStorage.removeItem(key); }"
    + "</script><script src=\"render.js\"></script>");
  await writeFile(join(home, "test.cjs"), `
    const { app, BrowserWindow } = require("electron");
    const { appendFileSync } = require("node:fs");
    const { setTimeout: wait } = require("node:timers/promises");
    const scenes = ${JSON.stringify(run)};
    const step = (...parts) => console.error("[drag] " + parts.join(" "));
    app.whenReady().then(async () => {
      const win = new BrowserWindow({ width: 1900, height: 1040, webPreferences: { backgroundThrottling: false } });
      const web = win.webContents;
      const send = (method, params) => web.debugger.sendCommand(method, params);
      // The debug target only exists once the page is there, so attach on the first load.
      const open = async url => { if (web.debugger.isAttached()) web.debugger.detach(); await win.loadURL(url); await wait(200); web.debugger.attach("1.3"); await send("Performance.enable"); };
      const read = (fn, ...args) => web.executeJavaScript("(" + fn.toString() + ")(" + args.map(a => JSON.stringify(a)).join(",") + ")");
      const metrics = async () => Object.fromEntries((await send("Performance.getMetrics")).metrics.map(row => [row.name, row.value]));
      // A floating panel sits against the window edge, so move it away first to give its corner room.
      async function nudge(sel, dx) {
        const at = await read(s => { const r = document.querySelector(s).getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; }, sel);
        await send("Input.dispatchMouseEvent", { type: "mousePressed", x: at.x, y: at.y, button: "left", clickCount: 1, buttons: 1 });
        for (let i = 1; i <= 20; i++) {
          await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x + dx * i / 20, y: at.y, button: "left", buttons: 1 });
          await wait(16);
        }
        await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: at.x + dx, y: at.y, button: "left", buttons: 0 });
        await wait(150);
      }
      setTimeout(() => { step("watchdog"); process.exit(2); }, 250_000).unref();
      const out = [];
      const record = row => { out.push(row); appendFileSync(process.env.RESIZE_OUT || "/dev/null", JSON.stringify(row) + "\\n"); step("done", row.name); };
      for (const spec of scenes) {
        step("load", spec.scene);
        await open("file://" + __dirname + "/index.html?" + spec.scene + ",ryoku-dark");
        await wait(900);
        if (spec.scene === "float") await read(() => document.querySelector('[aria-label="Float over chat"]').click());
        if (spec.scene === "files") {
          // The tree opens at the project root, so wait for a leaf row before reaching for it.
          for (let i = 0; i < 60 && !(await read(() => !!document.querySelector('.tree-row[title$=".ts"]'))); i++) await wait(50);
          await read(() => document.querySelector('.tree-row[title$=".ts"]').click());
        }
        await wait(900);
        if (spec.setup) await nudge(spec.setup.el, spec.setup.dx);
        const seen = await read(() => ({ files: document.querySelectorAll(".diff-file").length, rows: document.querySelectorAll(".tree-row").length,
          lines: document.querySelectorAll(".diff-line").length, float: !!document.querySelector(".floating-resize") }));
        // Late font swaps change every text box: settle the page before reading its positions.
        for (let at = 0; at < 60 && (await read(() => document.fonts.status)) !== "loaded"; at++) await wait(50);
        await wait(400);
        if (spec.behaviour) {
          const kept = await read(() => window.__behaviour());
          const rolls = [];
          if (spec.wheel) {
            const where = await read(() => { const r = document.querySelector(".conversation-scroll").getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; });
            await read(() => { const pane = document.querySelector(".conversation-scroll"); pane.scrollTop = pane.scrollHeight; });
            for (let i = 0; i < spec.wheel; i++) {
              await send("Input.dispatchMouseEvent", { type: "mouseWheel", x: where.x, y: where.y, deltaX: 0, deltaY: -120, pointerType: "mouse" });
              await read(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
              rolls.push(await read(() => window.__step()));
            }
          }
          const paint = [];
          if (spec.states) {
            const shots = process.env.RESIZE_SHOTS || __dirname + "/shots";
            require("node:fs").mkdirSync(shots, { recursive: true });
            await read(value => window.__still(value), true);
            // bitmap order is blue, green, red
            const ring = image => { const p = image.getBitmap(); let n = 0; for (let i = 0; i < p.length; i += 4) if (p[i] > 200 && p[i + 1] < 60 && p[i + 2] > 200) n++; return n; };
            const apart = (a, b) => {
              if (a.getSize().width !== b.getSize().width || a.getSize().height !== b.getSize().height) return { apart: -1, cut: -1 };
              const x = a.getBitmap(), y = b.getBitmap();
              let soft = 0, hard = 0, box = null;
              const { width: w, height: h } = a.getSize();
              const close = (p, i, o) => Math.max(Math.abs(p[i] - o[0]), Math.abs(p[i + 1] - o[1]), Math.abs(p[i + 2] - o[2])) <= 40;
              for (let py = 0; py < h; py++) for (let px = 0; px < w; px++) {
                const i = (py * w + px) * 4;
                const d = Math.max(Math.abs(x[i] - y[i]), Math.abs(x[i + 1] - y[i + 1]), Math.abs(x[i + 2] - y[i + 2]));
                if (d) soft++;
                // A region that is simply gone has no matching colour anywhere near; text that moved by a pixel or
                // antialiased a little softer does, so it is not counted as cut.
                if (d > 40) {
                  let near = false;
                  for (let oy = -10; oy <= 10 && !near; oy++) for (let ox = -10; ox <= 10 && !near; ox++) {
                    const qx = px + ox, qy = py + oy;
                    if (qx < 0 || qy < 0 || qx >= w || qy >= h) continue;
                    const j = (qy * w + qx) * 4;
                    near = close(x, i, [y[j], y[j + 1], y[j + 2]]);
                  }
                  if (!near) { hard++; box = box ? [Math.min(box[0], px), Math.min(box[1], py), Math.max(box[2], px), Math.max(box[3], py)] : [px, py, px, py]; }
                }
              }
              const ink = p => { let n = 0; for (let i = 0; i < p.length; i += 4) if (p[i] + p[i + 1] + p[i + 2] < 480) n++; return n; };
              return { apart: soft, cut: hard, inkA: ink(x), inkB: ink(y), where: box ? box.join(",") : "" };
            };
            for (const dark of [false, true]) for (const kind of spec.states) {
              const pair = [];
              // the third picture is taken in the same state as the second: whatever differs between those two is
              // the page moving between shots, not the rule cutting something.
              for (const [again, on] of [[false, false], [false, true], [true, true]]) {
                await read(value => window.__rule(value), on);
                // turning the rule on changes every box above, so the subject has to be placed again and allowed to
                // stop moving before it is photographed, or the two pictures are of different content
                for (let i = 0; i < 6; i++) await read(() => new Promise(done => requestAnimationFrame(done)));
                const posed = await read((kind2, dark2) => window.__pose(kind2, dark2), kind, dark);
                if (kind === "hover" || kind === "user") await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: posed.rect.x + 18, y: posed.rect.y + 18 });
                await wait(160);
                const { data } = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false, clip: { x: posed.rect.x, y: posed.rect.y, width: posed.rect.width, height: posed.rect.height, scale: 1 } });
                const image = require("electron").nativeImage.createFromBuffer(Buffer.from(data, "base64"));
                require("node:fs").writeFileSync(require("node:path").join(shots, (dark ? "dark-" : "light-") + kind + "-rule-" + (on ? "on" : "off") + (again ? "-again" : "") + ".png"), image.toPNG());
                pair.push({ rect: posed.rect, image, tall: Math.round(posed.tall) });
              }
              const onShown = await read(() => window.__shown());
              pair[1].shown = onShown;
              paint.push({ kind, dark, offTall: pair[0].tall, onShown, ...apart(pair[0].image, pair[1].image), ring: [ring(pair[0].image), ring(pair[1].image)], noise: apart(pair[1].image, pair[2].image).cut, shifted: JSON.stringify(pair[0].rect) !== JSON.stringify(pair[1].rect), area: pair[0].rect.width * pair[0].rect.height });
              step("paint", (dark ? "dark-" : "light-") + kind, "ring " + paint.at(-1).ring.join(" to ") + " / " + String(paint.at(-1).cut) + " cut / " + paint.at(-1).apart + " / noise " + paint.at(-1).noise + " / at " + paint.at(-1).where);
            }
          }
          record({ name: spec.name, scene: spec.scene, behaviour: true, kept, rolls, paint });
          continue;
        }
        step("arm", spec.el);
        const before = await metrics();
        const armed = await web.executeJavaScript("__arm(" + JSON.stringify(spec) + ")");
        let probe = "";
        const safely = async (fn, ...args) => { try { return await read(fn, ...args); } catch (error) { probe = await read(() => window.__err || String(error && error.message)); return null; } };
        if (spec.flick) {
          const wide = () => read(() => document.querySelector("#visual-workspace").getBoundingClientRect().width);
          const from = await wide();
          await send("Input.dispatchMouseEvent", { type: "mousePressed", x: armed.x, y: armed.y, button: "left", clickCount: 1, buttons: 1 });
          await wait(60);
          // One task for the move and the release, so no frame can be drawn between them.
          await read((sel, x) => {
            const node = document.querySelector(sel);
            for (const type of ["pointermove", "pointerup"]) node.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: window.__pid, clientX: x }));
          }, spec.el, armed.x + spec.to - spec.from);
          await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: armed.x, y: armed.y, button: "left", buttons: 0 });
          await wait(200);
          record({ name: spec.name, scene: spec.scene, flick: { moved: await wide() - from, travel: spec.from - spec.to } });
          continue;
        }
        // Park the engine's answers first, so a render counted against the press is the press and not late data.
        await read(() => { window.hold = true; });
        // A press on the handle without movement must not move the edge by the offset inside the handle.
        let press = null;
        if (spec.press) {
          const edge = await read(sel => Math.round(document.querySelector(sel).getBoundingClientRect().width), spec.watch);
          const saved = await read((suffix, kind) => window.__saved(suffix, kind), spec.store, spec.mode);
          await send("Input.dispatchMouseEvent", { type: "mousePressed", x: armed.x, y: armed.y, button: "left", clickCount: 1, buttons: 1 });
          await wait(60);
          await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: armed.x, y: armed.y, button: "left", buttons: 0 });
          await wait(200);
          const moved = await read(sel => Math.round(document.querySelector(sel).getBoundingClientRect().width), spec.watch);
          const store = await read((suffix, kind) => window.__saved(suffix, kind), spec.store, spec.mode);
          press = { edge, moved, saved, store };
          // The press is over, so the counts the drag is measured on start fresh.
          await read(() => { for (const key of Object.keys(window.__style)) window.__style[key] = 0; for (const key of Object.keys(window.__rc)) delete window.__rc[key]; window.__all = 0; });
        }
        const mark = spec.check ? await safely(() => window.__mark()) : null;
        if (mark) {
          await wait(250);
          Object.assign(mark, await safely(() => window.__where()));
        }
        // The fixture keeps measuring its own text for a while, so say what standing still costs before blaming the drag.
        if (mark) {
          await wait(950);
          const rest = await safely(() => window.__where());
          mark.idle = rest.anchor - mark.anchor;
          mark.idleHeight = rest.height - mark.height;
          await safely(() => window.__hold());
        }
        await send("Input.dispatchMouseEvent", { type: "mousePressed", x: armed.x, y: armed.y, button: "left", clickCount: 1, buttons: 1 });
        await wait(40);
        const drag = await Promise.race([web.executeJavaScript("__run()"), wait(70_000).then(() => ({ stuck: true }))]);
        const after = await metrics();
        await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: drag.end || armed.x, y: armed.y, button: "left", buttons: 0 });
        // The drag ends with one React commit: watch the frames right after the pointer lets go.
        const settle = await read(() => new Promise(done => {
          const gaps = []; let last = performance.now(), n = 0;
          const tick = at => { gaps.push(at - last); last = at; if (++n < 40) requestAnimationFrame(tick); else done(gaps.slice(1).sort((a, b) => a - b)); };
          requestAnimationFrame(tick);
        }));
        const fits = await read(() => window.__fits || []);
        const endGap = spec.mid === "stream" ? await read(() => { const pane = document.querySelector(".conversation-scroll"); return Math.round(pane.scrollHeight - pane.scrollTop - pane.clientHeight); }) : null;
        // A drag that lost its panel on the way has to hand the marks back, and the chat has to follow its end again.
        let escape = null;
        if (spec.mid === "close" || spec.mid === "maximize") {
          // the panel leaves the page by a timer, late on a slow machine
          for (let i = 0; i < 40 && await read(() => !!document.querySelector(".visual-split")); i++) await wait(50);
          escape = await read(() => ({ resizing: document.querySelectorAll("[data-resizing]").length, divider: !!document.querySelector(".visual-split") }));
          await read(() => window.__mid("stream"));
          await wait(300);
          escape.gap = await read(() => { const pane = document.querySelector(".conversation-scroll"); return Math.round(pane.scrollHeight - pane.scrollTop - pane.clientHeight); });
        }
        const lost = await read(() => [window.__lp, window.__lpt]);
        await web.executeJavaScript("__release()");
        const chat = mark ? await safely(m => window.__check(m), mark) : null;
        if (drag.stuck) { record({ name: spec.name, scene: spec.scene, error: "the drag never finished: no frames were painted" }); continue; }
        const cost = ["ScriptDuration", "RecalcStyleDuration", "LayoutDuration"].map(name => ({ name, ms: +((after[name] - before[name]) * 1000).toFixed(1) }));
        record({ name: spec.name, scene: spec.scene, lost, press, ...seen, ...drag, chat, probe, fits, escape, endGap,
          settle: { p95: +((settle[Math.floor(settle.length * .95)] ?? 0)).toFixed(1), worst: +(settle.at(-1) ?? 0).toFixed(1) },
          ms: Object.fromEntries(cost.map(row => [row.name, row.ms])),
          perFrame: Object.fromEntries(cost.map(row => [row.name, +(row.ms / Math.max(1, drag.ticks)).toFixed(2)])),
          busy: +(cost.reduce((total, row) => total + row.ms, 0) / Math.max(1, drag.ticks)).toFixed(2) });
      }
      console.log(JSON.stringify(out));
      app.exit();
    }).catch(error => { console.error(error); app.exit(1); });
  `);
  const log = join(home, "res.jsonl");
  let rows = [];
  try {
    const output = execFileSync("xvfb-run", ["-a", "-s", "-screen 0 1920x1080x24", electron, "--disable-gpu", "--disable-dev-shm-usage", "--ozone-platform=x11", join(home, "test.cjs")], {
      timeout: 265_000, env: { PATH: process.env.PATH, HOME: home, XDG_RUNTIME_DIR: home, RESIZE_OUT: log, RESIZE_SHOTS: process.env.RESIZE_SHOTS || "", MESA_SHADER_CACHE_DISABLE: "true" }, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"],
    });
    rows = JSON.parse(output.trim().split("\n").at(-1));
  } catch (error) {
    console.error(String(error.stderr || error).split("\n").slice(-24).join("\n"));
    rows = readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
    if (!rows.length) throw error;
  }
  console.log(JSON.stringify(rows, null, 1));

  for (const row of rows) {
    if (row.name.startsWith("diag:")) continue;   // a diagnostic run only answers what part of the scene costs a frame
    if (row.behaviour) continue;   // not a drag: checked against the same run with the rule off, below
    assert.ok(!row.error, row.name + ": " + row.error);
    if (row.flick) {
      assert.ok(Math.abs(row.flick.moved - row.flick.travel) <= 2, row.name + ": the panel grew " + row.flick.moved + "px for " + row.flick.travel + "px of pointer travel");
      continue;
    }
    if (row.press) {
      // A click on the handle is not a resize: it holds the offset of the press instead of jumping to it.
      assert.equal(row.press.moved, row.press.edge, row.name + ": a press without moving shifted the edge " + (row.press.moved - row.press.edge) + "px");
      assert.equal(row.press.store, row.press.saved, row.name + ": a press without moving saved " + row.press.store + " instead of " + row.press.saved);
    }
    assert.ok(row.captured, row.name + ": the drag never got pointer capture");
    assert.ok(row.ticks >= 20, row.name + ": only " + row.ticks + " frames of drag were sampled");
    if (row.escape) {
      // The divider went away while held: no element may keep the mark, and the chat still follows its end.
      assert.equal(row.escape.resizing, 0, row.name + ": " + row.escape.resizing + " elements kept the resizing mark");
      assert.equal(row.escape.divider, false, row.name + ": the divider never went away, so this proves nothing");
      assert.ok(row.escape.gap <= 4, row.name + ": after the panel was lost the chat stopped following its end (" + row.escape.gap + "px)");
      continue;
    }
    assert.ok(Math.abs(row.track.end - row.track.start) > 60, row.name + ": the width did not move");
    // The harness moves the pointer one step a frame; a write held to the frame is seen about two steps behind the pointer.
    const slack = Math.max(8, 2 * Math.abs(row.track.end - row.track.start) / row.ticks);
    // The width moves by what the pointer moved, so the spot held inside the handle never gets added on.
    if (row.press) {
      const sidebar = row.name.startsWith("sidebar");
      const travel = sidebar ? row.end - row.from : row.from - row.end;
      const off = row.track.end - row.track.start - travel;
      assert.ok(Math.abs(off) <= 2, row.name + ": the width ended " + off + "px off the pointer's travel");
    }
    assert.ok(row.track.error <= slack, row.name + ": the content drifted " + row.track.error + "px away from the pointer");
    assert.ok(row.writes.perFrameMax <= 1, row.name + ": " + row.writes.perFrameMax + " width writes in one frame");
    assert.ok(row.writes.total <= row.ticks + 2, row.name + ": " + row.writes.total + " width writes over " + row.ticks + " frames");
    // A press on the handle must not rebuild what the panel shows: the divider moves without React while a text tab is open.
    if (row.scene !== "float") {
      const body = Object.fromEntries(Object.entries(row.startBy).filter(([name]) => name !== "SidebarResizer"));
      assert.deepEqual(body, {}, row.name + ": the press rebuilt the panel body");
    }
    if (row.endGap !== null) {
      // A reader at the end stays there before a reply, while it arrives under a held divider, and after the release.
      assert.ok(row.away[0] <= 4, row.name + ": the reader was " + row.away[0] + "px off the end before the drag");
      assert.ok(row.away.at(-1) <= 4, row.name + ": the reply left the end " + row.away.at(-1) + "px out of view while the divider was held");
      assert.ok(row.endGap <= 4, row.name + ": the streamed reply left the end " + row.endGap + "px out of view after the drag");
    }
    for (const [component, times] of Object.entries(row.renders)) {
      assert.ok(times <= 3, row.name + ": React rebuilt " + component + " " + times + " times in a " + row.ticks + "-frame drag");
    }
    if (row.aria.start !== null) assert.notEqual(row.aria.mid, row.aria.start, row.name + ": aria-valuenow never followed the drag");
    // The browser page over the panel has to end up where the drag left it, and must not be asked more than once a frame.
    assert.ok(row.fits.length <= row.ticks, row.name + ": the page over the panel was resized " + row.fits.length + " times over " + row.ticks + " frames");
    if (row.scene === "float") {
      // The page over the panel is sized from the stage box, so that box has to keep up with the drag.
      assert.ok(row.track.stage - row.stage0 > 60, row.name + ": the view over the panel grew only " + (row.track.stage - row.stage0) + "px");
    }
    if (row.chat) {
      // What the drag moved, past what the same wait with no drag moved. Turns hold the box they were last
      // given, so the width fallback in styles.css has to stay near the height of an average turn.
      assert.ok(Math.abs(row.chat.held) < 8, row.name + ": the first line in view slid " + row.chat.held + "px");
      assert.ok(row.chat.kept, row.name + ": the chat lost its scroll position");
      assert.ok(row.chat.near > 20, row.name + ": selecting across turns on screen picked " + row.chat.near + " characters");
      assert.ok(row.chat.jumped, row.name + ": jumping to the last turn did not bring it into view");
      assert.ok(row.chat.height > -3000 && row.chat.height < 9000, row.name + ": the transcript height moved " + row.chat.height + "px, the scene is not stable");
      assert.ok(Math.abs(row.chat.grew) < 900, row.name + ": the drag alone grew the transcript " + row.chat.grew + "px, so turns off screen are being laid out");
    }
  }

  // What the reader leans on still works with far turns out of layout.
  const on = rows.find(row => row.behaviour);
  assert.ok(on, "the behaviour run did not report");
  // find in chat reaches a turn that was never painted, and marks it
  assert.equal(on.kept.findOpens, true, "Ctrl+F did not open find");
  assert.equal(on.kept.far, true, "the match find was aimed at was not far from the end, so the check proves nothing");
  assert.ok(on.kept.matches >= 1, "find matched " + on.kept.matches + " ranges");
  assert.match(on.kept.marked, /resize/, "the current match is not the text find was given");
  assert.equal(on.kept.reached, true, "find did not bring the off screen turn into view");
  assert.equal(on.kept.nextLands, true, "pressing next twice in a row ended on an older match");
  assert.equal(on.kept.noStale, true, "a centring queued for an older match moved the page after a newer one was asked");
  assert.equal(on.kept.findCloses, true, "find did not close");
  // it lands on the last line and stays there while a picture, a code block and a streaming reply settle
  assert.ok(on.kept.land <= 4, "opening the chat left it " + on.kept.land + "px off the last line");
  assert.ok(on.kept.afterPicture <= 4, "a late picture pushed the end " + on.kept.afterPicture + "px away");
  assert.ok(on.kept.afterCode <= 4, "a growing code block pushed the end " + on.kept.afterCode + "px away");
  assert.ok(on.kept.streamGap <= 60, "a streaming reply left the end " + on.kept.streamGap + "px out of view");
  assert.equal(on.kept.grew, true, "the streamed turn never reached the transcript");
  assert.equal(on.kept.jumpButton, true, "the jump to latest is missing once the reader scrolls up (fade " + on.kept.fade + ", placed " + on.kept.placed + ")");
  assert.ok(on.kept.jumpEnd <= 4, "jump to latest stopped " + on.kept.jumpEnd + "px short of the end");
  // a selection over a diff file edge carries both sides
  assert.ok(on.kept.span > 200, "a selection across two diff files carried " + on.kept.span + " characters");
  assert.equal(on.kept.both, true, "the selection lost one side of the file edge (first " + on.kept.bothFrom + ", second " + on.kept.bothTo + ")");
  // scrolling up by hand through the whole transcript must not throw the reader around
  let down = 0, aside = 0, stall = 0, last = null;
  for (const [top, index, anchor] of on.rolls) {
    if (last && index > last[1]) down++;
    // inside one turn a notch moves the anchor by about the notch; much more than that is the box changing size
    if (last && index === last[1] && Math.abs(anchor - last[2]) > 190) aside++;
    if (last && top >= last[0]) stall++;
    last = [top, index, anchor];
  }
  assert.ok(on.rolls.length >= 100, "only " + on.rolls.length + " wheel steps were sampled");
  assert.ok(on.rolls.at(-1)[1] < on.rolls[0][1] - 20, "150 wheel steps up moved the reader from turn " + on.rolls[0][1] + " to " + on.rolls.at(-1)[1]);
  assert.equal(down, 0, "the view fell back down " + down + " times while scrolling up");
  assert.ok(aside <= 3, "the view jumped " + aside + " times in " + on.rolls.length + " wheel steps");
  assert.ok(stall <= 15, "the wheel did not scroll on " + stall + " of " + on.rolls.length + " steps");
  // the same pixels, with the rule off and on: nothing may be cut beyond what two pictures of one state differ by
  for (const one of on.paint) {
    if (["focus", "user", "diff-focus"].includes(one.kind)) {
      // text around a button antialiases differently between the two states, so only the ring is compared
      const name = (one.dark ? "dark " : "light ") + one.kind;
      assert.ok(one.ring[0] > 50, name + ": no focus ring was photographed");
      assert.ok(one.ring[1] >= one.ring[0] - 2, name + ": the focus ring lost " + (one.ring[0] - one.ring[1]) + " of " + one.ring[0] + " pixels to the clip");
      continue;
    }
    assert.ok(one.onShown !== false, (one.dark ? "dark" : "light") + " " + one.kind + " is kept out of layout while it sits in the view");
    assert.ok(one.cut <= one.noise, (one.dark ? "dark" : "light") + " " + one.kind + " changes " + one.cut
      + " pixels of " + one.area + " with the rule on, where two pictures of the same state change " + one.noise
      + " (" + one.apart + " differ at all) - set RESIZE_SHOTS to keep the pictures, then see " + (one.dark ? "dark-" : "light-") + one.kind + "-rule-on.png");
    // a mark, a ring or a header that stops being drawn shows up as missing ink, wherever it sits
    assert.ok(Math.abs(one.inkA - one.inkB) <= Math.max(8, Math.max(one.inkA, one.inkB) * 0.02), (one.dark ? "dark" : "light") + " " + one.kind
      + " draws " + one.inkB + " ink pixels without the rule and " + one.inkA + " with it");
  }
});
