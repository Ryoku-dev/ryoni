import type { OmpWorkspaceChange } from "../projects/workspace-api";

type Changes = { count: number; added: number; removed: number; files: OmpWorkspaceChange[] };
type Step = { name: string; resultFile?: string; children?: Step[] };
type Turn = { role: string; activity?: Step[] };

/**
 * The project's Git diff holds everything uncommitted, including what the owner left there. A chat
 * claims only the files its own write and edit steps touched: this turn (the last one) or every turn.
 */
export function changesBy(changes: Changes, messages: readonly Turn[], cwd: string, turn: "last" | "all"): Changes | undefined {
  const start = turn === "last" ? messages.map(message => message.role).lastIndexOf("user") + 1 : 0;
  const base = cwd.replace(/\/+$/, "") + "/";
  const touched = new Set<string>();
  const walk = (steps: readonly Step[] = []) => steps.forEach(step => {
    if ((step.name === "write" || step.name === "edit") && step.resultFile) {
      touched.add(step.resultFile.startsWith("/") ? step.resultFile : base + step.resultFile.replace(/^\.\//, ""));
    }
    walk(step.children);
  });
  messages.slice(start).forEach(message => walk(message.activity));
  const files = changes.files.filter(file => [...touched].some(path => path.endsWith("/" + file.path) && base.startsWith(path.slice(0, -file.path.length))));
  if (!files.length) return;
  return { count: files.length, added: files.reduce((sum, file) => sum + file.added, 0),
    removed: files.reduce((sum, file) => sum + file.removed, 0), files };
}

/** The card under a turn names the same files as the header, and shows only after a turn that wrote one. */
export const cardChanges = (changes: Changes, messages: readonly Turn[], cwd: string) =>
  changesBy(changes, messages, cwd, "last") && changesBy(changes, messages, cwd, "all");
