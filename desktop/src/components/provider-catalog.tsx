import { CheckIcon, MagnifyingGlassIcon } from "@phosphor-icons/react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { EngineCall } from "../engine-api";
import { poolCatalog } from "../harness/pool-api";
import type { CatalogEntry, HarnessRequest, HarnessStatus } from "../harness/harness-api";
import { RyoniConnections } from "../harness/ryoni-connections";
import { CustomProviders } from "../harness/custom-providers";
import { SettingsSkeleton } from "../ui/skeleton";

// One question first, how to pay, so free tiers, plans and keys never share a list
const doors = [
  ["free", "Free", "No card. Each has a daily limit, and Ryoni moves on when one runs out."],
  ["plan", "A plan you pay for", "Sign in with a monthly plan you already have, like Claude Pro or ChatGPT Plus."],
  ["key", "API key", "Pay the provider for what you use. Paste a key from its website."],
  ["custom", "Custom server", "Any OpenAI-compatible endpoint. Paste its URL and Ryoni fetches its models."],
] as const;
export type Door = typeof doors[number][0];
const free = new Set(poolCatalog.map(item => item.id));
const shownBeforeSearch = 24;
// two ChatGPT sign-ins that reach different models
const planNotes: Record<string, string> = { openai: "ChatGPT plan, API models", "openai-codex": "ChatGPT plan, Codex models" };

export function ProviderCatalog({ call, row, busy, change, refresh, version, freeDoor, door: initial, openLocal }: {
  call: EngineCall; row: HarnessStatus; busy: boolean; refresh: () => void; version: string;
  change: (action: Extract<HarnessRequest, { id: "ryoni" }>) => Promise<boolean>;
  /** the free providers and their keys, which the pool page draws */
  freeDoor: ReactNode; door: Door;
  /** models on this computer have a page of their own */
  openLocal?: () => void;
}) {
  const [entries, setEntries] = useState<CatalogEntry[]>();
  const [door, setDoor] = useState<Door>(initial);
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<string>();
  const panel = useRef<HTMLLIElement>(null);
  // read again whenever the connections change, so "Connected" stays true
  useEffect(() => { void call({ op: "harness-catalog", id: "ryoni" }).then(reply => setEntries(reply?.catalog ?? []), () => setEntries([])); }, [call, version]);
  useEffect(() => { panel.current?.scrollIntoView({ block: "nearest" }); }, [chosen]);

  const shown = useMemo(() => {
    const words = door === "key" ? query.trim().toLowerCase() : "";
    return (entries ?? []).filter(entry => entry.id !== "ember").filter(entry => door === "plan" ? !!entry.subscription : door === "key" ? entry.key && entry.id !== "local" : false)
      .filter(entry => !words || `${entry.name} ${entry.id}`.toLowerCase().includes(words))
      .sort((a, b) => Number(!!b.connected) - Number(!!a.connected) || Number(!!b.featured) - Number(!!a.featured) || a.name.localeCompare(b.name));
  }, [entries, door, query]);
  const limit = door === "key" && !query ? shownBeforeSearch : 120;
  const connect = (entry: CatalogEntry) => <RyoniConnections entry={entry} row={row} busy={busy} call={call} change={change} refresh={refresh}
    mode={door === "plan" ? "plan" : door === "key" ? "key" : undefined} />;

  return <section className="pool-lane provider-catalog" data-setting="provider-add" aria-label="Add a provider">
    <div className="settings-section-heading"><h2>Add a provider</h2><p>How do you want to pay for answers?</p></div>
    <div className="provider-doors" role="radiogroup" aria-label="How to pay">
      {doors.map(([id, label, about]) => <button type="button" key={id} role="radio" aria-checked={door === id}
        onClick={() => { setDoor(id); setChosen(undefined); }}>
        <strong>{label}</strong><small>{about}</small></button>)}
    </div>
    {openLocal && <p className="pool-note">Models that run on this computer, and servers like Ollama, are under <button type="button" className="pool-link" onClick={openLocal}>Local models</button>.</p>}
    {door === "free" ? freeDoor
      : door === "custom" ? <div className="provider-connect"><CustomProviders entries={entries ?? []} row={row} busy={busy} change={change} call={call} refresh={refresh} /></div>
      : <>
        {door === "key" && <label className="provider-search"><MagnifyingGlassIcon aria-hidden="true" />
          <input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder={entries ? `Search ${entries.filter(entry => entry.key).length} providers` : "Search providers"}
            aria-label="Search providers" spellCheck={false} /></label>}
        {!entries ? <SettingsSkeleton /> : !shown.length ? <p className="pool-empty">No provider matches.</p>
          : <ul className="provider-grid">{shown.slice(0, limit).flatMap(entry => [<li key={entry.id}>
            <button type="button" className="provider-tile" aria-pressed={chosen === entry.id} aria-expanded={chosen === entry.id} data-connected={entry.connected || undefined}
              onClick={() => setChosen(chosen === entry.id ? undefined : entry.id)}>
              <span className="pool-initial" aria-hidden="true">{entry.name.slice(0, 1)}</span>
              <span className="provider-tile-text"><strong>{entry.name}</strong>
                <small>{door === "plan" ? planNotes[entry.id] ?? entry.subscription : entry.models ? `${entry.models} models` : "Models load once connected"}</small></span>
              {entry.connected ? <span className="provider-badge" data-on><CheckIcon weight="bold" />Connected</span>
                : door === "key" && free.has(entry.id) ? <span className="provider-badge">Free tier</span> : null}
            </button>
          </li>,
          // the form sits on the row under its tile: the grid's dense flow pulls the tiles after it up
          chosen === entry.id && <li key="connect" ref={panel} className="provider-connect">
            <h3><span className="pool-initial" aria-hidden="true">{entry.name.slice(0, 1)}</span>{entry.name}
              {entry.source === "models.dev" && <small>OpenAI-compatible</small>}</h3>
            {/* tried 2026-12-17: Zen refuses its free models to any client but OpenCode's own */}
            {entry.id === "opencode" && <p className="pool-empty">OpenCode Zen’s free models answer only inside OpenCode: pick OpenCode in a chat for those. Here Zen bills each request to your key.</p>}
            {connect(entry)}
          </li>])}</ul>}
        {shown.length > limit && <p className="pool-empty">{shown.length - limit} more: search to find them.</p>}
      </>}
  </section>;
}
