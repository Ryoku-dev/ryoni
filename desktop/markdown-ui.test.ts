// A lone "~" is a tilde in prose ("~30 h", "~EUR180"), never strikethrough.
import { strict as assert } from "node:assert";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { OmpAnswerBody } from "./src/components/chat/transcript";
import { ShownContext } from "./src/components/shown-media";

const html = (text: string) => renderToStaticMarkup(createElement(OmpAnswerBody, { text }));

test("single tildes in an answer do not strike text through", () => {
  for (const text of ["About ~30 h of battery (~EUR180).", "Lasts ~30 h~ on a charge."]) {
    const out = html(text);
    assert.doesNotMatch(out, /<del>/u, text);
  }
  assert.match(html("Lasts ~30 h~ on a charge."), /~30 h~/u);
});

test("double tildes still strike text through", () => {
  assert.match(html("This is ~~gone~~ now."), /<del>gone<\/del>/u);
});

test("a file name in inline code opens in the project, other code stays plain", () => {
  const shown = (text: string) => renderToStaticMarkup(createElement(ShownContext.Provider,
    { value: { call: async () => undefined, project: { cwd: "/work/app", open() {} } } }, createElement(OmpAnswerBody, { text })));
  assert.match(shown("Edit `src/lib/notes.md` first."), /<button[^>]*omp-inline-source[^>]*><code>src\/lib\/notes\.md<\/code>/u);
  assert.match(shown("See `/work/app/README.md`."), /<button[^>]*title="Open README\.md"/u);
  for (const text of ["`npm run test`", "`v1.2`", "`/etc/hosts.conf`", "`e.g`"]) assert.doesNotMatch(shown(text), /<button/u, text);
});

test("a right-to-left list keeps its marks on the right", () => {
  assert.match(html("- مرحبا\n- أهلا"), /<ul dir="auto"/u);
  assert.match(html("3. مرحبا"), /<ol dir="auto" start="3"/u);
});
