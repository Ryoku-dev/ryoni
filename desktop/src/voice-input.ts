import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { SpeechProfile } from "./model";
import type { VoiceOptions } from "../electron/voice.mjs";
import type { CloudVoiceProvider } from "../electron/cloud-voice.mjs";
import { removeSpeechFillerWords } from "./speech-filler-words";
import { applyVoiceDictionary } from "./voice-project-dictionary";

export type VoicePreferences = Omit<VoiceOptions, "environmentId" | "cloudModel"> & Partial<SpeechProfile> & {
  enabled: boolean; microphone?: string; shortcut: "toggle" | "hold"; dictionary?: string; removeFillers?: boolean;
  cloudModels?: Partial<Record<CloudVoiceProvider, string>>;
};
const preferenceKey = "ryoni.voice.v1";
const defaults: VoicePreferences = { enabled: false, device: "auto", shortcut: "toggle", trimSilence: true };
const subscribers = new Set<() => void>();
let preferences = defaults;
try {
  const saved = JSON.parse(localStorage.getItem(preferenceKey) ?? "null") as VoicePreferences | null;
  if (saved) preferences = { ...defaults, ...saved };
} catch { /* Keep defaults if local storage is unavailable. */ }

export function updateVoicePreferences(next: Partial<VoicePreferences>) {
  preferences = { ...preferences, ...next };
  try { localStorage.setItem(preferenceKey, JSON.stringify(preferences)); } catch { /* Keep the preferences in this window. */ }
  for (const notify of subscribers) notify();
}

function subscribe(notify: () => void) { subscribers.add(notify); return () => { subscribers.delete(notify); }; }
export function useVoicePreferences() { return useSyncExternalStore(subscribe, () => preferences, () => defaults); }

export type VoicePhase = "idle" | "starting" | "recording" | "transcribing";
const maxDuration = 300_000;
let owner: string | undefined;

export function voiceTranslationModel(model?: string) {
  return !!model?.startsWith("whisper:") && !/\.en(?:[.-]|$)/i.test(model);
}

type Take = {
  id: string;
  stream?: MediaStream;
  recorder?: MediaRecorder;
  context?: AudioContext;
  monitor?: number;
  timeout?: number;
  finishRequested?: boolean;
  receive: (text?: string) => void;
};

function releaseMicrophone(take: Take) {
  if (take.monitor !== undefined) window.clearInterval(take.monitor);
  if (take.timeout !== undefined) window.clearTimeout(take.timeout);
  take.stream?.getTracks().forEach(track => track.stop());
  if (take.context?.state !== "closed") void take.context?.close().catch(() => undefined);
}

export function microphoneError(error: unknown) {
  if (error instanceof DOMException) {
    if (error.name === "NotAllowedError") return "Microphone access was denied.";
    if (error.name === "NotFoundError" || error.name === "OverconstrainedError") return "The selected microphone is unavailable. Try the system default in Voice settings.";
    if (error.name === "NotReadableError") return "The microphone could not be started. Check that it is available.";
  }
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/^Error invoking remote method '[^']+': Error: /, "");
}

type Loopback = { receive: (file: Blob) => void };
type CapturePreferences = VoicePreferences & { projectDictionary?: string };

export function cleanTranscript(text: string, prefs: CapturePreferences, translated?: boolean) {
  const corrected = applyVoiceDictionary(text, prefs.dictionary, prefs.projectDictionary);
  return prefs.removeFillers ? removeSpeechFillerWords(corrected, translated ? "en" : prefs.language) : corrected.trim();
}

export function useVoiceCapture(prefs: CapturePreferences) {
  const [phase, setPhase] = useState<VoicePhase>("idle");
  const [level, setLevel] = useState({ value: 0 });
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState("");
  const take = useRef<Take | null>(null);

  const discard = useCallback(() => {
    const recording = take.current;
    if (!recording) return;
    take.current = null;
    if (owner === recording.id) owner = undefined;
    if (recording.recorder?.state === "recording") recording.recorder.stop();
    releaseMicrophone(recording);
    void window.ryoni?.voiceCancel(recording.id).catch(() => undefined);
    recording.receive();
  }, []);

  useEffect(() => discard, [discard]);

  const cancel = useCallback(() => {
    discard();
    setError("");
    setPhase("idle");
  }, [discard]);

  const finish = useCallback(() => {
    const recording = take.current;
    if (!recording) return false;
    recording.finishRequested = true;
    if (recording.recorder?.state === "recording") recording.recorder.stop();
    return true;
  }, []);

  const begin = useCallback(async (receive: Take["receive"], loopback?: Loopback) => {
    if (take.current || owner) { receive(); return; }
    const bridge = window.ryoni;
    if (!bridge || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setError("Microphone recording is available in the Ryoni desktop app.");
      receive();
      return;
    }
    const recording: Take = { id: crypto.randomUUID(), receive };
    take.current = recording;
    owner = recording.id;
    setPhase("starting");
    setElapsed(0);
    setLevel({ value: 0 });
    setError("");

    function fail(error?: unknown, text?: string) {
      if (take.current !== recording) return;
      if (error) setError(microphoneError(error));
      take.current = null;
      owner = undefined;
      releaseMicrophone(recording);
      setPhase("idle");
      receive(text);
    }

    try {
      const destination = prefs.destination ?? "local";
      const options: VoiceOptions = { destination, model: prefs.model, device: prefs.device, language: prefs.language, trimSilence: prefs.trimSilence };
      if (!loopback && prefs.translate && destination === "local") {
        const model = prefs.model ?? (await bridge.voiceStatus()).activeModel;
        options.translate = voiceTranslationModel(model);
      }
      if (!loopback && destination === "environment") {
        const status = await bridge.voiceRemoteStatus(prefs.environmentModelPath);
        if (!status.ready || !status.environmentId) throw new Error(status.detail || "Connect a speech-ready SSH environment in Voice settings.");
        options.environmentId = status.environmentId;
        options.environmentModelPath = prefs.environmentModelPath;
        options.translate = prefs.translate === true && status.engine === "whisper" && voiceTranslationModel(`whisper:${prefs.environmentModelPath ?? ""}`);
      } else if (!loopback && destination !== "local" && destination !== "environment") {
        const credential = await bridge.voiceCloudCredential(destination);
        if (!credential.available) throw new Error("Add the selected speech provider's API key in Voice settings.");
        options.cloudModel = prefs.cloudModels?.[destination];
      }
      if (take.current !== recording || recording.finishRequested) { fail(); return; }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, ...(prefs.microphone ? { deviceId: { exact: prefs.microphone } } : {}) },
      });
      recording.stream = stream;
      if (take.current !== recording || recording.finishRequested) {
        releaseMicrophone(recording);
        fail();
        return;
      }
      const mimeType = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus"].find(type => MediaRecorder.isTypeSupported(type));
      const recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 48_000 });
      recording.recorder = recorder;
      const chunks: Blob[] = [];
      recorder.addEventListener("dataavailable", event => { if (event.data.size) chunks.push(event.data); });
      recorder.addEventListener("error", () => fail(new Error("The microphone stopped recording.")));
      recorder.addEventListener("stop", async () => {
        if (take.current !== recording) return;
        releaseMicrophone(recording);
        const file = new Blob(chunks, { type: recorder.mimeType });
        if (loopback) {
          if (file.size) loopback.receive(file);
          fail();
          return;
        }
        setPhase("transcribing");
        try {
          const bytes = await file.arrayBuffer();
          if (take.current !== recording) return;
          const raw = await bridge.voiceTranscribe(recording.id, bytes, options);
          const text = raw && cleanTranscript(raw, prefs, options.translate);
          if (!text) { fail(new Error("No speech recognized. Check your microphone level and try again.")); return; }
          fail(undefined, text);
        } catch (error) { fail(error); }
      }, { once: true });
      recorder.start(250);
      setPhase("recording");
      const start = performance.now();
      recording.timeout = window.setTimeout(finish, loopback ? 10_000 : maxDuration);
      try {
        const context = new AudioContext();
        recording.context = context;
        const analyser = context.createAnalyser();
        context.createMediaStreamSource(stream).connect(analyser);
        analyser.fftSize = 512;
        const samples = new Uint8Array(analyser.fftSize);
        void context.resume().catch(() => undefined);
        recording.monitor = window.setInterval(() => {
          analyser.getByteTimeDomainData(samples);
          const rms = Math.sqrt(samples.reduce((sum, sample) => sum + ((sample - 128) / 128) ** 2, 0) / samples.length);
          setLevel({ value: Math.min(1, rms * 4) });
          setElapsed(Math.floor((performance.now() - start) / 1000));
        }, 70);
      } catch { /* Dictation can still record without the waveform. */ }
    } catch (error) { fail(error); }
  }, [finish, prefs]);

  return { phase, error, level, elapsed, begin, finish, cancel };
}
