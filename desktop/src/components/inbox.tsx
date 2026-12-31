// The inbox follows Paperclip's, MIT. See licenses/paperclip-MIT.txt.
import { ChatCircleIcon, FlagIcon, ShieldCheckIcon, SquareIcon, TrayIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import type { ConversationApproval } from "../conversation-tools-api";
import type { EngineCall } from "../engine-api";
import { answerWithFocus, askedLine, inboxItems, ownerAsked, runningWithoutApproval, type InboxItem } from "../lib/inbox";
import type { WaitingChat } from "../lib/use-waiting-chats";
import { ago, clock } from "../lib/relative-time";
import { plain } from "../lib/task-view";
import type { Bot, Run, Task, Workspace } from "../model";
import { failureSummary, flowStatus } from "../task-flow-api";
import { BotItemStatusIcon } from "../ui/bot-item-icon";
import { BotPortrait, characterOf } from "../ui/bot-portrait";
import { Button } from "../ui/button";
import { announce } from "../lib/notice";
import { displayOmpTitle } from "../chat/chat-api";
import { approvalTitle, ConversationApprovalNotice, toolAsk, useSettled } from "./conversation-approval";
import { ToolRequest } from "./tool-request";
import { SecretCard } from "./secret-card";
import "./inbox.css";

const groups = [
  { title: "Waiting for your answer", kinds: ["approval", "chat", "question"] },
  { title: "Needs attention", kinds: ["failed", "interrupted", "goal"] },
  { title: "New results", kinds: ["result", "review"] },
] as const;

function lastReply(workspace: Workspace, run?: Run) {
  const message = run && workspace.threads.find(thread => thread.id === run.threadId)?.messages.find(item => item.id === run.id);
  return message && plain(message.text).slice(0, 260);
}

/** Lets a long path break after a slash, never inside a folder name. */
function Row({ icon, title, meta, why, detail, body, open, children }: { icon: ReactNode; title: string; meta: string; why?: string; detail?: ReactNode; body?: ReactNode; open?: () => void; children: ReactNode }) {
  return <li className="inbox-row">
    <button type="button" className="inbox-open" disabled={!open} onClick={open}>
      <span className="inbox-icon">{icon}</span>
      <span className="inbox-copy"><strong>{title}</strong><small>{meta}</small>{why && <small className="inbox-why">{why}</small>}{detail && <span>{detail}</span>}</span>
    </button>
    {body && <div className="inbox-body">{body}</div>}
    <div className="inbox-actions">{children}</div>
  </li>;
}

export function Inbox({ workspace, active, approvals, chats, call, approved, openTask, openGoal, openThread, start, finish, dismiss }: {
  workspace: Workspace; active: string[]; approvals: ConversationApproval[]; chats: WaitingChat[]; call: EngineCall; approved: (approval: ConversationApproval) => void;
  openTask: (task: Task) => void; openGoal: (id: string) => void; openThread: (id: string, message?: string) => void;
  start: (task: Task) => void; finish: (task: Task) => void; dismiss: (run: Run) => void;
}) {
  const [now, setNow] = useState(Date.now);
  const [answering, setAnswering] = useState("");
  const items = inboxItems(workspace, approvals, chats);
  const list = useRef<HTMLElement>(null);
  const focusAfter = useRef<{ id: string; index: number }>(undefined);
  const [titles, setTitles] = useState<Record<string, string>>({});
  const asking = approvals.filter(item => item.origin.kind === "project").length;
  useEffect(() => {
    if (!asking) return;
    let live = true;
    void call({ op: "omp-chats" }).then(reply => {
      if (live && reply?.ompChats) setTitles(Object.fromEntries(reply.ompChats.map(chat => [chat.id, displayOmpTitle(chat.title)])));
    });
    return () => { live = false; };
  }, [call, asking]);
  const bot = (id: string) => workspace.bots.find(row => row.id === id);
  const face = (owner?: Bot, working = false) => owner && <BotPortrait character={characterOf(owner)} working={working} />;
  const running = runningWithoutApproval([
    ...workspace.threads.filter(thread => active.includes(thread.id)).map(thread => {
      const task = workspace.tasks.find(row => row.running?.threadId === thread.id);
      return { id: thread.id, owner: bot(thread.botId), title: task?.title ?? thread.title, since: task?.running?.at ?? thread.messages.at(-1)?.at, open: () => openThread(thread.id), thread: thread.id };
    }),
    ...(workspace.teams ?? []).flatMap(team => team.current ? [{ id: team.id, owner: bot(team.current.botId), since: team.current.startedAt, thread: undefined,
      title: workspace.tasks.find(row => row.id === team.current!.taskId)?.title ?? team.name, open: () => { if (team.current!.goalId) openGoal(team.current!.goalId); } }] : []),
  ], approvals);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), running.length ? 1000 : 30_000);
    return () => window.clearInterval(timer);
  }, [running.length]);

  const itemIds = items.map(item => item.id).join();
  useEffect(() => {
    const gone = focusAfter.current;
    if (!gone || items.some(item => item.id === gone.id)) return;
    focusAfter.current = undefined;
    const left = [...list.current?.querySelectorAll<HTMLElement>("li.inbox-row") ?? []];
    (left[Math.min(gone.index, left.length - 1)]?.querySelector<HTMLElement>("button:not(:disabled)") ?? list.current)?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemIds]);
  const settled = useSettled(approvals.map(item => item.id).join());
  async function answer(approval: ConversationApproval, allow: boolean, event: MouseEvent<HTMLElement>) {
    if (!settled(event)) return;
    // The answered row leaves, so focus goes to the row that takes its place instead of falling to the page.
    const rows = [...list.current?.querySelectorAll("li.inbox-row") ?? []];
    const index = rows.indexOf(event.currentTarget.closest("li.inbox-row")!);
    setAnswering(approval.id);
    if (await answerWithFocus(focusAfter, { id: approval.id, index }, () => call({ op: "conversation-approval", approvalId: approval.id, allow }))) allow ? approved(approval) : announce("Denied");
    setAnswering("");
  }
  // The title the chat has now, since the one stored with the request may be from before a rename.
  const askedBy = (approval: ConversationApproval) => approval.origin.kind === "bot"
    ? workspace.threads.find(thread => thread.id === approval.origin.id)?.title ?? approval.origin.title
    : titles[approval.origin.id] ?? approval.origin.title;

  const why = (approval: ConversationApproval) => ownerAsked(workspace.threads.find(thread => thread.id === approval.origin.id)?.messages ?? [],
    [...workspace.tasks].reverse().find(task => task.threadId === approval.origin.id && task.flow)?.flow?.ownerText);

  function row(item: InboxItem) {
    if (item.kind === "approval") {
      const { approval } = item;
      if (approval.action === "remember" || approval.action === "settings" || approval.projectTool || approval.ryoportCommand) return <li key={item.id} className="inbox-row inbox-secret">
        <ConversationApprovalNotice approval={approval} inline count={1} call={call} onApproved={approved} />
      </li>;
      if (approval.secret) return <li key={item.id} className="inbox-row inbox-secret"><SecretCard approval={approval} count={1} placement="inbox" call={call} /></li>;
      const request = toolAsk(approval);
      return <Row key={item.id} icon={<ShieldCheckIcon size={18} />} title={approvalTitle(approval)} meta={askedLine(approval.target, askedBy(approval), approval.origin.kind === "bot" ? why(approval) : undefined)}
        why={approval.origin.kind === "bot" ? why(approval) : undefined}
        // Whole, as in the chat: nobody can say yes to what is cut off.
        body={request ? <ToolRequest request={request} raw={approval.detail!} /> : approval.detail && <div className="conversation-approval-detail">{approval.detail}</div>}
        open={approval.origin.kind === "bot" ? () => openThread(approval.origin.id) : () => window.dispatchEvent(new CustomEvent("ryoni:open-thread", { detail: { kind: "omp", id: approval.origin.id } }))}>
        <Button size="compact" variant="ghost-muted" disabled={!!answering} onClick={event => void answer(approval, false, event)}>Deny</Button>
        <Button size="compact" disabled={!!answering} onClick={event => void answer(approval, true, event)}>Allow once</Button>
      </Row>;
    }
    if (item.kind === "chat") return <Row key={item.id} icon={<ChatCircleIcon size={18} />} title={item.title} meta="Waiting for your answer in this chat"
      open={() => window.dispatchEvent(new CustomEvent("ryoni:open-thread", { detail: { kind: "omp", id: item.id } }))}>
      <Button size="compact" onClick={() => window.dispatchEvent(new CustomEvent("ryoni:open-thread", { detail: { kind: "omp", id: item.id } }))}>Open chat</Button>
    </Row>;
    if (item.kind === "goal") return <Row key={item.id} icon={<FlagIcon size={18} />} title={item.goal.title} meta="Goal paused" detail={item.goal.reason} open={() => openGoal(item.goal.id)}>
      <Button size="compact" onClick={() => openGoal(item.goal.id)}>Open goal</Button>
    </Row>;
    if (item.kind === "question") return <Row key={item.id} icon={face(bot(item.task.botId))} title={item.task.title} detail={plain(item.task.flow.question)} open={() => openTask(item.task)}
      meta={[bot(item.task.botId)?.name, ago(item.at, now)].filter(Boolean).join(" · ")}><Button size="compact" onClick={() => openTask(item.task)}>Answer</Button></Row>;
    if (item.kind === "interrupted") {
      const { task } = item;
      return <Row key={item.id} icon={face(bot(task.botId))} title={task.title} open={() => openTask(task)}
        meta={[bot(task.botId)?.name, flowStatus(task.flow), ago(item.at, now)].filter(Boolean).join(" · ")} detail={failureSummary(task.flow.question)}>
        <Button size="compact" variant="ghost-muted" onClick={() => openTask(task)}>Open</Button>
        <Button size="compact" disabled={!!answering} onClick={async () => {
          setAnswering(task.id);
          try { await call({ op: "task-resume", taskId: task.id }); }
          finally { setAnswering(""); }
        }}>Retry</Button>
      </Row>;
    }
    if (item.kind === "result") {
      const { task, run } = item, owner = bot(task.botId);
      return <Row key={item.id} icon={face(owner)} title={task.title} meta={[owner?.name, "Result", ago(item.at, now)].filter(Boolean).join(" · ")}
        detail={lastReply(workspace, run)} open={() => openThread(run.threadId)}>
        <Button size="compact" variant="ghost-muted" onClick={() => dismiss(run)}>Done</Button>
        <Button size="compact" onClick={() => openThread(run.threadId)}>Open</Button>
      </Row>;
    }
    const { task, run } = item, owner = bot(task.botId), failed = item.kind === "failed";
    return <Row key={item.id} icon={face(owner)} title={task.title} meta={[owner?.name, failed ? "Run failed" : "Finished", item.at ? ago(item.at, now) : ""].filter(Boolean).join(" · ")}
      detail={task.flow ? plain(task.flow.report).slice(0, 260) : lastReply(workspace, run)} open={() => openTask(task)}>
      {failed ? <>
        <Button size="compact" variant="ghost-muted" onClick={() => dismiss(item.run)}>Dismiss</Button>
        <Button size="compact" onClick={() => start(task)}>Retry</Button>
      </> : <>
        <Button size="compact" variant="ghost-muted" onClick={() => openTask(task)}>Open</Button>
        <Button size="compact" onClick={() => finish(task)}>Done</Button>
      </>}
      {failed && <WarningCircleIcon className="inbox-failed" size={14} aria-hidden="true" />}
    </Row>;
  }

  return <section className="inbox" aria-label="Inbox" tabIndex={-1} ref={list}><div>
    {!!running.length && <section aria-label="Running now">
      <h2>Running now <span>{running.length}</span></h2>
      <ul>{running.map(item => <Row key={item.id} icon={face(item.owner, true)} title={item.title} open={item.open}
        meta={[item.owner?.name, item.since ? clock(now - item.since) : ""].filter(Boolean).join(" · ")}>
        <BotItemStatusIcon status="working" className="inbox-working" />
        {item.thread && <Button size="compact" variant="ghost-muted" onClick={() => void call({ op: "bot-cancel", threadId: item.thread! })}><SquareIcon weight="fill" /> Stop</Button>}
      </Row>)}</ul>
    </section>}
    {groups.map(group => {
      const rows = items.filter(item => (group.kinds as readonly string[]).includes(item.kind));
      return !!rows.length && <section key={group.title} aria-label={group.title}><h2>{group.title} <span>{rows.length}</span></h2><ul>{rows.map(row)}</ul></section>;
    })}
    {!items.length && <div className="inbox-empty"><TrayIcon size={26} /><h2>Nothing needs you</h2>
      <p>Approvals, finished tasks and failed runs show up here.</p></div>}
  </div></section>;
}
