// The one quiet line a bot gets when it moves to Ryoni: shown once, gone when dismissed, never a dialog.
import "./sidebar-dom-stub";
import { strict as assert } from "node:assert";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BotMovedNotice, dismissedMove } from "./src/components/bot-moved-notice";
import { newBot, type Bot } from "./src/model";

const moved: Bot = { ...newBot(), movedFrom: { harness: "omp", provider: "openai", model: "gpt-x", at: 1 } };
const show = (bot: Bot) => renderToStaticMarkup(createElement(BotMovedNotice, { bot, dismiss() {} }));

test("a bot that moved says so once and names what stayed", () => {
  const html = show(moved);
  assert.match(html, /Now runs on Ryoni/u);
  assert.match(html, /chats, notes, schedule and access stayed/u);
  assert.match(html, /role="status"/u, "a line, not a dialog");
  assert.doesNotMatch(html, /role="dialog"|modal/u);
});

test("a bot that did not move, or whose notice was dismissed, says nothing", () => {
  assert.equal(show(newBot()), "");
  const dismissed = { ...moved, ...dismissedMove(moved) };
  assert.equal(dismissed.movedFrom?.dismissed, true);
  assert.equal(dismissed.movedFrom?.provider, "openai", "the old choice is kept after the notice goes");
  assert.equal(show(dismissed), "");
  assert.deepEqual(dismissedMove(newBot()), { movedFrom: undefined });
});
