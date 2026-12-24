import { MagnifyingGlassIcon as Search, PlusIcon } from "@phosphor-icons/react";
import { useState } from "react";
import { botAccess, permissionLabels, takesTasks, type Bot } from "../model";
import { BotPortrait, characterOf } from "../ui/bot-portrait";
import { Button } from "../ui/button";
import { quoted, quoteLimit } from "./chat-reading";
import { Overlay } from "../ui/overlay";

export function ChooseChatBot({ bots, close, choose, create, reply, exclude, assign, project }: {
  bots: Bot[];
  close: () => void;
  choose: (bot: Bot, draft?: string) => void;
  reply?: string;
  exclude?: string;
  project?: string;
  assign?: (owner: Bot, text: string, project?: string) => Promise<boolean>;
  create: (draft?: string) => void;
}) {
  const [excerpt, setExcerpt] = useState(() => reply?.trim().slice(0, quoteLimit) ?? "");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string>();
  const [task, setTask] = useState(false);
  const [brief, setBrief] = useState("");
  const [includeProject, setIncludeProject] = useState(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const available = bots.filter(bot => task ? takesTasks(bot) && !bot.paused : bot.id !== exclude);
  const visible = available.filter(bot => `${bot.name} ${bot.jobTitle ?? ""} ${bot.purpose}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const owner = visible.find(bot => bot.id === selected);
  const draft = reply ? quoted(excerpt) + "\n\nWhat would you recommend?" : undefined;
  const ready = owner && !pending && (!reply || !!excerpt.trim()) && (!task || !!brief.trim());
  async function submit() {
    if (!ready || !owner) return;
    if (!task || !assign) { choose(owner, draft); return; }
    setFailed(false);
    setPending(true);
    const text = brief.trim() + "\n\nExcerpt for reference only\n" + quoted(excerpt);
    try {
      if (!await assign(owner, text, includeProject ? project : undefined)) setFailed(true);
    } finally { setPending(false); }
  }
  return (
    <Overlay title={task ? "Give a bot a task" : reply ? "Discuss with a bot" : "New conversation"}
      description={task ? "The worker gets your brief and excerpt. Controller checks the result. Follow progress here in your chat."
        : reply ? "Only this excerpt goes into a new draft. You can edit it before sending." : "Choose the bot you want to talk to."}
      open close={() => { if (!pending) close(); }} footer={
      <>
        {!task ? <Button variant="ghost-muted" disabled={!!reply && !excerpt.trim()} onClick={() => create(draft)}><PlusIcon /> New bot</Button>
          : <Button variant="ghost-muted" disabled={pending} onClick={close}>Cancel</Button>}
        {!!available.length && <Button type="submit" form="choose-chat-bot" disabled={!ready}>
          {task ? pending ? "Assigning…" : "Assign task" : reply ? "Open draft" : "Start conversation"}
        </Button>}
      </>
    }>
      <form id="choose-chat-bot" onSubmit={event => { event.preventDefault(); void submit(); }}>
        {reply && assign && <div className="handoff-mode" role="group" aria-label="What to do with this excerpt">
          <Button type="button" variant="ghost-muted" size="sm" aria-pressed={!task} disabled={pending} onClick={() => setTask(false)}>Discuss</Button>
          <Button type="button" variant="ghost-muted" size="sm" aria-label="Assign a task" aria-pressed={task} disabled={pending} onClick={() => setTask(true)}>Assign a task</Button>
        </div>}
        {task && <label className="field discussion-excerpt">
          <span>What should the bot deliver?</span>
          <textarea rows={2} aria-label="Task brief" disabled={pending} value={brief} maxLength={12000}
            placeholder="Describe the result and how to check it…" onChange={event => setBrief(event.target.value)} />
        </label>}
        {reply && <label className="field discussion-excerpt">
          <span>Excerpt {reply.trim().length > quoteLimit && <small>First {quoteLimit.toLocaleString()} characters</small>}</span>
          <textarea aria-label="Excerpt" maxLength={quoteLimit} rows={task ? 2 : 4} disabled={pending} value={excerpt} onChange={event => setExcerpt(event.target.value)} />
        </label>}
        {task && project && <label className="handoff-folder">
          <input type="checkbox" aria-label="Include project folder" checked={includeProject} disabled={pending} onChange={event => setIncludeProject(event.target.checked)} />
          <span>Include project folder <small>{project}</small></span>
        </label>}
        {available.length ? <>
          <label className="settings-search-field"><Search size={16} />
            <input autoFocus disabled={pending} aria-label="Search bots" placeholder="Find by name or role…" value={query} onChange={event => setQuery(event.target.value)} />
          </label>
          <fieldset className="chat-bot-list" disabled={pending}>
            <legend className="sr-only">Bots</legend>
            {visible.map(bot => (
              <label className="chat-bot-choice" key={bot.id}>
                <input type="radio" name="chat-bot" checked={selected === bot.id} onChange={() => setSelected(bot.id)} />
                <BotPortrait character={characterOf(bot)} />
                <span><strong>{bot.name}</strong>{task ? <small>{bot.jobTitle && bot.jobTitle + " · "}{permissionLabels[botAccess(bot)]}
                  {(bot.memoryUse ?? "all") === "all" && " · Includes bot notes"}</small> : bot.purpose && <small>{bot.purpose}</small>}</span>
              </label>
            ))}
            {!visible.length && <p>No matching bots.</p>}
          </fieldset>
        </> : <p className="sidebar-empty">{task ? "Create or resume a worker to assign a task." : "Create a bot to start a conversation."}</p>}
        {failed && <p role="alert">Couldn’t assign this task. The brief is still here. Check the worker and try again.</p>}
      </form>
    </Overlay>
  );
}
