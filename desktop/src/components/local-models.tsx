import { CheckIcon, CopyIcon, GearSixIcon, GraphicsCardIcon, HardDriveIcon, MemoryIcon, PauseIcon, PlayIcon, TrashIcon, XIcon } from "@phosphor-icons/react";
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { EngineCall } from "../engine-api";
import { bytes, contextSteps, discrete, engineNames, fit, fitWords, kvTypes, memory, tokens, type KvType, type LocalEngine, type LocalEngineId, type LocalJob, type LocalMachine, type LocalModel, type LocalModelSettings, type LocalRequest, type LocalStatus } from "../harness/local-api";
import { RyoniConnections } from "../harness/ryoni-connections";
import { useHarnesses } from "../harness/use-harnesses";
import { Button } from "../ui/button";
import { ChoiceSelect } from "../ui/choice-select";
import { SettingsDialog } from "../ui/settings-dialog";
import { SettingsGroup } from "../ui/settings-group";
import { SettingsSkeleton } from "../ui/skeleton";
import { Switch } from "../ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui/tabs";
import { FitMark, LocalFind, OllamaAccount, part, type LocalAsk } from "./local-find";
import "../ui/transfer-progress.css";
import "./local-models.css";

export type LocalView = "models" | "find" | "engine";
function Bar({ total, others, ours }: { total: number; others: number; ours: number }) {
  return <span className="local-bar" role="img" aria-label={`${memory(others)} used by other apps${ours ? `, ${memory(ours)} by local models` : ""}`}>
    <i data-others style={part(others / total)} />{ours > 0 && <i style={part(ours / total)} />}
  </span>;
}

function Machine({ local }: { local: LocalStatus }) {
  const { machine, models } = local, cards = discrete(machine), chip = cards.every(gpu => gpu.shared);
  const loaded = models.filter(row => row.state === "loaded" || row.state === "loading").map(row => row.fit);
  const onCards = chip ? 0 : loaded.reduce((sum, row) => sum + row.need * row.onGpu, 0), inRam = loaded.reduce((sum, row) => sum + row.need, 0) - onCards;
  const total = cards.reduce((sum, gpu) => sum + gpu.total, 0), used = cards.reduce((sum, gpu) => sum + gpu.used, 0);
  return <SettingsGroup divided={false}><dl className="local-machine" aria-label="This computer">
    {!chip && <div><dt><GraphicsCardIcon />Graphics memory</dt>
      <dd><strong>{memory(total - used - onCards)} free of {memory(total)}</strong><small title={cards.map(gpu => gpu.name).join(", ")}>{cards.map(gpu => gpu.name).join(", ")}</small></dd>
      <dd><Bar total={total} others={used} ours={Math.min(onCards, total - used)} /></dd></div>}
    <div><dt><MemoryIcon />{chip && cards.length ? "Shared memory" : "System memory"}</dt>
      <dd><strong>{memory(machine.ram.free - inRam)} free of {memory(machine.ram.total)}</strong><small title={machine.cpu}>{machine.cpu}</small></dd>
      <dd><Bar total={machine.ram.total} others={machine.ram.total - machine.ram.free} ours={Math.min(inRam, machine.ram.free)} /></dd></div>
    <div><dt><HardDriveIcon />Disk for models</dt>
      <dd><strong>{bytes(machine.disk.free)} free</strong><small title={local.settings.folder}>{local.settings.folder}</small></dd>
      <dd><Bar total={machine.disk.total || 1} others={machine.disk.total - machine.disk.free} ours={0} /></dd></div>
  </dl></SettingsGroup>;
}

const left = (job: LocalJob) => {
  if (!job.speed || job.size <= job.received) return "";
  const s = (job.size - job.received) / job.speed;
  return s < 90 ? "about a minute left" : s < 5400 ? `${Math.round(s / 60)} min left` : `${(s / 3600).toFixed(1)} h left`;
};
function Jobs({ jobs, ask }: { jobs: LocalJob[]; ask: LocalAsk }) {
  if (!jobs.length) return null;
  return <ul className="local-list" aria-label="Downloads">{jobs.map(job => {
    const act = (action: "pause" | "resume" | "discard") => void ask({ op: "local-job", id: job.id, action });
    const live = job.state === "running" || job.state === "checking";
    return <li key={job.id}><div className="local-row">
      <span className="local-copy"><strong>{job.title}</strong>
        <progress className="transfer-progress" aria-label={`${job.title} download`} {...(job.size > 1 ? { max: job.size, value: job.received } : live ? {} : { max: 1, value: 0 })} />
        <small data-problem={job.state === "failed" || undefined} role={job.state === "failed" ? "alert" : undefined}>{job.state === "failed" ? job.message
          : job.state === "checking" ? "Checking the download"
          : [job.size > 1 && `${bytes(job.received)} of ${bytes(job.size)}`, job.state === "paused" ? "Paused" : job.speed ? `${bytes(job.speed)}/s` : "", live && left(job), live && job.message].filter(Boolean).join(" · ") || "Starting"}</small></span>
      <span className="local-actions">
        {live ? <Button size="icon-sm" variant="ghost-muted" title="Pause" aria-label={`Pause ${job.title}`} onClick={() => act("pause")}><PauseIcon /></Button>
          : <Button size="sm" variant="outline" onClick={() => act("resume")}><PlayIcon />{job.state === "failed" ? "Try again" : "Resume"}</Button>}
        <Button size="icon-sm" variant="ghost-muted" title="Stop and delete the download" aria-label={`Stop and delete ${job.title}`} onClick={() => act("discard")}><XIcon /></Button>
      </span>
    </div></li>;
  })}</ul>;
}

const stateWords: Partial<Record<LocalModel["state"], string>> = { ready: "Loads when used", loaded: "In memory", loading: "Loading", sleeping: "Asleep, wakes with the next message" };
function ModelRow({ row, machine, ask, edit, remove, signedIn }: { row: LocalModel; machine: LocalMachine; ask: LocalAsk; edit: () => void; remove: () => void; signedIn: boolean }) {
  // the switch moves under the finger; what the engine says takes over once it answered
  const [wanted, setWanted] = useState<boolean>();
  const on = wanted ?? !row.off, testing = row.test === "running", test = row.test === "running" ? undefined : row.test;
  const turn = (next: boolean) => { setWanted(next); void ask({ op: "local-model", id: row.id, action: next ? "on" : "off" }).then(() => setWanted(undefined)); };
  const state = !on ? "Off" : row.cloud ? "" : stateWords[row.state], live = on && !row.cloud && row.state !== "ready" && row.state !== "failed";
  const about = [row.cloud ? "Runs on Ollama’s servers" : row.engine === "strata" ? "Strata" : fitWords(row.fit, machine, row.shape?.moe), row.fit.context > 0 && `${tokens(row.fit.context)} conversation`, row.speed && `${row.speed.write.toFixed(row.speed.write < 10 ? 1 : 0)} tokens a second`, row.external ?? (row.engine === "ollama" && !row.cloud && "Ollama")];
  return <li data-state={row.state} data-off={!on || undefined}><div className="local-row">
    <span className="local-copy"><strong>{row.name} <span>{[row.quant, row.size > 0 && bytes(row.size)].filter(Boolean).join(" · ")}</span></strong>
      <small>{live ? <><span className="local-state" data-state={row.state}>{state}</span> · </> : state && `${state} · `}{about.filter(Boolean).join(" · ")}</small>
      {row.cloud && !signedIn && <small>Sign in to Ollama under Engine and settings to use it.</small>}
      {!row.tools && row.engine !== "strata" && <small>It can chat, but it cannot use tools or change files.</small>}
      {row.problem && <small data-problem role="alert">{row.problem}</small>}</span>
    {row.engine !== "strata" && !row.cloud && <FitMark row={row.fit} machine={machine} />}
    <span className="local-actions">
      <Button size="sm" variant="ghost-muted" disabled={!on || testing || row.fit.place === "none" || row.cloud && !signedIn} aria-label={`Test ${row.name}`} onClick={() => void ask({ op: "local-test", id: row.id })}>{testing ? "Testing…" : "Test"}</Button>
      {row.cloud ? <i /> : <Button size="icon-sm" variant="ghost-muted" title="Settings" aria-label={`Settings for ${row.name}`} onClick={edit}><GearSixIcon /></Button>}
      {row.external ? <i /> : <Button size="icon-sm" variant="ghost-destructive" title="Delete" aria-label={`Delete ${row.name}`} onClick={remove}><TrashIcon /></Button>}
      <Switch aria-label={`Use ${row.name}${row.quant ? ` ${row.quant}` : ""}`} title={on ? "Turn off" : "Turn on"} checked={on} pending={on && row.state === "loading" ? "turning-on" : undefined} onCheckedChange={turn} />
    </span>
  </div>
    {test && <div className="local-answer" data-problem={!test.ok || undefined} role="status"><p>{test.text}</p>
      {test.ok && <p>{[test.write && `Writes ${test.write.toFixed(1)} tokens a second`, test.read && `reads ${Math.round(test.read)}`].filter(Boolean).join(", ")}</p>}</div>}
  </li>;
}

type Draft = { [key in keyof LocalModelSettings]: string };
const numbers = ["context", "gpuLayers", "parallel", "temperature", "topP", "topK", "minP"] as const;
const styles = [["temperature", "Temperature", "Higher is more varied"], ["topP", "Top P", "Keep the likeliest words up to this share"], ["topK", "Top K", "Keep this many of the likeliest words"], ["minP", "Min P", "Drop words far less likely than the best one"]] as const;
function ModelSettings({ row, machine, ask, close }: { row: LocalModel; machine: LocalMachine; ask: LocalAsk; close: () => void }) {
  const [draft, setDraft] = useState<Draft>(() => Object.fromEntries(Object.entries(row.settings).map(([key, value]) => [key, String(value)])));
  const [problem, setProblem] = useState("");
  const [saving, setSaving] = useState(false);
  const set = (patch: Draft) => setDraft(value => ({ ...value, ...patch }));
  const number = (key: typeof numbers[number]) => draft[key]?.trim() ? Number(draft[key]) : undefined;
  const llama = row.engine === "llama", measured = row.engine !== "strata", vision = draft.vision !== "false", longest = row.shape?.context ?? 262_144;
  // measured with the same rules the engine uses, so the words change while you choose
  const only = llama ? undefined : "f16" as const;
  const now = measured ? fit(row.size, row.shape, machine, { context: number("context"), kv: draft.kv as KvType || only, eyes: vision ? row.eyes : 0, parallel: number("parallel") }) : undefined;
  const automatic = measured ? fit(row.size, row.shape, machine, { kv: only, eyes: vision ? row.eyes : 0, parallel: number("parallel") }) : row.fit;
  const steps = [...new Set([...contextSteps.filter(step => step < longest), Math.min(longest, 262_144), ...(row.settings.context ? [row.settings.context] : [])])].sort((a, b) => b - a);
  async function save(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    const reply = await ask({ op: "local-model-set", id: row.id, settings: { ...Object.fromEntries(numbers.flatMap(key => number(key) === undefined ? [] : [[key, number(key)]])),
      ...(draft.kv ? { kv: draft.kv as KvType } : {}), ...(vision ? {} : { vision: false }), ...(draft.extra?.trim() ? { extra: draft.extra } : {}) } });
    setSaving(false);
    if (reply?.localProblem || !reply) setProblem(reply?.localProblem ?? "The settings were not saved. Try again."); else close();
  }
  return <SettingsDialog open title={row.name} description={[row.quant, bytes(row.size), row.shape && `trained for ${tokens(row.shape.context)}`].filter(Boolean).join(" · ")} close={close} footer={<>
    <Button size="sm" variant="ghost-muted" disabled={!Object.values(draft).some(Boolean)} onClick={() => setDraft({})}>Back to automatic</Button>
    <Button size="sm" type="submit" form="local-model-settings" disabled={saving}>{saving ? "Saving…" : "Save"}</Button></>}>
    <form className="local-form" id="local-model-settings" onSubmit={event => void save(event)}>
      {now && <div className="local-verdict" role="status"><FitMark row={now} machine={machine} /><span>{fitWords(now, machine, row.shape?.moe)}. Needs {memory(now.need)}.</span></div>}
      <div className="local-field"><span>Conversation length<small>How much the model can keep in mind. Longer takes more memory.</small></span>
        <ChoiceSelect aria-label="Conversation length" value={draft.context ?? ""} onValueChange={context => set({ context })}>
          <option value="">Automatic{automatic.context ? ` (${tokens(automatic.context)})` : ""}</option>{steps.map(step => <option key={step} value={step}>{tokens(step)} tokens</option>)}</ChoiceSelect></div>
      {llama && <div className="local-field"><span>Conversation memory<small>Half size is hard to tell from full. Quarter size can lose details in long chats.</small></span>
        <ChoiceSelect aria-label="Conversation memory" value={draft.kv ?? ""} onValueChange={kv => set({ kv })}>
          <option value="">Automatic ({kvTypes[automatic.kv].toLowerCase()})</option>{Object.entries(kvTypes).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</ChoiceSelect></div>}
      {row.vision && row.engine !== "ollama" && <label><span>Read pictures<small>{row.eyes ? `Turn it off to save ${bytes(row.eyes)} of memory.` : "Turn it off to save memory."}</small></span>
        <Switch aria-label="Read pictures" checked={vision} onCheckedChange={on => set({ vision: on ? "" : "false" })} /></label>}
      {row.engine !== "ollama" && <div className="local-field"><span>Answers at once<small>For bots and subagents that work side by side. Each one takes the memory of a whole conversation.</small></span>
        <ChoiceSelect aria-label="Answers at once" value={draft.parallel || "1"} onValueChange={value => set({ parallel: value === "1" ? "" : value })}>{[1, 2, 3, 4].map(count => <option key={count} value={count}>{count}</option>)}</ChoiceSelect></div>}
      {measured && <details open={!!(draft.temperature || draft.topP || draft.topK || draft.minP || draft.gpuLayers || draft.extra) || undefined}><summary>More settings</summary><div>
        {styles.map(([key, label, about]) => <label key={key}><span>{label}<small>{about}</small></span>
          <input type="number" min={0} step={key === "topK" ? 1 : "any"} placeholder="The model’s own" value={draft[key] ?? ""} onChange={event => set({ [key]: event.target.value })} /></label>)}
        <label><span>Layers on the graphics card<small>Automatic measures the free memory at every start.</small></span>
          <input type="number" min={0} max={999} step={1} placeholder="Automatic" value={draft.gpuLayers ?? ""} onChange={event => set({ gpuLayers: event.target.value })} /></label>
        {llama && <label className="local-wide"><span>Engine options<small>One llama-server option a line, like “threads = 6”.</small></span>
          <textarea value={draft.extra ?? ""} spellCheck={false} maxLength={4000} onChange={event => set({ extra: event.target.value })} /></label>}
      </div></details>}
      {problem && <p className="local-problem" role="alert">{problem}</p>}
    </form>
  </SettingsDialog>;
}

function EngineRow({ engine, jobs, ask, children, about }: { engine: LocalEngine; jobs: LocalJob[]; ask: LocalAsk; about: string; children?: ReactNode }) {
  const [build, setBuild] = useState<string>();
  const name = engineNames[engine.id], job = jobs.find(row => row.id === `engine:${engine.id}` && row.state !== "failed");
  const best = engine.builds?.find(row => row.recommended) ?? engine.builds?.[0], chosen = build ?? engine.build ?? best?.id;
  const install = () => void ask({ op: "local-engine", engine: engine.id, action: "install", build: engine.id === "llama" ? chosen : undefined }).then(() => setBuild(undefined));
  const other = engine.installed && engine.id === "llama" && chosen !== engine.build;
  return <li data-setting={`local-${engine.id}`}><div className="local-row">
    <span className="local-copy"><strong>{name} <span>{[engine.version, engine.installed && engine.builds?.find(row => row.id === engine.build)?.name, engine.system && engine.id !== "llama" && "installed outside Ryoni"].filter(Boolean).join(" · ")}</span></strong>
      <small>{engine.running && <><span className="local-state">Running</span> · </>}{engine.devices?.length ? `Uses ${engine.devices.join(" and ")}` : about}{!engine.installed && !!engine.size && ` ${bytes(engine.size)} to download.`}</small>
      {engine.problem && <small data-problem>{engine.problem}</small>}{children}</span>
    <span className="local-actions">
      {!!engine.builds?.length && <ChoiceSelect aria-label="llama.cpp build" value={chosen} onValueChange={setBuild}>
        {engine.builds.map(row => <option key={row.id} value={row.id} data-detail={[row.about, row.size > 0 && bytes(row.size)].filter(Boolean).join(" · ")}>{row.name}{row.recommended ? " (best here)" : ""}</option>)}</ChoiceSelect>}
      {(!engine.installed || engine.update || other) && <Button size="sm" variant={engine.installed ? "outline" : "default"} disabled={!!job || !!engine.builds && !engine.builds.length} onClick={install}>{job ? "Installing…" : other ? "Switch" : engine.installed ? "Update" : "Install"}</Button>}
      {engine.installed && !(engine.system && engine.id !== "llama") && <Button size="icon-sm" variant="ghost-destructive" title={`Remove ${name}`} aria-label={`Remove ${name}`} onClick={() => void ask({ op: "local-engine", engine: engine.id, action: "remove" })}><TrashIcon /></Button>}
    </span>
  </div></li>;
}

const GiB = 1024 ** 3;
function EngineSettings({ local, ask, server }: { local: LocalStatus; ask: LocalAsk; server: ReactNode }) {
  const { settings, engines, jobs, endpoint } = local, set = (patch: Extract<LocalRequest, { op: "local-set" }>["patch"]) => ask({ op: "local-set", patch });
  const [folder, setFolder] = useState<string>();
  const [extra, setExtra] = useState("");
  const [token, setToken] = useState("");
  const [copied, setCopied] = useState("");
  const [shown, setShown] = useState(false);
  const copy = (what: string, text: string) => void navigator.clipboard.writeText(text).then(() => { setCopied(what); setTimeout(() => setCopied(""), 1500); });
  const choices = (now: number, usual: number[]) => [...new Set([...usual, now])].sort((a, b) => a - b);
  const about: Record<LocalEngineId, string> = { llama: "Runs any GGUF model on a graphics card, the processor or both. Start with this one.",
    ollama: "Runs models from Ollama’s own library, and larger ones on Ollama’s servers when you sign in.",
    strata: "Runs models far larger than your graphics memory from a list of its own, by spreading them over the card, system memory and disk." };
  return <>
    <section aria-label="Engines"><div className="settings-section-heading"><h2>Engines</h2><p>The program that runs a model. Ryoni starts it when a chat needs it and stops it afterwards. One engine holds models in memory at a time.</p></div>
      <ul className="local-list">{(["llama", "ollama", "strata"] as const).map(id => {
        const engine = engines.find(row => row.id === id);
        return engine && <EngineRow key={id} engine={engine} jobs={jobs} ask={ask} about={about[id]} />;
      })}</ul></section>
    <section aria-label="Ollama account" data-setting="local-ollama-account"><div className="settings-section-heading"><h2>Ollama account</h2></div><OllamaAccount local={local} ask={ask} /></section>
    <section aria-label="Memory"><div className="settings-section-heading"><h2>Memory</h2></div>
      <SettingsGroup>
        <div className="field settings-row" data-setting="local-idle"><span>Unload when idle<small>Frees the memory after the last answer. The next message loads the model again.</small></span>
          <ChoiceSelect aria-label="Unload when idle" value={settings.idle} onValueChange={value => void set({ idle: Number(value) })}>
            {choices(settings.idle, [0, 2, 5, 10, 30, 60]).map(value => <option key={value} value={value}>{value ? `After ${value} minutes` : "Never"}</option>)}</ChoiceSelect></div>
        <div className="field settings-row" data-setting="local-reserve"><span>Graphics memory to leave free<small>For your desktop, videos and games while a model is loaded.</small></span>
          <ChoiceSelect aria-label="Graphics memory to leave free" value={settings.reserve} onValueChange={value => void set({ reserve: Number(value) })}>
            {choices(settings.reserve, [0, .5, 1, 2, 4].map(value => value * GiB)).map(value => <option key={value} value={value}>{value ? memory(value) : "None"}</option>)}</ChoiceSelect></div>
        <div className="field settings-row" data-setting="local-loaded"><span>Models in memory at once<small>With one, the next model takes the place of the last. Strata always holds one.</small></span>
          <ChoiceSelect aria-label="Models in memory at once" value={settings.loaded} onValueChange={value => void set({ loaded: Number(value) })}>
            {choices(settings.loaded, [1, 2, 3, 4]).map(value => <option key={value} value={value}>{value}</option>)}</ChoiceSelect></div>
      </SettingsGroup></section>
    <section aria-label="Files"><div className="settings-section-heading"><h2>Files</h2></div>
      <SettingsGroup>
        <div className="field settings-row" data-setting="local-folder"><span>Models folder<small>New downloads go here. Removing Ryoni leaves this folder alone.</small></span>
          <form className="local-path" onSubmit={event => { event.preventDefault(); void set({ folder }).then(reply => { if (reply?.local) setFolder(undefined); }); }}>
            <input aria-label="Models folder" value={folder ?? settings.folder} spellCheck={false} onChange={event => setFolder(event.target.value)} />
            {folder !== undefined && folder !== settings.folder && <Button size="sm" type="submit" variant="outline">Use</Button>}</form></div>
        <div className="field settings-row" data-setting="local-folders"><span>Look for models here too<small>Ryoni already finds LM Studio’s models and the Hugging Face cache. It never deletes files from these folders.</small></span>
          <form className="local-path" onSubmit={event => { event.preventDefault(); void set({ folders: [...settings.folders, extra] }).then(reply => { if (reply?.local) setExtra(""); }); }}>
            <input aria-label="Another folder" value={extra} placeholder="/home/you/models" spellCheck={false} onChange={event => setExtra(event.target.value)} />
            <Button size="sm" type="submit" variant="outline" disabled={!extra.trim()}>Add</Button></form></div>
        {settings.folders.map(path => <div className="field settings-row" key={path}><span><small>{path}</small></span>
          <Button size="sm" variant="ghost-muted" aria-label={`Stop looking in ${path}`} onClick={() => void set({ folders: settings.folders.filter(item => item !== path) })}>Remove</Button></div>)}
        <div className="field settings-row" data-setting="local-token"><span>Hugging Face token<small>{settings.hasToken ? "Saved in a private file on this computer." : "Only for models that ask you to accept terms first. Make a read token on huggingface.co."}</small></span>
          {settings.hasToken ? <Button size="sm" variant="ghost-destructive" onClick={() => void set({ token: "" })}>Delete token</Button>
            : <form className="local-path" onSubmit={event => { event.preventDefault(); void set({ token }).then(reply => { if (reply?.local) setToken(""); }); }}>
              <input aria-label="Hugging Face token" type="password" autoComplete="off" placeholder="hf_…" value={token} onChange={event => setToken(event.target.value)} />
              <Button size="sm" type="submit" variant="outline" disabled={!token.trim()}>Save</Button></form>}</div>
      </SettingsGroup></section>
    <section aria-label="Other apps"><div className="settings-section-heading"><h2>Use your models in other apps</h2></div>
      <SettingsGroup>
        <div className="field settings-row" data-setting="local-serve"><span>Keep llama.cpp running<small>An OpenAI-compatible address on this computer, with every llama.cpp model above. Nothing outside this computer can reach it.</small></span>
          <Switch aria-label="Keep llama.cpp running" checked={settings.serve} onCheckedChange={serve => void set({ serve })} /></div>
        {settings.serve && endpoint && <dl className="local-endpoint">
          <div><dt>Base URL</dt><dd><code>{endpoint.url}</code><Button size="icon-xs" variant="ghost-muted" aria-label="Copy base URL" onClick={() => copy("url", endpoint.url)}>{copied === "url" ? <CheckIcon /> : <CopyIcon />}</Button></dd></div>
          <div><dt>API key</dt><dd><code>{shown ? endpoint.key : "sk-ryoni-••••••••"}</code><Button size="sm" variant="ghost-muted" onClick={() => setShown(!shown)}>{shown ? "Hide" : "Show"}</Button>
            <Button size="icon-xs" variant="ghost-muted" aria-label="Copy API key" onClick={() => copy("key", endpoint.key)}>{copied === "key" ? <CheckIcon /> : <CopyIcon />}</Button></dd></div>
        </dl>}
      </SettingsGroup></section>
    {server}
  </>;
}

export function LocalModels({ call, view, onView }: { call: EngineCall; view?: LocalView; onView: (view: LocalView) => void }) {
  const { harnesses, request } = useHarnesses(call);
  const ryoni = harnesses.find(row => row.id === "ryoni");
  const [local, setLocal] = useState<LocalStatus>();
  const [problem, setProblem] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [editing, setEditing] = useState<string>();
  const [deleting, setDeleting] = useState<LocalModel>();
  const offered = useRef<string>(undefined);
  const opening = useRef<LocalView>(undefined);

  const ask = useCallback<LocalAsk>(async request => {
    const reply = await call(request).catch(() => undefined);
    if (reply?.local) setLocal(reply.local);
    // the regular look at the state must not wipe what the last button said
    if (request.op !== "local" || !reply) setProblem(reply ? reply.localProblem ?? "" : "Ryoni did not answer. Trying again.");
    else setProblem(text => text.startsWith("Ryoni did not answer") ? "" : text);
    return reply;
  }, [call]);

  const quick = !!local && (local.jobs.some(job => job.state === "running" || job.state === "checking") || local.models.some(row => row.state === "loading" || row.test === "running") || !!local.account?.url);
  useEffect(() => { void ask({ op: "local", refresh: true }); }, [ask]);
  useEffect(() => {
    const timer = setInterval(() => { if (!document.hidden) void ask({ op: "local" }); }, quick ? 1000 : 2500);
    return () => clearInterval(timer);
  }, [ask, quick]);
  // a model that came or went belongs in every open model menu
  const names = local && `${local.engines.map(engine => engine.installed)}${local.account?.name}${local.models.map(row => `${row.id}${row.fit.context}${!!row.off}`)}${local.pick}`;
  useEffect(() => {
    if (names === undefined) return;
    if (offered.current !== undefined && offered.current !== names) void request({ op: "harnesses" });
    offered.current = names;
  }, [names, request]);

  if (!local) return problem ? <p className="local-problem" role="alert">{problem}</p> : <SettingsSkeleton />;
  // decided once: the first download must not turn the page away from the list it was started in
  opening.current ??= local.models.length || local.jobs.length ? "models" : "find";
  const shown = view ?? opening.current, edited = local.models.find(row => row.id === editing), picked = local.models.find(row => row.id === local.pick);
  const connect: Parameters<typeof RyoniConnections>[0]["change"] = async action => { setConnecting(true); const ok = await request(action).catch(() => false); setConnecting(false); return ok; };
  const server = ryoni && <section aria-label="A server you run" data-setting="local-server"><div className="settings-section-heading"><h2>A server you already run</h2><p>LM Studio, vLLM or any other OpenAI-compatible server on this computer. Ryoni finds a running Ollama by itself.</p></div>
    <SettingsGroup className="local-server"><RyoniConnections entry={{ id: "local", name: "Local server", key: false, models: 0, source: "ryoni", connected: !!ryoni.connections?.includes("local") }} row={ryoni} busy={connecting} call={call} change={connect} refresh={() => void request({ op: "harnesses" })} /></SettingsGroup></section>;

  return <div className="local">
    <Machine local={local} />
    <Jobs jobs={local.jobs} ask={ask} />
    {problem && <p className="local-problem" role="alert">{problem}</p>}
    <Tabs value={shown} onValueChange={value => onView(value as LocalView)}>
      <TabsList className="settings-subtabs" aria-label="Local model pages">
        <TabsTrigger value="models">Your models{local.models.length ? ` (${local.models.length})` : ""}</TabsTrigger>
        <TabsTrigger value="find">Find models</TabsTrigger>
        <TabsTrigger value="engine">Engine and settings</TabsTrigger>
      </TabsList>
      <TabsContent value="models" className="settings-fields" data-setting="local-models">
        {local.models.length ? <>
          <p className="local-note">Models that are on show in every chat’s model menu and load when a chat uses them. Turn one off to free its memory and keep it out of chats.</p>
          {local.engines.filter(engine => !engine.installed && local.models.some(row => row.engine === engine.id)).map(({ id }) => <p className="local-note" key={id}>Some of these need the {engineNames[id]} engine. <button type="button" className="local-link" onClick={() => onView("engine")}>Install it</button></p>)}
          <SettingsGroup><div className="field settings-row" data-setting="local-pick"><span>Ryoni Local uses<small>Ryoni Local is one name in the model menu for the model you choose here. It always runs on this computer.</small></span>
            <ChoiceSelect aria-label="Model for Ryoni Local" value={local.settings.pick ?? ""} onValueChange={pick => void ask({ op: "local-set", patch: { pick } })}>
              <option value="">{picked && !local.settings.pick ? `Automatic: ${picked.name}` : "Automatic"}</option>
              {local.models.filter(row => !row.cloud && (!row.off || row.id === local.settings.pick)).map(row => <option key={row.id} value={row.id}>{[row.name, row.engine !== "ollama" && row.quant].filter(Boolean).join(" ")}</option>)}</ChoiceSelect></div></SettingsGroup>
          <ul className="local-list" aria-label="Your models">{local.models.map(row => <ModelRow key={row.id} row={row} machine={local.machine} ask={ask} signedIn={!!local.account?.name} edit={() => setEditing(row.id)} remove={() => setDeleting(row)} />)}</ul>
        </> : <p className="local-note">No models here yet. <button type="button" className="local-link" onClick={() => onView("find")}>Find one that fits this computer</button></p>}
      </TabsContent>
      <TabsContent value="find" className="settings-fields"><LocalFind local={local} ask={ask} openEngine={() => onView("engine")} /></TabsContent>
      <TabsContent value="engine" className="settings-fields"><EngineSettings local={local} ask={ask} server={server} /></TabsContent>
    </Tabs>
    {edited && <ModelSettings key={edited.id} row={edited} machine={local.machine} ask={ask} close={() => setEditing(undefined)} />}
    {deleting && <SettingsDialog open title={`Delete ${deleting.name}${deleting.quant ? ` ${deleting.quant}` : ""}?`} description={deleting.cloud ? "It leaves your list. You can add it again later."
      : `This frees ${bytes(deleting.size)}. You can download it again later.${deleting.engine === "ollama" && local.engines.some(row => row.id === "ollama" && row.system) ? " It goes from every app that uses this Ollama." : ""}`} close={() => setDeleting(undefined)} footer={<>
      <Button size="sm" variant="ghost-muted" onClick={() => setDeleting(undefined)}>Cancel</Button>
      <Button size="sm" variant="destructive" onClick={() => { void ask({ op: "local-model", id: deleting.id, action: "delete" }); setDeleting(undefined); }}>Delete model</Button></>}>{null}</SettingsDialog>}
  </div>;
}
