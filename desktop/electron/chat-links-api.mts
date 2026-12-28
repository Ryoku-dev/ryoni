export type RyoniChatLink = ({ kind: "omp"; id: string } | { kind: "bot"; botId: string; id: string }) & { prompt?: string };
export const launchViews = ["chats", "inbox", "bots", "goals", "tasks", "routines", "dashboard", "new-chat", "new-task", "oni-helper-settings", "ryoku-settings", "vision"] as const;
export type RyoniLaunchTarget = RyoniChatLink | { kind: "view"; view: typeof launchViews[number] };

/** Links the desktop may open Ryoni with: a conversation, or `ryoni://view/inbox` and friends. */
export function parseLaunchLink(value: string): RyoniLaunchTarget | undefined {
  // Oni Vision is also reached by its short name.
  const view = value === "ryoni://vision" ? "vision" : launchViews.find(name => value === `ryoni://view/${name}`);
  return view ? { kind: "view", view } : parseRyoniChatLink(value);
}

const ompId = /^[a-z0-9][a-z0-9-]{5,89}$/i;
const botId = /^[a-z0-9:-]{1,90}$/i;
const promptId = /^[a-z0-9-]{1,128}$/i;

export function ryoniChatLink(thread: RyoniChatLink) {
  const path = thread.kind === "omp" ? `ryoni://chat/${thread.id}` : `ryoni://bot/${thread.botId}/${thread.id}`;
  return thread.prompt ? `${path}#prompt=${thread.prompt}` : path;
}

export function parseRyoniChatLink(value: string): RyoniChatLink | undefined {
  if (typeof value !== "string" || value.length > 360) return;
  const [path, fragment, extra] = value.trim().split("#");
  const prompt = fragment?.startsWith("prompt=") ? fragment.slice(7) : undefined;
  if (extra !== undefined || fragment !== undefined && !promptId.test(prompt ?? "")) return;
  const target = prompt ? { prompt } : {};
  const direct = /^ryoni:\/\/chat\/([a-z0-9-]+)$/i.exec(path);
  if (direct && ompId.test(direct[1])) return { kind: "omp", id: direct[1], ...target };
  const bot = /^ryoni:\/\/bot\/([a-z0-9:-]+)\/([a-z0-9:-]+)$/i.exec(path);
  if (bot && botId.test(bot[1]) && botId.test(bot[2])) return { kind: "bot", botId: bot[1], id: bot[2], ...target };
}
