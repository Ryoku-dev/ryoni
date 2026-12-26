import { controllerBotId, desktopBot, newThread, type Thread, type Workspace } from "../../desktop/src/model";
import { OmpError } from "./harness/omp/client";

export const voiceTitle = "Voice requests";
// Ryoku shows the reply in a small card and may read it aloud, so it stays short.
export const voiceContext = "The owner spoke this request to Ryoku by voice. Answer in one or two short plain sentences that read well aloud, with no markdown, lists or links. When it asks for desktop work you can do, do it, then say what you did.";

/** The bot the owner last chose answers, so voice uses the provider and model they already set up. */
export function voiceThread(workspace: Workspace): Thread {
  const usable = (id: string) => workspace.bots.find(bot => bot.id === id && !desktopBot(bot) && !bot.paused);
  const bot = usable(workspace.selectedBot) ?? usable(controllerBotId) ?? workspace.bots.find(bot => !desktopBot(bot) && !bot.paused);
  if (!bot) throw new OmpError("Add a bot in Ryoni to ask it by voice.");
  return workspace.threads.find(row => row.botId === bot.id && row.title === voiceTitle) ?? { ...newThread(bot.id), title: voiceTitle };
}

export function voiceReply(workspace: Workspace, working: boolean, threadId: string, messageId: string) {
  const message = workspace.threads.find(row => row.id === threadId)?.messages.find(row => row.id === messageId);
  if (message) return { done: true, text: message.text, failed: !!message.failed };
  return working ? { done: false } : { done: true, failed: true, text: "Ryoni stopped before it answered." };
}
