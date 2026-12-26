import { useEffect, useState } from "react";
import type { EngineCall } from "../../engine-api";
import { useHarnesses } from "../../harness/use-harnesses";
import { emberLine } from "../../lib/settings-pages";
import { Button } from "../../ui/button";
import { ChoiceSelect } from "../../ui/choice-select";
import { SettingsGroup } from "../../ui/settings-group";
import { Switch } from "../../ui/switch";
import { RyokuAgentSettings } from "./ryoku-agent-settings";
import { followsDesktop, ryokuChangeConsent, ryoportConsent, type RyokuPage, type RyokuPreferences } from "./ryoku-native-api";
import { useRyokuHost } from "./use-ryoku-native";

/** Settings › General, on a Ryoku desktop: whose colours Ryoni wears. */
export function RyokuColoursRow({ ryoku, change }: { ryoku?: RyokuPreferences; change: (patch: Partial<RyokuPreferences>) => void }) {
  const follow = followsDesktop(ryoku);
  return <label className="field settings-row" data-setting="ryoku-colors">
    <span>Colors<small>{follow ? "Your desktop’s accent, light or dark as your desktop is." : "Ryoni’s own, light or dark as you choose below."}</small></span>
    <ChoiceSelect aria-label="Colors" value={follow ? "ryoku" : "ryoni"} onValueChange={value => change({ native: value === "ryoku" })}>
      <option value="ryoku">Ryoku</option><option value="ryoni">Ryoni</option>
    </ChoiceSelect>
  </label>;
}

/** Settings › Ryoku. Only drawn on a Ryoku desktop. */
export function RyokuSettings({ call, ryoku, change, openModels, openVision }: {
  call: EngineCall;
  ryoku?: RyokuPreferences;
  change: (patch: Partial<RyokuPreferences>) => void;
  openModels: () => void;
  openVision: () => void;
}) {
  const host = useRyokuHost();
  const [launchError, setLaunchError] = useState<"ryoku" | "ryoport">();
  const [live, setLive] = useState<boolean>();
  const { harnesses, request } = useHarnesses(call, false);
  useEffect(() => { void request({ op: "harnesses" }).catch(() => false); }, [request]);
  const ryoni = harnesses.find(row => row.id === "ryoni");
  const emberRow = emberLine(!ryoni ? "unknown" : ryoni.connections?.includes("ember") ? "on" : "off");
  const openSettings = (page: RyokuPage) => {
    void window.ryoni?.engine({ op: "ryoku-settings", page }).then(() => setLaunchError(undefined), () => setLaunchError("ryoku"));
  };
  const launchFailed = <p className="field settings-row" role="alert">The desktop action could not open.</p>;

  return <>
    <SettingsGroup aria-label="Ryoku status">
      <div className="field settings-row"><span>Ryoku Ember<small>{emberRow.about}</small></span>
        <Button size="sm" variant="secondary" onClick={openModels}>{emberRow.action}</Button></div>
      {window.ryoni && <div className="field settings-row"><span>Ryoku Settings{live === false && <small>Open a Ryoku desktop session to use these.</small>}</span>
        <div className="row-actions">
          <Button type="button" size="sm" variant="secondary" disabled={live === false} onClick={() => openSettings("style")}>Open Style</Button>
          <Button type="button" size="sm" variant="secondary" disabled={live === false} onClick={() => openSettings("displays")}>Open Displays</Button>
        </div></div>}
      {launchError === "ryoku" && launchFailed}
    </SettingsGroup>
    <RyokuAgentSettings call={call} enabled={ryoku?.agentDesktop === true} change={agentDesktop => change({ agentDesktop })}
      openVision={openVision} check={() => openSettings("system-check")} onLive={setLive} />
    {/* Nothing can be done here without Ryoport on the machine, so the whole card waits for it. */}
    {host.status?.ryoport && <SettingsGroup>
      <div className="field settings-row" data-setting="ryoport"><label htmlFor="ryoport-integration">Ryoport integration<small>{`Ryoport ${host.status?.ryoport} · ${ryoportConsent} The Ryoport panel manages them. ${ryokuChangeConsent}`}</small></label>
        <Switch id="ryoport-integration" checked={ryoku?.machines === true} onCheckedChange={machines => change({ machines })} /></div>
      {host.machines && <div className="field settings-row ryoku-source-row"><span>ISO source checkout<small title={ryoku?.isoSource}>{ryoku?.isoSource ?? "Use the current Ryoku checkout when available."}</small></span>
        <div className="row-actions">
          {ryoku?.isoSource && <Button type="button" size="sm" variant="ghost-muted" onClick={() => change({ isoSource: undefined })}>Use default</Button>}
          <Button type="button" size="sm" variant="secondary" onClick={() => {
            void window.ryoni?.selectOmpDirectory("ryoku-source").then(path => { if (path) change({ isoSource: path }); }, () => setLaunchError("ryoport"));
          }}>Choose folder</Button>
        </div></div>}
      {host.machines && <div className="field settings-row"><span>Ryoport<small>Manage machines, server connections and containers.</small></span>
        <Button type="button" size="sm" variant="secondary" onClick={() => {
          void window.ryoni?.engine({ op: "ryoport-open" }).then(() => setLaunchError(undefined), () => setLaunchError("ryoport"));
        }}>Open Ryoport</Button></div>}
      {launchError === "ryoport" && launchFailed}
    </SettingsGroup>}
  </>;
}
