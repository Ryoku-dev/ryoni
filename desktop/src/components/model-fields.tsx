import { CpuIcon, EyeIcon, KeyIcon, ShieldCheckIcon, ShieldWarningIcon } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import type { EngineCall } from "../engine-api";
import { permissionLabels, providerName, ryoniAuto, ryoniDefault, type ModelSelection, type Permission } from "../model";
import type { OmpChatModel } from "../chat/chat-api";
import { Button } from "../ui/button";
import { harnessNames, isRyoniDefault, modelHarness } from "../harness/harness-api";
import { modelLabel } from "../harness/pool-api";
import { useHarnesses } from "../harness/use-harnesses";
import { HarnessMark } from "../ui/harness-mark";
import { ModelPicker } from "./chat/model-picker";
import "./bot-model-access.css";

export function useResolvedBotModel(call: EngineCall, value: ModelSelection, inherited?: ModelSelection, botId?: string, enabled = true) {
  const choice = value.provider === "auto" && inherited ? inherited : value;
  const { harness, provider, model } = choice;
  const key = JSON.stringify([botId, harness, provider, model]);
  const [result, setResult] = useState<{ key: string; model?: OmpChatModel }>();
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void call({ op: "bot-model-preview", selection: { harness, provider, model }, botId }).then(reply => {
      if (live) setResult({ key, model: reply?.botModel });
    });
    return () => { live = false; };
  }, [botId, call, enabled, harness, key, model, provider]);
  return { model: result?.key === key ? result.model : undefined, loading: result?.key !== key };
}

/** A bot with no shared default starts on Ryoni Auto, as new chats do. */
export const botStartModel = (inherited: ModelSelection) => !inherited.model || inherited.provider === "auto" ? ryoniAuto : undefined;

const autoTerms = "Auto tries free models first, then your paid providers.";

/** The Auto choice sits in the sentence that explains it, not in a row of buttons. */
export function AutoOffer({ auto, choose, setup }: {
  auto: boolean; choose: (value: ModelSelection) => void; setup?: { providers: () => void; models: () => void };
}) {
  const option = <Button size="sm" variant="outline" aria-label="Use Ryoni Auto" onClick={() => choose(ryoniAuto)}>
    <HarnessMark harness="ryoni" />Use Ryoni Auto
  </Button>;
  if (!setup) return auto ? <div className="bot-auto-choice"><small>{autoTerms}</small>{option}</div> : null;
  return <>
    <span role="status" className="bot-auto-choice">{auto ? <><small>{autoTerms}</small>{option}</> : "Choose a model before sending."}</span>
    <div>
      <Button size="sm" variant="ghost-muted" onClick={setup.models}>{auto ? "Other models" : "Choose model"}</Button>
      {!auto && <Button size="sm" variant="outline" aria-label="Add Ryoni provider" onClick={setup.providers}><KeyIcon /> Add provider</Button>}
    </div>
  </>;
}

/** When the inherited model is missing, let the owner explicitly pick an available route. */
export function OfferRyoniAuto({ call, choose, setup }: {
  call: EngineCall; choose: (value: ModelSelection) => void;
  setup?: { providers: () => void; models: () => void };
}) {
  const { harnesses } = useHarnesses(call);
  const ryoni = harnesses.find(row => row.id === "ryoni" && row.installed && row.enabled && !row.problem);
  return <AutoOffer auto={!!ryoni?.models.some(item => item.provider === "pool" && item.id === "auto")} choose={choose} setup={setup} />;
}

export function ModelFields({ value, inherited, change, call, credentials, inline = false, botId }: {
  value: ModelSelection; inherited?: ModelSelection; inline?: boolean; botId?: string;
  change: (patch: Partial<ModelSelection>) => void; call: EngineCall; credentials?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const resolved = useResolvedBotModel(call, value, inherited, botId);
  const automatic = value.provider === "auto" || (!inherited && isRyoniDefault(value.provider, value.model));
  const defaultName = inherited ? "Default for bots" : "Ryoni default";
  const source = automatic ? defaultName : value.model ? inherited ? "Set for this bot" : "Set in Ryoni" : "Provider default";
  const effort = value.thinkingLevel ?? (automatic ? inherited?.thinkingLevel : undefined);
  const selected = automatic && inherited ? inherited : value;
  const harness = resolved.model?.harness ?? modelHarness(selected);
  const displayProvider = resolved.model?.provider ?? selected.provider;
  const displayModel = resolved.model?.name || modelLabel(displayProvider, resolved.model?.id ?? selected.model);
  const picker = <ModelPicker call={call} placement="bottom" inline={inline} open={inline || open} setOpen={setOpen} triggerText="Change model"
          model={!automatic ? { harness: value.harness, provider: value.provider, id: value.model, name: modelLabel(value.provider, value.model) || "Provider default" } : undefined}
          onPick={async ({ harness, provider, id }) => { change({ harness, provider, model: id, thinkingLevel: undefined }); return true; }}
          modelEffort={{ value: value.thinkingLevel, change: async thinkingLevel => { change({ thinkingLevel }); return true; } }}
          defaultLabel={defaultName} defaultAction={`Use ${inherited ? "default for bots" : "the default"}`}
          useProviderDefault={(provider, harness) => change({ harness, provider, model: "", thinkingLevel: undefined })}
          useDefault={() => change(inherited ? { harness: undefined, provider: "auto", model: "", thinkingLevel: undefined }
            : { ...ryoniDefault, thinkingLevel: undefined })} />;
  return <section className="bot-model-settings" aria-label="Model configuration" data-inline={inline || undefined}>
    <div className="bot-model-card">
      <div className="bot-model-current">
        <span className="bot-model-mark">{displayModel ? <HarnessMark harness={harness} size={20} /> : <CpuIcon size={20} />}</span>
        <span className="bot-model-now">
          <small>Model</small>
          <strong>{displayModel || (resolved.loading ? "Checking available model…" : "Choose a model")}</strong>
          {displayProvider && displayProvider !== "auto" && <span>{[...new Set([harnessNames[harness ?? "omp"], providerName(displayProvider)])].join(" · ")}{displayProvider !== "pool" && resolved.model?.name && resolved.model.name !== resolved.model.id ? ` / ${resolved.model.id}` : ""}</span>}
        </span>
        {!inline && picker}
      </div>
      <dl className="bot-model-facts">
        <div><dt>Selection</dt><dd>{source}</dd></div>
        <div><dt>Reasoning effort</dt><dd>{effort ? effort.charAt(0).toUpperCase() + effort.slice(1) : "Model default"}</dd></div>
      </dl>
    </div>
    <div className="bot-model-context">
      {(automatic || inherited) && <p>{!automatic ? "New chats and runs for this bot use this model."
        : inherited ? "This bot follows the default in Settings › Other agents. Choose a model to give it its own."
          : "Bots use Ryoku Ember while your plan includes it, and Ryoni Auto otherwise. Choose a model to always use that one."}</p>}
      {credentials && <Button size="xs" variant="ghost-muted" onClick={credentials}><KeyIcon /> OMP accounts</Button>}
    </div>
    {inline && picker}
    {!resolved.loading && !resolved.model && <p className="bot-model-unavailable" role="status">{harness === "ryoni"
      ? "Choose an available model, or add a provider in Settings › Models."
      : "Choose an available model, or add an account for OMP."}</p>}
  </section>;
}

const modes = [
  { id: "read-only", icon: EyeIcon, detail: "Uses Ryoni’s read-only tools, such as storage summaries." },
  { id: "ask", icon: ShieldCheckIcon, detail: "Reads files and prompts before changes or shell commands in bot chats." },
  { id: "full", icon: ShieldWarningIcon, detail: "Use local files, shell commands and authorized connectors and manage schedules without asking each time." },
] as const;

const managerModes = [
  { id: "ask", icon: ShieldCheckIcon, detail: "Review changes to workers, teams, schedules and conversations before they happen." },
  { id: "full", icon: ShieldWarningIcon, detail: "Let Controller hire workers, change their models and access, manage teams, and coordinate chats and schedules without asking each time." },
] as const;

export function PermissionField({ permission, change, manager }: { permission: Permission; change: (permission: Permission) => void; manager?: boolean }) {
  return <fieldset className="bot-access-modes">
    <legend>{manager ? "Controller access" : "Worker access"}</legend>
    {(manager ? managerModes : modes).map(({ id, icon: Icon, detail }) => <label key={id} className="bot-access-mode" data-mode={id}>
      <input type="radio" name="bot-permission" value={id} checked={permission === id} onChange={() => change(id)} />
      <Icon size={18} className="bot-access-icon" /><span><strong>{permissionLabels[id]}</strong><small>{detail}</small></span>
    </label>)}
    <p className="bot-access-note">{manager
      ? "Applies to requests you send to Controller. Workers perform local tasks with their own permissions. Connector grants require approval."
      : "Applies to direct chats and assigned work. Scheduled runs, bot handoffs and connector deliveries use limited tools."}</p>
  </fieldset>;
}
