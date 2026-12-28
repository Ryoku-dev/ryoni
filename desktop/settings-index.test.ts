// Run with npm run test:settings. Node only: this pins the index the search box promises from.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { emberLine, hidesColorMode, searchPages, settingsPages, type SettingsMachine } from "./src/lib/settings-pages";

const machine = (over: Partial<SettingsMachine> = {}): SettingsMachine => ({ follow: true, shell: true, desktop: true, ryoport: "1.0", ...over });
const pages = (over: Partial<SettingsMachine> = {}) => settingsPages(machine(over));
const hit = (query: string, over: Partial<SettingsMachine> = {}) => searchPages(pages(over), query).matches;
const row = (query: string, over: Partial<SettingsMachine> = {}) => hit(query, over).find(item => item.row);

test("search names the colour rows General actually shows", () => {
  assert.equal(hidesColorMode(machine()), true, "the desktop's colours bring its light or dark");
  assert.equal(hidesColorMode({ follow: false, shell: true, desktop: true }), false);
  assert.equal(hidesColorMode({ follow: true, shell: false, desktop: true }), false, "no shell, so the picker is General's own");
  assert.equal(row("color")?.row, "ryoku-colors");
  assert.equal(row("dark mode")?.row, "ryoku-colors", "no mode to pick, so the search lands on the row that decides it");
  assert.equal(row("accent", { follow: false })?.row, "ryoku-colors", "the way back to Ryoku's colours");
  assert.equal(row("color", { shell: false })?.row, "color-mode", "without Ryoku the only colour row is the mode");
  assert.equal(row("dark mode", { follow: false })?.label, "Color mode", "with the picker on screen the search says Color mode");
  assert.equal(row("dark mode", { follow: true, shell: false })?.label, "Color mode");
});

test("search finds the words a newcomer uses", () => {
  assert.deepEqual(row("notify"), { id: "general", row: "chat-alerts", label: "Chat alerts" }, "notify is the Notifications section");
  assert.deepEqual(row("archive"), { id: "chat", row: "settle-chats", label: "Settle inactive chats" }, "archive is Settle");
  assert.ok(hit("voice").some(item => item.id === "voice" && !item.row), "a page still answers its own name");
});

test("search lands on the row it names and ranks the page that owns the word first", () => {
  assert.deepEqual(row("keys folder"), { id: "general", row: "keys-folder", label: "Keys folder" }, "its own row, not the model keys row beside it");
  assert.equal(searchPages(pages(), "spend").groups[0].id, "usage", "Spend is a row on Usage, so Usage leads the Models page that only mentions it");
  assert.ok(hit("shortcut").length, "a shortcut finds the page that sets it");
});

test("Memory answers for what Ryoni learned, and every row it promises is on the page", () => {
  assert.deepEqual(row("self learning"), { id: "memory", row: "learn-chats", label: "Learn from chats" });
  assert.equal(row("work journal")?.row, "project-notes");
  assert.equal(row("about me")?.row, "about-you");
  assert.ok(hit("shared notes").some(item => item.id === "memory" && !item.row), "the page's old name still finds it");
  const source = readFileSync("src/components/memory-settings.tsx", "utf8");
  for (const [key] of pages().find(page => page.id === "memory")!.rows!) assert.match(source, new RegExp(`data-setting="${key}"`));
});

test("a nav heading never repeats the item under it", () => {
  for (const page of pages()) {
    const first = pages().find(other => other.group === page.group);
    if (first === page) assert.notEqual(page.label, page.group, `the ${page.group} group opens with an item called ${page.label}`);
  }
  const ryoku = pages().find(page => page.id === "ryoku");
  assert.deepEqual([ryoku?.label, ryoku?.heading, ryoku?.group], ["Desktop", "Ryoku desktop", "Ryoku"]);
  assert.equal(pages({ shell: false }).some(page => page.id === "ryoku"), false, "no shell, no Ryoku page");
});

test("a row with no app behind it is not offered", () => {
  assert.deepEqual(row("ryoport"), { id: "ryoku", row: "ryoport", label: "Ryoport integration" });
  assert.equal(row("ryoport", { ryoport: undefined }), undefined, "no Ryoport on the machine, nothing to search for");
});

test("the Ryoku page says what Ember is off or on for", () => {
  assert.deepEqual(emberLine("off"), { about: "Off. Turn it on and Ryoni answers with your Ryoku Account, so there is no API key to paste.", action: "Turn it on in Models" });
  assert.equal(emberLine("on").action, "Models and providers");
  assert.match(emberLine("on").about, /Ryoni and Ryoku only/);
  assert.match(emberLine("unknown").about, /could not read/);
  for (const state of ["on", "off", "unknown"] as const) {
    assert.doesNotMatch(emberLine(state).about, /Not connected to Ryoni/, "never says Ryoni is not connected from inside Ryoni");
  }
});

test("Models shows Ember on its own, says where it works, and can turn it off", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { EmberRow } = await import("./src/components/model-pool");
  const html = (on: boolean) => renderToStaticMarkup(createElement(EmberRow, { on, busy: false, change: async () => true }));
  for (const on of [true, false]) assert.match(html(on), /works in Ryoni and Ryoku only/);
  assert.match(html(false), /Use my Ryoku Account/);
  assert.match(html(true), /not part of Ryoni Auto, Free or Paid/);
  assert.match(html(true), /New chats open on Ryoku Ember/);
  assert.match(renderToStaticMarkup(createElement(EmberRow, { on: true, problem: "This account is on hold.", busy: false, change: async () => true })), /This account is on hold/);
  assert.match(html(true), /Turn off/);
});

test("Doctor's last check reads as an age, then as a date, never as 'Dec 11 ago'", async () => {
  const { doctorSaved } = await import("./src/integrations/ryoku/doctor-bot");
  const now = Date.now(), hour = 3_600_000;
  assert.equal(doctorSaved({ at: now - 2 * hour, checks: 3, open: 2 }), "Last check: 2 of 3 need you, 2h ago.");
  const old = doctorSaved({ at: now - 10 * 24 * hour, checks: 20, open: 0 });
  assert.match(old, /^Last check: all 20 pass, on \S+ \S+\.$/);
  assert.doesNotMatch(old, /ago/);
  assert.equal(doctorSaved({ at: Number.NaN, checks: 3, open: 0 }), "Last check: all 3 pass.", "a bad time says no time, and does not throw");
});

test("search knows the words people use for money, time and web search", () => {
  for (const word of ["cost", "money", "price", "spend"]) {
    assert.ok(hit(word).some(item => item.id === "models" && !item.row), `${word} reaches Models`);
    assert.ok(hit(word).some(item => item.row === "ryoni-auto"), `${word} reaches the Ryoni Auto row, where free and paid are explained`);
  }
  for (const word of ["time", "timezone", "time zone"]) {
    assert.equal(row(word)?.row, "time-zone", `${word} reaches the time zone row`);
  }
  assert.ok(hit("search").some(item => item.row === "privacy-network"), "search reaches the web search row");
  assert.ok(hit("web search").some(item => item.row === "privacy-network"), "so does web search");
});

test("the shared bot model tells an untouched default from a choice of Ryoni Auto", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { ModelFields } = await import("./src/components/model-fields");
  const { ryoniAuto, ryoniDefault } = await import("./src/model");
  const html = (value: typeof ryoniAuto) => renderToStaticMarkup(createElement(ModelFields, { value, change() {}, call: async () => undefined }));
  assert.match(html(ryoniDefault), /Ryoni default.*Bots use Ryoku Ember while your plan includes it, and Ryoni Auto otherwise/s);
  assert.match(html(ryoniAuto), /Set in Ryoni/);
  assert.doesNotMatch(html(ryoniAuto), /Bots use Ryoku Ember/);
});

test("search finds the buttons and headings its pages show", () => {
  const shown = { "chat browser": "browser-computer", passphrase: "secrets", "add ssh": "remote-machines", "check for updates": "about", "discover skills": "skills",
    "import manifest": "connectors", "add agent": "agents" };
  for (const [words, page] of Object.entries(shown)) assert.ok(hit(words).some(item => item.id === page), words);
});

test("search finds Usage, and a word like approve finds the row about approval", () => {
  assert.ok(hit("usage").some(item => item.id === "usage" && !item.row), "a Usage page");
  assert.equal(row("allowance")?.row, "usage-allowance");
  assert.equal(row("approve")?.row, "privacy-access", "approve finds the approval row");
  assert.ok(hit("displays").some(item => item.id === "browser-computer"), "displays finds the screen page");
  assert.ok(hit("ember").length > 0);
  for (const words of ["pictures of your screen", "who gets your screen"]) assert.equal(row(words)?.row, "vision-recipients", words);
});

test("the Usage page shows plan left and spend", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { UsageSummary } = await import("./src/components/usage-settings");
  const totals = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, tokens: 2400, cost: 1.5, calls: 12 };
  const html = renderToStaticMarkup(createElement(UsageSummary, { overview: { days: 30, conversations: 3, totals, daily: [], providers: [{ provider: "ember", totals }] },
    allowances: [{ provider: "ember", label: "Ember plan", usedPercent: 40 }] }));
  assert.match(html, /Ember plan/u);
  assert.match(html, /60(\.0)?%<\/strong> left/u);
  assert.match(html, /Last 30 days/u);
  assert.match(html, /Included/u);
});

test("access and free-pool hints name things the owner can find", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { ChatAccessMenu } = await import("./src/components/chat-access-menu");
  const { poolMissing } = await import("./src/components/model-pool");
  const menu = renderToStaticMarkup(createElement(ChatAccessMenu, { change: () => {} }));
  assert.match(menu, /Access: Default access, follows your Ryoni settings/);
  assert.doesNotMatch(menu, /harness/);
  assert.equal(poolMissing.free, "Turn on a free provider below. Some need no key.", "a keyless free provider needs no key");
  assert.doesNotMatch(poolMissing.auto, /and a paid provider/, "Ryoni Auto works on free providers alone");
});

test("OMP's page is there while OMP is, and gone once it is missing or turned off", () => {
  assert.ok(pages().some(page => page.id === "omp"), "not yet known counts as there");
  assert.ok(pages({ omp: true }).some(page => page.id === "omp"));
  assert.ok(!pages({ omp: false }).some(page => page.id === "omp"));
  assert.ok(!hit("omp accounts", { omp: false }).some(item => item.id === "omp"), "search does not name a page that is not there");
});
