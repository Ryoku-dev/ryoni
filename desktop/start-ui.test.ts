// First-run screens: what a new owner reads before they have sent anything.
import { strict as assert } from "node:assert";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { markWelcomed, NewChatArt, renameSavedChoices, welcomed } from "./src/components/chat/new-chat";
import { isRouter, offersEmberSignIn, pickerRows, staysForEffort } from "./src/components/chat/model-picker";
import type { HarnessStatus } from "./src/harness/harness-api";
import { poolReadiness } from "./src/components/model-pool";
import { AutoOffer, botStartModel } from "./src/components/model-fields";
import { BotHome, canPause } from "./src/components/bot-home";
import { starters } from "./src/components/new-bot-dialog";
import { newBot, type Task } from "./src/model";
import type { PoolMemberStatus } from "./src/harness/pool-api";
import type { OmpModelRow } from "./src/chat/chat-api";

test("a first new chat explains Ryoni on every desktop, and the empty-chat heading stays plain", () => {
  const first = renderToStaticMarkup(createElement(NewChatArt, { draft: () => {}, ryoku: true, pool: { ready: true, keyless: true }, access: "full" }));
  assert.match(first, /Welcome to Ryoni/u);
  assert.match(first, /Free models are on[^<]*no key/iu, "says free models need no key when a keyless one answers");
  assert.match(first, /Full access/u, "says what Full access means");
  assert.match(first, /What look is my desktop using\?/u, "keeps the Ryoku example prompts on Ryoku");
  assert.match(renderToStaticMarkup(createElement(NewChatArt, {})), /What are we working on\?/u);
  const chats = readFileSync("src/components/chat/chats.tsx", "utf8");
  assert.doesNotMatch(chats, /desktopWelcome/u, "the welcome is not limited to the Ryoku desktop");
});

test("the welcome claims only what is true: the pool's state, the chat's access, and examples for this device", () => {
  const html = (props: object) => renderToStaticMarkup(createElement(NewChatArt, { draft: () => {}, ...props }));
  assert.doesNotMatch(html({ access: "full" }), /Free models/u, "no pool answer, no free-model claim");
  assert.doesNotMatch(html({ pool: { ready: false } }), /Free models/u, "a pool with no free model answering makes no claim");
  assert.doesNotMatch(html({ pool: { ready: true, keyless: false } }), /no key/iu, "a free model that needs a key makes no key promise");
  const ask = html({ access: "ask" });
  assert.doesNotMatch(ask, /Full access/u, "a chat on Ask does not read as Full access");
  assert.match(ask, /asks before/u);
  assert.match(html({}), /follows your Ryoni settings/u);
  const other = html({ ryoku: false });
  assert.doesNotMatch(other, /desktop using|keyboard shortcuts/u, "no Ryoku-only examples off Ryoku");
  assert.equal([...other.matchAll(/<li>/gu)].length, 3);
  for (const page of [other, html({ ryoku: true })]) assert.doesNotMatch(page, /project/iu, "projects belong to Code");
});

test("the welcome shows until the first message is sent, then never again", () => {
  const store = new Map<string, string>();
  Object.assign(globalThis, { localStorage: { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => store.set(key, value) } });
  assert.equal(welcomed(), false);
  markWelcomed();
  assert.equal(welcomed(), true);
  const chats = readFileSync("src/components/chat/chats.tsx", "utf8");
  assert.match(chats, /composing && firstChat && !chats\?\.length \?/u, "the chat view only passes the welcome while no message has gone out");
});

const row = (provider: string, id: string): OmpModelRow => ({ provider, id, name: id } as OmpModelRow);
const catalog = [...["paid", "free", "auto"].map(id => row("pool", id)), ...Array.from({ length: 40 }, (_, n) => row(n % 2 ? "groq" : "openai", `model-${n}`))];

test("the Ryoni picker opens on Auto, Free and Paid, and All models or a search shows the rest", () => {
  const first = pickerRows(catalog, "ryoni", "", "", false);
  assert.deepEqual(first.map(item => item.id), ["auto", "free", "paid"], "three rows, Auto first");
  assert.deepEqual(pickerRows([row("this-computer", "tiny:Q4"), row("this-computer", "ryoni-local"), ...catalog], "ryoni", "", "", false).map(item => item.id), ["auto", "free", "paid", "ryoni-local"], "Ryoni Local stands with them, the model behind it does not");
  assert.equal(pickerRows(catalog, "ryoni", "", "", true).length, 43, "All models lists everything");
  assert.equal(pickerRows(catalog, "ryoni", "model-7", "", false).length, 43, "a search is never narrowed");
  assert.equal(pickerRows(catalog, "ryoni", "", "groq", false).length, 43, "a provider filter is never narrowed");
  assert.equal(pickerRows(catalog, "omp", "", "", false).length, 43, "other harnesses keep their list");
  assert.equal(pickerRows(catalog.slice(3), "ryoni", "", "", false).length, 40, "no pool rows: show what exists");
  const picker = readFileSync("src/components/chat/model-picker.tsx", "utf8");
  assert.match(picker, /listed\[cursor\]/u, "Enter picks from the rows on screen");
  assert.match(picker, />All models</u);
});

const member = (id: string, tier: "free" | "paid", state: PoolMemberStatus["state"], keyless?: boolean) => ({ id, name: id, tier, state, keyless } as PoolMemberStatus);

test("Settings > Models says Ryoni needs nothing when a free member is live, and the real problem when none is", () => {
  const ready = poolReadiness([member("a", "free", "ready", true), member("b", "paid", "no-key")]);
  assert.equal(ready.ready, true);
  assert.equal(ready.text, "Ryoni is ready. Free models are on. No key needed.");
  assert.equal(poolReadiness([member("a", "free", "ready", false)]).text, "Ryoni is ready. Free models are on.", "no promise about keys it cannot keep");
  assert.equal(poolReadiness([member("a", "free", "cooling")]).ready, false);
  assert.match(poolReadiness([member("a", "free", "cooling")]).text, /resting/u);
  assert.match(poolReadiness([member("a", "free", "rejected")]).text, /refused its key/u);
  const none = poolReadiness([member("a", "free", "off"), member("b", "paid", "ready")]);
  assert.equal(none.ready, false, "a live paid member does not make the free line true");
  assert.match(none.text, /No free model is answering/u);
});

test("a choice this window remembered for Ryoni Local gets the name that 0.5.25 refuses", () => {
  const kept = new Map([["ryoni.chat-choice", { harness: "ryoni", model: row("pool", "local"), effort: "low" }], ["ryoni.code-choice./work", { harness: "ryoni", model: row("pool", "auto") }], ["ryoni.chat-choice.server", { harness: "ryoni" }]]
    .map(([key, value]) => [key, JSON.stringify(value)] as [string, string]));
  kept.set("ryoni.code-choice.broken", "{");
  const store = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); } };
  const before = globalThis.localStorage;
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: new Proxy(store, { ownKeys: () => [...kept.keys()], getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) }) });
  try { renameSavedChoices(); } finally { Object.defineProperty(globalThis, "localStorage", { configurable: true, value: before }); }
  const read = (key: string) => JSON.parse(kept.get(key)!);
  assert.deepEqual([read("ryoni.chat-choice").model.provider, read("ryoni.chat-choice").model.id, read("ryoni.chat-choice").effort], ["this-computer", "ryoni-local", "low"]);
  assert.deepEqual([read("ryoni.code-choice./work").model.id, read("ryoni.chat-choice.server"), kept.get("ryoni.code-choice.broken")], ["auto", { harness: "ryoni" }, "{"]);
});

test("a new bot follows the chat default, and the Auto button sits in its own sentence", () => {
  assert.deepEqual(botStartModel({ provider: "auto", model: "" }), { harness: "ryoni", provider: "pool", model: "auto" });
  assert.equal(botStartModel({ harness: "ryoni", provider: "pool", model: "default" }), undefined, "a real shared default is still inherited");
  const setup = { providers() {}, models() {} };
  const offer = renderToStaticMarkup(createElement(AutoOffer, { auto: true, choose() {}, setup }));
  assert.match(offer, /<span[^>]*role="status"[^>]*>.*Use Ryoni Auto.*<\/span>/u, "the button is inside the status sentence");
  assert.doesNotMatch(offer, /Choose model/u, "no Choose model when Auto is there");
  assert.match(renderToStaticMarkup(createElement(AutoOffer, { auto: false, choose() {}, setup })), /Choose model/u);
});

test("the first bot and chat screens use plain words and hide what does not apply yet", () => {
  const bot = { ...newBot(), id: "b1", name: "Mei", purpose: "Lists" };
  const props = { bot, inherited: { provider: "auto", model: "" }, call: async () => undefined, threads: [], openThread() {}, openChats() {}, tasks: [], routines: [], runs: [],
    timerPending: false, changeTimer() {}, addAutomation() {}, configure() {}, workspaceConnectors() {}, openFolder() {}, openFile() {}, openTask() {}, openRoutine() {},
    openRun() {}, togglePause() {} };
  const home = (view: string) => renderToStaticMarkup(createElement(BotHome, { ...props, view } as never));
  assert.match(home("bots"), /Give it a task/u);
  assert.doesNotMatch(home("bots"), /Open chat/u);
  assert.match(home("chats"), /Remember something/u);
  assert.doesNotMatch(home("bots"), />\s*Pause|Pause</u, "a bot that has not run has no Pause");
  assert.equal(canPause(bot, [], []), false);
  assert.equal(canPause({ ...bot, paused: true }, [], []), true, "a paused bot keeps its Resume");
  assert.equal(canPause(bot, [{ botId: "b1", running: { at: 1, threadId: "t" } } as Task], []), true, "a running bot can be paused");
  assert.ok(starters.some(role => role.jobTitle === "Everyday helper"), "a role card that is not about code");
  const dialog = readFileSync("src/components/new-bot-dialog.tsx", "utf8"), goal = readFileSync("src/components/goal-form.tsx", "utf8");
  assert.doesNotMatch(dialog, /pull requests/u, "no developer example in the first prompt");
  assert.doesNotMatch(goal, /project switcher/u);
  const chats = readFileSync("src/components/chat/chats.tsx", "utf8");
  assert.match(chats, /No project/u);
  assert.doesNotMatch(chats, /<span>Local<\/span>|"Local"|aria-label=\{`Local/u, "the header says No project, not Local, and no path");
});

test("the Ryoni picker offers Ember to people without it, never where the server said the country is not served", () => {
  const ryoni = (more: Partial<HarnessStatus>) => ({ id: "ryoni", installed: true, enabled: true, checkedAt: 0, models: [], connections: ["pool"], ...more } as HarnessStatus);
  assert.equal(offersEmberSignIn(ryoni({}), "", ""), true, "no Ember: one sign-in row");
  assert.equal(offersEmberSignIn(ryoni({ connections: ["pool", "ember"] }), "", ""), false, "Ember on keeps today's rows");
  assert.equal(offersEmberSignIn(ryoni({ emberNote: "Ember isn't available in your country yet." }), "", ""), false, "not served here");
  assert.equal(offersEmberSignIn(ryoni({}), "gpt", ""), false, "a search lists models only");
  assert.equal(offersEmberSignIn(ryoni({}), "", "groq"), false, "a provider filter lists models only");
  assert.equal(offersEmberSignIn({ ...ryoni({}), id: "omp" }, "", ""), false, "other harnesses have no Ember");
  assert.equal(offersEmberSignIn(undefined, "", ""), false, "nothing known yet, nothing offered");
});

test("picking Auto, Free or Paid closes the menu, and only a model with efforts keeps it open", () => {
  const row = (provider: string, id: string, thinking?: string[]) => ({ provider, id, name: id, thinking }) as OmpModelRow;
  for (const id of ["auto", "free", "paid"]) assert.equal(staysForEffort(row("pool", id, ["low", "high"])), false, `${id} chooses its own effort`);
  assert.equal(staysForEffort(row("anthropic", "sonnet", ["low", "high"])), true);
  assert.equal(staysForEffort(row("anthropic", "haiku", ["off"])), false, "no effort to set, so nothing to wait for");
  assert.equal(staysForEffort(row("anthropic", "plain")), false);
  for (const [provider, id] of [["this-computer", "ryoni-local"], ["pool", "local"]]) assert.equal(staysForEffort(row(provider, id, ["low", "high"])), true, "Ryoni Local is one model, so its effort can be set");
  assert.equal(isRouter(row("pool", "auto")) && !isRouter(row("anthropic", "auto")), true);
  const picker = readFileSync("src/components/chat/model-picker.tsx", "utf8");
  assert.match(picker, /!effortAvailable && !isRouter\(model\)/u, "a router never says its effort is fixed");
});
