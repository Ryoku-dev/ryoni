import { controllerBotId, newThread, type Workspace } from "../../desktop/src/model";
import { failureSummary, flowFailed, flowStatus, isFlow, partsOf, type FlowTask, type TaskFlowRequest, type WorkspacePulse } from "../../desktop/src/task-flow-api";
import { assignmentFields, assignWorker } from "./bot-automation";
import { agentReply } from "./agent";
import { openBotHome } from "./bot-home";
import { botLiveStep, cancelBotLive, onBotLive, startBotLive } from "./bot-live";
import { approveConversationAction, onApprovalChange, pendingConversationApprovals } from "./conversation-approvals";
import { OmpError } from "./harness/omp/client";
import type { HostTool } from "./chat/host-tools";
import { maskSecrets } from "./secret-mask";
import type { openStore } from "./store";
import * as flow from "./task-flow";

type Store = Awaited<ReturnType<typeof openStore>>;
/** Controller's own turns about a task, separate from the bot's conversation. */
const controllerTurn = (taskId: string) => `flow-${taskId}`;

export function openTaskFlow(store: Store, active: Set<string>, work: (task: FlowTask, prompt: string) => Promise<boolean>) {
  const going = new Set<string>();
  const read = () => store.read().workspace;
  const save = (change: (ws: Workspace) => Workspace | undefined) => store.write(({ workspace }) => {
    const next = change(workspace);
    return { workspace: next === workspace ? undefined : next, result: undefined };
  });

  async function decide(kind: Exclude<flow.FlowStep["kind"], "work">, taskId: string) {
    const ws = read(), task = flow.flowTask(ws, taskId);
    const manager = ws.bots.find(bot => bot.id === controllerBotId);
    const id = controllerTurn(taskId);
    const live = startBotLive(id);
    active.add(id);
    try {
      if (!manager) throw new OmpError("Controller is missing from this workspace.");
      const prompt = kind === "assign" ? flow.assignPrompt(ws, task) : kind === "sum" ? flow.sumPrompt(ws, task)
        : flow.checkPrompt(task);
      const thread = { ...newThread(manager.id), id };
      const text = await flow.decisionReply(kind, async retry => {
        live.signal.throwIfAborted();
        const context = kind === "sum" ? "Give the owner the final result."
          : "Return one JSON object matching the requested schema. No commentary, links, or markdown outside the object.";
        const input = retry ? `The last reply could not be used. Give only the response requested below, without using any tools.\n\n${prompt}` : prompt;
        const reply = await agentReply(manager, ws.preferences.sharedModel, thread, input, false, undefined, undefined, live,
          false, false, undefined, { context, interactiveHost: false, desktop: false });
        return reply.text;
      });
      live.signal.throwIfAborted();
      if (kind === "check") await save(next => flow.applyCheck(next, taskId, text));
      else if (kind === "sum") await save(next => flow.applySum(next, taskId, text));
      else {
        const hired = await store.write(({ workspace }) => {
          // The owner may have stopped it or chosen a bot by hand while Controller was thinking.
          if (flow.flowTask(workspace, taskId).flow.stage !== "assign") return { result: [] };
          return flow.applyAssign(workspace, taskId, text);
        });
        for (const botId of hired) await openBotHome(botId);
      }
    } catch (cause) {
      const reason = cause instanceof OmpError ? cause.message : "Controller could not finish this step. Check its model, then try again.";
      await save(next => flow.failStep(next, taskId, reason, live.signal.aborted));
    } finally {
      active.delete(id);
      live.finish();
    }
  }

  async function launch(step: flow.FlowStep) {
    const { taskId, kind } = step;
    if (kind !== "work") {
      await decide(kind, taskId);
      going.delete(taskId);
      queueMicrotask(tick);
      return;
    }
    const ws = read(), task = flow.flowTask(ws, taskId);
    try {
      if (await work(task, flow.workPrompt(ws, task))) return; // ended() releases a running turn.
    } catch {
      const question = "The bot could not start. Check its project folder and model, then try again.";
      await save(next => {
        const row = next.tasks.find(item => item.id === taskId);
        if (!row || !isFlow(row) || row.flow.stage !== "ready" || row.botId !== task.botId) return;
        const failed = flow.moveFlow(row, "ask", { question, answer: undefined }, { kind: "failed", botId: row.botId, text: question });
        return { ...next, tasks: next.tasks.map(item => item === row ? failed : item) };
      });
    }
    going.delete(taskId);
  }

  function tick() {
    for (const step of flow.dueSteps(read(), going)) {
      going.add(step.taskId);
      void launch(step).catch(() => { going.delete(step.taskId); console.error("Ryoni could not save a task step."); });
    }
  }

  return {
    tick,
    recover: () => save(ws => {
      const adopted = flow.adoptTasks(ws) ?? ws;
      return flow.recoverFlows(adopted) ?? adopted;
    }),
    /** The bot's turn ended. Returns the workspace with the result filed. */
    report: flow.applyReport,
    ended(taskId: string) { going.delete(taskId); tick(); },
    async handle(request: TaskFlowRequest, ownerText = request.op === "task-create" ? request.text : "") {
      let taskId = "taskId" in request ? request.taskId : undefined;
      const stopping: string[] = [];
      switch (request.op) {
        case "task-create": taskId = await store.write(({ workspace }) => flow.createFlow(workspace, request, ownerText)); break;
        case "task-answer": await save(ws => flow.answerFlow(ws, request.taskId, request.text)); break;
        case "task-resume": await save(ws => flow.resumeFlow(ws, request.taskId)); break;
        case "task-done": await save(ws => flow.closeFlow(ws, request.taskId)); break;
        case "task-assign": await save(ws => flow.assignFlow(ws, request.taskId, request.botId)); break;
        case "task-seen": await save(ws => {
          const task = ws.tasks.find(row => row.id === request.taskId);
          if (!task?.flow) return;
          const hide = request.hideFromChat && task.flow.sourceChat && task.flow.stage === "done";
          if (!task.flow.fresh && !hide) return;
          const updated = { ...task, flow: { ...task.flow, fresh: undefined, ...(hide && { hiddenFromChat: true }) } };
          return { ...ws, tasks: ws.tasks.map(row => row === task ? updated : row) };
        }); break;
        case "task-stop": case "task-archive": case "task-delete": {
          await save(ws => {
            // Read here, behind any write that is just starting one of them, or that turn would run on.
            for (const task of ws.tasks) if (task.id === request.taskId || task.flow?.parentId === request.taskId) {
              stopping.push(controllerTurn(task.id), ...task.running ? [task.running.threadId] : []);
            }
            return request.op === "task-stop" ? flow.stopFlow(ws, request.taskId)
              : request.op === "task-archive" ? flow.archiveGoal(ws, request.taskId) : flow.deleteFlow(ws, request.taskId);
          });
          stopping.forEach(cancelBotLive);
        }
      }
      tick();
      return taskId;
    },
    pulse(): WorkspacePulse {
      const { revision, workspace } = store.read();
      const live: WorkspacePulse["live"] = {};
      for (const task of workspace.tasks.filter(isFlow)) {
        const own = task.running && botLiveStep(task.running.threadId);
        const step = own ?? botLiveStep(controllerTurn(task.id));
        if (step) live[task.id] = { ...step, botId: own ? task.botId : controllerBotId };
      }
      return { revision, active: [...active], approvals: pendingConversationApprovals().length, live };
    },
    onPulse(send: () => void) { store.onChange(send); onBotLive(send); onApprovalChange(send); },
  };
}

/** A worker can return control without relying on the final message having a particular format. */
export function questionTool(ask: (question: string) => void): HostTool {
  return {
    name: "ryoni_ask_owner", label: "Ask the owner", loadMode: "essential",
    description: "Pause this assignment for one decision you need from the owner. Never ask for credentials here. After calling, end this turn and wait for the reply.",
    parameters: { type: "object", additionalProperties: false, required: ["question"],
      properties: { question: { type: "string", maxLength: 1200 } } },
    run: async (input, signal) => {
      signal.throwIfAborted();
      const text = typeof input.question === "string" ? input.question.trim() : "";
      if (!text || text.length > 1200) throw new OmpError("Ask one short question.");
      ask(maskSecrets(text));
      return "Ryoni will ask the owner. End this turn now without doing more work.";
    },
  };
}

/** Lets a chat hand work to the bots and read how it went. */
export function taskTool(store: Store, flows: ReturnType<typeof openTaskFlow>, origin: () => flow.TaskOrigin): HostTool {
  const word = (description: string, maxLength: number) => ({ type: "string", description, maxLength });
  return {
    name: "ryoni_tasks", label: "Hand work to the bots", loadMode: "essential",
    description: "Hand a task to Ryoni's bots and follow it. Use create for work that can run on its own beside this chat. Leave botId out and Controller picks the best bot or hires one. Ryoni monitors the work, checks the result and posts progress in this conversation. Read the task for questions or the verified result. Avoid polling.",
    parameters: { type: "object", additionalProperties: false, required: ["action"], properties: {
      action: { type: "string", enum: ["create", "assign", "list", "read", "answer", "stop", "resume"] },
      scope: { type: "string", enum: ["chat", "all"], description: "Use chat to find assignments started in this conversation." },
      taskId: word("Exact task ID", 90), ...assignmentFields,
      text: word("With create, the whole task in plain words. The bot has not read this chat, so include paths and what a good result is. With answer, forward the owner’s actual response or correction. Never invent an answer.", 24_000),
      botId: word("Exact bot ID, only when the owner named a bot", 90), project: word("Absolute folder the work is in", 4096),
    } },
    run: async (input, signal) => {
      const ws = store.read().workspace;
      const name = (id: string) => ws.bots.find(bot => bot.id === id)?.name ?? "Former bot";
      const { ownerQuestion, ownerText, ...from } = origin();
      const source = flow.assignmentSource(ws, from);
      const row = (task: FlowTask) => ({
        inThisChat: !!source.sourceChat && task.flow.sourceChat === source.sourceChat, taskId: task.id, title: task.title,
        bot: task.botId === controllerBotId ? undefined : name(task.botId), stage: flowStatus(task.flow),
        question: task.flow.stage === "ask" && flow.needsAnswer(task) ? task.flow.question : undefined,
        failure: flowFailed(task.flow) ? failureSummary(task.flow.question) : undefined,
      });
      if (input.action === "list") return JSON.stringify(ws.tasks.filter(isFlow).filter(task =>
        !task.flow.parentId && (input.scope !== "chat" || !!source.sourceChat && task.flow.sourceChat === source.sourceChat)).slice(-40).reverse().map(row));
      const approve = (target: string, detail: string) => approveConversationAction({ action: "assign", target, detail, origin: from }, signal);
      if (input.action === "assign" || input.action === "create" && input.start === false) {
        return JSON.stringify(await assignWorker(store, { ...from, ownerQuestion, ownerText }, { ...input, prompt: input.prompt || input.text }, signal, flows.tick));
      }
      if (input.action === "create") {
        flow.refuseDeletedWork(ws, source.sourceChat);
        const request = { text: input.text || input.prompt, botId: input.botId || undefined, question: ownerQuestion ?? input.question,
          project: input.project || source.project, sourceChat: source.sourceChat };
        // Checked once before asking, so the owner never allows a task that cannot be made.
        const draft = flow.createFlow(ws, request);
        const task = flow.flowTask(draft.workspace, draft.result);
        const detail = [task.flow.request, task.flow.project && "In " + task.flow.project,
          task.flow.question && "First question: " + task.flow.question].filter(Boolean).join("\n\n");
        await approve(request.botId ? name(String(request.botId)) : "Controller", detail);
        const taskId = await flows.handle({ op: "task-create", ...request } as TaskFlowRequest, ownerText ?? "");
        if (flow.needsAnswer(task)) return JSON.stringify({ taskId, status: "needs-you", next: flow.waitingForOwner });
        return JSON.stringify({ taskId, status: "handed over", next: "Work is monitored in this conversation. Report it as started. Use read to check the result before claiming completion." });
      }
      flow.refuseDeletedWork(ws, source.sourceChat, String(input.taskId));
      const task = flow.flowTask(ws, String(input.taskId));
      if (input.action === "read") return JSON.stringify({ ...row(task), request: task.flow.request, step: flows.pulse().live[task.id]?.step, attempts: task.flow.tries,
        report: task.flow.report?.slice(0, 24_000), reviewed: task.flow.stage === "done" && task.flow.log.at(-1)?.botId === controllerBotId && task.flow.log.at(-1)?.kind === "accepted", feedback: task.flow.feedback, parts: partsOf(ws, task.id).map(row) });
      if (input.action === "answer") {
        // Full access lets a model assign work. It cannot make a decision reserved for the owner.
        if (flow.needsAnswer(task)) await approveConversationAction({ action: "answer", target: task.title,
          detail: `${task.flow.question}\n\nProposed answer: ${String(input.text ?? "")}`, origin: from }, signal);
        else await approve(task.title, String(input.text ?? ""));
        const latest = flow.flowTask(store.read().workspace, task.id);
        if (latest.flow.stage !== task.flow.stage || latest.flow.question !== task.flow.question ||
            latest.flow.log.at(-1)?.at !== task.flow.log.at(-1)?.at) throw new OmpError("The task changed. Check the latest question before replying.");
        await flows.handle({ op: "task-answer", taskId: task.id, text: String(input.text ?? "") });
      } else if (input.action === "resume") {
        await approve(task.title, "Resume this task.");
        await flows.handle({ op: "task-resume", taskId: task.id });
      } else if (input.action === "stop") {
        await approve(task.title, "Stop this task.");
        await flows.handle({ op: "task-stop", taskId: task.id });
      } else throw new OmpError("Choose a task action.");
      return JSON.stringify(row(flow.flowTask(store.read().workspace, task.id)));
    },
  };
}
