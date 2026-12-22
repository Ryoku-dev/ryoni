import { CaretDownIcon, CheckIcon, LockOpenIcon, QuestionMarkIcon, ShieldCheckIcon } from "@phosphor-icons/react";
import { DropdownMenu as Menu } from "radix-ui";
import { useEffect, useRef } from "react";
import { permissionLabels, type Permission } from "../model";
import { Button } from "../ui/button";
import "./thread-menu.css";

export type ChatAccessChoice = Permission | "default";

const accessOptions = [
  { value: "read-only", detail: "Use the bot’s restricted tool set." },
  { value: "ask", detail: "Ask before using local tools." },
  { value: "full", detail: "Use files, shell commands and authorized connectors without asking." },
] as const;

/** What each access level lets the agent do, in the words the chip's label uses. */
const accessHints = { "read-only": "can only read", ask: "asks before using local tools",
  full: "can run commands and edit files" } as const satisfies Record<Permission, string>;

const managerOptions = [
  { value: "ask", detail: "Review team changes in this chat." },
  { value: "full", detail: "Manage workers, models, permissions, teams and schedules without asking." },
] as const;

export function ChatAccessMenu({ value, inherited, disabled, change, manager, configure, privacy }: {
  value?: Permission; inherited?: Permission; disabled?: boolean; change: (value: ChatAccessChoice) => void;
  manager?: boolean; configure?: () => void; privacy?: () => void;
}) {
  const access = value ?? inherited;
  const label = access ? permissionLabels[access] : "Default access";
  const hint = access ? accessHints[access] : "follows the approvals you set in the harness";
  const trigger = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  // The chat disables the trigger while it saves, so the menu cannot hand focus back; do it once it is enabled.
  useEffect(() => {
    if (disabled || !refocus.current) return;
    refocus.current = false;
    trigger.current?.focus();
  }, [disabled]);
  const Icon = access === "full" ? LockOpenIcon : ShieldCheckIcon;
  return <Menu.Root modal={false}>
    <Menu.Trigger asChild><Button ref={trigger} type="button" size="xs" variant="ghost-muted" className="chat-access-trigger" data-full={access === "full" || undefined}
      aria-label={`Access: ${label}, ${hint}`} title={`Access: ${label}, ${hint}`} disabled={disabled}>
      <Icon /><span>{label}</span><CaretDownIcon className="chat-access-caret" />
    </Button></Menu.Trigger>
    <Menu.Portal><Menu.Content side="top" align="end" sideOffset={7} collisionPadding={8} className="omp-thread-menu chat-access-menu" aria-label="Chat access"
      onCloseAutoFocus={() => { refocus.current = !!trigger.current?.disabled; }}>
      <Menu.RadioGroup value={value ?? "default"} onValueChange={next => change(next as ChatAccessChoice)}>
        <Menu.RadioItem value="default">
          <span><strong>{inherited ? "Use bot settings" : "Default access"}</strong><small>{inherited ? permissionLabels[inherited] : "Follow the approvals you set in the harness."}</small></span>
          <Menu.ItemIndicator><CheckIcon /></Menu.ItemIndicator>
        </Menu.RadioItem>
        {(manager ? managerOptions : accessOptions.filter(option => inherited || option.value !== "read-only")).map(option => <Menu.RadioItem key={option.value} value={option.value}>
          <span><strong>{permissionLabels[option.value]}</strong><small>{!inherited && option.value === "full"
            ? "Run local file and shell tools without asking." : option.detail}</small></span>
          <Menu.ItemIndicator><CheckIcon /></Menu.ItemIndicator>
        </Menu.RadioItem>)}
      </Menu.RadioGroup>
      {configure && <><Menu.Separator /><Menu.Item onSelect={configure}><ShieldCheckIcon />Change bot default</Menu.Item></>}
      {privacy && <><Menu.Separator /><Menu.Item onSelect={privacy}><QuestionMarkIcon />What can agents do?</Menu.Item></>}
    </Menu.Content></Menu.Portal>
  </Menu.Root>;
}
