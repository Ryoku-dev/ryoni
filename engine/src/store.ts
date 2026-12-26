import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { initialWorkspace, normalizeWorkspace } from "../../desktop/src/fixtures";
import { sharedModel, type Workspace } from "../../desktop/src/model";
import { renamedLocal } from "../../desktop/src/harness/local-api";
import { isRyoniDefault } from "../../desktop/src/harness/harness-api";
import { engineHome } from "./paths";

interface State { revision: number; workspace: Workspace; imported: boolean; sessions?: Record<string, unknown> }
type Update<T> = { workspace?: Workspace; imported?: boolean; result: T };
type Change<T> = (state: State) => Update<T> | Promise<Update<T>>;

export async function openStore() {
  await mkdir(engineHome, { recursive: true, mode: 0o700 });
  const path = join(engineHome, "workspace.json");
  let state: State = { revision: 0, workspace: initialWorkspace(), imported: false }, renamed = false;
  try {
    const raw = JSON.parse(await readFile(path, "utf8")) as State;
    const workspace = normalizeWorkspace(raw.workspace);
    if (!workspace || !Number.isSafeInteger(raw.revision)) throw new Error("Ryoni could not read the saved workspace.");
    state = { ...raw, workspace };
    renamed = [...raw.workspace.bots, raw.workspace.preferences?.sharedModel].some(choice => choice && renamedLocal(choice) !== choice);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  // An untouched default is saved as the empty choice older builds read as Ryoni Auto, so going back a version works.
  const saved = (key: string, value: unknown) => key === "sharedModel" && isRyoniDefault((value as typeof sharedModel).provider, (value as typeof sharedModel).model)
    ? { ...sharedModel, thinkingLevel: (value as typeof sharedModel).thinkingLevel } : value;
  let queue = Promise.resolve();
  const listeners = new Set<() => void>();
  const store = {
    read: () => state,
    /** Called after every saved change. */
    onChange(listener: () => void) { listeners.add(listener); },
    write<T>(change: Change<T>) {
      const job = queue.then(async () => {
        const { workspace, imported, result } = await change(state);
        if (workspace || imported !== undefined) {
          const next = { ...state, revision: state.revision + 1, workspace: workspace ?? state.workspace, imported: imported ?? state.imported };
          const temporary = path + ".new";
          try {
            await writeFile(temporary, JSON.stringify(next, saved), { mode: 0o600, flush: true });
            await rename(temporary, path);
            state = next;
            for (const listener of listeners) listener();
          } finally {
            await rm(temporary, { force: true });
          }
        }
        return result;
      });
      queue = job.then(() => undefined, () => undefined);
      return job;
    },
  };
  // At once, so that an older Ryoni also finds Ryoni Local under the name it refuses.
  if (renamed) await store.write(({ workspace }) => ({ workspace, result: undefined }));
  return store;
}
