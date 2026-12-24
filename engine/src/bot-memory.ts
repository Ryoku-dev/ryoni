import { appendBotNote } from "../../desktop/src/bot-files-api";
import type { ConversationApproval } from "../../desktop/src/conversation-tools-api";
import type { Bot } from "../../desktop/src/model";
import type { HostTool } from "./chat/host-tools";
import { reviewedNote } from "./conversation-approvals";
import { OmpError } from "./harness/omp/client";
import { checkSaid } from "./learning/apply";
import { changeLine, readPlace } from "./learning/notes";

/** Saves to the current bot only, and only what the owner said in this direct chat. The chat shows it with Undo. */
export function botMemoryTool(bot: Bot, origin: ConversationApproval["origin"], current: () => Bot | undefined, said: () => Promise<string[]>): HostTool {
  const { id: botId, name, memoryUse } = bot;
  function check() {
    const owner = current();
    if (origin.kind !== "bot" || !owner || owner.id !== botId || owner.name !== name || owner.memoryUse !== memoryUse || memoryUse === "off")
      throw new OmpError("The bot or its memory settings changed. The note was not saved.");
  }
  return {
    name: "ryoni_remember", label: "Remember a preference", loadMode: "essential",
    description: "Only when the user explicitly asks you to remember something, save one brief, non-sensitive note for this bot in the user's own words. It is saved at once and the user can undo it. Never edit MEMORY.md with other tools or claim success before this tool confirms it.",
    parameters: { type: "object", required: ["note"], additionalProperties: false,
      properties: { note: { type: "string", maxLength: 600, description: "A fact or preference for future conversations with this bot." } } },
    async run(input, signal) {
      check();
      const note = reviewedNote(input.note);
      checkSaid(note, await said());
      if (appendBotNote(await readPlace({ store: "bot", bot }), note).over) throw new OmpError("There is not enough room in this bot’s memory. Shorten the note or edit saved notes first.");
      signal.throwIfAborted();
      check();
      const saved = await changeLine({ store: "bot", bot }, { action: "add", text: note }, { botId, threadId: origin.id });
      return saved ? "Saved. The user sees it here and can undo it." : "This note is already saved for this bot.";
    },
  };
}
