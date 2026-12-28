import { CaretDownIcon, CheckIcon, GearSixIcon } from "@phosphor-icons/react";
import { DropdownMenu as Menu } from "radix-ui";
import { useEffect, useState } from "react";
import type { OmpModelRow } from "../../chat/chat-api";
import type { EngineCall } from "../../engine-api";
import { harnessNames, isHarness, type HarnessId, type HarnessStatus } from "../../harness/harness-api";
import { builtInLabel, canRun, harnessGroups, installedLabel } from "../../harness/harness-labels";
import { renamedLocal } from "../../harness/local-api";
import type { ChatKind } from "../../chat/chat-kind";
import { useHarnesses } from "../../harness/use-harnesses";
import { environmentStorageKey } from "../../ssh-environment-api";
import { Button } from "../../ui/button";
import { HarnessMark } from "../../ui/harness-mark";
import type { BotCharacter } from "../../bot-characters";
import type { Permission } from "../../model";
import { BotPortrait } from "../../ui/bot-portrait";
import "./new-chat.css";

type Choice = { harness: HarnessId; model?: OmpModelRow; effort?: string };
/** Chat keeps one agent and model choice for the tab. Code remembers them for each project, so a project reopens as it was left. */
const choiceKey = (kind: ChatKind, project?: string) => environmentStorageKey(kind === "chat" ? "ryoni.chat-choice" : `ryoni.code-choice.${project ?? ""}`);
function validChoice(choice: Choice | undefined) {
  return isHarness(choice?.harness) && (!choice!.model || (typeof choice!.model.id === "string" &&
    typeof choice!.model.provider === "string" && (!choice!.model.thinking || Array.isArray(choice!.model.thinking)))) ? choice : undefined;
}
export function savedChoice(kind: ChatKind = "code", project?: string): Choice | undefined {
  if (kind === "code" && !project) return undefined;
  try { return validChoice(JSON.parse(localStorage.getItem(choiceKey(kind, project)) ?? "null")); } catch { /* Start with the configured default. */ }
}

/** What an earlier version remembered under Ryoni Local's old name. The older Ryoni reads the same storage. */
export function renameSavedChoices() {
  for (const key of Object.keys(localStorage)) if (/^ryoni\.(?:chat|code)-choice\b/.test(key)) try {
    const choice = JSON.parse(localStorage.getItem(key)!) as Choice, model = choice.model && renamedLocal(choice.model);
    if (model !== choice.model) localStorage.setItem(key, JSON.stringify({ ...choice, model }));
  } catch { /* savedChoice drops what it cannot read. */ }
}

/** Changing the model inside a chat counts too: the next one in that tab, or project, starts where this one was. */
export function rememberChoice(kind: ChatKind, project: string | undefined, next?: Choice) {
  if (kind === "code" && !project) return;
  try {
    if (next) localStorage.setItem(choiceKey(kind, project), JSON.stringify(next));
    else localStorage.removeItem(choiceKey(kind, project));
  } catch { /* The choice is still in memory. */ }
}

// A draft belongs to this window. Choosing a model here never changes the defaults
// used by bots or by other chats.
export function useNewChat(call: EngineCall, active: boolean, scope: { kind?: ChatKind; project?: string } = {}) {
  const kind = scope.kind ?? "code", project = scope.project;
  const { harnesses, defaultHarness } = useHarnesses(call, active);
  const [choice, updateChoice] = useState(() => savedChoice(kind, project));
  const [permission, setPermission] = useState<"ask" | "full" | "default">("full");
  const [plan, setPlan] = useState(false);
  // A project of its own remembers its own agent and model.
  const [seen, setSeen] = useState(project);
  if (seen !== project) { setSeen(project); updateChoice(savedChoice(kind, project)); }
  function setChoice(next?: Choice) { updateChoice(next); rememberChoice(kind, project, next); }
  // A kept agent that was uninstalled or switched off drops the choice, so Chat falls back to Ryoni and Code to the default.
  const usable = choice && (!harnesses.length || harnesses.some(row => row.id === choice.harness && row.installed && row.enabled)) ? choice : undefined;
  const harness = usable?.harness ?? (kind === "chat" ? "ryoni" : defaultHarness);
  const status = harnesses.find(row => row.id === harness);
  const [ompDefault, setOmpDefault] = useState<OmpModelRow>();
  const showOmpDefault = active && harness === "omp" && !usable?.model && status?.installed;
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
  const pin = active && harness === "ryoni" && !usable?.model;
  useEffect(() => {
    setPinned(previous => pin ? preferred ?? previous ?? fallback : undefined);
  }, [pin, preferred, fallback]);
  const shown = preferred ?? (pin && pinned ? pinned : fallback);
  const model = usable?.model ?? (harness === "omp" ? ompDefault : shown && {
    provider: shown.provider, id: shown.id, name: shown.name, thinking: shown.efforts, thinkingLevel: shown.effort,
  });
  // Removing a provider must not silently send a saved draft to another one.
  const missingModel = harness === "ryoni" && status?.enabled && !status.models.some(row => row.provider === model?.provider && row.id === model.id);
  const target = harness === "ryoni" ? model : usable?.model;
  // Plan first exists only on Ryoni's own harness and only in Code.
  const planning = plan && kind === "code" && harness === "ryoni";
  const start = (cwd?: string, standIn?: OmpModelRow) => call({
    op: "omp-chat-new", cwd, harness, permission,
    model: (standIn ?? target) && { provider: (standIn ?? target)!.provider, id: (standIn ?? target)!.id, name: (standIn ?? target)!.name },
    thinkingLevel: usable?.effort, plan: planning || undefined,
  });
  return {
    harnesses, harness, model, start, permission, setPermission,
    ready: !!status?.installed && status.enabled && !missingModel,
    missingModel,
    noChoice: harness === "ryoni" && !usable?.model,
    custom: !!usable?.model,
    plan: planning, setPlan, canPlan: kind === "code" && harness === "ryoni",
    choose: (id: HarnessId) => setChoice({ harness: id }),
    pick: (row: OmpModelRow) => setChoice({ harness, model: row }),
    effort: model?.thinking?.length ? {
      levels: model.thinking, value: usable?.effort ?? model.thinkingLevel,
      change: async (effort: string) => { setChoice({ harness, model, effort }); return true; },
    } : undefined,
    /** An open chat changed its model or effort. */
    keep: (next: Choice, cwd?: string) => { rememberChoice(kind, cwd, next); if (kind === "chat") updateChoice(next); },
    // The agent and model stay with the tab or the project; what resets is this draft's own access and plan.
    reset: () => { setPermission("full"); setPlan(false); },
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
  ryoku: ["What look is my desktop using?", "Where can I change my keyboard shortcuts?", "Help me write a short email."],
  other: ["What can you do on this computer?", "Help me write a short email.", "Plan a week of dinners."],
};

/** The welcome says only what is true now: free models when the pool has one answering, the chat's real access. */
const chatExamples = { ryoku: ["Help me write a short email.", "What look is my desktop using?", "Plan a week of dinners."],
  other: ["Help me write a short email.", "What can you do on this computer?", "Plan a week of dinners."] };

/** Chat is for anything, so its welcome says that and offers a few ordinary starts. */
export function ChatWelcome({ draft, again, earlier, ryoku, pool }: { draft: (text: string) => void; again?: boolean; earlier?: boolean; ryoku?: boolean; pool?: { ready: boolean; keyless?: boolean } }) {
  const free = pool?.ready ? pool.keyless ? " Free models are on, so you need no key." : " Free models are on." : "";
  return <div className="new-chat-intro">
    <h2>{again ? "A new topic" : "What can I help with?"}</h2>
    <p className="new-chat-about">{earlier ? "The last one is under Earlier topics." : again ? "Ask anything, or start from one of these." : `Ask anything, or have Ryoni look something up, read a file or make one. Your conversation carries on where you left it.${free}`}</p>
    <ol className="new-chat-welcome" aria-label="Try a question">
      {chatExamples[ryoku ? "ryoku" : "other"].map(text => <li key={text}><Button type="button" variant="ghost-muted" size="sm" onClick={() => draft(text)}>{text}</Button></li>)}
    </ol>
  </div>;
}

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
      {!harnesses.length && <span role="status">Checking harnesses…</span>}
      {(() => {
        const { builtIn, installed } = harnessGroups(harnesses.filter(canRun));
        const item = (row: HarnessStatus, note?: string) => <Menu.Item key={row.id} onSelect={() => { if (row.id !== harness) choose(row.id); }}>
          <HarnessMark harness={row.id} size={16} />{harnessNames[row.id]}{note && <small className="new-chat-harness-note">{note}</small>}
          {row.id === harness && <CheckIcon className="omp-thread-menu-arrow" aria-label="Selected" />}
        </Menu.Item>;
        return <>
          {builtIn.map(row => item(row, builtInLabel))}
          {!!installed.length && <Menu.Separator />}
          {!!installed.length && <Menu.Group aria-label={installedLabel}><Menu.Label>{installedLabel}</Menu.Label>{installed.map(row => item(row))}</Menu.Group>}
        </>;
      })()}
      <Menu.Separator />
      <Menu.Item onSelect={manage}><GearSixIcon />Manage agents</Menu.Item>
    </Menu.Content></Menu.Portal>
  </Menu.Root>;
}
