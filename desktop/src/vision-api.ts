import type { BotCharacter } from "./bot-characters";

/** A provider id or "provider/model" key that runs on this computer. Whole ids only: Ollama's own cloud carries its name. */
export const staysHere = (key: string) => key === "pool/local" || /^(this-computer|local|llama|strata|ollama)(\/|$)/.test(key);

/** Whether a task could start: some model of the route runs here or was agreed to. */
export const mayStart = ({ models, settings }: Pick<NonNullable<VisionReply["vision"]>, "models" | "settings">) =>
  !models.off && models.route.some(key => staysHere(key) || settings.agreed.includes(key.split("/")[0]));

/** Settings of Oni Vision, Ryoni's computer use. The engine keeps them; every field has a default. */
export type VisionMode = "drive" | "background" | "guide" | "dry";
export type VisionPointer = "tail" | "jelly" | "glass" | "classic";
/** Who makes the press that sends, posts, pays, deletes or signs in. */
export type VisionPress = "owner" | "ask" | "auto";

export interface VisionSettings {
  /** The owner let Oni see and use this computer. */
  enabled: boolean;
  mode: VisionMode;
  /** Off keeps the real mouse and keyboard out of reach: background, guide and dry run only. */
  drive: boolean;
  pace: "careful" | "normal" | "fast";
  /** "provider/id", or "" for automatic. */
  model: string;

  /** Oni and its pointer on screen. Off leaves the status with Stop, and the drawings. */
  show: boolean;
  /** An oni's id, or "" for the pointer alone. */
  mascot: BotCharacter | "";
  pointer: VisionPointer;
  size: "small" | "normal" | "large";
  pointerSpeed: "slow" | "normal" | "fast";
  trail: boolean;
  glow: boolean;
  labels: boolean;
  /** Stay on screen between tasks. */
  idle: boolean;
  /** Between tasks, keep the owner's pointer company. */
  follow: boolean;

  draw: boolean;
  seeDrawings: boolean;
  seeOni: boolean;

  press: VisionPress;
  /** Seconds a yes-or-no question waits before it means no; 0 waits for the owner. */
  countdown: number;
  tolerance: "sensitive" | "standard" | "assistive";

  /** The app id of the one app Oni may see and use, or "" for the whole screen. */
  privateApp: string;
  hideManagers: boolean;
  remember: boolean;
  history: boolean;
  speak: boolean;

  /** How long a silence ends what the owner says while Live voice listens. */
  livePause: "short" | "normal" | "long";
  /** Accelerators such as "Super+Alt+O", or "" for none. */
  keys: { ask: string; stop: string; talk: string; live: string };
  /** The providers the owner agreed to send the screen to. No other gets it, so nothing is sent before they were asked. */
  agreed: string[];
}

export interface VisionTask {
  id: string;
  goal: string;
  mode: VisionMode;
  state: "done" | "failed" | "cancelled";
  reply: string;
  model: string;
  /** What was done, in plain words. Typed text is only counted. */
  trail: string[];
  steps: number;
  at: number;
  ms: number;
  /** Where the time went, in ms. */
  clocks?: { look: number; think: number; act: number; owner: number };
}

/** One thing remembered about the owner, or one note for an app. */
export interface VisionMemory { id: string; kind: "preference" | "task"; text: string; at: number }
export interface VisionAppNotes { app: string; name: string; notes: { id: string; text: string }[] }

/** What works on this desktop. `why` says what to do when it does not. */
export interface VisionCheck {
  desktop: string;
  /** The hands work through this: "wayland", "x11" or "portal". */
  backend: string;
  parts: { id: "screen" | "pointer" | "keyboard" | "controls" | "windows" | "stop" | "overlay" | "follow" | "words"; ok: boolean; how?: string; why?: string }[];
}

export type VisionRequest =
  | { op: "vision-settings" }
  | { op: "vision-settings-set"; patch: Partial<VisionSettings> }
  | { op: "vision-check" }
  | { op: "vision-apps" }
  /** Shows Oni on the real screen for a few seconds, with the settings as saved. Nothing is clicked. */
  | { op: "vision-demo" }
  /** Live voice is on, so the pill says that the microphone is; `words` is what was heard last. */
  | { op: "vision-voice"; on: boolean; words?: string }
  /** Answers when the owner turns the microphone off on the pill, or after 20 seconds. */
  | { op: "vision-voice-wait" }
  | { op: "vision-history"; query?: string }
  | { op: "vision-history-remove"; id?: string }
  | { op: "vision-memory" }
  | { op: "vision-memory-remove"; id?: string }
  | { op: "vision-notes" }
  | { op: "vision-notes-add"; app: string; name: string; text: string }
  | { op: "vision-notes-remove"; app: string; id?: string };

export interface VisionReply {
  vision?: {
    settings: VisionSettings;
    /** "provider/id" in the order they are tried, and the one that is taken when none was chosen. `connected`: there are models to choose from. */
    models: { route: string[]; automatic: { provider: string; id: string } | null; connected: boolean;
      /** Why Start waits, whatever else is connected: "ember" chosen by name and turned off, "paid" or "free" chosen with nothing of that kind on. */ off?: "ember" | "paid" | "free";
      /** Who outside this computer a task asks, in order, and whether a picture goes along; `asks` marks one whose picture still waits for a yes */
      readers?: { key: string; name?: string; picture: boolean; id?: string; asks?: true }[] };
    /** The providers in that route the owner has not agreed to yet, when they were asked before. */
    newRecipients: string[];
    /** This is a Ryoku desktop, and Ryoku's own settings turn computer use off. */
    ryokuOff: boolean;
    ryoku: boolean;
  };
  visionCheck?: VisionCheck;
  visionVoice?: { on: boolean; shown?: boolean; pause?: VisionSettings["livePause"] };
  visionApps?: { id: string; name: string }[];
  visionHistory?: VisionTask[];
  visionMemory?: VisionMemory[];
  visionNotes?: VisionAppNotes[];
}
