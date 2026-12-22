// A finished turn opens to its steps, not to a second summary of the same steps.
import { strict as assert } from "node:assert";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ShownContext } from "./src/components/shown-media";
import { OmpActivityGroup, OmpLiveResponse, OutsideFold, WorkedFor } from "./src/components/chat/transcript";
import type { OmpActivity } from "./src/chat/transcript-api";

const tool = (id: string, name: string, summary: string) => ({ id, name, kind: "tool", state: "complete", summary }) as OmpActivity;
const steps = [tool("a", "read", "Menu.tsx"), tool("b", "read", "Tab.tsx"), tool("c", "bash", "npm test")];
const summaries = (html: string) => html.match(/<summary/gu)?.length ?? 0;

test("an opened Worked for fold has one summary line, not a second one over the same steps", () => {
  const html = renderToStaticMarkup(createElement(WorkedFor, { ms: 6000, items: steps }, createElement(OmpActivityGroup, { items: steps })));
  assert.equal(summaries(html), 1);
  assert.match(html, /Worked for 6s/u);
  assert.match(html, /Menu\.tsx/u, "the steps are still listed");
});

test("outside a fold, a run of steps still folds behind its own summary", () => {
  assert.equal(summaries(renderToStaticMarkup(createElement(OmpActivityGroup, { items: steps }))), 1);
});

test("a provider line shows once per turn: steps inside the fold leave it out, the answer keeps it", () => {
  const line = createElement(OutsideFold, null, createElement("span", { className: "reply-model" }, "Kilo Gateway"));
  const inside = renderToStaticMarkup(createElement(WorkedFor, { ms: 6000, items: steps }, [1, 2, 3, 4, 5].map(key => createElement("div", { key }, line))));
  assert.equal(inside.match(/reply-model/gu)?.length ?? 0, 0);
  assert.equal(renderToStaticMarkup(line).match(/reply-model/gu)?.length, 1);
});

test("thinking inside a denied group is folded under a Reasoning row, not shown as plain text", () => {
  const output = { busy: true, streamParts: [
    { id: "t", kind: "thinking" as const, text: "I should write the file myself" },
    { id: "d", kind: "activity" as const, activity: { ...tool("d", "write", "notes.md"), denied: true as const } },
    { id: "x", kind: "text" as const, text: "Understood." },
  ] };
  const html = renderToStaticMarkup(createElement(OmpLiveResponse, { output: output as never, chatId: "c" }));
  assert.match(html, /<details[^>]*omp-live-reasoning/u);
  assert.match(html, /Reasoning/u);
  assert.match(html, /Did not write a file/u);
});

test("a running step waits quietly while an approval is open", () => {
  const running = { ...tool("r", "bash", "ls"), state: "running" as const };
  const html = (approval: boolean) => renderToStaticMarkup(createElement(ShownContext, { value: { call: (() => undefined) as never, approval } },
    createElement(OmpActivityGroup, { items: [running] })));
  assert.match(html(true), /Waiting to run/u);
  assert.doesNotMatch(html(true), /Running/u);
  assert.match(html(false), /Running/u);
});
