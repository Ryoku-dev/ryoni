// A lone "~" is a tilde in prose ("~30 h", "~EUR180"), never strikethrough.
import { strict as assert } from "node:assert";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { OmpAnswerBody, OmpSavedResponse } from "./src/components/chat/transcript";
import { ShownContext } from "./src/components/shown-media";

const html = (text: string) => renderToStaticMarkup(createElement(OmpAnswerBody, { text }));

test("single tildes in an answer do not strike text through", () => {
  for (const text of ["About ~30 h of battery (~EUR180).", "Lasts ~30 h~ on a charge."]) {
    const out = html(text);
    assert.doesNotMatch(out, /<del>/u, text);
  }
  assert.match(html("Lasts ~30 h~ on a charge."), /~30 h~/u);
});

test("formulas are set as math, and prices stay prices", () => {
  // Without a window the typesetter never loads, so each formula shows as the source it would set.
  const formulas = (text: string) => [...html(text).matchAll(/<code class="omp-formula-source">([^<]*)<\/code>/gu)].map(match => match[1].trim());
  assert.deepEqual(formulas("Energy is $E = mc^2$ and \\(a^2 + b^2\\) too."), ["E = mc^2", "a^2 + b^2"]);
  assert.deepEqual(formulas("Solve for $x$, then $x+y$."), ["x", "x+y"]);
  assert.deepEqual(formulas("\\[\n\\frac{1}{2}\n\\]"), ["\\frac{1}{2}"]);
  assert.deepEqual(formulas("The area:\n\n$$ \\pi r^2 $$\n\nand so on."), ["\\pi r^2"]);
  for (const text of ["It costs $5 and $10.", "From $399, down from $499.", "Between $5-$10 a month.", "Set $HOME and $PATH first.",
    "`$x$` in code", "~~~sh\necho $x$ \\(y\\)\n~~~"]) assert.deepEqual(formulas(text), [], text);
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

test("the name of a file made in this turn opens it, bare or bold", () => {
  const reply = (text: string, name = "write", file = "plans/week menu.md") => renderToStaticMarkup(createElement(ShownContext.Provider,
    { value: { call: async () => undefined, project: { cwd: "/work/app", open() {} } } }, createElement(OmpSavedResponse, { chatId: "c", message: { id: "m", role: "bot", text, at: 1,
      activity: [{ id: "w", name, kind: "tool", state: "complete", resultFile: file }], sequence: [{ kind: "activity", id: "w" }, { kind: "text", text }] } })));
  const opens = /<button[^>]*title="Open plans\/week menu\.md"[^>]*>(?:<svg.*?<\/svg>)?week menu\.md<\/button>/u;
  for (const text of ["Saved as week menu.md.", "I made **week menu.md** for you.", "- week menu.md: the plan"]) assert.match(reply(text), opens, text);
  assert.match(reply("Saved as menu.html", "write", "/work/app/menu.html"), /title="Open menu\.html"/u);
  for (const text of ["See my week menu.md.bak", "`npm run week`", "[week menu.md](https://example.com/a)"]) assert.doesNotMatch(reply(text), opens, text);
  assert.doesNotMatch(reply("Read week menu.md.", "read"), opens, "a file it only read stays plain");
  assert.doesNotMatch(reply("Saved as notes.md.", "write", "/etc/notes.md"), /title="Open/u, "nor one outside the folder");
});

test("a right-to-left list keeps its marks on the right", () => {
  assert.match(html("- مرحبا\n- أهلا"), /<ul dir="auto"/u);
  assert.match(html("3. مرحبا"), /<ol dir="auto" start="3"/u);
});
