import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from "electron";

let nextWatch = 0;
function watch(channel: string, request: string, id: unknown, receive: (state: unknown) => void, kind?: string) {
  const key = ++nextWatch;
  const listener = (_event: IpcRendererEvent, watched: number, state: unknown) => { if (watched === key) receive(state); };
  ipcRenderer.on(channel, listener);
  ipcRenderer.send(`ryoni:watch-${request}`, id, key, kind);
  return () => {
    ipcRenderer.removeListener(channel, listener);
    ipcRenderer.send(`ryoni:unwatch-${request}`, key);
  };
}
contextBridge.exposeInMainWorld("ryoni", {
  isFirstLaunch: ipcRenderer.sendSync("ryoni:welcome"),
  desktopUpdate: (action: string) => ipcRenderer.invoke("ryoni:desktop-update", action),
  onDesktopUpdate: (receive: (value: unknown) => void) => {
    const listener = (_event: IpcRendererEvent, value: unknown) => receive(value);
    ipcRenderer.on("ryoni:desktop-update-state", listener);
    return () => ipcRenderer.removeListener("ryoni:desktop-update-state", listener);
  },
  runtime: (action: string, enabled?: boolean) => ipcRenderer.invoke("ryoni:runtime", action, enabled),
  currentEnvironment: () => ipcRenderer.sendSync("ryoni:current-environment"),
  environment: (action: string, data?: unknown) => ipcRenderer.invoke("ryoni:environment", action, data),
  sshAnswer: (id: string, answer: string | null) => ipcRenderer.send("ryoni:ssh-answer", id, answer),
  onSshPrompt: (receive: (value: unknown) => void) => {
    const listener = (_event: IpcRendererEvent, value: unknown) => receive(value);
    ipcRenderer.on("ryoni:ssh-prompt", listener);
    return () => ipcRenderer.removeListener("ryoni:ssh-prompt", listener);
  },
  sshIdentity: () => ipcRenderer.invoke("ryoni:ssh-identity"),
  remoteFolders: (path?: string, kind?: "iso") => ipcRenderer.invoke("ryoni:remote-folders", path, kind),
  remoteFolderResult: (id: number, path?: string) => ipcRenderer.send("ryoni:remote-folder-result", id, path),
  onRemoteFolder: (receive: (value: unknown) => void) => {
    const listener = (_event: IpcRendererEvent, value: unknown) => receive(value);
    ipcRenderer.on("ryoni:remote-folder", listener);
    return () => ipcRenderer.removeListener("ryoni:remote-folder", listener);
  },
  initialTarget: () => ipcRenderer.invoke("ryoni:initial-target"),
  askOni: (request: unknown, receive: (frame?: unknown) => void) => watch("ryoni:oni-answer", "oni-question", request, receive),
  oniHelper: (action: string, patch?: unknown) => ipcRenderer.invoke("ryoni:oni-helper", action, patch),
  terminalProwl: (action: string) => ipcRenderer.invoke("ryoni:terminal-prowl", action),
  onTarget: (receive: (target: unknown) => void) => {
    const listener = (_event: IpcRendererEvent, target: unknown) => receive(target);
    ipcRenderer.on("ryoni:target", listener);
    return () => ipcRenderer.removeListener("ryoni:target", listener);
  },
  desktopRecovery: (key: string, value?: string | null) => ipcRenderer.sendSync("ryoni:desktop-recovery", key, value),
  engine: (request: object) => ipcRenderer.invoke("ryoni:engine", request),
  watchOmpChat: (id: string, receive: (state: unknown) => void, kind?: "bot") => watch("ryoni:omp-live", "omp-chat", id, receive, kind),
  watchWorkspace: (receive: (state: unknown) => void) => watch("ryoni:workspace-live", "workspace", "", receive),
  watchRyokuLook: (receive: (state: unknown) => void) => watch("ryoni:ryoku-look-live", "ryoku-look", "", receive),
  watchComputer: (receive: (task: unknown) => void) => watch("ryoni:computer-live", "computer", "", receive),
  visionKeys: () => ipcRenderer.invoke("ryoni:vision-keys"),
  onVisionAsk: (receive: (event: unknown) => void) => {
    const listener = (_event: IpcRendererEvent, value: unknown) => receive(value);
    ipcRenderer.on("ryoni:vision-ask", listener);
    return () => ipcRenderer.removeListener("ryoni:vision-ask", listener);
  },
  visionAskReady: () => ipcRenderer.invoke("ryoni:vision-ask-ready"),
  visionAskSize: (height: number) => ipcRenderer.send("ryoni:vision-ask-size", height),
  visionAskClose: () => ipcRenderer.send("ryoni:vision-ask-close"),
  visionLive: (on: boolean, shown?: boolean) => ipcRenderer.send("ryoni:vision-live", on, shown),
  visionLiveStart: () => ipcRenderer.invoke("ryoni:vision-live-start"),
  visionOpen: () => ipcRenderer.send("ryoni:vision-open"),
  watchVisualBrowser: (scope: string, receive: (state: unknown) => void) => watch("ryoni:visual-live", "visual", scope, receive),
  watchMachine: (name: string, receive: (state: unknown) => void) => watch("ryoni:machine-live", "machine", name, receive),
  watchTerminal: (id: string, receive: (frame: unknown) => void) => watch("ryoni:terminal-live", "terminal", id, receive),
  saveBrowserShot: (data: string): Promise<string | undefined> => ipcRenderer.invoke("ryoni:save-browser-shot", data),
  revealBrowserShot: (path: string): Promise<boolean> => ipcRenderer.invoke("ryoni:reveal-browser-shot", path),
  copyText: (text: string): Promise<boolean> => ipcRenderer.invoke("ryoni:copy-text", text),
  saveText: (name: string, text: string): Promise<boolean> => ipcRenderer.invoke("ryoni:save-text", name, text),
  readClipboardImage: (): Promise<Uint8Array | undefined> => ipcRenderer.invoke("ryoni:clipboard-image"),
  filePath: (file: File) => webUtils.getPathForFile(file),
  videoFrames: async (file: File | string | null) => {
    if (file === null || typeof file === "string") return ipcRenderer.invoke("ryoni:video-frames", file);
    const path = webUtils.getPathForFile(file);
    if (!path && file.size > 64 * 1024 * 1024) throw new Error("Attach larger videos from disk.");
    return ipcRenderer.invoke("ryoni:video-frames", path ? { path } : { bytes: await file.arrayBuffer(), name: file.name });
  },
  voiceStatus: () => ipcRenderer.invoke("ryoni:voice-status"),
  speechAvailable: () => ipcRenderer.invoke("ryoni:speech-available"),
  speechWave: (id: string, text: string, language: string, speed: number) => ipcRenderer.invoke("ryoni:speech-wave", id, text, language, speed),
  voiceRemoteStatus: (modelPath?: string) => ipcRenderer.invoke("ryoni:voice-remote-status", modelPath),
  voiceRemoteInstall: (id: string) => ipcRenderer.invoke("ryoni:voice-remote-install", id),
  voiceCloudCredential: (provider: string) => ipcRenderer.invoke("ryoni:voice-cloud-credential", provider),
  voiceCloudKey: (provider: string, key: string | null, persist: boolean) => ipcRenderer.invoke("ryoni:voice-cloud-key", provider, key, persist),
  voiceCloudModels: (provider: string) => ipcRenderer.invoke("ryoni:voice-cloud-models", provider),
  voiceOpenRouterSignIn: (id: string, persist: boolean) => ipcRenderer.invoke("ryoni:voice-openrouter-sign-in", id, persist),
  voiceTranscribe: (id: string, bytes: ArrayBuffer, options: object) => ipcRenderer.invoke("ryoni:voice-transcribe", id, bytes, options),
  voiceCancel: (id: string) => ipcRenderer.invoke("ryoni:voice-cancel", id),
  voiceRemove: (model: string) => ipcRenderer.invoke("ryoni:voice-remove", model),
  voiceInstall: (id: string, model: string) => ipcRenderer.invoke("ryoni:voice-install", id, model),
  onVoiceDownload: (receive: (id: string, progress: number) => void) => {
    const listener = (_event: IpcRendererEvent, id: string, progress: number) => receive(id, progress);
    ipcRenderer.on("ryoni:voice-download", listener);
    return () => ipcRenderer.removeListener("ryoni:voice-download", listener);
  },
  saveShown: (id: string, title: string): Promise<boolean | undefined> => ipcRenderer.invoke("ryoni:save-shown", id, title),
  openDocumentLink: (url: string): Promise<boolean> => ipcRenderer.invoke("ryoni:open-document-link", url),
  openGitHubPage: (url: string): Promise<boolean> => ipcRenderer.invoke("ryoni:open-github-page", url),
  workspaceEditors: (): Promise<string[]> => ipcRenderer.invoke("ryoni:workspace-editors"),
  editWorkspace: (name: string, path: string): Promise<boolean> => ipcRenderer.invoke("ryoni:edit-workspace", name, path),
  revealWorkspace: (path: string): Promise<boolean> => ipcRenderer.invoke("ryoni:reveal-workspace", path),
  openWorkspacePort: (port: number): Promise<boolean> => ipcRenderer.invoke("ryoni:open-workspace-port", port),
  openAuthLink: (flowId: string): Promise<boolean> => ipcRenderer.invoke("ryoni:open-auth-link", flowId),
  openConnectorLink: (botId: string | undefined, flowId: string): Promise<boolean> => ipcRenderer.invoke("ryoni:open-connector-link", botId, flowId),
  openOmpLink: (chatId: string, dialogId: string): Promise<boolean> => ipcRenderer.invoke("ryoni:open-omp-link", chatId, dialogId),
  exportOmpChat: (chatId: string): Promise<boolean | undefined> => ipcRenderer.invoke("ryoni:export-omp-chat", chatId),
  selectOmpDirectory: (purpose?: "ryoku-source"): Promise<string | undefined> => ipcRenderer.invoke("ryoni:select-omp-directory", purpose),
  selectIso: (): Promise<string | undefined> => ipcRenderer.invoke("ryoni:select-iso"),
  importBotFiles: (botId: string) => ipcRenderer.invoke("ryoni:import-bot-files", botId),
  backgroundRuntime: (action: "status" | "enable" | "disable") => ipcRenderer.invoke("ryoni:background-runtime", action),
});
