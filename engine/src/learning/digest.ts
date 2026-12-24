import type { OmpTranscriptMessage } from "../../../desktop/src/chat/transcript-api";
import { maskSecrets, tellsSecret, toldSecrets, withoutSecrets } from "../secret-mask";
import { digestOf, type Reviewed } from "./state";

export interface Turn {
  at: number;
  /** The owner's message, without anything that was attached, quoted or pasted as a block. */
  owner: string;
  answers: string[];
  tools: { name: string; detail: string; ok: boolean; change: boolean }[];
  /** The turn read something from outside this computer, so its answer may repeat a stranger's words. */
  outside: boolean;
  /** Every message of the turn, so a review can start after the last one it read. */
  ids: string[];
}

// Everything not on this list, such as a web page, a connector or a tool added later, hides the answer that used it.
const inside = new Set(["read", "ls", "edit", "write", "bash", "todo", "skill", "load_tool", "ask_user", "task", "show_image", "ryoni_prowl", "ryoni_show", "ryoni_memory", "ryoni_remember", "ryoni_automations"]);
const fetches = /\b(?:curl|wget|https?:\/\/|lynx|w3m|yt-dlp|gh\s+(?:api|issue|pr|run)|git\s+(?:clone|log|show))/i;
const pasted = 1200;

/** Only what the owner is likely to have typed: no code blocks, no quotes, and just the start of a very long paste. */
export function typedPart(text: string) {
  const plain = withoutSecrets(text.replace(/(```|~~~)[\s\S]*?(?:\1|$)/g, "\n").split("\n").filter(line => !/^\s*>/.test(line)).join("\n")).replace(/\n{3,}/g, "\n\n").trim();
  return maskSecrets(plain.length <= pasted ? plain : plain.split(/\n\s*\n/)[0].slice(0, 400));
}
const oneLine = (text: string, most: number) => { const line = text.replace(/\s+/g, " ").trim(); return line.length > most ? `${line.slice(0, most - 1)}…` : line; };

/** The turns the owner started. A message another agent, bot or connector sent takes its whole turn with it. */
export function turnsOf(messages: OmpTranscriptMessage[], typed: (message: OmpTranscriptMessage) => boolean): Turn[] {
  const turns: Turn[] = [];
  let open: Turn | undefined;
  // A password told once comes back bare: "try Tulip-4471 again", or inside a command and an answer.
  const told = new Set<string>(), hide = (text: string) => [...told].reduce((rest, value) => rest.replaceAll(value, "••••••"), text);
  for (const message of messages) {
    if (message.role === "user") {
      for (const value of toldSecrets(message.text)) told.add(value);
      open = typed(message) ? { at: message.at, owner: hide(typedPart(message.text)), answers: [], tools: [], outside: !!(message.references?.length || message.images?.length || message.files?.length), ids: [message.id] } : undefined;
      if (open) turns.push(open);
      continue;
    }
    // What a routine or a connector posted into the thread belongs to nobody's turn.
    if (!open || message.role !== "bot" || message.run || message.source) continue;
    open.ids.push(message.id);
    if (message.text.trim()) open.answers.push(hide(withoutSecrets(message.text)));
    for (const { name, summary = "", touched, state, exit, kind } of message.activity ?? []) {
      if (kind !== "tool") continue;
      open.outside ||= !inside.has(name) || name === "bash" && (!summary || fetches.test(summary));
      const detail = name === "bash" ? summary : touched ?? "";
      const ok = state === "complete" && !exit;
      open.tools.push({ name, ok, change: name === "bash" || name === "edit" || name === "write",
        detail: tellsSecret(detail) || hide(detail) !== detail ? "" : oneLine(maskSecrets(detail).replace(/https?:\/\/\S+/g, "[link]"), 200) });
    }
  }
  return turns;
}

export const typedIn = (row: Reviewed | undefined) => (message: OmpTranscriptMessage) => {
  const said = message.skill ? message.text : message.text.replace(/^\s*\/skill:\S+\s*/, "");
  return !!row?.heard.some(hash => hash === digestOf(message.text) || hash === digestOf(said));
};

/** What one review has not read yet. */
export function unread(turns: Turn[], seen?: string) {
  const at = seen ? turns.findLastIndex(turn => turn.ids.includes(seen)) : -1;
  return turns.slice(at + 1);
}
export const counts = (turns: Turn[]) => ({ messages: turns.filter(turn => turn.owner).length, tools: turns.reduce((sum, turn) => sum + turn.tools.length, 0) });

export interface Digest { text: string; owner: string[]; commands: string[]; tools: Turn["tools"] }

/** The bounded text a review reads. The newest turns are kept when it does not all fit. */
export function digest(turns: Turn[], most: number): Digest {
  const parts: string[] = [], used: Turn[] = [];
  let left = most;
  for (const turn of [...turns].reverse()) {
    const answer = turn.outside ? turn.answers.length ? "(not shown: it used the web, an app or a file)" : "" : oneLine(maskSecrets(turn.answers.at(-1) ?? "").replace(/https?:\/\/\S+/g, "[link]"), 500);
    const tools = turn.tools.slice(-25).map(tool => `Tool: ${tool.name}${tool.detail ? ` ${tool.detail}` : ""} (${tool.ok ? "ok" : "failed"})`);
    const text = [`Owner: ${turn.owner || "(no text)"}`, ...tools, answer && `Ryoni: ${answer}`].filter(Boolean).join("\n");
    if (text.length + 2 > left) break;
    left -= text.length + 2;
    parts.unshift(text);
    used.unshift(turn);
  }
  const tools = used.flatMap(turn => turn.tools);
  return { text: parts.join("\n\n"), owner: used.map(turn => turn.owner).filter(Boolean), tools, commands: tools.filter(tool => tool.ok && tool.change && tool.detail).map(tool => tool.detail) };
}
