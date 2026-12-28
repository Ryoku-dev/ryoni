// The command palette follows T3 Code's, MIT. See licenses/t3code-MIT.txt.
import {
  CalendarDotsIcon, ChatTeardropTextIcon, ClipboardTextIcon, FlagIcon, GaugeIcon, GearSixIcon, MagnifyingGlassIcon, NotePencilIcon, RobotIcon, TrayIcon,
} from "@phosphor-icons/react";
import * as Dialog from "radix-ui/dialog";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { EngineCall } from "../engine-api";
import { draftForPreview } from "../chat-recovery";
import { plain } from "../lib/task-view";
import { controllerBotId, type Workspace } from "../model";
import { displayOmpTitle, type OmpChat, type OmpMessageHit } from "../chat/chat-api";
import { BotPortrait, characterOf } from "../ui/bot-portrait";
import { ProjectIcon, projectName } from "./projects/project-menu";
import type { Activity } from "./sidebar";
import "./search.css";
import { OniEyeIcon } from "./computer-task";

interface Choice { id: string; group: string; label: string; detail?: string; keys?: string; icon: ReactNode; words?: string; run: () => void }
function describeDraft(detail: string, draft: string) {
  return draft ? { detail: `${detail} · Draft · ${plain(draft.slice(0, 160)) || "Code snippet"}`, words: draft } : { detail };
}

const emptyLimit: Record<string, number> = { "Recent chats": 6, Bots: 5, "Bot conversations": 4 };
const openThread = (detail: object) => window.dispatchEvent(new CustomEvent("ryoni:open-thread", { detail }));
/** The words with a little of what stands around them, on one line. */
export function excerpt(text: string, at: number, length: number) {
  const from = Math.max(0, at - 18);
  return (from ? "…" : "") + text.slice(from, at + length + 110).replace(/\s+/g, " ").trim();
}

export function SearchWorkspace({ workspace, call, close, selectBot, selectThread, selectChat, newChat, newCodeChat, newBotChat, newBot, newGoal, newTask, go, settings }: {
  workspace: Workspace; call: EngineCall; close: () => void; selectBot: (id: string) => void; selectThread: (id: string) => void;
  selectChat: (id: string) => void; newChat: () => void; newCodeChat: () => void; newBotChat: () => void; newBot: () => void; newGoal: () => void; newTask: () => void;
  go: (activity: Activity) => void; settings: (section?: string) => void;
}) {
  async function summonHelper() {
    const host = window.ryoni;
    const prefs = await host?.oniHelper("preferences").catch(() => undefined);
    const result = prefs?.preferences?.enabled ? await host?.oniHelper("summon").catch(() => undefined) : undefined;
    if (!result || result.error) settings("oni-helper");
  }

  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const [chats, setChats] = useState<OmpChat[]>([]);
  const [said, setSaid] = useState<{ query: string; hits: OmpMessageHit[]; partial?: boolean }>();
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { void call({ op: "omp-chats" }).then(reply => setChats(reply?.ompChats ?? [])); }, [call]);
  const asked = query.trim().toLowerCase();
  // What was said in saved chats is read by the engine, a moment after the typing stops.
  useEffect(() => {
    if (asked.length < 3) return;
    let live = true;
    const wait = window.setTimeout(() => void call({ op: "omp-chat-search", query: asked })
      .then(reply => { if (live) setSaid({ query: asked, hits: reply?.ompMessageHits ?? [], partial: reply?.ompSearchPartial }); }), 260);
    return () => { live = false; window.clearTimeout(wait); };
  }, [asked, call]);
  const mentions = said?.query === asked ? said : undefined;
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const rows = useMemo(() => {
    const choices: Choice[] = [
      { id: "new-chat", group: "Actions", label: "New chat", keys: "Ctrl N", icon: <NotePencilIcon />, run: newChat },
      { id: "new-code-chat", group: "Actions", label: "New coding chat", words: "code project", icon: <NotePencilIcon />, run: newCodeChat },
      { id: "new-bot-chat", group: "Actions", label: "New bot conversation", icon: <ChatTeardropTextIcon />, run: newBotChat },
      { id: "new-task", group: "Actions", label: "New task", icon: <ClipboardTextIcon />, run: newTask },
      { id: "new-goal", group: "Actions", label: "New goal", icon: <FlagIcon />, run: newGoal },
      { id: "new-bot", group: "Actions", label: "New bot", icon: <RobotIcon />, run: newBot },
      { id: "summon", group: "Actions", label: "Open Oni Helper", words: "summon assistant selection rewrite translate", icon: <ChatTeardropTextIcon />, run: summonHelper },
      ...[...chats].sort((a, b) => b.updated - a.updated).map(chat => ({ id: chat.id, group: "Recent chats", label: displayOmpTitle(chat.title),
        ...describeDraft(chat.local ? "No project" : projectName(chat.cwd), draftForPreview("omp-" + chat.id, workspace.ompDrafts?.[chat.id])),
        icon: <ProjectIcon path={chat.local ? null : chat.cwd} />, run: () => selectChat(chat.id) })),
      ...workspace.bots.map(bot => ({ id: bot.id, group: "Bots", label: bot.name, detail: bot.id === controllerBotId ? "Team manager" : bot.purpose,
        icon: <BotPortrait character={characterOf(bot)} />, run: () => selectBot(bot.id) })),
      ...workspace.threads.flatMap(thread => {
        const draft = draftForPreview("bot-" + thread.id, thread.draft);
        if (!thread.messages.length && !draft) return [];
        const bot = workspace.bots.find(bot => bot.id === thread.botId);
        return [{ id: thread.id, group: "Bot conversations", label: thread.title, ...describeDraft(bot?.name || "Bot", draft),
          icon: <ChatTeardropTextIcon />, run: () => selectThread(thread.id) }];
      }),
      ...(mentions?.hits ?? []).map(hit => ({ id: "said-" + hit.chatId, group: "Messages", label: displayOmpTitle(hit.title), detail: hit.text, words: asked,
        icon: <ProjectIcon path={hit.local ? null : hit.cwd} />, run: () => openThread({ kind: "omp", id: hit.chatId, prompt: hit.prompt }) })),
      ...(asked.length < 3 ? [] : workspace.threads.flatMap(thread => {
        const at = thread.messages.findIndex(message => message.role !== "event" && message.text.toLowerCase().includes(asked));
        const message = thread.messages[at];
        if (!message) return [];
        const prompt = thread.messages.slice(0, at + 1).reverse().find(item => item.role === "user")?.id;
        return [{ id: "said-" + thread.id, group: "Messages", label: thread.title, detail: excerpt(message.text, message.text.toLowerCase().indexOf(asked), asked.length),
          words: asked, icon: <ChatTeardropTextIcon />, run: () => openThread({ kind: "bot", botId: thread.botId, id: thread.id, prompt }) }];
      })),
      { id: "go-chat", group: "Go to", label: "Chat", icon: <ChatTeardropTextIcon />, run: () => go("chat") },
      { id: "go-code", group: "Go to", label: "Code", words: "projects coding", icon: <ChatTeardropTextIcon />, run: () => go("code") },
      { id: "vision", group: "Go to", label: "Oni Vision", words: "computer use desktop screen mouse automation freefall", icon: <OniEyeIcon />, run: () => go("vision") },
      { id: "inbox", group: "Go to", label: "Inbox", words: "review approvals questions waiting", icon: <TrayIcon />, run: () => go("inbox") },
      { id: "chats", group: "Go to", label: "Bot chats", words: "bots conversations", icon: <RobotIcon />, run: () => go("chats") },
      { id: "bots", group: "Go to", label: "Team map", words: "bots diagram canvas", icon: <RobotIcon />, run: () => go("bots") },
      { id: "tasks", group: "Go to", label: "Work history", detail: "Tasks and reports", icon: <ClipboardTextIcon />, run: () => go("tasks") },
      { id: "goals", group: "Go to", label: "Teams and plans", detail: "Shared goals and limits", icon: <FlagIcon />, run: () => go("goals") },
      { id: "routines", group: "Go to", label: "Schedule", words: "automations calendar routines", icon: <CalendarDotsIcon />, run: () => go("routines") },
      { id: "dashboard", group: "Go to", label: "Dashboard", words: "usage cost tokens", icon: <GaugeIcon />, run: () => go("dashboard") },
      { id: "settings", group: "Go to", label: "Settings", icon: <GearSixIcon />, run: () => settings() },
      { id: "chat", group: "Go to", label: "Chat appearance", words: "settings font size messages wrap code activity", icon: <GearSixIcon />, run: () => settings("chat") },
      { id: "browser", group: "Go to", label: "Browser and computer", words: "settings desktop control agent permissions screen share", icon: <GearSixIcon />, run: () => settings("browser") },
      { id: "oni-helper", group: "Go to", label: "Oni Helper settings", words: "settings system assistant selection browser shortcut pi omp model", icon: <ChatTeardropTextIcon />, run: () => settings("oni-helper") },
      { id: "providers", group: "Go to", label: "Models", words: "settings ryoni providers ember api key subscription sign in local server free models pool", icon: <GearSixIcon />, run: () => settings("providers") },
      { id: "harnesses", group: "Go to", label: "Other agents", words: "settings harnesses codex claude code opencode pi little-coder omp acp", icon: <GearSixIcon />, run: () => settings("harnesses") },
      { id: "credentials", group: "Go to", label: "OMP", words: "settings accounts credentials keys providers", icon: <GearSixIcon />, run: () => settings("credentials") },
      { id: "connectors", group: "Go to", label: "Connectors", words: "settings apps mcp", icon: <GearSixIcon />, run: () => settings("connectors") },
    ];
    const needle = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const shown: Record<string, number> = {};
    return choices.filter(row => {
      const text = `${row.label} ${row.detail ?? ""} ${row.words ?? ""}`.toLowerCase();
      if (!needle.every(word => text.includes(word))) return false;
      shown[row.group] = (shown[row.group] ?? 0) + 1;
      return shown[row.group] <= (needle.length ? 20 : emptyLimit[row.group] ?? 20);
    });
    // The actions only close over the app's own setters, so the list follows the data and the query.
  }, [chats, query, workspace, mentions]); // eslint-disable-line react-hooks/exhaustive-deps
  const index = Math.min(cursor, rows.length - 1);
  useEffect(() => { list.current?.querySelector("[data-cursor]")?.scrollIntoView({ block: "nearest" }); }, [index, query]);
  const pick = (row?: Choice) => { if (row) { close(); row.run(); } };
  return <Dialog.Root open onOpenChange={open => { if (!open) close(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="overlay-scrim" />
      <Dialog.Content data-app-modal="" className="command-palette" aria-describedby={undefined} onCloseAutoFocus={event => event.preventDefault()}>
        <Dialog.Title className="sr-only">Search Ryoni</Dialog.Title>
        <label><MagnifyingGlassIcon size={16} /><input autoFocus value={query} role="combobox" aria-expanded aria-controls="command-results" aria-activedescendant={rows[index] && `command-${index}`}
          aria-label="Search chats, messages, bots and actions" placeholder="Search chats, messages, bots and actions" onChange={event => { setQuery(event.target.value); setCursor(0); }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
            if (step && rows.length) { event.preventDefault(); setCursor((index + step + rows.length) % rows.length); }
            else if (event.key === "Enter") { event.preventDefault(); pick(rows[index]); }
            else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") { event.preventDefault(); event.stopPropagation(); close(); }
          }} /></label>
        <div id="command-results" role="listbox" aria-label="Results" ref={list}>
          {rows.map((row, at) => <div key={`${row.group}-${row.id}`} role="presentation">
            {row.group !== rows[at - 1]?.group && <h3>{row.group}</h3>}
            <button type="button" role="option" id={`command-${at}`} tabIndex={-1} aria-selected={at === index} data-cursor={at === index || undefined}
              onPointerMove={() => setCursor(at)} onClick={() => pick(row)}>
              {row.icon}<span>{row.label}</span>{row.detail && <small>{row.detail}</small>}{row.keys && <kbd>{row.keys}</kbd>}
            </button>
          </div>)}
          {!rows.length && <p>Nothing matches “{words.join(" ")}”.</p>}
        </div>
        {asked.length >= 3 && (!mentions || mentions.partial) && <div className="command-note" role="status">
          {mentions ? "Older chats were not searched. More words find them sooner." : "Searching what was said in chats…"}</div>}
        <footer><span><kbd>↑</kbd><kbd>↓</kbd> Move</span><span><kbd>Enter</kbd> Open</span><span><kbd>Esc</kbd> Close</span></footer>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
