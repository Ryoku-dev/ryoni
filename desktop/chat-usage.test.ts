// The cost chip in the chat header is a button that opens its detail, not a hover-only tooltip.
import { strict as assert } from "node:assert";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatUsageBadge } from "./src/components/chat-usage";

const usage = { totals: { cost: 0, tokens: 10, input: 6, output: 4, cacheRead: 0, cacheWrite: 0 }, contextTokens: 10 };

test("the cost chip opens its detail on click and Enter", () => {
  const html = renderToStaticMarkup(createElement(ChatUsageBadge, { usage: usage as never }));
  assert.match(html, /<button[^>]*aria-haspopup="dialog"[^>]*>/, "a popover trigger answers click, Enter and Space");
  assert.doesNotMatch(html, /data-base-ui-tooltip-trigger/, "not a hover tooltip");
  assert.doesNotMatch(html, /\$0\.00/, "a free chat shows no $0.00");
  const paid = renderToStaticMarkup(createElement(ChatUsageBadge, { usage: { ...usage, totals: { ...usage.totals, cost: .5 } } as never }));
  assert.match(paid, /\$0\.50/);
});
