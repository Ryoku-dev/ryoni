import {
  ArrowUpRightIcon as ArrowUpRight, CheckIcon as Check, DownloadSimpleIcon, KeyIcon as KeyRound,
  SpinnerGapIcon as LoaderCircle, PlusIcon as Plus, ArrowsClockwiseIcon as RefreshCw,
  MagnifyingGlassIcon as Search, XIcon as X,
} from "@phosphor-icons/react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentProvider, EngineCall } from "../engine-api";
import type { OmpAuthAccount, OmpAuthFlow, OmpAuthMethod, OmpProviderApi } from "../harness/omp/auth-api";
import { harnessMissing } from "../harness/harness-api";
import { useHarnesses } from "../harness/use-harnesses";
import { ChoiceSelect } from "../ui/choice-select";
import { Button } from "../ui/button";
import { SettingsGroup } from "../ui/settings-group";
import { SettingsSkeleton } from "../ui/skeleton";
import "./provider-connections.css";

type Setup = { kind: "key"; id: string; name?: string } | { kind: "browser"; method: OmpAuthMethod } | { kind: "endpoint" };

function pending(flow?: OmpAuthFlow) { return flow?.status === "starting" || flow?.status === "waiting"; }

function SignIn({ call, method, onClose, onConnected }: { call: EngineCall; method: OmpAuthMethod; onClose: () => void; onConnected: () => void }) {
  const [flow, setFlow] = useState<OmpAuthFlow>();
  const [answer, setAnswer] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const liveFlow = useRef<OmpAuthFlow>(undefined);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const current = liveFlow.current;
      if (current && pending(current)) void call({ op: "omp-auth-cancel", flowId: current.id });
    };
  }, [call]);

  useEffect(() => {
    if (!flow?.id || !pending(flow)) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const flowId = flow.id;
    async function update() {
      const result = await call({ op: "omp-auth-status", flowId });
      if (!active) return;
      if (!result?.ompAuthFlow) { setNotice("Could not check the sign-in. Start again to get a new link."); setFlow(undefined); return; }
      liveFlow.current = result.ompAuthFlow;
      setFlow(result.ompAuthFlow);
      if (pending(result.ompAuthFlow)) timer = setTimeout(update, 750);
      if (result.ompAuthFlow.status === "connected") onConnected();
    }
    timer = setTimeout(update, 350);
    return () => { active = false; clearTimeout(timer); };
  }, [call, flow?.id, flow?.status, onConnected]);

  async function start() {
    setBusy(true);
    setAnswer("");
    setNotice("");
    try {
      const result = await call({ op: "omp-auth-start", providerId: method.id });
      if (result?.ompAuthFlow) {
        if (!mounted.current) { void call({ op: "omp-auth-cancel", flowId: result.ompAuthFlow.id }); return; }
        liveFlow.current = result.ompAuthFlow;
        setFlow(result.ompAuthFlow);
      }
      else setNotice("Could not start sign-in. Try again.");
    } finally { setBusy(false); }
  }

  async function browser() {
    if (!flow) return;
    setNotice("");
    try {
      if (await window.ryoni?.openAuthLink(flow.id)) return;
    } catch { /* The host may have no browser handler. */ }
    setNotice("Could not open the sign-in link. Try again or copy the link to your browser.");
  }

  async function copyLink() {
    if (!flow?.browserUrl) return;
    try {
      if (await window.ryoni?.copyText(flow.browserUrl)) { setNotice("Sign-in link copied."); return; }
    } catch { /* Clipboard access can fail. */ }
    setNotice("Could not copy the sign-in link.");
  }

  async function submit() {
    if (!flow?.prompt || !answer.trim()) return;
    setBusy(true);
    setNotice("");
    const value = answer;
    setAnswer("");
    try {
      const result = await call({ op: "omp-auth-answer", flowId: flow.id, promptId: flow.prompt.id, value });
      if (result?.ompAuthFlow) setFlow(result.ompAuthFlow);
      else setNotice("Could not submit the sign-in response.");
    } finally { setBusy(false); }
  }

  const instructions = flow?.instructions?.replace(/^A browser window should open\.\s*/u, "");
  const prompt = flow?.prompt && <form className="credential-setup-form" onSubmit={event => { event.preventDefault(); void submit(); }}>
    <label>{flow.prompt.label}<input type={flow.browserUrl ? "password" : "text"} value={answer} placeholder={flow.prompt.placeholder} autoComplete="off" onChange={event => setAnswer(event.target.value)} /></label>
    <Button type="submit" size="sm" disabled={busy || !answer.trim()}>Continue</Button>
  </form>;

  return (
    <div className="credential-setup" aria-label={`Sign in to ${method.name}`}>
      <div className="credential-setup-header"><h3>{method.name}</h3><Button size="icon-sm" variant="ghost-muted" aria-label="Close sign-in" disabled={busy} onClick={onClose}><X /></Button></div>
      {instructions && <p>{instructions}</p>}
      {flow?.status === "connected" && <p className="credential-state" role="status"><Check size={14} /> Provider connected.</p>}
      {pending(flow) && !flow?.message && <p className="credential-state" role="status"><LoaderCircle size={14} className="animate-spin" /> {flow?.status === "starting" ? "Preparing sign-in…" : "Waiting for sign-in…"}</p>}
      {(notice || flow?.message) && <p className="credential-state" role="status">{notice || flow?.message}</p>}
      {!flow?.browserUrl && prompt}
      <div className="credential-setup-actions">
        {!pending(flow) && flow?.status !== "connected" && <Button size="sm" variant={flow?.browserUrl ? "ghost-muted" : "default"} disabled={busy} onClick={() => void start()}>{flow ? "Try again" : "Start sign-in"}</Button>}
        {flow?.browserUrl && <><Button size="sm" onClick={() => void browser()}>Open browser <ArrowUpRight /></Button><Button size="sm" variant="ghost-muted" onClick={() => void copyLink()}>Copy link</Button></>}
        {pending(flow) && <Button size="sm" variant="ghost-muted" onClick={onClose}>Cancel sign-in</Button>}
        {flow?.status === "connected" && <Button size="sm" onClick={onClose}>Done</Button>}
      </div>
      {flow?.browserUrl && prompt && <details className="credential-manual-code"><summary>Enter a code manually</summary>{prompt}</details>}
    </div>
  );
}

function KeyForm({ call, setup, onClose, onSaved }: { call: EngineCall; setup: Extract<Setup, { kind: "key" }>; onClose: () => void; onSaved: (notice: string) => void }) {
  const [providerId, setProviderId] = useState(setup.id);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const providerField = useRef<HTMLInputElement>(null);
  const secretField = useRef<HTMLInputElement>(null);

  useEffect(() => { (providerField.current ?? secretField.current)?.focus(); }, []);

  async function save() {
    if (!providerId.trim() || !key.trim()) return;
    setBusy(true);
    setFailed(false);
    const apiKey = key;
    setKey("");
    try {
      const result = await call({ op: "omp-auth-key", providerId: providerId.trim(), apiKey });
      if (result?.ompAuthNotice) onSaved(result.ompAuthNotice);
      else setFailed(true);
    } finally { setBusy(false); }
  }

  return (
    <div className="credential-setup">
      <div className="credential-setup-header"><h3>{setup.name ? `API key for ${setup.name}` : "Add API key"}</h3><Button size="icon-sm" variant="ghost-muted" aria-label="Close API key form" disabled={busy} onClick={onClose}><X /></Button></div>
      <form className="credential-setup-form" onSubmit={event => { event.preventDefault(); void save(); }}>
        {!setup.name && <label>Provider ID<input ref={providerField} autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="e.g. openai" value={providerId} onChange={event => setProviderId(event.target.value)} /></label>}
        <label>API key<input ref={secretField} type="password" autoComplete="off" spellCheck={false} value={key} onChange={event => setKey(event.target.value)} /></label>
        <Button size="sm" type="submit" disabled={busy || !providerId.trim() || !key.trim()}>{busy ? "Saving…" : "Save key"}</Button>
      </form>
      {failed && <p role="alert">Could not confirm the saved key. Refresh providers and check the provider ID and active OMP profile.</p>}
      <p>Saved to the active OMP profile. A new API key replaces its previous key.</p>
    </div>
  );
}

function EndpointForm({ call, onClose, onSaved }: { call: EngineCall; onClose: () => void; onSaved: (id: string, notice: string) => void }) {
  const [providerId, setProviderId] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [modelId, setModelId] = useState("");
  const [api, setApi] = useState<OmpProviderApi>("openai-completions");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const first = useRef<HTMLInputElement>(null);

  useEffect(() => { first.current?.focus(); }, []);

  async function save() {
    setBusy(true);
    setFailed(false);
    try {
      const result = await call({ op: "omp-auth-provider-add", providerId: providerId.trim(), baseUrl: baseUrl.trim(), api, modelId: modelId.trim() });
      if (result?.ompAuthNotice) onSaved(providerId.trim(), result.ompAuthNotice);
      else setFailed(true);
    } finally { setBusy(false); }
  }

  return (
    <div className="credential-setup">
      <div className="credential-setup-header"><h3>Add a custom endpoint</h3><Button size="icon-sm" variant="ghost-muted" aria-label="Close endpoint form" disabled={busy} onClick={onClose}><X /></Button></div>
      <form className="credential-setup-form credential-endpoint-form" onSubmit={event => { event.preventDefault(); void save(); }}>
        <label>Provider ID<input ref={first} required autoComplete="off" autoCapitalize="none" pattern="[a-z][a-z0-9._\-]{0,63}" spellCheck={false} placeholder="e.g. local-gateway" value={providerId} onChange={event => setProviderId(event.target.value)} /></label>
        <label>Base URL<input type="url" required autoComplete="off" spellCheck={false} placeholder="http://localhost:1234/v1" value={baseUrl} onChange={event => setBaseUrl(event.target.value)} /></label>
        <label>API format<ChoiceSelect aria-label="API format" value={api} onValueChange={selectedValue => setApi(selectedValue as OmpProviderApi)}>
          <option value="openai-completions">OpenAI Chat Completions</option><option value="openai-responses">OpenAI Responses</option><option value="anthropic-messages">Anthropic Messages</option>
        </ChoiceSelect></label>
        <label>Model ID<input required autoComplete="off" spellCheck={false} value={modelId} onChange={event => setModelId(event.target.value)} /></label>
        <div className="credential-setup-actions"><Button size="sm" type="submit" disabled={busy || !providerId.trim() || !baseUrl.trim() || !modelId.trim()}>{busy ? "Saving…" : "Add endpoint"}</Button></div>
      </form>
      <p>Saved to the active OMP profile. You can add an API key after saving.</p>
      {failed && <p role="alert">Could not register the endpoint. Check the provider ID and active profile.</p>}
    </div>
  );
}

function AccountList({ call, providerId, refresh }: { call: EngineCall; providerId: string; refresh: (notice: string) => void }) {
  const [accounts, setAccounts] = useState<OmpAuthAccount[]>();
  const [failed, setFailed] = useState(false);
  const [removing, setRemoving] = useState<number>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    void call({ op: "omp-auth-accounts", providerId }).then(result => {
      if (!active) return;
      if (result?.ompAuthAccounts) setAccounts(result.ompAuthAccounts);
      else setFailed(true);
    });
    return () => { active = false; };
  }, [call, providerId]);

  async function remove(account: OmpAuthAccount) {
    setBusy(true);
    try {
      const result = await call({ op: "omp-auth-remove", providerId, credentialId: account.credentialId });
      if (result?.ompAuthAccounts) {
        setAccounts(result.ompAuthAccounts);
        refresh(result.ompAuthNotice ?? "Credential deleted.");
      }
    } finally { setBusy(false); setRemoving(undefined); }
  }

  return (
    <div className="credential-accounts">
      {!accounts?.length && <p role="status">{failed ? "Could not read stored credentials." : accounts ? "No credentials stored by OMP for this provider." : "Checking stored credentials…"}</p>}
      {accounts?.map(account => <div className="credential-account" key={account.credentialId}>
        <span><strong>{account.label}</strong><small>{[account.detail, account.active ? "Active" : ""].filter(Boolean).join(" · ")}</small></span>
        {removing === account.credentialId ? <>
          <Button size="sm" variant="destructive" disabled={busy} onClick={() => void remove(account)}>{busy ? "Deleting…" : "Confirm delete"}</Button>
          <Button size="sm" variant="ghost-muted" disabled={busy} onClick={() => setRemoving(undefined)}>Cancel</Button>
        </> : <Button size="sm" variant="outline" disabled={busy} onClick={() => setRemoving(account.credentialId)}>Delete</Button>}
      </div>)}
    </div>
  );
}

/** OMP is not on this computer, so there are no accounts to list: offer the install and nothing else. */
export function OmpNotInstalled({ installing, failed, install }: { installing: boolean; failed: boolean; install: () => void }) {
  return <SettingsGroup><div className="credential-row settings-row field">
    <span><strong>OMP is not installed</strong><small>{failed ? "OMP did not install. Try again." : "Install it to sign in to providers here."}</small></span>
    <Button size="sm" variant="outline" disabled={installing} onClick={install}><DownloadSimpleIcon /> {installing ? "Installing…" : "Install"}</Button>
  </div></SettingsGroup>;
}

export function ProviderConnections({ call, credentialsChanged }: { call: EngineCall; credentialsChanged?: () => void }) {
  const { harnesses, request } = useHarnesses(call, false);
  // Wait for the first answer so a missing OMP never gets an account lookup.
  const [checked, setChecked] = useState(false);
  useEffect(() => { void request({ op: "harnesses" }).catch(() => undefined).finally(() => setChecked(true)); }, [request]);
  const [installing, setInstalling] = useState(false);
  const [installFailed, setInstallFailed] = useState(false);
  if (!checked) return <SettingsSkeleton />;
  if (harnessMissing(harnesses, "omp")) return <OmpNotInstalled installing={installing} failed={installFailed} install={() => {
    setInstalling(true);
    setInstallFailed(false);
    void request({ op: "harness-install", id: "omp" }).then(ok => setInstallFailed(!ok)).catch(() => setInstallFailed(true)).finally(() => setInstalling(false));
  }} />;
  return <Accounts call={call} credentialsChanged={credentialsChanged} />;
}

function Accounts({ call, credentialsChanged }: { call: EngineCall; credentialsChanged?: () => void }) {
  const [providers, setProviders] = useState<AgentProvider[]>();
  const [methods, setMethods] = useState<OmpAuthMethod[]>();
  const [loading, setLoading] = useState<"pending" | "ready" | "failed">("pending");
  const busy = loading === "pending";
  const [browse, setBrowse] = useState(false);
  const [query, setQuery] = useState("");
  const [notice, setNotice] = useState("");
  const [setup, setSetup] = useState<Setup>();
  const [accountsFor, setAccountsFor] = useState("");
  const [importing, setImporting] = useState(false);

  const refresh = useCallback(async () => {
    setLoading("pending");
    try {
      const [available, catalog] = await Promise.all([call({ op: "providers" }), call({ op: "omp-auth-catalog" })]);
      if (available?.providers) setProviders(available.providers);
      if (catalog?.ompAuthMethods) setMethods(catalog.ompAuthMethods);
      setLoading(available?.providers && catalog?.ompAuthMethods ? "ready" : "failed");
    } catch { setLoading("failed"); }
  }, [call]);

  useEffect(() => { void refresh(); }, [refresh]);

  const connected = new Map((providers ?? []).filter(item => item.connected).map(item => [item.id, item]));
  for (const method of methods ?? []) {
    if (method.authenticated && !connected.has(method.credentialProvider)) connected.set(method.credentialProvider, {
      id: method.credentialProvider, name: method.name, connected: true, modelCount: 0,
    });
  }

  const cloud = methods?.find(item => item.id === "ollama-cloud" && item.kind === "key" && item.available);
  const matches = methods?.filter(item => `${item.name} ${item.id}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())) ?? [];
  const onConnected = useCallback(() => { credentialsChanged?.(); void refresh(); }, [credentialsChanged, refresh]);
  function onChanged(message: string) { setNotice(message); onConnected(); }
  async function importTerminal() {
    setNotice("");
    setImporting(true);
    try {
      const result = await call({ op: "omp-auth-import" });
      if (result?.ompAuthNotice) onChanged(result.ompAuthNotice);
    } finally { setImporting(false); }
  }

  return (
    <>
      <div className="credentials-toolbar">
        <h2>Provider connections</h2>
        <div className="workspace-actions">
          <Button size="icon-sm" variant="ghost-muted" disabled={busy} aria-label="Refresh providers" onClick={() => { setNotice(""); void refresh(); }}><RefreshCw className={busy ? "animate-spin" : undefined} /></Button>
          <Button size="sm" variant="outline" disabled={setup?.kind === "browser"} onClick={() => { setNotice(""); setSetup({ kind: "key", id: "" }); }}><KeyRound /> Add API key</Button>
          <Button size="sm" variant="secondary" disabled={!!setup} aria-expanded={browse && !setup} onClick={() => { setBrowse(!browse); setQuery(""); }}><Plus /> {browse && !setup ? "Hide providers" : "Browse providers"}</Button>
        </div>
      </div>
      {setup?.kind === "browser" && <SettingsGroup divided={false}><SignIn method={setup.method} call={call} onConnected={onConnected} onClose={() => setSetup(undefined)} /></SettingsGroup>}
      {setup?.kind === "key" && <SettingsGroup divided={false}><KeyForm key={`${setup.id}:${setup.name}`} setup={setup} call={call} onClose={() => setSetup(undefined)} onSaved={message => { setSetup(undefined); onChanged(message); }} /></SettingsGroup>}
      {setup?.kind === "endpoint" && <SettingsGroup divided={false}><EndpointForm call={call} onClose={() => setSetup(undefined)} onSaved={(id, message) => { onChanged(message); setSetup({ kind: "key", id, name: id }); }} /></SettingsGroup>}
      {notice && <p className="credential-notice" role="status">{notice}</p>}
      {loading === "failed" && <p className="credential-notice" role="alert">Could not load OMP accounts. Check that OMP can start, then refresh providers.</p>}
      {browse && !setup && <>
        <div className="credential-browse-tools">
          <label className="credential-search"><Search size={14} />
            <input type="search" aria-label="Find a provider" placeholder="Find a provider" value={query} onChange={event => setQuery(event.target.value)} />
          </label>
          <Button size="sm" variant="outline" onClick={() => { setNotice(""); setSetup({ kind: "endpoint" }); }}>Custom endpoint</Button>
        </div>
        <SettingsGroup className="credential-list credential-catalog">
          {matches.map(method => <div className="credential-row settings-row field" key={method.id}>
            <span><strong>{method.name}</strong><small>{method.kind === "browser" ? "Browser sign-in" : method.kind === "key" ? "API key" : "Additional setup"}{method.authenticated ? " · Configured" : ""}</small></span>
            {method.kind === "native" ? <small className="credential-unavailable">Requires provider-specific setup</small> : <Button size="sm" variant="outline" disabled={!method.available} onClick={() => {
              setNotice("");
              setSetup(method.kind === "key" ? { kind: "key", id: method.credentialProvider, name: method.name } : { kind: "browser", method });
            }}>{!method.available ? "Unavailable" : method.kind === "key" ? "Add key" : "Sign in"}</Button>}
          </div>)}
          {!matches.length && loading !== "failed" && (busy ? <SettingsSkeleton /> : <p className="credential-empty" role="status">No matching providers.</p>)}
        </SettingsGroup>
      </>}
      {(connected.size > 0 || (!setup && !browse && loading !== "failed")) && <SettingsGroup className="credential-list credential-connected">
        {[...connected.values()].map(item => <div key={item.id}>
          <div className="credential-row settings-row field">
            <span><strong>{item.name}</strong><small>{item.modelCount ? `${item.modelCount} available ${item.modelCount === 1 ? "model" : "models"}` : "Connected"}</small></span>
            <Button size="sm" variant="ghost-muted" aria-expanded={accountsFor === item.id} onClick={() => setAccountsFor(accountsFor === item.id ? "" : item.id)}>Credentials</Button>
          </div>
          {accountsFor === item.id && <AccountList call={call} providerId={item.id} refresh={onChanged} />}
        </div>)}
        {!connected.size && (busy ? <SettingsSkeleton /> : <p className="credential-empty" role="status">No providers connected. Choose Browse providers to sign in or add an API key.</p>)}
        {!connected.size && !busy && cloud && <div className="credential-row settings-row field">
          <span><strong>{cloud.name}</strong><small>Use an Ollama Cloud API key.</small></span>
          <Button size="sm" variant="outline" onClick={() => { setNotice(""); setSetup({ kind: "key", id: cloud.credentialProvider, name: cloud.name }); }}>Connect Ollama Cloud</Button>
        </div>}
      </SettingsGroup>}
      {!setup && !browse && <SettingsGroup>
        <div className="credential-row settings-row field">
          <span><strong>Import from terminal OMP</strong><small>Copies the providers and logins Ryoni does not have yet. A provider may later ask you to sign in again in one of the two.</small></span>
          <Button size="sm" variant="outline" disabled={importing || busy} onClick={() => void importTerminal()}>{importing ? "Importing…" : "Import"}</Button>
        </div>
      </SettingsGroup>}
    </>
  );
}
