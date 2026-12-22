import { CheckIcon, CircleNotchIcon, DownloadSimpleIcon, KeyIcon } from "@phosphor-icons/react";
import { useEffect, useId, useState, type FormEvent } from "react";
import type { EngineCall } from "../engine-api";
import type { OmpSetting, OmpSettingsCatalog, OmpSettingsRequest, OmpSettingValue, OmpSpecializedRole } from "../harness/omp/settings-api";
import type { OmpAuthAccount } from "../harness/omp/auth-api";
import { Button } from "../ui/button";
import { ChoiceSelect } from "../ui/choice-select";
import { SettingsDialog } from "../ui/settings-dialog";
import { SettingsGroup } from "../ui/settings-group";
import { Switch } from "../ui/switch";
import "../ui/transfer-progress.css";

export type SaveNativeSetting = (request: OmpSettingsRequest) => Promise<boolean>;

const nativeSearchKeys: Record<string, string> = {
  brave: "Brave", deepseek: "DeepSeek", exa: "Exa", firecrawl: "Firecrawl", jina: "Jina", kagi: "Kagi",
  keenable: "Keenable", "kimi-code": "Kimi Code", "ollama-cloud": "Ollama Cloud", parallel: "Parallel",
  perplexity: "Perplexity", sofya: "Sofya", synthetic: "Synthetic", tavily: "Tavily", tinyfish: "TinyFish", zai: "Z.ai",
};

const names: Record<string, string> = {
  auto: "Automatic", local: "Local reader", parallel: "Parallel", firecrawl: "Firecrawl", jina: "Jina", default: "Automatic",
  en: "English", multilingual: "Multilingual",
};

export function NativeOption({ setting, label, detail, disabled, save, inverse = false }: {
  setting?: OmpSetting; label: string; detail?: string; disabled: boolean; save: SaveNativeSetting; inverse?: boolean;
}) {
  const id = useId();
  if (!setting?.editable) return null;
  function change(value: OmpSettingValue) { void save({ op: "omp-setting-set", key: setting!.key, value }); }
  return <div className="field settings-row">
    <label htmlFor={id}>{label}{detail && <small>{detail}</small>}</label>
    {setting.type === "boolean"
      ? <Switch id={id} checked={inverse !== (setting.value === true)} disabled={disabled} onCheckedChange={next => change(inverse !== next)} />
      : <ChoiceSelect compact aria-label={label} value={String(setting.value ?? "")} disabled={disabled} onValueChange={change}>
        {(setting.options ?? []).map(value => <option key={value} value={value}>{names[value] ?? value}</option>)}
      </ChoiceSelect>}
  </div>;
}

export function NativeInput({ setting, label, detail, placeholder, disabled, save, format = "text", suggestions, secret = false }: {
  setting?: OmpSetting; label: string; detail?: string; placeholder?: string; disabled: boolean; save: SaveNativeSetting;
  format?: "text" | "number" | "password"; suggestions?: string[]; secret?: boolean;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string>();
  if (!setting || (!setting.editable && !secret)) return null;
  const saved = secret ? "" : String(setting.value ?? "");
  const value = draft ?? saved;
  async function submit(event: FormEvent) {
    event.preventDefault();
    const text = value.trim();
    if (secret && !text) return;
    const key = setting!.key;
    if (await save(secret ? { op: "omp-setting-credential", key, value: text } : !text
      ? { op: "omp-setting-reset", key } : { op: "omp-setting-set", key, value: format === "number" ? Number(text) : text })) setDraft(undefined);
  }

  return <form className="field settings-row browser-native-input" onSubmit={submit}>
    <label htmlFor={id}>{label}{detail && <small>{detail}</small>}</label>
    <div className="browser-native-controls">
      <input id={id} type={format} placeholder={secret && setting.credentialConfigured ? "Saved in OMP" : placeholder} value={value}
        disabled={disabled} autoComplete="off" spellCheck={false} onChange={event => setDraft(event.target.value)}
        list={suggestions?.length ? `${id}-options` : undefined} />
      {!!suggestions?.length && <datalist id={`${id}-options`}>{suggestions.map(model => <option key={model} value={model} />)}</datalist>}
      <Button size="xs" variant="secondary" type="submit" disabled={disabled || value === saved}>Save</Button>
      {secret && setting.overridden && <Button size="xs" variant="ghost-muted" disabled={disabled} onClick={() => {
        void save({ op: "omp-setting-credential", key: setting.key }).then(ok => { if (ok) setDraft(undefined); });
      }}>Delete</Button>}
    </div>
  </form>;
}

function RoleOption({ catalog, role, label, detail, disabled, save }: {
  catalog: OmpSettingsCatalog; role: OmpSpecializedRole; label: string; detail: string; disabled: boolean; save: SaveNativeSetting;
}) {
  const roles = catalog.settings.find(setting => setting.key === "modelRoles");
  const entries = roles?.value;
  const current = entries && typeof entries === "object" && !Array.isArray(entries) ? entries[role] : undefined;
  const value = typeof current === "string" ? current : "";
  const models = (catalog.specialized?.models ?? []).filter(model => model.kind === (role === "web" ? "search" : role));
  if (!roles?.editable) return null;
  return <div className="field settings-row"><span>{label}<small>{detail}</small></span>
    <ChoiceSelect compact aria-label={label} value={value} disabled={disabled || !catalog.specialized?.models}
      onValueChange={model => void save({ op: "omp-role-set", role, model })}>
      <option value="">Automatic</option>
      {value && !models.some(model => model.selector === value) && <option value={value}>{value}</option>}
      {models.map(model => <option key={model.selector} value={model.selector} data-detail={role === "web" ? undefined : model.provider}>{model.name}</option>)}
    </ChoiceSelect>
  </div>;
}

function ProviderCredentials({ call, providers, label, onChanged }: { call: EngineCall; providers: Record<string, string>; label: string; onChanged?: () => void }) {
  const entries = Object.entries(providers);
  const [selected, setSelected] = useState(entries[0][0]);
  const [apiKey, setApiKey] = useState("");
  const [accounts, setAccounts] = useState<OmpAuthAccount[]>();
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState("");
  const [failed, setFailed] = useState(false);
  const [deleting, setDeleting] = useState<OmpAuthAccount>();
  useEffect(() => {
    let alive = true;
    void call({ op: "omp-auth-accounts", providerId: selected }).then(reply => {
      if (alive) setAccounts(reply?.ompAuthAccounts);
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [call, selected]);

  async function saveKey(event: FormEvent) {
    event.preventDefault();
    if (!apiKey.trim() || pending) return;
    setPending(true);
    try {
      const reply = await call({ op: "omp-auth-key", providerId: selected, apiKey });
      if (!reply?.ompAuthNotice) throw new Error();
      setApiKey("");
      setFailed(false);
      setStatus("Key stored in OMP.");
      onChanged?.();
      const details = await call({ op: "omp-auth-accounts", providerId: selected });
      setAccounts(details?.ompAuthAccounts);
    } catch { setFailed(true); setStatus("Could not save the provider key."); }
    finally { setPending(false); }
  }

  async function remove(credentialId: number) {
    setPending(true);
    setDeleting(undefined);
    try {
      const reply = await call({ op: "omp-auth-remove", providerId: selected, credentialId });
      if (!reply?.ompAuthAccounts) throw new Error();
      setAccounts(reply.ompAuthAccounts);
      setFailed(false);
      setStatus("Key deleted.");
      onChanged?.();
    } catch { setFailed(true); setStatus("Could not delete the provider key."); }
    finally { setPending(false); }
  }

  return <div className="browser-provider-fields">
    <div className="field settings-row"><span><KeyIcon size={14} aria-hidden="true" /> {label}<small>Keys use the active OMP profile.</small></span>
      {entries.length > 1 ? <ChoiceSelect compact aria-label={label} value={selected} disabled={pending} onValueChange={next => {
        setSelected(next); setApiKey(""); setAccounts(undefined); setStatus("");
      }}>{entries.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</ChoiceSelect> : <strong>{entries[0][1]}</strong>}
    </div>
    <form className="field settings-row browser-native-input" onSubmit={saveKey}>
      <span>{providers[selected]} API key</span>
      <div className="browser-native-controls"><input type="password" aria-label={`${providers[selected]} API key`} autoComplete="off"
        placeholder="Enter API key" spellCheck={false} value={apiKey} disabled={pending} onChange={event => setApiKey(event.target.value)} />
        <Button type="submit" size="xs" variant="secondary" disabled={pending || !apiKey.trim()}>{pending ? "Saving…" : "Add key"}</Button></div>
    </form>
    {accounts?.filter(account => account.type === "api_key").map(account => <div className="field settings-row" key={account.credentialId}>
      <span><CheckIcon size={14} aria-hidden="true" /> {account.label}<small>{account.active ? "Active credential" : "Stored credential"}</small></span>
      <Button size="xs" variant="ghost-muted" disabled={pending} onClick={() => setDeleting(account)}>Delete</Button>
    </div>)}
    {deleting && <SettingsDialog open title={`Delete ${deleting.label}?`} description="This deletes the saved key for good. It cannot be undone."
      close={() => setDeleting(undefined)} footer={<>
        <Button size="sm" variant="ghost-muted" onClick={() => setDeleting(undefined)}>Cancel</Button>
        <Button size="sm" variant="destructive" disabled={pending} onClick={() => void remove(deleting.credentialId)}>Delete key</Button>
      </>}>{null}</SettingsDialog>}
    {status && <div className="field settings-row"><small role={failed ? "alert" : "status"}>{status}</small></div>}
  </div>;
}

export function SearchSettings({ call, catalog, disabled, save }: { call: EngineCall; catalog: OmpSettingsCatalog; disabled: boolean; save: SaveNativeSetting }) {
  const option = (key: string) => catalog.settings.find(setting => setting.key === key);
  const [searxng, setSearxng] = useState(!!option("searxng.endpoint")?.value);
  return <>
    <SettingsGroup title="Search and fetch">
      <NativeOption setting={option("web_search.enabled")} label="Web search tool" disabled={disabled} save={save} />
      <RoleOption catalog={catalog} role="web" label="Primary search provider" detail="OMP uses this first in its search chain." disabled={disabled} save={save} />
      <NativeOption setting={option("providers.webSearchProviderChoice")} label="Let the agent choose" detail="Expose search provider selection per request." disabled={disabled} save={save} />
      <NativeOption setting={option("providers.webKeyless")} label="Allow keyless providers" disabled={disabled} save={save} />
      <NativeInput setting={option("providers.webSearchTimeoutSeconds")} label="Search timeout in seconds" format="number" disabled={disabled} save={save} />
      <NativeOption setting={option("fetch.enabled")} label="Fetch web pages" disabled={disabled} save={save} />
      <NativeOption setting={option("providers.fetch")} label="Page reader" detail="Used when an agent fetches a URL." disabled={disabled} save={save} />
    </SettingsGroup>
    <h3 className="browser-settings-heading">Provider credentials</h3>
    <SettingsGroup><ProviderCredentials call={call} providers={nativeSearchKeys} label="Search API provider" /></SettingsGroup>
    {option("searxng.endpoint") && <SettingsGroup>
      <div className="field settings-row"><span>SearXNG<small>Connect a self-hosted search instance.</small></span>
        <Button size="xs" variant="outline" aria-expanded={searxng} onClick={() => setSearxng(!searxng)}>{searxng ? "Hide" : "Configure"}</Button></div>
      {searxng && <>
        <NativeInput setting={option("searxng.endpoint")} label="Instance URL" placeholder="https://search.example.com" disabled={disabled} save={save} />
        <NativeInput setting={option("searxng.token")} label="Bearer token" secret format="password" disabled={disabled} save={save} />
        <NativeInput setting={option("searxng.basicUsername")} label="HTTP Basic username" disabled={disabled} save={save} />
        <NativeInput setting={option("searxng.basicPassword")} label="HTTP Basic password" secret format="password" disabled={disabled} save={save} />
        <NativeInput setting={option("searxng.engines")} label="Engines" placeholder="Default engines" disabled={disabled} save={save} />
        <NativeInput setting={option("searxng.categories")} label="Categories" placeholder="Default categories" disabled={disabled} save={save} />
        <NativeInput setting={option("searxng.language")} label="Language" disabled={disabled} save={save} />
        <NativeInput setting={option("searxng.safesearch")} label="Safe search level" format="number" disabled={disabled} save={save} />
      </>}
    </SettingsGroup>}
  </>;
}

export function SupportingModelSettings({ call, catalog, disabled, save }: {
  call: EngineCall; catalog: OmpSettingsCatalog; disabled: boolean; save: SaveNativeSetting;
}) {
  const option = (key: string) => catalog.settings.find(setting => setting.key === key);
  const [local, setLocal] = useState(catalog.specialized?.local?.[0]?.id ?? "");
  const models = catalog.specialized?.local;
  const selected = models?.find(model => model.id === local) ?? models?.[0];
  const downloading = models?.some(model => model.state === "downloading");
  const embeddings = [...new Set(catalog.specialized?.models?.filter(model => model.kind === "embedding").map(model => model.id))];
  return <>
    <h3 className="browser-settings-heading">Judgment</h3>
    <SettingsGroup>
      <RoleOption catalog={catalog} role="judge" label="Judge model" detail="Use TypeSafe JEV or another judge for decisions such as automatic reasoning effort." disabled={disabled} save={save} />
      <ProviderCredentials call={call} label="Judge credentials" providers={{ typesafe: "TypeSafe" }}
        onChanged={() => void save({ op: "omp-specialized-settings", refresh: true })} />
    </SettingsGroup>
    <h3 className="browser-settings-heading">Memory embeddings</h3>
    <SettingsGroup>
      <NativeOption setting={option("mnemopi.noEmbeddings")} label="Use vector search" detail="Applies to the Mnemopi memory backend." disabled={disabled} save={save} inverse />
      <NativeOption setting={option("mnemopi.embeddingVariant")} label="Local embedding variant" disabled={disabled} save={save} />
      <NativeInput setting={option("mnemopi.embeddingModel")} label="Embedding model ID" detail="Overrides the local variant. Changing the model rebuilds stored embeddings." suggestions={embeddings}
        placeholder="Use local variant" disabled={disabled} save={save} />
      <NativeInput setting={option("mnemopi.embeddingApiUrl")} label="Embedding API base URL" detail="For a remote OpenAI-compatible endpoint." placeholder="https://api.openai.com/v1" disabled={disabled} save={save} />
      <NativeInput setting={option("mnemopi.embeddingApiKey")} label="Embedding API key" secret format="password" disabled={disabled} save={save} />
      <NativeInput setting={option("mnemopi.embeddingQueryPrefix")} label="Query prefix" disabled={disabled} save={save} />
      <NativeOption setting={option("mnemopi.embeddingInputType")} label="Send embedding input type" detail="Required by asymmetric embedders such as NVIDIA NIM." disabled={disabled} save={save} />
    </SettingsGroup>
    <h3 className="browser-settings-heading">Local helpers</h3>
    <SettingsGroup>
      <RoleOption catalog={catalog} role="tiny" label="Tiny model" detail="Handles lightweight tasks such as naming chats." disabled={disabled} save={save} />
      <NativeOption setting={option("providers.tinyModelDevice")} label="Compute device" disabled={disabled} save={save} />
      <NativeOption setting={option("providers.tinyModelDtype")} label="Model precision" disabled={disabled} save={save} />
      {selected && <>
        <div className="field settings-row"><span>Model weights<small>{selected.description}</small></span>
          <ChoiceSelect compact aria-label="Local model weights" value={selected.id} onValueChange={setLocal}>
            {models?.map(model => <option key={model.id} value={model.id}>{model.name}</option>)}
          </ChoiceSelect>
        </div>
        <div className="field settings-row"><span role="status">{selected.state === "ready" ? "Model weights ready" : selected.state === "failed" ? "OMP could not download this model." :
          selected.state === "downloading" ? selected.verifying ? "Finishing model setup…" : "Downloading model weights…" : "Download for local use"}
          {selected.state === "downloading" && selected.progress !== undefined && <small>{selected.progress}% downloaded</small>}</span>
          <Button size="xs" variant="outline" disabled={disabled || downloading || selected.state === "ready"}
            onClick={() => void save({ op: "omp-tiny-model-download", model: selected.id })}>
            {selected.state === "downloading" ? <CircleNotchIcon className="animate-spin" /> : selected.state === "ready" ? <CheckIcon /> : <DownloadSimpleIcon />}
            {selected.state === "ready" ? "Ready" : selected.state === "downloading" ? selected.verifying ? "Finishing" : "Downloading" : selected.state === "failed" ? "Retry" : "Download"}
          </Button>
        </div>
        {selected.state === "downloading" && <div className="browser-model-progress">
          <progress className="transfer-progress" aria-label={`${selected.name} model download`} value={selected.progress} max={100} />
        </div>}
      </>}
    </SettingsGroup>
  </>;
}
