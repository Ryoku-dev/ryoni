// Run with node --test settings-layout-ui.test.mjs in an isolated virtual display.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runFixture } from "./electron-fixture.mjs";

const fixture = `
  import { createRoot } from "react-dom/client";
  import { AppSettings } from "./src/components/app-settings";
  import { TooltipProvider } from "./src/ui/tooltip";
  import "./src/styles.css";
  const call = async () => new Promise(() => {});
  createRoot(document.getElementById("root")).render(<TooltipProvider delay={0}>
    <AppSettings workspace={{ preferences: { sharedModel: { harness: "ryoni", provider: "pool", model: "auto" } }, bots: [], theme: "dark", hiddenOmpProjects: [] }}
      call={call} close={() => {}} project="/tmp/ryoni-notes" initialSection={decodeURIComponent(location.search.slice(1)) || undefined} />
  </TooltipProvider>);
`;

test("section headings start at one x on every page, and a search jump scrolls to the row it names", async t => {
  const result = await runFixture(t, { name: "settings-layout", fixture, script: `
    const heads = { general: ".settings-subtitle", voice: ".voice-settings-section h3", "browser-computer": ".browser-settings-heading",
      agents: ".harness-list-head h2", skills: ".omp-library-heading h2", connectors: ".workspace-connectors h3", about: ".ry-credits .settings-section-heading h2" };
    const left = {};
    for (const [id, selector] of Object.entries(heads)) {
      await win.loadFile(__dirname + "/index.html", { search: id });
      await wait(500);
      left[id] = await web.executeJavaScript("(() => { const page = document.querySelector('.settings-page-content').getBoundingClientRect().left;" +
        "const h = document.querySelector(" + JSON.stringify(selector) + "); return h && Math.round(h.getBoundingClientRect().left - page); })()");
    }
    await win.loadFile(__dirname + "/index.html", { search: "general" });
    await wait(400);
    await read(() => { document.querySelector('.settings-page-scroll').scrollTop = 0; document.querySelector('input[aria-label="Search settings"]').focus(); });
    web.insertText("keys folder");
    await wait(150);
    web.sendInputEvent({ type: "keyDown", keyCode: "Enter" });
    await wait(500);
    const jump = await read(() => {
      const row = document.querySelector('[data-setting="keys-folder"]');
      const pane = document.querySelector('.settings-page-scroll').getBoundingClientRect(), box = row?.getBoundingClientRect();
      return { pulsed: !!row?.classList.contains("settings-search-target-pulse"), visible: !!box && box.top >= pane.top && box.bottom <= pane.bottom,
        wrongRow: !!document.querySelector('[data-setting="privacy-keys"].settings-search-target-pulse') };
    });
    done({ left, jump });` });
  assert.deepEqual(Object.values(result.left).filter(value => value !== result.left.general), [], `every heading sits where General's does (${JSON.stringify(result.left)})`);
  assert.deepEqual(result.jump, { pulsed: true, visible: true, wrongRow: false });
});

test("only the page title is 23px: a section heading on Models or About uses the 14px subtitle", async t => {
  const result = await runFixture(t, { name: "settings-heading-scale", fixture, script: `
    const sizes = {};
    for (const id of ["about", "models"]) {
      await win.loadFile(__dirname + "/index.html", { search: id });
      await wait(500);
      sizes[id] = await read(() => {
        // The pool page loads from the engine, so a probe stands in for its "Paid" heading.
        const probe = document.createElement("div"); probe.className = "settings-section-heading"; probe.innerHTML = "<h2>Probe</h2>";
        document.querySelector(".settings-page-content").append(probe);
        const px = el => el && getComputedStyle(el).fontSize;
        return { title: px(document.querySelector(".settings-page-content > .settings-section-heading h1")),
          section: [...document.querySelectorAll(".settings-section-heading h2")].map(px) };
      });
    }
    done(sizes);` });
  for (const [id, { title, section }] of Object.entries(result)) {
    assert.equal(title, "23px", id + " page title");
    assert.ok(section.length && section.every(size => size === "14px"), id + " section headings: " + section);
  }
});

test("a 760px window lists the pages in one labelled select, not as unnamed icons", async t => {
  const result = await runFixture(t, { name: "settings-narrow", width: 760, fixture, script: `
    await wait(500);
    const before = await read(() => {
      const select = document.querySelector('[aria-label="Settings page"]');
      const tabs = [...document.querySelectorAll('.settings-navigation [role=tab]')];
      return { select: select?.textContent, selectShown: !!select?.getClientRects().length, tabsShown: tabs.some(tab => tab.getClientRects().length) };
    });
    await read(() => document.querySelector('[aria-label="Settings page"]').click());
    await wait(300);
    await read(() => [...document.querySelectorAll('[role=option]')].find(option => option.textContent.includes("About")).click());
    await wait(400);
    const after = await read(() => ({ page: document.querySelector('.settings-page-content h1')?.textContent, select: document.querySelector('[aria-label="Settings page"]').textContent }));
    done({ before, after });` });
  assert.deepEqual(result.before, { select: "General", selectShown: true, tabsShown: false });
  assert.deepEqual(result.after, { page: "About", select: "About" });
});

test("each page title is the name its navigation entry carries", async t => {
  const result = await runFixture(t, { name: "settings-titles", fixture, script: `
    const pages = {};
    for (const id of ["chat", "models", "usage", "memory", "secrets", "code-search"]) {
      await win.loadFile(__dirname + "/index.html", { search: id });
      await wait(400);
      pages[id] = await read(() => [document.querySelector('.settings-page-content h1')?.textContent, document.querySelector('[role=tab][data-state=active]')?.getAttribute('aria-label')]);
    }
    done(pages);` });
  for (const [id, [title, nav]] of Object.entries(result)) assert.equal(title, nav, id);
});
