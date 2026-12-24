import type { LearnedStore } from "../../../desktop/src/learning-api";
import { OmpError } from "../harness/omp/client";
import type { Digest } from "./digest";
import { aboutOwner, sameNote, saysChange, saysHere, takesBack, type Said } from "./ground";
import { requestFor, sameSteps, skillName, stepsIn, writeSkill } from "./procedure";
import { changeLine, learnedLine, linesOf, placeLimit, plainLine, readPlace, skillUndone, wasUndone, type Place, type Source } from "./notes";
import type { RawOps, ReviewInput } from "./review";
import { learnSkill, skillsFor, type SkillAt } from "./skills";
import type { SavedItem } from "./state";

/** Notes from one review, and from the agent in one turn. */
export const notesMost = 4;
/** Room for learned lines in each store. The rest of the file stays free for the owner. */
const room: Record<LearnedStore, number> = { you: 2000, project: 3000, chat: 2000, bot: 2000, journal: Infinity };
const names: Record<LearnedStore, string> = { you: "About you", project: "This project's notes", chat: "The Chat notes", bot: "This bot's memory", journal: "The journal" };

export interface Shelf { place: Place; text: string; lines: { ref?: string; text: string }[] }

/** What a review sees of one store. Its own lines get a number, and only those can be changed. */
export async function shelf(place: Place): Promise<Shelf> {
  const text = await readPlace(place), all = linesOf(text), own = all.filter(row => learnedLine(place, row));
  const lines: Shelf["lines"] = [];
  let left = 4000, number = 0;
  for (const line of [...own, ...all.filter(row => !own.includes(row))]) {
    if ((left -= line.length) < 0) break;
    lines.push({ text: line, ref: own.includes(line) ? `${place.store[0]}${++number}` : undefined });
  }
  return { place, text, lines };
}
export const shelfInput = (shelves: Shelf[]): ReviewInput["notes"] => shelves.map(({ place, lines }) => ({ store: place.store, lines }));

/** Where a sentence belongs. "Here" and "this project" never reach every chat. */
export function placeFor(text: string, places: Place[], store?: unknown): Place {
  const of = (name: string) => places.find(place => place.store === name), own = of("project") ?? of("bot") ?? of("chat");
  return (saysHere(text) ? own : of(String(store)) ?? of("project") ?? of("bot") ?? of(aboutOwner(text) ? "you" : "chat")) ?? places[0];
}

/** Saves one of the owner's sentences, or undefined when a store has it already. */
export async function keepSaid(said: Said, place: Place, places: Place[], source: Source, since = 0): Promise<SavedItem | undefined> {
  if (wasUndone(said.text, since)) throw new OmpError("The user took this back. Save it again only when they ask for it.");
  for (const row of places) if (row.store !== "journal" && linesOf(await readPlace(row)).some(line => sameNote(plainLine(line), said.text))) return;
  const now = await readPlace(place), learned = linesOf(now).filter(line => learnedLine(place, line)), own = learned.reduce((sum, line) => sum + line.length + 1, 0);
  // Weak models save the new value and do not say which line it corrects, so both would stay.
  const old = saysChange(said) ? learned.find(line => takesBack(line, said) === "replace") : undefined;
  if (old) return changeLine(place, { action: "replace", old, text: said.text }, source);
  if (own + said.text.length > room[place.store] || now.length + said.text.length + 4 > placeLimit(place)) throw new OmpError(`${names[place.store]} is full. Remove what you no longer need in Settings, then Ryoni can save more.`);
  return changeLine(place, { action: "add", text: said.text }, source);
}

const string = (value: unknown) => typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
/** "[o3]", "O3" and "3" all mean o3. */
const refOf = (value: unknown, letter = "") => { const ref = string(value).toLowerCase().replace(/[^a-z\d]/g, ""); return /^\d+$/.test(ref) ? letter + ref : ref; };
const refs = (value: unknown, letter: string) => [...new Set((Array.isArray(value) ? value : string(value).split(/[\s,]+/)).map(row => refOf(row, letter)))];
const orders = /\b(?:before|after|first|then|last|until|vor|nach|erst|zuerst|antes|después|primero|avant|après|d['’]abord)\b/i;

/** Applies what is sound and drops the rest one by one. `dropped` says why, for tests and for the log of a trial. */
export async function applyOps(ops: RawOps, { digest, shelves, source, scopes, ownerFolders }: {
  digest: Digest; shelves: Shelf[]; source: Source; scopes: Omit<SkillAt, "name">[]; ownerFolders: string[];
}) {
  const saved: SavedItem[] = [], dropped: string[] = [], places = shelves.map(row => row.place);
  const drop = (reason: string): never => { throw new OmpError(reason); };
  // Weak models repeat the sentence instead of its number. A copy to the letter is a pick too.
  const saidAt = (value: unknown) => digest.rows.find(row => row.ref && (row.ref === refOf(value, "o") || row.said?.text === string(value).trim()))?.said;

  for (const [at, op] of ops.notes.entries()) try {
    if (at >= notesMost) drop("too many notes in one run");
    const said = saidAt(op.sentence) ?? drop("no sentence has this number"), ref = refOf(op.replaces);
    const open = ref ? shelves.flatMap(({ place, lines }) => lines.flatMap(line => line.ref === ref ? { place, old: line.text } : []))[0] : undefined;
    const back = open && learnedLine(open.place, open.old) && linesOf(await readPlace(open.place)).includes(open.old) ? takesBack(open.old, said) : undefined;
    if (!back && said.request) drop("it asks for something and says nothing that lasts");
    if (back === "replace" && wasUndone(said.text)) drop("the owner took this back");
    const item = back ? await changeLine(open!.place, { action: back, old: open!.old, text: back === "replace" ? said.text : undefined }, source)
      : await keepSaid(said, placeFor(said.text, places, op.store), places, source);
    if (item) saved.push(item); else dropped.push("already saved");
  } catch (error) { dropped.push(reason(error)); }

  for (const [at, op] of ops.skills.entries()) try {
    if (at) drop("one skill a run");
    const place = scopes[0] ?? drop("skills are not open here");
    const picked = refs(op.steps, "c").flatMap(ref => digest.rows.find(row => row.ref === ref)?.step ?? []);
    const said = refs(op.said, "o").flatMap(ref => saidAt(ref) ?? []).filter(row => !row.request).slice(0, 3);
    // The order things ran in worked. Another one needs the owner's word for it.
    if (!said.some(row => orders.test(row.text))) picked.sort((a, b) => digest.rows.findIndex(row => row.step === a) - digest.rows.findIndex(row => row.step === b));
    const steps = picked.filter((step, index) => picked.findIndex(row => row.text === step.text) === index);
    if (steps.length < 2 || steps.length > 15 || !steps.some(step => step.kind === "Run")) drop("a skill needs a few steps that ran here");
    if (digest.turns.flatMap(turn => turn.tools).findLast(tool => tool.name === "bash")?.ok === false && !said.length) drop("the work did not end well, and the owner did not correct it");
    const request = requestFor(digest.turns, Math.min(...steps.map(step => step.turn))) ?? drop("nobody asked for this work");
    const known = digest.rows.map(row => row.said?.text ?? row.step!.text), wanted = skillName(string(op.name), request, known);
    const learned = skillsFor(scopes), fresh = writeSkill(steps, said, request);
    const same = learned.find(skill => sameSteps(skill.body, fresh.body)) ?? learned.find(skill => skill.name === string(op.name).trim().toLowerCase());
    if (same && ![...stepsIn(same.body)].some(step => stepsIn(fresh.body).has(step))) drop("another skill has this name");
    const name = same?.name ?? wanted ?? drop("no name for this skill"), text = same ? writeSkill(steps, said, request, same.body) : fresh;
    if (skillUndone(name, text.body)) drop("the owner took this skill back");
    const scope = scopes.find(row => same?.key.startsWith(row.scope)) ?? place;
    const item = await learnSkill({ ...scope, name }, { description: same?.description ?? text.description, body: text.body }, source, ownerFolders);
    if (item) saved.push(item); else dropped.push("already learned");
  } catch (error) { dropped.push(reason(error)); }
  return { saved, dropped };
}
const reason = (error: unknown) => error instanceof OmpError ? error.message : "it could not be written";
