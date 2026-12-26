export interface RyokuPreferences {
  native: boolean;
  machines: boolean;
  agentDesktop: boolean;
  isoSource?: string;
}

export const ryokuDesktopConsent = "Chats see your look, displays, workspace number and the apps open on it, with no window titles. They can read window titles and ask to look at your screen when they need to.";
export const ryoportConsent = "Chats can read your saved SSH servers (names and ports), virtual machines and containers when they need them.";
export const ryokuChangeConsent = "Every change asks first, unless the chat has Full access.";
export const defaultRyokuPreferences: RyokuPreferences = { native: true, machines: true, agentDesktop: true };
// On Ryoku Ryoni wears the desktop's colours unless the person chose its own.
export const followsDesktop = (preferences?: Partial<RyokuPreferences>) => preferences?.native !== false;

type RyokuChoices = { preferences: { ryoku?: RyokuPreferences }; ryokuDefaults?: number; ryokuInvite?: number };

export function patchRyokuPreferences<T extends RyokuChoices>(state: T, patch: Partial<RyokuPreferences>): T {
  const ryoku = state.preferences.ryoku;
  return { ...state, ryokuDefaults: 1, ...("agentDesktop" in patch || "machines" in patch ? { ryokuInvite: 1 } : {}),
    preferences: { ...state.preferences, ryoku: {
      machines: false, agentDesktop: false, ...ryoku, native: state.ryokuDefaults === undefined || followsDesktop(ryoku), ...patch,
  } } };
}

export function ryokuCompanionOffer(state: RyokuChoices, host: { shell?: boolean; desktop?: boolean; ryoport?: string }) {
  const ryoku = state.preferences.ryoku;
  const eligible = !!host.shell && state.ryokuInvite !== 1;
  return { agentDesktop: eligible && host.desktop === true && ryoku?.agentDesktop !== true,
    machines: eligible && !!host.ryoport && ryoku?.machines !== true };
}

export const nativePollMs = 18_000;

/** The desktop's light or dark, and the two colours Ryoni tints its own look with. */
export interface RyokuColours {
  /** The desktop's style by name, so a chat can say which one is on. Ryoni does not dress in it. */
  design: string;
  dark: boolean;
  reduceMotion: boolean;
  surface: string;
  accent: string;
}

export interface RyokuNativeStatus {
  shell: boolean;
  ryoport?: string;
  colours?: RyokuColours;
}

export interface RyoportMachine {
  name: string;
  os: string;
  running: boolean;
  instant: boolean;
  installed: boolean;
  disposable: boolean;
  ram: string;
  cores: string;
  display: string;
  spice: boolean;
  disk?: string;
  tpm?: boolean;
  secureboot?: boolean;
}

export interface RyoportImage { os: string; name: string; size: string }
export interface RyoportInstaller { os: string; name: string; release: string; edition?: string }
export const machineFields = {
  cores: "CPU cores", ram: "Memory", tpm: "TPM", secureBoot: "Secure Boot", sshUser: "SSH username", iso: "Boot ISO",
} as const;
export type RyoportMachineField = keyof typeof machineFields;

export interface RyoportGuest {
  username?: string;
  factoryPassword?: string;
  authentication: "ryoport-key" | "key-or-factory-password" | "guest-configured";
  sshReady: boolean;
  sshForwarded: boolean;
  hint: string;
}
export interface RyoportBuild {
  available: boolean;
  reason?: string;
  directory?: string;
}

export type RyoportOperation =
  | { action: "instant"; name: string; os: string; disposable?: boolean }
  | { action: "install"; os: string; release: string; edition?: string }
  | { action: "import"; name: string; path: string }
  | { action: "edit"; name: string; field: RyoportMachineField; value: string }
  | { action: "rename"; name: string; newName: string }
  | { action: "resize"; name: string; size: string }
  | { action: "build"; variant: "plain" | "cachyos" }
  | { action: "start" | "stop" | "console" | "remove"; name: string };

export interface RyoportJob {
  id: string;
  title: string;
  state: "running" | "done" | "error";
  stage?: string;
  progress?: number;
  transfer?: { received: number; total?: number; rate?: number };
  failure?: string;
  name?: string;
  iso?: string;
  log?: string;
}

export interface RyoportConsole {
  image: string;
  width: number;
  height: number;
  pointer: boolean;
}

export type RyoportInput = { key: string } | { x: number; y: number };

export interface RyoportServer {
  alias: string;
  group?: string;
  pinned: boolean;
  port: number;
  tags: string[];
}

export interface RyoportContainer {
  name: string;
  image: string;
  state: string;
  health?: string;
  restarts: number;
  project?: string;
  ports: string[];
}

export interface RyoportInventory {
  servers: RyoportServer[];
  containers: RyoportContainer[];
  serverError?: string;
  containerError?: string;
}

export type RyoportTargetAction = "ping" | "connect" | "server" | "container" | "servers" | "containers";
export interface RyoportPreview {
  id: string;
  action: RyoportTargetAction;
  name: string;
  command: string;
  description: string;
}

export interface RyoportResult {
  message: string;
  up?: boolean;
  sshUp?: boolean;
  rttMs?: number;
}

export const ryokuPages = {
  style: "Style", displays: "Displays", keyboard: "Keyboard", shortcuts: "Shortcuts",
  "ryoku-apps": "Ryoku apps", "voice-typing": "Voice and typing", "system-check": "System check",
  updates: "Updates", "oni-helper": "Oni Helper", ryostore: "Ryostore", "wallpaper-colours": "Wallpaper & colours",
} as const;
export type RyokuPage = keyof typeof ryokuPages;
export const isRyokuPage = (value: unknown): value is RyokuPage => typeof value === "string" && Object.hasOwn(ryokuPages, value);
// A chip names its page the same way every time. The model's own link text
// drifted ("Displays settings", "Open Displays"), so it is not used.
export const ryokuSettingsLabel = (page: RyokuPage) => `Open ${ryokuPages[page]}`;
/** Why a page chip cannot open its page right now, or undefined. The Store opens as its own app, so it needs no session. */
export const ryokuChipReason = (page: RyokuPage, live: boolean | undefined) =>
  page !== "ryostore" && live === false ? "Open a Ryoku desktop session to use this." : undefined;
export function ryokuSettingsLink(url?: string) {
  const page = url?.startsWith("ryoku-settings:") ? url.slice(15) : undefined;
  return isRyokuPage(page) ? page : undefined;
}
/** Any page of Ryoku Settings, or one row of it ("page/row"). Only the Settings bot's replies link to these, with the name Settings gave them. */
export const isRyokuTarget = (value: unknown): value is string => typeof value === "string" && /^[a-z][a-z0-9-]*(?:\/[A-Za-z0-9][\w.-]*)?$/.test(value);
export function ryokuTargetLink(url?: string) {
  const target = url?.startsWith("ryoku-setting:") ? url.slice(14) : undefined;
  return isRyokuTarget(target) ? target : undefined;
}

export type RyoportRequest =
  | { op: "ryoku-native"; look?: boolean }
  | { op: "ryoku-settings"; page: string }
  | { op: "ryoport-fleet" }
  | { op: "ryoport-inventory" }
  | { op: "ryoport-preview"; action: RyoportTargetAction; name?: string }
  | { op: "ryoport-confirm"; id: string }
  | { op: "ryoport-open"; name?: string }
  | ({ op: "ryoport-run" } & RyoportOperation)
  | { op: "ryoport-screen"; name: string }
  | { op: "ryoport-ports"; name: string }
  | { op: "ryoport-installers" }
  | { op: "ryoport-guest"; name: string }
  | ({ op: "ryoport-input"; name: string } & RyoportInput);

export interface RyoportReply {
  ryokuNative?: RyokuNativeStatus;
  ryoportFleet?: {
    ready: boolean;
    reason?: string;
    machines: RyoportMachine[];
    images: RyoportImage[];
    jobs: RyoportJob[];
    build: RyoportBuild;
  };
  ryoportInventory?: RyoportInventory;
  ryoportPreview?: RyoportPreview;
  ryoportResult?: RyoportResult;
  ryoportJob?: RyoportJob;
  ryoportScreen?: RyoportConsole;
  ryoportInstallers?: RyoportInstaller[];
  ryoportGuest?: RyoportGuest;
  ryoportPorts?: { host: number; guest: number }[];
}
