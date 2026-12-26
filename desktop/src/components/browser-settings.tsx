import { ArrowsClockwiseIcon, BrowserIcon, CpuIcon, MagnifyingGlassIcon } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import type { EngineCall } from "../engine-api";
import type { OmpSettingsCatalog, OmpSettingsRequest } from "../harness/omp/settings-api";
import { browserViewports, type VisualBrowserPreferences } from "../visual-browser-api";
import { Button } from "../ui/button";
import { ChoiceSelect } from "../ui/choice-select";
import { SettingsGroup } from "../ui/settings-group";
import { SettingsSkeleton } from "../ui/skeleton";
import { Switch } from "../ui/switch";
import { NativeInput, NativeOption, SearchSettings, SupportingModelSettings } from "./browser-native-settings";
import "./browser-settings.css";

const sections = { visual: { name: "Browser and desktop", icon: BrowserIcon }, search: { name: "Search and fetch", icon: MagnifyingGlassIcon },
  models: { name: "Supporting models", icon: CpuIcon } };
export type BrowserView = keyof typeof sections;

export function BrowserSettings({ call, value, change, ryoku, vision, view: section, onView: setSection }: {
  ryoku?: () => void;
  vision: () => void;
  call: EngineCall; value: VisualBrowserPreferences; change: (patch: Partial<VisualBrowserPreferences>) => void;
  /** AppSettings owns the sub-view, so a row search can bring the row back on screen. */
  view: BrowserView; onView: (view: BrowserView) => void;
}) {
  const [agentBrowser, setAgentBrowser] = useState<string>();
  // Which engine reads a page for an agent. It changes only when Obscura is installed or removed.
  useEffect(() => {
    let active = true;
    void call({ op: "agent-browser" }).then(reply => {
      if (!active) return;
      if (!reply?.agentBrowser) { setAgentBrowser("Could not read which browser agents use."); return; }
      const version = reply.agentBrowser.obscura;
      setAgentBrowser(version ? `Obscura ${version}. Agents browse in the chat.` : "Chromium in the panel");
    }).catch(() => { if (active) setAgentBrowser("Could not read which browser agents use."); });
    return () => { active = false; };
  }, [call]);
  const [native, setNative] = useState<OmpSettingsCatalog>();
  const [pending, setPending] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void call({ op: "omp-settings" }).then(reply => {
      if (!active) return;
      if (reply?.ompSettings) setNative(reply.ompSettings);
      else setError("Could not read the active OMP profile.");
    }).catch(() => { if (active) setError("Could not read the active OMP profile."); });
    return () => { active = false; };
  }, [call]);

  const needsCatalog = section !== "visual" && !native?.specialized;
  const localDownloading = native?.specialized?.local?.some(model => model.state === "downloading");
  useEffect(() => {
    if (!needsCatalog && !localDownloading) return;
    let active = true;
    const timer = window.setTimeout(() => {
      if (needsCatalog) setLoading(true);
      void call({ op: "omp-specialized-settings", progressOnly: !needsCatalog }).then(reply => {
        if (!active) return;
        const result = reply?.ompSettings;
        if (result) setNative(current => !needsCatalog && current ? { ...current, specialized: result.specialized } : result);
        else setError("Could not read OMP’s provider and model catalog.");
      }).catch(() => { if (active) setError("Could not read OMP’s provider and model catalog."); })
        .finally(() => { if (active) setLoading(false); });
    }, needsCatalog ? 0 : 650);
    return () => { active = false; window.clearTimeout(timer); };
  }, [call, needsCatalog, localDownloading, native?.specialized]);

  async function save(request: OmpSettingsRequest) {
    if (pending) return false;
    setPending(true);
    setError("");
    try {
      const result = (await call(request))?.ompSettings;
      if (!result) throw new Error();
      setNative(current => ({ ...result, specialized: result.specialized ?? current?.specialized }));
      return true;
    } catch {
      setError(request.op === "omp-specialized-settings" ? "Could not refresh OMP’s catalog." : "OMP could not save this change.");
      return false;
    } finally { setPending(false); }
  }

  const option = (key: string) => native?.settings.find(setting => setting.key === key && setting.editable);
  const headless = option("browser.enabled"), computer = option("computer.enabled"), takeover = option("computer.takeover");
  const profile = (key: string) => native?.settings.find(setting => setting.key === key);
  return <div className="browser-preferences">
    <div className="browser-settings-nav" aria-label="Browser settings sections">
      {(Object.entries(sections) as [keyof typeof sections, typeof sections[keyof typeof sections]][]).map(([id, item]) =>
        <Button key={id} variant={section === id ? "secondary" : "ghost-muted"} size="compact" aria-pressed={section === id} onClick={() => setSection(id)}>
          <item.icon />{item.name}</Button>)}
      {section !== "visual" && <Button variant="ghost-muted" size="icon-xs" className="browser-settings-refresh" aria-label="Refresh native catalog"
        title="Refresh native catalog" disabled={pending || loading} onClick={() => void save({ op: "omp-specialized-settings", refresh: true })}><ArrowsClockwiseIcon /></Button>}
    </div>
    {error && (native || section !== "visual") && <p className="browser-settings-note" role="alert">{error}</p>}
    {section !== "visual" ? <>
      {!native && !error && <SettingsSkeleton />}
      {native?.specialized && !native.specialized.models && <p className="browser-settings-note" role="status">OMP’s model catalog is unavailable. Refresh to retry.</p>}
      {native && (section === "search" ? <SearchSettings call={call} catalog={native} disabled={pending} save={save} /> :
        <SupportingModelSettings call={call} catalog={native} disabled={pending} save={save} />)}
    </> : <>
    <h3 className="browser-settings-heading">Chat browser</h3>
    <SettingsGroup title="Visual browser">
      <div className="field settings-row" data-setting="agent-browser"><span>Agent browser<small>{agentBrowser ?? "Checking which browser agents use…"}</small></span></div>
      <div className="field settings-row" data-setting="browser-access"><label htmlFor="visual-agent">Agent access<small>Let an agent browse in its own chat. Use Take control to step in, then return control when you’re ready.</small></label>
        <Switch id="visual-agent" checked={value.agent} onCheckedChange={agent => change({ agent })} /></div>
      <div className="field settings-row" data-setting="browser-panel"><label htmlFor="visual-open">Open panel on use<small>Show browser and desktop activity when an agent starts.</small></label>
        <Switch id="visual-open" checked={value.openPanel} onCheckedChange={openPanel => change({ openPanel })} /></div>
      <label className="field settings-row" data-setting="browser-viewport"><span>Default viewport<small>Applies to new browser sessions.</small></span>
        <ChoiceSelect aria-label="Default viewport" value={value.viewport} onValueChange={selectedValue => change({ viewport: selectedValue as VisualBrowserPreferences["viewport"] })}>
          {Object.entries(browserViewports).map(([id, viewport]) => <option key={id} value={id}>{id === "fit" ? viewport.label : viewport.label + " · " + viewport.width + " × " + viewport.height}</option>)}
        </ChoiceSelect></label>
      <label className="field settings-row" data-setting="web-appearance"><span>Web appearance<small>Sets the color preference for pages in new sessions.</small></span>
        <ChoiceSelect aria-label="Web appearance" value={value.appearance} onValueChange={selectedValue => change({ appearance: selectedValue as VisualBrowserPreferences["appearance"] })}>
          <option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option>
        </ChoiceSelect></label>
    </SettingsGroup>
    <h3 className="browser-settings-heading">Computer use</h3>
    <p className="browser-settings-note">In a chat’s side panel, open Desktop to show a window or display. Add a screenshot to share just one frame.</p>
    <SettingsGroup>
      <div className="field settings-row"><span>Oni Vision<small>Turn computer use on, choose its model and set what Oni may see and press.</small></span>
        <Button variant="outline" size="sm" onClick={vision}>Open Oni Vision</Button></div>
      {ryoku && <div className="field settings-row"><span>Agent desktop control<small>Manage which commands agents in a chat can run on the Desktop page.</small></span>
        <Button variant="outline" size="sm" onClick={ryoku}>Open Desktop page</Button></div>}
    </SettingsGroup>
    <h3 className="browser-settings-heading">OMP tools</h3>
    <SettingsGroup title="Native tools">
      {!native && (error ? <p className="field settings-row" role="status">OMP tools are unavailable. The chat browser and local preview still work.</p> : <SettingsSkeleton />)}
      {headless && <div className="field settings-row"><label htmlFor="omp-headless">Browser tool<small>Allow OMP to open web pages outside Ryoni’s live viewer.</small></label>
        <Switch id="omp-headless" checked={headless.value === true} disabled={pending} onCheckedChange={next => void save({ op: "omp-setting-set", key: headless.key, value: next })} /></div>}
      <NativeOption setting={option("browser.headless")} label="Launch headless" disabled={pending} save={save} />
      <NativeInput setting={profile("browser.cdpUrl")} label="Remote browser endpoint" detail="Attach OMP to a Chrome DevTools endpoint." placeholder="http://127.0.0.1:9222"
        secret disabled={pending} save={save} />
      <NativeOption setting={option("browser.relay")} label="Use browser relay" detail="Connect to Chrome tabs through OMP’s browser extension." disabled={pending} save={save} />
      {option("browser.relay")?.value === true && <NativeInput setting={profile("browser.relayUrl")} label="Relay endpoint" detail="Optional override for a remote or forwarded relay."
        secret disabled={pending} save={save} />}
      {computer && <div className="field settings-row"><label htmlFor="omp-computer">Desktop tools<small>Let OMP inspect and interact with local applications.</small></label>
        <Switch id="omp-computer" checked={computer.value === true} disabled={pending} onCheckedChange={next => void save({ op: "omp-setting-set", key: computer.key, value: next })} /></div>}
      {computer && <div className="field settings-row"><label htmlFor="omp-computer-bots">Desktop tools for bots<small>Available in direct bot chats with Ask or Full access.</small></label>
        <Switch id="omp-computer-bots" checked={value.desktopForBots} disabled={computer.value !== true} onCheckedChange={desktopForBots => change({ desktopForBots })} /></div>}
      {takeover && <label className="field settings-row"><span>Desktop focus<small>Choose when OMP can take foreground input.</small></span>
        <ChoiceSelect aria-label="Desktop focus" disabled={pending} value={String(takeover.value ?? "")} onValueChange={selectedValue => void save({ op: "omp-setting-set", key: takeover.key, value: selectedValue })}>
          {takeover.options?.map(option => <option key={option} value={option}>{({ fallback: "When background input fails", refuse: "Keep focus on my app",
            foreground: "Only in the focused app", always: "Always allow" } as Record<string, string>)[option] ?? option}</option>)}
        </ChoiceSelect></label>}
    </SettingsGroup>
    </>}
  </div>;
}
