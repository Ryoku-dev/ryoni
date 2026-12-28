import { ArrowClockwiseIcon, CaretDownIcon, DownloadSimpleIcon, FolderOpenIcon, MicrophoneIcon, PauseIcon, PlayIcon, WaveformIcon } from "@phosphor-icons/react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { RemoteVoiceStatus, VoiceDestination, VoiceStatus } from "../../electron/voice.mjs";
import type { CloudVoiceProvider } from "../../electron/cloud-voice.mjs";
import { Button } from "../ui/button";
import { ChoiceSelect } from "../ui/choice-select";
import { SettingsGroup } from "../ui/settings-group";
import { Switch } from "../ui/switch";
import { updateVoicePreferences, useVoiceCapture, useVoicePreferences, voiceTranslationModel } from "../voice-input";
import { Confirmed } from "../vision/settings-parts";
import { VoiceTake } from "./voice-composer-control";
import { SpokenReplies } from "./spoken-replies";
import { VoiceProjectDictionary } from "./voice-project-dictionary";
import { CloudVoiceSettings, cloudVoiceLabels } from "./cloud-voice-settings";

const languages = [["en", "English"], ["es", "Spanish"], ["fr", "French"], ["de", "German"], ["it", "Italian"], ["pt", "Portuguese"], ["ja", "Japanese"], ["zh", "Chinese"],
  ["ar", "Arabic"], ["hi", "Hindi"], ["ko", "Korean"], ["ru", "Russian"]];

function VoicePlayback({ source }: { source: string }) {
  const player = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  return <div className="field settings-row">
    <span>Microphone sample<small>{unavailable ? "Playback is unavailable for this recording." : "Listen to what your microphone captured."}</small></span>
    <audio ref={player} src={source} preload="auto" aria-label="Microphone test playback" onError={() => setUnavailable(true)}
      onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)} />
    <Button size="sm" variant="outline" disabled={unavailable} onClick={() => {
      const audio = player.current;
      if (!audio) return;
      if (audio.paused) void audio.play().catch(() => setUnavailable(true));
      else audio.pause();
    }}>{playing ? <><PauseIcon /> Pause</> : <><PlayIcon /> Play sample</>}</Button>
  </div>;
}

export function VoiceSettings({ project, projects }: { project?: string; projects?: string[] }) {
  const prefs = useVoicePreferences();
  const capture = useVoiceCapture({ ...prefs, dictionary: undefined, removeFillers: false });
  const destination = prefs.destination ?? "local";
  const cloud = destination !== "local" && destination !== "environment" ? destination : undefined;
  const [status, setStatus] = useState<VoiceStatus>();
  const [remote, setRemote] = useState<RemoteVoiceStatus>();
  const [cloudReady, setCloudReady] = useState<{ provider: CloudVoiceProvider; ready: boolean }>();
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [test, setTest] = useState("");
  const [audio, setAudio] = useState<string>();
  const [testMode, setTestMode] = useState<"mic" | "model">("model");
  const [error, setError] = useState("");
  const [download, setDownload] = useState<{ id: string; model: string; progress?: number }>();
  const [remotePath, setRemotePath] = useState(prefs.environmentModelPath ?? "");
  const job = useRef<string>(undefined);
  const check = useCallback(async () => {
    setError("");
    try { setStatus(await window.ryoni?.voiceStatus()); }
    catch { setError("Could not check the local speech engine."); }
  }, []);
  const checkRemote = useCallback(async (path?: string) => {
    setError("");
    setRemote(undefined);
    try { setRemote(await window.ryoni?.voiceRemoteStatus(path)); }
    catch { setError("Could not check speech recognition on the connected SSH environment."); }
  }, []);
  const markCloudReady = useCallback((provider: CloudVoiceProvider, ready: boolean) => setCloudReady({ provider, ready }), []);
  const microphones = useCallback(() => {
    void navigator.mediaDevices?.enumerateDevices().then(list => setDevices(list.filter(device => device.kind === "audioinput" && device.deviceId && device.deviceId !== "default")), () => setDevices([]));
  }, []);

  useEffect(() => { void check(); }, [check]);
  useEffect(() => {
    if (destination === "environment") void checkRemote(prefs.environmentModelPath);
  }, [checkRemote, destination, prefs.environmentModelPath]);
  useEffect(() => () => { if (audio) URL.revokeObjectURL(audio); }, [audio]);
  useEffect(() => {
    microphones();
    navigator.mediaDevices?.addEventListener("devicechange", microphones);
    const unsubscribe = window.ryoni?.onVoiceDownload((id, progress) => {
      setDownload(current => current?.id === id ? { ...current, progress } : current);
    });
    return () => {
      navigator.mediaDevices?.removeEventListener("devicechange", microphones);
      unsubscribe?.();
      if (job.current) void window.ryoni?.voiceCancel(job.current).catch(() => undefined);
      job.current = undefined;
    };
  }, [microphones]);
  useEffect(() => { if (capture.phase === "recording") microphones(); }, [capture.phase, microphones]);
  useEffect(() => {
    if (capture.phase === "idle") return;
    function keydown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      capture.cancel();
    }
    document.addEventListener("keydown", keydown, true);
    return () => document.removeEventListener("keydown", keydown, true);
  }, [capture.phase, capture.cancel]);

  async function install(model: string) {
    if (!window.ryoni || job.current) return;
    const id = crypto.randomUUID();
    job.current = id;
    setError("");
    setDownload({ id, model });
    try {
      const installed = await window.ryoni.voiceInstall(id, model);
      if (job.current !== id || !installed) return;
      setStatus(installed);
      updateVoicePreferences({ model: installed.selected ?? model });
    } catch (error) {
      if (job.current === id) setError(error instanceof Error
        ? error.message.replace(/^Error invoking remote method '[^']+': Error: /, "") : "Could not prepare the speech model.");
    } finally {
      if (job.current === id) { setDownload(undefined); job.current = undefined; }
    }
  }

  async function installRemote() {
    const bridge = window.ryoni;
    if (!bridge || job.current) return;
    const id = crypto.randomUUID();
    job.current = id;
    setDownload({ id, model: "remote:whisper" });
    setError("");
    try {
      const installed = await bridge.voiceRemoteInstall(id);
      if (job.current === id && installed) setRemote(installed);
    } catch (error) {
      if (job.current === id) setError(error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': Error: /, "") : "Could not prepare the remote speech model.");
    } finally {
      if (job.current === id) { job.current = undefined; setDownload(undefined); }
    }
  }

  function cancelDownload() {
    const id = job.current;
    if (!id) return;
    job.current = undefined;
    setDownload(undefined);
    void window.ryoni?.voiceCancel(id).catch(() => undefined);
  }

  const localDefault = status?.models.find(model => model.id === status.activeModel);
  const installed = status?.models.filter(model => model.installed) ?? [];
  const model = installed.find(candidate => candidate.id === prefs.model) ?? localDefault;
  const canTranslate = destination === "environment" ? remote?.engine === "whisper" && voiceTranslationModel(`whisper:${prefs.environmentModelPath ?? ""}`)
    : destination === "local" && voiceTranslationModel(model?.id);
  const downloadable = status?.models.filter(model => !model.installed && !model.id.startsWith("whisper:file:")) ?? [];
  const ready = cloud ? cloudReady?.provider === cloud && cloudReady.ready : destination === "environment" ? remote?.ready : status?.ready;
  return <>
    <section className="voice-settings-section" aria-label="Voice input preferences">
      <SettingsGroup>
        <div className="field settings-row" data-setting="dictation">
          <label htmlFor="voice-enabled">Dictation in chat<small>Review and edit the transcript before sending.</small></label>
          <Switch id="voice-enabled" checked={prefs.enabled} disabled={!window.ryoni} onCheckedChange={enabled => updateVoicePreferences({ enabled })} />
        </div>
        <label className="field settings-row" data-setting="transcription">
          <span>Transcribe with<small>{cloud ? `Recordings go to ${cloudVoiceLabels[cloud]}. Provider charges and retention policies may apply.`
            : destination === "environment" ? "Recordings go to the connected SSH host for local transcription there."
              : "Recordings stay on this desktop."}</small></span>
          <ChoiceSelect aria-label="Transcribe with" value={destination} disabled={capture.phase !== "idle" || !!download} onValueChange={value => {
            setError(""); setTest(""); setCloudReady(undefined); updateVoicePreferences({ destination: value as VoiceDestination });
          }}>
            <option value="local">On this device</option><option value="environment">Connected SSH environment</option>
            {Object.entries(cloudVoiceLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </ChoiceSelect>
        </label>
      </SettingsGroup>
    </section>
    <SpokenReplies />
    <section className="voice-settings-section" aria-labelledby="voice-model-heading">
      <h3 id="voice-model-heading">Speech recognition</h3>
      <SettingsGroup>
        {destination === "local" && <><div className="field settings-row">
          <span>On this device<small>{status ? status.reason ?? "Audio is transcribed on this device." : window.ryoni ? "Checking local speech recognition…" : "Open the Ryoni desktop app to use dictation."}</small></span>
          <Button size="sm" variant="outline" onClick={() => void check()} disabled={!window.ryoni}><ArrowClockwiseIcon /> Refresh</Button>
        </div>
        <label className="field settings-row">
          <span>Speech model</span>
          <ChoiceSelect aria-label="Speech model" disabled={!status?.ready} value={installed.some(candidate => candidate.id === prefs.model) ? prefs.model : "default"}
            onValueChange={model => updateVoicePreferences({ model: model === "default" ? undefined : model })}>
            <option value="default">{localDefault ? `Default · ${localDefault.label}` : "Default model"}</option>
            {installed.map(model => <option value={model.id} key={model.id}>{model.label}</option>)}
          </ChoiceSelect>
        </label>
        {installed.map(model => <div key={model.id} className="field settings-row" data-model={model.id}>
          <span>{model.label}<small>{[model.detail, model.size].filter(Boolean).join(" · ") || "On this computer"}</small></span>
          <Confirmed label="Remove" title={`Remove ${model.label}?`} description={model.id.startsWith("whisper:file:")
            ? "Ryoni's copy is deleted. The file you imported it from stays." : "Its file is deleted. Everything that uses it on this computer needs another one, or a new download."}
            disabled={!!download || capture.phase !== "idle"} run={async () => {
              setStatus(await window.ryoni!.voiceRemove(model.id));
              if (prefs.model === model.id) updateVoicePreferences({ model: undefined });
            }} />
        </div>)}</>}
        {cloud && <CloudVoiceSettings key={cloud} provider={cloud} model={prefs.cloudModels?.[cloud]} onReady={markCloudReady}
          selectModel={model => updateVoicePreferences({ cloudModels: { ...prefs.cloudModels, [cloud]: model } })} />}
        {destination === "environment" && <>
          <div className="field settings-row">
            <span>{remote?.host ?? "SSH environment"}<small>{remote?.detail ?? (remote?.ready ? "Speech recognition is ready on this host." : "Checking the active SSH environment…")}</small></span>
            <Button size="sm" variant="outline" disabled={!window.ryoni || !!download} onClick={() => void checkRemote(prefs.environmentModelPath)}><ArrowClockwiseIcon /> Refresh</Button>
          </div>
          <label className="field settings-row voice-remote-path" htmlFor="voice-remote-model">
            <span>Remote model path<small>Leave blank to use a model installed on the host.</small></span>
            <input id="voice-remote-model" maxLength={4096} value={remotePath} placeholder="Host default" disabled={!!download}
              onChange={event => setRemotePath(event.target.value)} onBlur={() => updateVoicePreferences({ environmentModelPath: remotePath.trim() || undefined })}
              onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); } }} />
          </label>
          {remote?.canInstall && <div className="field settings-row">
            <span>Whisper Tiny<small>Download the model onto the connected host.</small></span>
            {download?.model === "remote:whisper" ? <div className="voice-download"><progress aria-label="Downloading Whisper Tiny on the SSH host" />
              <Button size="xs" variant="ghost-muted" onClick={cancelDownload}>Cancel</Button></div> :
              <Button size="sm" variant="outline" disabled={!!download} onClick={() => void installRemote()}><DownloadSimpleIcon /> Download Whisper Tiny</Button>}
          </div>}
        </>}
        <label className="field settings-row" data-setting="voice-language">
          <span>Language<small>Available languages depend on the speech model.</small></span>
          <ChoiceSelect aria-label="Speech language" value={prefs.language ?? "auto"} onValueChange={language => updateVoicePreferences({ language: language === "auto" ? undefined : language })}>
            <option value="auto">Model default</option>{languages.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </ChoiceSelect>
        </label>
        {canTranslate && <div className="field settings-row">
          <label htmlFor="voice-translate">Translate to English<small>Keep the spoken language setting and write the transcript in English.</small></label>
          <Switch id="voice-translate" checked={prefs.translate === true} onCheckedChange={translate => updateVoicePreferences({ translate })} />
        </div>}
        <label className="field voice-dictionary settings-row" htmlFor="voice-dictionary">
          <span>Your dictionary<small>One correction per line. Enter what you say, an equals sign, and the preferred spelling.</small></span>
          <textarea id="voice-dictionary" rows={2} maxLength={4000} value={prefs.dictionary ?? ""}
            placeholder="prowl engine = Prowl Engine" onChange={event => updateVoicePreferences({ dictionary: event.target.value })} />
        </label>
        <VoiceProjectDictionary project={project} projects={projects} />
      </SettingsGroup>
    </section>
    <section className="voice-settings-section" aria-labelledby="voice-mic-heading">
      <h3 id="voice-mic-heading">Microphone</h3>
      <SettingsGroup>
        <label className="field settings-row" data-setting="voice-input">
          <span>Input device</span>
          <ChoiceSelect aria-label="Dictation microphone" value={prefs.microphone ?? "default"} onValueChange={microphone => updateVoicePreferences({ microphone: microphone === "default" ? undefined : microphone })}>
            <option value="default">System default</option>
            {prefs.microphone && !devices.some(device => device.deviceId === prefs.microphone) && <option value={prefs.microphone}>Previously selected microphone</option>}
            {devices.map((device, index) => <option key={device.deviceId} value={device.deviceId}>{device.label || `Microphone ${index + 1}`}</option>)}
          </ChoiceSelect>
        </label>
        <div className="field settings-row" data-setting="test-microphone">
          <span>Test microphone<small>Record up to 10 seconds and play it back.</small></span>
          {capture.phase !== "idle" && testMode === "mic" ? <VoiceTake capture={capture} />
            : <Button size="sm" variant="outline" disabled={!window.ryoni || capture.phase !== "idle"} onClick={() => {
              setAudio(undefined);
              setTestMode("mic");
              void capture.begin(() => undefined, { receive: file => setAudio(URL.createObjectURL(file)) });
            }}><WaveformIcon /> Test microphone</Button>}
        </div>
        {audio && <VoicePlayback key={audio} source={audio} />}
        <div className="field settings-row">
          <span>Test speech model<small>Say a short sentence and review the raw transcript.</small></span>
          {capture.phase !== "idle" && testMode === "model" ? <VoiceTake capture={capture} />
            : <Button size="sm" variant="outline" disabled={!ready || capture.phase !== "idle"} onClick={() => {
            setTest("");
            setTestMode("model");
            void capture.begin(text => setTest(text ?? ""));
          }}><MicrophoneIcon /> Test dictation</Button>}
        </div>
        {test && <output className="voice-test-output" aria-live="polite">{test}</output>}
      </SettingsGroup>
    </section>
    {destination === "local" && (!!downloadable.length || status?.whisper) && <section className="voice-settings-section" aria-labelledby="voice-download-heading">
      <h3 id="voice-download-heading">Available models</h3>
      <SettingsGroup>
        {downloadable.map(model => <div key={model.id} className="field settings-row">
          <span>{model.label}<small>{[model.size, model.detail].filter(Boolean).join(" · ")}</small></span>
          {download?.model === model.id ? <div className="voice-download">
            <progress aria-label={`Download ${model.label}`} max={100} value={download.progress} />
            <Button size="xs" variant="ghost-muted" onClick={cancelDownload}>Cancel</Button>
          </div> : <Button size="sm" variant="outline" disabled={!!download} onClick={() => void install(model.id)}><DownloadSimpleIcon /> Download</Button>}
        </div>)}
        {status?.whisper && <div className="field settings-row">
          <span>Whisper GGML file<small>Use a downloaded Whisper.cpp model.</small></span>
          <Button size="sm" variant="outline" disabled={!!download} onClick={() => void install("whisper:import")}><FolderOpenIcon /> Import model</Button>
        </div>}
      </SettingsGroup>
    </section>}
    <details className="voice-advanced voice-settings-section">
      <summary><CaretDownIcon /> Advanced</summary>
      <SettingsGroup>
        {!cloud && <label className="field settings-row">
          <span>Processing device<small>{destination === "local" && status?.gpu ? `GPU backend · ${status.gpu}` : "Auto uses available acceleration."}</small></span>
          <ChoiceSelect aria-label="Voice processing device" value={prefs.device === "gpu" && destination === "local" && !status?.gpu ? "auto" : prefs.device} onValueChange={device => updateVoicePreferences({ device: device === "cpu" || device === "gpu" ? device : "auto" })}>
            <option value="auto">Auto</option><option value="cpu">CPU</option><option value="gpu" disabled={destination === "local" && !status?.gpu}>GPU</option>
          </ChoiceSelect>
        </label>}
        <label className="field settings-row">
          <span>Keyboard shortcut<small><kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>D</kbd></small></span>
          <ChoiceSelect aria-label="Dictation shortcut behavior" value={prefs.shortcut} onValueChange={shortcut => updateVoicePreferences({ shortcut: shortcut === "hold" ? "hold" : "toggle" })}>
            <option value="toggle">Press to start or stop</option><option value="hold">Hold to record</option>
          </ChoiceSelect>
        </label>
        <div className="field settings-row">
          <label htmlFor="voice-trim">Trim silence<small>Remove pauses at the start and end of a recording.</small></label>
          <Switch id="voice-trim" checked={!!prefs.trimSilence} onCheckedChange={trimSilence => updateVoicePreferences({ trimSilence })} />
        </div>
        <div className="field settings-row">
          <label htmlFor="voice-fillers">Remove filler words<small>Skip hesitations like um and uh in chat drafts.</small></label>
          <Switch id="voice-fillers" checked={!!prefs.removeFillers} onCheckedChange={removeFillers => updateVoicePreferences({ removeFillers })} />
        </div>
      </SettingsGroup>
    </details>
    {(error || capture.error) && <p className="voice-settings-error" role="alert">{error || capture.error}</p>}
  </>;
}
