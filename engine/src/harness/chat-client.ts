import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import type { OmpCommand, OmpTodoPhase } from "../../../desktop/src/chat/chat-api";
import { harnessNames, type HarnessModel } from "../../../desktop/src/harness/harness-api";
import type { ProjectChatAccess } from "../../../desktop/src/model";
import type { ChatImageBlock } from "../chat-images";
import { exportChat } from "../chat/export";
import { maskSecrets } from "../secret-mask";
import { count, list, record, string, text as textContent, type Choice, type HarnessAdapter, type HarnessEvents, type HarnessRun, type HarnessStart, type ToolContent, type ToolResult } from "./adapter";
import { displayUserText } from "../chat/transcript";
import { branchTo, ChatWriter, copyChat, newChatId, readChat, renameChat, type ChatEntry } from "./chat-file";
import type { NativeSession } from "./chat-state";
import { goalRunner, goalTool, goalWaits, goalWrapUp, guessWait, longestWait, type GoalStore } from "./goal";
import { handover } from "./handover";
import { OmpDisconnected, OmpError, type OmpClient, type OmpFrame } from "./omp/client";
import { limitEnds, limitGuessed, readableFailure } from "./process";
import { offerTools, type OfferedTool } from "./tool-server";

export interface ChatClientOptions {
  chat: { id: string; path: string; cwd: string; title?: string };
  model?: Choice & { name?: string };
  effort?: string;
  access?: ProjectChatAccess;
  /** Where a chat with no project works, when it has one. The chat itself still has no project. */
  workdir?: string;
  instructions: string;
  builtins?: HarnessStart["builtins"];
  only?: string[];
  persona?: boolean;
  kind?: HarnessStart["kind"];
  plan?: HarnessStart["plan"];
  assigned?: boolean;
  /** Where this chat keeps its goal. Without it, the chat has none. */
  goal?: GoalStore;
  /** The typed part of a bot turn, before the worker brief or history is added. */
  ownerText?: string | (() => string);
  /** Oni Helper's one-off chat: nothing saved, and the harness refuses to start otherwise. */
  ephemeral?: boolean;
  /** Stops a harness that is still starting. */
  signal?: AbortSignal;
  skills?: string[];
  models: () => HarnessModel[];
  native?: NativeSession;
  remember: (native: NativeSession | undefined, chatId: string) => void;
  commands?: OmpCommand[];
}

type Block = { type: "text"; text: string } | { type: "thinking"; thinking: string } | { type: "toolCall"; id: string; name: string; arguments: Record<string, unknown> };
type Reply = { id: string; blocks: Block[]; keys: Map<string, number>; at: number };
type Tool = { name: string; result?: ToolResult };
type Turn = { resolve: () => void; reject: (error: Error) => void };
type SideQuestion = { id: string; question: string; answer: string; status: string; followUps: { question: string; answer: string; status: string }[] };

const ownTool = (name: string) => /^mcp__ryoni__(\w+)$/.exec(name)?.[1] ?? /(?:^|__|_|\.)(ryoni_(?:(?!ryoni_)\w)+)$/.exec(name)?.[1];
const plain = (value: string) => [{ type: "text", text: value }];
const answering = "Answer the question about this conversation in a few sentences. Do not continue its work, run commands or change anything.";

/** Chats of this engine, so an answer for one can end another's wait on a guess for the same model. */
const waiters = new Set<{ lane: () => string; wake: () => void }>();

/** Runs any harness behind the same requests and frames OMP has, so chats, bots, tasks, tools and approvals need no second path.
 *  Ryoni writes the chat itself. What the harness saves on its own is only used to resume faster. */
export async function openChatClient(adapter: HarnessAdapter, options: ChatClientOptions): Promise<OmpClient> {
  const name = harnessNames[adapter.id];
  let chat = options.chat, native = options.native, model = options.model, effort = options.effort, commands = options.commands ?? [];
  let writer = new ChatWriter(chat.path, chat);
  const listeners = new Set<(frame: OmpFrame) => void>();
  const asking = new Map<string, (frame?: OmpFrame) => void>();
  const calls = new Map<string, (result: ToolResult) => void>();
  const approved = new Set<string>();
  const tools = new Map<string, Tool>();
  const questions: SideQuestion[] = [];
  const sides = new Map<string, HarnessRun>();
  let offered: OfferedTool[] = [];
  let steering: string[] = [], followUp: string[] = [], heard: string[] = [];
  /** Heard messages written since the last answer began. They stand after the answer they were sent into. */
  let heardLast = 0;
  let todos: OmpTodoPhase[] = [];
  let totals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 }, context: { tokens?: number; contextWindow?: number } = {};
  let spent: Record<string, number> | undefined, routed: string | undefined;
  let reply = undefined as Reply | undefined, run: HarnessRun | undefined, starting: Promise<HarnessRun> | undefined, turn: Turn | undefined;
  let streaming = false, stopping = false, closedHere = false, pendingNote = "", saving = Promise.resolve(), stale = false, goalOffered = false, goalKnown = false, unread = false, finishing = Promise.resolve();
  let settle = () => {};
  // The owner's message being answered, and the wait for a limit it met.
  let owed: { said: string; images: ChatImageBlock[] } | undefined, limit: { since: number; from: number; tries: number; timer?: ReturnType<typeof setTimeout> } | undefined;
  let guessed = false;
  const closed = new Promise<void>(resolve => { settle = resolve; });

  const emit = (frame: OmpFrame) => { for (const listener of listeners) listener(frame); };
  const save = (task: () => Promise<unknown>) => saving = saving.then(task).then(() => undefined, () => { emit({ type: "notice", message: "Ryoni could not save the latest part of this chat." }); });
  // Ryoni's own word to a running goal travels as steering, but it is not the owner's.
  const queued = () => [...heard, ...steering].filter(said => said !== goalWrapUp);
  const queue = () => emit({ type: "queue_update", steering: queued(), followUp: [...followUp] });
  const info = () => options.models().find(row => row.id === model?.id && row.provider === model.provider);

  const goals = goalRunner(name, () => emit({ type: "goal_updated", goal: goals.value ?? null }),
    options.goal && { ...options.goal, save: goal => options.goal!.save(goal, chat.id) });
  const toolServer = await offerTools({
    tools: () => goals.active || goalKnown ? [...offered, goalTool] : offered,
    call: (tool, input, signal) => tool === goalTool.name ? Promise.resolve(goals.call(input, queued().length + followUp.length > 0)) : new Promise(resolve => {
      const id = randomUUID();
      calls.set(id, result => { calls.delete(id); resolve(result); });
      signal.addEventListener("abort", () => { if (calls.delete(id)) { emit({ type: "host_tool_cancel", id: randomUUID(), targetId: id }); resolve({ content: [], isError: true }); } }, { once: true });
      emit({ type: "host_tool_call", id, toolName: tool, arguments: input });
    }),
  }, adapter.id === "ryoni");

  /** Writes the reply so far, with the results of its tools right after it, as OMP does. */
  function flush(stopReason?: "stop" | "aborted" | "error") {
    const current = reply;
    if (!current) return;
    reply = undefined;
    const blocks = current.blocks.filter(block => block.type === "toolCall" || (block.type === "text" ? block.text : block.thinking).trim());
    // The live frame carries what the step used, as OMP's does, so a goal's token and money limits can count it.
    const tally = { input: spent?.input ?? 0, output: spent?.output ?? 0, cacheRead: spent?.cacheRead ?? 0, cacheWrite: spent?.cacheWrite ?? 0 };
    const usage = { ...tally, totalTokens: tally.input + tally.output + tally.cacheRead + tally.cacheWrite, cost: { total: spent?.cost ?? 0 } };
    if (!options.ephemeral || !stopReason || stopReason === "stop")
      emit({ type: "message_end", messageId: current.id, message: { role: "assistant", content: current.blocks, ...(spent ? { usage } : {}), ...(routed ? { responseModel: routed } : {}) } });
    // A stopped reply is kept even with no words in it: it is what marks the turn as stopped.
    if (!blocks.length && stopReason !== "aborted") return;
    heardLast = 0;
    const used = spent, served = routed;
    spent = undefined; routed = undefined;
    const message = { role: "assistant", content: blocks, api: "ryoni", provider: adapter.id, model: model?.id ?? "default", ...(served ? { responseModel: served } : {}), timestamp: current.at,
      stopReason: stopReason ?? (blocks.some(block => block.type === "toolCall") ? "toolUse" : "stop"),
      usage: { input: used?.input ?? 0, output: used?.output ?? 0, cacheRead: used?.cacheRead ?? 0, cacheWrite: used?.cacheWrite ?? 0,
        totalTokens: (used?.input ?? 0) + (used?.output ?? 0) + (used?.cacheRead ?? 0) + (used?.cacheWrite ?? 0), cost: { total: used?.cost ?? 0 } } };
    const results = blocks.flatMap(block => {
      if (block.type !== "toolCall") return [];
      const result = tools.get(block.id)?.result ?? { content: textContent("Stopped before it finished."), isError: true };
      tools.delete(block.id);
      return [{ role: "toolResult", toolCallId: block.id, toolName: block.name, content: result.content, isError: !!result.isError,
        ...(result.details ? { details: result.details } : {}), timestamp: Date.now() }];
    });
    save(async () => { for (const item of [message, ...results]) await writer.message(item); });
  }

  /** Kept in the chat file for the record. The transcript, titles, recall and learning read only real messages. */
  const unseen = (content: string) => writer.append("custom_message", { customType: "ryoni-goal", content, display: false });

  /** What was sent during an answer belongs after it, not in the middle of a sentence. */
  function writeHeard() {
    const count = heard.length - (run?.pendingSteering?.().length ?? 0);
    if (count <= 0) return;
    flush();
    for (const said of heard.splice(0, count)) {
      if (said === goalWrapUp) { save(() => unseen(said)); continue; }
      const message = { role: "user", content: plain(said), attribution: "user", timestamp: Date.now() };
      heardLast++;
      save(() => writer.message(message));
      emit({ type: "message_end", message });
    }
    queue();
  }

  function current(): Reply {
    // Everything a step called has come back, so what follows is the next step.
    if (reply?.blocks.some(block => block.type === "toolCall") && reply.blocks.every(block => block.type !== "toolCall" || tools.get(block.id)?.result)) flush();
    const next = reply ?? { id: randomUUID(), blocks: [], keys: new Map(), at: Date.now() };
    reply = next;
    return next;
  }

  function block(kind: "text" | "thinking", key: string) {
    const owner = reply?.keys.has(`${kind}:${key}`) ? reply : current();
    let index = owner.keys.get(`${kind}:${key}`);
    if (index === undefined) {
      index = owner.blocks.push(kind === "text" ? { type: "text", text: "" } : { type: "thinking", thinking: "" }) - 1;
      owner.keys.set(`${kind}:${key}`, index);
      emit({ type: "message_update", messageId: owner.id, message: { role: "assistant" }, assistantMessageEvent: { type: `${kind}_start`, contentIndex: index } });
    }
    return { owner, index, value: owner.blocks[index] as Extract<Block, { type: "text" | "thinking" }> };
  }

  function dismiss() {
    for (const [id, answer] of [...asking]) { answer(); emit({ type: "extension_ui_request", id: randomUUID(), method: "cancel", targetId: id }); }
  }

  function request(frame: Omit<OmpFrame, "id" | "type">) {
    return new Promise<OmpFrame | undefined>(resolve => {
      const id = randomUUID();
      asking.set(id, answer => { asking.delete(id); resolve(answer); });
      emit({ ...frame, type: "extension_ui_request", id });
    });
  }

  function reclaimSteering() {
    const pending = run?.pendingSteering?.(true);
    if (pending?.length) steering.unshift(...heard.splice(-pending.length).filter(said => said !== goalWrapUp));
  }

  async function finish(result: { error?: string; aborted?: boolean }) {
    if (!streaming) return;
    dismiss();
    // Stop before the first word: there is no reply yet to carry the mark.
    if (result.aborted && stopping && !reply) current();
    flush(result.aborted ? "aborted" : result.error !== undefined ? "error" : "stop");
    reclaimSteering();
    writeHeard();
    tools.clear();
    guessed = limitGuessed(result.error);
    if (!result.error && !result.aborted) for (const other of [...waiters]) if (other !== waiter && other.lane() === lane()) other.wake();
    const more = !result.aborted && !result.error && !stopping && (steering.length || followUp.length);
    const goal = goals.settled({ ...result, stopping, more: !!more });
    if (goal.done) { const data = goal.done; save(() => writer.append("custom", { customType: "ryoni-goal-done", data })); }
    await saving;
    const { leaf } = await readChat(chat.path);
    // A message its session never got stays ahead of that mark, so the next turn hands it over.
    if (native && !unread) { native = { ...native, upTo: leaf }; options.remember(native, chat.id); }
    if (more) {
      const next = steering.length ? steering.splice(0).join("\n\n") : followUp.shift()!;
      queue();
      await deliver(next, []).catch(error => finish({ error: error instanceof Error ? error.message : undefined }));
      return;
    }
    if (result.error !== undefined && !result.aborted && !stopping && !goal.held && waitForLimit(result.error)) return;
    limit = undefined;
    streaming = false;
    const waiting = turn;
    turn = undefined;
    emit({ type: "session_settled" });
    // The goal's own row says what went wrong and when it tries again.
    if (goal.held) waiting?.resolve();
    else if (result.aborted) waiting?.reject(new OmpError(`${name} stopped this turn.`));
    else if (result.error !== undefined) waiting?.reject(options.ephemeral ? new Error(result.error) : new OmpError(readableFailure(name, result.error)));
    else waiting?.resolve();
  }

  /** An owner's chat waits out a limit that ends soon and then goes on, the way a goal does. The turn stays open, so Stop ends the wait. */
  function waitForLimit(error: string) {
    const now = Date.now(), { since, tries } = limit ?? { since: now, tries: 0 };
    const end = limitGuessed(error) ? now + guessWait(tries) : limitEnds(error, now);
    if (!options.goal || !owed || !end || end > since + longestWait) return false;
    const at = limitGuessed(error) ? end : Math.max(end, now + goalWaits.limits[Math.min(tries, goalWaits.limits.length - 1)]);
    limit = { since, from: now, tries: tries + 1, timer: setTimeout(retryNow, at - now) };
    emit({ type: "notice", message: "Waiting for the model", retryAt: at, limit: readableFailure(name, error) });
    return true;
  }

  /** The wait is over: its time came, the owner said so, or the model answered another chat. */
  function retryNow() {
    if (!limit?.timer) { if (goals.value?.retryAt) goOn(); return; }
    clearTimeout(limit.timer);
    limit.timer = undefined;
    const ms = Date.now() - limit.from;
    save(() => writer.append("custom", { customType: "ryoni-waited", data: { ms } }));
    emit({ type: "notice" });
    deliver("", [], "limit").catch(failure => events.end({ error: failure instanceof Error ? failure.message : undefined }));
  }
  const lane = () => [adapter.id, model?.provider, model?.id].join("/");
  const waiter = { lane, wake: () => { if (guessed) retryNow(); } };
  waiters.add(waiter);

  const events: HarnessEvents = {
    step: writeHeard,
    native(id, file) { if (native?.id !== id || native.file !== file) { native = { id, file: file ?? native?.file, upTo: native?.upTo ?? null }; options.remember(native, chat.id); } },
    delta(kind, key, delta) {
      if (!delta || !streaming) return;
      const { owner, index, value } = block(kind, key);
      if (value.type === "text") value.text = maskSecrets(value.text + delta); else value.thinking = maskSecrets(value.thinking + delta);
      emit({ type: "message_update", messageId: owner.id, message: { role: "assistant" }, assistantMessageEvent: { type: `${kind}_delta`, contentIndex: index, delta } });
    },
    block(kind, key, whole) {
      if (!streaming || (!whole && !reply?.keys.has(`${kind}:${key}`))) return;
      const { owner, index, value } = block(kind, key);
      if (value.type === "text") value.text = whole || value.text; else value.thinking = whole || value.thinking;
      emit({ type: "message_update", messageId: owner.id, message: { role: "assistant" },
        assistantMessageEvent: { type: `${kind}_end`, contentIndex: index, content: value.type === "text" ? value.text : value.thinking } });
    },
    retried() {
      // A reply that already called a tool is a finished step: the failed try wrote nothing after it.
      if (!streaming || !reply || reply.blocks.some(block => block.type === "toolCall")) return;
      for (const [index, block] of reply.blocks.entries()) {
        if (block.type === "toolCall") continue;
        const kind = block.type;
        if (block.type === "text") block.text = ""; else block.thinking = "";
        // A block's start empties it in the window. An empty block is never saved.
        emit({ type: "message_update", messageId: reply.id, message: { role: "assistant" }, assistantMessageEvent: { type: `${kind}_start`, contentIndex: index } });
      }
    },
    toolStart(tool) {
      if (!streaming) return;
      const shown = ownTool(tool.name) ?? tool.name;
      if (tools.has(tool.id)) {
        // Some harnesses name a tool first and send what it was given afterwards.
        const known = reply?.blocks.find(item => item.type === "toolCall" && item.id === tool.id);
        if (known?.type === "toolCall") known.arguments = tool.args;
      } else {
        current().blocks.push({ type: "toolCall", id: tool.id, name: shown, arguments: tool.args });
        tools.set(tool.id, { name: shown });
        goals.worked(shown);
      }
      emit({ type: "tool_execution_start", toolCallId: tool.id, toolName: shown, args: tool.args });
    },
    toolUpdate(id, output) {
      const tool = tools.get(id);
      if (tool) emit({ type: "tool_execution_update", toolCallId: id, toolName: tool.name, partialResult: { content: textContent(output) } });
    },
    toolEnd(id, result) {
      const tool = tools.get(id);
      if (!tool || tool.result) return;
      tool.result = result;
      emit({ type: "tool_execution_end", toolCallId: id, toolName: tool.name, isError: !!result.isError, result: { content: result.content, details: result.details, isError: !!result.isError } });
    },
    usage(usage) {
      spent ??= {};
      routed = usage.routed ?? routed;
      for (const key of ["input", "output", "cacheRead", "cacheWrite", "cost"] as const) {
        totals[key] += usage[key] ?? 0;
        spent[key] = (spent[key] ?? 0) + (usage[key] ?? 0);
      }
      context = { tokens: usage.context ?? context.tokens, contextWindow: usage.window ?? context.contextWindow ?? info()?.context };
      // Cached input is left out, as OMP leaves it out: it is the same words read again.
      const over = goals.spend((usage.input ?? 0) + (usage.cacheWrite ?? 0) + (usage.output ?? 0));
      if (over === "stop") void interrupt();
      else if (over && run?.steer) {
        heard.push(goalWrapUp);
        void run.steer(goalWrapUp).catch(() => { const at = heard.indexOf(goalWrapUp); if (at >= 0) heard.splice(at, 1); });
      }
    },
    subagent(type, payload) { emit({ type, payload }); },
    commands(next) { commands = next; emit({ type: "available_commands_update", commands }); },
    todos(phases) { todos = phases; emit({ type: "tool_execution_end", toolName: "todo", result: { details: { phases } } }); },
    status(message) { emit({ type: "notice", message }); },
    compacted(manual, result) {
      // A quiet line in the chat says it happened, and it stays when the chat is opened again.
      save(() => writer.append("custom", { customType: "ryoni-compacted", data: { manual } }));
      emit({ type: manual ? "manual_compaction_end" : "auto_compaction_end", result });
    },
    async approve({ title, detail, lasting }) {
      const tool = ownTool(title) ?? title;
      if (approved.has(tool)) return "always";
      const options = ["Approve Once", ...(lasting === false ? [] : ["Approve for This Chat"]), "Deny"];
      const answer = await request({ method: "select", approval: true, title: `Allow tool: ${tool}`, message: detail ? `Arguments: ${detail}` : undefined, options });
      if (answer?.value === "Approve for This Chat") { approved.add(tool); return "always"; }
      return answer?.value === "Approve Once" ? "once" : "deny";
    },
    async ask(title, asked) {
      const answer = await request({ method: "ask", title, questions: asked });
      return answer && !answer.cancelled && Array.isArray(answer.answers) ? answer.answers as Awaited<ReturnType<HarnessEvents["ask"]>> : undefined;
    },
    end(result) { finishing = finishing.then(() => finish(stopping ? { aborted: true } : result)).catch(() => undefined); },
    closed(reason) {
      // stopRun clears the handle before closing it, including during a model change.
      // During startup an adapter closes its child before rejecting. Let the
      // rejection carry the actual error instead of reporting an unexpected exit.
      if (options.ephemeral && !run && starting) {
        void starting.then(() => events.closed(reason), () => {});
        return;
      }
      if (!run && !starting) return;
      run = undefined;
      starting = undefined;
      if (streaming) events.end(stopping ? { aborted: true } : { error: reason ?? `${name} closed unexpectedly.` });
    },
  };

  const launch = (resume?: string, spent?: number) => adapter.start({ cwd: options.workdir ?? chat.cwd, resume, spent, model, effort, access: options.access, instructions: options.instructions,
    builtins: options.builtins ?? "all", only: options.only, persona: options.persona, kind: options.kind, plan: options.plan, goal: () => goals.active, assigned: options.assigned, ephemeral: options.ephemeral, strict: options.ephemeral, signal: options.signal, tools: toolServer, skills: options.skills ?? [] }, events);

  /** Starts the harness, or resumes its own session for this chat, and works out what it has not seen yet. */
  async function ready() {
    // The goal's tool is there from the first goal on: a model that used it calls it again later, and gets an answer
    // instead of "not found". A harness reads its tools when it starts.
    goalKnown ||= goals.active;
    if (stale || run?.stale?.() || run && goalOffered !== goalKnown) { stale = false; await stopRun(); }
    if (run) return run;
    return run = await (starting ??= (async () => {
      const { entries, leaf, branch } = await readChat(chat.path);
      goalKnown ||= !!options.goal && branch.some(entry => entry.type.startsWith("custom") && String(entry.customType).startsWith("ryoni-goal"));
      goalOffered = goalKnown;
      const earlier = branch.filter(entry => entry.type === "message" || entry.type === "compaction");
      const seen = native?.upTo ? branch.findIndex(entry => entry.id === native!.upTo) : -1;
      const resume = native && native.upTo && seen >= 0 ? native : undefined;
      if (resume) try {
        const cost = branch.slice(0, seen + 1).map(entry => record(entry.message)).filter(message => message.provider === adapter.id)
          .reduce((sum, message) => sum + (count(record(record(message.usage).cost).total) ?? 0), 0);
        const opened = await launch(resume.id, cost);
        const since = branchTo(entries, leaf).slice(seen + 1).filter(entry => entry.type === "message" || entry.type === "compaction");
        pendingNote = handover(since, chat.id, true, opened.historyBytes);
        return opened;
      } catch (error) { if (closedHere || error instanceof OmpError && /not installed|not signed in/i.test(error.message)) throw error; }
      native = undefined;
      const opened = await launch();
      pendingNote = handover(earlier, chat.id, false, opened.historyBytes);
      return opened;
    })().finally(() => { starting = undefined; }));
  }

  async function stopRun() {
    const ending = run ?? await starting?.catch(() => undefined);
    run = undefined;
    await ending?.close().catch(() => undefined);
  }

  /** `hidden` is Ryoni going on by itself, with the goal or after a limit. The owner never sees it as a message. */
  async function deliver(said: string, images: ChatImageBlock[], hidden?: "goal" | "limit") {
    const at = Date.now();
    let typed = displayUserText(said);
    if (hidden === "limit") {
      typed = displayUserText(owed!.said);
      images = owed!.images;
      said = `Automatic note from Ryoni, not a message from the owner. A usage limit stopped your answer to the message below, and the limit is over. Go on from where you were: keep what is already done, and do not repeat it.\n\n${owed!.said}`;
    } else {
      owed = hidden ? undefined : { said, images };
      limit = undefined;
      goals.begin(hidden ? undefined : typed);
      if (hidden) said = goals.continuation();
    }
    // The harness is told what came before this message, so it has to be read before the message is written.
    const content = [...(said ? plain(said) : []), ...images];
    const write = () => {
      heardLast = 0;
      save(() => hidden ? unseen(said) : writer.message({ role: "user", content, attribution: "user", timestamp: at }));
      if (!hidden) emit({ type: "message_end", message: { role: "user", content, timestamp: at } });
      return saving;
    };
    // The message box is empty by now: a message no harness could take is kept here, where Retry finds it.
    const live = await ready().catch(async error => { unread = true; if (!hidden) await write(); throw error; });
    unread = false;
    await write();
    const note = [pendingNote, hidden ? "" : goals.note(displayUserText(said))].filter(Boolean).join("\n\n");
    pendingNote = "";
    if (stopping) throw new OmpError(`${name} stopped this turn.`);
    // Mention blocks and bot history can contain links written by a model. Only the typed part
    // names a page or asks for the panel.
    await live.send(note ? `${note}\n\n${said}` : said, images, (typeof options.ownerText === "function" ? options.ownerText() : options.ownerText) ?? (options.persona ? "" : hidden === "goal" ? goals.value?.objective ?? "" : typed));
  }

  async function begin(said: string, images: ChatImageBlock[] = [], hidden?: "goal") {
    if (closedHere) throw new OmpDisconnected(`${name} closed the connection.`);
    if (streaming) throw new OmpError(`${name} is already working in this chat.`);
    streaming = true;
    stopping = false;
    return new Promise<void>((resolve, reject) => {
      turn = { resolve, reject };
      emit({ type: "agent_start" });
      deliver(said, images, hidden).catch(error => events.end({ error: error instanceof Error ? error.message : undefined }));
    });
  }

  /** A turn nobody waits for. What goes wrong in it shows in the chat. */
  function restart(said: string) { void begin(said).catch(error => emit({ type: "notice", message: error instanceof OmpError ? error.message : undefined })); }

  /** The next round, or what the owner sent while the last one was failing. */
  function goOn() {
    if (streaming || closedHere || !goals.active) return;
    const waiting = steering.length ? steering.splice(0).join("\n\n") : followUp.shift();
    if (waiting !== undefined) { queue(); restart(waiting); return; }
    void begin("", [], "goal").catch(() => undefined);
  }

  async function interrupt() {
    if (!streaming) return;
    stopping = true;
    dismiss();
    if (limit?.timer) {
      clearTimeout(limit.timer);
      emit({ type: "notice" });
      events.end({ aborted: true });
      await finishing;
      stopping = false;
      return;
    }
    const live = run ?? await starting?.catch(() => undefined);
    await Promise.race([live?.interrupt().catch(() => undefined), new Promise(resolve => setTimeout(resolve, 5000))]);
    // A harness that does not answer is closed. Its session resumes on the next message.
    for (let wait = 0; streaming && wait < 40; wait++) await new Promise(resolve => setTimeout(resolve, 100));
    if (streaming) { await stopRun(); events.end({ aborted: true }); }
    await finishing;
    stopping = false;
  }

  async function steer(said: string) {
    if (!streaming && goals.active) { restart(said); return; }
    if (!streaming) throw new OmpError(`${name} is between turns. Send it as a message.`);
    // While it waits for a limit nothing runs that could read this, so it comes right after the answer.
    if (!run?.steer || limit?.timer) { steering.push(said); queue(); return; }
    heard.push(said);
    queue();
    if (await run.steer(said).then(() => true, () => false)) return;
    const at = heard.indexOf(said);
    if (at >= 0) { heard.splice(at, 1); steering.push(said); queue(); }
  }

  async function sideQuestion(question: string, recordId?: string) {
    const previous = questions.find(item => item.id === recordId);
    const entry: SideQuestion = previous ?? { id: randomUUID(), question, answer: "", status: "running", followUps: [] };
    const asked = previous ? { question, answer: "", status: "running" } : entry;
    if (previous) previous.followUps.push(asked); else questions.unshift(entry);
    const show = () => emit({ type: "btw_record", record: structuredClone(entry) });
    show();
    await saving;
    const { branch } = await readChat(chat.path);
    const done = (status: string) => { if (asked.status !== "running") return; asked.status = status; show(); void sides.get(entry.id)?.close(); sides.delete(entry.id);
      save(() => writer.append("custom", { customType: "ryoni-question", data: structuredClone(entry) })); };
    const none = async () => "deny" as const;
    const side = await offerTools({ tools: () => [], call: async () => ({ content: [], isError: true }) }, adapter.id === "ryoni");
    const quiet: HarnessEvents = { ...Object.fromEntries(Object.keys(events).map(key => [key, () => undefined])) as unknown as HarnessEvents, approve: none, ask: async () => undefined,
      delta(kind, _key, delta) { if (kind !== "text") return; asked.answer = maskSecrets(asked.answer + delta).slice(0, 24_000); emit({ type: "btw_delta", recordId: entry.id, delta }); },
      block(kind, _key, whole) { if (kind === "text" && whole && !asked.answer) { asked.answer = whole.slice(0, 24_000); show(); } },
      end(result) { if (result.error && !asked.answer) asked.answer = readableFailure(name, result.error); done(result.aborted ? "cancelled" : result.error ? "error" : "complete"); },
      closed(reason) { if (asked.status === "running" && !asked.answer) asked.answer = readableFailure(name, reason); done(asked.answer ? "complete" : "error"); side.stop(); } };
    void (async () => {
      const opened = await adapter.start({ cwd: chat.cwd, model, effort, instructions: answering, builtins: "none", persona: true, ephemeral: true, tools: side, skills: [] }, quiet);
      if (asked.status !== "running") { await opened.close(); return; }
      sides.set(entry.id, opened);
      const before = previous ? [{ question: entry.question, answer: entry.answer }, ...entry.followUps.slice(0, -1)].map(turn => `Earlier question: ${turn.question}\nYour answer: ${turn.answer}`).join("\n\n") : "";
      await opened.send([handover(branch, chat.id, false, opened.historyBytes), before, `Question: ${question}`].filter(Boolean).join("\n\n"), []);
    })().catch(error => { asked.answer = error instanceof OmpError ? error.message : readableFailure(name); done("error"); side.stop(); });
  }

  /** One answer from the chat's model that the chat never holds: no tools, no history, nothing saved. */
  async function compose(prompt: string) {
    const side = await offerTools({ tools: () => [], call: async () => ({ content: [], isError: true }) }, adapter.id === "ryoni");
    let text = "", over = false, opened: Awaited<ReturnType<typeof adapter.start>> | undefined;
    try {
      return await new Promise<string>((resolve, reject) => {
        const fail = (reason?: string) => reject(new OmpError(readableFailure(name, reason)));
        const timer = setTimeout(() => fail(), 90_000);
        const quiet: HarnessEvents = { ...Object.fromEntries(Object.keys(events).map(key => [key, () => undefined])) as unknown as HarnessEvents, approve: async () => "deny" as const, ask: async () => undefined,
          delta(kind, _key, delta) { if (kind === "text" && text.length < 4000) text += delta; },
          block(kind, _key, whole) { if (kind === "text" && whole && !text) text = whole.slice(0, 4000); },
          end(result) { clearTimeout(timer); if (text.trim() && !result.aborted) resolve(text); else fail(result.error); },
          closed(reason) { clearTimeout(timer); if (text.trim()) resolve(text); else fail(reason); } };
        void adapter.start({ cwd: chat.cwd, model, effort, instructions: "You write short texts for a developer's tools. Answer with the text asked for and nothing else.", builtins: "none", persona: true, ephemeral: true, tools: side, skills: [] }, quiet)
          .then(session => { opened = session; return over ? session.close() : session.send(prompt, []); }).catch(error => { clearTimeout(timer); reject(error instanceof OmpError ? error : new OmpError(readableFailure(name))); });
      });
    } finally { over = true; void opened?.close().catch(() => undefined); side.stop(); }
  }

  async function savedQuestions() {
    if (questions.length) return;
    const { entries } = await readChat(chat.path);
    for (const entry of entries.values()) if (entry.type === "custom" && entry.customType === "ryoni-question") {
      const value = record(entry.data) as unknown as SideQuestion, at = questions.findIndex(item => item.id === value.id);
      if (at >= 0) questions[at] = value; else questions.unshift(value);
    }
  }

  async function place(entryId: string | undefined) {
    const { entries, leaf } = await readChat(chat.path);
    if (!entryId) return { target: leaf };
    const entry = entries.get(entryId);
    if (!entry) throw new OmpError("This point in the chat is no longer available.");
    const message = record(entry.message);
    if (message.role !== "user") return { target: entry.id };
    const words = typeof message.content === "string" ? message.content : list(message.content).map(item => string(record(item).text) ?? "").join("\n");
    return { target: entry.parentId, editorText: words.trim() };
  }

  /** The harness's own session no longer matches the chat, so the next message starts a new one with the right history. */
  async function forget() { await stopRun(); native = undefined; options.remember(undefined, chat.id); }

  async function tree() {
    const { entries, leaf } = await readChat(chat.path);
    type Node = { entry: ChatEntry; children: Node[] };
    const nodes = new Map<string, Node>(), roots: Node[] = [];
    for (const entry of entries.values()) nodes.set(entry.id, { entry, children: [] });
    for (const node of nodes.values()) (node.entry.parentId ? nodes.get(node.entry.parentId)?.children ?? roots : roots).push(node);
    let at = leaf;
    while (at && entries.get(at)?.type !== "message") at = entries.get(at)?.parentId ?? null;
    return { tree: roots, leafId: at ?? undefined };
  }

  function activeSubagents() {
    if (!run?.subagents) throw new OmpError("This subagent has already stopped.");
    return run.subagents;
  }

  const requests: Record<string, (data: Record<string, unknown>) => unknown> = {
    get_state: () => ({ sessionId: chat.id, sessionFile: chat.path, sessionName: chat.title, model: model && { ...model, provider: model.provider }, todoPhases: todos,
      configuredThinkingLevel: effort ?? info()?.effort, thinkingLevels: info()?.efforts ?? [], isStreaming: streaming, isSettled: !streaming, queuedMessages: { steering: queued(), followUp }, goal: goals.value && { goal: goals.value } }),
    get_available_commands: () => ({ commands }),
    get_session_stats: () => ({ tokens: { ...totals, cost: undefined }, cost: totals.cost, contextUsage: context }),
    get_subagents: () => ({ subagents: run?.subagents?.list() ?? [] }),
    get_subagent_messages: data => ({ messages: run?.subagents?.messages(String(data.subagentId)) ?? [] }),
    steer_subagent: data => activeSubagents().steer(String(data.subagentId), String(data.message)),
    cancel_subagent: data => activeSubagents().cancel(String(data.subagentId)),
    get_last_assistant_text: async () => {
      await saving;
      const { branch: whole } = await readChat(chat.path);
      // A message heard while the answer was written stands after it, and the answer is still the answer.
      let end = whole.length;
      for (let left = heardLast; left > 0 && end > 0; end--) {
        const role = record(whole[end - 1]!.message).role;
        if (role === "user") left--; else if (role) break;
      }
      const branch = whole.slice(0, end);
      const from = branch.findLastIndex(entry => record(entry.message).role === "user");
      const last = branch.slice(from + 1).map(entry => record(entry.message)).filter(message => message.role === "assistant")
        .map(message => list(message.content).map(record).filter(item => item.type === "text").map(item => item.text).join("\n").trim()).findLast(Boolean);
      return { text: last ?? "" };
    },
    set_host_tools: data => {
      // The embedded SDK snapshots desktop tools when opening the session.
      if (run && adapter.id === "ryoni") stale = true;
      offered = list(data.tools) as OfferedTool[];
      return {};
    },
    set_model: data => {
      const next = { provider: String(data.provider), id: String(data.modelId) };
      const known = options.models().find(row => row.id === next.id && row.provider === next.provider);
      const nextEffort = string(data.thinkingLevel) ?? (known?.efforts?.includes(effort ?? "") ? effort : undefined);
      if (model?.id !== next.id || model.provider !== next.provider || effort !== nextEffort) stale = true;
      model = { ...next, name: known?.name };
      effort = nextEffort;
      context = { tokens: context.tokens, contextWindow: known?.context };
      return model;
    },
    set_thinking_level: data => { const level = string(data.level); if (level !== effort) stale = true; effort = level; return {}; },
    set_session_name: async data => {
      const title = string(data.name);
      if (!title) return {};
      chat = { ...chat, title };
      await writer.settled();
      if (await writer.exists()) await renameChat(chat.path, title);
      else {
        writer = new ChatWriter(chat.path, chat);
        await writer.open();
      }
      return {};
    },
    steer: data => steer(String(data.message)),
    retry_now: () => { retryNow(); return {}; },
    follow_up: data => {
      const said = String(data.message);
      // A goal has no "after this turn" the owner could mean: it goes on until it is done, so the round that runs reads it.
      if (streaming && goals.active && goals.value!.round) return steer(said);
      if (streaming) { followUp.push(said); queue(); } else restart(said);
      return {};
    },
    remove_queued_message: data => {
      if (data.queue === "steering" && run?.pendingSteering?.().includes(String(data.message))) reclaimSteering();
      const from = data.queue === "steering" ? steering : followUp, index = from.indexOf(String(data.message));
      if (index >= 0) { from.splice(index, 1); queue(); }
      return { removed: index >= 0 };
    },
    abort_and_restore_queue: async () => {
      goals.pause();
      reclaimSteering();
      const held = { steering: steering.map(text => ({ text })), followUp: followUp.map(text => ({ text })) };
      steering = []; followUp = [];
      await interrupt();
      queue();
      return held;
    },
    abort_and_deliver_queue: async () => {
      reclaimSteering();
      const next = [...steering, ...followUp];
      if (!streaming || !next.length) return { aborted: false };
      steering = []; followUp = [];
      await interrupt();
      queue();
      restart(next.join("\n\n"));
      return { aborted: true };
    },
    get_btw_history: async () => { await savedQuestions(); return { records: questions }; },
    btw: data => sideQuestion(String(data.question), string(data.recordId)),
    compose: async data => ({ text: await compose(String(data.prompt)) }),
    btw_cancel: async data => {
      const entry = questions.find(item => item.id === data.recordId), asked = entry?.followUps.at(-1) ?? entry;
      if (!entry || asked?.status !== "running") return {};
      asked.status = "cancelled";
      await sides.get(entry.id)?.close();
      sides.delete(entry.id);
      emit({ type: "btw_record", record: structuredClone(entry) });
      return {};
    },
    goal: data => {
      if (!options.goal) throw new OmpError("This conversation cannot have a goal.");
      const objective = string(data.objective);
      if (data.op === "create" && objective) goals.create(objective, count(data.token_budget));
      else if (data.op === "pause") goals.pause();
      else if (data.op === "drop") goals.drop();
      else if (data.op === "continue") goOn();
      else if (data.op === "resume") {
        if (!goals.value) throw new OmpError("This conversation has no goal to resume.");
        goals.resume();
        if (!data.arm) goOn();
      }
      return { goal: goals.value ?? null };
    },
    get_tree: tree,
    navigate_tree: async data => {
      const { target, editorText } = await place(string(data.entryId));
      await writer.moveTo(target);
      await forget();
      return { editorText };
    },
    fork: async data => {
      const { target, editorText } = await place(string(data.entryId));
      const id = newChatId(), path = join(dirname(chat.path), `${new Date().toISOString().replace(/[:.]/g, "-")}_${id}.jsonl`);
      await copyChat(chat.path, path, { id, cwd: chat.cwd, title: chat.title }, target);
      await stopRun();
      native = undefined;
      goals.leave();
      chat = { ...chat, id, path };
      writer = new ChatWriter(path, chat);
      totals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
      options.remember(undefined, id);
      return { editorText };
    },
    compact: async () => {
      if (streaming) throw new OmpError("Wait for the answer to finish before shortening this chat.");
      const live = run ?? await ready();
      if (!live.compact) throw new OmpError(`${name} cannot shorten a chat.`);
      await live.compact();
      await saving;
      return {};
    },
    clear_context: async () => { await writer.moveTo(null); await forget(); todos = []; context = {}; return {}; },
    export_html: async data => {
      await saving;
      await exportChat(chat.path, chat.cwd, String(data.outputPath));
      return {};
    },
  };

  async function request_<T>(type: string, data: Record<string, unknown> = {}): Promise<T> {
    if (closedHere) throw new OmpDisconnected(`${name} closed the connection.`);
    return (await requests[type]?.(data) ?? {}) as T;
  }

  async function runTurn(said: string, signal?: AbortSignal, images?: ChatImageBlock[]) {
    if (signal?.aborted) throw signal.reason;
    const stop = new Promise<never>((_resolve, reject) => signal?.addEventListener("abort", () => reject(signal.reason), { once: true }));
    const done = begin(said, images);
    done.catch(() => undefined);
    await Promise.race([done, stop]);
    return { local: false };
  }

  return {
    get pid() { return run?.pid; },
    request: request_,
    turn: runTurn,
    async prompt(said, signal, images) {
      await runTurn(said, signal, images);
      return (await request_<{ text: string }>("get_last_assistant_text")).text;
    },
    send(frame) {
      if (frame.type === "extension_ui_response" && frame.id) asking.get(frame.id)?.(frame);
      if (frame.type === "host_tool_result" && frame.id) calls.get(frame.id)?.({ ...record(frame.result), content: list(record(frame.result).content) as ToolContent[], isError: frame.isError === true });
    },
    async close() {
      if (closedHere) return;
      if (streaming) { stopping = true; flush("aborted"); }
      closedHere = true;
      clearTimeout(limit?.timer);
      waiters.delete(waiter);
      dismiss();
      toolServer.stop();
      await Promise.all([stopRun(), ...[...sides.values()].map(side => side.close().catch(() => undefined))]);
      await saving;
      turn?.reject(new OmpDisconnected(`${name} closed the connection.`));
      turn = undefined;
      streaming = false;
      settle();
    },
    closed,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  } satisfies OmpClient;
}
