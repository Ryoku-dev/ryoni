/** Chat and Code are two tabs over one list of chats. A Chat chat is one with no project, whatever agent runs it. */
export type ChatKind = "chat" | "code";

export const isChatChat = (chat: { local?: boolean; harness?: string }) => !!chat.local;
export const chatKindOf = (chat: { local?: boolean; harness?: string }): ChatKind => isChatChat(chat) ? "chat" : "code";
/** Where a chat's files are: its own folder when it has no project, else the project. */
export const chatFolder = (chat?: { cwd: string; workdir?: string }) => chat?.workdir ?? chat?.cwd;
