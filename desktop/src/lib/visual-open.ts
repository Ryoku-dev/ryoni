import type { OmpActivity } from "../chat/transcript-api";
import { actionHost } from "./tool-phrase";

export function visualRows(rows: readonly OmpActivity[]): OmpActivity[] {
  return rows.flatMap(row => [...(row.visual ? [row] : []), ...visualRows(row.children ?? [])]);
}

export const isBrowserOpening = (action?: string) => action === "open" || action === "new";

function addressedBrowser(row: OmpActivity) {
  return row.visual === "browser" && row.name === "ryoni_browser" &&
    isBrowserOpening(row.summary?.split(" · ", 1)[0]) && actionHost(row.summary);
}

/**
 * The side panel opens for a browser the owner can watch, once its page is there, or for desktop
 * control. Searching, fetching, walking a page headless and showing picks stay in the chat: opening
 * for them, or while a page still loads, gave half the window to a bare link.
 */
export const opensPanel = (live: readonly OmpActivity[] | undefined): OmpActivity | undefined =>
  visualRows(live ?? []).filter(row => row.visual === "computer" || (row.state === "complete" && addressedBrowser(row))).at(-1);
