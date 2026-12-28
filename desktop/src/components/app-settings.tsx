import { About, OmpRuntime } from "./release-settings";
import { ChatSettings } from "./chat-settings";
import { PlayIcon } from "@phosphor-icons/react";
import { lazy, Suspense, useState } from "react";
import type { EngineCall } from "../engine-api";
import { HarnessSettings } from "../harness/harness-settings";
import { MemorySettings } from "./memory-settings";
import { ProviderConnections } from "./provider-connections";
import { VoiceSettings } from "./voice-settings";
import { OniHelperSettings } from "./oni-helper-settings";
import { VisionSettingsPage, visionViewOf, type VisionView } from "../vision/settings";
import { EnvironmentSettings } from "./environment-settings";
import { BackgroundSettings } from "./background-settings";
import type { Workspace } from "../model";
import { defaultAutoSettleDays } from "../chat/thread-state";
import { SettingsGroup } from "../ui/settings-group";
import { SettingsSkeleton } from "../ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui/tabs";
import { SettingsPage } from "./settings-page";
import { useHarnesses } from "../harness/use-harnesses";
import { hidesColorMode, settingsPages } from "../lib/settings-pages";
import { BrowserSettings, type BrowserView } from "./browser-settings";
import { defaultVisualBrowser } from "../visual-browser-api";
import type { LocalView } from "./local-models";
import { AgentVault } from "./agent-vault";
import { WorkspaceConnectors } from "./workspace-connectors";
import { followsDesktop, patchRyokuPreferences, type RyokuPreferences } from "../integrations/ryoku/ryoku-native-api";
import { useRyokuHost } from "../integrations/ryoku/use-ryoku-native";
import { alertMode, setAlertMode, type AlertMode } from "../use-notifications";
import { playBoth } from "../lib/alert-sounds";
import { ChoiceSelect } from "../ui/choice-select";
import { Button } from "../ui/button";
import { RyokuColoursRow, RyokuSettings } from "../integrations/ryoku/ryoku-settings";
import { RecentlyDeleted } from "./recently-deleted";

const OmpSettingsPanel = lazy(() => import("../harness/omp/settings-page").then(module => ({ default: module.OmpSettingsPanel })));
const OmpSkillsPanel = lazy(() => import("../harness/omp/library").then(module => ({ default: module.OmpSkillsPanel })));
const OmpMemoryPanel = lazy(() => import("../harness/omp/library").then(module => ({ default: module.OmpMemoryPanel })));
const UsageSettings = lazy(() => import("./usage-settings").then(module => ({ default: module.UsageSettings })));
const ModelPool = lazy(() => import("./model-pool").then(module => ({ default: module.ModelPool })));
const LocalModels = lazy(() => import("./local-models").then(module => ({ default: module.LocalModels })));
const ProwlSettings = lazy(() => import("./prowl-settings").then(module => ({ default: module.ProwlSettings })));

const renamed: Record<string, string> = {
  pool: "models", providers: "models", harnesses: "agents", browser: "browser-computer", vault: "secrets",
  prowl: "code-search", environments: "remote-machines", credentials: "omp", "omp-memory": "omp",
};
const ompTabs: Partial<Record<string, string>> = { credentials: "accounts", omp: "settings", "omp-memory": "memory" };

const localViewOf = (row: string): LocalView => row === "local-models" ? "models" : row === "local-find" ? "find" : "engine";

type AppPreferences = Pick<Workspace, "theme" | "preferences" | "ryokuDefaults" | "ryokuInvite">;

export function AppSettings({ welcome, workspace, close, change, call, project, credentialsChanged, initialSection, openBotNotes }: {
  workspace: AppPreferences & Pick<Workspace, "bots" | "ompProjects" | "hiddenOmpProjects">;
  welcome: () => void;
  close: () => void;
  call: EngineCall;
  project?: string;
  initialSection?: string;
  openBotNotes?: (bot: Workspace["bots"][number]) => void;
  credentialsChanged: () => void;
  change: (update: (value: AppPreferences) => AppPreferences) => void;
}) {
  const [wanted, wantedRow] = (initialSection ?? "").split("#");
  const [picked, selectSection] = useState(initialSection && (renamed[wanted] ?? wanted));
  const [ompTab, setOmpTab] = useState((wanted && ompTabs[wanted]) || "accounts");
  const [browserView, setBrowserView] = useState<BrowserView>("visual");
  const [localView, setLocalView] = useState<LocalView | undefined>(wanted === "local-models" && wantedRow ? localViewOf(wantedRow) : undefined);
  const [visionView, setVisionView] = useState<VisionView>(wanted === "vision" && wantedRow ? visionViewOf(wantedRow) : "general");
  /** A link from inside the app or an old deep link names the OMP page it wants. */
  function setSection(id: string) {
    const tab = ompTabs[id];
    if (tab) setOmpTab(tab);
    selectSection(renamed[id] ?? id);
  }
  /** The sidebar and the search pass the page the owner chose, so it keeps its state. */
  function choose(id: string, row?: string) {
    // Every row the search offers here sits in the Browser page's first sub-view.
    if (row && id === "browser-computer") setBrowserView("visual");
    if (row && id === "local-models") setLocalView(localViewOf(row));
    if (row && id === "vision") setVisionView(visionViewOf(row));
    selectSection(renamed[id] ?? id);
  }
  const notify = workspace.preferences.chatAlerts ?? alertMode();
  const host = useRyokuHost();
  const { harnesses } = useHarnesses(call);
  const ompRow = harnesses.find(row => row.id === "omp");
  const omp = ompRow ? ompRow.installed && ompRow.enabled : undefined;
  const section = picked === "ryoku" && !host.status?.shell || picked === "omp" && omp === false ? "general" : picked ?? "general";
  const ryoku = workspace.preferences.ryoku;
  const follow = followsDesktop(ryoku);
  const setRyoku = (patch: Partial<RyokuPreferences>) => change(value => patchRyokuPreferences(value, patch));
  const machine = { follow, shell: !!host.status?.shell, desktop: !!host.status?.colours, ryoport: host.status?.ryoport, omp };
  const destinations = settingsPages(machine);
  const { theme, preferences: { sharedModel, ompAutoSettleDays, systemTheme } } = workspace;

  return (
    <SettingsPage title="Settings" sections={destinations} selected={section} change={choose} close={close}
      initialRow={wantedRow && picked ? { id: picked, row: wantedRow } : undefined}>
      <TabsContent value="about" className="settings-fields"><About welcome={welcome} preferRtk={workspace.preferences.preferRtk !== false}
        setRtk={preferRtk => change(value => ({ ...value, preferences: { ...value.preferences, preferRtk } }))} /></TabsContent>
      <TabsContent value="general" className="settings-fields">
        <h2 className="settings-subtitle">Appearance</h2>
        <SettingsGroup>
          {host.status?.shell && <RyokuColoursRow ryoku={ryoku} change={setRyoku} />}
          {!hidesColorMode(machine) && <label className="field settings-row" data-setting="color-mode">
            <span>Color mode<small>Applies to this device.</small></span>
            <ChoiceSelect aria-label="Color mode" value={systemTheme ? "system" : theme} onValueChange={picked => change(value => ({ ...value,
              theme: picked === "system" ? value.theme : picked === "light" ? "light" : "dark",
              preferences: { ...value.preferences, systemTheme: picked === "system" },
            }))}>
              <option value="system">System</option><option value="dark">Dark</option><option value="light">Light</option>
            </ChoiceSelect>
          </label>}
        </SettingsGroup>
        <h2 className="settings-subtitle">Notifications</h2>
        <SettingsGroup title="Notifications">
          <div className="field settings-row" data-setting="chat-alerts"><span>When a chat finishes or needs you<small>Receive alerts while you’re in another chat or app.</small></span>
            <span className="settings-alerts">
              <Button type="button" size="sm" variant="ghost-muted" aria-label="Play both sounds" onClick={playBoth}><PlayIcon weight="fill" /> Play</Button>
              <ChoiceSelect aria-label="When a chat finishes or needs you" value={notify} onValueChange={value => {
                const chatAlerts = value as AlertMode;
                setAlertMode(chatAlerts);
                change(state => ({ ...state, preferences: { ...state.preferences, chatAlerts } }));
              }}>
                <option value="off">Off</option><option value="notifications">Notifications</option><option value="sound">Sound</option><option value="both">Both</option>
              </ChoiceSelect>
            </span></div>
        </SettingsGroup>
        <h2 className="settings-subtitle">Privacy and access</h2>
        <SettingsGroup>
          <div className="field settings-row" data-setting="privacy-keys"><span>Your model keys<small>Saved only on this computer, never in the cloud.</small></span></div>
          <div className="field settings-row" data-setting="keys-folder"><span>Keys folder<small>Ryoni keeps them as plain files in one folder on this computer.</small>
            <details className="settings-fold"><summary>Details</summary>
              <p>~/.local/state/ryoku/ryoni-engine/harness/ryoni (under XDG_STATE_HOME when you set it), or your RYONI_ENGINE_HOME. Files 600; a folder Ryoni makes is 700. Plain files, not an OS keyring.</p></details></span></div>
          <div className="field settings-row" data-setting="privacy-access"><span>What an agent may do<small>Read-only cannot change files. Ask shows you each change to approve first. Full access works without asking.</small></span></div>
          <div className="field settings-row"><span>Always asks first<small>Desktop and screen changes, a password you type, and anything a connector or the vault touches.</small></span></div>
          <div className="field settings-row" data-setting="last-press"><span>The last press<small>You type passwords and card numbers. Who presses Send, Pay or Delete in a desktop task is yours to set in Oni Vision.</small></span>
            <Button type="button" size="sm" variant="secondary" onClick={() => { setVisionView("safety"); setSection("vision"); }}>Open Oni Vision</Button></div>
          <div className="field settings-row" data-setting="privacy-network"><span>What leaves this computer<small>Ryoni sends your chat, and what the agent read, to the model providers it answers with. Web searches and update checks go out too; voice and connectors only once you turn them on.</small>
            <details className="settings-fold"><summary>Details</summary>
              <p>The chat and what the agent read, to the model providers it uses (Ryoni Free and Auto may try several). Searches to DuckDuckGo, then Exa. Update checks to GitHub and the OMP build server. Voice and connectors, once you turn them on, to their own services.</p></details></span></div>
          <div className="field settings-row"><span>What stays here<small>Pages are fetched from this computer by Ryoni itself. Ryoni sends no usage or crash reports.</small></span></div>
        </SettingsGroup>
        <h2 className="settings-subtitle">Background service</h2>
        <BackgroundSettings />
        <h2 className="settings-subtitle">Schedules</h2>
        <SettingsGroup title="Schedules">
          <div className="field settings-row" data-setting="time-zone"><span>Time zone<small>Routines follow this computer’s clock: {Intl.DateTimeFormat().resolvedOptions().timeZone.replaceAll("_", " ")}.</small></span></div>
        </SettingsGroup>
      </TabsContent>
      <TabsContent value="chat" className="settings-fields">
        <ChatSettings reading={workspace.preferences.reading} change={patch => change(value => ({
          ...value, preferences: { ...value.preferences, reading: { ...value.preferences.reading, ...patch } },
        }))} />
        <h2 className="settings-subtitle">Chat history</h2>
        <SettingsGroup title="Chats">
          <label className="field settings-row" data-setting="settle-chats">
            <span>Settle inactive chats<small>Moves idle chats to Settled.</small></span>
            <ChoiceSelect aria-label="Settle inactive chats" value={ompAutoSettleDays === null ? "off" : ompAutoSettleDays ?? defaultAutoSettleDays}
              onValueChange={selectedValue => {
                const days = selectedValue === "off" ? null : Number(selectedValue);
                change(value => ({ ...value, preferences: { ...value.preferences, ompAutoSettleDays: days } }));
              }}>
              <option value="off">Off</option>
              {[1, 3, 7, 14, 30, 90].map(days => <option key={days} value={days}>{days} {days === 1 ? "day" : "days"}</option>)}
            </ChoiceSelect>
          </label>
          <RecentlyDeleted call={call} hiddenProjects={workspace.hiddenOmpProjects} />
        </SettingsGroup>
      </TabsContent>
      <TabsContent value="oni-helper" className="settings-fields"><OniHelperSettings call={call} navigate={setSection} /></TabsContent>
      <TabsContent value="vision" className="settings-fields"><VisionSettingsPage call={call} navigate={setSection} view={visionView} onView={setVisionView} /></TabsContent>
      <TabsContent value="remote-machines" className="settings-fields"><EnvironmentSettings /></TabsContent>
      <TabsContent value="voice" className="settings-fields"><VoiceSettings project={project} projects={workspace.ompProjects} /></TabsContent>
      {host.status?.shell && <TabsContent value="ryoku" className="settings-fields">
        <RyokuSettings call={call} ryoku={ryoku} change={setRyoku} openModels={() => setSection("models")} openVision={() => setSection("vision")} />
      </TabsContent>}
      <TabsContent value="secrets" className="settings-fields"><AgentVault call={call} bots={workspace.bots}
        projects={[...new Set([...(project ? [project] : []), ...(workspace.ompProjects ?? [])])]} /></TabsContent>
      <TabsContent value="connectors" className="settings-fields"><WorkspaceConnectors openVault={() => setSection("vault")} call={call} bots={workspace.bots} /></TabsContent>
      <TabsContent value="browser-computer" className="settings-fields"><BrowserSettings call={call} ryoku={host.status?.shell ? () => setSection("ryoku") : undefined} vision={() => setSection("vision")}
        view={browserView} onView={setBrowserView}
        value={workspace.preferences.visualBrowser ?? defaultVisualBrowser} change={patch => change(settings => ({
          ...settings, preferences: { ...settings.preferences, visualBrowser: { ...defaultVisualBrowser, ...settings.preferences.visualBrowser, ...patch } },
        }))} /></TabsContent>
      <TabsContent value="usage" className="settings-fields"><Suspense fallback={<SettingsSkeleton />}><UsageSettings call={call} /></Suspense></TabsContent>
      <TabsContent value="models" className="settings-fields"><Suspense fallback={<SettingsSkeleton />}><ModelPool call={call} openLocal={() => setSection("local-models")} /></Suspense></TabsContent>
      <TabsContent value="local-models" className="settings-fields"><Suspense fallback={<SettingsSkeleton />}><LocalModels call={call} view={localView} onView={setLocalView} /></Suspense></TabsContent>
      <TabsContent value="agents" className="settings-fields"><HarnessSettings call={call} shared={sharedModel} openAccounts={() => setSection("credentials")} openOmp={() => setSection("omp")} openProviders={() => setSection("providers")}
        changeShared={patch => change(value => ({ ...value, preferences: { ...value.preferences, sharedModel: { ...value.preferences.sharedModel, ...patch } } }))} /></TabsContent>
      <TabsContent value="omp" className="settings-fields">
        <Tabs value={ompTab} onValueChange={setOmpTab}>
          <TabsList className="settings-subtabs" aria-label="OMP pages">
            <TabsTrigger value="accounts">Accounts</TabsTrigger>
            <TabsTrigger value="settings">Settings</TabsTrigger>
            <TabsTrigger value="memory">Memory</TabsTrigger>
          </TabsList>
          <TabsContent value="accounts" className="settings-fields"><ProviderConnections call={call} credentialsChanged={credentialsChanged} /></TabsContent>
          <TabsContent value="settings" className="settings-fields"><OmpRuntime />
            <Suspense fallback={<SettingsSkeleton />}><OmpSettingsPanel call={call} project={project} /></Suspense>
          </TabsContent>
          <TabsContent value="memory" className="settings-fields"><Suspense fallback={<SettingsSkeleton />}>
            <OmpMemoryPanel call={call} cwd={project} />
          </Suspense></TabsContent>
        </Tabs>
      </TabsContent>
      <Suspense fallback={<SettingsSkeleton />}>
        <TabsContent value="code-search" className="settings-fields"><ProwlSettings call={call} project={project} enabled={workspace.preferences.prowlEnabled !== false}
          change={prowlEnabled => change(value => ({ ...value, preferences: { ...value.preferences, prowlEnabled } }))} /></TabsContent>
        <TabsContent value="skills" className="settings-fields"><OmpSkillsPanel call={call} cwd={project} /></TabsContent>
        <TabsContent value="memory" className="settings-fields"><MemorySettings call={call} project={project} projects={workspace.ompProjects}
          bots={workspace.bots} openBot={openBotNotes} /></TabsContent>
      </Suspense>
    </SettingsPage>
  );
}
