import {
  CaretRightIcon, ChatTeardropTextIcon, CopyIcon, DotsThreeIcon,
  LinkSimpleIcon, PauseIcon, PlayIcon, PlusIcon, TrashIcon, ArrowsClockwiseIcon, CheckIcon, XIcon,
} from "@phosphor-icons/react";
import { Popover } from "@base-ui/react/popover";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { BotAppConnection } from "../connector-app-api";
import { connectorProviders, type BotConnector, type BotConnectorRequest, type ConnectorConfig, type ConnectorProvider } from "../bot-connectors-api";
import { controllerBotId } from "../model";
import type { EngineCall } from "../engine-api";
import { ChoiceSelect } from "../ui/choice-select";
import { Button } from "../ui/button";
import { SettingsDialog } from "../ui/settings-dialog";
import { Switch } from "../ui/switch";
import { ConnectorAppSetup } from "./connector-app-setup";
import { ConnectorCatalog, ConnectorMark, type CatalogApp } from "./connector-catalog";
import "./bot-connectors.css";

const example: Record<ConnectorProvider, string> = { github: "owner/repo", slack: "C0123456789", discord: "Channel ID",
  telegram: "-1001234567890", lark: "oc_…", linear: "ENG", webhook: "build.finished", "gmail-inbox": "in:inbox", "calendar-events": "primary" };
const tokenFields: Partial<Record<ConnectorProvider, { label: string; detail: string }>> = {
  slack: { label: "Slack access token", detail: "Give the Slack app history access and invite it to the channel." },
  discord: { label: "Discord bot token", detail: "Allow the bot to view the channel and read its history. Enable Message Content for ordinary channel messages." },
  telegram: { label: "Telegram bot token", detail: "Use the token from BotFather and add the bot to the chat. A token can poll for one Ryoni connection." },
  lark: { label: "App secret", detail: "Publish the app, add it to the chat, and give it permission to read message history." },
  linear: { label: "Linear API key", detail: "Use a read-only key that can see this team." },
};

function ConnectorEditor({ botId, call, source, suggestion, provider, close, back, onSave }: {
  botId: string; call: EngineCall; source?: BotConnector; provider: ConnectorProvider; close: () => void; back: () => void;
  suggestion?: ConnectorConfig;
  onSave: (values: BotConnector[], connectorId?: string) => void;
}) {
  const descriptor = connectorProviders[provider];
  const initial = source ?? suggestion;
  const [events, setEvents] = useState<string[]>(initial?.events ?? [descriptor.events[0][0]]);
  const [watch, setWatch] = useState(!!initial?.watchMinutes);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const tokenField = tokenFields[provider];

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const values = new FormData(event.currentTarget);
    const field = (name: string) => String(values.get(name) ?? "");
    const watchMinutes = watch ? Number(field("minutes")) : undefined;
    const request: BotConnectorRequest = source
      ? { op: "bot-connector-update", botId, connectorId: source.id, events, prompt: field("prompt"), watchMinutes }
      : { op: "bot-connector-connect", botId, config: { provider, events, target: field("target"), prompt: field("prompt"), watchMinutes }, token: field("token"), clientId: field("clientId"), region: field("region") };
    setBusy(true);
    setError("");
    try {
      const result = await call(request);
      if (result?.botConnectors) { onSave(result.botConnectors, result.botConnectorId); window.dispatchEvent(new Event("ryoni:connectors-changed")); close(); }
      else setError(result?.connectorError ?? "Could not save the connector.");
    } finally { setBusy(false); }
  }

  return <SettingsDialog open close={() => { if (!busy) close(); }} title={watch ? "GitHub watch" : `${source ? "Configure" : "Connect"} ${descriptor.name}`}>
    <form className="connector-form" onSubmit={save}>
      {source ? <p className="connector-note">{source.target}</p> : <>
        <label>{descriptor.target}<input name="target" autoComplete="off" required maxLength={130} placeholder={example[provider]} defaultValue={suggestion?.target} readOnly={!!suggestion} /></label>
        {provider === "github" && !watch && <p className="connector-note">Uses the GitHub account signed in on this device. Repository events can arrive after GitHub’s event feed updates.</p>}
        {provider === "gmail-inbox" && <p className="connector-note">Connect Gmail for this bot first. Only new mail matching this search starts a run.</p>}
        {provider === "calendar-events" && <p className="connector-note">Connect Google Calendar for this bot first. Runs start within 15 minutes of an event.</p>}
        {provider === "lark" && <>
          <label>Platform<ChoiceSelect aria-label="Platform" name="region"><option value="lark">Lark</option><option value="feishu">Feishu</option></ChoiceSelect></label>
          <label>App ID<input name="clientId" autoComplete="off" placeholder="cli_…" required /></label>
        </>}
        {tokenField && <label>{tokenField.label}
          <input name="token" type="password" autoComplete="off" required maxLength={2000} />
          <small>{tokenField.detail}</small>
        </label>}
      </>}
      {provider === "github" && !initial && <label className="connector-watch-option">
        <input type="checkbox" checked={watch} onChange={event => {
          setWatch(event.target.checked);
          if (event.target.checked) setEvents(["IssuesEvent", "PullRequestEvent"]);
        }} />Only check newly opened items
      </label>}
      {watch && <label>Check every (minutes)<input name="minutes" type="number" min={1} max={1440} required defaultValue={initial?.watchMinutes ?? 10} /></label>}
      <fieldset><legend>{watch ? "New items" : "Events"}</legend>{descriptor.events.filter(([value]) => !watch || value === "IssuesEvent" || value === "PullRequestEvent").map(([value, label]) => <label key={value}>
        <input type="checkbox" checked={events.includes(value)} onChange={event => {
          setEvents(previous => event.target.checked ? [...previous, value] : previous.filter(item => item !== value));
        }} />{label}</label>)}</fieldset>
      <label>Bot instructions<textarea name="prompt" rows={3} maxLength={4500} defaultValue={initial?.prompt}
        placeholder="Summarize the change and flag anything that needs my attention" required /></label>
      {watch ? <p className="connector-note">Ryoni checks this repository on this device using your GitHub sign-in. Only new items go to the bot’s model for a summary in chat. Edits and comments won’t repeat an item. Pause the watch in Bot home → Connectors.</p>
        : <p className="connector-note">Each delivery opens a bot conversation and adds a task with its run history.</p>}
      {error && <p role="alert" className="connector-error">{error}</p>}
      <div className="connector-form-actions">
        <Button variant="ghost-muted" type="button" size="sm" disabled={busy}
          onClick={initial ? close : back}>{initial ? "Cancel" : "Back"}</Button>
        <Button size="sm" type="submit" disabled={busy || !events.length}>{busy ? "Saving…" : source ? "Save changes" : watch ? "Start watch" : "Connect"}</Button>
      </div>
    </form>
  </SettingsDialog>;
}

export function GitHubWatch({ botId, call, suggestion, paused }: { botId: string; call: EngineCall; suggestion: ConnectorConfig; paused?: boolean }) {
  const [sources, setSources] = useState<BotConnector[]>();
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    let mounted = true;
    const refresh = () => void call({ op: "bot-connectors", botId }).then(result => {
      if (mounted && result?.botConnectors) setSources(result.botConnectors);
    });
    refresh();
    window.addEventListener("ryoni:connectors-changed", refresh);
    return () => { mounted = false; window.removeEventListener("ryoni:connectors-changed", refresh); };
  }, [botId, call]);
  const source = sources?.find(row => row.provider === "github" && row.target.toLowerCase() === suggestion.target.toLowerCase());
  if (!sources || source && !source.watchMinutes) return null;
  const status = !source ? "Watch is off" : paused ? "Bot paused" : source.paused ? "Watch paused" : source.error ? "Check failed" : "Watching";
  return <aside className="github-watch" aria-label="GitHub watch">
    <ConnectorMark id="github" />
    <div><strong>{suggestion.target}</strong>
      <small role="status">{status} · Every {source?.watchMinutes ?? suggestion.watchMinutes} min</small>
      {source?.error && <small>{source.error}</small>}
    </div>
    <Button type="button" size="compact" variant="outline" onClick={() => setEditing(true)}>{source ? "Edit watch" : "Review watch"}</Button>
    {editing && <ConnectorEditor botId={botId} provider="github" call={call} source={source} suggestion={suggestion}
      close={() => setEditing(false)} back={() => setEditing(false)} onSave={setSources} />}
  </aside>;
}

export function BotConnectors({ botId, call, openThread, workspaceConnectors }: {
  botId: string; call: EngineCall; openThread: (id: string) => void; workspaceConnectors: () => void;
}) {
  const [sources, setSources] = useState<BotConnector[]>();
  const [apps, setApps] = useState<BotAppConnection[]>([]);
  const [error, setError] = useState("");
  const [picker, setPicker] = useState(false);
  const [editing, setEditing] = useState<BotConnector | ConnectorProvider>();
  const [addingApp, setAddingApp] = useState<CatalogApp>();
  const [changingApp, setChangingApp] = useState("");
  const [copying, setCopying] = useState<BotConnector>();
  const [removing, setRemoving] = useState<BotConnector>();
  const [pending, setPending] = useState(false);
  const [copied, setCopied] = useState("");
  const [confirmed, setConfirmed] = useState<{ botId: string; id: string; kind: "app" | "source" }>();
  useEffect(() => {
    let mounted = true;
    const refresh = () => {
      void call({ op: "bot-connectors", botId }).then(result => {
        if (!mounted || !result) return;
        if (result.botConnectors) setSources(result.botConnectors);
        else if (result.connectorError) setError(result.connectorError);
      });
      void call({ op: "bot-apps-list" }).then(reply => { if (mounted && reply?.botApps) setApps(reply.botApps); });
    };
    refresh();
    window.addEventListener("ryoni:connectors-changed", refresh);
    const timer = window.setInterval(() => { if (!document.hidden) refresh(); }, 5000);
    return () => { mounted = false; window.clearInterval(timer); window.removeEventListener("ryoni:connectors-changed", refresh); };
  }, [botId, call]);
  const appConnected = useCallback((value: BotAppConnection[], id?: string) => {
    setApps(previous => [...previous.filter(item => !value.some(connected => connected.id === item.id)), ...value]);
    setAddingApp(undefined);
    if (id) setConfirmed({ botId, id, kind: "app" });
  }, [botId]);
  const connection = confirmed?.botId === botId && confirmed.kind === "app" ? apps.find(app => app.id === confirmed.id) : undefined;
  const source = confirmed?.botId === botId && confirmed.kind === "source" ? sources?.find(item => item.id === confirmed.id) : undefined;
  const receipt = connection ? {
    name: connection.name, mark: connection.app, composio: connection.route === "composio",
    detail: `${connection.toolCount} ${connection.toolCount === 1 ? "tool" : "tools"} available to this bot`,
  } : source ? {
    name: connectorProviders[source.provider].name, mark: source.provider, composio: false, detail: `Listening for events from ${source.target}`,
  } : undefined;

  async function change(request: BotConnectorRequest) {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      const result = await call(request);
      if (result?.botConnectors) { setSources(result.botConnectors); setRemoving(undefined); window.dispatchEvent(new Event("ryoni:connectors-changed")); }
      else setError(result?.connectorError ?? "Could not update the connector.");
    } finally { setPending(false); }
  }

  async function copy(value: string, label: string) {
    const ok = await window.ryoni?.copyText(value);
    setCopied(ok ? `${label} copied` : `Could not copy ${label.toLowerCase()}`);
  }

  async function grant(app: BotAppConnection, enabled: boolean) {
    setError("");
    setChangingApp(app.id);
    try {
      const result = await call({ op: "bot-apps-access", connectionId: app.id, target: { kind: "bot", id: botId }, enabled });
      if (result?.botApps) setApps(result.botApps);
      else setError(result?.botAppError ?? "Could not change connector access.");
    } finally { setChangingApp(""); }
  }

  return <section className="bot-connectors" aria-label="Bot connectors">
    {error && <p role="alert" className="connector-error">{error}</p>}
    {receipt && <div className="connector-confirmation" key={confirmed?.id}>
      <div className="connector-confirmation-mark" aria-hidden="true">
        <ConnectorMark id={receipt.mark} composio={receipt.composio} />
        <span><CheckIcon size={9} weight="bold" /></span>
      </div>
      <div role="status"><strong>{receipt.name} connected</strong><small>{receipt.detail}</small></div>
      <Button size="icon-xs" variant="ghost-muted" aria-label="Dismiss connection confirmation" onClick={() => setConfirmed(undefined)}><XIcon /></Button>
    </div>}
    {!sources ? <p className="connector-note" role="status">Loading connectors…</p> : !sources.length && !apps.length ?
      <div className="connector-empty">
        <div className="connector-marks">{["slack", "github", "google", "linear", "notion"].map(id => <ConnectorMark key={id} id={id} />)}</div>
        <p>Give this bot tools or start runs from app events.</p>
        <Button size="sm" onClick={() => setPicker(true)}><PlusIcon /> Add a connector</Button>
      </div> :
      <>
        <div className="connector-list-header"><strong>Workspace apps</strong>
          <Button size="xs" variant="ghost-muted" onClick={workspaceConnectors}>Manage connections</Button>
          <Button aria-label="Add a connector" title="Add a connector" size="icon-sm" variant="ghost-muted" onClick={() => setPicker(true)}><PlusIcon /></Button></div>
        {apps.filter(app => !app.reconnect && (!app.vaultId || botId !== controllerBotId)).map(app => <article className="connector-entry" key={app.id}>
          <div className="connector-entry-header"><ConnectorMark id={app.app} composio={app.route === "composio"} /><span><strong>{app.name}</strong>
            <small title={app.host}>{app.host} · {app.toolCount} {app.toolCount === 1 ? "tool" : "tools"}{!app.enabled ? " · Paused" : ""}</small></span>
            <Switch checked={app.botIds.includes(botId)} disabled={!!changingApp} aria-label={`Access to ${app.name}`}
              onCheckedChange={enabled => void grant(app, enabled)} />
          </div>
        </article>)}
        {!!sources.length && <div className="connector-list-header"><strong>Event triggers</strong></div>}
        {sources.map(source => <article className="connector-entry" key={source.id}>
          <div className="connector-entry-header"><ConnectorMark id={source.provider} /><span><strong>{connectorProviders[source.provider].name}</strong>
            <small title={source.target}>{source.target}{source.watchMinutes ? ` · Every ${source.watchMinutes} min` : ""}{source.paused ? " · Paused" : ""}</small></span>
            <Popover.Root><Popover.Trigger render={<Button variant="ghost-muted" size="icon-sm" aria-label={`${source.target} connector actions`} />}><DotsThreeIcon weight="bold" /></Popover.Trigger>
              <Popover.Portal><Popover.Positioner className="forge-popover-position" align="end" sideOffset={5}><Popover.Popup className="forge-popover forge-action-menu">
                <Popover.Close render={<Button size="sm" variant="ghost-muted" />} onClick={() => setEditing(source)}>Configure events</Popover.Close>
                {source.endpoint && <Popover.Close render={<Button size="sm" variant="ghost-muted" />} onClick={() => { setCopied(""); setCopying(source); }}><LinkSimpleIcon /> Webhook details</Popover.Close>}
                {source.provider !== "webhook" && <Popover.Close render={<Button size="sm" variant="ghost-muted" />} disabled={pending || source.paused}
                  onClick={() => void change({ op: "bot-connector-check", botId, connectorId: source.id })}><ArrowsClockwiseIcon /> Check for events</Popover.Close>}
                <Popover.Close render={<Button size="sm" variant="ghost-muted" />} disabled={pending}
                  onClick={() => void change({ op: "bot-connector-pause", botId, connectorId: source.id, paused: !source.paused })}>
                  {source.paused ? <PlayIcon /> : <PauseIcon />}{source.paused ? "Resume" : "Pause"}
                </Popover.Close>
                <Popover.Close render={<Button size="sm" variant="ghost-muted" />} disabled={pending}
                  onClick={() => setRemoving(source)}><TrashIcon /> Disconnect</Popover.Close>
              </Popover.Popup></Popover.Positioner></Popover.Portal></Popover.Root>
          </div>
          <div className="connector-event-labels">{connectorProviders[source.provider].events.filter(([key]) => source.events.includes(key)).map(([key, label]) =>
            <span key={key}>{label}</span>)}</div>
          {source.account && <small className="connector-note">Connected as {source.account}</small>}
          {source.error && <p className="connector-error" role="alert">{source.error}</p>}
          {!!source.deliveries.length && <details className="connector-deliveries"><summary>Recent deliveries</summary>
            {source.deliveries.map(event => event.threadId ? <button key={event.id} type="button" onClick={() => openThread(event.threadId!)}>
              <ChatTeardropTextIcon size={13} /><span>{event.title}</span><CaretRightIcon size={12} /></button> :
              <p key={event.id} className="connector-note">{event.title} · {event.error ?? "Queued"}</p>)}</details>}
        </article>)}
      </>}
    {picker && <ConnectorCatalog close={() => setPicker(false)} select={app => {
      setPicker(false);
      if (app.route === "event") setEditing(app.id as ConnectorProvider);
      else setAddingApp(app);
    }} />}
    {editing && <ConnectorEditor botId={botId} call={call} provider={typeof editing === "string" ? editing : editing.provider}
      source={typeof editing === "string" ? undefined : editing} close={() => setEditing(undefined)} back={() => { setEditing(undefined); setPicker(true); }} onSave={(values, id) => {
        setSources(values);
        if (id) setConfirmed({ botId, id, kind: "source" });
      }} />}
    {addingApp && <ConnectorAppSetup app={addingApp} botId={botId} call={call} connected={appConnected}
      close={() => setAddingApp(undefined)} back={() => { setAddingApp(undefined); setPicker(true); }} />}
    {copying && <SettingsDialog open title="Webhook details" close={() => setCopying(undefined)}>
      <div className="connector-form">
        <label>Loopback URL<input readOnly value={copying.endpoint} /></label>
        <div className="connector-form-actions">
          <Button size="sm" variant="outline" onClick={() => void copy(copying.endpoint ?? "", "URL")}><CopyIcon /> Copy URL</Button>
          <Button size="sm" variant="outline" onClick={async () => {
            const response = await call({ op: "bot-connector-secret", botId, connectorId: copying.id });
            if (response?.connectorSecret) await copy(response.connectorSecret, "Signing secret");
          }}><CopyIcon /> Copy signing secret</Button>
        </div>
        <p className="connector-note">POST a JSON object. Set <code>X-Ryoni-Event</code> to <strong>{copying.target}</strong> and give each delivery a unique <code>X-Ryoni-Delivery</code>.</p>
        <p className="connector-note">Set <code>X-Ryoni-Signature</code> to <code>sha256=</code> followed by the HMAC-SHA256 of the event name, newline, delivery ID, newline, and raw request body. Use the signing secret as the key.</p>
        {copied && <p className="connector-note" role="status">{copied}</p>}
      </div>
    </SettingsDialog>}
    {removing && <SettingsDialog open title="Disconnect connector?" description={`New events from ${removing.target} will stop. Previous conversations stay in Ryoni.`}
      close={() => setRemoving(undefined)} footer={<>
        <Button size="sm" variant="ghost-muted" onClick={() => setRemoving(undefined)}>Cancel</Button>
        <Button size="sm" variant="destructive" disabled={pending} onClick={() => void change({ op: "bot-connector-remove", botId, connectorId: removing.id })}>Disconnect</Button>
      </>}>{null}</SettingsDialog>}
  </section>;
}
