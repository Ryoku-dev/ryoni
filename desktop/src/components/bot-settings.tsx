import {
  RobotIcon as BotIcon, BrainIcon as Brain, CpuIcon as Cpu, CopyIcon as Copy,
  FileTextIcon as FileText, PaletteIcon, SpeakerHighIcon, TerminalWindowIcon, ShieldCheckIcon as ShieldCheck, CalendarDotsIcon, PlusIcon, PlugIcon,
} from "@phosphor-icons/react";
import { useCallback, useState, type FormEvent } from "react";
import type { EngineCall } from "../engine-api";
import { botAccess, controllerBotId, settingsBotId, capabilityLabels, icons, permissionLabels, routineLabel, type Bot, type Capability, type ModelSelection, type Routine, type Task } from "../model";
import { iconSet } from "../ui/avatar";
import { Button } from "../ui/button";
import type { BotDocumentName } from "../bot-files-api";
import { SettingsDialog } from "../ui/settings-dialog";
import { BotFolder } from "./bot-folder";
import { BotMemoryScope } from "./bot-memory";
import { SettingsGroup } from "../ui/settings-group";
import { TabsContent } from "../ui/tabs";
import { SettingsPage } from "./settings-page";
import type { SettingsDestination } from "../lib/settings-pages";
import { Textarea } from "../ui/textarea";
import { ModelFields, PermissionField } from "./model-fields";
import { ConfirmBotRemoval } from "./confirm-bot-removal";
import type { UserTimer } from "../bot-automation-api";
import { BotConnectors } from "./bot-connectors";
import { SpokenReplies } from "./spoken-replies";
import { BotTimerRow } from "./bot-timer";
import { BotInstructionPane } from "./bot-instruction-pane";
import { BotPortrait, CharacterPicker, characterOf } from "../ui/bot-portrait";
import "./bot-editor.css";

const sections: SettingsDestination[] = [
  { id: "profile", label: "Profile", icon: BotIcon, heading: "Bot profile", keywords: "name purpose icon duplicate delete" },
  { id: "appearance", label: "Appearance", icon: PaletteIcon, keywords: "pet oni jelly portrait character icon" },
  { id: "voice", label: "Voice", icon: SpeakerHighIcon, keywords: "speech audio read aloud speaker language speed headphones" },
  { id: "instructions", label: "Instructions", icon: FileText, group: "Context", keywords: "soul effective prompt role" },
  { id: "system", label: "System prompt", icon: TerminalWindowIcon, group: "Context", keywords: "system runtime prompt" },
  { id: "memory", label: "Memory", icon: Brain, group: "Context", keywords: "remember notes forget preferences",
    description: "These notes live in this bot’s workspace. Ryoni leaves them out of team and connector prompts. Changing or clearing them keeps existing chat history." },
  { id: "model", label: "Model", icon: Cpu, group: "Agent", keywords: "runtime provider harness" },
  { id: "access", label: "Access", icon: ShieldCheck, group: "Agent", keywords: "permission capabilities system knowledge" },
  { id: "connectors", label: "Connectors", icon: PlugIcon, group: "Agent", keywords: "webhook slack linear github events" },
  { id: "automations", label: "Automations", icon: CalendarDotsIcon, group: "Agent", heading: "Automations", keywords: "schedule calendar cron timer" },
];

/** The Settings bot holds one app's tools and keeps nothing, so these would do nothing. */
const notForSettings = ["memory", "access", "connectors", "automations"];

export function BotSettingsPanel({ bot, memoryUse, changeMemory, initialTab = "profile", close, save, duplicate, remove, call, openThread, automations, inherited, workspaceConnectors }: {
  bot: Bot;
  memoryUse: Bot["memoryUse"];
  changeMemory: (value: NonNullable<Bot["memoryUse"]>) => void;
  initialTab?: string;
  close: () => void;
  save: (changes: Partial<Bot>) => void;
  duplicate: () => void;
  remove: () => void;
  inherited: ModelSelection;
  workspaceConnectors: () => void;
  call: EngineCall;
  openThread: (id: string) => void;
  automations?: { routines: Routine[]; tasks: Task[]; timer?: UserTimer; pending: boolean; changeTimer: (active: boolean) => void;
    add: () => void; edit: (routine: Routine) => void };
}) {
  const [draft, setDraft] = useState(bot);
  const [tab, setTab] = useState(initialTab);
  const [nameError, setNameError] = useState(false);
  const [pendingExit, setPendingExit] = useState<() => void>();
  const [edited, setEdited] = useState<Partial<Record<BotDocumentName, boolean>>>({});
  const onDirty = useCallback((name: BotDocumentName, changed: boolean) => {
    setEdited(docs => !!docs[name] === changed ? docs : { ...docs, [name]: changed });
  }, []);
  const pendingDoc = edited["MEMORY.md"] ? "memory" : edited["SOUL.md"] ? "instructions" : edited["SYSTEM.md"] ? "system" : undefined;
  const dirty = JSON.stringify(draft) !== JSON.stringify(bot);
  const update = (patch: Partial<Bot>) => setDraft(value => ({ ...value, ...patch }));

  function canLeave(action: () => void) {
    if (!dirty && !pendingDoc) return true;
    setPendingExit(() => action);
    return false;
  }

  function leave(action: () => void) {
    if (canLeave(action)) action();
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!dirty) return;
    if (pendingDoc) { setTab(pendingDoc); return; }
    if (!draft.name.trim()) {
      setNameError(true);
      setTab("profile");
      return;
    }
    // Apply only edited fields to the latest version. The model and its provider form one choice.
    const next = { ...draft, name: draft.name.trim(), jobTitle: draft.jobTitle?.trim(), purpose: draft.purpose.trim(), model: draft.model.trim() };
    const changes = Object.fromEntries(Object.entries(next).filter(([key, value]) =>
      JSON.stringify(value) !== JSON.stringify(bot[key as keyof Bot])));
    if (["harness", "provider", "model", "thinkingLevel"].some(key => key in changes)) {
      const { harness, provider, model, thinkingLevel } = next;
      Object.assign(changes, { harness, provider, model, thinkingLevel });
    }
    save(changes);
  }

  function toggleCapability(capability: Capability) {
    update({ capabilities: draft.capabilities.includes(capability)
      ? draft.capabilities.filter(item => item !== capability) : [...draft.capabilities, capability] });
  }

  return (
    <SettingsPage title="Bot settings" bot scope={tab === "profile" ? undefined : bot.name} sections={bot.id === settingsBotId ? sections.filter(row => !notForSettings.includes(row.id)) : sections} selected={tab} change={setTab} close={close} beforeClose={() => canLeave(close)} formId="bot-settings-form" submit={submit} actions={
        dirty && (pendingDoc ? <Button size="sm" variant="outline" onClick={() => setTab(pendingDoc)}>
          Finish editing {sections.find(section => section.id === pendingDoc)?.label}
        </Button> : <Button type="submit" form="bot-settings-form" size="sm">Save changes</Button>)
      }>
      <TabsContent value="profile" className="settings-fields">
        <div className="bot-profile-overview"><BotPortrait character={characterOf(draft)} icon={draft.icon} animate />
          <span><strong>{draft.name || bot.name}</strong><small>{draft.id === controllerBotId ? "Manager · reports to you" : draft.jobTitle || "Personal assistant"}</small></span>
          <Button type="button" variant="ghost-muted" size="xs" onClick={() => setTab("appearance")}><PaletteIcon /> Appearance</Button>
        </div>
        <div className="bot-profile-grid">
          <label className="field"><span>Name</span>
            <input value={draft.name} aria-invalid={nameError} maxLength={80}
              onChange={event => { update({ name: event.target.value }); setNameError(false); }} />
            {nameError && <small role="alert">Enter a bot name.</small>}
          </label>
          {bot.id !== controllerBotId && <label className="field"><span>Job title</span>
            <input value={draft.jobTitle ?? ""} maxLength={60} placeholder="Storage specialist" onChange={event => update({ jobTitle: event.target.value })} />
          </label>}
        </div>
        <label className="field"><span>Purpose</span>
          <Textarea rows={3} maxLength={600} aria-label="Purpose" value={draft.purpose}
            onChange={event => update({ purpose: event.target.value })} />
        </label>
        {bot.id !== controllerBotId && bot.id !== settingsBotId && <BotFolder project={draft.project} change={project => update({ project })} />}
        <div className="settings-row profile-controls">
          {bot.id !== settingsBotId && <><Button type="button" variant="outline" size="sm" onClick={() => setTab("access")}><ShieldCheck />{permissionLabels[botAccess(draft)]}</Button>
          <Button type="button" variant="outline" size="sm" title="Copy settings and instructions with an empty memory" onClick={() => leave(duplicate)}><Copy /> Duplicate bot</Button></>}
          {bot.id !== controllerBotId && <ConfirmBotRemoval remove={remove} />}
        </div>
      </TabsContent>
      <TabsContent value="appearance" className="settings-fields">
        <div className="bot-profile-appearance">
          <div className="bot-profile-overview"><BotPortrait character={characterOf(draft)} icon={draft.icon} animate /><strong>{draft.name || bot.name}</strong></div>
          <CharacterPicker value={characterOf(draft)} choose={character => update({ character })} />
          <fieldset className="field"><legend>Icon badge</legend>
            <div className="icon-grid">{icons.map(icon => {
              const Glyph = iconSet[icon];
              return <Button key={icon} variant={draft.icon === icon ? "secondary" : "ghost-muted"} size="icon-sm"
                title={icon} aria-label={`Icon: ${icon}`} aria-pressed={draft.icon === icon} onClick={() => update({ icon })}><Glyph /></Button>;
            })}</div>
          </fieldset>
        </div>
      </TabsContent>
      <TabsContent value="voice" className="settings-fields">
        <SpokenReplies voice={draft.voice} change={voice => update({ voice })} />
      </TabsContent>
      <TabsContent value="connectors" className="settings-fields">
        <BotConnectors botId={bot.id} call={call} openThread={id => leave(() => openThread(id))} workspaceConnectors={() => leave(workspaceConnectors)} />
      </TabsContent>
      {automations && <TabsContent value="automations" className="settings-fields">
        {!!(automations.timer || automations.routines.length) && <SettingsGroup>
          {automations.timer && <BotTimerRow timer={automations.timer} pending={automations.pending} change={automations.changeTimer} />}
          {automations.routines.map(routine => <div className="settings-row field" key={routine.id}>
            <span>{automations.tasks.find(task => task.id === routine.taskId)?.title ?? "Automation"}<small>{routineLabel(routine)}{routine.paused ? " · Paused" : ""}</small></span>
            <Button type="button" variant="ghost-muted" size="compact" onClick={() => leave(() => automations.edit(routine))}>{routine.goalId ? "Open goal" : "Edit"}</Button>
          </div>)}
        </SettingsGroup>}
        <div><Button type="button" variant="outline" size="compact" onClick={() => leave(automations.add)}><PlusIcon /> New automation</Button></div>
      </TabsContent>}
      <TabsContent value="instructions" className="settings-fields" forceMount hidden={tab !== "instructions"}>
        <BotInstructionPane onDirty={onDirty} botId={bot.id} document="SOUL.md" title="Bot instructions" call={call} effective visible={tab === "instructions"} />
      </TabsContent>
      <TabsContent value="system" className="settings-fields" forceMount hidden={tab !== "system"}>
        <BotInstructionPane onDirty={onDirty} botId={bot.id} document="SYSTEM.md" title="Custom system prompt" call={call} />
      </TabsContent>
      <TabsContent value="model" className="settings-fields">
        <ModelFields value={draft} change={update} call={call} inherited={inherited} inline botId={bot.id} />
      </TabsContent>
      <TabsContent value="access" className="settings-fields">
        <PermissionField manager={bot.id === controllerBotId} permission={botAccess(draft)} change={permission => update({ permission })} />
        {bot.id !== controllerBotId && <fieldset className="field">
          <legend>System capabilities</legend>
          <div className="settings-list">
            {(Object.entries(capabilityLabels) as [Capability, string][]).map(([key,label]) =>
              <label key={key}><span>{label}</span><input type="checkbox" checked={draft.capabilities.includes(key)} onChange={() => toggleCapability(key)} /></label>)}
          </div>
        </fieldset>}
      </TabsContent>
      <TabsContent value="memory" className="settings-fields" forceMount hidden={tab !== "memory"}>
        <SettingsGroup>
          <BotMemoryScope immediate value={memoryUse} change={changeMemory} />
        </SettingsGroup>
        <BotInstructionPane onDirty={onDirty} botId={bot.id} memoryUse={memoryUse} document="MEMORY.md" title="Bot memory" call={call} />
      </TabsContent>
      {pendingExit && <SettingsDialog open title="Discard unsaved changes?" close={() => setPendingExit(undefined)}
        footer={<>
          <Button variant="outline" onClick={() => setPendingExit(undefined)}>Keep editing</Button>
          <Button variant="destructive" onClick={() => { setPendingExit(undefined); pendingExit(); }}>Discard changes</Button>
        </>}>
        <p>You have unsaved changes to {bot.name}{pendingDoc ? "’s documents" : "’s settings"}. Leaving now will discard them.</p>
      </SettingsDialog>}
    </SettingsPage>
  );
}
