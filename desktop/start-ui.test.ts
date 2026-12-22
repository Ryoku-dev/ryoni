// First-run screens: what a new owner reads before they have sent anything.
import { strict as assert } from "node:assert";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NewChatArt } from "./src/components/chat/new-chat";

test("a first new chat explains Ryoni on every desktop, and the empty-chat heading stays plain", () => {
  const first = renderToStaticMarkup(createElement(NewChatArt, { draft: () => {} }));
  assert.match(first, /Welcome to Ryoni/u);
  assert.match(first, /Free models are on[^<]*no key/iu, "says free models need no key");
  assert.match(first, /Full access/u, "says what Full access means");
  assert.match(first, /What look is my desktop using\?/u, "keeps the example prompts");
  assert.match(renderToStaticMarkup(createElement(NewChatArt, {})), /What are we working on\?/u);
  const chats = readFileSync("src/components/chat/chats.tsx", "utf8");
  assert.doesNotMatch(chats, /desktopWelcome/u, "the welcome is not limited to the Ryoku desktop");
});
