export type WorkspaceDiffScope = "working" | "branch";

export interface WorkspaceDiffFile {
  path: string;
  previousPath?: string;
  status: "modified" | "added" | "deleted" | "renamed" | "untracked";
  added: number;
  removed: number;
  binary?: boolean;
  patch?: string;
  truncated?: boolean;
}

export interface WorkspaceDiff {
  repository: boolean;
  scope: WorkspaceDiffScope;
  branch?: string;
  base?: string;
  added: number;
  removed: number;
  files: WorkspaceDiffFile[];
  more?: number;
  /** Commits on this branch that no remote has yet. Absent without a remote or a branch. */
  unpushed?: number;
}

/** What changed in the project folder since the chat's last message went out. `added` files were made since then. */
export interface TurnChanges {
  files: { path: string; status: "added" | "deleted" | "modified" }[];
  more?: number;
  /** An undo was done and can be taken back: the files are what redo would change. */
  redo?: boolean;
  /** Files of the turn that were changed again since and therefore stay as they are. */
  kept?: number;
}

export interface WorkspaceFileList { files: string[]; more?: boolean }

export interface WorkspaceFile {
  path: string;
  size: number;
  text?: string;
  image?: string;
  reason?: string;
}

export interface TerminalInfo { id: string; cwd: string; title: string; exited?: boolean }

export type WorkspaceToolsRequest =
  | { op: "workspace-diff"; cwd: string; scope: WorkspaceDiffScope }
  | { op: "workspace-commit"; cwd: string; message: string; paths: string[] }
  /** Asks the chat's model for a subject line for these files. The chat never shows the question or the answer. */
  | { op: "workspace-commit-message"; cwd: string; paths: string[]; chatId: string }
  | { op: "workspace-push"; cwd: string }
  | { op: "workspace-revert"; cwd: string; path?: string; hunk?: number; shown?: string; undo?: boolean }
  | { op: "workspace-turn-changes"; chatId: string }
  | { op: "workspace-turn-undo"; chatId: string; redo?: boolean }
  | { op: "workspace-files"; cwd: string }
  | { op: "workspace-file"; cwd: string; path: string }
  | { op: "terminal-open"; cwd: string; cols: number; rows: number }
  | { op: "terminal-input"; terminalId: string; data: string }
  | { op: "terminal-resize"; terminalId: string; cols: number; rows: number }
  | { op: "terminal-close"; terminalId: string };

export interface WorkspaceToolsReply {
  workspaceDiff?: WorkspaceDiff;
  /** The new commit as "abc1234 Subject", or where a push went. */
  workspaceCommitted?: string;
  workspaceMessage?: string;
  workspaceReverted?: true;
  /** Why a commit, push, revert or undo did not happen, in Git's words where it has any. */
  workspaceRefused?: string;
  workspacePushed?: string;
  turnChanges?: TurnChanges;
  workspaceFiles?: WorkspaceFileList;
  workspaceFile?: WorkspaceFile;
  terminal?: TerminalInfo;
}

/** One frame of a terminal's output. `replay` is the kept scrollback, sent once on attach. */
export interface TerminalFrame { data?: string; replay?: string; exited?: boolean; code?: number | null }
