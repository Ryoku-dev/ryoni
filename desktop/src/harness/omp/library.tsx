import {
  ArrowLeftIcon as ArrowLeft, BookOpenIcon as BookOpen, CaretRightIcon as ChevronRight,
  FileTextIcon as FileText, FolderIcon as Folder, PackageIcon as Package, ArrowsClockwiseIcon as RefreshCw,
  MagnifyingGlassIcon as Search, UserIcon as UserRound, XIcon as X,
} from "@phosphor-icons/react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { EngineCall } from "../../engine-api";
import type { OmpLibraryRequest, OmpLibrarySnapshot, OmpMemoryBackend, OmpNote, OmpNoteSummary, OmpSkill, OmpSkillRegistry } from "./library-api";
import { ChoiceSelect } from "../../ui/choice-select";
import { Button } from "../../ui/button";
import { SettingsGroup } from "../../ui/settings-group";
import { SettingsSkeleton } from "../../ui/skeleton";
import { Switch } from "../../ui/switch";
import { Textarea } from "../../ui/textarea";
import { OmpSkillViewer, originLabels } from "./skill-viewer";
import "./library.css";

interface Props { call: EngineCall; cwd?: string }

function useLibrary(kind: OmpLibrarySnapshot["kind"], call: EngineCall, cwd?: string) {
  const [snapshot, setSnapshot] = useState<{ cwd?: string; library: OmpLibrarySnapshot }>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [missing, setMissing] = useState(false);
  const latestRequest = useRef(0);

  const request = useCallback(async (action: OmpLibraryRequest = { op: "omp-library", kind }, opening = false) => {
    const id = ++latestRequest.current;
    setBusy(true);
    setNotice("");
    const result = await call({ ...action, cwd });
    if (latestRequest.current !== id) return undefined;
    if (result?.ompLibrary) { setSnapshot({ cwd, library: result.ompLibrary }); setMissing(false); }
    // Opening the page with no OMP is a state to show, not an error to announce. A failed request is one.
    else if (opening && result?.ompMissing) setMissing(true);
    else setNotice("Could not update the OMP library. Refresh it and try again.");
    setBusy(false);
    return result;
  }, [call, cwd, kind]);

  useEffect(() => { void request(undefined, true); }, [request]);
  return { library: snapshot?.cwd === cwd ? snapshot?.library : undefined, busy, notice, missing, request };
}

function LibraryScope({ cwd, library, profile, disabled, change }: {
  cwd?: string; library?: OmpLibrarySnapshot; profile: boolean; disabled?: boolean; change: (profile: boolean) => void;
}) {
  const path = profile || !cwd ? library?.profile : library?.project ?? cwd;
  const label = path ? path.split(/[\\/]/).filter(Boolean).at(-1) ?? path : "";
  return <div className="omp-library-scope">
    <div className="omp-library-location" title={path}>
      {profile || !cwd ? <UserRound size={14} /> : <Folder size={14} />}
      <span>{profile || !cwd ? "OMP profile" : label}</span>
    </div>
    {cwd && <div className="omp-library-scope-options" role="group" aria-label="Browse OMP scope">
      <Button size="sm" variant={profile ? "ghost-muted" : "secondary"} aria-pressed={!profile} disabled={disabled} onClick={() => change(false)}>This project</Button>
      <Button size="sm" variant={profile ? "secondary" : "ghost-muted"} aria-pressed={profile} disabled={disabled} onClick={() => change(true)}>Profile</Button>
    </div>}
  </div>;
}

const sourceNames: Record<string, string> = {
  "bundled:agent": "Shipped with the installed OMP build",
  "native:user": "OMP profile", "native:project": "OMP project", "agents:user": "User Agent Skills", "agents:project": "Project Agent Skills",
  "claude:user": "Claude user skills", "claude:project": "Claude project skills", "codex:user": "Codex user skills",
  "omp-managed:user": "OMP-managed profile skill", "omp-managed:project": "OMP-managed project skill", "memory:project": "Learned from this project",
  "memory:user": "Generated from local OMP memory",
};

type RegistryAction = Extract<OmpLibraryRequest, { op: "omp-skill-registry-action" }>;

function SkillRegistry({ call, cwd, close }: Props & { close: () => void }) {
  const [registry, setRegistry] = useState<OmpSkillRegistry>({ installed: [] });
  const [query, setQuery] = useState("");
  const [searched, setSearched] = useState(false);
  const [pending, setPending] = useState("search");
  const [remove, setRemove] = useState("");
  const [status, setStatus] = useState("");

  const request = useCallback(async (action: Extract<OmpLibraryRequest, { op: "omp-skill-search" }> | RegistryAction) => {
    setPending(action.op === "omp-skill-search" ? "search" : action.name);
    setStatus("");
    const result = await call({ ...action, cwd });
    if (result?.ompRegistry) {
      const next = result.ompRegistry;
      setRegistry(previous => ({ ...next, results: action.op === "omp-skill-search" ? next.results : previous.results }));
      if (!next.error && action.op === "omp-skill-registry-action") {
        setRemove("");
        setStatus(action.action === "install" ? "Skill installed in this profile." : "Skill removed from this profile.");
      }
    } else {
      setRegistry(previous => ({ ...previous, results: action.op === "omp-skill-search" ? [] : previous.results, error: "Could not contact OMP. Try again." }));
    }
    setPending("");
  }, [call, cwd]);

  useEffect(() => { void request({ op: "omp-skill-search", query: "" }); }, [request]);
  const busy = !!pending;

  return <div className="omp-library">
    <div className="omp-library-heading omp-registry-heading">
      <Button size="icon-sm" variant="ghost-muted" aria-label="Back to discovered skills" disabled={busy} onClick={close}><ArrowLeft /></Button>
      <div><h2>Skill registry</h2><small>Installs apply to this OMP profile across projects.</small></div>
    </div>
    <form className="omp-registry-search" role="search" onSubmit={event => {
      event.preventDefault();
      if (!query.trim() || busy) return;
      setSearched(true);
      void request({ op: "omp-skill-search", query });
    }}>
      <label className="credential-search"><Search size={14} />
        <input type="search" aria-label="Search the OMP skill registry" placeholder="Search skills by name or topic" maxLength={120}
          value={query} onChange={event => setQuery(event.target.value)} />
      </label>
      <Button type="submit" size="sm" variant="outline" disabled={busy || !query.trim()}>Search</Button>
    </form>
    {registry.error && <p className="omp-registry-error" role="alert">{registry.error}</p>}
    {status && <p className="omp-library-empty" role="status">{status}</p>}
    {searched && (pending === "search" || !!registry.results?.length || !registry.error) && <div className="omp-library">
      <div className="omp-library-heading"><h2>Search results</h2></div>
      <SettingsGroup className="omp-library-list">
        {pending === "search" ? <p className="omp-library-empty" role="status">Searching the OMP registry…</p>
          : (registry.results ?? []).map(({ name, version, description }) => {
            const current = registry.installed.find(skill => skill.name === name);
            const upToDate = current?.version === version;
            return <div key={`${name}@${version}`} className="omp-library-row">
              <Package size={15} /><span><strong>{name}</strong><small>{version}{description ? ` · ${description}` : ""}</small></span>
              <Button size="sm" variant="outline" disabled={busy || upToDate}
                aria-label={upToDate ? `${name} installed` : `Install ${name} ${version}`}
                onClick={() => void request({ op: "omp-skill-registry-action", action: "install", name, version })}>
                {pending === name ? "Working…" : upToDate ? "Installed" : current ? "Install version" : "Install"}
              </Button>
            </div>;
          })}
        {pending !== "search" && !registry.results?.length && !registry.error && <p className="omp-library-empty">No matching registry skills.</p>}
      </SettingsGroup>
    </div>}
    <div className="omp-library-heading"><h2>Installed in this profile <small>{registry.installed.length}</small></h2></div>
    <SettingsGroup className="omp-library-list">
      {registry.installed.map(({ name, version }) => <div key={name}>
        <div className="omp-library-row">
          <Package size={15} /><span><strong>{name}</strong><small>{version ?? "Listed in OMP manifest"}</small></span>
          {remove !== name && <Button size="sm" variant="ghost-muted" disabled={busy} aria-label={`Remove ${name}`}
            onClick={() => setRemove(name)}>Remove</Button>}
        </div>
        {remove === name && <div className="omp-library-row omp-registry-remove">
          <span><small>Remove this skill from the profile?</small></span>
          <Button size="sm" variant="ghost-muted" disabled={busy} onClick={() => setRemove("")}>Cancel</Button>
          <Button size="sm" variant="destructive-outline" disabled={busy}
            onClick={() => void request({ op: "omp-skill-registry-action", action: "uninstall", name })}>
            {pending === name ? "Removing…" : "Remove skill"}
          </Button>
        </div>}
      </div>)}
      {!registry.installed.length && (!searched && busy ? <SettingsSkeleton /> : <p className="omp-library-empty">No registry skills installed in this profile.</p>)}
    </SettingsGroup>
  </div>;
}

export function OmpSkillsPanel({ call, cwd }: Props) {
  const [profile, setProfile] = useState(false);
  const { library, busy, notice, missing, request } = useLibrary("skills", call, profile ? undefined : cwd);
  const [query, setQuery] = useState("");
  const [origin, setOrigin] = useState<OmpSkill["origin"] | "agent" | "all">("all");
  const [expanded, setExpanded] = useState("");
  const [showRegistry, setShowRegistry] = useState(false);
  const [visibleCount, setVisibleCount] = useState(60);
  const catalog = library?.kind === "skills" ? library : undefined;
  const needle = query.trim().toLowerCase();
  const matching = catalog?.skills.filter(skill => (origin === "all" || (skill.kind ?? skill.origin) === origin)
    && `${skill.name} ${skill.description} ${sourceNames[skill.source] ?? skill.source}`.toLowerCase().includes(needle)) ?? [];
  const selected = catalog?.skills.find(skill => skill.id === expanded);
  const filters = { all: "All", ...originLabels, agent: "OMP agents" };
  const counts = { all: 0, preinstalled: 0, profile: 0, global: 0, project: 0, registry: 0, generated: 0, agent: 0 };
  for (const skill of catalog?.skills ?? []) {
    counts.all++;
    counts[skill.kind ?? skill.origin]++;
  }

  async function changeSkill(name: string, enabled: boolean) {
    const response = await request({ op: "omp-skill-access", name, enabled });
    if (response?.ompLibrary && !enabled) setExpanded("");
  }

  if (showRegistry) return <SkillRegistry call={call} cwd={cwd} close={() => {
    setShowRegistry(false);
    void request();
  }} />;
  if (selected) return <OmpSkillViewer key={selected.id} call={call} cwd={profile ? undefined : cwd} skill={selected}
    source={selected.registry ? `Skillshare · ${selected.registry.scope === "global" ? "Global install" : "Project install"}${selected.registry.version ? ` · ${selected.registry.version}` : ""}`
      : selected.starter ? "Ryoni starter skill" : sourceNames[selected.source] ?? selected.source}
    command={!selected.kind && selected.available !== false && !!catalog?.enabled && !!catalog?.skillCommands}
    close={() => { setExpanded(""); void request(); }}
    exclude={busy || selected.kind || selected.available === false || catalog?.overrides.exclusions ? undefined : () => void changeSkill(selected.name, false)} />;

  if (missing && !catalog) return <p className="omp-library-empty" role="status">OMP is not installed. Install it under Other agents to manage its skills.</p>;

  return <div className="omp-library">
    <LibraryScope cwd={cwd} library={catalog} profile={profile} disabled={busy} change={value => {
      setProfile(value); setExpanded(""); setVisibleCount(60);
    }} />
    <SettingsGroup>
      <div className="settings-row omp-library-row">
        <span><strong>Discover skills</strong><small>{catalog?.overrides.enabled ? "Set by this project" : "Controls whether OMP loads discoverable skills into new chats."}</small></span>
        <Switch checked={!!catalog?.enabled} disabled={!catalog || busy || catalog.overrides.enabled} aria-label="Discover OMP skills"
          onCheckedChange={value => void request({ op: "omp-library-setting", key: "skills.enabled", value })} />
      </div>
    </SettingsGroup>
    <div className="omp-library-heading"><h2>Skill library</h2>
      <div className="workspace-actions">
        <Button size="sm" variant="outline" onClick={() => setShowRegistry(true)}><Package />Registry</Button>
        <Button size="icon-sm" variant="ghost-muted" aria-label="Refresh OMP skills" disabled={busy} onClick={() => void request()}><RefreshCw /></Button>
      </div>
    </div>
    <label className="credential-search"><Search size={14} />
      <input type="search" aria-label="Find an OMP skill" placeholder="Find a skill" value={query} onChange={event => {
        setQuery(event.target.value); setVisibleCount(60);
      }} />
    </label>
    <nav className="omp-skill-filters" aria-label="Skill origin">
      {(Object.keys(filters) as (keyof typeof filters)[]).map(key => <button key={key} type="button" aria-pressed={key === origin}
        onClick={() => { setOrigin(key); setVisibleCount(60); }}>{filters[key]}<small>{counts[key]}</small></button>)}
    </nav>
    {origin === "preinstalled" && counts.preinstalled > 0 && catalog?.enabled && catalog.skillCommands &&
      <p className="omp-skill-origin-note">Type <code>/skill:</code> in a project chat to pick a skill.</p>}
    <SettingsGroup className="omp-library-list">
      {matching.slice(0, visibleCount).map(skill =>
        <button key={skill.id} type="button" className="omp-library-row omp-library-button" onClick={() => setExpanded(skill.id)}>
            <BookOpen size={15} /><span><strong>{skill.name}</strong><small className="omp-skill-summary">{skill.available === false ? "Saved on disk · inactive in this scope" : skill.description || sourceNames[skill.source] || skill.source}</small></span>
            {(origin === "all" || skill.kind || skill.registry) && <small className="omp-skill-origin" data-origin={skill.origin}>
              {skill.kind === "agent" ? "Bundled agent" : skill.registry ? `${skill.registry.scope === "global" ? "Global" : "Project"} install` : originLabels[skill.origin]}</small>}<ChevronRight size={14} />
          </button>)}
      {matching.length > visibleCount && <div className="omp-library-row">
        <span><small>Showing {visibleCount} of {matching.length}</small></span>
        <Button size="sm" variant="ghost-muted" onClick={() => setVisibleCount(count => count + 60)}>Show more</Button>
      </div>}
      {!matching.length && (busy && !catalog ? <SettingsSkeleton /> : <p className="omp-library-empty">{needle ? "No matching skills." :
        origin === "agent" ? "This OMP runtime reported no bundled agents." :
        origin === "preinstalled" ? "No starter skills in this profile." :
        origin === "generated" ? "OMP has no generated skills in this scope." : "OMP has no discoverable skills in this location."}</p>)}
    </SettingsGroup>
    {!!catalog?.exclusions.length && <>
      <div className="omp-library-heading"><h2>Excluded skills <small>{catalog.exclusions.length}</small></h2></div>
      <SettingsGroup>
        {catalog.exclusions.map(name => <div key={name} className="omp-library-row">
          <span><strong>{name}</strong><small>{catalog.overrides.exclusions ? "Project setting" : "OMP profile setting"}</small></span>
          <Button size="sm" variant="ghost-muted" disabled={busy || catalog.overrides.exclusions || /[*?[\]]/.test(name)}
            onClick={() => void changeSkill(name, true)}>Allow discovery</Button>
        </div>)}
      </SettingsGroup>
    </>}
    {notice && <p role="status" className="omp-library-empty">{notice}</p>}
  </div>;
}

const memoryBackends: Record<OmpMemoryBackend, { label: string; detail: string }> = {
  off: { label: "Off", detail: "OMP is not retaining or recalling memories in this scope." },
  local: { label: "Local summaries", detail: "OMP generates summaries and keeps lessons by project." },
  mnemopi: { label: "Mnemopi", detail: "OMP recalls and retains records in local memory banks." },
  hindsight: { label: "Hindsight", detail: "OMP keeps memories in your configured remote bank." },
  sharpshooter: { label: "Sharpshooter", detail: "OMP keeps project decisions about architecture, product, and style." },
};

function MemoryDocument({ note, draft, update, save, close, busy }: { note: OmpNote; draft: string; update: (text: string) => void;
  save: () => void; close: () => void; busy: boolean }) {
  const editable = note.status === "draft" || note.status === "editable";
  const dirty = draft !== note.text;
  return <div className="omp-library-detail">
    <div className="omp-library-title"><div><strong>{note.title}</strong><small>{note.scope}</small></div>
      <Button size="icon-xs" variant="ghost-muted" aria-label="Close memory editor" onClick={close}><X /></Button>
    </div>
    <code className="omp-library-path" title={note.path}>{note.path}</code>
    {editable ? <>
      <Textarea rows={8} className="omp-note-editor" aria-label={note.title} value={draft} onChange={event => update(event.target.value)}
        placeholder={note.status === "draft" ? "Add preferences or context you want OMP to know." : undefined} />
      <div className="workspace-actions"><Button size="sm" disabled={busy || !dirty} onClick={save}>Save changes</Button>
        {dirty && <Button size="sm" variant="ghost-muted" disabled={busy} onClick={() => update(note.text)}>Discard changes</Button>}
      </div>
    </> : <pre className="omp-note-preview" aria-label={note.title}>{note.text}</pre>}
  </div>;
}

export function OmpMemoryPanel({ call, cwd }: Props) {
  const [profile, setProfile] = useState(false);
  const context = profile ? undefined : cwd;
  const { library, busy, notice, missing, request } = useLibrary("memory", call, context);
  const [note, setNote] = useState<OmpNote>();
  const [draft, setDraft] = useState("");
  const [noteBusy, setNoteBusy] = useState(false);
  const [noteStatus, setNoteStatus] = useState("");
  const details = library?.kind === "memory" ? library : undefined;
  const dirty = !!note && draft !== note.text;
  const instructions = details?.notes.find(item => !item.backend);
  const records = details?.notes.filter(item => !!item.backend) ?? [];

  async function openNote(item: OmpNoteSummary) {
    setNoteBusy(true);
    setNoteStatus("");
    const response = await call({ op: "omp-note", id: item.id, cwd: context });
    if (response?.ompNote) { setNote(response.ompNote); setDraft(response.ompNote.text); }
    else setNoteStatus("Could not open this OMP memory.");
    setNoteBusy(false);
  }

  async function saveNote() {
    if (!note) return;
    setNoteBusy(true);
    const response = await call({ op: "omp-save-note", id: note.id, text: draft, revision: note.revision, cwd: context });
    if (response?.ompNote) {
      setNote(response.ompNote);
      setDraft(response.ompNote.text);
      setNoteStatus("Saved to OMP.");
      await request();
    } else setNoteStatus("Could not save this memory. Your edit is still here.");
    setNoteBusy(false);
  }

  function closeNote() {
    if (dirty) { setNoteStatus("Save or discard edits before closing this note."); return; }
    setNote(undefined);
    setNoteStatus("");
  }

  function renderNote(item: OmpNoteSummary) {
    if (item.id === note?.id) return <MemoryDocument key={item.id} note={note} draft={draft} update={setDraft}
      save={() => void saveNote()} close={closeNote} busy={noteBusy} />;
    return <button type="button" key={item.id} className="omp-library-row omp-library-button" disabled={noteBusy || dirty}
      onClick={() => void openNote(item)}>
      {item.backend ? <FileText size={15} /> : <UserRound size={15} />}
      <span><strong>{item.title}</strong><small>{item.backend ? `${memoryBackends[item.backend].label} · ${item.scope}` : "Preferences and guidance for every OMP project"}</small></span>
      <small>{item.status === "generated" ? "Generated" : item.status === "read-only" ? "Read only" : item.status === "draft" ? "Add" : ""}</small>
      <ChevronRight size={14} />
    </button>;
  }

  if (missing && !details) return <p className="omp-library-empty" role="status">OMP is not installed. Install it under Other agents to manage its memory.</p>;

  return <div className="omp-library">
    <LibraryScope cwd={cwd} library={details} profile={profile} disabled={busy || noteBusy || dirty} change={value => {
      setProfile(value); setNote(undefined); setNoteStatus("");
    }} />
    <SettingsGroup className="settings-form-group">
      <label className="field omp-library-field"><span>Memory backend
        <small>{details?.projectOverride ? "Set by this project" : details ? memoryBackends[details.backend].detail : "Checking OMP…"}</small></span>
        <ChoiceSelect aria-label="Memory backend" value={details?.backend ?? "off"} disabled={!details || busy || details.projectOverride}
          onValueChange={selectedValue => void request({ op: "omp-library-setting", key: "memory.backend", value: selectedValue as OmpMemoryBackend })}>
          {Object.entries(memoryBackends).map(([id, backend]) => <option key={id} value={id}>{backend.label}</option>)}
        </ChoiceSelect>
      </label>
    </SettingsGroup>
    {instructions && <SettingsGroup>{renderNote(instructions)}</SettingsGroup>}
    <div className="omp-library-heading"><h2>Retained memories <small>{details ? records.length : ""}</small></h2>
      <Button size="icon-sm" variant="ghost-muted" aria-label="Refresh OMP memory" disabled={busy || noteBusy} onClick={() => void request()}><RefreshCw /></Button>
    </div>
    {details?.backend === "hindsight" && <p className="omp-library-empty">Ask OMP to recall Hindsight records in a chat for this project.</p>}
    <SettingsGroup className="omp-library-list">
      {records.map(renderNote)}
      {!records.length && (busy && !details ? <SettingsSkeleton /> : <p className="omp-library-empty">{details ? "No locally retained memories in this scope." : "OMP memory is unavailable."}</p>)}
    </SettingsGroup>
    {(noteStatus || notice) && <p role="status" className="omp-library-empty">{noteStatus || notice}</p>}
  </div>;
}
