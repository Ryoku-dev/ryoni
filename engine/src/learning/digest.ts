import type { OmpTranscriptMessage } from "../../../desktop/src/chat/transcript-api";
import { maskSecrets, tellsSecret, toldSecrets, withoutSecrets } from "../secret-mask";
import { asksGone, sentencesOf, type Said } from "./ground";
import { stepsOf, type Step } from "./procedure";
import { digestOf, type Reviewed } from "./state";

export interface Turn {
  at: number;
  /** The owner's message, without anything that was attached, quoted or pasted as a block. */
  owner: string;
  /** `detail` is the command of a shell call or the path of an edit. Empty when it held a secret or was too long to keep whole. */
  tools: { name: string; detail: string; ok: boolean }[];
  /** Every message of the turn, so a review can start after the last one it read. */
  ids: string[];
}

const pasted = 1200;

/** Only what the owner is likely to have typed: no code blocks, no quotes, and just the start of a very long paste. */
export function typedPart(text: string) {
  const plain = withoutSecrets(text.replace(/(```|~~~)[\s\S]*?(?:\1|$)/g, "\n").split("\n").filter(line => !/^\s*>/.test(line)).join("\n")).replace(/\n{3,}/g, "\n\n").trim();
  return maskSecrets(plain.length <= pasted ? plain : plain.split(/\n\s*\n/)[0].slice(0, 400).replace(/(?<=[.!?\n])[^.!?\n]*$/, ""));
}

/** The turns the owner started. A message another agent, bot or connector sent takes its whole turn with it. `commands` holds each shell call as it ran, by its ID. */
export function turnsOf(messages: OmpTranscriptMessage[], typed: (message: OmpTranscriptMessage) => boolean, commands = new Map<string, string>()): Turn[] {
  const turns: Turn[] = [];
  let open: Turn | undefined;
  // A password told once comes back bare: "try Tulip-4471 again", or inside a command and an answer.
  const told = new Set<string>(), hide = (text: string) => [...told].reduce((rest, value) => rest.replaceAll(value, "••••••"), text);
  for (const message of messages) {
    if (message.role === "user") {
      for (const value of toldSecrets(message.text)) told.add(value);
      open = typed(message) ? { at: message.at, owner: hide(typedPart(message.text)), tools: [], ids: [message.id] } : undefined;
      if (open) turns.push(open);
      continue;
    }
    // What a routine or a connector posted into the thread belongs to nobody's turn.
    if (!open || message.role !== "bot" || message.run || message.source) continue;
    open.ids.push(message.id);
    for (const { id, name, touched, state, exit, denied, kind } of message.activity ?? []) {
      if (kind !== "tool") continue;
      const detail = (name === "bash" ? commands.get(id) : touched) ?? "";
      open.tools.push({ name, ok: state === "complete" && !exit && !denied, detail: detail.length > 300 || tellsSecret(detail) || maskSecrets(hide(detail)) !== detail ? "" : detail.trim() });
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

/** What a review picks from: the owner's own sentences and the steps that worked, each with a number, in the order of the chat. */
export interface Digest { rows: { ref: string; said?: Said; step?: Step }[]; turns: Turn[] }

/** The newest rows are kept when they do not all fit. `known` leaves out what is saved already or was taken back. */
export function digest(turns: Turn[], most: number, { cwd, known = () => false }: { cwd?: string; known?: (text: string) => boolean } = {}): Digest {
  const steps = stepsOf(turns, cwd), seen = new Set<string>();
  let said = 0, done = 0, left = most;
  const rows = turns.flatMap((turn, at) => [
    ...sentencesOf(turn.owner).filter(row => !seen.has(row.text) && !known(row.text) && seen.add(row.text)).map(row => ({ ref: row.request && !asksGone(row) ? "" : `o${++said}`, said: row })),
    ...steps.filter(step => step.turn === at).map(step => ({ ref: `c${++done}`, step })),
  ]);
  return { turns, rows: rows.reverse().filter(row => (left -= ("said" in row ? row.said.text : row.step.text).length + 8) > 0).slice(0, 120).reverse() };
}
