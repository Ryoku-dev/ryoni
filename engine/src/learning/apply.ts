import type { LearnedScope, LearnedStore } from "../../../desktop/src/learning-api";
import { OmpError } from "../harness/omp/client";
import type { Digest } from "./digest";
import { control, covered, hasSecret, invented, quoted, restsOn, sameNote, tooPersonal, turned } from "./ground";
import { changeLine, learnedLine, linesOf, placeLimit, readPlace, wasUndone, type Place, type Source } from "./notes";
import type { RawOps, ReviewInput } from "./review";
import { learnSkill, skillsFor, type SkillAt } from "./skills";
import type { SavedItem } from "./state";

const most = { memory: 4, journal: 1, skills: 1 };
const noteMost = 300;
/** Room for learned lines in each store. The rest of the file stays free for the owner. */
const room: Record<LearnedStore, number> = { you: 2000, project: 3000, chat: 2000, bot: 2000, journal: Infinity };
/** A note about this one conversation: what somebody asked, or what is going on now. */
const passing = /\b(?:asked|is asking|wants to know|requested|inquired|wondered|currently|right now|at the moment|this (?:chat|conversation|session)|the assistant)\b/i;
const piped = /\b(?:curl|wget)\b[^\n]*\|\s*(?:sudo\s+)?(?:ba|z|fi|da)?sh\b/i;
const links = /https?:\/\/\S+|\b[\w-]+(?:\.[\w-]+)*\.(?:com|net|org|io|dev|app|co|ai|xyz|ru|cn|info|me|top)\b/gi;
const programs = /^(?:sudo|npm|npx|pnpm|yarn|bun|deno|node|python3?|pip3?|uv|git|gh|make|cargo|go|docker|podman|bash|sh|zsh|curl|wget|rm|ssh|scp|rsync|chmod|chown|eval|nc|pacman|yay|paru|apt|brew|systemctl)\s/;

export interface Shelf { place: Place; text: string; lines: { ref?: string; text: string }[]; full: boolean }

const ownSize = (place: Place, text: string) => linesOf(text).filter(line => learnedLine(place, line)).reduce((sum, line) => sum + line.length + 1, 0);

/** What a review sees of one store. Its own lines get a number, and only those can be changed. */
export async function shelf(place: Place): Promise<Shelf> {
  const text = await readPlace(place), all = linesOf(text), journal = place.store === "journal";
  const lines: Shelf["lines"] = [];
  let left = 4000, number = 0;
  for (const line of journal ? all.slice(0, 5) : [...all.filter(row => learnedLine(place, row)), ...all.filter(row => !learnedLine(place, row))]) {
    if ((left -= line.length) < 0) break;
    lines.push({ text: line, ref: !journal && learnedLine(place, line) ? `${place.store[0]}${++number}` : undefined });
  }
  return { place, text, lines, full: !journal && (ownSize(place, text) > room[place.store] * 0.8 || text.length > placeLimit(place) * 0.9) };
}
export const shelfInput = (shelves: Shelf[]): ReviewInput["notes"] => shelves.map(({ place, lines, full }) => ({ store: place.store, lines, full }));

/** The commands a skill tells an agent to run must be ones that ran here or that the owner named. */
function unknownCommand(body: string, known: string) {
  const fenced = [...body.matchAll(/```([\w-]*)\n([\s\S]*?)```/g)].filter(([, kind]) => /^(?:|sh|bash|shell|zsh|fish|console|terminal)$/.test(kind)).flatMap(([, , code]) => code.split("\n"));
  const inline = [...body.replace(/```[\s\S]*?```/g, "").matchAll(/`([^`\n]+)`/g)].map(match => match[1]).filter(code => programs.test(code));
  return [...fenced, ...inline].map(line => line.trim().replace(/^\$\s+/, "")).filter(line => line && !line.startsWith("#"))
    .flatMap(line => line.split(/\s*(?:&&|\|\||;|\|)\s*/)).map(part => part.split(/\s+/).filter(word => word !== "sudo" && !/^\w+=/.test(word) && !/^[<[{]/.test(word)).slice(0, 2).join(" "))
    .find(start => start && !known.includes(start.toLowerCase()));
}

const string = (value: unknown) => typeof value === "string" ? value : "";
const cleanNote = (value: unknown) => string(value).replace(/\s+/g, " ").replace(/^(?:[-*•]\s*)+/, "").trim();

/** Applies what is sound and drops the rest one by one. `dropped` says why, for tests and for the log of a trial. */
export async function applyOps(ops: RawOps, { digest, shelves, source, scopes, ownerFolders }: {
  digest: Digest; shelves: Shelf[]; source: Source; scopes: Omit<SkillAt, "name">[]; ownerFolders: string[];
}) {
  const saved: SavedItem[] = [], dropped: string[] = [], used = { memory: 0, journal: 0, skills: 0 };
  const drop = (reason: string): never => { throw new OmpError(reason); };
  const order = { remove: 0, replace: 1, add: 2 } as Record<string, number>;

  for (const op of [...ops.memory].sort((a, b) => (order[string(a.action)] ?? 2) - (order[string(b.action)] ?? 2))) try {
    const shelfOf = shelves.find(row => row.place.store === op.store) ?? drop(`store ${string(op.store) || "missing"} is not open here`);
    const { place } = shelfOf, evidence = string(op.evidence), text = cleanNote(op.text ?? op.note ?? op.content);
    const action = op.action === "replace" || op.action === "remove" ? op.action : "add";
    if (action !== "remove") {
      if (text.length < 8 || text.length > noteMost || control.test(text)) drop("the note is empty or too long");
      if (hasSecret(text)) drop("the note holds a secret");
      if (wasUndone(text)) drop("the owner took this back");
    }
    if (place.store === "journal") {
      if (action !== "add") drop("the journal only grows");
      if (++used.journal > most.journal) drop("one journal line a run");
      const proof = evidence.trim().replace(/^`|`$/g, "");
      if (!quoted(proof, digest.commands) && !(proof.length > 3 && digest.commands.some(command => command.endsWith(proof)))) drop("no finished tool call proves it");
      const known = [...digest.owner, ...digest.commands];
      if (invented(text, known) || covered(text, known) < 0.3) drop("the line says more than what was done");
      const line = text.replace(/^\d{4}-\d\d-\d\d:?\s*/, "").slice(0, 200), lines = linesOf(await readPlace(place));
      if (lines.slice(0, 10).some(row => sameNote(row.replace(/^- (?:\d{4}-\d\d-\d\d: )?/, ""), line))) drop("already in the journal");
      const item = await changeLine(place, { action: "add", text: `${new Date().toLocaleDateString("en-CA")}: ${line}` }, source);
      if (item) saved.push(item);
      continue;
    }
    if (++used.memory > most.memory) drop("too many notes in one run");
    const now = await readPlace(place), lines = linesOf(now);
    const ref = string(op.old).trim().replace(/^\[|\]$/g, "");
    const old = action === "add" ? undefined : shelfOf.lines.find(row => row.ref && (row.ref === ref || cleanNote(row.text) === cleanNote(ref)))?.text;
    if (action !== "add" && (!old || !lines.includes(old) || !learnedLine(place, old))) drop("only a line learning wrote can change");
    const others = lines.filter(line => line !== old && learnedLine(place, line));
    // Merging its own lines in a full store needs no new words from the owner, only the words already saved.
    const merge = shelfOf.full && action !== "add" && covered(action === "remove" ? old! : text, action === "remove" ? others : [old!, ...others]) >= 0.6 && (action === "remove" || !turned(text, [old!, ...others].join("\n")));
    if (!merge) {
      const proof = digest.owner.filter(row => quoted(evidence, [row]));
      if (!proof.length) drop("the owner did not say this");
      if (action !== "remove") {
        if (passing.test(text)) drop("it is about this conversation only");
        if (tooPersonal(text, proof[0])) drop("too personal to keep without being asked");
        if (!restsOn(text, proof)) drop("the note is not in the owner's words");
      }
    }
    if (action !== "remove" && lines.some(line => line !== old && sameNote(cleanNote(line), text))) drop("already saved");
    if (action === "add" && (ownSize(place, now) + text.length > room[place.store] || now.length + text.length + 4 > placeLimit(place))) drop("the store is full");
    const item = await changeLine(place, { action, old, text: action === "remove" ? undefined : text }, source);
    if (item) saved.push(item);
  } catch (error) { dropped.push(reason(error)); }

  for (const op of ops.skills) try {
    if (++used.skills > most.skills) drop("one skill a run");
    const name = string(op.name).trim().toLowerCase().replace(/[\s_]+/g, "-"), body = string(op.body), evidence = string(op.evidence).trim().replace(/^`|`$/g, "");
    const existing = skillsFor(scopes).find(skill => skill.name === name);
    const wanted = existing ? existing.key.split("/")[0].replace(/-.*/, "") : string(op.scope);
    const at = scopes.find(scope => scope.scope === wanted as LearnedScope) ?? scopes[0] ?? drop("skills are not open here");
    const worked = digest.tools.findLast(tool => tool.name === "bash")?.ok !== false;
    if (!quoted(evidence, digest.owner) && !(worked && quoted(evidence, digest.commands))) drop("no correction and no finished procedure proves it");
    if ((body.match(/^\s*(?:\d+[.)]|[-*])\s+\S/gm) ?? []).length < 2) drop("a skill needs steps");
    const known = [...digest.owner, ...digest.commands, existing?.body ?? ""].join("\n").toLowerCase();
    if (piped.test(body) || (body.match(links) ?? []).some(link => !known.includes(link.toLowerCase().replace(/[.,;:)`]+$/, "")))) drop("the skill names an address nobody here gave");
    const strange = unknownCommand(body, known);
    if (strange) drop(`the skill names a command that never ran: ${strange}`);
    const item = await learnSkill({ ...at, name }, { description: string(op.description).slice(0, 160), body }, source, ownerFolders);
    if (item) saved.push(item);
  } catch (error) { dropped.push(reason(error)); }
  return { saved, dropped };
}
const reason = (error: unknown) => error instanceof OmpError ? error.message : "it could not be written";

/** A note the agent saves during a turn: the same proof, from one message the owner typed in this conversation. */
export function checkSaid(note: string, owner: string[]) {
  if (hasSecret(note) || control.test(note)) throw new OmpError("Never save a password, token or key.");
  const message = restsOn(note, owner);
  if (tooPersonal(note, message ?? "")) throw new OmpError("Save something this personal only when the user asks you to remember it.");
  if (message === undefined) throw new OmpError("Save only what the user said here in one message, in their own words. Nothing was saved.");
}
