import { toolPhrase } from "../lib/tool-phrase";
const actions = new Map(Object.entries({
  open: "Open this page in the chat browser?", new: "Open a new browser tab?",
  click: "Click in the current browser tab?", scroll: "Scroll the current page?",
  type: "Type into the focused field?", key: "Press a key in the current tab?",
  snapshot: "Read labels and text from the current page?", screenshot: "Send a screenshot of this tab to the model?",
  tabs: "Read the titles and addresses of open tabs?", select: "Switch browser tabs?",
  close: "Close this browser tab?", back: "Go back a page?", forward: "Go forward a page?", reload: "Reload this page?",
}));
const names = new Map(Object.entries({
  selector: "Selector", text: "Input", url: "Address", tabId: "Tab", x: "X", y: "Y", deltaX: "Horizontal scroll", deltaY: "Vertical scroll",
}));

type TextChange = { oldText?: string; newText: string };
// `touch` is what the action can reach, `undo` says how far it can be taken back. Both stay empty
// when nothing knows, rather than guessing at a risk the tool never stated.
type RequestSummary = { title: string; scope: string; fields: [string, string][]; changes?: TextChange[]; touch?: string; undo?: string };

const FILES = "the file at this path, and nothing else";
const UNDO_FILE = "Yes, from source control while the file is tracked.";
export const UNDO_COMMAND = "No. Ryoni cannot undo a command that already ran.";

function fileRequest(title: string, input: string): RequestSummary | undefined {
  const request = JSON.parse(input);
  if (!request || typeof request.path !== "string" || !request.path || Object.keys(request).length !== 2) return;
  const fields: [string, string][] = [["File", request.path]];
  if (title === "Allow tool: write") {
    if (typeof request.content !== "string") return;
    return { title: "Create or replace this file?", scope: "Allow all file writes in this chat", fields,
      touch: FILES, undo: UNDO_FILE, changes: [{ newText: request.content }] };
  }
  const { edits } = request;
  if (!Array.isArray(edits) || !edits.length ||
    !edits.every(edit => edit && typeof edit.oldText === "string" && typeof edit.newText === "string" && Object.keys(edit).length === 2)) return;
  return { title: edits.length === 1 ? "Apply this edit?" : `Apply these ${edits.length} edits?`,
    scope: "Allow all file edits in this chat", fields, touch: FILES, undo: UNDO_FILE, changes: edits };
}

/** Any other tool without a card of its own: its plain name and each plain parameter, never a JSON blob. */
function hostRequest(tool: string, input: string): RequestSummary | undefined {
  const params = JSON.parse(input);
  if (!params || typeof params !== "object" || Array.isArray(params)) return;
  const fields: [string, string][] = [["Tool", toolPhrase(tool)]];
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    const text = typeof value === "string" ? value : typeof value === "number" || typeof value === "boolean" ? String(value) : JSON.stringify(value);
    fields.push([key.replace(/([A-Z])/g, letter => " " + letter.toLowerCase()).replace(/^./, letter => letter.toUpperCase()), text.length > 240 ? text.slice(0, 240) + "…" : text]);
  }
  return { title: "Allow this action?", scope: "Allow this action in this chat", fields };
}

// Only translate complete requests with a known shape. Keep every parameter and the original request available.
export function toolRequest(title?: string, text?: string): RequestSummary | undefined {
  if (!text?.startsWith("Arguments: ")) return;
  const input = text.slice("Arguments: ".length);
  if (title === "Allow tool: bash" && input) {
    return { title: "Run this command?", scope: "Allow all shell commands in this chat", fields: [["Command", input]],
      touch: "a terminal on this computer, and everything it can reach", undo: UNDO_COMMAND };
  }
  try {
    if (title === "Allow tool: edit" || title === "Allow tool: write") return fileRequest(title, input);
    if (title?.startsWith("Allow tool: ") && title !== "Allow tool: ryoni_browser") return hostRequest(title.slice("Allow tool: ".length), input);
    if (title !== "Allow tool: ryoni_browser") return;
    const { action, ...params } = JSON.parse(input);
    const question = actions.get(action);
    if (!question) return;
    const fields: [string, string][] = [];
    for (const [key, value] of Object.entries(params)) {
      const name = names.get(key);
      if (!name || (typeof value !== "string" && typeof value !== "number")) return;
      fields.push([name, key === "text" ? JSON.stringify(value) : String(value)]);
    }
    const reads = action === "snapshot" || action === "screenshot" || action === "tabs";
    return { title: question, scope: "Allow all browser actions in this chat", fields,
      touch: reads ? "this browser tab, to read it" : "this browser tab, and the sites it can reach" };
  } catch { return; }
}

/** The two lines a person needs before they answer: what this reaches, and whether it comes back. */
export function ApprovalFacts({ touch, undo }: { touch?: string; undo?: string }) {
  if (!touch && !undo) return null;
  return <dl className="approval-facts">
    {touch && <div><dt>Can touch</dt><dd>{touch}</dd></div>}
    {undo && <div><dt>Undo</dt><dd>{undo}</dd></div>}
  </dl>;
}

export function ToolRequest({ request, raw }: { request: RequestSummary; raw: string }) {
  return <div className="tool-request">
    {request.fields.map(([name, value]) => <div key={name}><span>{name}</span><code dir="ltr">{value}</code></div>)}
    <ApprovalFacts touch={request.touch} undo={request.undo} />
    {request.changes?.map(({ oldText, newText }, index) => <section className="tool-change" key={index}
      aria-label={oldText === undefined ? "File contents" : `Edit ${index + 1}`}>
      {oldText !== undefined && <div data-kind="remove"><span aria-label="Before">−</span><code dir="ltr">{oldText}</code></div>}
      <div data-kind="add"><span aria-label="After">+</span>{newText
        ? <code dir="ltr">{newText}</code>
        : <em>{oldText === undefined ? "Empty file" : "Remove this text"}</em>}</div>
    </section>)}
    <details><summary>Request details</summary><pre dir="ltr">{raw}</pre></details>
  </div>;
}
