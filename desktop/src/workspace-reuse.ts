import type { Workspace } from "./model";

// The engine sends the whole workspace on every fetch, and the window keeps a copy of it alive in
// the props of every component that has not re-rendered since that copy was made. A view that
// fetches on a timer therefore holds hundreds of copies at once. Each copy used to carry its own
// copy of every bot, thread, task and message text, which is what filled the heap; sharing every
// part that did not change makes a new copy cost only what actually changed.

type Row = Record<string, unknown>;

const isRow = (value: unknown): value is Row => typeof value === "object" && value !== null && !Array.isArray(value);

const rowId = (value: unknown) => (isRow(value) && typeof value.id === "string" ? value.id : undefined);

/** A list keeps the last copy's identity when every item in it can be shared. */
function shareList(previous: unknown[], next: unknown[]): unknown[] {
  const byId = new Map<string, unknown>();
  for (const item of previous) {
    const id = rowId(item);
    if (id !== undefined) byId.set(id, item);
  }
  const out: unknown[] = new Array(next.length);
  let allShared = true;
  for (let index = 0; index < next.length; index++) {
    const item = next[index];
    const id = rowId(item);
    const before = id !== undefined ? byId.get(id) : previous[index];
    const kept = shareValue(before, item);
    out[index] = kept;
    if (before === undefined || kept !== before) allShared = false;
  }
  return allShared && next.length === previous.length ? previous : out;
}

/** A row keeps the last copy's identity when no field changed, and shares the fields that did not. */
function shareRow(previous: Row, next: Row): Row {
  const nextKeys = Object.keys(next);
  const sameShape = nextKeys.length === Object.keys(previous).length
    && nextKeys.every(key => Object.prototype.hasOwnProperty.call(previous, key));
  let out: Row | undefined = sameShape ? undefined : { ...next };
  let unchanged = sameShape;
  for (const key of nextKeys) {
    const kept = shareValue(previous[key], next[key]);
    if (out) {
      out[key] = kept;
    } else if (kept !== next[key]) {
      out = { ...next };
      out[key] = kept;
    }
    if (kept !== previous[key]) unchanged = false;
  }
  if (unchanged) return previous;
  return out ?? next;
}

function shareValue(previous: unknown, next: unknown): unknown {
  if (previous === next) return next;
  if (Array.isArray(previous) && Array.isArray(next)) return shareList(previous, next);
  if (isRow(previous) && isRow(next)) return shareRow(previous, next);
  return next;
}

/** The new workspace, with every part of it that did not change shared with the previous copy. */
export function shareWorkspace(previous: Workspace | undefined, next: Workspace): Workspace {
  if (!previous) return next;
  return shareValue(previous, next) as Workspace;
}
