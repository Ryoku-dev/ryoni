import { CaretDownIcon, CheckIcon, GearSixIcon } from "@phosphor-icons/react";
import { DropdownMenu as Menu } from "radix-ui";
import { useEffect, useState } from "react";
import type { OmpModelRow } from "../../chat/chat-api";
import type { EngineCall } from "../../engine-api";
import { harnessNames, isHarness, type HarnessId, type HarnessStatus } from "../../harness/harness-api";
import { useHarnesses } from "../../harness/use-harnesses";
import { environmentStorageKey } from "../../ssh-environment-api";
import { Button } from "../../ui/button";
import { HarnessMark } from "../../ui/harness-mark";
import type { BotCharacter } from "../../bot-characters";
import type { Permission } from "../../model";
import { BotPortrait } from "../../ui/bot-portrait";
import "./new-chat.css";

type Choice = { harness: HarnessId; model?: OmpModelRow; effort?: string };
const choiceKey = () => environmentStorageKey("ryoni.new-chat-choice");
function savedChoice(): Choice | undefined {
  try {
    const choice = JSON.parse(sessionStorage.getItem(choiceKey()) ?? "null");
    if (isHarness(choice?.harness) && (!choice.model || (typeof choice.model.id === "string" &&
      typeof choice.model.provider === "string" && (!choice.model.thinking || Array.isArray(choice.model.thinking))))) return choice;
  } catch { /* Start with the configured default. */ }
}

// A draft belongs to this window. Choosing a model here never changes the defaults
// used by bots or by other chats.
export function useNewChat(call: EngineCall, active: boolean) {
  const { harnesses, defaultHarness } = useHarnesses(call, active);
  const [choice, updateChoice] = useState(savedChoice);
  const [permission, setPermission] = useState<"ask" | "full" | "default">("full");
  function setChoice(next?: Choice) {
    updateChoice(next);
    try {
      if (next) sessionStorage.setItem(choiceKey(), JSON.stringify(next));
      else sessionStorage.removeItem(choiceKey());
    } catch { /* The choice is still in memory. */ }
  }
  const harness = choice?.harness ?? defaultHarness;
  const status = harnesses.find(row => row.id === harness);
  const [ompDefault, setOmpDefault] = useState<OmpModelRow>();
  const showOmpDefault = active && harness === "omp" && !choice?.model && status?.installed;
  useEffect(() => {
    if (!showOmpDefault) return;
    let live = true;
    void call({ op: "omp-model-picker", harness: "omp", query: "", limit: 80 }).then(reply => {
      if (live) setOmpDefault(reply?.ompModelPicker?.rows.find(row => row.current && !row.role));
    });
    return () => { live = false; };
  }, [call, showOmpDefault]);

  const preferred = status?.models.find(row => row.default);
  const fallback = status?.models[0];
  // Keep the last implicit pick if it disappears, so we don't silently send with another model.
  // A newly available default can replace a fallback, but never an explicit choice.
  const [pinned, setPinned] = useState<typeof fallback>();
  const pin = active && harness === "ryoni" && !choice?.model;
  useEffect(() => {
    setPinned(previous => pin ? preferred ?? previous ?? fallback : undefined);
  }, [pin, preferred, fallback]);
  const shown = preferred ?? (pin && pinned ? pinned : fallback);
  const model = choice?.model ?? (harness === "omp" ? ompDefault : shown && {
    provider: shown.provider, id: shown.id, name: shown.name, thinking: shown.efforts, thinkingLevel: shown.effort,
  });
  // Removing a provider must not silently send a saved draft to another one.
  const missingModel = harness === "ryoni" && status?.enabled && !status.models.some(row => row.provider === model?.provider && row.id === model.id);
  const target = harness === "ryoni" ? model : choice?.model;
  const start = (cwd?: string) => call({
    op: "omp-chat-new", cwd, harness, permission,
    model: target && { provider: target.provider, id: target.id, name: target.name },
    thinkingLevel: choice?.effort,
  });
  return {
    harnesses, harness, model, start, permission, setPermission,
    ready: !!status?.installed && status.enabled && !missingModel,
    missingModel,
    custom: !!choice?.model,
    choose: (id: HarnessId) => setChoice({ harness: id }),
    pick: (row: OmpModelRow) => setChoice({ harness, model: row }),
    effort: model?.thinking?.length ? {
      levels: model.thinking, value: choice?.effort ?? model.thinkingLevel,
      change: async (effort: string) => { setChoice({ harness, model, effort }); return true; },
    } : undefined,
    reset: () => { setChoice(undefined); setPermission("full"); },
  };
}

const crew: BotCharacter[] = ["star", "sprout", "crown", "book", "chat"];
const firstSendKey = "ryoni.first-message-sent";
/** The welcome is for the first new chat only: once a message has gone out it never shows again. */
export const welcomed = () => { try { return localStorage.getItem(firstSendKey) === "1"; } catch { return false; } };
export const markWelcomed = () => { try { localStorage.setItem(firstSendKey, "1"); } catch { /* It shows once more. */ } };

const accessWords: Record<Permission | "default", string> = {
  full: "Full access means it can use your files and run commands without asking each time.",
  ask: "It asks before it uses your files or runs commands.",
  "read-only": "It can only read.",
  default: "Its access follows your Ryoni settings.",
};
const examples = {
  ryoku: ["What look is my desktop using?", "Where can I change my keyboard shortcuts?", "How can you help me with a project?"],
  other: ["What can you do on this computer?", "Help me write a short email.", "How can you help me with a project?"],
};

/** The welcome says only what is true now: free models when the pool has one answering, the chat's real access. */
export function NewChatArt({ draft, ryoku, pool, access = "default" }: {
  draft?: (text: string) => void; ryoku?: boolean; pool?: { ready: boolean; keyless?: boolean }; access?: Permission | "default";
}) {
  const free = pool?.ready ? pool.keyless ? " Free models are on, so you need no key." : " Free models are on." : "";
  return <div className="new-chat-intro">
    <div className="new-chat-crew">{crew.map(character => <BotPortrait key={character} character={character} animate />)}</div>
    <h2>{draft ? "Welcome to Ryoni" : "What are we working on?"}</h2>
    {draft && <p className="new-chat-about">Ryoni is an assistant that works on your computer.{free} {accessWords[access]} You can change that below.</p>}
    {draft && <ol className="new-chat-welcome" aria-label="Try a question">
      {examples[ryoku ? "ryoku" : "other"].map(text =>
        <li key={text}><Button type="button" variant="ghost-muted" size="sm" onClick={() => draft(text)}>{text}</Button></li>)}
    </ol>}
  </div>;
}

export function HarnessMenu({ harness, harnesses, choose, manage, disabled, open, setOpen }: {
  open: boolean; setOpen: (open: boolean) => void;
  harness: HarnessId; harnesses: HarnessStatus[]; choose: (id: HarnessId) => void; manage: () => void; disabled: boolean;
}) {
  return <Menu.Root modal={false} open={open} onOpenChange={setOpen}>
    <Menu.Trigger asChild><Button type="button" variant="ghost" size="sm" className="new-chat-harness"
      aria-label={`Choose harness, ${harnessNames[harness]}`} disabled={disabled}>
      <HarnessMark harness={harness} size={16} /><span>{harnessNames[harness]}</span><CaretDownIcon />
    </Button></Menu.Trigger>
    <Menu.Portal><Menu.Content className="omp-thread-menu new-chat-harness-menu" side="top" align="start" sideOffset={8} collisionPadding={8} aria-label="Harness">
      <Menu.Label>Harness</Menu.Label>
      {!harnesses.length && <span role="status">Checking harnesses…</span>}
      {harnesses.filter(row => row.installed && row.enabled).map(row =>
        <Menu.Item key={row.id} onSelect={() => { if (row.id !== harness) choose(row.id); }}>
          <HarnessMark harness={row.id} size={16} />{harnessNames[row.id]}
          {row.id === harness && <CheckIcon className="omp-thread-menu-arrow" aria-label="Selected" />}
        </Menu.Item>)}
      <Menu.Separator />
      <Menu.Item onSelect={manage}><GearSixIcon />Manage harnesses</Menu.Item>
    </Menu.Content></Menu.Portal>
  </Menu.Root>;
}
