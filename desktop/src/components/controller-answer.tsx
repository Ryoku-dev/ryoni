import { ChatTeardropTextIcon, LockOpenIcon, SlidersHorizontalIcon } from "@phosphor-icons/react";
import { useMemo, useState } from "react";
import { parseRyoniChatLink } from "../chat-links-api";
import { controllerCards, type WorkerCard } from "../lib/controller-cards";
import { permissionLabels, type Bot } from "../model";
import { BotPortrait, characterOf } from "../ui/bot-portrait";
import { Button } from "../ui/button";
import { OmpAnswerBody } from "./chat/transcript";
import "./controller-answer.css";

type Actions = { open: (bot: Bot) => void; configure?: (bot: Bot) => void; defaultModel?: string };
function WorkerLink({ bot, description, href, open, configure, defaultModel }: WorkerCard & Actions) {
  const [hover, setHover] = useState(false);
  const link = href && parseRyoniChatLink(href);
  const model = bot.provider === "auto" ? defaultModel || "Ryoni default" : bot.model || bot.provider;
  const chat = () => link ? window.dispatchEvent(new CustomEvent("ryoni:open-thread", { detail: link })) : open(bot);
  return <div className="controller-worker" onPointerEnter={() => setHover(true)} onPointerLeave={() => setHover(false)}>
    <button type="button" className="worker-open" onClick={chat} aria-label={"Chat with " + bot.name}>
      <BotPortrait character={characterOf(bot)} animate={hover} />
      <strong>{bot.name}</strong><ChatTeardropTextIcon />
    </button>
    {description ? <OmpAnswerBody text={description} /> : <span className="worker-job">{bot.jobTitle || bot.purpose || "Worker"}</span>}
    <div className="worker-facts">
      <span title={bot.provider === "auto" ? "Default for bots · " + model : model}>{model}</span>
      <span>{bot.permission === "full" && <LockOpenIcon />}{permissionLabels[bot.permission]}</span>
      {configure && <Button size="icon-micro" variant="ghost-muted" aria-label={"Change access for " + bot.name}
        title="Bot access" onClick={() => configure(bot)}><SlidersHorizontalIcon /></Button>}
    </div>
  </div>;
}

export function ControllerAnswer({ text, roster, workerIds, open, configure, defaultModel }: Actions & {
  text: string; roster: Bot[]; workerIds?: string[];
}) {
  const parts = useMemo(() => controllerCards(text, roster, workerIds), [text, roster, workerIds]);
  return <div className="controller-answer">
    {parts.map((part, i) => "text" in part ? <OmpAnswerBody key={i} text={part.text} />
      : <div key={i} className="controller-workers">
        {part.cards.map((item, n) => <WorkerLink key={item.bot.id + "/" + n} {...item} open={open} configure={configure} defaultModel={defaultModel} />)}
      </div>)}
  </div>;
}
