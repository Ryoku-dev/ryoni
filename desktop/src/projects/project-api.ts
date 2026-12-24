export interface OmpClone {
  id: string;
  state: "cloning" | "complete" | "cancelled" | "failed";
  path?: string;
  message?: string;
}

export interface OmpProjectInfo {
  branch?: string;
  worktrees?: number;
  origin?: string;
  /** The rules file Ryoni reads in this folder, AGENTS.md first. */
  rules?: "AGENTS.md" | "CLAUDE.md";
}

export type OmpProjectRequest =
  | { op: "omp-project-add" | "omp-project-remove"; cwd: string }
  | { op: "omp-project-info"; cwd: string }
  | { op: "omp-project-artwork"; paths: string[] }
  | { op: "omp-project-create"; folder: string; name: string }
  | { op: "omp-project-clone"; repository: string; folder: string; name: string }
  | { op: "omp-project-clone-status" | "omp-project-clone-cancel"; id: string };

export interface OmpProjectReply {
  ompClone?: OmpClone;
  ompProjectInfo?: OmpProjectInfo;
  ompProjectArtwork?: Record<string, string>;
  ompCreatedProject?: string;
}
