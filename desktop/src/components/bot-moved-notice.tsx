import type { Bot } from "../model";
import { Button } from "../ui/button";

/** Said once, quietly, to a bot that moved to Ryoni. Dismissing it is saved with the bot. */
export function BotMovedNotice({ bot, dismiss }: { bot: Bot; dismiss: () => void }) {
  if (!bot.movedFrom || bot.movedFrom.dismissed) return null;
  return <p className="bot-moved" role="status">
    <span>Now runs on Ryoni. Its chats, notes, schedule and access stayed.</span>
    <Button size="xs" variant="ghost-muted" onClick={dismiss}>Dismiss</Button>
  </p>;
}

export const dismissedMove = (bot: Bot): Partial<Bot> => ({ movedFrom: bot.movedFrom && { ...bot.movedFrom, dismissed: true } });
