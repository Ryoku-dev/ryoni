import { ArrowsClockwiseIcon, CheckIcon, CopyIcon, DownloadSimpleIcon } from "@phosphor-icons/react";
import { Fragment, useEffect, useState } from "react";
import { ModelFields } from "../components/model-fields";
import type { EngineCall } from "../engine-api";
import type { ModelSelection } from "../model";
import { Button } from "../ui/button";
import { ChoiceSelect } from "../ui/choice-select";
import { HarnessMark } from "../ui/harness-mark";
import { SettingsGroup } from "../ui/settings-group";
import { SettingsSkeleton } from "../ui/skeleton";
import { Switch } from "../ui/switch";
import { connectionNames } from "./connection-names";
import { harnessNames, type HarnessId, type HarnessStatus } from "./harness-api";
import { builtInLabel, harnessGroups, installedLabel } from "./harness-labels";
import { useHarnesses } from "./use-harnesses";
import { AcpAgents } from "./acp-agents";
import { HarnessSetup, openSetupNext, setupHarnesses } from "./harness-setup";
import "./harness-settings.css";

const about: Record<HarnessId, string> = {
  ryoni: "Ryoni’s built-in agent uses the providers you connect in Models.",
  omp: "Oh My Pi uses its own sign-in and supports goals with a token budget.",
  claude: "Anthropic’s coding agent, with your Claude account.",
  codex: "OpenAI’s coding agent, with your ChatGPT account.",
  opencode: "Open source, works with any provider.",
  pi: "Small, open source, and works with any provider.",
  "little-coder": "Pi set up for small models that run on this computer.",
  acp: "Connect Gemini CLI, Goose, Kimi or other compatible agents.",
};

function Command({ children }: { children: string }) {
  const [copied, setCopied] = useState(false);
  return <span className="harness-command"><code>{children}</code>
    <Button size="icon-micro" variant="ghost-muted" aria-label={`Copy ${children}`} title="Copy command" onClick={() => {
      void navigator.clipboard.writeText(children).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1600); });
    }}>{copied ? <CheckIcon /> : <CopyIcon />}</Button></span>;
}

function facts(row: HarnessStatus) {
  if (!row.installed) return "Not installed";
  const models = row.models.length;
  const account = row.id === "ryoni" ? connectionNames(row.connections ?? [])
    : row.account ?? (row.signedIn && (row.id === "claude" || row.id === "codex") ? "Signed in" : undefined);
  return [row.version, account, models ? `${models} ${models === 1 ? "model" : "models"}` : undefined].filter(Boolean).join(" · ");
}

export function HarnessSettings({ call, shared, changeShared, openAccounts, openOmp, openProviders }: {
  call: EngineCall; shared: ModelSelection; changeShared: (patch: Partial<ModelSelection>) => void; openAccounts: () => void; openOmp: () => void; openProviders: () => void;
}) {
  const { harnesses, defaultHarness, request } = useHarnesses(call);
  const [busy, setBusy] = useState<HarnessId | "refresh" | "default">();
  const [error, setError] = useState("");
  const [setupOpen, setSetupOpen] = useState<HarnessId | undefined>(() => { const id = openSetupNext.id; openSetupNext.id = undefined; return id; });
  // Someone who just installed or signed in to one elsewhere comes here to see it.
  useEffect(() => { void request({ op: "harnesses", refresh: true }); }, [request]);
  async function run(what: NonNullable<typeof busy>, action: Parameters<typeof request>[0], failed: string) {
    setBusy(what);
    setError("");
    const ok = await request(action).catch(() => false);
    if (!ok) setError(failed);
    setBusy(undefined);
    return ok;
  }
  const usable = harnesses.filter(row => row.installed && row.enabled);
  const { builtIn, installed } = harnessGroups(harnesses);
  const renderRow = (row: HarnessStatus) => { const setup = setupHarnesses.includes(row.id) && row.installed && row.enabled; return <Fragment key={row.id}>
      <div className="harness-row field settings-row" data-off={!row.installed || !row.enabled || undefined}>
        <div>
          <span className="harness-mark"><HarnessMark harness={row.id} size={18} /></span>
          <strong>{harnessNames[row.id]}</strong>{row.id === "ryoni" && <span className="harness-built-in">{builtInLabel}</span>}<span className="harness-facts">{facts(row)}</span>
          <small>{about[row.id]}</small>
          {row.problem && row.enabled && <p role="status">{row.problem}</p>}
          {!setup && row.installed && row.enabled && !row.problem && row.signIn && row.signedIn === false && <p className="harness-next">To sign in, run <Command>{row.signIn}</Command></p>}
          {row.id === "little-coder" && row.installed && row.enabled && <p className="harness-next">Add your models in <code>~/.config/little-coder/models.json</code></p>}
        </div>
        <span className="harness-actions">
          {row.id === "ryoni" && <Button size="sm" variant="outline" onClick={openProviders}>Models</Button>}
          {setup && <Button size="sm" variant={row.signedIn === false && setupOpen !== row.id ? "outline" : "ghost-muted"} aria-expanded={setupOpen === row.id}
            onClick={() => setSetupOpen(open => open === row.id ? undefined : row.id)}>{row.signedIn === false ? "Sign in" : row.id === "opencode" ? "Accounts" : "Account"}</Button>}
          {row.id === "omp" && row.installed && row.enabled && <><Button size="sm" variant="ghost-muted" onClick={openAccounts}>Accounts</Button><Button size="sm" variant="ghost-muted" onClick={openOmp}>Settings</Button></>}
          {!row.installed && row.id !== "ryoni" ? <Button size="sm" variant="outline" disabled={!!busy} title={row.install}
              onClick={() => void run(row.id, { op: "harness-install", id: row.id }, `${harnessNames[row.id]} did not install.`)}>
              <DownloadSimpleIcon /> {busy === row.id ? "Installing…" : "Install"}</Button>
            : <Switch aria-label={`Use ${harnessNames[row.id]}`} checked={row.enabled} pending={busy === row.id ? "saving" : undefined} aria-disabled={!!busy}
              onCheckedChange={enabled => { if (!busy) void run(row.id, { op: "harness-enable", id: row.id, enabled }, `Could not change ${harnessNames[row.id]}.`); }} />}
        </span>
      </div>
      {setup && setupOpen === row.id && <HarnessSetup row={row} call={call} refresh={() => void request({ op: "harnesses" })} />}
      </Fragment>; };

  return <>
    <SettingsGroup>
      <div className="field settings-row" data-setting="new-chat-agent"><span>New chats use<small>You can switch agents without losing the conversation.</small></span>
        <ChoiceSelect aria-label="New chats use" value={defaultHarness} disabled={!harnesses.length || !!busy}
          onValueChange={id => void run("default", { op: "harness-default", id: id as HarnessId }, "Could not change what new chats use.")}>
          {usable.map(row => {
            const needsSetup = (row.id === "ryoni" || row.id === "acp") && !row.models.length;
            return <option key={row.id} value={row.id} disabled={needsSetup}
              data-detail={needsSetup ? row.id === "acp" ? "Add an agent first" : "Add a provider first" : row.id === "ryoni" ? "Built in" : undefined}>{harnessNames[row.id]}</option>;
          })}
        </ChoiceSelect></div>
    </SettingsGroup>
    <div className="harness-list-head"><h2>Ryoni</h2></div>
    {error && <p className="harness-error" role="alert">{error}</p>}
    <SettingsGroup className="harness-list" aria-label="Ryoni, built in">
      {!harnesses.length && !error && <SettingsSkeleton rows={1} />}
      {builtIn.map(renderRow)}
    </SettingsGroup>
    <div className="harness-list-head"><h2>{installedLabel}</h2>
      <Button size="icon-sm" variant="ghost-muted" aria-label="Check again" title="Check again" disabled={!!busy}
        onClick={() => void run("refresh", { op: "harnesses", refresh: true }, "Could not check which agents are available.")}><ArrowsClockwiseIcon className={busy === "refresh" ? "animate-spin motion-reduce:animate-none" : undefined} /></Button></div>
    <SettingsGroup className="harness-list" aria-label={installedLabel}>
      {!harnesses.length && !error && <SettingsSkeleton rows={3} />}
      {installed.map(renderRow)}
    </SettingsGroup>
    <AcpAgents call={call} changed={() => void request({ op: "harnesses" })} />
    <section className="settings-subsection" aria-labelledby="shared-model-heading">
      <div className="settings-section-heading" data-setting="default-bot-model"><h2 id="shared-model-heading">Default for bots</h2><p>Bots without a model of their own use this one.</p></div>
      <ModelFields call={call} value={shared} change={changeShared} />
    </section>
  </>;
}
