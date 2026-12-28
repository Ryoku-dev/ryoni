import { Popover } from "@base-ui/react/popover";
import { poolModelOf, poolModels } from "../../harness/pool-api";
import { ArrowSquareOutIcon, CheckIcon as Check, CaretDownIcon as ChevronDown, GearSixIcon, KeyIcon as KeyRound, MagnifyingGlassIcon as Search } from "@phosphor-icons/react";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import type { EngineCall } from "../../engine-api";
import { providerName } from "../../model";
import type { OmpChatModel, OmpModelRow } from "../../chat/chat-api";
import { emberPlanPage, harnessMissing, harnessNames, modelHarness, type EmberOffer, type HarnessId, type HarnessStatus } from "../../harness/harness-api";
import { canRun } from "../../harness/harness-labels";
import { applyHarnesses, useHarnesses } from "../../harness/use-harnesses";
import { openSetupNext, setupHarnesses } from "../../harness/harness-setup";
import { Button } from "../../ui/button";
import { ChoiceSelect } from "../../ui/choice-select";
import { HarnessMark } from "../../ui/harness-mark";
import { Tooltip } from "../../ui/tooltip";
import "./chats.css";
import "./model-picker.css";

const effortLabels: Record<string, string> = {
  auto: "Auto", off: "Off", minimal: "Minimal", low: "Low", medium: "Medium", high: "High",
  xhigh: "Extra high", max: "Max",
};

const poolOrder = ["auto", "free", "paid", "local"];

/** Auto, Free and Paid choose their own model and effort, so the menu has nothing more to ask. */
export const isRouter = (row: { provider: string; id: string }) => row.provider === "pool" && row.id !== "local" && !!poolModelOf(row.provider, row.id);

/** After a pick the menu stays only to set an effort the model really offers. */
export const staysForEffort = (row: OmpModelRow) => !isRouter(row) && !!row.thinking?.some(level => level !== "off");

/** A new owner sees Ryoni Auto, Free and Paid first. The long list waits behind "All models" or a search. */
export function pickerRows(rows: OmpModelRow[], harness: HarnessId, query: string, provider: string, all: boolean) {
  if (harness !== "ryoni" || all || query.trim() || provider) return rows;
  const place = (row: OmpModelRow) => poolOrder.indexOf(poolModelOf(row.provider, row.id) ?? row.id);
  const pool = rows.filter(row => !row.role && (row.provider === "pool" || poolModelOf(row.provider, row.id))).sort((a, b) => place(a) - place(b));
  return pool.length ? pool : rows;
}

/** Without Ember on, Ryoni's list ends with one row that opens the Ryoku Account page. It shows where
 *  Settings › Models offers the Ember row. The only availability signal is the account server's country
 *  refusal, and that arrives only after Ember was turned on once. It mostly matters just after a Hub
 *  sign-out, while the cached note is still there: a guard, not the main switch. */
export function offersEmberSignIn(status: HarnessStatus | undefined, query: string, provider: string) {
  return status?.id === "ryoni" && !query.trim() && !provider && !status.connections?.includes("ember")
    && !/in your country/.test(status.emberNote ?? "");
}

const emberWords: Record<EmberOffer, string> = {
  "signed-out": "Sign in, or see the Ember plan", "no-plan": "Needs the Ryoku Ember plan", "ready": "Comes with your plan",
  "off": "Off. Turn it on in Settings › Models", "unknown": "What Ember gives you",
};

const emberEngineGone = "Could not reach Ryoni's engine. Try again.";

function EmberRow({ offer, problem, busy, settings, onTake, onPage }: {
  offer?: EmberOffer; problem: string; busy: boolean; settings?: () => void; onTake: () => void; onPage: () => void;
}) {
  const words = problem || (offer === undefined ? "Checking…" : emberWords[offer]);
  // no way to Settings from this menu, so it is only words here
  if (offer === "off" && !settings) return <div className="omp-popup-option omp-ember-signin">
    <span><strong>Ryoku Ember</strong><small>{words}</small></span></div>;
  return <button type="button" className="omp-popup-option omp-ember-signin" aria-label={`Ryoku Ember: ${words}`}
    disabled={offer === undefined || (offer === "ready" && busy)}
    onClick={() => {
      if (offer === "off") settings?.();
      else if (offer === "ready") onTake();
      else if (offer !== undefined) onPage();
    }}>
    <span><strong>Ryoku Ember</strong><small>{words}</small></span>
    {(offer === "signed-out" || offer === "no-plan" || offer === "unknown") && <ArrowSquareOutIcon size={14} aria-hidden="true" />}
  </button>;
}

type Effort = { value?: string; change: (level: string) => Promise<boolean> };

/** The harnesses on the left, the models of the chosen one on the right. `model.harness` says which one is in use. */
export function ModelPicker({ call, chatId, model, onPick, credentials, ryoniProviders, modelSettings = ryoniProviders, manage, open, setOpen, useDefault, effort, modelEffort,
  defaultLabel = "Default for bots", defaultAction = "Use default for bots", triggerText, inline = false, placement = "top", focusEffort, started, modelLocked, afterReply, useProviderDefault, forHarness, settingsMenu }: {
  call: EngineCall; chatId?: string; model?: OmpChatModel; onPick: (model: OmpModelRow) => Promise<boolean>;
  /** Opens Settings › Models. `ryoniProviders` does too, and shows a button for it below the list. */
  modelSettings?: () => void;
  credentials?: () => void; ryoniProviders?: () => void; manage?: () => void; useDefault?: () => void; open: boolean; setOpen: (open: boolean) => void;
  useProviderDefault?: (provider: string, harness: HarnessId) => void;
  effort?: Effort & { levels: string[]; disabled: boolean }; modelEffort?: Effort;
  inline?: boolean;
  defaultLabel?: string; defaultAction?: string; triggerText?: string; placement?: "top" | "bottom";
  focusEffort?: boolean;
  /** The chat has messages, which the next harness takes over. */
  started?: boolean;
  modelLocked?: boolean;
  /** A reply is running: a model picked now is used once it ends. */
  afterReply?: boolean;
  /** A separate harness menu already selected the catalog for a new conversation. */
  forHarness?: HarnessId;
  /** Start on the clicked row and save a model immediately, without an effort step. */
  settingsMenu?: { initial: HarnessId; choices: HarnessId[] };
}) {
  const [query, setQuery] = useState("");
  const [provider, setProvider] = useState("");
  const [ompProviders, setOmpProviders] = useState<string[]>([]);
  const [rows, setRows] = useState<OmpModelRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [total, setTotal] = useState(0);
  const [cursor, setCursor] = useState(0);
  const [all, setAll] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const selectedEffort = useRef<HTMLButtonElement>(null);
  const [changingEffort, setChangingEffort] = useState(false);
  const [changingModel, setChangingModel] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const filters = useRef<HTMLDivElement>(null);
  const [filterEdge, setFilterEdge] = useState("");
  const resultId = useId();
  const [selectedRow, setSelectedRow] = useState<OmpModelRow>();
  const modelProvider = model?.provider, modelId = model?.id, inUse = forHarness ?? modelHarness(model);
  const triggerHarness = settingsMenu?.initial ?? forHarness;
  const initialHarness = triggerHarness ?? (!model && ryoniProviders ? "ryoni" : inUse);
  const [browsing, setHarness] = useState<HarnessId>(initialHarness);
  const harness = forHarness ?? browsing;
  const listed = pickerRows(rows, harness, query, provider, all);
  const { harnesses } = useHarnesses(call, open);
  const rail = settingsMenu?.choices ?? harnesses.filter(row => canRun(row) || row.id === inUse).map(row => row.id);
  const shown = harnesses.find(row => row.id === harness);
  const emberRow = harness === "ryoni" && offersEmberSignIn(shown, query, provider);
  const [emberOffer, setEmberOffer] = useState<EmberOffer>();
  const [emberProblem, setEmberProblem] = useState("");
  useEffect(() => {
    if (!open || !emberRow) return;
    let live = true;
    setEmberOffer(undefined);
    setEmberProblem("");
    let newest = 0;
    const ask = () => {
      const mine = ++newest;
      const say = (offer: EmberOffer = "unknown") => { if (live && mine === newest) setEmberOffer(offer); };
      void call({ op: "ember-offer" }).then(data => say(data?.emberOffer), () => say());
    };
    ask();
    // they may have signed in meanwhile, so an old problem goes too
    const again = () => { setEmberProblem(""); ask(); };
    window.addEventListener("focus", again);
    return () => { live = false; window.removeEventListener("focus", again); };
  }, [call, open, emberRow]);
  async function takeEmber() {
    if (changingModel || modelLocked) return;
    setChangingModel(true); // the other rows wait too, a late answer would undo a newer pick
    setEmberProblem("");
    try {
      const reply = await call({ op: "ember-offer", take: true });
      if (!reply) { setEmberProblem(emberEngineGone); return; }
      if (reply.emberProblem) { setEmberProblem(reply.emberProblem); return; }
      if (reply.emberOffer === "off") { setEmberOffer("off"); return; }
      applyHarnesses(reply);
      await pick({ provider: "ember", id: "ember", name: "Ember", harness });
    } catch { setEmberProblem(emberEngineGone); }
    finally { setChangingModel(false); }
  }
  // the website can't sign this computer in, only Ryoku Settings can
  async function openEmberPage() {
    const opened = emberOffer === "signed-out"
      && await window.ryoni?.oniHelper("ember-account").then(reply => !reply.error, () => false);
    if (!opened) await window.ryoni?.openDocumentLink(emberPlanPage);
  }
  // Asking a missing OMP for models only makes the engine report that it could not start.
  const ompGone = harnessMissing(harnesses, "omp");
  const providers = harness === "omp" ? ompProviders : [...new Set(shown?.models.map(row => row.provider))];
  const configurableModel = !!modelEffort;
  const inSettings = !!settingsMenu;
  const separateTerms = harness === "ryoni" || (inSettings && harness === "pi");

  function choose(id: HarnessId) {
    if (id === harness) return;
    setHarness(id);
    setAll(false);
    setProvider("");
    setQuery("");
    setRows([]);
    setTotal(0);
    setLoading(true);
    input.current?.focus();
  }

  // a slow answer must not pull the keyboard back to a menu that is closed already
  const shownNow = useRef(open);
  useEffect(() => { shownNow.current = open; }, [open]);
  function close() { if (!inline && shownNow.current) { setOpen(false); trigger.current?.focus(); } }

  useEffect(() => {
    if (!open) return;
    let live = true;
    if (!ompGone && (!forHarness || forHarness === "omp")) void call({ op: "providers" }).then(data => {
      if (live) setOmpProviders(data?.providers?.filter(item => item.connected && item.modelCount > 0).map(item => item.id) ?? []);
    });
    setQuery("");
    setProvider("");
    setAll(false);
    setRows([]);
    setTotal(0);
    setHarness(initialHarness);
    return () => { live = false; };
  }, [open, call, initialHarness, forHarness, ompGone]);

  const initialCursor = useEffectEvent((available: OmpModelRow[]) => {
    const matchModel = inSettings || (forHarness && modelId);
    return Math.max(0, available.findIndex(row => !row.role && (matchModel
      ? harness === inUse && row.id === modelId && row.provider === modelProvider : row.current)));
  });

  useEffect(() => {
    if (!open) return;
    if (harness === "omp" && ompGone) { setRows([]); setTotal(0); setFailed(false); setLoading(false); return; }
    let live = true;
    setLoading(true);
    const timer = window.setTimeout(() => {
      // Search the provider and the model name independently in these catalogs.
      const value = provider ? `${provider}/${separateTerms ? " " : ""}${query}` : query;
      void call({ op: "omp-model-picker", chatId, harness, query: value, limit: 80 }).then(data => {
        if (!live) return;
        const available = (data?.ompModelPicker?.rows ?? []).filter(row => chatId || !row.role).map(row => ({ ...row, harness }));
        setRows(available);
        setTotal(data?.ompModelPicker?.total ?? 0);
        setFailed(!data?.ompModelPicker);
        setCursor(query.trim() ? 0 : initialCursor(pickerRows(available, harness, query, provider, false)));
        setLoading(false);
      });
    }, query ? 145 : 0);
    return () => { live = false; clearTimeout(timer); };
  }, [call, chatId, harness, inUse, open, provider, query, separateTerms, ompGone]);

  useEffect(() => {
    if (inSettings && rows.length) {
      document.getElementById(resultId)?.querySelector("[data-highlight]")?.scrollIntoView({ block: "nearest" });
    }
  }, [inSettings, resultId, rows]);

  // The provider strip shows no scrollbar and no cut-off tab: only an edge that can still scroll fades out.
  const measureFilters = useEffectEvent(() => {
    const strip = filters.current;
    if (!strip) return;
    const left = strip.scrollLeft > 1, right = strip.scrollWidth - strip.scrollLeft - strip.clientWidth > 1;
    setFilterEdge(`${left ? "start " : ""}${right ? "end" : ""}`.trim());
  });
  useEffect(() => {
    if (!open) return;
    measureFilters();
    const observer = new ResizeObserver(measureFilters);
    if (filters.current) observer.observe(filters.current);
    return () => observer.disconnect();
  }, [open, harness, providers.join(","), measureFilters]);

  useEffect(() => {
    if (!open || !configurableModel || !modelProvider || !modelId || (inUse === "omp" && ompGone)) return;
    let live = true;
    void call({ op: "omp-model-picker", harness: inUse, query: `${modelProvider}/${modelId}`, limit: 5 }).then(data => {
      if (!live) return;
      const match = data?.ompModelPicker?.rows.find(row => row.provider === modelProvider && row.id === modelId && !row.role);
      if (match) setSelectedRow({ ...match, harness: inUse });
    });
    return () => { live = false; };
  }, [call, open, configurableModel, inUse, modelProvider, modelId, ompGone]);

  useEffect(() => {
    if (!open || inline || placement !== "bottom") return;
    function dismissPicker(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setOpen(false);
      trigger.current?.focus();
    }
    window.addEventListener("keydown", dismissPicker, true);
    return () => window.removeEventListener("keydown", dismissPicker, true);
  }, [inline, open, placement, setOpen]);

  async function pick(row: OmpModelRow) {
    if (changingModel || changingEffort || modelLocked || (forHarness && row.harness !== forHarness)) return;
    setChangingModel(true);
    try {
      if (!await onPick(row)) return;
      if (configurableModel) setSelectedRow(row);
      if (inline) return;
      if (inSettings) { close(); return; }
      if ((chatId || configurableModel || forHarness) && staysForEffort(row)) requestAnimationFrame(() => (selectedEffort.current ?? input.current)?.focus());
      else close();
    } finally { setChangingModel(false); }
  }

  const options = selectedRow?.provider === modelProvider && selectedRow?.id === modelId && selectedRow?.harness === inUse ? selectedRow : undefined;
  const modelOptions = options && modelEffort ? { levels: options.thinking ?? [], value: modelEffort.value ?? options.thinkingLevel,
    disabled: !!modelLocked, change: modelEffort.change } : undefined;
  const selectedThinking = effort ?? modelOptions;
  const currentEffort = selectedThinking?.value ?? modelEffort?.value;
  const modelName = model ? options?.name || model.name
    || poolModels[poolModelOf(model.provider, model.id)!]?.name || model.id : undefined;
  const hasEffort = !!selectedThinking?.levels.some(level => level !== "off");
  const effortAvailable = harness === inUse && hasEffort;
  const label = (level: string) => effortLabels[level] ?? level;
  const settingsPortal = inSettings || placement === "bottom" ? trigger.current?.closest<HTMLElement>("[data-app-modal]") : undefined;
  const content = <>
      <div className="omp-model-layout" data-effort={effortAvailable || undefined}>
      {!forHarness && (rail.length > 1 || manage) && <div className="harness-rail" role="group" aria-label="Harness">
        {rail.map(id => <Tooltip key={id} side="left" label={harnessNames[id]} target={<button type="button" aria-label={harnessNames[id]}
          aria-pressed={id === harness} onClick={() => choose(id)}><HarnessMark harness={id} size={18} /></button>} />)}
        {manage && <Tooltip side="left" label="Manage agents" target={<button type="button" className="harness-rail-manage" aria-label="Manage agents"
          onClick={() => { setOpen(false); manage(); }}><GearSixIcon size={16} /></button>} />}
      </div>}
      <div className="omp-model-options">
      <label className="omp-popup-search"><Search size={15} />
        <input ref={input} type="search" placeholder={inSettings || rail.length > 1 ? `Find a model in ${harnessNames[harness]}` : "Find a provider or model"} aria-label="Search models" value={query}
          aria-controls={resultId} onChange={event => setQuery(event.target.value)} onKeyDown={event => {
            if (event.key === "ArrowUp" || event.key === "ArrowDown") {
              event.preventDefault();
              const index = Math.max(0, Math.min(listed.length - 1, cursor + (event.key === "ArrowDown" ? 1 : -1)));
              setCursor(index);
              document.getElementById(`${resultId}-option-${index}`)?.scrollIntoView({ block: "nearest" });
            } else if (event.key === "Enter") {
              event.preventDefault();
              if (!loading && listed[cursor]) void pick(listed[cursor]);
            }
          }} />
      </label>
      {!inSettings && listed === rows && (providers.length > 1 || (!!useProviderDefault && providers.length > 0)) && <div className="omp-popup-filters" ref={filters} data-edge={filterEdge || undefined} aria-label="Filter providers"
        onScroll={measureFilters}
        onWheel={event => { if (filters.current && event.deltaY) filters.current.scrollLeft += event.deltaY; }}>
        <button type="button" aria-pressed={!provider} onClick={() => setProvider("")}>All providers</button>
        {providers.map(id => <button type="button" key={id} aria-pressed={provider === id} onClick={() => setProvider(id)}>{providerName(id)}</button>)}
      </div>}
      <div className="omp-popup-list" id={resultId}>
        {!rows.length && <p role="status">{loading ? "Loading available models…" : failed ? `Could not load models from ${harnessNames[harness]}.`
          : harness === "omp" && !query && !provider ? "Connect an account in Settings › OMP to see models."
          : harness === "ryoni" && !shown?.models.length ? shown?.problem ?? "Add a provider in Settings › Models."
          : !query && shown?.signIn && !shown.models.length ? shown.problem ?? (setupHarnesses.includes(harness) ? `${harnessNames[harness]} has no models yet. Sign in to it first.`
            : `Sign in first. Run ${shown.signIn} in a terminal.`) : "No matching available models."}</p>}
        {listed.map((row, index) => {
          const current = harness !== inUse ? false : model ? row.provider === model.provider && row.id === model.id && !row.role : !!chatId && row.current;
          const pool = poolModels[poolModelOf(row.provider, row.id)!];
          return <button type="button" id={`${resultId}-option-${index}`} key={`${row.provider}/${row.id}/${row.role ?? ""}`}
            className="omp-popup-option" data-highlight={index === cursor || undefined} onMouseMove={() => setCursor(index)}
            onClick={() => void pick(row)} disabled={loading || changingModel || changingEffort || modelLocked} aria-current={current || undefined}>
            <span><strong>{row.name || row.id}{pool && row.id === "auto" && listed !== rows ? " (recommended)" : ""}</strong><small>{providerName(row.provider)}{row.role ? ` · ${row.role}` : ""}{row.overContext ? " · requires compaction" : ""}</small>
              {pool && <small className="omp-pool-cost">{pool.blurb}</small>}</span>
            {current && <Check size={15} />}
          </button>;
        })}
        {emberRow && <EmberRow offer={emberOffer} problem={emberProblem} busy={changingModel || !!modelLocked}
          settings={modelSettings && (() => { setOpen(false); modelSettings(); })} onTake={() => { void takeEmber(); }}
          onPage={() => { void openEmberPage(); close(); }} />}
        {listed.length < rows.length && <Button type="button" size="sm" variant="ghost-muted" className="omp-popup-all"
          onClick={() => { setAll(true); setCursor(0); input.current?.focus(); }}>All models</Button>}
        {listed === rows && rows.length < total && <p>{total - rows.length} more. Refine your search to show them.</p>}
      </div>
      </div>
      {effortAvailable && selectedThinking && <div className="omp-effort-options" role="radiogroup" aria-label="Reasoning effort"
        onKeyDown={event => {
          if (event.key === "ArrowLeft") { event.preventDefault(); input.current?.focus(); }
          if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
          const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
          if (!buttons.length) return;
          event.preventDefault();
          const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
          buttons[(index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus();
        }}>
        <h3>Reasoning effort</h3>
        {selectedThinking.levels.map((level, index) => {
          const selected = currentEffort === level;
          return <button key={level} ref={selected || (!selectedThinking.levels.includes(currentEffort ?? "") && index === 0) ? selectedEffort : undefined}
            type="button" role="radio" aria-checked={selected} disabled={selectedThinking.disabled || changingEffort || changingModel}
            onClick={async () => {
              setChangingEffort(true);
              try { if (await selectedThinking.change(level) && forHarness) close(); }
              finally { setChangingEffort(false); }
            }}>
            <span className="omp-effort-glyph" aria-hidden="true">{[1, 2, 3, 4].map(mark =>
              <i key={mark} data-filled={mark <= Math.round((index / Math.max(1, selectedThinking.levels.length - 1)) * 4) || undefined} />)}</span>
            {label(level)}{selected && <Check size={13} />}
          </button>;
        })}
      </div>}
      </div>
      <div className="omp-popup-footer">
        {inSettings && providers.length > 1 && <ChoiceSelect aria-label="Filter providers" compact value={provider} onValueChange={setProvider}>
          <option value="">All providers</option>
          {providers.map(id => <option key={id} value={id}>{providerName(id)}</option>)}
        </ChoiceSelect>}
        {changingModel && <span role="status">Switching model…</span>}
        {!changingModel && !modelLocked && started && harness !== inUse && <span>{harnessNames[harness]} reads this chat and goes on from here.</span>}
        {!changingModel && modelLocked && <span>Model switching is available after this reply.</span>}
        {!changingModel && !modelLocked && afterReply && <span>A model picked now takes over when this reply ends.</span>}
        {!changingModel && !modelLocked && (chatId || options) && model && harness === inUse && !effortAvailable && !isRouter(model) && <span>This model has fixed reasoning effort.</span>}
        {useProviderDefault && provider && <Button size="sm" type="button" variant="ghost-muted" disabled={modelLocked || changingModel || changingEffort}
          onClick={() => { useProviderDefault(provider, harness); close(); }}>Use {providerName(provider)} default</Button>}
        {useDefault && <Button size="sm" type="button" variant="ghost-muted" disabled={modelLocked || changingModel || changingEffort}
          onClick={() => { useDefault(); close(); }}>{defaultAction}</Button>}
        {manage && setupHarnesses.includes(harness) && shown?.installed && !shown.models.length && <Button size="sm" type="button" onClick={() => { openSetupNext.id = harness; setOpen(false); manage(); }}>
          <KeyRound /> Sign in to {harnessNames[harness]}
        </Button>}
        {ryoniProviders && harness === "ryoni" && <Button size="sm" type="button" variant="ghost-muted" onClick={() => { setOpen(false); ryoniProviders(); }}>
          <KeyRound /> Add or manage providers
        </Button>}
        {!ryoniProviders && manage && forHarness === "ryoni" && !shown?.models.length && <Button size="sm" type="button" variant="ghost-muted" onClick={() => { setOpen(false); manage(); }}>
          <KeyRound /> Manage agents
        </Button>}
        {credentials && harness === "omp" && <Button size="sm" type="button" variant="ghost-muted" onClick={() => { setOpen(false); credentials(); }}>
        <KeyRound /> Add or manage providers
        </Button>}</div>
    </>;

  if (inline) return <section className="omp-popup omp-model-inline" aria-label="Available models">{content}</section>;
  return <Popover.Root open={open} onOpenChange={setOpen}>
    <Popover.Trigger render={<Button ref={trigger} size="sm" disabled={!!triggerHarness && modelLocked}
      className={inSettings ? "omp-model-trigger" : "omp-composer-chip omp-model-trigger"}
      variant={inSettings || placement === "bottom" ? "outline" : "ghost-muted"}
      aria-label={`${triggerHarness ? `Model for ${harnessNames[triggerHarness]}` : "Model"}: ${modelName ?? defaultLabel}`}
      title={`Model: ${modelName ?? defaultLabel}${model && initialHarness === inUse ? ` · ${providerName(model.provider)}` : ""}`} />}>
      {triggerText ?? (model ? <>{!forHarness && <HarnessMark harness={inUse} size={14} />}<span className="omp-model-name">{modelName}</span></> : useDefault || forHarness ? <span className="omp-model-name">{defaultLabel}</span> : "Choose model")}
      {!triggerText && currentEffort && (hasEffort || configurableModel) && <span className="omp-effort-label">{label(currentEffort)}</span>}
      <ChevronDown />
    </Popover.Trigger>
    <Popover.Portal container={settingsPortal}>
    <Popover.Positioner className="omp-model-positioner" align={inSettings ? "end" : "start"} side={placement} sideOffset={7}
      positionMethod={settingsPortal ? "fixed" : "absolute"} collisionBoundary={settingsPortal ?? undefined} collisionPadding={8}
      collisionAvoidance={inSettings ? { side: "flip", align: "shift", fallbackAxisSide: "none" } : { side: "shift", align: "shift" }}>
    <Popover.Popup className="omp-popup omp-model-popup" data-settings-menu={inSettings || undefined} aria-label="Harness and model"
      initialFocus={() => focusEffort && selectedEffort.current ? selectedEffort.current : input.current}>
      {content}
    </Popover.Popup>
    </Popover.Positioner>
    </Popover.Portal>
  </Popover.Root>;
}
