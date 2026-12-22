export type OmpMemoryBackend = "off" | "local" | "hindsight" | "mnemopi" | "sharpshooter";
export type OmpSkillOrigin = "preinstalled" | "profile" | "global" | "project" | "registry" | "generated";

export interface OmpSkill {
  id: string;
  name: string;
  description: string;
  source: string;
  path: string;
  hidden: boolean;
  available?: boolean;
  origin: OmpSkillOrigin;
  starter?: boolean;
  kind?: "agent";
  registry?: { scope: "global" | "project"; package?: string; version?: string };
}

export interface OmpSkillFile {
  path: string;
  kind: "markdown" | "text" | "image" | "binary";
}

export interface OmpSkillDetail {
  files: OmpSkillFile[];
  root?: string;
  selected: OmpSkillFile & { text?: string; image?: string; mime?: string; editable?: boolean; revision?: string; version?: number };
  provenance?: { created?: string; updated?: string; projects: number; sessions: number };
  history?: OmpSkillRevision[];
}

export interface OmpSkillRevision {
  id: number;
  version: number;
  path: string;
  time: number;
  change: "original" | "edited" | "external" | "restored";
  restoredFrom?: number;
}

export interface OmpSkillComparison {
  revision: OmpSkillRevision;
  before: string;
  after: string;
}

export interface OmpInstalledSkill {
  name: string;
  version?: string;
}

export interface OmpRegistrySkill extends OmpInstalledSkill {
  version: string;
  description: string;
}

export interface OmpSkillRegistry {
  installed: OmpInstalledSkill[];
  results?: OmpRegistrySkill[];
  error?: string;
}

export interface OmpNoteSummary {
  id: string;
  title: string;
  scope: string;
  path: string;
  status: "draft" | "editable" | "generated" | "read-only";
  backend?: Exclude<OmpMemoryBackend, "off">;
}

export interface OmpNote extends OmpNoteSummary {
  text: string;
  revision: string;
}

export type OmpLibrarySnapshot = {
  profile: string;
  project?: string;
} & ({
  kind: "skills";
  enabled: boolean;
  skillCommands: boolean;
  overrides: { enabled: boolean; exclusions: boolean };
  skills: OmpSkill[];
  exclusions: string[];
} | {
  kind: "memory";
  backend: OmpMemoryBackend;
  projectOverride: boolean;
  notes: OmpNoteSummary[];
});

export type OmpLibraryRequest = { cwd?: string } & (
  { op: "omp-library"; kind?: "skills" | "memory" }
  | { op: "omp-note"; id: string }
  | { op: "omp-save-note"; id: string; text: string; revision: string }
  | { op: "omp-skill-access"; name: string; enabled: boolean }
  | { op: "omp-skill-detail"; id: string; file?: string }
  | { op: "omp-skill-save"; id: string; file: string; text: string; revision: string }
  | { op: "omp-skill-change"; id: string; version: number }
  | { op: "omp-skill-restore"; id: string; file: string; version: number; revision: string }
  | { op: "omp-skill-search"; query: string }
  | { op: "omp-skill-registry-action"; action: "install"; name: string; version: string }
  | { op: "omp-skill-registry-action"; action: "uninstall"; name: string }
  | { op: "omp-library-setting"; key: "skills.enabled"; value: boolean }
  | { op: "omp-library-setting"; key: "memory.backend"; value: OmpMemoryBackend }
);

export interface OmpLibraryReply {
  ompLibrary?: OmpLibrarySnapshot;
  ompMissing?: boolean;
  ompNote?: OmpNote;
  ompRegistry?: OmpSkillRegistry;
  ompSkillDetail?: OmpSkillDetail;
  ompSkillComparison?: OmpSkillComparison;
  ompSkillError?: string;
}
