import { maskSecrets, secretLike } from "../secret-mask";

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

function words(text: string) {
  const plain = flat(text), found = new Set<string>();
  for (const word of plain.match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(word)) for (let at = 0; at < word.length - 1; at++) found.add(word.slice(at, at + 2));
    // The first five letters match "summary" with "summaries" without a dictionary.
    else if (!filler.has(word) && (word.length > 2 || /\d/.test(word))) found.add(word.slice(0, 5));
  }
  return found;
}

/** How much of a note's meaning is in the given words, from 0 to 1. */
export function covered(note: string, texts: string[]) {
  const said = words(texts.join("\n")), own = [...words(note)];
  return own.length ? own.filter(word => said.has(word)).length / own.length : 0;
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
/** Health, politics, religion and sexuality are kept only when the owner asked for exactly that. */
export const tooPersonal = (note: string, evidence: string) => personal.test(note) && !asked.test(evidence);

export const hasSecret = (text: string) => secretLike.test(text) || maskSecrets(text) !== text;
export const control = /[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;

/** Two notes that say the same with the words in another order. */
export function sameNote(left: string, right: string) {
  const a = words(left), b = words(right), both = [...a].filter(word => b.has(word)).length;
  return flat(left) === flat(right) || a.size > 0 && both / (a.size + b.size - both) >= 0.8;
}
