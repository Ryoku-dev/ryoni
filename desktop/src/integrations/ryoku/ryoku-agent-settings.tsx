import { ClipboardIcon } from "@phosphor-icons/react";
import { useCallback, useEffect, useState } from "react";
import type { EngineCall, EngineResponse } from "../../engine-api";
import { modelLabel } from "../../harness/pool-api";
import type { RyokuAgentInfo } from "./ryoku-agent-api";
import { ryokuChangeConsent, ryokuDesktopConsent } from "./ryoku-native-api";
import { Button } from "../../ui/button";
import { SettingsGroup } from "../../ui/settings-group";
import { Switch } from "../../ui/switch";
import { ModelPicker } from "../../components/chat/model-picker";
import { RyokuCommandCatalog } from "./ryoku-command-catalog";

type ComputerSettings = NonNullable<EngineResponse["computerSettings"]>;
const modelText = (m: { provider: string; id: string }) => m.provider === "ember" ? "Ryoku Ember, included with your plan" : modelLabel(m.provider, m.id);

// Desktop tasks and spoken requests share one model preference.
function ComputerModel({ call, models }: { call: EngineCall; models: () => void }) {
  const [settings, setSettings] = useState<ComputerSettings>();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => { void call({ op: "computer-settings" }).then(r => setSettings(r?.computerSettings)); }, [call]);
  async function save(model: string) {
    setSaving(true);
    try { setSettings((await call({ op: "computer-settings-set", model }))?.computerSettings); return true; }
    catch { return false; }
    finally { setSaving(false); }
  }
  const [provider, id] = settings?.model ? settings.model.split(/\/(.*)/s) : [];
  const chosen = provider && id ? { harness: "ryoni" as const, provider, id } : undefined;
  const automatic = !settings ? "" : settings.automatic ? `Automatic: ${modelText(settings.automatic)}` : "Connect a provider in Models or use your Ryoku Ember account.";
  return <SettingsGroup>
    <div className="field settings-row" data-setting="computer-model">
      <span>Model for computer use
        <small>{chosen ? modelText(chosen) : automatic}</small>
      </span>
      {/* Nothing to pick from: send the owner to the page that has the keys instead of a dead select. */}
      {settings && !settings.model && !settings.automatic
        ? <Button size="sm" variant="secondary" onClick={models}>Models and providers</Button>
        : <ModelPicker call={call} settingsMenu={{ initial: "ryoni", choices: ["ryoni"] }} model={chosen} modelLocked={saving || !settings}
          open={open} setOpen={setOpen} triggerText={chosen ? "Change model" : "Choose model"}
          useDefault={chosen ? () => void save("") : undefined} defaultAction="Use automatic"
          onPick={async row => row.harness === "ryoni" && await save(`${row.provider}/${row.id}`)} />}
    </div>
  </SettingsGroup>;
}

export function RyokuAgentSettings({ call, enabled, change, models, check, onLive }: {
  call: EngineCall; enabled: boolean; change: (value: boolean) => void; models: () => void; check: () => void;
  /** Tells the page whether a Ryoku desktop session answered, so its own buttons can say when they cannot work. */
  onLive?: (live: boolean | undefined) => void;
}) {
  const [info, setInfo] = useState<RyokuAgentInfo>();
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState("");
  const refresh = useCallback(async () => {
    setLoading(true);
    try { setInfo((await call({ op: "ryoku-agent-info" }))?.ryokuAgentInfo); }
    catch { setInfo(undefined); }
    finally { setLoading(false); }
  }, [call]);
  useEffect(() => { void refresh(); }, [refresh]);

  function copy(label: string, value: string) {
    void window.ryoni?.copyText(value).then(ok => setCopied(ok ? label : ""), () => setCopied(""));
  }

  const available = info?.manifest.live === true;
  useEffect(() => onLive?.(loading ? undefined : available), [onLive, loading, available]);
  const unavailable = loading ? "Checking desktop control…" : "Desktop control is unavailable on this machine.";
  return <>
    <SettingsGroup>
      <div className="field settings-row" data-setting="ryoku-desktop-control">
        <label htmlFor="ryoku-agent-desktop">Agent desktop control
          <small>{available ? `${ryokuDesktopConsent} ${ryokuChangeConsent}` : unavailable}</small>
        </label>
        <Switch id="ryoku-agent-desktop" checked={enabled && available} disabled={!available} onCheckedChange={change} />
      </div>
    </SettingsGroup>
    <ComputerModel call={call} models={models} />
    <RyokuCommandCatalog call={call} manifest={info?.manifest} loading={loading} refresh={refresh} check={check} />
    {info?.prompt && <SettingsGroup>
      <div className="field settings-row">
        <span>Command guide<small>Share the Ryoku command guide with another agent.</small></span>
        <div className="ryoku-agent-exports">
            <Button size="sm" variant="secondary" type="button" onClick={() => copy("prompt", info.prompt)}>
              <ClipboardIcon />{copied === "prompt" ? "Copied" : "Copy prompt"}
            </Button>
            <Button size="sm" variant="ghost-muted" type="button" onClick={() => copy("skill", "ryoku agent skill")}>
              {copied === "skill" ? "Copied" : "Skill command"}
            </Button>
            <Button size="sm" variant="ghost-muted" type="button" onClick={() => copy("hook", "ryoku agent hook")}>
              {copied === "hook" ? "Copied" : "Hook command"}
            </Button>
        </div>
      </div>
    </SettingsGroup>}
  </>;
}
