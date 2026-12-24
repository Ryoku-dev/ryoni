import { ArrowUpIcon, CircleNotchIcon, FolderOpenIcon } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import type { EngineCall } from "../engine-api";
import { chatMessageLimit, takesTasks, type Workspace } from "../model";
import { environmentStorageKey } from "../ssh-environment-api";
import { Button } from "../ui/button";
import { ChoiceSelect } from "../ui/choice-select";
import { Overlay } from "../ui/overlay";
import { DraftWarning } from "./composer-comfort";

// Keep the board, each worker on the map and each message separate while Ryoni is open.
type Draft = { text: string; botId: string; project: string };
const drafts = new Map<string, Draft>();

export function TaskComposer({ workspace, call, made, focus, botId: chosen, source }: {
  workspace: Workspace; call: EngineCall; made: (taskId: string) => void; focus?: boolean;
  botId?: string;
  source?: { chat: string; id: string; text: string; goal?: boolean; project?: string; close: () => void };
}) {
  const key = environmentStorageKey(source ? `message:${source.chat}:${source.id}` : chosen === undefined ? "board" : `map:${chosen}`);
  const [value, setValue] = useState(() => drafts.get(key) ?? {
    text: source?.text ?? "", botId: chosen && takesTasks({ id: chosen }) ? chosen : "", project: source?.project ?? "",
  });
  const [pending, setPending] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const bots = workspace.bots.filter(takesTasks);
  const projects = workspace.ompProjects?.filter(path => !workspace.hiddenOmpProjects?.includes(path)) ?? [];
  if (value.project && !projects.includes(value.project)) projects.unshift(value.project);
  const owner = bots.find(bot => bot.id === value.botId);
  const missingBot = !!value.botId && !owner;
  const ready = !!value.text.trim() && value.text.length <= chatMessageLimit && !pending && !missingBot && !owner?.paused;
  function set(change: Partial<Draft>) {
    const next = { ...value, ...change };
    drafts.set(key, next);
    setValue(next);
  }
  useEffect(() => { if (focus && !source) input.current?.focus(); }, [focus, !!source]);

  async function submit() {
    if (!ready) return;
    setPending(true);
    try {
      const reply = await call({ op: "task-create", text: value.text, botId: value.botId || undefined,
        project: value.project || undefined, sourceChat: source?.chat, goal: source?.goal });
      if (!reply?.taskId) return;
      if (drafts.get(key) === value) drafts.delete(key);
      setValue({ ...value, text: "" });
      made(reply.taskId);
    } finally { setPending(false); }
  }

  const form = <form className="task-composer" onSubmit={event => { event.preventDefault(); void submit(); }}>
    <textarea ref={input} data-initial-focus={source ? "" : undefined} rows={source ? 4 : 1} aria-label={source?.goal ? "Goal objective" : "New task"} disabled={pending} placeholder={source?.goal ? "What should the finished result look like?" : "Describe a task"} value={value.text} onChange={event => set({ text: event.target.value })}
      onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void submit(); } }} />
    <DraftWarning text={value.text} />
    {missingBot && <p role="alert">This bot is unavailable. Choose who should take the task.</p>}
    {owner?.paused && <p role="status">{owner.name} is paused. Resume this bot or choose another.</p>}
    <div>
      <ChoiceSelect compact disabled={pending} aria-label="Who does it" value={value.botId} onValueChange={id => set({ botId: id })}>
        {missingBot && <option value={value.botId} disabled>Unavailable bot</option>}
        <option value="">Choose automatically</option>
        {bots.map(bot => <option key={bot.id} value={bot.id} disabled={bot.paused} data-detail={bot.paused ? "Paused" : bot.jobTitle}>{bot.name}</option>)}
      </ChoiceSelect>
      {!!projects.length && <ChoiceSelect compact disabled={pending} aria-label="Project" value={value.project} onValueChange={project => set({ project })}>
        <option value="">{owner?.project ? "Bot’s project" : "Bot’s folder"}</option>
        {projects.map(path => <option key={path} value={path}>{path.split("/").at(-1)}</option>)}
      </ChoiceSelect>}
      <Button disabled={pending} type="button" variant="ghost-muted" size="icon-xs" title="Choose project folder" aria-label="Choose project folder"
        onClick={async () => { const project = await window.ryoni?.selectOmpDirectory(); if (project) set({ project }); }}><FolderOpenIcon /></Button>
      {source ? <Button type="submit" size="sm" disabled={!ready}>{pending ? "Starting…" : source.goal ? "Start goal" : "Assign task"}</Button>
        : <Button type="submit" size="icon-sm-pill" aria-label="Hand over" title="Hand over" disabled={!ready}>{pending ? <CircleNotchIcon className="animate-spin" /> : <ArrowUpIcon weight="bold" />}</Button>}
    </div>
  </form>;
  if (!source) return form;
  return <Overlay title={source.goal ? "New goal" : "Create task from message"} open close={() => { if (!pending) source.close(); }}
    description={source.goal ? "Pick a bot or let Ryoni choose. Progress, questions and the reviewed result will appear in this chat." : "Review the brief and choose a bot. Attachments stay in this chat. Ryoni checks the result."}>
    {form}
  </Overlay>;
}
