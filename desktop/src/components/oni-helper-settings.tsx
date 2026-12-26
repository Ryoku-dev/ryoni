import { ArrowUpRightIcon, ArrowsClockwiseIcon, CheckIcon, DownloadSimpleIcon, PlayIcon } from "@phosphor-icons/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { oniKeepLeft, type OniLeft } from "./oni-helper-catalog";
import { OniConnections } from "./oni-connections";
import { oniNeedsPoll, oniRowSaysIt } from "../../electron/oni-browser-controls.mjs";
import type { OniAction, OniChange, OniExclusion, OniKept, OniPreferences, OniReply } from "../../electron/oni-helper.mjs";
import type { EngineCall } from "../engine-api";
import { harnessNames } from "../harness/harness-api";
import { modelLabel, poolModelOf } from "../harness/pool-api";
import { providerName } from "../model";
import { Button } from "../ui/button";
import { HarnessMark } from "../ui/harness-mark";
import { Overlay } from "../ui/overlay";
import { SettingsGroup } from "../ui/settings-group";
import { SettingsSkeleton } from "../ui/skeleton";
import { Switch } from "../ui/switch";
import { ModelPicker } from "./chat/model-picker";
import { oniChoice, oniEmberRow, type OniCatalog } from "./oni-helper-catalog";
import "./oni-helper-settings.css";

const oniHarnesses = ["ryoni", "pi", "omp"] as const;
// The browsers Ryoku's system setup can hold a policy for. Oni Helper is gone by
// the time one is left behind, so this page names them itself.
const systemNames: Record<string, string> = { firefox: "Firefox", zen: "Zen" };
// What the helper keeps, said once, on its own line. Shorter than the helper's own
// payload.js line, which has the full retention rules. Nothing in the helper removes
// one kept text, so this says only that the oldest drop off past 500.
const KEEPS = "Answers stay in memory, the newest 32, and can wait there until Oni Helper restarts. Text you keep is saved on this computer with its page title and address, the newest 500; older ones are dropped.";

type Props = { call: EngineCall; navigate: (section: string) => void };

/** The page, below what an install or update moved aside. That line stands in every state of the page until it is dismissed. */
export function OniHelperSettings(props: Props) {
  const [kept, setKept] = useState<OniKept[]>([]);
  const look = useCallback((seen?: string) => {
    void window.ryoni?.oniHelper(seen ? "kept-seen" : "kept", seen).then(reply => setKept(reply.kept ?? []), () => undefined);
  }, []);
  useEffect(() => look(), [look]);
  return <>
    {!!kept.length && <SettingsGroup>{kept.map(({ folder, path, files, more }) => <div key={folder} className="field settings-row oni-exclusion">
      <span role="status">{`Oni Helper moved ${files.length + more === 1 ? "a file" : `${files.length + more} files`} it did not recognise`}
        <small>{`${files.join(", ")}${more ? ` and ${more} more` : ""}: now in ${path}. Nothing was deleted.`}</small></span>
      <Button size="sm" variant="outline" aria-label={`Dismiss the line about ${folder}`} onClick={() => look(folder)}>Dismiss</Button>
    </div>)}</SettingsGroup>}
    <OniHelperPage {...props} changed={look} />
  </>;
}

function OniHelperPage({ call, navigate, changed }: Props & { changed: () => void }) {
  const [remote] = useState(() => !!window.ryoni?.currentEnvironment());
  const [prefs, setPrefs] = useState<OniPreferences>();
  const [pending, setPending] = useState<"enabled" | "browser" | "model" | "summon" | "include">();
  const [error, setError] = useState("");
  const [catalog, setCatalog] = useState<OniCatalog>();
  const [refresh, setRefresh] = useState(0);
  const [open, setOpen] = useState<string>();
  // what is wrong when there are no preferences: not installed, stopped or too old
  const [setup, setSetup] = useState<"missing" | "unavailable" | "stopped" | "outdated">();
  const [installing, setInstalling] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removing, setRemoving] = useState(false);
  // browser: the row a browser verb spoke about, so its sentence sits under that row
  const [notice, setNotice] = useState<Pick<OniReply, "notice" | "noticeRole"> & { browser?: string }>();
  // Ryoku's own answer for the system browsers that still hold a policy. These rows
  // live here rather than in the last notice, so an install, another sentence or
  // re-opening this page cannot hide a policy that is still on the machine.
  const [left, setLeft] = useState<OniLeft>({ held: [], foreign: [] });
  const [cleaning, setCleaning] = useState("");
  // Ryoni carries a newer helper than the installed one and the start update
  // did not finish: the row below is the way to end it.
  const [stale, setStale] = useState(false);
  const [integration, setIntegration] = useState<OniReply>();
  const [exclusions, setExclusions] = useState<OniReply["exclusions"]>();
  const loadExclusions = useCallback(() => {
    void window.ryoni?.oniHelper("exclusions").then(reply => setExclusions(reply.exclusions), () => undefined);
  }, []);
  const [checking, setChecking] = useState(false);
  const revision = useRef(0);
  // One answer merged into the rows: a reply about one browser keeps the others.
  const keepLeft = useCallback((reply?: Pick<OniReply, "left">, only?: string) => {
    if (reply) setLeft(current => oniKeepLeft(current, reply, only));
  }, []);
  const check = useCallback(async (action: OniAction = "integrations", browser?: string, quiet = false) => {
    const checkId = ++revision.current;
    // A timed read must not grey out the buttons the owner is about to press.
    if (!quiet) setChecking(true);
    const reply = await window.ryoni?.oniHelper(action, browser).catch(() => undefined);
    if (revision.current !== checkId) return;
    if (!quiet) setChecking(false);
    setIntegration(reply);
    if (action !== "integrations") setNotice(!reply || oniRowSaysIt(reply.notice, reply.browsers) ? undefined
      : { notice: reply.notice, noticeRole: reply.noticeRole, browser: action.startsWith("browser-") ? browser : undefined });
  }, []);

  useEffect(() => {
    if (remote || !prefs) return;
    void check();
    loadExclusions();
    // A helper that stopped under an open page is only seen by asking it again; the
    // load below turns a stopped or missing answer into the Start or Install view.
    const watch = () => void window.ryoni?.oniHelper("preferences").then(reply => {
      // The popup can change the model too, so the row follows what the helper holds.
      const held = reply?.preferences;
      if (held && (held.harness !== prefs.harness || held.provider !== prefs.provider || held.model !== prefs.model || held.configured !== prefs.configured)) setPrefs(held);
      if (reply && !reply.preferences && (reply.stopped || reply.missing || reply.outdated)) setRefresh(value => value + 1);
    }, () => undefined);
    const timer = setInterval(() => { if (document.visibilityState === "visible") watch(); }, 20000);
    const refresh = () => {
      if (!document.hasFocus()) return;
      watch();
      void check();
      loadExclusions();
      if (prefs.ember) setRefresh(value => value + 1);
    };
    window.addEventListener("focus", refresh);
    return () => { revision.current++; clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, [remote, prefs, check, loadExclusions]);

  // The page keeps itself current while it is open: a stopped helper is looked for
  // again, and a browser still waiting on a restart or a first selection is read again.
  // A ready page polls nothing, so an idle window costs no processes.
  const waiting = oniNeedsPoll(integration?.browsers ?? []);
  useEffect(() => {
    if (remote || setup !== "stopped" && !(prefs && waiting)) return;
    // Three minutes of looking is enough; coming back to the window reads the page again.
    let ticks = 0;
    const timer = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      if (++ticks > 36) { clearInterval(timer); return; }
      if (prefs) { if (!checking) void check("integrations", undefined, true); return; }
      void window.ryoni?.oniHelper("preferences").then(reply => { if (reply?.preferences) { setError(""); setRefresh(value => value + 1); } }, () => undefined);
    }, 5000);
    return () => clearInterval(timer);
  }, [remote, setup, prefs, waiting, checking, check]);

  useEffect(() => {
    let live = true;
    async function load() {
      const result = await window.ryoni?.oniHelper("preferences").catch(() => undefined);
      if (!live) return;
      if (!result?.preferences) {
        setPrefs(undefined);
        setSetup(result?.unavailable ? "unavailable" : result?.missing ? "missing" : result?.stopped ? "stopped" : result?.outdated ? "outdated" : undefined);
        setError(result?.missing || result?.stopped || result?.outdated ? ""
          : result?.error || "Open the Ryoni desktop app to manage Oni Helper.");
        if (result?.missing) keepLeft(await window.ryoni?.oniHelper("system-status").catch(() => undefined));
        return;
      }
      setSetup(undefined);
      setPrefs(result.preferences);
      setStale(result.needsUpdate === true);
      if (result.notice) setNotice(result);
      if (remote) return;
      const { harnesses } = await call({ op: "harnesses", refresh: refresh > 0 }) ?? {};
      if (!live) return;
      setCatalog({ harnesses });
      if (!harnesses?.some(row => row.id === "omp" && row.installed && row.enabled && !row.problem)) return;
      const accounts = await call({ op: "providers" });
      if (live) setCatalog({ harnesses, providers: accounts?.providers ?? null });
    }
    void load();
    return () => { live = false; };
  }, [call, refresh, remote, keepLeft]);

  async function update(patch?: OniChange) {
    if (pending || installing) return false;
    if (integration?.outdated && patch && (("enabled" in patch && patch.enabled) || ("browser" in patch && patch.browser))) {
      if (!await install("install")) return false;
    }
    if (patch && "harness" in patch && !oniChoice(catalog, patch.harness).accepts?.(patch.provider, patch.model)) {
      setOpen(undefined);
      setError("This model is unavailable. Refresh the list and choose another.");
      return false;
    }
    setError("");
    setPending(!patch ? "summon" : "enabled" in patch ? "enabled" : "browser" in patch ? "browser" : "model");
    const reply = await window.ryoni?.oniHelper(patch ? "configure" : "summon", patch).catch(() => undefined);
    setPending(undefined);
    setOpen(undefined);
    if (!reply || reply.error) {
      setError(reply?.error || "Oni Helper didn’t respond. Try again.");
      return false;
    }
    if (reply.preferences) setPrefs(reply.preferences);
    return true;
  }

  function retry() {
    setError("");
    setCatalog(undefined);
    setRefresh(value => value + 1);
  }

  async function install(action: "install" | "start") {
    if (installing) return;
    setInstalling(true);
    setError("");
    setNotice(undefined);
    const reply = await window.ryoni?.oniHelper(action).catch(() => undefined);
    setInstalling(false);
    changed();
    if (reply?.preferences) { setSetup(undefined); setPrefs(reply.preferences); setNotice(reply); retry(); return true; }
    else if (reply?.stopped) { setSetup("stopped"); setError(action === "start" ? reply.error ?? "" : ""); }
    else { setError(reply?.error || "Oni Helper did not start. Try again."); setNotice(reply); }
  }

  async function include(kind: OniExclusion["kind"], value: string) {
    if (pending) return;
    setError("");
    setPending("include");
    const reply = await window.ryoni?.oniHelper("include", { kind, value }).catch(() => undefined);
    setPending(undefined);
    if (reply?.exclusions) setExclusions(reply.exclusions);
    else setError(reply?.error || "Could not remove this exclusion. Try again.");
  }

  async function remove() {
    if (removing) return;
    setRemoving(true);
    setError("");
    setNotice(undefined);
    const result = await window.ryoni?.oniHelper("remove").catch(() => undefined);
    setRemoving(false);
    setConfirmRemove(false);
    changed();
    if (result?.missing) {
      setPrefs(undefined);
      setIntegration(undefined);
      setSetup("missing");
      setNotice(result);
      keepLeft(result);
    } else setError(result?.error || "Oni Helper was not uninstalled. Try again.");
  }

  // Ryoni's own verb takes a leftover policy back and answers with what is left,
  // so a row goes away only when the read after the password prompt says it does.
  async function takeBack(id: string) {
    if (cleaning) return;
    setCleaning(id);
    const reply = await window.ryoni?.oniHelper("system-remove", id).catch(() => undefined);
    setCleaning("");
    if (!reply) { setError("Oni Helper did not answer. Try again."); return; }
    // A foreign entry has its own line, so its sentence is not said twice.
    setNotice(reply.foreign?.some(f => f.id === id) ? undefined : { notice: reply.notice, noticeRole: reply.noticeRole });
    keepLeft(reply, id);
  }

  // One row per system browser that still holds the extension after the removal.
  const leftoverRows = left.held.map(id => <div key={id} className="field settings-row" data-tone="danger">
    <span>{systemNames[id]}<small>Ryoku's system setup added this one, so taking it back asks for an administrator's password.</small></span>
    <Button size="sm" variant="outline" aria-label={`Take the Ryoku extension out of ${systemNames[id]}`}
      disabled={!!pending || installing || removing || !!cleaning} onClick={() => void takeBack(id)}>{cleaning === id ? "Taking back…" : "Take it back"}</Button>
  </div>);

  const foreignRows = left.foreign.map(({ id, path }) => <div key={`foreign-${id}`} className="field settings-row" data-tone="danger">
    <span>{systemNames[id]}<small>{`Ryoku did not write the policy in ${path}. Only the administrator can remove it.`}</small></span>
  </div>);

  const removeControls = <>
    <div className="field settings-row">
      <span>Uninstall Oni Helper<small>Removes its service, shortcut and browser connections for this account.</small></span>
      <Button size="sm" variant="outline" aria-label="Uninstall Oni Helper"
        disabled={installing || removing || !!pending} onClick={() => setConfirmRemove(true)}>Uninstall</Button>
    </div>
    {leftoverRows}{foreignRows}
    <Overlay aboveSettings open={confirmRemove} close={() => { if (!removing) setConfirmRemove(false); }}
      title="Uninstall Oni Helper?"
      description="This removes its service, shortcuts and browser connections. Settings and saved excerpts stay on this computer."
      footer={<>
        <Button data-initial-focus size="sm" variant="outline" disabled={removing} onClick={() => setConfirmRemove(false)}>Cancel</Button>
        <Button size="sm" variant="destructive" disabled={removing} onClick={() => void remove()}>{removing ? "Uninstalling…" : "Uninstall Oni Helper"}</Button>
      </>}>
      <></>
    </Overlay>
  </>;

  const note = notice?.notice && !notice.browser && <p className="oni-setup-note" data-tone={notice.noticeRole}
    role={notice.noticeRole === "error" ? "alert" : "status"}>{notice.notice}</p>;

  if (!prefs && setup === "unavailable") return <SettingsGroup><div className="field settings-row"><span>Oni Helper works on a Ryoku desktop only.
    <small>Its window and shortcut are part of Ryoku, which was not found on this computer.</small></span></div>{leftoverRows}{foreignRows}</SettingsGroup>;

  if (!prefs) return setup ? <SettingsGroup><section className="field settings-row oni-setup" aria-labelledby="oni-setup-title">
    <div>
      <h2 id="oni-setup-title">{setup === "stopped" ? "Oni Helper is installed" : setup === "outdated" ? "Update Oni Helper" : "Add Oni Helper to this computer"}</h2>
      <small>{setup === "stopped" ? "Start it to ask about any text you select."
        : setup === "outdated" ? "Ryoni carries a newer version."
        : "Select text in any app and press Super + Alt + Space to ask about it. Super + Shift + O shows its actions."}</small>
      {setup === "missing" && <>
        <small>Works in Firefox, Zen, LibreWolf, Chromium, Chrome, Brave, Edge and Vivaldi.</small>
        <small>Uninstall removes its service, shortcut and browser connections. Your settings stay.</small>
      </>}
      {error && !installing && <p className="oni-setup-note" data-tone="error" role="alert">{error}</p>}
      {!installing && note}
    </div>
    <Button size="sm" disabled={installing || removing} onClick={() => void install(setup === "stopped" ? "start" : "install")}>
      {installing ? <ArrowsClockwiseIcon className="animate-spin motion-reduce:animate-none" /> : setup === "stopped" ? <PlayIcon weight="fill" /> : <DownloadSimpleIcon />}
      {installing ? (setup === "stopped" ? "Starting…" : "Installing…") : setup === "stopped" ? "Start Oni Helper" : setup === "outdated" ? "Update" : "Install Oni Helper"}</Button>
  </section>{setup === "missing" ? <>{leftoverRows}{foreignRows}</> : removeControls}</SettingsGroup> : <SettingsGroup>{error ? <div className="field settings-row">
    <span role="alert">{error}</span>
    <Button variant="outline" size="sm" onClick={retry}>Try again</Button>
  </div> : <SettingsSkeleton />}</SettingsGroup>;

  const shortcut = integration?.shortcut;
  const chord = (shortcut?.keys || "Super + Alt + Space").split(/\s*\+\s*/).map(key => key.length > 1 ? key[0] + key.slice(1).toLowerCase() : key);
  const busy = !!pending || installing || removing || checking;
  const choices = oniHarnesses.filter(id => oniChoice(catalog, id).accepts);
  const current = prefs.configured ? { harness: prefs.harness, provider: prefs.provider, id: prefs.model } : undefined;
  const ember = oniEmberRow(prefs, catalog?.harnesses?.find(row => row.id === "ryoni")?.emberNote);
  const auto = oniChoice(catalog, "ryoni").accepts?.("pool", "auto");
  async function openEmber() {
    const result = prefs?.ember?.action === "ember-plan"
      ? await window.ryoni?.openDocumentLink("https://ai.ryoku.dev/pricing").catch(() => false)
      : await window.ryoni?.oniHelper("ember-account").then(reply => !reply.error, () => false);
    if (!result) setError("Open Account in Ryoku Settings to check Ember.");
  }
  return <>
    <SettingsGroup><section className="field settings-row oni-shortcut" aria-label="Try Oni Helper">
      <div>
        <h2>{!prefs.enabled ? "Oni Helper is off" : integration?.outdated ? "Update Oni Helper" : shortcut && !shortcut.ready ? "Shortcut unavailable" : "Select text and press"}
          {prefs.enabled && !integration?.outdated && <span aria-label={chord.join(" plus ")}>{chord.map((key, index) =>
            <span key={index}>{index > 0 && " + "}<kbd>{key}</kbd></span>)}</span>}</h2>
        <small>{prefs.enabled ? "Translate, explain or rewrite selected text. In a chat, highlight a reply and choose Oni."
          : "Turn it on to ask about selected text without switching apps."}</small>
      </div>
      <Button size="sm" variant="outline" disabled={!prefs.enabled || !!pending} onClick={() => void update()}>
        {pending === "summon" ? "Opening…" : "Open Helper"} <ArrowUpRightIcon />
      </Button>
    </section></SettingsGroup>
    <SettingsGroup>
      <div className="field settings-row">
        <label htmlFor="oni-enabled">Enable Oni Helper<small>{prefs.enabled
          ? "Works across apps on this computer." : "Your model and browser preferences are saved while Oni is off."}</small></label>
        <Switch id="oni-enabled" checked={prefs.enabled} aria-disabled={!!pending} pending={pending === "enabled" ? "saving" : undefined}
          onCheckedChange={enabled => void update({ enabled })} />
      </div>
      <div className="field settings-row">
        <label htmlFor="oni-browser">Show on browser selections<small>Highlight text to open Oni. Turning this on sets up Ryoku in your default browser.</small></label>
        <Switch id="oni-browser" checked={prefs.browser} disabled={!prefs.enabled} aria-disabled={!!pending || !prefs.enabled}
          pending={pending === "browser" ? "saving" : undefined} onCheckedChange={browser => void update({ browser })} />
      </div>
    </SettingsGroup>
    {integration?.outdated || stale ? <SettingsGroup><div className="field settings-row">
      <span>{integration?.outdated ? "New desktop integrations" : "Newer Oni Helper is ready"}<small>{integration?.outdated
        ? "Update to use Super + Alt + Space and the combined Ryoku extension."
        : "Ryoni carries a newer Oni Helper than the one installed here."}</small></span>
      <Button size="sm" aria-label="Update Helper" disabled={busy} onClick={() => void install("install")}>{installing ? "Updating…" : "Update Helper"}</Button>
    </div></SettingsGroup> : prefs.enabled && shortcut && !shortcut.ready && <SettingsGroup><div className="field settings-row">
      <span>Repair shortcut<small>{shortcut.available ? "If another action uses these keys, free them in Ryoku Settings first." : "The desktop shortcut service is unavailable. Try again when it’s running."}</small></span>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void check("repair")}>Repair</Button>
    </div></SettingsGroup>}
    {integration?.error && !integration.outdated && <p role="alert" className="harness-error">{integration.error}</p>}
    {error && <p role="alert" className="harness-error">{error}</p>}
    {note}
    {integration?.browsers && !integration.outdated && <OniConnections browsers={integration.browsers} pending={busy} run={check} note={notice?.browser ? notice : undefined} />}
    <section className="settings-subsection" aria-labelledby="oni-default">
      <div className="settings-section-heading oni-heading">
        <div><h2 id="oni-default">Default model</h2>
          <p>Only Oni uses this default. Sends: your question · your selected text · site name, plus the
            chips you turn on. Nothing leaves this computer until you press Send or pick an action.</p>
        </div>
        {!remote && <Button size="icon-sm" variant="ghost-muted" disabled={!catalog || !!pending}
          aria-label="Refresh agents and models" title="Refresh agents and models" onClick={retry}>
          <ArrowsClockwiseIcon className={!catalog ? "animate-spin motion-reduce:animate-none" : undefined} />
        </Button>}
      </div>
      {remote ? <SettingsGroup><div className="field settings-row"><span>Oni runs locally.<small>Open This computer to choose a model.</small></span>
        <Button size="sm" variant="outline" onClick={() => navigate("environments")}>Remote machines</Button>
      </div></SettingsGroup> :
      <SettingsGroup className="harness-list">
        {((!current && auto) || ember?.offerAuto) && <div className="field settings-row">
          <span>Ryoni Auto<small>{auto ? "Use your connected providers in order. Only Oni Helper’s model changes."
            : "Set up a provider before choosing Ryoni Auto."}</small></span>
          <Button size="sm" variant="outline" disabled={!!pending} onClick={() => auto
            ? void update({ harness: "ryoni", provider: "pool", model: "auto" }) : navigate("models")}>{auto ? "Use Ryoni Auto" : "Set up providers"}</Button>
        </div>}
        {oniHarnesses.map(id => {
          const { problem, destination, accepts, answers = accepts } = oniChoice(catalog, id);
          const model = current?.harness === id ? current : undefined;
          const selected = !!model;
          const missing = model && answers && !answers(model.provider, model.id);
          return <div key={id} className="harness-row field settings-row oni-choice" data-off={!!problem || undefined} data-selected={selected || undefined}>
            <div>
              <span className="harness-mark"><HarnessMark harness={id} size={18} /></span>
              <strong>{harnessNames[id]}</strong>
              {id === "ryoni" && <span className="harness-facts">Recommended</span>}
              {selected && <span className="oni-current"><CheckIcon size={13} weight="bold" />Default</span>}
              {model && <p>{id === "ryoni" && ember ? `Ryoku Ember · ${ember.text}` : poolModelOf(model.provider, model.id) ? modelLabel(model.provider, model.id) : `${providerName(model.provider)} · ${model.id}`}</p>}
              {(problem || missing) && <p role="status">{problem || "This model is unavailable. Choose another."}</p>}
            </div>
            <div className="harness-actions">
              {selected && id === "ryoni" && ember?.button && <Button size="sm" variant="outline" onClick={() => void openEmber()}>{ember.button}</Button>}
              {problem ? destination && <Button size="sm" variant="outline" onClick={() => navigate(destination)}>
                {destination === "credentials" ? "OMP › Accounts" : "Other agents"}</Button> :
                <ModelPicker call={call} settingsMenu={{ initial: id, choices }} placement="bottom" model={current} modelLocked={!!pending}
                  open={open === id} setOpen={show => setOpen(show ? id : undefined)} triggerText={selected ? "Change model" : "Choose model"}
                  manage={() => navigate("harnesses")} credentials={() => navigate("credentials")}
                  onPick={async ({ harness, provider, id }) => {
                    if (harness !== "ryoni" && harness !== "pi" && harness !== "omp") return false;
                    return update({ harness, provider, model: id });
                  }} />}
            </div>
          </div>;
        })}
      </SettingsGroup>}
    </section>
    {!remote && exclusions && <section className="settings-subsection" aria-labelledby="oni-exclusions">
      <div className="settings-section-heading"><h2 id="oni-exclusions">Excluded sites and apps</h2>
        <p>Oni reads nothing in these sites and apps.</p></div>
      <SettingsGroup>
        {!exclusions.sites.length && !exclusions.apps.length && <p className="settings-empty" role="status">No exclusions.</p>}
        {(["sites", "apps"] as const).flatMap(kind => exclusions[kind].map(value => <div key={`${kind}:${value}`} className="field settings-row oni-exclusion">
          <span>{value}<small>{kind === "sites" ? "Site" : "App"}</small></span>
          <Button size="sm" variant="outline" aria-label={`Remove exclusion for ${value}`} disabled={busy}
            onClick={() => void include(kind, value)}>Remove</Button>
        </div>))}
      </SettingsGroup>
      <p className="oni-keeps">{KEEPS}</p>
    </section>}
    {/* Removal is its own group with a heading: under the exclusions it read as one
        more row of the list. */}
    <section className="settings-subsection oni-removal" aria-labelledby="oni-removal">
      <div className="settings-section-heading"><h2 id="oni-removal">Uninstall Oni Helper</h2>
        <p>Stops Oni in every app on this computer, and takes back its shortcut and browser connections.</p></div>
      <SettingsGroup>{removeControls}</SettingsGroup>
    </section>
  </>;
}
