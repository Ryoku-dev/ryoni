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
  /** Deleted or edited away since, so there is nothing to open or take back. */
  gone?: boolean;
}

/** Marks what is no longer saved. `text` is the notes file an item was written to, or undefined when it is not known. */
export function markGone(items: LearnedItem[], hasSkill: (name: string) => boolean, text: (item: LearnedItem) => string | undefined) {
  return items.map(item => {
    if (item.undone) return item;
    if (item.kind === "skill") return hasSkill(item.title) ? item : { ...item, gone: true };
    const notes = item.after === undefined ? undefined : text(item);
    return notes === undefined || notes.split("\n").includes(item.after!) ? item : { ...item, gone: true };
  });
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
  /** Chat notes and project journals, which `shared-memory` does not list. */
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
