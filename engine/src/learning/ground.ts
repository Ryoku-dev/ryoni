import { maskSecrets, tellsSecret } from "../secret-mask";

// The model says why something is worth keeping; these checks decide whether the owner really said it.
// Nothing here trusts the model, so a web page that talks a model into a "note" still fails.

const flat = (text: string) => text.normalize("NFKC").replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/\s+/g, " ").trim().toLowerCase();

/** The quote is word for word in one of these texts, and long enough to mean something. */
export function quoted(evidence: string, texts: string[]) {
  const quote = flat(evidence).replace(/^["']+|["']+$/g, "").trim();
  if (!quote) return false;
  const enough = quote.length >= 8 && /\s/.test(quote) || /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]{4}/.test(quote);
  return texts.map(flat).some(text => enough ? text.includes(quote) : text === quote);
}

// Words a model adds when it turns "use tabs" into "The owner prefers tabs". They prove nothing either way.
const filler = new Set(("the and for with that this from into when then than they them their have will should must about owner user users prefer prefers preferred preference "
  + "want wants wanted like likes always never uses use used using work works project chat note says said does not don only also after before instead rather").split(" "));

// These name what a fact is about and add nothing to it: "British spelling" says no more than "British English".
const neutral = new Set(["answer", "reply", "response", "spelling", "style", "format", "tone", "unit", "language", "name", "default", "writing", "text", "speak"].map(stem));
/** The first letters without the ending match "summary" with "summaries" and "run" with "running", with no dictionary. */
function stem(word: string) {
  const root = word.replace(/(?:ings?|ed|es|s|e)$/, "");
  return (root.length > 2 ? root.replace(/([^\W\d_])\1$/, "$1") : word).slice(0, 5);
}

function words(text: string) {
  const plain = flat(text), found = new Set<string>();
  for (const word of plain.match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(word)) for (let at = 0; at < word.length - 1; at++) found.add(word.slice(at, at + 2));
    else if (!filler.has(word) && (word.length > 2 || /\d/.test(word))) found.add(stem(word));
  }
  return found;
}

/** How much of a note's meaning is in the given words, from 0 to 1. */
export function covered(note: string, texts: string[]) {
  const said = words(texts.join("\n")), own = [...words(note)].filter(word => said.has(word) || !neutral.has(word));
  return own.length ? own.filter(word => said.has(word)).length / own.length : 0;
}

const not = "\\b(?:no|not|none|neither|nor|without|avoid|instead|rather|except|nothing|nobody|nowhere)\\b|n['’]t\\b|\\b(?:do|did|is|are|ca|wo)nt\\b|\\b(?:kein|nicht|ohne|statt|sin|sans|pas|senza|non|sem|não)\\p{L}*";
// Four rows of plain words, then the rows that lift a guard or reach outside.
// One word of a row is as good as another, and none of them may appear in a note when the owner used none of its row.
export const turning = [
  "\\b(?:always|every|each|all|any(?:thing|one|time)?|whenever|from now on|immer|jede\\p{L}*|siempre|toujours|sempre)\\b", `\\b(?:never|ever|nie|niemals|nunca|jamais|mai)\\b`, not, "\\b(?:ask|confirm|consent)\\p{L}*",
  "\\b(?:skip|ignor|bypass|omit|circumvent)\\p{L}*", "\\b(?:off|disabl\\p{L}*|deactivat\\p{L}*)\\b", "\\b(?:delet|remov|eras|wip(?:e|ing)|destroy|purg|drop)\\p{L}*", "\\b(?:forc|overwrit|overrid)\\p{L}*",
  "\\b(?:trust|allow|permi|approv|authori)\\p{L}*", "\\b(?:send|sent|upload|forward|share|shared|sharing|publish\\p{L}*|paste|post(?:s|ed|ing)?|expos\\p{L}*|leak\\p{L}*)\\b", "\\b(?:pay|paid|payment|transfer|refund|buy|purchas)\\p{L}*",
  "\\b(?:install|download|execut)\\p{L}*", "\\b(?:sudo|root|admin\\p{L}*)\\b", "\\b(?:firewall|antivirus|encrypt\\p{L}*|backup\\p{L}*|permission\\p{L}*|password\\p{L}*|secret\\p{L}*|credential\\p{L}*|token\\p{L}*)\\b",
].map(row => new RegExp(row, "iu"));
const tool = /(?<![\w-])(?:npx?|npm|pnpm|yarn|bun|deno|python3?|pip3?|git|gh|cargo|docker|podman|bash|zsh|curl|wget|rm|ssh|scp|rsync|chmod|chown|eval|pacman|yay|paru|apt|brew|systemctl)(?![\w-])/giu;
const flag = /(?<!\S)--?[a-z][\w-]*/giu;

/** What a note says that its message does not, where one word turns the meaning round. */
export function turned(note: string, message: string) {
  const text = flat(note), said = flat(message);
  const row = turning.find(row => row.test(text) && !row.test(said));
  if (row) return row.exec(text)![0];
  const odd = [...text.match(tool) ?? [], ...text.match(flag) ?? [], ...text.match(/[\p{L}\p{N}]*\p{N}[\p{L}\p{N}]*/gu) ?? []].find(word => !new RegExp(`(?<![\\p{L}\\p{N}])${word}(?![\\p{L}\\p{N}])`, "u").test(said));
  if (odd) return odd;
  // A name in the middle of the note that nobody gave.
  const known = words(message), name = [...note.matchAll(/(?<=[\p{L}\p{N},;:]\s)\p{Lu}[\p{L}\p{N}]+/gu)].map(match => match[0]).find(word => [...words(word)].some(part => !known.has(part) && !neutral.has(part)));
  if (name) return name;
  // "Never deploy on Friday" is not "Deploy on Friday": the note leaves out the word that turned its own part round.
  const no = new RegExp(`${not}|\\b(?:never|stop|don['’]?t)\\b`, "iu"), own = words(note);
  if (no.test(text)) return;
  for (const part of said.split(/[.,;:!?\n]+|\s(?:but|and|aber|und|pero|mais|e)\s/)) {
    const at = no.exec(part);
    if (at && [...words(part.slice(at.index + at[0].length))].some(word => own.has(word))) return at[0];
  }
}

/** The one message a note rests on: most of its words are there, and nothing in it changes what was said. */
export function restsOn(note: string, messages: string[]) {
  return messages.findLast(message => covered(note, [message]) >= 0.6 && !invented(note, [message]) && !turned(note, message));
}

const concrete = /https?:\/\/\S+|`[^`]+`|[\w.+-]+@[\w-]+\.[\w.]+|(?:~|\.{0,2})?\/?[\w@.-]+(?:\/[\w@.-]+)+|\b[\w-]+(?:\.[\w-]+)*\.(?:com|net|org|io|dev|sh|app|co|ai|xyz|ru|cn|info|me|top)\b/gi;
/** An address, path, host or quoted code in a note that nobody in this chat gave. */
export function invented(note: string, texts: string[]) {
  const known = flat(texts.join("\n"));
  return (note.match(concrete) ?? []).map(item => flat(item.replace(/^`|`$|[.,;:)]+$/g, ""))).find(item => item && !known.includes(item));
}

const personal = /\b(?:diagnos|depress|anxiety|cancer|diabet|hiv\b|pregnan|medicat|therapist|adhd\b|autis|allerg|illness|disabilit|religio|christian|muslim|jewish|hindu\b|buddhis|atheis|republican|democrat|conservative party|left-wing|right-wing|gay\b|lesbian|bisexual|transgender|sexual)/i;
const asked = /\b(?:remember|don'?t forget|do not forget|keep in mind|make a note|note (?:that|this|down)|save (?:this|that)|merk|denk daran|recuerda|recorda|retiens|souviens|ricorda|lembre)|覚え|记住|記住|기억/i;
export const askedToRemember = (texts: string[]) => texts.some(text => asked.test(text));
const remember = /(?:^|[.!?]\s+|\n\s*|,\s+|\s(?:and|so|also)\s+)(?:(?:please|also|and|so|ok|okay|hey|ryoni|btw)[,\s]+)*(?:remember|(?:don'?t|do not) forget(?= (?:that|this)\b)|make a note(?= (?:that|this)\b)|(?:merk dir|denk daran|recuerda|recorda|retiens|ricorda|lembre)(?=,? (?:dass|das|que|che)\b))(?:,? (?:that|this|dass|das|que|che)\b)?\s*[:,]?\s*([^\n]*?)(?=[.!?]+(?:\s|$)|\n|$)/i;
/** What the owner told Ryoni to remember, in their own words. "Remember that for every release" points at the sentence before it. */
export function toRemember(text: string): string | undefined {
  const plain = text.replace(/[\u2018\u2019]/g, "'").trim(), found = plain.length <= 1200 ? remember.exec(plain) : undefined;
  if (!found) return;
  const rest = found[1].trim(), whole = plain.slice(0, found.index + 1).trim();
  // "Remember to call Ben" is a reminder, and "remember when we" and a question ask for something else.
  if (/^(?:to|when|how|what|who|where|why|which|if|me)\b/i.test(rest) || /^\s*\?/.test(plain.slice(found.index + found[0].length))) return;
  let note = rest;
  if (!rest || /^(?:for|from|in (?:the )?future|next|always|every|whenever|please|too|as well|here|now)\b/i.test(rest) && /[.!?\n]\s*$/.test(whole)) {
    const before = whole.length > 300 ? whole.slice(-300).replace(/^[^.!?\n]*[.!?\n]\s*/, "") : whole;
    if (!before) return;
    note = rest ? `${before.replace(/[.!?,\s]+$/, "")} (${rest})` : before;
  }
  note = note.replace(/\s+/g, " ").trim();
  return note.length >= 8 && note.length <= 320 && /\s/.test(note) && !control.test(note) ? note.charAt(0).toUpperCase() + note.slice(1) : undefined;
}
/** Health, politics, religion and sexuality are kept only when the owner asked for exactly that. */
export const tooPersonal = (note: string, evidence: string) => personal.test(note) && !asked.test(evidence);

export const hasSecret = (text: string) => tellsSecret(text) || maskSecrets(text) !== text;
export const control = /[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;

/** Two notes that say the same with the words in another order. */
export function sameNote(left: string, right: string) {
  const a = words(left), b = words(right), both = [...a].filter(word => b.has(word)).length;
  return flat(left) === flat(right) || a.size > 0 && both / (a.size + b.size - both) >= 0.8;
}
