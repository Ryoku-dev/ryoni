import type { OmpActivity } from "../chat/transcript-api";

// Picture searches are not here: their grid is drawn in the chat, and a panel opened for them is empty when none came back.
const readers = new Set(["web_read", "web_browse"]);
const opening = new Set(["open", "goto", "navigate"]);

/** The address a browse step opened, or nothing for a click, a key or any other step. */
function browsed(row: OmpActivity) {
  const [action, target] = row.summary?.split(" · ") ?? [];
  return action && target && opening.has(action) && URL.canParse(target) ? target : undefined;
}

/**
 * The pages the agent read in this turn, oldest first. A quick read never goes
 * through the visible browser, so the panel is told about it from the rows the chat already has.
 */
export function agentReads(rows: readonly OmpActivity[] | undefined): OmpActivity[] {
  return (rows ?? []).flatMap(row => [
    ...(readers.has(row.name) && (row.name === "web_browse" ? browsed(row) : true) ? [row] : []),
    ...agentReads(row.children),
  ]);
}

export const readAddress = (row: OmpActivity) => row.page?.url ?? (row.name === "web_browse" ? browsed(row) : URL.canParse(row.summary ?? "") ? row.summary : undefined);

/**
 * The newest page a browse step opened, for the panel to open on. A quick read draws nothing in the
 * browser, so opening the panel for it would only show an empty "Open a page".
 */
export const opensForReading = (live: readonly OmpActivity[] | undefined) => agentReads(live).filter(row => row.name === "web_browse").at(-1);

/**
 * The reads the panel shows: this turn's while it runs, then the last answer's so the panel keeps what
 * the agent looked at. A panel the owner opened to browse shows no past turn, or it would look as if the
 * agent were reading now.
 */
export function panelReads(live: readonly OmpActivity[] | undefined, messages: readonly { activity?: readonly OmpActivity[] }[] | undefined, userOpened: boolean) {
  if (live?.length) return agentReads(live);
  return userOpened ? [] : agentReads(messages?.filter(message => message.activity?.length).at(-1)?.activity);
}
