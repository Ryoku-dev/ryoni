import { CaretRightIcon as ChevronRight, CommandIcon as Command } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import type { OmpCommand } from "../../chat/chat-api";

export const desktopCommands = [
  { name: "help", description: "Browse commands" },
  { name: "new", description: "Start a conversation in this folder" },
  { name: "resume", description: "Find a saved conversation" },
  { name: "fork", description: "Continue a copy of this conversation" },
  { name: "btw", description: "Ask a side question here", input: { hint: "[question]" } },
  { name: "goal", description: "Set or manage the conversation’s goal", input: { hint: "[objective]" }, subcommands: [
    { name: "set", description: "Set an objective and start working", usage: "[--budget tokens] <objective>" },
    { name: "show", description: "Show the current goal" },
    { name: "pause", description: "Pause the current goal" },
    { name: "resume", description: "Resume a paused goal" },
    { name: "drop", description: "Clear the current goal" },
  ] },
  { name: "copy", description: "Copy a reply, code, or link", subcommands: [{ name: "code" }, { name: "cmd" }, { name: "link" }] },
  { name: "branch", aliases: ["rewind"], description: "Rewind to a point in the conversation" },
  { name: "hub", aliases: ["subagents"], description: "View this session’s subagents" },
  { name: "queue", description: "Queue a follow-up message", input: { hint: "<message>" } },
  { name: "restart", description: "Reconnect the native session" },
  { name: "clear", description: "Clear the model’s context in this session" },
  { name: "compact", description: "Shorten this chat to keep it quick" },
  { name: "tree", description: "Browse and switch conversation branches" },
  { name: "rename", description: "Change the conversation name" },
  { name: "harness", description: "Choose a harness" },
  { name: "model", aliases: ["models"], description: "Choose a model" },
  { name: "export", description: "Save this conversation as HTML" },
  { name: "effort", description: "Choose reasoning effort" },
  { name: "login", aliases: ["setup", "providers"], description: "Connect a provider" },
  { name: "logout", description: "Manage connected provider accounts" },
  { name: "settings", description: "Open settings for this harness" },
  { name: "skills", description: "Manage discovered skills" },
  { name: "hotkeys", description: "Show Ryoni’s chat shortcuts" },
] as OmpCommand[];

// These commands work before there is a session for the conversation.
export const draftCommands = new Set(["goal", "help", "new", "resume", "harness", "model", "effort", "login", "logout", "settings", "skills", "hotkeys"]);

/** OMP handles token budgets directly. Other harnesses use monitored bot work. */
export function matchCommands(commands: OmpCommand[], text: string, omp = true, draft = false, ryoni = false) {
  const query = text.trimStart().slice(1).toLowerCase();
  const all = new Map(commands.map(command => [command.name, command]));
  for (const command of desktopCommands) {
    if (draft && !draftCommands.has(command.name)) continue;
    // Shortening uses Ryoni's own compact call, which other agents do not have here.
    if (command.name === "compact" && !ryoni) continue;
    if (command.name === "goal" && !omp) {
      all.set(command.name, { ...command, description: "Start a goal and follow the bots here",
        subcommands: command.subcommands?.map(item => item.name === "set" ? { ...item, usage: "<objective>" } : item) });
      continue;
    }
    const native = all.get(command.name);
    all.set(command.name, { ...command, ...native, aliases: [...new Set([...(command.aliases ?? []), ...(native?.aliases ?? [])])] });
  }
  const index = query.search(/\s/);
  if (index >= 0) {
    const root = query.slice(0, index), tail = query.slice(index).trimStart();
    const command = [...all.values()].find(item => item.name === root || item.aliases?.includes(root));
    return (command?.subcommands ?? []).filter(item => item.name.toLowerCase().includes(tail))
      .map(item => ({ ...item, name: `${root} ${item.name}`, input: item.usage ? { hint: item.usage } : undefined }));
  }
  return [...all.values()].filter(command => [command.name, ...(command.aliases ?? [])].some(name => name.toLowerCase().includes(query)))
    .sort((a, b) => Number(b.name.startsWith(query)) - Number(a.name.startsWith(query)) || a.name.localeCompare(b.name));
}

export function OmpCommands({ commands, pick, cursor, setCursor }: {
  commands: OmpCommand[]; pick: (command: OmpCommand) => void; cursor: number; setCursor: (value: number) => void;
}) {
  const [limit, setLimit] = useState(120);
  useEffect(() => {
    if (cursor < 0) return;
    if (cursor >= limit) setLimit(cursor + 1);
    document.getElementById(`omp-command-${cursor}`)?.scrollIntoView({ block: "nearest" });
  }, [cursor, limit]);
  return <div className="omp-popup omp-command-popup" aria-label="Commands">
    <header><Command size={14} /> Commands</header>
    <div className="omp-popup-list" onScroll={event => {
      const element = event.currentTarget;
      if (element.scrollHeight - element.scrollTop - element.clientHeight < 80) setLimit(value => value + 60);
    }}>
      {!commands.length && <p role="status">No commands match.</p>}
      {commands.slice(0, limit).map((command, index) => (
        <button type="button" id={`omp-command-${index}`} className="omp-popup-option" key={command.name} data-highlight={index === cursor || undefined}
          onMouseMove={() => setCursor(index)} onMouseDown={event => event.preventDefault()} onClick={() => pick(command)}>
          <span><strong>/{command.name}{command.input?.hint && <em>{command.input.hint}</em>}</strong>
            {command.description && <small>{command.description}</small>}</span><ChevronRight size={14} />
        </button>
      ))}
    </div>
    <footer><kbd>↑</kbd><kbd>↓</kbd> Select <kbd>Tab</kbd> Complete <kbd>Esc</kbd> Close</footer>
  </div>;
}
