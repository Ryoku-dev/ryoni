import {
  AlarmIcon as AlarmClock, ChatTeardropTextIcon, ArchiveIcon as Archive, TrayArrowUpIcon as ArchiveRestore,
  BellRingingIcon as BellRing, CalendarDotsIcon as CalendarClock, CaretRightIcon as ChevronRight,
  DotsThreeIcon as Ellipsis, MoonIcon as Moon, PushPinIcon as Pin, PushPinSlashIcon as PinOff, TimerIcon as TimerReset, TrashIcon,
} from "@phosphor-icons/react";
import { DropdownMenu as Menu } from "radix-ui";
import { snoozeChoices, type OmpThreadAction, type OmpThreadActivity, type OmpThreadSection, type OmpThreadState } from "../../chat/thread-state";
import { Button } from "../../ui/button";
import { ThreadCopySubmenu } from "../thread-copy-menu";

export function OmpThreadMenu({ title, chatId, open, setOpen, section, state, activity, action, custom, copy, add, remove, own }: {
  title: string; chatId: string; add?: () => void; open: boolean; setOpen: (value: boolean) => void; section: OmpThreadSection; state?: OmpThreadState;
  activity?: OmpThreadActivity; action: (action: OmpThreadAction, until?: number) => void; custom: () => void;
  copy: (value: string, label: string) => void; remove?: () => void; own: boolean;
}) {
  const removeLabel = own ? "Delete chat" : "Remove chat";
  return <Menu.Root open={open} onOpenChange={setOpen} modal={false}>
    <Menu.Trigger asChild><Button size="icon-xs" variant="ghost-muted" className="omp-thread-menu-trigger"
      aria-label={`Actions for ${title}`}><Ellipsis /></Button></Menu.Trigger>
    <Menu.Portal><Menu.Content align="end" sideOffset={4} collisionPadding={8} className="omp-thread-menu"
      onPointerUpCapture={event => {
        // A right-click can open over the pointer before release. Radix would select that item.
        if (event.button === 2) event.stopPropagation();
      }}>
      {add && <><Menu.Item onSelect={add}><ChatTeardropTextIcon /> Add to this chat</Menu.Item><Menu.Separator /></>}
      {section === "settled" ? <Menu.Item onSelect={() => action("reopen")}><ArchiveRestore /> Reopen chat</Menu.Item>
        : section === "snoozed" ? <Menu.Item onSelect={() => action("wake")}><BellRing /> Wake chat</Menu.Item>
          : <Menu.Item disabled={activity?.working || activity?.attention} onSelect={() => action("settle")}>{activity?.working || activity?.attention
            ? <><Archive /> Settle chat <em>Busy</em></> : <><Archive /> Settle chat <kbd>E</kbd></> }</Menu.Item>}
      {section !== "settled" && (state?.pinnedAt ? <Menu.Item onSelect={() => action("unpin")}><PinOff /> Unpin chat</Menu.Item>
        : <Menu.Item onSelect={() => action("pin")}><Pin /> Pin chat</Menu.Item>)}
      <Menu.Sub>
        <Menu.SubTrigger disabled={activity?.attention}><Moon /> Snooze <ChevronRight className="omp-thread-menu-arrow" /></Menu.SubTrigger>
        <Menu.Portal><Menu.SubContent className="omp-thread-menu" sideOffset={4} alignOffset={-3} collisionPadding={8}>
          {snoozeChoices(Date.now()).map(choice => <Menu.Item key={choice.label} onSelect={() => action("snooze", choice.until)}>
            <AlarmClock /> {choice.label}
          </Menu.Item>)}
          <Menu.Separator />
          <Menu.Item onSelect={() => requestAnimationFrame(custom)}><CalendarClock /> Custom…</Menu.Item>
        </Menu.SubContent></Menu.Portal>
      </Menu.Sub>
      <Menu.Separator />
      {state?.keepActive ? <Menu.Item onSelect={() => action("auto-settle")}><TimerReset /> Use automatic settlement</Menu.Item>
        : <Menu.Item onSelect={() => action("keep-active")}><AlarmClock /> Never auto-settle</Menu.Item>}
      <Menu.Separator />
      <ThreadCopySubmenu thread={{ kind: "omp", id: chatId }} copy={copy} />
      {remove && <><Menu.Separator /><Menu.Item data-destructive="" disabled={activity?.working || activity?.attention}
        onSelect={() => requestAnimationFrame(remove)}>
        <TrashIcon />{removeLabel}{activity?.working ? <em>Stop it first</em>
          : activity?.attention ? <em>Answer it first</em> : <>… <kbd>Delete</kbd></>}
      </Menu.Item></>}
    </Menu.Content></Menu.Portal>
  </Menu.Root>;
}
