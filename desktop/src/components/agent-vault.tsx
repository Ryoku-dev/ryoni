import { ArrowClockwiseIcon, CaretRightIcon, CheckCircleIcon, ClockCounterClockwiseIcon, KeyIcon, FolderLockIcon, TerminalWindowIcon, PlugsIcon, PlusIcon,
  ShieldCheckIcon, TrashIcon, UsersIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useCallback, useEffect, useState } from "react";
import type { VaultRequest, VaultSource, VaultState } from "../agent-vault-api";
import type { BotAppConnection, BotAppsRequest } from "../connector-app-api";
import type { EngineCall } from "../engine-api";
import { controllerBotId, type Bot } from "../model";
import { Button } from "../ui/button";
import { SettingsDialog } from "../ui/settings-dialog";
import { SettingsGroup } from "../ui/settings-group";
import { SettingsSkeleton } from "../ui/skeleton";
import { Switch } from "../ui/switch";
import { ConnectorAppSetup } from "./connector-app-setup";
import { ConnectorMark } from "./connector-catalog";
import { VaultChatAccess } from "./vault-chat-access";
import { VaultForm, VaultGate } from "./vault-forms";
import { VaultProjectForm } from "./vault-project-form";
import { CheckPreview, checkLabel, VaultHealth, VaultTimer } from "./vault-status";

type Dialog = { kind: "composio" | "api" | "project" } | { kind: "check" | "rotate" | "remove" | "connect"; source: VaultSource }
  | { kind: "access" | "revoke"; id: string };

export function AgentVault({ call, bots, projects }: { call: EngineCall; bots: Bot[]; projects: string[] }) {
  const [state, setState] = useState<VaultState>();
  const [dialog, setDialog] = useState<Dialog>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [view, setView] = useState<"credentials" | "projects" | "activity">("credentials");
  const history = view === "activity";
  const workers = bots.filter(bot => bot.id !== controllerBotId);
  const load = useCallback(async (request: VaultRequest) => {
    const result = await call({ op: "agent-vault", request });
    if (!result?.vault) { setError(result?.botAppError ?? "Could not open Agent Vault."); return false; }
    setError("");
    setState(result.vault);
    if (result.vault.status !== "open") { setDialog(undefined); setView("credentials"); }
    return true;
  }, [call]);
  useEffect(() => { void load({ action: "status" }); }, [load]);
  useEffect(() => {
    if (!state?.expiresAt) return;
    const now = Date.now();
    const next = Math.min(state.expiresAt, ...state.sources.map(item => item.sessionExpiresAt || 0).filter(at => at > now));
    const timer = window.setTimeout(() => void load({ action: "status" }), Math.max(0, next - now + 50));
    return () => window.clearTimeout(timer);
  }, [load, state]);

  function open(value?: Dialog) { setError(""); setDialog(value); }
  const close = () => { if (!pending) open(); };
  async function revoke(id: string) {
    setPending(true);
    try {
      const reply = await call({ op: "agent-vault", request: { action: "revoke", id } });
      if (reply?.vault) { setState(reply.vault); open(); }
      else {
        await load({ action: "status" });
        setError(reply?.botAppError ?? "Check the account in Composio before trying again.");
      }
    } finally { setPending(false); }
  }
  async function change(request: BotAppsRequest) {
    setPending(true);
    try {
      const result = await call(request);
      await load({ action: "status" });
      if (!result?.botApps) setError(result?.botAppError ?? "Could not update access.");
    } finally { setPending(false); }
  }
  function appRow(app: BotAppConnection) {
    const count = workers.filter(bot => app.botIds.includes(bot.id)).length;
    const chats = app.chatIds?.length ?? 0;
    const grants = [app.projectAccess ? (app.projectPath ? "Project chats" : "All project chats") : chats && (chats + (chats === 1 ? " chat" : " chats")), count > 0 && (count + (count === 1 ? " bot" : " bots"))].filter(Boolean);
    return <button key={app.id} type="button" className="vault-row vault-link" onClick={() => open({ kind: "access", id: app.id })}>
      {app.route === "composio" ? <ConnectorMark id={app.app} composio /> : <UsersIcon size={17} />}
      <span>{app.route === "composio" ? app.name : "Access"}<small>{app.route === "composio" && app.id.slice(0, 8)}</small></span>
      <small>{app.enabled ? grants.join(" · ") || "Private" : "Paused"}</small><CaretRightIcon size={13} />
    </button>;
  }
  const errorLine = error && <p className="connector-error" role="alert">{error}</p>;
  if (!state) return errorLine || <SettingsSkeleton />;
  const selected = dialog && "id" in dialog && state.apps.find(app => app.id === dialog.id);
  const projectCount = state.sources.filter(source => source.kind === "project").length;
  const projectView = view === "projects";
  const sources = state.sources.filter(source => (source.kind === "project") === projectView);
  const examples = <div className="vault-choices">
    <button type="button" onClick={() => open({ kind: "composio" })}>
      <ConnectorMark id="composio" /><span><strong>Composio project</strong><small>Sign in to your apps</small></span><PlusIcon /></button>
    <button type="button" onClick={() => open({ kind: "api" })}>
      <PlugsIcon weight="duotone" /><span><strong>API service</strong><small>Use a key or Infisical session</small></span><PlusIcon /></button>
  </div>;
  return <div className="agent-vault">
    {!dialog && errorLine}
    {state.status !== "open" ? <>
      <VaultGate state={state} submit={load} />
      <div className="vault-about">
        <div><KeyIcon /><span><strong>Personal</strong>Keys encrypted in this workspace</span></div>
        <div><ShieldCheckIcon /><span><strong>Managed</strong>Scoped Infisical sessions</span></div>
        <div><FolderLockIcon /><span><strong>Project secrets</strong>Varlock for commands and MCP</span></div>
      </div>
    </> : <>
      <VaultTimer until={state.expiresAt!} lock={() => void load({ action: "lock" })} />
      {!!state.previousKeys && <div className="vault-row vault-import"><span>Previous Composio keys<small>Move keys out of the connector file, then reconnect each account.</small></span>
        <Button variant="outline" size="sm" onClick={() => void load({ action: "import" })}>Import keys</Button></div>}
      <div className="vault-nav">
        <button aria-pressed={view === "credentials"} onClick={() => setView("credentials")}><KeyIcon />Credentials <small>{state.sources.length - projectCount}</small></button>
        <button aria-pressed={projectView} onClick={() => setView("projects")}><FolderLockIcon />Project secrets <small>{projectCount}</small></button>
        <button aria-pressed={history} onClick={() => { setView("activity"); void load({ action: "status" }); }}><ClockCounterClockwiseIcon />Activity</button>
      </div>
      {history && state.events.some(row => row.outcome === "unconfirmed") &&
        <p className="vault-help">Some actions have no confirmed result. Check the provider before repeating a request.</p>}
      {history ? <SettingsGroup>{!state.events.length ? <p className="vault-help">Credential changes and requests will appear here.</p> :
        state.events.map((event, i) => <div className="vault-row vault-event" key={i} data-outcome={event.outcome}>
          {event.outcome === "allowed" ? <CheckCircleIcon /> : event.outcome === "changed" ? <KeyIcon /> : <WarningCircleIcon />}
          <span><strong>{event.resource}</strong><small>{workers.find(bot => bot.id === event.actor)?.name ?? event.actor} · {event.action}</small></span>
          <small>{event.outcome === "allowed" ? "completed" : event.outcome}</small><time>{new Date(event.at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</time>
        </div>)}</SettingsGroup> : <>
        {projectView ? <div className="vault-project-intro">
          <div className="vault-row">
            <span className="vault-terminal"><TerminalWindowIcon size={23} weight="duotone" /></span>
            <span><strong>Project tools <small>Varlock preview</small></strong>
              <small>Give a command or local MCP tool access to one API route.</small></span>
            <Button size="sm" onClick={() => open({ kind: "project" })}><PlusIcon />Add tool</Button>
          </div>
          {!projectCount && <div className="vault-guide">
            <div><strong>Choose a folder</strong><small>Only chats here and the workers you select can request this tool.</small></div>
            <div><strong>Keep the key private</strong><small>The tool gets a placeholder. A temporary proxy inserts the key.</small></div>
            <div><strong>Approve each run</strong><small>Review the command, arguments and destination in chat.</small></div>
          </div>}
        </div> : examples}
        {sources.map(source => {
          const apps = state.apps.filter(app => app.vaultId === source.id);
          const managed = source.storage === "infisical";
          const expired = !!source.sessionExpiresAt && source.sessionExpiresAt <= Date.now();
          return <SettingsGroup key={source.id}>
            <div className="vault-row vault-source">
              {source.kind === "composio" ? <ConnectorMark id="composio" /> : source.project ? <TerminalWindowIcon size={20} /> : <PlugsIcon size={20} />}
              <span><strong>{source.name}</strong><small>{managed ? "Infisical" : source.project ? source.project.mcpTool ? "MCP" : "Command" : "Encrypted key"} · {source.kind === "composio" ?
                "Composio" : source.method + " " + source.endpoint}</small></span>
              {source.kind === "composio" && !expired && <Button variant="outline" size="sm" onClick={() => open({ kind: "connect", source })}><PlusIcon />Link app</Button>}
              {managed ? <Button variant="outline" size="sm" onClick={() => open({ kind: "rotate", source })}><ArrowClockwiseIcon />Renew</Button> :
                <Button variant="ghost-muted" size="icon-sm" aria-label={"Replace credential for " + source.name} onClick={() => open({ kind: "rotate", source })}><ArrowClockwiseIcon /></Button>}
              <Button variant="ghost-muted" size="icon-sm" aria-label={"Delete " + source.name} onClick={() => open({ kind: "remove", source })}><TrashIcon /></Button>
            </div>
            {source.project && <div className="vault-project-scope"><code>{source.project.directory}</code>
              <code>{source.project.command}{source.project.mcpTool && " · " + source.project.mcpTool}</code>
              <code>{source.project.variable} → {source.auth === "bearer" ? "Authorization" : "X-API-Key"}</code></div>}
            <VaultHealth source={source} expired={expired} check={() => open({ kind: "check", source })} />
            {apps.map(appRow)}
          </SettingsGroup>;
        })}
        {projectView ? <p className="vault-help">Use trusted tools that support HTTPS proxies. Commands run with your file permissions. Varlock can’t restrict direct network connections.</p> :
          <p className="vault-help">Connections start private. Choose who can ask for access, then review each request in chat. Locking cancels pending requests.</p>}
      </>}
    </>}
    {dialog?.kind === "project" && <SettingsDialog open close={close} title="Add project tool">
      {errorLine}<VaultProjectForm projects={projects} call={call} cancel={close} submit={async request => {
        const ok = await load(request);
        if (ok) close();
        return ok;
      }} />
    </SettingsDialog>}
    {dialog?.kind === "check" && <SettingsDialog open close={close} title={checkLabel(dialog.source)}
      footer={<><Button size="sm" variant="ghost-muted" onClick={close} disabled={pending}>Cancel</Button>
        <Button size="sm" disabled={pending} onClick={async () => {
          setPending(true);
          setError("");
          try {
            const reply = await call({ op: "agent-vault", request: { action: "check", id: dialog.source.id } });
            if (reply?.vault) { setState(reply.vault); open(); }
            else {
              await load({ action: "status" });
              setError(reply?.botAppError ?? "Could not complete the check.");
            }
          } finally { setPending(false); }
        }}>{pending ? "Checking…" : dialog.source.project ? dialog.source.project.mcpTool ? "Start and check" : "Run once" : "Verify"}</Button></>}>
      <CheckPreview source={dialog.source} />{errorLine}
    </SettingsDialog>}
    {dialog && (dialog.kind === "rotate" || dialog.kind === "api" || dialog.kind === "composio") &&
      <SettingsDialog open close={close} title={dialog.kind === "rotate" ? dialog.source.storage === "infisical" ? "Renew session" : "Replace credential" : dialog.kind === "api" ? "Add API service" : "Add Composio project"}>
        {errorLine}<VaultForm kind={dialog.kind === "rotate" ? dialog.source.kind : dialog.kind} source={dialog.kind === "rotate" ? dialog.source : undefined}
          submit={async request => { const ok = await load(request); if (ok) close(); return ok; }} cancel={close} />
      </SettingsDialog>}
    {dialog?.kind === "connect" && <ConnectorAppSetup app={{ id: "composio", name: "an app", route: "composio", group: "Composio", line: "Choose an app and sign in through Composio." }}
      vaultId={dialog.source.id} call={call} close={close} back={close} connected={async (_, id) => {
        if (await load({ action: "status" })) open(id ? { kind: "access", id } : undefined);
      }} />}
    {dialog?.kind === "remove" && <SettingsDialog open close={close} title={"Delete " + dialog.source.name + "?"}
      description="This deletes the credential, linked accounts and grants from Ryoni. Revoke upstream access separately at the provider."
      footer={<><Button size="sm" variant="ghost-muted" onClick={close}>Cancel</Button>
        <Button size="sm" variant="destructive-outline" onClick={async () => { if (await load({ action: "remove", id: dialog.source.id })) close(); }}>Delete credential</Button></>}>{errorLine}</SettingsDialog>}
    {selected && dialog?.kind === "revoke" && <SettingsDialog open close={close} title={"Revoke " + selected.name + "?"}
      description="This stops access in Ryoni and asks Composio to revoke the provider’s tokens. Other apps using this connection may lose access. You’ll need to sign in again to reconnect."
      footer={<><Button size="sm" variant="ghost-muted" disabled={pending} onClick={() => open({ kind: "access", id: selected.id })}>Back</Button>
        <Button size="sm" variant="destructive-outline" disabled={pending} onClick={() => void revoke(selected.id)}>{pending ? "Revoking…" : "Revoke connection"}</Button></>}>
      {errorLine || <div className="vault-row"><ConnectorMark id={selected.app} composio />
        <span><strong>{selected.name}</strong><small>{state.sources.find(item => item.id === selected.vaultId)?.name} · {selected.id.slice(0, 8)}</small></span></div>}
    </SettingsDialog>}
    {selected && dialog?.kind === "access" && <SettingsDialog open close={close} title={selected.name + " access"} description="Every request asks for approval, including requests from bots with Full Access."
      footer={<>{selected.route === "composio" && <Button size="sm" className="vault-revoke" variant="ghost-muted" disabled={pending}
        onClick={() => open({ kind: "revoke", id: selected.id })}>Revoke at provider…</Button>}
        <Button size="sm" variant="outline" disabled={pending} onClick={() => void change({ op: "bot-apps-enabled", connectionId: selected.id, enabled: !selected.enabled })}>
          {selected.enabled ? "Pause" : "Resume"}</Button>
        <Button size="sm" disabled={pending} onClick={close}>Done</Button></>}>
      {!selected.enabled && <p className="vault-help">Paused for all chats and bots. Saved assignments apply when you resume.</p>}
      {errorLine}<div className="vault-access">
        <label><span>{selected.projectPath ? <>Chats in this project<small>{selected.projectPath}</small></> : "All project chats"}{!!selected.chatIds?.length && <small>Replaces individual chat grants</small>}</span><Switch aria-label={selected.projectPath ? "Chats in this project" : "All project chats"} disabled={pending} checked={selected.projectAccess} onCheckedChange={enabled => void change({
          op: "bot-apps-access", connectionId: selected.id, target: { kind: "project" }, enabled })} /></label>
        {!selected.projectAccess && <VaultChatAccess directory={selected.projectPath} granted={selected.chatIds ?? []} call={call} pending={pending} change={(chatId, enabled) =>
          void change({ op: "bot-apps-access", connectionId: selected.id, target: { kind: "project", chatId }, enabled })} />}
        {workers.map(bot => <label key={bot.id}>{bot.name}<Switch aria-label={bot.name} disabled={pending} checked={selected.botIds.includes(bot.id)}
          onCheckedChange={enabled => void change({ op: "bot-apps-access", connectionId: selected.id, target: { kind: "bot", id: bot.id }, enabled })} /></label>)}
      </div>
    </SettingsDialog>}
  </div>;
}
