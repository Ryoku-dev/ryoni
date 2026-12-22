import { ArrowClockwiseIcon, CaretRightIcon, CheckIcon, ClipboardIcon, MagnifyingGlassIcon } from "@phosphor-icons/react";
import { useState } from "react";
import type { EngineCall } from "../../engine-api";
import type { RyokuAgentManifest, RyokuAgentOperation, RyokuCommandReference } from "./ryoku-agent-api";
import { Button } from "../../ui/button";
import { ChoiceSelect } from "../../ui/choice-select";
import { SettingsSkeleton } from "../../ui/skeleton";
import "./ryoku-command-catalog.css";

const desktopGroup = "ryoku-desktop";
const wmGroup = "window-manager";
const agentGroups = [{ id: desktopGroup, label: "Ryoku desktop" }, { id: wmGroup, label: "Windows & displays" }];
const pageSize = 36;

type CatalogEntry = {
  id: string; group: string; title: string; command: string; description?: string;
  argumentHelp?: string; tags?: string[]; approval?: boolean; privileged?: boolean; required?: string;
  compositors?: string[]; editions?: string[];
};

function agentEntry(operation: RyokuAgentOperation): CatalogEntry {
  const argumentHelp = operation.arguments.map(argument => `${argument.name} (${argument.choices?.join(" / ") ?? argument.type})`).join(" · ");
  const args = operation.arguments.map(argument => `<${argument.name}>`);
  return {
    id: operation.id, group: operation.source === "wm" ? wmGroup : desktopGroup, title: operation.label,
    command: ["ryoku", "agent", "run", ...(operation.access === "confirm" ? ["--confirm"] : []), operation.id, ...args].join(" "),
    argumentHelp, description: operation.hint, approval: operation.access === "confirm",
  };
}

function formatName(name: string) { return name.slice(0, 1).toUpperCase() + name.slice(1); }

export function RyokuCommandCatalog({ call, manifest, loading, refresh, check }: {
  call: EngineCall; manifest?: RyokuAgentManifest; loading: boolean; refresh: () => Promise<void>;
  /** Opens Ryoku's own System check when its agent command is missing. */
  check?: () => void;
}) {
  const [tab, setTab] = useState<"agent" | "kit">("agent");
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState("");
  const [limit, setLimit] = useState(pageSize);
  const [open, setOpen] = useState("");
  const [copied, setCopied] = useState("");
  const [reference, setReference] = useState<RyokuCommandReference>();
  const [reading, setReading] = useState(false);
  const local = tab === "agent";
  const groups = local ? agentGroups : reference?.groups ?? [];
  const commands: CatalogEntry[] = local ? (manifest?.operations ?? []).map(agentEntry) : reference?.commands ?? [];
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const labels = new Map(groups.map(({ id, label }) => [id, label]));
  const matching = commands.filter(row => {
    if (group && row.group !== group) return false;
    const text = [row.title, row.command, row.description, row.argumentHelp, labels.get(row.group), ...row.tags ?? []]
      .join(" ").toLocaleLowerCase();
    return words.every(word => text.includes(word));
  });
  let remaining = limit;

  async function loadKit() {
    setReading(true);
    try { setReference((await call({ op: "ryoku-agent-reference" }))?.ryokuCommandReference); }
    finally { setReading(false); }
  }

  function chooseTab(value: typeof tab) {
    if (tab === value) return;
    setTab(value);
    setGroup("");
    setOpen("");
    setLimit(pageSize);
    if (value === "kit" && !reference && !reading) void loadKit();
  }

  const pending = local ? loading : reading;
  // The owner came to this page for the switches. The list of commands is a reference, so it waits
  // behind its heading with a count, instead of opening on forty rows nobody asked for.
  const count = local ? manifest?.live ? manifest.operations.length : undefined : reference?.commands.length;
  // A dead end names the reason and the way out, so the owner knows what to do next.
  const empty = commands.length ? "No matching commands."
    : !local ? "Ryoku's command reference did not come back. Refresh to try again."
    : !manifest ? "The ryoku agent command was not found here, so there is no list to show."
    : !manifest.live ? "Open a Ryoku desktop session to use agent commands."
    : "Ryoku answered with an empty list. Its manifest may be from another version.";

  return <details className="ryoku-command-catalog" data-slot="settings-group">
    <summary className="field settings-row ryoku-catalog-head">
      <h2 id="ryoku-catalog-heading">Commands Ryoni can run<small>What an agent can run on this desktop.</small></h2>
      <span className="ryoku-catalog-count">{pending ? "Checking…" : count === undefined ? "Needs a Ryoku session" : `${count} ${count === 1 ? "command" : "commands"}`}</span>
    </summary>
    <div className="ryoku-catalog-tools">
        <span className="ryoku-catalog-tabs" role="group" aria-label="Command library">
          <Button type="button" size="compact" variant={local ? "secondary" : "ghost-muted"} aria-pressed={local}
            onClick={() => chooseTab("agent")}>Agent commands</Button>
          <Button type="button" size="compact" variant={!local ? "secondary" : "ghost-muted"} aria-pressed={!local}
            onClick={() => chooseTab("kit")}>Kit reference</Button>
        </span>
        <Button type="button" size="icon-xs" variant="ghost-muted" aria-label="Refresh commands" title="Refresh commands"
          disabled={pending} onClick={() => void (local ? refresh() : loadKit())}><ArrowClockwiseIcon /></Button>
    </div>
    {!!commands.length && <div className="ryoku-catalog-filters">
      <label className="credential-search"><MagnifyingGlassIcon size={15} />
        <input type="search" aria-label="Search Ryoku commands" placeholder="Search commands…" value={query}
          onChange={event => { setQuery(event.target.value); setLimit(pageSize); }} />
      </label>
      <ChoiceSelect aria-label="Command category" value={group} onValueChange={next => { setGroup(next); setLimit(pageSize); }}>
        <option value="">All categories</option>
        {groups.map(row => <option key={row.id} value={row.id}>{row.label}</option>)}
      </ChoiceSelect>
    </div>}
    <div className="ryoku-catalog-results" aria-label={local ? "Agent command list" : "Super+K command list"}>
      {matching.length ? groups.map(section => {
        const rows = matching.filter(row => row.group === section.id).slice(0, Math.max(0, remaining));
        remaining -= rows.length;
        if (!rows.length) return null;
        return <div key={section.id}>
          <h3 className="ryoku-catalog-group">{section.label}</h3>
          {rows.map(row => {
            const expanded = row.id === open;
            const requirements = [
              row.approval ? "Approval required in Ryoni" : "",
              row.privileged ? "System privileges required" : "",
              "danger" in row && row.danger ? "Destructive command" : "",
              row.required,
              row.compositors?.length ? row.compositors.map(formatName).join(" / ") : "",
              row.editions?.length ? row.editions.map(formatName).join(" / ") : "",
            ].filter(Boolean);
            return <div className="ryoku-catalog-item" key={row.id}>
              <button type="button" className="ryoku-catalog-row" aria-expanded={expanded} onClick={() => setOpen(expanded ? "" : row.id)}>
                <CaretRightIcon size={12} />
                <span><strong>{row.title}</strong><code title={row.command}>{row.command}</code></span>
                {row.approval && <small>Approval</small>}
              </button>
              {expanded && <div className="ryoku-catalog-detail">
                {row.description && <p>{row.description}</p>}
                {row.argumentHelp && <p>{row.argumentHelp}</p>}
                {!!requirements.length && <p>{requirements.join(" · ")}</p>}
                <div>
                  <code>{row.command}</code>
                  <Button type="button" size="compact" variant="secondary" onClick={() => {
                    void window.ryoni?.copyText(row.command).then(ok => setCopied(ok ? row.id : ""), () => setCopied(""));
                  }}>{copied === row.id ? <CheckIcon /> : <ClipboardIcon />}{copied === row.id ? "Copied" : "Copy command"}</Button>
                </div>
              </div>}
            </div>;
          })}
        </div>;
      }) : pending ? <SettingsSkeleton rows={1} /> : <div className="ryoku-catalog-empty" role="status">
        <p>{empty}</p>
        {!commands.length && <span className="ryoku-catalog-empty-actions">
          <Button type="button" size="compact" variant="secondary" onClick={() => void (local ? refresh() : loadKit())}>Refresh</Button>
          {local && !manifest && check && <Button type="button" size="compact" variant="ghost-muted" onClick={check}>System check</Button>}
        </span>}
      </div>}
      {matching.length > limit && <Button className="ryoku-catalog-more" type="button" variant="ghost-muted" size="compact"
        onClick={() => setLimit(count => count + pageSize)}>Show more commands</Button>}
    </div>
    {!!commands.length && <footer className="ryoku-catalog-footer">
      <span>{matching.length === commands.length ? `${commands.length} commands` : `${matching.length} of ${commands.length} commands`}</span>
      {!local && <span>Super+K · Commands</span>}
    </footer>}
  </details>;
}
