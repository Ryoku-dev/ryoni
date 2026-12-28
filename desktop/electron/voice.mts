import { execFile, spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, link, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { ipcMain, type IpcMainInvokeEvent } from "electron";
import { downloadWhisper, importWhisper, transcribeWithWhisper, whisperModels } from "./whisper-voice.mjs";
import { isCloudVoiceProvider, listCloudVoiceModels, transcribeCloud, type CloudVoiceProvider } from "./cloud-voice.mjs";
import { cloudVoiceCredential, getCloudVoiceKey, setCloudVoiceCredential } from "./voice-credentials.mjs";
import { signInToOpenRouter } from "./openrouter-voice-sign-in.mjs";
import { canReadAloud, speechWave } from "./read-aloud.mjs";
import { ryokuHere } from "./ryoku.mjs";

export type VoiceModel = { id: string; label: string; detail?: string; size?: string; installed: boolean };
export type VoiceStatus = { ready: boolean; reason?: string; activeModel?: string; gpu?: string; engine?: "ryoku" | "whisper"; models: VoiceModel[]; whisper?: boolean; selected?: string };
export type VoiceDevice = "auto" | "cpu" | "gpu";
export type VoiceDestination = "local" | "environment" | CloudVoiceProvider;
export type VoiceOptions = {
  model?: string; device: VoiceDevice; language?: string; trimSilence?: boolean; translate?: boolean;
  destination?: VoiceDestination; cloudModel?: string; environmentModelPath?: string; environmentId?: string;
};
export type RemoteVoiceStatus = { environmentId?: string; host?: string; ready: boolean; detail?: string; canInstall?: boolean; engine?: "ryoku" | "whisper" };
export type RemoteVoiceBackend = {
  status(modelPath?: string): Promise<RemoteVoiceStatus>;
  transcribe(bytes: ArrayBuffer, options: VoiceOptions, signal: AbortSignal): Promise<string>;
  install?(signal: AbortSignal): Promise<RemoteVoiceStatus>;
};

type Inventory = { model?: string; gpu?: string; models?: (VoiceModel & { path?: string })[] };
const exec = promisify(execFile);
const audioLimit = 18 * 1024 * 1024;

async function nativeInventory(): Promise<Inventory | undefined> {
  if (!ryokuHere()) return undefined;
  try { await exec("ryoku-dictate", ["--version"], { timeout: 3000 }); }
  catch { return undefined; }
  try {
    const { stdout } = await exec("ryoku-hub", ["dictation", "get"], { timeout: 3000 });
    return JSON.parse(stdout) as Inventory;
  } catch {
    const config = await exec("ryoku-dictate", ["--print-config"], { timeout: 3000 }).catch(() => undefined);
    return { model: config?.stdout.match(/^model=(.+)$/m)?.[1] };
  }
}

async function inventory() {
  const [native, whisper] = await Promise.all([nativeInventory(), whisperModels()]);
  const models = [...(native?.models ?? []), ...(whisper ?? [])];
  const nativePath = native?.model && await access(native.model, constants.R_OK).then(() => true, () => false) ? native.model : undefined;
  const fallback = models.find(model => model.installed);
  const preferred = models.find(model => model.path && model.path === nativePath) ?? (!nativePath ? fallback : undefined);
  return { native, whisper, models, path: nativePath ?? fallback?.path, preferred };
}

async function voiceStatus(): Promise<VoiceStatus> {
  try {
    const [source] = await Promise.all([inventory(), exec("ffmpeg", ["-version"], { timeout: 3000 })]);
    const models = source.models.map(({ id, label, detail, size, installed }) => ({ id, label, detail, size, installed }));
    const engine = source.preferred?.id.startsWith("whisper:") || !source.native && source.whisper ? "whisper" : source.native ? "ryoku" : undefined;
    const ready = !!source.path;
    const reason = engine ? "Download or import a speech model to start dictating." : "Install whisper.cpp to use local speech recognition on this device.";
    const gpu = source.native?.gpu === "none" ? undefined : source.native?.gpu;
    return { ready, reason: ready ? undefined : reason, activeModel: source.preferred?.id, gpu, engine, models, whisper: !!source.whisper };
  } catch {
    return { ready: false, reason: "FFmpeg is required for local speech recognition.", models: [] };
  }
}

async function transcribe(bytes: ArrayBuffer, options: VoiceOptions, signal: AbortSignal) {
  const provider = isCloudVoiceProvider(options.destination) ? options.destination : undefined;
  const key = provider && await getCloudVoiceKey(provider);
  if (provider && !key) throw new Error("Add the selected speech provider's API key in Voice settings.");
  const source = provider ? undefined : await inventory();
  const model = options.model ? source?.models.find(model => model.installed && model.id === options.model) : source?.preferred;
  const path = model?.path || source?.path;
  if (!provider && !path) throw new Error("Choose an installed speech model in Voice settings.");
  const device = options.device === "cpu" || options.device === "gpu" ? options.device : "auto";
  const language = typeof options.language === "string" && /^[a-z]{2,3}$/.test(options.language) ? options.language : undefined;
  const directory = await mkdtemp(join(tmpdir(), "ryoni-voice-"));
  try {
    const input = join(directory, "recording");
    const output = join(directory, "speech.wav");
    const audio = Buffer.from(bytes);
    const format = audio.readUInt32BE(0) === 0x1a45dfa3 ? "matroska" : audio.subarray(0, 4).toString() === "OggS" ? "ogg" : audio.subarray(0, 4).toString() === "RIFF" ? "wav" : undefined;
    if (!format) throw new Error("The microphone recording is incomplete. Try recording for a few seconds.");
    await writeFile(input, audio, { mode: 0o600, signal });
    const silence = "silenceremove=start_periods=1:start_duration=0.1:start_threshold=-50dB:start_silence=0.2";
    const filters = options.trimSilence ? ["-af", `${silence},areverse,${silence},areverse`] : [];
    await exec("ffmpeg", ["-nostdin", "-loglevel", "error", "-protocol_whitelist", "file", "-f", format, "-i", input, ...filters, "-t", "300", "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", output], { signal, timeout: 15_000 }).catch(() => {
      throw new Error("The recording could not be decoded. Check your microphone and try again.");
    });
    if (provider && key) {
      const wav = await readFile(output, { signal });
      if (wav.byteLength < 1500) return "";
      return await transcribeCloud({ provider, key, model: options.cloudModel, wav, language, signal });
    }
    if (!path) throw new Error("Choose an installed speech model in Voice settings.");
    if (model?.id.startsWith("whisper:")) return await transcribeWithWhisper(output, path, device, language, signal, options.translate === true).catch(() => {
      throw new Error("Whisper could not transcribe the recording. Check the selected model or try CPU processing.");
    });
    const args = ["--selftest", output, "--model", path, "--device", device];
    if (language) args.push("--language", language);
    const { stdout } = await exec("ryoku-dictate", args, { signal, timeout: 120_000 }).catch(() => {
      throw new Error("Transcription failed. Try Auto device or check your speech model.");
    });
    return stdout.trim();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function installModel(modelId: string, signal: AbortSignal, progress: (value: number) => void) {
  const model = (await nativeInventory())?.models?.find(candidate => candidate.id === modelId);
  if (!model) throw new Error("This speech model is unavailable.");
  if (model.installed) return voiceStatus();
  const data = process.env.XDG_DATA_HOME || join(homedir(), ".local", "share");
  await mkdir(data, { recursive: true });
  const stage = await mkdtemp(join(data, ".ryoni-model-"));
  const env = { ...process.env, XDG_CONFIG_HOME: join(stage, "config"), XDG_DATA_HOME: join(stage, "share"), XDG_RUNTIME_DIR: join(stage, "run") };
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn("ryoku-hub", ["dictation", "install", modelId], { env, signal, stdio: ["ignore", "pipe", "ignore"] });
      let error: Error | undefined;
      child.once("error", caught => { error = caught; });
      createInterface({ input: child.stdout }).on("line", line => {
        const match = /^progress\s+(\d+)$/.exec(line);
        if (match) progress(Math.max(0, Math.min(100, Number(match[1]))));
      });
      child.once("close", code => code === 0 ? resolve() : reject(error ?? new Error("The speech model download failed.")));
    });
    signal.throwIfAborted();
    const { stdout } = await exec("ryoku-hub", ["dictation", "get"], { env, signal, timeout: 3000 });
    const installed = (JSON.parse(stdout) as Inventory).models?.find(candidate => candidate.id === modelId && candidate.installed)?.path;
    if (!installed || dirname(installed) !== join(env.XDG_DATA_HOME, "ryoku", "dictation", "models")) throw new Error("The speech model file was unavailable after download.");
    const target = join(data, "ryoku", "dictation", "models");
    await mkdir(target, { recursive: true, mode: 0o700 });
    await link(installed, join(target, basename(installed))).catch(error => { if (error.code !== "EEXIST") throw error; });
    return voiceStatus();
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

async function removeModel(id: unknown) {
  // only a model on the list, so the path is never the caller's
  const model = (await inventory()).models.find(candidate => candidate.id === id && candidate.installed);
  if (!model) throw new Error("This speech model is not on this computer.");
  if (model.id.startsWith("whisper:")) await rm(model.path!);
  else await exec("ryoku-hub", ["dictation", "remove", model.id], { timeout: 10_000 }).catch(error => {
    throw new Error(/system-wide/.test(error.stderr ?? "") ? "This model came with the system, so it stays." : "The speech model could not be removed.");
  });
  return voiceStatus();
}

export function registerVoiceIpc(rendererUrl: string, remote?: RemoteVoiceBackend, askUrl?: string) {
  const jobs = new Map<string, AbortController>();
  // Oni's ask box may dictate and read aloud. Keys, models and sign-in stay with the main window.
  function trusted(event: IpcMainInvokeEvent, askBox = false) {
    const url = event.senderFrame?.url;
    if (url !== rendererUrl && !(askBox && askUrl && url === askUrl) || event.senderFrame?.parent) throw new Error("This voice request was denied.");
  }
  async function runJob<T>(event: IpcMainInvokeEvent, id: string, work: (signal: AbortSignal) => Promise<T>, askBox = false) {
    trusted(event, askBox);
    if (typeof id !== "string" || !/^[a-f\d-]{36}$/i.test(id)) throw new Error("Invalid voice request.");
    const key = `${event.sender.id}:${id}`;
    if (jobs.has(key)) throw new Error("A voice request with this identifier is already running.");
    const controller = new AbortController();
    const cancel = () => controller.abort();
    jobs.set(key, controller);
    event.sender.once("destroyed", cancel);
    try {
      return await work(controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally {
      event.sender.removeListener("destroyed", cancel);
      jobs.delete(key);
    }
  }
  ipcMain.handle("ryoni:voice-status", async event => { trusted(event, true); return voiceStatus(); });
  ipcMain.handle("ryoni:speech-available", event => { trusted(event, true); return canReadAloud(); });
  ipcMain.handle("ryoni:speech-wave", (event, id: string, text: string, language: string, speed: number) =>
    runJob(event, id, signal => speechWave(text, language, speed, signal), true));
  ipcMain.handle("ryoni:voice-transcribe", (event, id: string, bytes: unknown, options: VoiceOptions = { device: "auto" }) => runJob(event, id, signal => {
    if (!(bytes instanceof ArrayBuffer) || bytes.byteLength < 4 || bytes.byteLength > audioLimit || !options || typeof options !== "object") throw new Error("This recording is empty or too large.");
    if (options.destination === "environment") {
      if (!remote) throw new Error("Connect an SSH environment to use it for dictation.");
      return remote.transcribe(bytes, options, signal);
    }
    if (options.destination !== undefined && options.destination !== "local" && !isCloudVoiceProvider(options.destination)) throw new Error("Choose a valid destination in Voice settings.");
    return transcribe(bytes, options, signal);
  }, true));
  ipcMain.handle("ryoni:voice-remote-status", (event, modelPath?: string) => {
    trusted(event, true);
    if (modelPath !== undefined && (typeof modelPath !== "string" || modelPath.length > 4096)) throw new Error("Enter a valid speech model path.");
    return remote?.status(modelPath) ?? { ready: false, detail: "Connect an SSH environment to transcribe on that host." };
  });
  ipcMain.handle("ryoni:voice-remote-install", (event, id: string) => runJob(event, id, signal => {
    if (!remote?.install) throw new Error("Model downloads are unavailable on this SSH environment.");
    return remote.install(signal);
  }));
  ipcMain.handle("ryoni:voice-cloud-credential", (event, provider: unknown) => {
    trusted(event, true);
    if (!isCloudVoiceProvider(provider)) throw new Error("Choose a valid cloud speech provider.");
    return cloudVoiceCredential(provider);
  });
  ipcMain.handle("ryoni:voice-cloud-key", (event, provider: unknown, key: string | null, persist: boolean) => {
    trusted(event);
    if (!isCloudVoiceProvider(provider)) throw new Error("Choose a valid cloud speech provider.");
    return setCloudVoiceCredential(provider, key, persist === true);
  });
  ipcMain.handle("ryoni:voice-cloud-models", (event, provider: unknown) => {
    trusted(event);
    if (!isCloudVoiceProvider(provider)) throw new Error("Choose a valid cloud speech provider.");
    return listCloudVoiceModels(provider);
  });
  ipcMain.handle("ryoni:voice-openrouter-sign-in", (event, id: string, persist?: boolean) => runJob(event, id, signal => signInToOpenRouter(persist === true, signal)));
  ipcMain.handle("ryoni:voice-install", (event, id: string, model: string) => runJob(event, id, async signal => {
    const progress = (value: number) => { if (!event.sender.isDestroyed()) event.sender.send("ryoni:voice-download", id, value); };
    if (model !== "whisper:import" && model !== "whisper:tiny") return installModel(model, signal, progress);
    if (!await whisperModels()) throw new Error("Whisper.cpp is unavailable on this device.");
    const selected = model === "whisper:import" ? await importWhisper(event.sender, signal) : await downloadWhisper(progress, signal);
    return selected ? { ...await voiceStatus(), selected } : undefined;
  }));
  ipcMain.handle("ryoni:voice-remove", (event, model: unknown) => { trusted(event); return removeModel(model); });
  ipcMain.handle("ryoni:voice-cancel", (event, id: string) => { trusted(event, true); jobs.get(`${event.sender.id}:${id}`)?.abort(); });
}
