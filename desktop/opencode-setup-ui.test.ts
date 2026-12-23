// OpenCode's account list: no empty search box, and free models are always mentioned.
import "./sidebar-dom-stub";
import { strict as assert } from "node:assert";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { OpenCodeProviders } from "./src/harness/harness-setup";

const render = (providers: { id: string; name: string; saved: boolean; connected: boolean; browser: [] }[]) =>
  renderToStaticMarkup(createElement(OpenCodeProviders, { setup: { providers }, waiting: false, busy: false, begin: async () => {}, signOut: async () => {} }));

test("with no providers there is no search, and free models need no sign-in", () => {
  const html = render([]);
  assert.doesNotMatch(html, /Search 0 providers|<input/u);
  assert.match(html, /free models need none/u);
});

test("with providers the search shows and counts them", () => {
  const html = render([{ id: "acme", name: "Acme", saved: false, connected: false, browser: [] }]);
  assert.match(html, /Search 1 providers/u);
  assert.match(html, /free models need none/u);
});
