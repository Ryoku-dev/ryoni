/** What Ryoni keeps from finished conversations. Every change is one item the owner can undo. */
export type LearnedKind = "memory" | "skill" | "journal";
export type LearnedStore = "you" | "project" | "chat" | "bot" | "journal";
export interface LearnedItem {
  id: string;
  at: number;
  kind: LearnedKind;
  action: "add" | "replace" | "remove" | "create" | "update";
  store: LearnedStore | "skill";
  title: string;
  before?: string;
  after?: string;
  chatId?: string;
  botId?: string;
  threadId?: string;
  cwd?: string;
  undone?: boolean;
}

export type LearnedScope = "chat" | "code" | "project";
export interface LearnedSkill {
  name: string;
  scope: LearnedScope;
  /** The project a skill with scope "project" belongs to. */
  cwd?: string;
  description: string;
  uses: number;
  usedAt?: number;
  at: number;
  /** The owner changed it, so learning leaves it alone and never archives it. */
  edited?: boolean;
  archived?: boolean;
}

export interface LearningState {
  on: boolean;
  /** Newest first. */
  items: LearnedItem[];
  skills: LearnedSkill[];
  running?: { chatId?: string; botId?: string };
  lastError?: string;
}

type SkillRef = { name: string; scope: LearnedScope; cwd?: string };
export type LearningRequest =
  | { op: "learning-state"; chatId?: string; botId?: string }
  | { op: "learning-set"; on: boolean }
  | { op: "learning-undo"; id: string }
  | { op: "learning-now"; chatId: string }
  | ({ op: "learning-skill-read" | "learning-skill-archive" | "learning-skill-restore" | "learning-skill-delete" } & SkillRef)
  | ({ op: "learning-skill-save"; body: string; description?: string; expected?: string } & SkillRef)
  /** Chat notes and project journals, which the shared notes page does not list. */
  | { op: "learning-notes" }
  | { op: "learning-notes-save"; store: "chat" | "journal"; cwd?: string; text: string; expected?: string };

export interface LearningReply {
  learning?: LearningState;
  learningSkill?: LearnedSkill & { body: string };
  learningNotes?: { store: "chat" | "journal"; cwd?: string; text: string }[];
  learningError?: string;
  /** What each bot thread learned, by thread ID: the last 20, oldest first, without the undone ones. */
  botLearned?: Record<string, LearnedItem[]>;
}
