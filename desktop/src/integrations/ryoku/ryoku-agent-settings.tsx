import { ClipboardIcon } from "@phosphor-icons/react";
import { useCallback, useEffect, useState } from "react";
import type { EngineCall } from "../../engine-api";
import type { RyokuAgentInfo } from "./ryoku-agent-api";
import { ryokuChangeConsent, ryokuDesktopConsent } from "./ryoku-native-api";
import { Button } from "../../ui/button";
import { SettingsGroup } from "../../ui/settings-group";
import { Switch } from "../../ui/switch";
import { RyokuCommandCatalog } from "./ryoku-command-catalog";

export function RyokuAgentSettings({ call, enabled, change, openVision, check, onLive }: {
  call: EngineCall; enabled: boolean; change: (value: boolean) => void; openVision: () => void; check: () => void;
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
    <SettingsGroup>
      <div className="field settings-row" data-setting="computer-model">
        <span>Model for computer use<small>It is set in Oni Vision now, with the rest of computer use.</small></span>
        <Button type="button" size="sm" variant="secondary" onClick={openVision}>Open Oni Vision</Button>
      </div>
    </SettingsGroup>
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
