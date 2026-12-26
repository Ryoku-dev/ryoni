import { ArrowDownIcon, ArrowSquareOutIcon, ArrowUpIcon, CaretDownIcon, CheckIcon, CopyIcon, DotsSixVerticalIcon, LightningIcon, XIcon } from "@phosphor-icons/react";
import { Fragment, useCallback, useEffect, useRef, useState, type DragEvent, type FormEvent, type ReactNode } from "react";
import type { EngineCall } from "../engine-api";
import { learnedNames, poolCatalog, poolModelOf, poolModels, type PoolCatalogModel, type PoolCatalogProvider, type PoolLogEntry, type PoolMemberStatus, type PoolModelId, type PoolReply, type PoolStatus, type PoolTier } from "../harness/pool-api";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { SettingsDialog } from "../ui/settings-dialog";
import { SettingsGroup } from "../ui/settings-group";
import { SettingsSkeleton } from "../ui/skeleton";
import { emberPlanPage, ryoniProviders, type HarnessRequest } from "../harness/harness-api";
import { poolMemberLine, timeLeft } from "../lib/pool-line";
import { ProviderCatalog } from "./provider-catalog";
import { useHarnesses } from "../harness/use-harnesses";
import "./model-pool.css";

const catalog = new Map(poolCatalog.map(item => [item.id, item]));
const number = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat();
let offered = new Map<string, PoolCatalogModel[]>();
// the free providers come from the catalog; connected ones (keys, plans) from the pool's status
const nameOf = (id: string) => catalog.get(id)?.name ?? learnedNames.get(id) ?? ryoniProviders[id as keyof typeof ryoniProviders] ?? id;
const providerOf = (member: PoolMemberStatus): PoolCatalogProvider => catalog.get(member.id)
  ?? { id: member.id, name: member.name, tier: member.tier, baseUrl: member.gateway ? "gateway" : "", models: member.available, ryoni: member.id, subscription: member.subscription, keyless: member.keyless };
const modelName = (provider: string, id?: string) => (offered.get(provider) ?? catalog.get(provider)?.models)?.find(model => model.id === id)?.name ?? id ?? "";
const ago = (at: number) => { const s = Math.round((Date.now() - at) / 1000); return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`; };
const until = (at: number) => timeLeft(at);
const stateWords: Record<PoolMemberStatus["state"], string> = { ready: "Ready", cooling: "Resting", off: "Off", "no-key": "Add a key", rejected: "Key refused" };
// The diamond only carries the state's colour, so the row says in words what that colour means.
const stateReason: Record<PoolMemberStatus["state"], string> = {
  ready: "Answering now", cooling: "Resting after errors or a rate limit, and it comes back",
  off: "Off: Ryoni Auto and Paid skip it", "no-key": "No key saved here yet, so Ryoni cannot use it", rejected: "The provider refused the saved key",
};
// "tokens this minute" fits a row as "tok/min", a plan's "% of the 5-hour window" as "% of 5h"
const short = (label: string) => label.replace("% of the 5-hour window", "% of 5h").replace("% of the weekly limit", "% of week").replace("requests", "req").replace("tokens", "tok").replace(" this minute", "/min").replace(" this hour", "/hr")
  .replace(" today", "/day").replace(" this month", "/mo").replace("free req/day", "free/day");
const paidWords: Partial<Record<PoolMemberStatus["state"], string>> = { "no-key": "Not connected" };

/** What a pool row says until it has a provider to use. Some free providers need no key. */
export const poolMissing = { free: "Turn on a free provider below. Some need no key.", paid: "Turn on a paid provider below",
  auto: "Turn on a provider below. Some free ones need no key.", local: "Add or turn on a model in Settings › Local models." } as const;

/** The line at the top of the page: Ryoni works with nothing added, or the real reason it does not. */
export function poolReadiness(members: PoolMemberStatus[]): { ready: boolean; text: string; keyless?: boolean } {
  const free = members.filter(member => member.tier === "free");
  const live = free.filter(member => member.state === "ready");
  const keyless = live.some(member => member.keyless ?? catalog.get(member.id)?.keyless);
  if (live.length) return { ready: true, keyless, text: `Ryoni is ready. Free models are on.${keyless ? " No key needed." : ""}` };
  if (free.some(member => member.state === "cooling")) return { ready: false, text: "Free models are resting after errors or a rate limit. They come back on their own." };
  if (free.some(member => member.state === "rejected")) return { ready: false, text: "A free provider refused its key. Check the key below." };
  return { ready: false, text: `No free model is answering. ${poolMissing.free}` };
}

export function ModelPool({ call, openLocal }: { call: EngineCall; openLocal?: () => void }) {
  const { harnesses, request } = useHarnesses(call);
  const ryoni = harnesses.find(row => row.id === "ryoni");
  const [connecting, setConnecting] = useState(false);
  const change = useCallback(async (action: Parameters<typeof request>[0]) => { setConnecting(true); const ok = await request(action).catch(() => false); setConnecting(false); return ok; }, [request]);
  // a sign-in finished elsewhere shows up when this page opens
  useEffect(() => { void request({ op: "harnesses", refresh: true }); }, [request]);
  const [pool, setPool] = useState<PoolStatus>();
  const [problem, setProblem] = useState("");
  const [open, setOpen] = useState<string>();
  const [tests, setTests] = useState<Record<string, NonNullable<PoolReply["poolTest"]> | "running">>({});
  const [pulse, setPulse] = useState<PoolLogEntry>();
  const lastLog = useRef<string>(undefined);

  const apply = useCallback((reply?: PoolReply) => {
    if (!reply?.pool) return;
    const newest = reply.pool.log[0];
    // a new request plays once along the flow; at rest nothing moves
    if (lastLog.current !== undefined && newest && newest.id !== lastLog.current) setPulse(newest);
    lastLog.current = newest?.id ?? "";
    for (const member of reply.pool.members) learnedNames.set(member.id, member.name);
    setPool(reply.pool);
  }, []);

  const ask = useCallback(async (request: Parameters<EngineCall>[0]) => {
    try { const reply = await call(request); setProblem(""); apply(reply); return reply; }
    catch (error) { setProblem(error instanceof Error ? error.message : "Could not load provider status."); }
  }, [call, apply]);

  useEffect(() => {
    void ask({ op: "pool" });
    const timer = setInterval(() => { if (!document.hidden) void ask({ op: "pool" }); }, 2500);
    return () => clearInterval(timer);
  }, [ask]);

  async function test(provider?: string, model?: PoolModelId) {
    const id = provider ?? `pool:${model}`;
    setTests(value => ({ ...value, [id]: "running" }));
    const reply = await ask({ op: "pool-test", provider, model });
    setTests(value => ({ ...value, [id]: reply?.poolTest ?? { ok: false, ms: 0, attempts: [], text: "The test did not finish." } }));
  }

  function move(id: string, to: string | number) {
    if (!pool) return;
    const order = pool.order.filter(item => item !== id);
    const at = typeof to === "number" ? to : order.indexOf(to);
    order.splice(Math.max(0, Math.min(order.length, at)), 0, id);
    setPool({ ...pool, order, members: order.map(item => pool.members.find(member => member.id === item)!).filter(Boolean) });
    void ask({ op: "pool-order", order });
  }

  const adding = (freeDoor: ReactNode) => ryoni && <ProviderCatalog call={call} row={ryoni} busy={connecting} change={change} version={(ryoni.connections ?? []).join()}
    refresh={() => void request({ op: "harnesses" })} freeDoor={freeDoor} door="free" openLocal={openLocal} />;
  // keys and plans can be added even while the pool does not answer
  if (!pool) {
    const pending = problem ? <p className="pool-problem" role="alert">{problem}</p> : <SettingsSkeleton />;
    return <div className="pool">{adding(pending) || pending}</div>;
  }
  const members = new Map(pool.members.map(member => [member.id, member]));
  offered = new Map(pool.members.map(member => [member.id, member.available]));
  const keyless = pool.members.find(member => catalog.get(member.id)?.keyless && !member.on);
  const lane = (tier: PoolTier) => pool.order.map(id => members.get(id)!).filter(member => member?.tier === tier);
  const live = pool.members.filter(member => member.state === "ready" || member.state === "cooling");
  const freeLive = live.filter(member => member.tier === "free");
  const firstReply = pool.log.filter(entry => entry.ok).map(entry => entry.attempts.at(-1)!.ms);
  const typical = firstReply.length ? firstReply.sort((a, b) => a - b)[Math.floor(firstReply.length / 2)] : undefined;

  const lanes = (tier: PoolTier) => <section className="pool-lane" aria-label={tier === "free" ? "Free, no card" : "Paid"}>
    {tier === "paid" ? <div className="settings-section-heading"><h2>Paid</h2>
      <p>Providers you pay for: a key or a plan you already have. Pick a model from one of these, or turn one on to let Ryoni Auto and Ryoni Paid use it.</p></div>
      : <><h3 className="pool-group">Free, no card</h3>
        <p className="pool-note">Tried from the top. Drag to change the order. One that fails rests for a while, then comes back. A row that says Add a key needs one from that provider.</p></>}
    <ol className="pool-cards">
      {lane(tier).map((member, index, all) => <PoolCard key={member.id} member={member} provider={providerOf(member)}
        remove={member.tier === "paid" ? () => void change({ op: "harness-disconnect", id: "ryoni", provider: member.id }) : undefined}
        open={open === member.id} toggle={() => setOpen(open === member.id ? undefined : member.id)}
        first={index === 0} last={index === all.length - 1} served={pulse?.provider === member.id ? pulse.id : undefined}
        up={() => move(member.id, all[index - 1].id)} down={() => move(member.id, pool.order.indexOf(all[index + 1].id))}
        drop={from => from !== member.id && members.get(from)?.tier === tier && move(from, member.id)}
        test={() => void test(member.id)} result={tests[member.id]}
        change={patch => ask({ op: "pool-set", provider: member.id, ...patch })} />)}
    </ol>
  </section>;

  return <div className="pool">
    <section className="pool-hero" aria-label="Ryoni Auto, Free and Paid">
      <div className="pool-hero-copy">
        <h2>Ryoni Auto, Free and Paid</h2>
        {(status => <p className="pool-ready" data-problem={!status.ready || undefined} role="status">{status.text}</p>)(poolReadiness(pool.members))}
        <p><strong>Ryoni Auto</strong> tries free providers first, then the paid ones you turn on. If a provider can’t answer, Ryoni tries the next one.</p>
      </div>
      <SettingsGroup className="pool-flow-panel"><PoolFlow key={pulse?.id} members={live} latest={pool.log[0]} fresh={!!pulse && pulse.id === pool.log[0]?.id} /></SettingsGroup>
      <SettingsGroup>
        {(["auto", "free", "paid", "local"] as const).map(id => {
          const item = poolModels[id];
          const ready = id === "local" ? !!ryoni?.models.some(row => poolModelOf(row.provider, row.id) === id) : item.tiers.some(tier => live.some(member => member.tier === tier));
          const result = tests[`pool:${id}`];
          return <div key={id} className="field settings-row" data-setting={id === "auto" ? "ryoni-auto" : undefined}>
            <span>{item.name}<small>{ready ? item.blurb : poolMissing[id]}</small></span>
            <Button size="sm" variant="outline" aria-label={`Test ${item.name}`} disabled={!ready || result === "running"}
              onClick={() => void test(undefined, id)}>{result === "running" ? "Testing…" : "Test"}</Button>
          </div>;
        })}
      </SettingsGroup>
      {Object.entries(tests).filter(([id]) => id.startsWith("pool:")).slice(-1).map(([id, result]) => result !== "running" &&
        <TestResult key={id} result={result} />)}
    </section>

    {problem && <p className="pool-problem" role="alert">{problem}</p>}

    {ryoni && <EmberRow on={!!ryoni.connections?.includes("ember")} problem={ryoni.emberNote} busy={connecting} change={change} />}
    {lane("paid").length > 0 && lanes("paid")}
    {adding(<>
      {!freeLive.length && <div className="pool-start">
        {keyless && <Button size="sm" variant="outline" onClick={() => void ask({ op: "pool-set", provider: keyless.id, on: true }).then(() => test(undefined, "free"))}>
          <LightningIcon weight="fill" /> Start free now, no key</Button>}
        <p>{keyless ? `Uses ${catalog.get(keyless.id)?.name}, which needs no sign-up. ` : ""}For more room, add free keys from Cerebras and Groq: each takes a minute and both answer fast.</p>
      </div>}
      {lanes("free")}
    </>)}

    <SettingsGroup><details className="pool-activity">
      <summary>Provider activity{pool.totals.requests > 0 && <small>{whole.format(pool.totals.requests)} requests</small>}</summary>
      {pool.totals.requests > 0 && <dl className="pool-stats">
        <div><dt>Requests</dt><dd>{whole.format(pool.totals.requests)}</dd></div>
        <div><dt>Rescued</dt><dd>{whole.format(pool.totals.rescued)}</dd></div>
        <div><dt>Tokens</dt><dd>{number.format(pool.totals.input + pool.totals.output)}</dd></div>
        <div><dt>First reply</dt><dd>{typical === undefined ? "–" : `${whole.format(typical)} ms`}</dd></div>
      </dl>}
      {pool.log.length > 0 && <ol className="pool-log" aria-label="Recent requests">{pool.log.slice(0, 14).map(entry => <PoolLogRow key={entry.id} entry={entry} />)}</ol>}
    </details></SettingsGroup>

    <Elsewhere pool={pool} />
  </div>;
}

/** Ember has its own row: it is a model to choose, never a provider the pool or another app can use. */
export function EmberRow({ on, problem, busy, change }: { on: boolean; problem?: string; busy: boolean; change: (action: Extract<HarnessRequest, { id: "ryoni" }>) => Promise<boolean> }) {
  const [note, setNote] = useState("");
  return <SettingsGroup><section className="field settings-row" aria-label="Ryoku Ember">
    <div><h2>Ryoku Ember</h2>
      <small>{on ? "On. New chats open on Ryoku Ember while your plan includes it, and you can choose it in any model menu. It works in Ryoni and Ryoku only, and is not part of Ryoni Auto, Free or Paid. If Auto or Paid has no provider at all, Ryoni answers with Ember."
        : "Use your Ryoku Account for chat, voice and computer use. No API key to paste. It works in Ryoni and Ryoku only."}</small>
      {on && problem && <p role="status" className="settings-attention">{problem}</p>}
      {note && <p role="status" className="settings-attention">{note}</p>}</div>
    <div className="row-actions">
      {on ? <Button size="sm" variant="ghost-destructive" aria-label="Turn off Ryoku Ember" disabled={busy}
        onClick={() => void change({ op: "harness-disconnect", id: "ryoni", provider: "ember" })}>Turn off</Button> : <>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void change({ op: "harness-connect", id: "ryoni", provider: "ember" })
          .then(ok => setNote(ok ? "" : "Sign in to your Ryoku Account in Ryoku Settings first."))}>Use my Ryoku Account</Button>
        <Button size="sm" variant="ghost-muted" onClick={() => void window.ryoni?.openDocumentLink(emberPlanPage)}>What Ember gives you <ArrowSquareOutIcon /></Button>
      </>}
    </div>
  </section></SettingsGroup>;
}

/** The provider flow on its own, for pages other than Models: polls the pool, plays each new request once. */
export function LivePoolFlow({ call }: { call: EngineCall }) {
  const [pool, setPool] = useState<PoolStatus>();
  const [pulse, setPulse] = useState<PoolLogEntry>();
  const lastLog = useRef<string>(undefined);
  useEffect(() => {
    let live = true;
    const load = () => void call({ op: "pool" }).then((reply?: PoolReply) => {
      if (!live || !reply?.pool) return;
      const newest = reply.pool.log[0];
      if (lastLog.current !== undefined && newest && newest.id !== lastLog.current) setPulse(newest);
      lastLog.current = newest?.id ?? "";
      for (const member of reply.pool.members) learnedNames.set(member.id, member.name);
      setPool(reply.pool);
    }, () => undefined);
    load();
    const timer = setInterval(() => { if (!document.hidden) load(); }, 2500);
    return () => { live = false; clearInterval(timer); };
  }, [call]);
  if (!pool) return null;
  const live = pool.members.filter(member => member.state === "ready" || member.state === "cooling");
  return <SettingsGroup className="pool-flow-panel"><PoolFlow key={pulse?.id} members={live} latest={pool.log[0]} fresh={!!pulse && pulse.id === pool.log[0]?.id} /></SettingsGroup>;
}

// Ryoni on the left, the providers on the right, one wire each: the wire of the provider that
// answered the newest request draws itself once, the ones it skipped flash. At rest nothing moves.
function PoolFlow({ members, latest, fresh }: { members: PoolMemberStatus[]; latest?: PoolLogEntry; fresh: boolean }) {
  const rows = members.slice(0, 7), row = 34, height = Math.max(1, rows.length) * row;
  const failed = new Set(latest?.attempts.filter(item => typeof item.status !== "number" || item.status >= 300).map(item => item.provider));
  const answered = latest?.ok ? latest.attempts.at(-1) : undefined;
  const source = <span className="pool-node" data-you><span className="pool-initial" aria-hidden="true">R</span>{latest ? poolModels[latest.model]?.name ?? "Ryoni" : "Ryoni"}</span>;
  const caption = <p className="pool-flow-caption">{!latest ? "Each request goes to the first provider that can take it."
    : answered ? <><strong>{nameOf(answered.provider)}</strong> answered the last request in {whole.format(answered.ms)} ms
      {failed.size > 0 && `, after skipping ${failed.size}`} · {ago(latest.at)}</>
    : <>No provider could answer the last request · {ago(latest.at)}</>}
    {members.length > rows.length && <span className="pool-more">+{members.length - rows.length} more</span>}</p>;
  if (!rows.length) return <>{caption}<div className="pool-flow" data-empty aria-hidden="true">{source}<span className="pool-wire" /><span className="pool-node" data-ghost>No providers yet</span></div></>;
  // The flow remounts for each new request (its key), so the draw plays once and then holds still.
  return <>{caption}<div className="pool-flow" data-fresh={fresh || undefined} aria-label="Providers in the order Ryoni tries them" style={{ "--rows": rows.length } as React.CSSProperties}>
    <div className="pool-flow-source">{source}</div>
    <svg className="pool-flow-wires" viewBox={`0 0 100 ${height}`} preserveAspectRatio="none" aria-hidden="true">
      {/* the served wire is painted last so the others never cross over it */}
      {rows.map((member, index) => ({ member, index })).sort((a, b) => Number(a.member.id === latest?.provider) - Number(b.member.id === latest?.provider)).map(({ member, index }) => {
        const y = index * row + row / 2, mid = height / 2;
        const state = latest?.provider === member.id ? "served" : failed.has(member.id) ? "skipped" : member.state;
        return <path key={member.id} d={`M0 ${mid} C 55 ${mid}, 45 ${y}, 100 ${y}`} data-state={state} data-provider={member.id} data-direct={member.direct || undefined}
          vectorEffect="non-scaling-stroke" style={{ "--hop": index } as React.CSSProperties} />;
      })}
    </svg>
    <ol className="pool-flow-targets">
      {rows.map(member => <li key={member.id}>
        <span className="pool-node" data-state={member.state} data-served={latest?.provider === member.id || undefined} data-skipped={failed.has(member.id) || undefined}>
          <Initial id={member.id} /><span className="pool-node-name">{member.name}</span>
          {member.direct && <em className="pool-direct-tag">direct</em>}
          <small>{member.state === "cooling" && member.until ? `back in ${until(member.until)}` : member.latency !== undefined ? `${whole.format(member.latency)} ms` : ""}</small>
        </span>
      </li>)}
    </ol>
  </div></>;
}

const Initial = ({ id }: { id: string }) => <span className="pool-initial" aria-hidden="true">{nameOf(id).slice(0, 1)}</span>;

function Meter({ member, provider }: { member: PoolMemberStatus; provider: PoolCatalogProvider }) {
  const left = member.left?.find(item => item.limit);
  if (!left || !left.limit) return member.today.served ? <span className="pool-meter-text">{whole.format(member.today.served)} today</span> : null;
  const share = Math.max(0, Math.min(1, left.remaining / left.limit));
  return <span className="pool-meter" data-low={share < .15 || undefined} title={`${whole.format(left.remaining)} of ${whole.format(left.limit)} ${left.label}${left.resetAt ? `, refills in ${until(left.resetAt)}` : ""}${provider.daily && !member.left?.length ? " (counted by Ryoni)" : ""}`}>
    <span className="pool-meter-bar"><span style={{ inlineSize: `${share * 100}%` }} /></span>
    <span className="pool-meter-text">{number.format(left.remaining)}{left.label.startsWith("%") ? "" : " "}{short(left.label)} left</span>
  </span>;
}

function PoolCard({ member, provider, open, toggle, first, last, served, up, down, drop, test, result, change, remove }: {
  member: PoolMemberStatus; provider: PoolCatalogProvider; open: boolean; toggle: () => void; first: boolean; last: boolean; served?: string;
  up: () => void; down: () => void; drop: (from: string) => void; test: () => void; result?: NonNullable<PoolReply["poolTest"]> | "running";
  change: (patch: { key?: string; on?: boolean; models?: string[]; forget?: boolean; direct?: boolean }) => Promise<PoolReply | undefined>; remove?: () => void;
}) {
  const [over, setOver] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [removing, setRemoving] = useState(false);
  const paid = provider.tier === "paid";
  const usable = member.keyed;
  const offeredHere = member.available.length ? member.available : provider.models;
  async function saveKey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget, key = String(new FormData(form).get("key") ?? "").trim();
    if (!key) return;
    setSaving(true);
    const reply = await change({ key });
    setSaving(false);
    if (reply) { form.reset(); test(); }
  }
  function chooseModel(id: string) {
    const models = member.models.includes(id) ? member.models.filter(item => item !== id) : [...member.models, id];
    if (models.length) void change({ models });
  }
  const dragging = (event: DragEvent) => event.dataTransfer.types.includes("application/x-ryoni-pool");
  return <li className="pool-card" data-state={member.state} data-open={open || undefined} data-over={over || undefined} data-served={served}
    draggable onDragStart={event => { event.dataTransfer.setData("application/x-ryoni-pool", member.id); event.dataTransfer.effectAllowed = "move"; }}
    onDragOver={event => { if (dragging(event)) { event.preventDefault(); setOver(true); } }} onDragLeave={() => setOver(false)}
    onDrop={event => { setOver(false); const from = event.dataTransfer.getData("application/x-ryoni-pool"); if (from) { event.preventDefault(); drop(from); } }}>
    <div className="pool-card-row field settings-row">
      <div className="pool-card-copy"><DotsSixVerticalIcon className="pool-grip" size={16} aria-hidden="true" />
      <button type="button" className="pool-card-name" aria-expanded={open} onClick={toggle}>
        <strong>{provider.name}</strong>
        <small>{member.state === "cooling" || member.state === "rejected" ? poolMemberLine(provider.name, member)
          : usable && member.models.length ? member.models.map(id => modelName(member.id, id)).join(" → ") : provider.allowance ?? ""}</small>
      </button></div>
      <div className="pool-card-controls"><div className="pool-card-status">
      <Meter member={member} provider={provider} />
      {member.latency !== undefined && member.state === "ready" && <span className="pool-latency">{whole.format(member.latency)} ms</span>}
      <span className="pool-state" data-state={member.state} title={!paid && member.state === "off" ? "Off: Ryoni Auto and Free skip it" : stateReason[member.state]}><span className="pool-dot" aria-hidden="true" />{paid && member.state === "off" ? "Off for Auto and Paid" : (paid && paidWords[member.state]) || stateWords[member.state]}</span></div>
      {usable && <Switch size="compact" checked={member.on} aria-label={paid ? `Use ${provider.name} for Ryoni Auto and Paid` : `Use ${provider.name}`} onCheckedChange={on => void change({ on })} />}
      <Button size="icon-xs" variant="ghost-muted" aria-label={open ? `Close ${provider.name}` : `Open ${provider.name}`} onClick={toggle}><CaretDownIcon className="pool-caret" /></Button>
      </div>
    </div>
    {open && <div className="pool-card-body">
      {(member.state === "cooling" || member.state === "rejected") && member.reason && <p className="pool-note" role="status">{member.reason}</p>}
      {/* The two chips say how you pay and how Ryoni reaches it. They belong to the details, not the row. */}
      {paid && <span className="pool-badges">
        <span className="provider-badge" title={member.subscription ? "You pay a monthly plan for this provider"
          : provider.keyless ? "This provider needs no key" : "You pay this provider for what you use, with your own key"}>
          {member.subscription ? "Plan" : provider.keyless ? "No key" : "Key"}</span>
        <span className="provider-badge" data-direct={member.direct || undefined} title={member.direct
          ? "Ryoni calls it with its own client"
          : "Goes through Ryoni on this computer, so your other apps can use it too"}>
          {member.direct ? "Direct" : "Gateway"}</span>
      </span>}
      {provider.keyless && !paid && <p className="pool-note">{provider.name} needs no key. Your requests go to {new URL(provider.signup ?? provider.baseUrl).hostname} and share a limit with others on your network.
        {provider.signup && <> <button type="button" className="pool-link" onClick={() => void window.ryoni?.openDocumentLink(provider.signup!)}>Sign in there</button> for a higher limit.</>}</p>}
      {provider.keyless && paid && <p className="pool-note">{provider.name} needs no API key. Ryoni calls it through the gateway.</p>}
      {!paid && !provider.keyless && <form className="pool-key" onSubmit={saveKey}>
        <label><span>{provider.name} API key</span>
          <input name="key" type="password" autoComplete="off" spellCheck={false} minLength={6} maxLength={8192} required
            placeholder={member.keyed ? "Saved. Enter a new key to replace it" : "Paste a key"} disabled={saving} /></label>
        <Button type="submit" size="sm" disabled={saving}>{saving ? "Saving…" : member.keyed ? "Replace" : "Save and test"}</Button>
        {provider.signup && <Button size="sm" variant="ghost-muted" onClick={() => void window.ryoni?.openDocumentLink(provider.signup!)}>Get a free key <ArrowSquareOutIcon /></Button>}
      </form>}
      {paid && <div className="pool-route">
        {member.gateway && !member.subscription ? <label><Switch size="compact" checked={!member.direct} onCheckedChange={on => void change({ direct: !on })} />
          <span><strong>Share with other apps</strong>Let other apps on this computer use {provider.name}. Off: only Ryoni uses it.</span></label>
          : <p className="pool-note"><strong>Direct only.</strong> {member.subscription ? `${provider.name} plans may only be used by their own client, so Ryoni calls it directly and never passes it to other tools.`
            : `${provider.name} has no OpenAI-compatible endpoint, so Ryoni calls it with its own client.`}</p>}
      </div>}
      <div className="pool-models" role="group" aria-label="Models to try, in order">
        <span>Models, tried in this order. A model with no number is not used.</span>
        <div>{offeredHere.slice(0, 16).map(model => {
          const at = member.models.indexOf(model.id);
          return <button type="button" key={model.id} aria-pressed={at >= 0} onClick={() => chooseModel(model.id)}
            aria-label={at >= 0 ? `${model.name}, tried ${at + 1}` : `${model.name}, not used`}
            title={`${whole.format(model.context)} tokens of context${at >= 0 ? ` · tried ${at + 1}` : " · press to use it"}`}>
            {at >= 0 ? <b>{at + 1}</b> : null}{model.name}
          </button>;
        })}</div>
      </div>
      {member.left && member.left.length > 1 && <ul className="pool-left">{member.left.map(item => <li key={item.label}>
        {item.label.startsWith("%") ? `${item.remaining}${item.label} left` : `${whole.format(item.remaining)}${item.limit ? ` of ${whole.format(item.limit)}` : ""} ${item.label}`}{item.resetAt ? `, refills in ${until(item.resetAt)}` : ""}</li>)}</ul>}
      <p className="pool-today">Today: {whole.format(member.today.served)} answered, {whole.format(member.today.failures)} failed, {number.format(member.today.input + member.today.output)} tokens.</p>
      <div className="pool-card-actions">
        <Button size="sm" variant="outline" disabled={!usable || result === "running"} onClick={test}><LightningIcon />{result === "running" ? "Testing…" : "Test"}</Button>
        <Button size="sm" variant="ghost-muted" disabled={first} onClick={up} aria-label="Move up"><ArrowUpIcon /></Button>
        <Button size="sm" variant="ghost-muted" disabled={last} onClick={down} aria-label="Move down"><ArrowDownIcon /></Button>
        {!paid && member.keyed && <Button size="sm" variant="ghost-destructive" onClick={() => setDeleting(true)}>Delete key</Button>}
        {remove && <Button size="sm" variant="ghost-destructive" onClick={() => setRemoving(true)}>{member.subscription ? "Sign out" : "Remove"}</Button>}
      </div>
      {deleting && <SettingsDialog open title={`Delete the ${provider.name} key?`} description="This deletes the saved API key for good. It cannot be undone."
        close={() => setDeleting(false)} footer={<>
          <Button size="sm" variant="ghost-muted" onClick={() => setDeleting(false)}>Cancel</Button>
          <Button size="sm" variant="destructive" onClick={() => { setDeleting(false); void change({ forget: true }); }}>Delete key</Button>
        </>}>{null}</SettingsDialog>}
      {/* a paid member's Remove or Sign out also deletes its saved key or sign-in */}
      {removing && remove && <SettingsDialog open title={member.subscription ? `Sign out of ${provider.name}?` : `Remove ${provider.name}?`}
        description={member.subscription ? "This deletes the saved sign-in. It cannot be undone; sign in again to use it." : "This deletes the saved API key for good. It cannot be undone."}
        close={() => setRemoving(false)} footer={<>
          <Button size="sm" variant="ghost-muted" onClick={() => setRemoving(false)}>Cancel</Button>
          <Button size="sm" variant="destructive" onClick={() => { setRemoving(false); remove(); }}>{member.subscription ? "Sign out" : "Remove"}</Button>
        </>}>{null}</SettingsDialog>}
      {result && result !== "running" && <TestResult result={result} />}
    </div>}
  </li>;
}

function TestResult({ result }: { result: NonNullable<PoolReply["poolTest"]> }) {
  return <div className="pool-test" data-ok={result.ok || undefined} role="status">
    {result.ok ? <CheckIcon weight="bold" /> : <XIcon weight="bold" />}
    <span>{result.ok ? <><strong>{nameOf(result.provider!)} · {modelName(result.provider!, result.model)}</strong> answered in {whole.format(result.ms)} ms
      {result.attempts.length > 1 && ` after skipping ${result.attempts.length - 1}`}: <q>{result.text}</q></> : <>{result.text}</>}</span>
  </div>;
}

function PoolLogRow({ entry }: { entry: PoolLogEntry }) {
  return <li className="pool-log-row" data-ok={entry.ok || undefined}>
    <time dateTime={new Date(entry.at).toISOString()}>{ago(entry.at)}</time>
    <span className="pool-log-model">{poolModels[entry.model]?.name ?? entry.model}</span>
    <span className="pool-chain">{entry.attempts.map((item, index) => {
      const ok = typeof item.status === "number" && item.status < 300;
      return <Fragment key={index}>{index > 0 && <span className="pool-arrow" aria-hidden="true">→</span>}<span className="pool-hop-chip" data-ok={ok || undefined} title={item.error ? `${item.status}: ${item.error}` : `${item.ms} ms`}>
        {nameOf(item.provider)}<small>{ok ? `${whole.format(item.ms)} ms` : item.status === "timeout" ? "slow" : item.status === "network" ? "offline" : item.status}</small>
      </span></Fragment>;
    })}</span>
    <span className="pool-log-tokens">{!entry.ok ? "no provider could answer" : (entry.input ?? 0) + (entry.output ?? 0) ? `${number.format((entry.input ?? 0) + (entry.output ?? 0))} tokens` : ""}</span>
  </li>;
}

function Elsewhere({ pool }: { pool: PoolStatus }) {
  const [shown, setShown] = useState(false);
  const [copied, setCopied] = useState("");
  const copy = (what: string, text: string) => void navigator.clipboard.writeText(text).then(() => { setCopied(what); setTimeout(() => setCopied(""), 1500); });
  if (!pool.url) return null;
  const pi = JSON.stringify({ providers: { "ryoni-pool": { baseUrl: pool.url, api: "openai-completions", apiKey: pool.token,
    models: Object.entries(poolModels).map(([id, item]) => ({ id, name: item.name })) } } }, null, 2);
  // Claude Code adds /v1/messages itself; any Claude model name it asks for lands on Ryoni Free
  const claude = `ANTHROPIC_BASE_URL=${pool.url.replace(/\/v1\/?$/, "")} ANTHROPIC_AUTH_TOKEN=${pool.token} claude`;
  return <section className="pool-lane" aria-label="Use the pool in other tools">
    <div className="settings-section-heading"><h2>Use it in other tools</h2>
      <p>Send requests from Claude Code, Pi, OpenCode or another compatible app while Ryoni runs on this computer.</p></div>
    <dl className="pool-endpoint">
      <div><dt>Base URL</dt><dd><code>{pool.url}</code><Button size="icon-xs" variant="ghost-muted" aria-label="Copy base URL" onClick={() => copy("url", pool.url!)}>{copied === "url" ? <CheckIcon /> : <CopyIcon />}</Button></dd></div>
      <div><dt>API key</dt><dd><code>{shown ? pool.token : "ryoni-pool-••••••••"}</code>
        <Button size="sm" variant="ghost-muted" onClick={() => setShown(!shown)}>{shown ? "Hide" : "Show"}</Button>
        <Button size="icon-xs" variant="ghost-muted" aria-label="Copy API key" onClick={() => copy("key", pool.token!)}>{copied === "key" ? <CheckIcon /> : <CopyIcon />}</Button></dd></div>
      <div><dt>Models</dt><dd><code>free</code> <code>auto</code> <code>paid</code> <code>local</code></dd></div>
      <div><dt>Claude Code</dt><dd><Button size="sm" variant="ghost-muted" onClick={() => copy("claude", claude)}>{copied === "claude" ? <><CheckIcon /> Copied</> : <><CopyIcon /> Copy the command to start it on free models</>}</Button></dd></div>
      <div><dt>Pi</dt><dd><Button size="sm" variant="ghost-muted" onClick={() => copy("pi", pi)}>{copied === "pi" ? <><CheckIcon /> Copied</> : <><CopyIcon /> Copy for ~/.pi/agent/models.json</>}</Button></dd></div>
    </dl>
  </section>;
}
