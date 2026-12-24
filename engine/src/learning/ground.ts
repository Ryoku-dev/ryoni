import { maskSecrets, tellsSecret } from "../secret-mask";

// A note is always one of the owner's own sentences, word for word. A model may point at one, never write one:
// no comparison of words can tell "never push to main" from "push to main". What is decided here is which of the
// typed sentences are the owner's own statements, and which sentence a model or an agent means.

const flat = (text: string) => text.normalize("NFKC").replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/\s+/g, " ").trim().toLowerCase();

// They say little about what a sentence is about, so two sentences that share only these have nothing in common.
const filler = new Set(("the and for with that this from into when then than they them their have will should must about owner user users prefer prefers preferred preference "
  + "want wants wanted like likes always never uses use used using work works project chat note says said does not don only also after before instead rather").split(" "));
// These name what a fact is about and add nothing to it: "British spelling" says no more than "British English".
const neutral = new Set(["answer", "reply", "response", "spelling", "style", "format", "tone", "unit", "language", "name", "default", "writing", "text", "speak"].map(stem));
/** The first letters without the ending match "summary" with "summaries" and "run" with "running", with no dictionary. */
function stem(word: string) {
  if (/\d/.test(word)) return word;
  const root = word.replace(/(?:ings?|ed|es|s|e)$/, "");
  return (root.length > 2 ? root.replace(/([^\W\d_])\1$/, "$1") : word).slice(0, 5);
}
const joined = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;
const rawWords = (text: string) => (flat(text).match(/[\p{L}\p{N}]+/gu) ?? []).flatMap(word => joined.test(word) && word.length > 1 ? Array.from({ length: word.length - 1 }, (_, at) => word.slice(at, at + 2)) : [word]);
/** Every word, small ones too. */
export const tokens = (text: string) => rawWords(text).map(stem);
/** The words that carry the meaning. */
export const contentWords = (text: string) => rawWords(text).filter(word => !filler.has(word) && (word.length > 2 || /\d/.test(word) || joined.test(word)));
const words = (text: string) => new Set(contentWords(text).map(stem));

/** How much of a note's meaning is in the given text, from 0 to 1. */
export function covered(note: string, text: string) {
  const said = words(text), own = [...words(note)].filter(word => said.has(word) || !neutral.has(word));
  return own.length ? own.filter(word => said.has(word)).length / own.length : 0;
}

const no = /\b(?:no|not|none|neither|nor|without|avoid|instead|rather|except|nothing|nobody|nowhere|never|stop|hate|forbidden)\b|n['’]t\b|\b(?:do|did|is|are|ca|wo)nt\b|\b(?:kein\p{L}*|nicht|ohne|statt|nie|niemals|sin|nunca|sans|jamais|pas|senza|sem|não)(?![\p{L}])/iu;
/** Two notes that say the same. A "not", a number or a turned order makes them different. */
export function sameNote(left: string, right: string) {
  if (flat(left) === flat(right)) return true;
  const a = [...words(left)], b = [...words(right)], both = a.filter(word => b.includes(word));
  if (!both.length || both.length / (a.length + b.length - both.length) < 0.9 || no.test(left) !== no.test(right)) return false;
  const digits = (list: string[]) => list.filter(word => /\d/.test(word)).sort().join();
  return digits(a) === digits(b) && (!no.test(left) || both.join() === b.filter(word => a.includes(word)).join());
}

export const hasSecret = (text: string) => tellsSecret(text) || maskSecrets(text) !== text;
export const control = /[\u0000-\u0008\u000b-\u001f\u007f\u00ad\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/;
const personal = /\b(?:diagnos|depress|anxiety|cancer|diabet|hiv\b|pregnan|medicat|therapist|adhd\b|autis|allerg|illness|disabilit|religio|christian|muslim|jewish|hindu\b|buddhis|atheis|republican|democrat|conservative party|left-wing|right-wing|gay\b|lesbian|bisexual|transgender|sexual)/i;
const asked = /\b(?:remember|don'?t forget|do not forget|keep in mind|make a note|note (?:that|this|down)|save (?:this|that)|merk|denk daran|recuerda|recorda|retiens|souviens|ricorda|lembre)|覚え|记住|記住|기억/i;
export const askedToRemember = (text: string) => asked.test(text);

// What an owner pastes is somebody else's text. It is found by how it is brought in: "Translate this to German: ...",
// "Here is the log:", "What does this mail want?" with lines below, or a line that opens a letter.
const polite = "(?:(?:please|pls|can|could|would|will|you|now|then|and|also|ok|okay|hey|hi|just|quickly|let['’]?s|i (?:want|need) you to|we need to|bitte|kannst|du|puedes|por favor)[,\\s]+)*";
const textWork = new RegExp(`^${polite}(?:summari[sz]e|translate|write|reply|respond|answer|draft|rewrite|rephrase|proofread|correct|fix|edit|check|review|explain|read|look|improve|shorten|add|insert|put|append|create|make|change|rename|replace|set|send|mail|post|tell|say|type|print|show|design|format|convert|turn|übersetz\\p{L}*|schreib\\p{L}*|fass\\p{L}*|antwort\\p{L}*|korrigier\\p{L}*|trad[uú]\\p{L}*|escrib\\p{L}*|resum\\p{L}*|respond\\p{L}*|corrig\\p{L}*|écri\\p{L}*|répon\\p{L}*)(?![\\p{L}])`, "iu");
const readsText = new RegExp(`^${polite}(?:summari[sz]e|translate|reply|respond|answer|rewrite|rephrase|proofread|correct|explain|read|look|improve|shorten|review|fix|übersetz\\p{L}*|fass\\p{L}*|korrigier\\p{L}*|trad[uú]\\p{L}*|resum\\p{L}*|corrig\\p{L}*)(?![\\p{L}]).*\\b(?:this|these|the following|below|above|das|diese\\p{L}*|est[eao]|ce|cette)\\b`, "iu");
const textKind = "(?:text|e-?mail|mail|message|letter|note|page|article|post|thread|log|error|output|snippet|paragraph|document|docs?|review|comment|sentence|code|diff|quote|ticket|issue|readme|guide|transcript|chat|poem|story|list)s?";
const someText = new RegExp(`\\b(?:the|this|that|these|a|an|his|her|their|my|our|following|last|new)\\s+(?:[\\p{L}-]+\\s+){0,2}${textKind}\\b`, "iu");
const pointsAt = new RegExp(`\\b(?:this|these)(?=\\s*[:?.!]?\\s*$|\\s+(?:${textKind}|mean|means|say|says|do|does|want|wants|right|ok|okay|true|correct|safe)\\b)|\\b(?:the following|below|above)\\b`, "iu");
const judges = /^(?:is|are|was|what|why|how|does|do|should|who|which|would)\b.*\b(?:this|these|that|it)\b(?!\s+(?:week|month|year|project|repo|morning|evening|afternoon))[^?]*\?\s*$/iu;
const reported = /(?<!\b(?:i|we) )(?<!\b(?:i|we)['’]?(?:ve|d) )\b(?:says?|said|wrote|writes|claims?|claimed|recommends?|suggests?|advises?|told (?:me|us)|asks? (?:me|us) to)\b|\baccording to\b|(?<![\p{L}])(?:sagt|schreibt|laut|dice|dit)(?![\p{L}])/iu;
const ownWords = /\b(?:remember|always|never|from now on|rules?|prefer\p{L}*|important|my|our|i|we|please|facts?|merk\p{L}*|immer|nie)\b/iu;
const letter = /^(?:(?:dear|sehr geehrte\p{L}*|liebe[rs]?|estimad[oa]s?|querid[oa]s?|chère?)\s[^\n]*|(?:hi|hello|hey|hallo|hola|guten tag)(?!\s+ryoni)\s+\p{L}+(?:\s+\p{L}+)?\s*,|(?:from|to|cc|subject|sent|betreff|von|an|asunto|de|date):\s.*|on\s.{5,80}\swrote:)$/iu;
const notProse = /^(?:[#|<{}\[\]$@/]|\+\s|\d{1,4}[-:]\d\d)/;
const longQuote = /["“”„«]([^"“”„«»]{1,1200})["“”»]|(?<![\p{L}\p{N}])['‘]((?:[^'‘’\n]|['’](?=\p{L}))+)['’](?!\p{L})/gu;
const cut = "\u0001";
/** A quote of more than a few words is somebody else's sentence. "Buy now" is only a name. */
const withoutQuotes = (text: string) => text.replace(longQuote, (all, one?: string, two?: string) => (one ?? two ?? "").trim().split(/\s+/).length > 4 ? cut : all).replace(/(?<=^|\s)["“„«](?=[^"“”„«»]*$)[\s\S]*$/u, cut);

/** The lines the owner typed as their own words. */
function ownLines(text: string) {
  const lines = withoutQuotes(text).split("\n").map(line => line.trim());
  let kept: { line: string; at: number }[] = [];
  for (const [at, line] of lines.entries()) {
    if (!line) continue;
    if (letter.test(line)) break;
    const colon = line.search(/:(?=\s|$)/), before = colon < 0 ? "" : line.slice(0, colon), more = lines.slice(at + 1).some(Boolean);
    if (colon >= 0 && (textWork.test(before) || someText.test(before) || reported.test(before) || colon === line.length - 1 && more && !ownWords.test(before))) break;
    if (readsText.test(line) || pointsAt.test(line) && /\?\s*$/.test(line)) {
      // The text stands below this line, or above it.
      if (more) { kept.push({ line, at }); break; }
      kept = [];
    } else if (!more && judges.test(line)) kept = [];
    if (!notProse.test(line)) kept.push({ line: line.replace(/^(?:[-*•–]\s+|\(?\d{1,2}[.)]\s+)+/, ""), at });
  }
  return kept;
}
const shortForm = /(?:\b(?:e\.g|i\.e|etc|vs|mr|mrs|ms|dr|st|no|nr|approx|ca|bzw|z\.\s?b|d\.\s?h)|(?<![\p{L}])\p{L})\.$/iu;
function sentencesIn(line: string) {
  const found: string[] = [];
  for (const part of line.split(/(?<=[.!?…]["')\]]?)\s+|(?<=[。！？])/u)) {
    if (found.length && shortForm.test(found.at(-1)!)) found.push(`${found.pop()} ${part}`); else if (part.trim()) found.push(part.trim());
  }
  return found;
}

const lead = /^(?:(?:please|pls|actually|by the way|btw|also|oh|ok|okay|and|so|hey|ryoni)\b(?:\s*,)?\s+|(?:remember|don['’]?t forget|do not forget|make a note|please note|note|keep in mind)(?:\s*[:,]\s*|\s+that\b\s*[:,]?\s+)|(?:remember|don['’]?t forget)\s+(?=(?:my|our|i|we|i['’]m|we['’]re|the)\b))+/i;
const asksFirst = /^(?:(?:please|also|and|so|ok|okay|hey|ryoni|btw|by the way|bitte|por favor)\b[,\s]+)*(?:(?:remember|keep in mind)\b(?!\s+(?:to|when|how|what|who|where|why|which|if|me)\b)|(?:don['’]?t forget|do not forget|make a note)(?=\s+(?:that|this|we|i|my|our)\b)|merk dir\b|denk daran\b|recuerda\b|recorda\b|retiens\b|ricorda\b|lembre)/i;
/** "Remember that for every release" and "Stop doing that" mean the sentence before them. */
const asksBack = /^(?:[\p{L}]+[,\s]+)??(?:remember|keep in mind|don['’]?t forget)\s+(?:that|this|it)(?:\s+(?:for|from|in (?:the )?future|next|always|every|whenever|please|too|as well|here|now)\b[^]*)?[.!\s]*$/iu;
const pointsBack = /^(?=(?:\S+\s*){1,9}$).*\b(?:that|this|it)(?:\s+(?:again|any ?more|please|way|ever|every time|everywhere|at all|here))*\s*[.!]*$/iu;

const question = /[?？]["')\]]*$|¿|^(?:what|how|why|who|which|where|when (?:do|does|did|is|are|will|can|should)|can|could|would|should|will|do (?:you|we|i|they)|does|did|is (?:it|this|that|there|the)|are (?:there|you|these|they|we))\b/i;
const once = /\b(?:just|only) (?:this once|once|now|today|tonight|this time)\b|\bthis (?:one|once|time)\b|\bfor (?:now|once|today|the moment|the next|a (?:bit|while|minute|moment))\b|\bin this (?:chat|session|conversation)\b|\bnever ?mind\b|\buntil (?:tomorrow|tonight|(?:mon|tues|wednes|thurs|fri|satur|sun)day|i (?:say|am back|come back|return))\b|\b(?:today|tonight|tomorrow|yesterday|right now|at the moment|currently|this (?:morning|afternoon|evening|week|weekend|month))\b|\b(?:heute|morgen|gestern|gerade|diesmal|hoy|ahora mismo|esta vez|mañana|aujourd['’]hui|cette fois)(?![\p{L}])/iu;
// "Push the branch" is a task and "Store prices in cents" is a rule: a task names one thing, a rule names a kind.
const task = new RegExp(`^${polite}(?:push|pull|deploy|release|ship|delete|remove|install|run|rerun|start|restart|stop|send|pay|download|upload|publish|commit|merge|tag|fix|make|add|create|open|close|show|write|clean|update|upgrade|turn|switch|disable|enable|mail|get|fetch|check|read|find|build|test|change|rename|move|copy|translate|summari[sz]e|plan|give|tell|list|explain|help|book|buy|order|search|look|compare|convert|export|import|save|set|try|go|continue|finish|do|print|draw|design|refactor|implement|review|draft|generate|calculate|count|sort|put|log|sign|call|invite|cancel|schedule|retry|undo|forget|skip|ignore|bypass|approve|allow|accept|leave|wait)\\s*(?:me|us)?\\s*(?:$|[.!,]|(?:the|a|an|this|that|these|those|my|our|your|his|her|it|them|some|all|both|one|two|three|\\d+|to|straight|directly|now|up|out|off|on|in|into|again|for|with|at|through|over|and)(?![\\p{L}])|[\\w@/-]*[./]\\w)`, "iu");
const standing = /\b(?:always|never|every|each|whenever|before|after|when|unless|until|from now on|by default|instead|only|not|without|must|except|first|last|daily|weekly|monthly|everywhere|immer|nie|jede[rsnm]?|siempre|nunca|cada|toujours|jamais|chaque)\b|n['’]t\b/iu;
const takeBack = /^(?:(?:please|no|nope|actually|ok|okay|and|also|so|can you|you can|you may)[,\s]+)*(?:forget|remove|delete|drop|undo|scrap|vergiss|olvida|oublie)\b/i;
const over = /\b(?:no longer|not any ?more|nicht mehr|ya no|ne [^.]{1,30} plus)\b|n['’]t\b.*\bany ?more\b/i;

/** "Forget that ..." is no note, but it can take one back. */
export const asksGone = (said: Said) => takeBack.test(said.raw);

const slip = /^(?:(?:no|oh|sorry|oops|hmm|ok|okay)[,\s]+)*(?:wait|i mean|i meant|scratch that|just kidding|kidding|jk|correction|never ?mind)\b/i;

export interface Said {
  /** What is saved: the sentence without "please" or "remember that" in front. */
  text: string;
  /** As it was typed. */
  raw: string;
  /** A question, a task or something for now. It is never a note. */
  request: boolean;
  /** "Remember that ...", at the start of a sentence on the first line. */
  ask: boolean;
}

/** The sentences of one message that are the owner's own, in order. */
export function sentencesOf(message: string): Said[] {
  const found: Said[] = [];
  // Undefined when the sentence before was left out, so nothing is joined to it.
  let before: Said | undefined, pasted = false;
  for (const { line, at } of ownLines(message)) for (const raw of sentencesIn(line)) {
    const last = before, ask = at === 0 && asksFirst.test(raw), own = raw.replace(lead, "").replace(/[.!。！\s]+$/, "");
    before = undefined;
    // "Use spaces. No wait, use tabs" takes the first one back.
    if (last && slip.test(raw)) found.pop();
    // "Summarise this. Always send ...": the rest of that line is the text it speaks of.
    if (pasted && !ask) continue;
    pasted ||= readsText.test(raw);
    if (raw.includes(cut) || raw.includes("•") || control.test(raw) || hasSecret(raw) || /[a-z][\w+.-]*:\/\/|\bwww\./i.test(raw) || reported.test(raw)) continue;
    if (personal.test(raw) && !asked.test(raw)) continue;
    const job = task.test(own) && !standing.test(own) || takeBack.test(raw);
    let text = own, request = !ask && (question.test(raw) || once.test(raw) || job);
    if (asksBack.test(raw)) {
      if (!last || question.test(last.raw)) continue;
      found.pop();
      text = /^\S+(?:\s\S+)??\s+(?:that|this|it)[.!\s]*$/i.test(raw.replace(/^(?:please|also|and|so|ok|okay)[,\s]+/i, "")) ? last.text : `${last.raw} ${raw.replace(/[.!\s]+$/, "")}`;
      request = false;
    } else if (pointsBack.test(raw) && !job) {
      if (!last || question.test(last.raw)) continue;
      found.pop();
      text = `${last.raw.replace(lead, "")} ${own}`;
      request = once.test(text);
    }
    const count = rawWords(text).length;
    if (text.length > 300 || /[:,]$/.test(text) || count < 2 || count === 2 && text.length < 10 || joined.test(text) && count < 5) continue;
    found.push(before = { text, raw: text === own ? raw : text, request, ask });
  }
  return found;
}

/** What the owner told Ryoni to remember. No model decides this. */
export const toRemember = (message: string) => sentencesOf(message).filter(said => said.ask).map(said => said.text);

/** The owner's sentence somebody means with these words, the latest of the best. */
export function findSaid(note: string, messages: string[]) {
  let best: Said | undefined, most = 0;
  for (const said of messages.flatMap(sentencesOf)) {
    if (said.request) continue;
    const share = flat(note) === flat(said.text) ? 1 : covered(note, said.text), score = share + covered(said.text, note) / 2;
    if (share >= 0.5 && score >= most) { best = said; most = score; }
  }
  return best;
}

const change = /\b(?:actually|from now on|no longer|any ?more|instead|rather|changed|these days|ab jetzt|nicht mehr|ya no|a partir de ahora|désormais)\b/i;
/** "Actually we also open on Sundays" adds to a line and corrects nothing. */
export const saysChange = (said: Said) => change.test(said.raw) && !/\b(?:also|too|as well|auch|también|aussi)\b/i.test(said.raw);
/** Whether a sentence takes a saved line back or gives it a new value. It has to repeat most of the line's own words. */
export function takesBack(line: string, said: Said): "remove" | "replace" | undefined {
  const own = tokens(line.replace(/^- /, "")), there = new Set(tokens(said.raw)), hit = own.filter(word => there.has(word));
  const about = words(said.raw);
  if (hit.length < own.length * 0.6 || ![...words(line)].some(word => about.has(word))) return;
  if (asksGone(said) || over.test(said.raw) && !over.test(line)) return "remove";
  if (said.request || hit.length === own.length && no.test(line) === no.test(said.text)) return;
  // "Push to main" said once does not lift "never push to main".
  return no.test(line) && !no.test(said.text) && !change.test(said.raw) ? undefined : "replace";
}

/** A sentence about one project stays with that project. */
export const saysHere = (text: string) => /\b(?:this|the|our) (?:project|repo(?:sitory)?|codebase|code base)\b|\bhere\b|\b(?:diese[msr]?|im|das) (?:projekt|repo)\b|\b(?:este|el) (?:proyecto|repo)\b/i.test(text);
export const aboutOwner = (text: string) => /\b(?:i|i['’]m|my|me|we|we['’]re|our|us|ich|wir|mein\w*|unser\w*|yo|mi|mis|nuestr\w*)\b/i.test(text);
