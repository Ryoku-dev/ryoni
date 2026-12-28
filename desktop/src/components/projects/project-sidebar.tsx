import { Tooltip as ProjectTooltip } from "@base-ui/react/tooltip";
import {
  CaretRightIcon as ChevronRight, WarningCircleIcon as CircleAlert, GitBranchIcon as GitBranch,
  GitForkIcon as GitFork, LinkSimpleIcon as Link2, PushPinIcon,
  SidebarSimpleIcon as PanelLeftClose, MagnifyingGlassIcon as Search, NotePencilIcon as SquarePen, XIcon,
} from "@phosphor-icons/react";
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject } from "react";
import { displayOmpTitle, type OmpChat, type OmpChatModel } from "../../chat/chat-api";
import { draftForPreview } from "../../chat-recovery";
import { parseRyoniChatLink } from "../../chat-links-api";
import type { OmpProjectInfo } from "../../projects/project-api";
import { indefiniteSnooze, pickedChats, threadActivityTime, threadSection, unreadChats, type OmpThreadAction, type OmpThreadActivity,
  type OmpThreadSection, type OmpThreadState } from "../../chat/thread-state";
import { addContext, startContextDrag } from "../../lib/context-drag";
import { chatIsRyoniOwn } from "../chat/delete-chats";
import { SelectionMotion } from "../../ui/selection-motion";
import { SidebarResizer } from "../../lib/sidebar-frame";
import { Button } from "../../ui/button";
import { HarnessMark } from "../../ui/harness-mark";
import { ProviderMark } from "../../ui/provider-mark";
import { Overlay } from "../../ui/overlay";
import { Tooltip } from "../../ui/tooltip";
import { OmpProjectMenu, ProjectIcon, projectName, type ProjectScope } from "./project-menu";
import { OmpThreadMenu } from "../chat/thread-menu";

const settledPageSize = 20;
const briefDate = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const fullDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const timeOnly = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
const sections = { active: "Active", snoozed: "Snoozed", settled: "Settled" } as const;
export function chatMatchesProject(chat: OmpChat, scope: ProjectScope) {
  return scope === undefined || (scope === null ? !!chat.local : !chat.local && chat.cwd === scope);
}

function briefAge(updated: number, now: number) {
  const age = Math.max(0, now - updated);
  const minutes = Math.floor(age / 60_000);
  const hours = Math.floor(age / 3_600_000);
  const days = Math.floor(age / 86_400_000);
  if (!minutes) return "Now";
  if (!hours) return `${minutes}m`;
  if (!days) return `${hours}h`;
  return days < 7 ? `${days}d` : briefDate.format(updated);
}

function wakeLabel(at: number, now: number) {
  if (at >= indefiniteSnooze) return "Indefinite";
  return new Date(at).toDateString() === new Date(now).toDateString() ? timeOnly.format(at) : shortWake.format(at);
}
const shortWake = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

type LoadProjectInfo = (path: string) => Promise<OmpProjectInfo | undefined>;

function ProjectHint({ path, chats, load, disabled, children }: {
  path: string; chats: OmpChat[]; load: LoadProjectInfo; disabled: boolean; children: ReactNode;
}) {
  const [info, setInfo] = useState<OmpProjectInfo>();
  const lastRequest = useRef(0);
  const lastUpdate = chats.reduce((latest, chat) => Math.max(latest, chat.updated), 0);
  return <ProjectTooltip.Root disabled={disabled} onOpenChange={open => {
    if (!open || Date.now() - lastRequest.current < 15_000) return;
    lastRequest.current = Date.now();
    void load(path).then(setInfo).catch(() => { lastRequest.current = 0; });
  }}>
    <ProjectTooltip.Trigger render={<div className="omp-project-hint-trigger" />}>{children}</ProjectTooltip.Trigger>
    <ProjectTooltip.Portal><ProjectTooltip.Positioner className="omp-project-hint-positioner" side="right" align="start" sideOffset={10} collisionPadding={8}>
      <ProjectTooltip.Popup className="omp-project-hint">
        <strong><ProjectIcon path={path} />{projectName(path)}</strong>
        <code>{path}</code>
        {info?.origin && <div className="omp-project-hint-origin"><Link2 size={12} /><span>{info.origin}</span></div>}
        <div><span>{chats.length} {chats.length === 1 ? "chat" : "chats"}</span>
          {info?.branch && <span><GitBranch size={12} />{info.branch}</span>}
          {info?.worktrees !== undefined && info.worktrees > 1 && <span><GitFork size={12} />{info.worktrees} worktrees</span>}
          {lastUpdate > 0 && <span>Updated {fullDate.format(lastUpdate)}</span>}</div>
      </ProjectTooltip.Popup>
    </ProjectTooltip.Positioner></ProjectTooltip.Portal>
  </ProjectTooltip.Root>;
}

type RowFocus = () => HTMLElement | undefined;

function focusAfterRow(row: HTMLButtonElement): RowFocus {
  const sidebar = row.closest(".execution-sidebar");
  const rows = [...(sidebar?.querySelectorAll<HTMLButtonElement>(".omp-project-chat") ?? [])];
  const index = rows.indexOf(row);
  const nearby = [...rows.slice(index + 1), ...rows.slice(0, index).reverse()];
  return () => nearby.find(item => item.isConnected && item.getClientRects().length > 0) ??
    sidebar?.querySelector<HTMLElement>(".omp-search input") ?? undefined;
}

const unreadKey = "ryoni.unread-chats";

function ThreadRow({ chat, draft, state, activity, unread, selected, picked, section, activeModel, now, choose, organize, custom, copy, remove, topics }: {
  chat: OmpChat; state?: OmpThreadState; activity?: OmpThreadActivity; unread?: boolean; selected: boolean; picked: boolean; section: OmpThreadSection;
  draft: string; activeModel?: OmpChatModel; remove: (focus?: RowFocus) => void;
  now: number; choose: (event: ReactMouseEvent<HTMLElement>) => void; organize: (action: OmpThreadAction, until?: number) => Promise<boolean>; custom: () => void;
  copy: (value: string, label: string) => void; topics?: boolean;
}) {
  const [menu, setMenu] = useState(false);
  const row = useRef<HTMLButtonElement>(null);
  const afterRow = () => row.current ? focusAfterRow(row.current) : undefined;
  function runAction(action: OmpThreadAction, until?: number) {
    const focus = action === "settle" || action === "snooze" ? afterRow() : undefined;
    void organize(action, until).then(changed => { if (changed && focus) requestAnimationFrame(() => focus()?.focus()); });
  }
  const title = displayOmpTitle(chat.title);
  const removable = !activity?.working && !activity?.attention;
  const settling = section !== "settled" && removable;
  function keys(event: ReactKeyboardEvent<HTMLButtonElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.target !== event.currentTarget) return;
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      if (removable) remove(focusAfterRow(event.currentTarget));
    }
    if (event.key.toLowerCase() === "e" && settling) {
      event.preventDefault();
      runAction("settle");
    }
  }
  // Only the local row can preview unsent text. Dragging a chat uses its saved title.
  const preview = displayOmpTitle(chat.title, draft);
  const label = draft ? `Draft, ${preview}` : title;
  const updated = threadActivityTime(chat.updated, state, activity, now);
  const snooze = section === "snoozed" ? state?.snoozedUntil : undefined;
  const project = chat.local ? null : chat.cwd;
  const model = (selected ? activeModel : undefined) ?? { ...chat.model, harness: chat.harness };
  const reference = { kind: "chat" as const, id: chat.id, label: title, detail: project ? projectName(project) : undefined };
  return <li className="omp-thread-row" data-current={selected || undefined} data-picked={picked || undefined} data-menu-open={menu || undefined}>
    <Tooltip side="right" disabled={menu} label={label} target={<button ref={row} type="button" className="omp-project-chat" data-chat-id={chat.id}
      aria-label={label} aria-current={selected ? "page" : undefined} aria-pressed={picked || undefined} aria-keyshortcuts={removable ? `${settling ? "E " : ""}Delete Backspace` : undefined}
      onPointerDown={event => startContextDrag(event, reference)} onClick={choose} onKeyDown={keys} onContextMenu={event => { event.preventDefault(); setMenu(true); }}>
      <span className="omp-thread-heading">{state?.pinnedAt && section === "active" && <PushPinIcon size={11} weight="fill" className="omp-thread-pin" role="img" aria-label="Pinned" />}
        <span className="omp-thread-title">{preview}</span>
        {activity?.attention ? <CircleAlert size={13} weight="fill" className="omp-thread-attention" role="img" aria-label="Needs input" />
          : activity?.working ? <span className="omp-project-thread-progress" role="img" aria-label="Working" />
          : unread && <span className="omp-thread-unread" role="img" aria-label="New reply" />}
        {snooze && snooze >= indefiniteSnooze ? <small className="omp-thread-age">{wakeLabel(snooze, now)}</small>
          : <time className="omp-thread-age" dateTime={new Date(snooze ?? updated).toISOString()}>
            {snooze ? wakeLabel(snooze, now) : briefAge(updated, now)}</time>}
      </span>
      <span className="omp-thread-meta">
        {draft && <strong className="omp-thread-draft">Draft</strong>}
        {!topics && <ProjectIcon path={project} />}
        <span>{topics ? fullDate.format(chat.updated) : project ? projectName(project) : "No project"}</span>
        {model?.harness && model.harness !== "omp" ? <HarnessMark harness={model.harness} size={13} /> : <ProviderMark provider={model?.provider} size={13} />}
      </span>
    </button>} />
    <OmpThreadMenu title={title} chatId={chat.id} add={selected ? undefined : () => addContext(reference)} open={menu} setOpen={setMenu} section={section} state={state}
      activity={activity} action={runAction} custom={custom} copy={copy} remove={() => remove(afterRow())} own={chatIsRyoniOwn(chat)} />
  </li>;
}

function ThreadShelf({ name, total, forceOpen, defaultOpen = false, end, children }: {
  name: string; total: number; forceOpen: boolean; defaultOpen?: boolean; end?: ReactNode; children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const list = useId();
  const expanded = open || forceOpen;
  if (!total) return null;
  return <section className="omp-thread-shelf" aria-label={name}>
    <button className="omp-thread-shelf-toggle" type="button" aria-expanded={expanded} aria-controls={list}
      onClick={() => setOpen(value => !value)}>
      <ChevronRight size={13} aria-hidden="true" /><span>{name}</span><small>{total}</small>
    </button>
    <div id={list} hidden={!expanded}>{expanded && children}{expanded && end}</div>
  </section>;
}

export function visibleProjects(chats?: OmpChat[], registered?: string[], hidden?: string[]) {
  const paths = [...(registered ?? []), ...(chats ?? []).flatMap(chat => chat.local ? [] : [chat.cwd])];
  return [...new Set(paths)].filter(path => !hidden?.includes(path));
}

export function OmpProjectSidebar({ kind = "code", chats, drafts, registered, hidden, states, activity, autoSettleDays, query, setQuery, search, selected, scope, activeModel, copyThread, removeChats,
  chooseScope, chooseChat, organize, refresh, loading, creating, create, addFolder, clone, createProject, hide, open, close, projectInfo, children, footer }: {
  /** Chat lists one ongoing conversation and its earlier topics, with no projects. Code lists sessions by project. */
  kind?: "chat" | "code";
  chats?: OmpChat[]; drafts?: Record<string, string>; registered?: string[]; hidden?: string[]; states?: Record<string, OmpThreadState>;
  activity: Record<string, OmpThreadActivity>; autoSettleDays: number | null;
  activeModel?: OmpChatModel;
  query: string; setQuery: (query: string) => void; search: RefObject<HTMLInputElement | null>; selected: string; scope: ProjectScope;
  chooseScope: (scope: ProjectScope) => void; chooseChat: (chat: OmpChat) => void;
  copyThread: (value: string, label: string) => void;
  organize: (chat: OmpChat, action: OmpThreadAction, until?: number) => Promise<boolean>;
  removeChats: (chats: OmpChat[], focus?: RowFocus) => void;
  refresh: () => void; loading: boolean; creating: boolean; create: () => void;
  addFolder: () => void; clone: (source?: "github") => void; createProject: () => void; hide: (cwd: string) => void;
  open: boolean; close: () => void; projectInfo: LoadProjectInfo; children?: ReactNode; footer?: ReactNode;
}) {
  const chatTab = kind === "chat";
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const [now, setNow] = useState(Date.now);
  const [settledLimit, setSettledLimit] = useState(settledPageSize);
  const [custom, setCustom] = useState<OmpChat>();
  const [customError, setCustomError] = useState("");
  // Chats picked with Ctrl+click or Shift+click, to settle or delete together.
  const [picked, setPicked] = useState<string[]>([]);
  // ponytail: kept by this window, so a turn that ends while Ryoni is closed leaves no mark.
  const [unread, setUnread] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem(unreadKey) ?? "[]"); } catch { return []; } });
  const seen = useRef(activity);
  useEffect(() => {
    const before = seen.current;
    seen.current = activity;
    setUnread(marked => unreadChats(marked, before, activity, selected));
  }, [activity, selected]);
  useEffect(() => { try { localStorage.setItem(unreadKey, JSON.stringify(unread)); } catch { /* Keep the marks in this window. */ } }, [unread]);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => { setSettledLimit(settledPageSize); }, [scope]);

  const term = query.trim().toLocaleLowerCase();
  const reference = parseRyoniChatLink(query);
  const ignored = new Set(hidden);
  const available = (chats ?? []).filter(chat => !ignored.has(chat.cwd));
  const projects = visibleProjects(chats, registered, hidden);
  const projectChats = available.filter(chat => chatMatchesProject(chat, scope));
  const draftFor = (chat: OmpChat) => draftForPreview("omp-" + chat.id, drafts?.[chat.id]);
  const matchesTerm = (chat: OmpChat) => !term || displayOmpTitle(chat.title).toLocaleLowerCase().includes(term) ||
    draftFor(chat).toLocaleLowerCase().includes(term) ||
    chat.id.toLocaleLowerCase() === (reference?.kind === "omp" ? reference.id.toLocaleLowerCase() : term);
  // A project filter must not make chats look lost: say how many it leaves out.
  const elsewhere = scope === undefined ? 0 : available.filter(chat => !chatMatchesProject(chat, scope) && matchesTerm(chat)).length;
  const sorted = projectChats.filter(matchesTerm)
    .sort((left, right) => threadActivityTime(right.updated, states?.[right.id], activity[right.id], now) -
      threadActivityTime(left.updated, states?.[left.id], activity[left.id], now));
  const groups: Record<OmpThreadSection, OmpChat[]> = { active: [], snoozed: [], settled: [] };
  for (const chat of sorted) groups[threadSection(chat.updated, states?.[chat.id], activity[chat.id], autoSettleDays, now)].push(chat);
  // Pinned chats lead the active list. The sort is stable, so each part keeps its order by time.
  groups.active.sort((a, b) => +!!states?.[b.id]?.pinnedAt - +!!states?.[a.id]?.pinnedAt);
  groups.snoozed.sort((a, b) => (states?.[a.id]?.snoozedUntil ?? 0) - (states?.[b.id]?.snoozedUntil ?? 0));
  function choose(chat: OmpChat, event: ReactMouseEvent<HTMLElement>) {
    if (!event.ctrlKey && !event.metaKey && !event.shiftKey) { setPicked([]); chooseChat(chat); return; }
    const rows = event.currentTarget.closest(".execution-sidebar")?.querySelectorAll<HTMLElement>(".omp-project-chat") ?? [];
    const order = Array.from(rows, row => row.dataset.chatId ?? "");
    setPicked(ids => pickedChats(ids, order, chat.id, event.shiftKey, selected));
  }
  // Only chats still in the list count, so a filter or a delete never leaves a hidden one picked.
  const chosen = sorted.filter(chat => picked.includes(chat.id));
  const idle = (chat: OmpChat) => !activity[chat.id]?.working && !activity[chat.id]?.attention;
  const list = (section: OmpThreadSection, rows: OmpChat[]) => <ul className="omp-thread-list" aria-label={`${sections[section]} chats`}>
    {rows.map(chat => <ThreadRow key={chat.id} chat={chat} draft={draftFor(chat)} selected={chat.id === selected} section={section} state={states?.[chat.id]}
      activity={activity[chat.id]} unread={unread.includes(chat.id)} activeModel={activeModel} topics={chatTab} now={now} picked={picked.includes(chat.id)} choose={event => choose(chat, event)} copy={copyThread} remove={focus => removeChats([chat], focus)}
      organize={(action, until) => organize(chat, action, until)} custom={() => { setCustomError(""); setCustom(chat); }} />)}
  </ul>;

  const picker = chatTab ? undefined : <OmpProjectMenu projects={projects} scope={scope} choose={chooseScope} onMenuOpen={setProjectMenuOpen}
    folder={addFolder} clone={clone} create={createProject} refresh={refresh} hide={typeof scope === "string" ? () => hide(scope) : undefined} />;
  async function snoozeCustom(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!custom) return;
    const until = new Date(String(new FormData(event.currentTarget).get("wake"))).getTime();
    if (!Number.isFinite(until) || until <= Date.now()) { setCustomError("Choose a future date and time."); return; }
    if (await organize(custom, "snooze", until)) setCustom(undefined);
    else setCustomError("Could not snooze this chat.");
  }

  const settled = <ThreadShelf key={`${scope}-settled`} name={chatTab ? "Earlier topics" : "Settled"} total={groups.settled.length} forceOpen={!!term} defaultOpen={chatTab}
    end={!!groups.settled.length && <Button size="xs" variant="ghost-muted" className="omp-thread-more"
      onClick={() => removeChats(groups.settled, () => search.current ?? undefined)}>{chatTab || groups.settled.some(chatIsRyoniOwn) ? "Delete" : "Remove"} {chatTab ? "earlier topics" : "settled chats"}…</Button>}>
    {list("settled", term ? groups.settled : groups.settled.slice(0, settledLimit))}
    {!term && groups.settled.length > settledLimit && <Button size="xs" variant="ghost-muted" className="omp-thread-more"
      onClick={() => setSettledLimit(value => value + settledPageSize)}>Show more {chatTab ? "earlier topics" : "settled chats"}</Button>}
  </ThreadShelf>;

  return <>
    {open && <button className="nav-scrim" aria-label="Close chat list" onClick={close} />}
    <aside className="sidebar execution-sidebar" data-expanded={open || undefined} data-kind={kind} aria-label={chatTab ? "Chat topics" : "Chats and bots"}>
      <div className="omp-project-toolbar">
        <label className="omp-search"><Search size={14} /><input ref={search} type="search" aria-label={chatTab ? "Find a topic" : "Find a chat"} placeholder={chatTab ? "Search topics" : "Search chats"}
          value={query} onChange={event => setQuery(event.target.value)} /></label>
        {chatTab ? null : typeof scope === "string" ? <ProjectHint key={scope} path={scope} chats={projectChats} load={projectInfo} disabled={projectMenuOpen}>{picker}</ProjectHint> : picker}
        <Button size="icon-sm" variant="ghost-muted" title={chatTab ? "New topic" : "New chat"} tooltipShortcut="Ctrl+N" aria-keyshortcuts="Control+N"
          aria-label={chatTab ? "New topic" : "New conversation"} disabled={creating} onClick={create}><SquarePen /></Button>
        <Button className="close-nav" size="icon-sm" variant="ghost-muted" aria-label="Close sidebar" title="Close sidebar" aria-keyshortcuts="Control+B" onClick={close}><PanelLeftClose /></Button>
      </div>
      {!!chosen.length && <div className="omp-picked-bar" role="toolbar" aria-label="Selected chats">
        <span role="status">{chosen.length} selected</span>
        {chosen.some(chat => groups.active.includes(chat) && idle(chat)) && <Button size="xs" variant="ghost-muted" onClick={() => {
          void Promise.all(chosen.filter(chat => groups.active.includes(chat) && idle(chat)).map(chat => organize(chat, "settle")));
          setPicked([]);
        }}>Settle</Button>}
        <Button size="xs" variant="ghost-muted" disabled={!chosen.some(idle)} title={chosen.every(idle) ? undefined : "Chats still working are left out"}
          onClick={() => { removeChats(chosen.filter(idle), () => search.current ?? undefined); setPicked([]); }}>
          {chatTab || chosen.some(chatIsRyoniOwn) ? "Delete" : "Remove"}…</Button>
        <Button size="icon-xs" variant="ghost-muted" aria-label="Clear the selection" title="Clear the selection" onClick={() => setPicked([])}><XIcon /></Button>
      </div>}
      <div className="sidebar-scroll omp-sidebar-scroll selection-track" onKeyDown={event => { if (event.key === "Escape" && picked.length) { event.stopPropagation(); setPicked([]); } }}>
        <SelectionMotion selector=".omp-thread-row[data-current]" />
        <section aria-label={chatTab ? "Topics" : "Project conversations"} className="omp-project-shelves">
          {!!groups.active.length && <section aria-label={chatTab ? "Now" : "Active"} className="omp-thread-shelf">
            {list("active", groups.active)}
          </section>}
          <ThreadShelf key={`${scope}-snoozed`} name="Snoozed" total={groups.snoozed.length} forceOpen={!!term}>{list("snoozed", groups.snoozed)}</ThreadShelf>
          {/* Chat is one conversation, so what came before it follows right under it. */}
          {chatTab && settled}
          {!sorted.length && <p className="sidebar-empty">{loading ? "Finding chats…" : term ? "No matching chats." : chatTab ? "Your conversation starts when you send a message." : "No chats yet."}</p>}
          {!!elsewhere && <Button size="xs" variant="ghost-muted" className="omp-thread-more" onClick={() => chooseScope(undefined)}>
            {elsewhere} {elsewhere === 1 ? "chat" : "chats"} in other projects</Button>}
        </section>
        <div className="omp-sidebar-dock">
          {!chatTab && settled}
          {children}
          {footer}
        </div>
      </div>
      <SidebarResizer />
    </aside>
    {custom && <Overlay open close={() => setCustom(undefined)} title="Snooze until">
      <form className="omp-snooze-form" onSubmit={snoozeCustom}>
        <label>Wake time<input type="datetime-local" name="wake" required data-initial-focus="" /></label>
        {customError && <p role="alert">{customError}</p>}
        <Button type="submit" size="sm">Snooze chat</Button>
      </form>
    </Overlay>}
  </>;
}
