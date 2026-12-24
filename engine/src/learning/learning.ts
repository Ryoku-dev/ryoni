import { homedir } from "node:os";
import { isChatChat } from "../../../desktop/src/chat/chat-kind";
import type { OmpTranscriptMessage } from "../../../desktop/src/chat/transcript-api";
import type { LearnedItem, LearningReply, LearningRequest } from "../../../desktop/src/learning-api";
import { doctorBotId, type Bot, type Thread } from "../../../desktop/src/model";
import { usesBotMemory } from "../bot-prompt";
import { findOmpChat } from "../chat/saved-chats";
import { composeTranscript, transcriptEntry } from "../chat/transcript";
import { readChat } from "../harness/chat-file";
import { chatHarness, harnessOf } from "../harness/chat-state";
import { limitEnds } from "../harness/process";
import { OmpError } from "../harness/omp/client";
import { projectNotes, readNotes, saveNotes } from "../shared-memory";
import { applyOps, keepSaid, notesMost, placeFor, shelf, shelfInput } from "./apply";
import { counts, digest, turnsOf, typedIn, typedPart, unread, type Turn } from "./digest";
import { askedToRemember, findSaid, hasSecret, sameNote, sentencesOf, takesBack, type Said } from "./ground";
import { finishedWork, ranHere, writeWork } from "./journal";
import { changeLine, learnedLine, linesOf, plainLine, readPlace, undoLine, wasUndone, type Place, type Source } from "./notes";
import { askModel, type Choice } from "./review";
import { archiveUnused, learnedSkills, skillAction, skillsFor, undoSkill, type SkillAt } from "./skills";
import { keepOwn, noteHeard, reviewed, saveState, state } from "./state";

/** What the server knows and this folder does not import. */
export interface LearningHost {
  bots(): { bots: Bot[]; threads: Thread[] };
  /** Conversations at work now, by key, with the provider each one is using. One that waits for a limit uses none. */
  busy(): Promise<{ key: string; provider?: string; waiting?: boolean }[]>;
  skillFolders(): Promise<string[]>;
}
interface Subject { source: Source; choice?: Choice; places: Place[]; scopes: Omit<SkillAt, "name">[]; turns: Turn[]; failed: boolean; /** What was finished since the owner's last message. */ work?: string }
interface Waiting { now?: boolean; turns?: Turn[] }

/** Tests shorten these and answer for the model. */
export const pace = { quiet: 15_000, idle: 10 * 60_000, limit: 90_000, messages: 10, idleMessages: 3, tools: 10 };
export const reviewer = { ask: askModel, last: undefined as { dropped: string[] } | undefined };

let host: LearningHost | undefined;
const queue = new Map<string, Waiting>();
let running: { key: string; source: Source; provider: string; abort: AbortController; job: Waiting } | undefined;
let quietFrom = 0, timer: ReturnType<typeof setTimeout> | undefined, closed = false;
// The last words typed, for a save that comes before the chat file has them.
const latest = new Map<string, { text: string; at: number }>(), askedAt = new Map<string, number>();
// "Remember that ..." in the owner's words, until the turn it came with has ended.
const owed = new Map<string, Said[]>();

// Bot and thread IDs can hold a colon, so the parts are split by something no ID has.
export const chatKey = (id: string) => `chat|${id}`;
export const botKey = (botId: string, threadId: string) => `bot|${botId}|${threadId}`;

/** The words just typed stand at the end like any other message, so the same rules clean them. */
const plus = (messages: OmpTranscriptMessage[], typed?: string): OmpTranscriptMessage[] => typed ? [...messages, { id: "latest", role: "user", text: typed, at: Date.now() }] : messages;

/** Everything a review needs to know about one conversation, or undefined where Ryoni does not learn. */
async function subject(key: string, typed?: string): Promise<Subject | undefined> {
  const [kind, id, threadId] = key.split("|"), row = state.chats[key];
  if (kind === "bot") {
    const { bots, threads } = host!.bots(), bot = bots.find(item => item.id === id), thread = threads.find(item => item.id === threadId && item.botId === id);
    if (!bot || !thread || bot.id === doctorBotId || !usesBotMemory(bot, "chat", true)) return;
    return { source: { botId: id, threadId }, choice: row?.model, places: [{ store: "bot", bot }, { store: "you" }], scopes: [],
      turns: turnsOf(plus(thread.messages, typed), message => !message.source && !message.taskId).filter(turn => turn.at >= (state.since ?? 0)), failed: !!thread.messages.at(-1)?.failed };
  }
  const own = chatHarness(id), entry = await findOmpChat(id).catch(() => undefined);
  if (!entry || own?.harness !== "ryoni" || (own as { plan?: boolean }).plan) return;
  const { branch } = await readChat(entry.path);
  const last = branch.findLast(item => (item.message as { role?: string } | undefined)?.role === "assistant")?.message as { stopReason?: string } | undefined;
  const messages = composeTranscript(branch.slice(-3000).flatMap((item, index) => transcriptEntry(item, id, index) ?? []), 1500);
  const chat = isChatChat({ local: entry.cwd === homedir(), harness: "ryoni" }), cwd = entry.cwd;
  return { source: chat ? { chatId: id } : { chatId: id, cwd }, choice: row?.model ?? own.model, turns: turnsOf(plus(messages, typed), typedIn(row), ranHere(branch)).filter(turn => turn.at >= (state.since ?? 0)), failed: last?.stopReason === "error" || last?.stopReason === "aborted",
    work: chat ? undefined : finishedWork(branch), places: chat ? [{ store: "you" }, { store: "chat" }] : [{ store: "you" }, { store: "project", cwd }, { store: "journal", cwd }],
    scopes: chat ? [{ scope: "chat" }] : [{ scope: "project", cwd }, { scope: "code" }] };
}

/** Which reviews are due, counted in the conversation itself so that a restart loses nothing. */
function due(key: string, { turns, scopes }: Subject, idle = false) {
  const { seen, failed, compacted, looked } = reviewed(key);
  const left = counts(unread(turns, seen.memory)).messages, messages = looked ? counts(unread(turns, looked)).messages : left, tools = scopes.length ? counts(unread(turns, seen.skill)).tools : 0;
  return { left, messages, tools, memory: messages - (failed?.memory ?? 0) >= pace.messages || idle && messages >= pace.idleMessages || !!compacted && messages > 0,
    skill: tools - (failed?.skill ?? 0) >= pace.tools };
}

/** The owner sent something. Whatever is being reviewed on the same provider steps aside for the answer. */
export function heard(key: string, text: string, provider?: string) {
  quietFrom = Date.now();
  if (typeof text !== "string" || !text.trim()) return;
  latest.set(key, { text, at: Date.now() });
  if (latest.size > 50) latest.delete(latest.keys().next().value!);
  if (askedToRemember(text)) askedAt.set(key, Date.now());
  const notes = sentencesOf(typedPart(text)).filter(said => said.ask);
  if (notes.length) owed.set(key, [...owed.get(key) ?? [], ...notes].slice(-notesMost));
  if (key.startsWith("chat|")) noteHeard(key, text);
  const row = reviewed(key);
  row.idleAt = undefined;
  if (running && (running.key === key || running.provider === (provider ?? row.model?.provider))) running.abort.abort("later");
  void saveState();
}

/** The owner said "remember that ...", so what the agent did not save in that turn is saved now. No model decides this. */
async function keepOwed(key: string, { source, places }: Subject) {
  const asks = owed.get(key) ?? [];
  owed.delete(key);
  for (const said of asks) await keepSaid(said, placeFor(said.text, places), places, source, askedAt.get(key))
    .catch(error => { state.lastError = error instanceof OmpError ? error.message : "Ryoni could not save what you asked it to remember."; });
}

const recent = 6;
const inTurn = (key: string, source: Source) => state.items.filter(item => item.kind === "memory" && item.action !== "remove" && item.at >= (latest.get(key)?.at ?? Infinity)
  && (source.chatId ? item.chatId === source.chatId : item.threadId === source.threadId)).length;
/** A note the agent saves during a turn. Its words only find the owner's own sentence, and that is what is saved. */
export async function saveSaid(key: string, note: string, messages: string[], places: Place[], source: Source, store?: string) {
  if (hasSecret(note)) throw new OmpError("Never save a password, token or key.");
  const said = findSaid(note, messages.slice(-recent)) ?? (() => { throw new OmpError("This saves only what the user said here as a fact or a preference, in their own sentence. Nothing was saved."); })();
  if (inTurn(key, source) >= notesMost) throw new OmpError("That is enough for one turn. Nothing more was saved.");
  const saved = await keepSaid(said, placeFor(said.text, places, store), places, source, askedAt.get(key));
  return saved ? `Saved in the user's words: "${said.text}". The user sees it here and can undo it.` : "This is already saved.";
}
/** Takes back a learned line, when the owner asked for that or gave it a new value. */
export async function dropSaid(note: string, messages: string[], places: Place[], source: Source) {
  for (const place of places) {
    const line = linesOf(await readPlace(place)).find(row => plainLine(row) === plainLine(note) || plainLine(row) === note);
    if (!line) continue;
    if (!learnedLine(place, line)) throw new OmpError("The user wrote this note by hand. Only they can remove it, in Settings, Memory.");
    // "Forget that" means the last thing saved in this chat.
    if (/^\W*(?:no\W+)?(?:please\s+)?(?:forget|remove|undo|delete)\s+(?:that|this|it)\W*$/i.test(messages.at(-1) ?? "") && state.items.findLast(item => item.chatId === source.chatId)?.after === line) {
      await changeLine(place, { action: "remove", old: line }, source);
      return "Removed.";
    }
    const said = messages.slice(-recent).flatMap(sentencesOf).findLast(row => takesBack(line, row)), back = said && takesBack(line, said);
    if (!back || back === "replace" && wasUndone(said.text)) throw new OmpError("The user did not ask to remove this note. Remove it only when they do.");
    await changeLine(place, { action: back, old: line, text: back === "replace" ? said.text : undefined }, source);
    return back === "replace" ? `Changed to the user's new words: "${said.text}".` : "Removed.";
  }
  throw new OmpError("No saved note reads exactly like that. Read them first.");
}

/** A turn ended and its answer is on screen. */
export async function settled(key: string, model?: Choice) {
  quietFrom = Date.now();
  if (!state.on || !host || key.startsWith("chat|") && harnessOf(key.slice(5)) !== "ryoni") return;
  const row = reviewed(key), choice = model ?? (key.startsWith("chat|") ? chatHarness(key.slice(5))?.model : undefined);
  row.at = Date.now();
  if (choice) row.model = { provider: choice.provider, id: choice.id };
  const now = await subject(key);
  if (now) await keepOwed(key, now);
  const journal = now?.places.find(place => place.store === "journal");
  if (now?.work && journal) await writeWork(now.work, journal, now.source).catch(() => undefined);
  if (!now || now.failed || state.chats[key] !== row) return;
  const next = due(key, now);
  row.idleAt = next.messages >= pace.idleMessages ? Date.now() + pace.idle : undefined;
  if (next.memory || next.skill) wait(key);
  await saveState();
}

/** The chat's memory of itself was shortened, so what was not reviewed yet should be. */
export function compacted(key: string) { if (state.on && state.chats[key]) state.chats[key].compacted = true; }

/** Clear starts a new topic in the same chat. What came before is kept aside for one review. */
export async function newTopic(key: string) {
  if (!state.on || !host || !state.chats[key]) return;
  const now = await subject(key);
  if (now && !now.failed && due(key, now).left) wait(key, { turns: now.turns });
}

function wait(key: string, job: Waiting = {}) {
  // One place in line per conversation. Turns kept aside from before a Clear are not dropped for a newer request.
  queue.set(key, { ...job, turns: job.turns ?? queue.get(key)?.turns });
  pump(job.now ? 0 : pace.quiet);
}
function pump(after = pace.quiet) {
  if (closed || running || !queue.size) return;
  clearTimeout(timer);
  timer = setTimeout(() => void next().catch(() => undefined), after).unref();
}

async function next() {
  if (closed || running || !state.on || !host) return;
  const busy = await host.busy(), early = Date.now() - quietFrom < pace.quiet;
  if (running || closed) return;
  for (const [key, job] of queue) {
    const provider = state.chats[key]?.model?.provider;
    // A chat that waits for a limit may stand there for an hour. Only its own review waits with it.
    if (!job.now && early || busy.some(row => row.key === key || !job.now && !row.waiting && provider && (row.provider ?? state.chats[row.key]?.model?.provider) === provider)) continue;
    queue.delete(key);
    await review(key, job);
    break;
  }
  pump();
}

async function review(key: string, job: Waiting) {
  const abort = new AbortController(), row = reviewed(key);
  // Held from here, so two reviews never start while this one is still reading its chat.
  running = { key, source: {}, provider: row.model?.provider ?? "", abort, job };
  let tried = { messages: 0, tools: 0 };
  try {
    const now = await subject(key);
    if (!now?.choice || now.failed && !job.turns && !job.now) return;
    if (job.turns) now.turns = job.turns;
    const ready = due(key, now, !!row.idleAt && row.idleAt <= Date.now());
    tried = ready;
    const all = !!job.now || !!job.turns;
    const want = { memory: ready.memory || all && ready.left > 0, skill: ready.skill || all && ready.tools > 0 };
    if (!want.memory && !want.skill) return;
    Object.assign(running, { source: now.source, provider: now.choice.provider });
    const turns = [want.memory && unread(now.turns, row.seen.memory), want.skill && unread(now.turns, row.seen.skill)].filter(list => !!list)
      .reduce((longest, list) => list.length > longest.length ? list : longest);
    const shelves = await Promise.all(now.places.filter(place => place.store !== "journal").map(shelf));
    const lines = shelves.flatMap(row => row.lines.map(line => plainLine(line.text))), known = (text: string) => wasUndone(text) || !want.skill && lines.some(line => sameNote(line, text));
    const read = (most: number) => digest(turns, most, { cwd: now.source.cwd, known });
    let list = read(24_000);
    const ask = () => reviewer.ask(now.choice!, window => {
      list = read(Math.min(24_000, window));
      let bodies = window < 32_768 ? 2000 : 8000;
      const skills = want.skill ? skillsFor(now.scopes).map(skill => ({ ...skill, body: (bodies -= skill.body.length) > 0 ? skill.body : "" })) : [];
      // What was only asked for says what the steps after it were about. A review of notes has no use for it.
      const rows = list.rows.filter(row => want.skill || row.said && !row.said.request || row.said && lines.some(line => takesBack(line, row.said!)));
      return { want, stores: shelves.map(row => row.place.store), rows: rows.map(row => ({ ref: row.ref, text: row.said?.text ?? `${row.step!.kind} \`${row.step!.text}\`` })), notes: shelfInput(shelves), skills };
    }, AbortSignal.any([abort.signal, AbortSignal.timeout(pace.limit)]));
    // With no sentence and no two steps to pick from there is nothing to ask a model.
    const some = want.memory && list.rows.some(row => row.said && row.ref) || want.skill && list.rows.filter(row => row.step).length > 1;
    // A plan or a free route that ran out says no again, and the owner's next message needs the request more.
    const ops = some ? await ask().catch(error => { if (abort.signal.aborted || /\b429\b|ran out of|rate limit|quota|usage limit/i.test(String(error?.message))) throw error; return ask(); }) : { notes: [], skills: [] };
    abort.signal.throwIfAborted();
    // The chat was deleted, or learning was turned off, while the model was thinking.
    if (!state.on || state.chats[key] !== row) return;
    const { saved, dropped } = await applyOps(want.memory ? ops : { ...ops, notes: [] }, { digest: list, shelves, source: now.source,
      scopes: want.skill ? now.scopes : [], ownerFolders: await host!.skillFolders().catch(() => []) });
    reviewer.last = { dropped };
    const end = turns.at(-1)?.ids.at(-1);
    if (want.memory) {
      // Weak models miss a plain fact now and then. What a review found nothing in is read once more, by the next one.
      const empty = !saved.some(item => item.kind === "memory");
      if (!empty) row.seen.memory = end; else if (row.looked) row.seen.memory = row.looked;
      row.looked = empty && end !== row.seen.memory ? end : undefined;
      row.compacted = row.idleAt = row.tries = undefined;
    }
    if (want.skill) row.seen.skill = end;
    row.failed = undefined;
    // A full store stops learning without a word, so Settings says it.
    state.lastError = dropped.find(line => line.includes(" is full. "));
  } catch (error) {
    // Put off for the owner's own message. The counters did not move, so nothing is lost.
    if (abort.signal.aborted) { if (abort.signal.reason === "later" && !queue.has(key)) queue.set(key, job); return; }
    row.failed = { memory: tried.messages, skill: tried.tools };
    row.compacted = undefined;
    // Nobody may write here again, so an idle chat is tried a few more times: when the limit is over, or after the same pause.
    row.tries = (row.tries ?? 0) + 1;
    row.idleAt = row.tries < 4 && tried.messages >= pace.idleMessages ? Math.max(Date.now() + pace.idle, limitEnds(String((error as Error)?.message)) ?? 0) : undefined;
    state.lastError = error instanceof OmpError ? error.message : "The last review did not finish in time.";
  } finally {
    running = undefined;
    await saveState();
  }
}

/** The owner's words in one conversation, for a note the agent saves during a turn. */
export async function saidIn(key: string) {
  const typed = latest.get(key)?.text, now = await subject(key, typed).catch(() => undefined);
  return (now?.turns ?? turnsOf(plus([], typed), () => true)).slice(-31).map(turn => turn.owner).filter(Boolean);
}

export async function saidInChat(id: string) {
  const entry = await findOmpChat(id).catch(() => undefined);
  const branch = entry ? (await readChat(entry.path)).branch : [];
  const messages = composeTranscript(branch.slice(-600).flatMap((item, index) => transcriptEntry(item, id, index) ?? []), 400);
  return turnsOf(plus(messages, latest.get(chatKey(id))?.text), typedIn(state.chats[chatKey(id)])).slice(-31).map(turn => turn.owner).filter(Boolean);
}

/** A deleted chat, thread or bot takes its counters and the excerpts in its records with it. Saved notes stay. */
export function forget(gone: (key: string) => boolean) {
  const keyOf = (item: LearnedItem) => item.chatId ? chatKey(item.chatId) : botKey(item.botId ?? "", item.threadId ?? "");
  const before = state.items.length;
  state.items = state.items.filter(item => !gone(keyOf(item)));
  const keys = [...new Set([...Object.keys(state.chats), ...queue.keys(), ...latest.keys(), ...owed.keys()])].filter(gone);
  for (const key of keys) { delete state.chats[key]; queue.delete(key); latest.delete(key); askedAt.delete(key); owed.delete(key); }
  if (running && gone(running.key)) running.abort.abort("gone");
  if (keys.length || before !== state.items.length) void saveState();
}
export const forgetChats = (ids: string[]) => forget(key => ids.some(id => key === chatKey(id)));
/** Bots and threads leave with a workspace change, not through a request of their own. */
export function forgetGoneBots() {
  if (!host || !Object.keys(state.chats).some(key => key.startsWith("bot|")) && !state.items.some(item => item.botId)) return;
  const { bots, threads } = host.bots(), here = new Set(threads.map(thread => botKey(thread.botId, thread.id))), known = new Set(bots.map(bot => bot.id));
  forget(key => key.startsWith("bot|") && (!here.has(key) || !known.has(key.split("|")[1])));
}

export function startLearning(to: LearningHost) {
  host = to;
  forgetGoneBots();
  let cleaned = 0;
  const tick = () => {
    if (!state.on) return;
    const now = Date.now();
    for (const [key, row] of Object.entries(state.chats)) if (row.idleAt && row.idleAt <= now && !queue.has(key) && running?.key !== key) wait(key);
    if (now - cleaned > 24 * 60 * 60_000) { cleaned = now; void archiveUnused().catch(() => undefined); }
  };
  tick();
  const every = setInterval(tick, 60_000).unref();
  return () => { closed = true; clearInterval(every); clearTimeout(timer); running?.abort.abort("closing"); };
}

const shown = ({ line: _line, own: _own, skill: _skill, undoneAt: _undoneAt, ...item }: typeof state.items[number]): LearnedItem => {
  const short = (text?: string) => text && text.length > 2000 ? `${text.slice(0, 2000)}…` : text;
  return { ...item, before: short(item.before), after: short(item.after) };
};
export const learnedIn = (chatId: string) => { const rows = state.items.filter(item => item.chatId === chatId && !item.undone).slice(-20); return rows.length ? rows.map(shown) : undefined; };
export function learnedByThread() {
  const found: Record<string, LearnedItem[]> = {};
  for (const item of state.items) if (item.threadId && !item.undone) (found[item.threadId] ??= []).push(shown(item));
  const rows = Object.entries(found).map(([id, items]) => [id, items.slice(-20)] as const);
  return rows.length ? Object.fromEntries(rows) : undefined;
}

function learningState(only: { chatId?: string; botId?: string } = {}): LearningReply {
  const items = state.items.filter(item => (!only.chatId || item.chatId === only.chatId) && (!only.botId || item.botId === only.botId)).slice(-100).reverse().map(shown);
  return { learning: { on: state.on, items, skills: learnedSkills(), lastError: state.lastError, ...(running ? { running: { chatId: running.source.chatId, botId: running.source.botId } } : {}) } };
}

function placeOf(item: LearnedItem): Place {
  if (item.store !== "bot") return { store: item.store as Place["store"], cwd: item.store === "project" || item.store === "journal" ? item.cwd : undefined };
  const bot = host?.bots().bots.find(row => row.id === item.botId);
  if (!bot) throw new OmpError("This bot is no longer available.");
  return { store: "bot", bot };
}

export async function learningRequest(request: LearningRequest): Promise<LearningReply> {
  try {
    switch (request.op) {
      case "learning-state": return learningState(request);
      case "learning-set": {
        if (request.on === true && !state.on) { state.since = Date.now(); state.lastError = undefined; }
        state.on = request.on === true;
        if (!state.on) { queue.clear(); running?.abort.abort("off"); }
        await saveState();
        return learningState();
      }
      case "learning-undo": {
        const item = state.items.find(row => row.id === request.id);
        if (!item || item.undone) throw new OmpError("There is nothing to undo here.");
        if (item.kind === "skill") await undoSkill(item); else await undoLine(placeOf(item), item);
        item.undone = true;
        item.undoneAt = Date.now();
        await saveState();
        return learningState();
      }
      case "learning-now": {
        if (!state.on) throw new OmpError("Learning is off.");
        const key = chatKey(String(request.chatId)), now = await subject(key);
        if (!now) throw new OmpError("Ryoni does not learn from this chat.");
        const ready = due(key, now);
        if (!ready.left && !ready.tools) throw new OmpError("There is nothing new to learn from in this chat.");
        wait(key, { now: true });
        return learningState();
      }
      case "learning-skill-read": case "learning-skill-save": case "learning-skill-archive": case "learning-skill-restore": case "learning-skill-delete": {
        const { name, scope, cwd } = request;
        const learningSkill = await skillAction(request.op.slice(15) as "read", { name, scope, cwd }, request.op === "learning-skill-save" ? request : {});
        return { ...learningState(), learningSkill };
      }
      case "learning-notes-save":
        if (request.store !== "chat" && request.store !== "journal") throw new OmpError("These notes could not be saved.");
        await saveNotes(request.cwd, request.text, request.store, request.expected);
        ownerSaved(request.store === "chat" ? "chat" : `journal:${request.cwd}`, request.text);
      // falls through
      case "learning-notes": return { learningNotes: [{ store: "chat", text: readNotes("chat") }, ...projectNotes("journal").map(note => ({ store: "journal" as const, ...note }))] };
    }
  } catch (error) {
    if (!(error instanceof OmpError)) throw error;
    return { ...learningState(), learningError: error.message };
  }
}

/** The owner saved a notes file by hand. */
export function ownerSaved(store: string, text: string) { keepOwn(store, text); void saveState(); }
