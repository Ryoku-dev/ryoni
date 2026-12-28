import {
  ChatCircleTextIcon, CodeIcon, TrayIcon, RobotIcon as Bot, CalendarDotsIcon as CalendarClock, ClipboardTextIcon as ClipboardList, StethoscopeIcon,
  TreeStructureIcon, UsersThreeIcon, DotsThreeIcon, TargetIcon, SidebarSimpleIcon as PanelLeftClose, HardDrivesIcon, GearSixIcon as Settings, NotePencilIcon as SquarePen,
} from "@phosphor-icons/react";
import { DropdownMenu as Menu } from "radix-ui";
import { SelectionMotion } from "../ui/selection-motion";
import { Tooltip } from "../ui/tooltip";
import { Button } from "../ui/button";
import { contextDragging } from "../lib/context-drag";
import { SidebarResizer } from "../lib/sidebar-frame";
import { OniEyeIcon, railWords, useRailState } from "./computer-task";
import { RailUpdate } from "./desktop-updates";
import { BotSidebarGroup, type BotSidebarActions } from "./bot-sidebar-group";

/** "chat" and "code" are the two tabs of Ryoni's own chats. "chats" is the bots' conversations. */
export type Activity = "dashboard" | "inbox" | "chats" | "bots" | "goals" | "tasks" | "routines" | "chat" | "code" | "vision";

const sections = [
  { id: "chat", label: "Chat", caption: "Chat", icon: ChatCircleTextIcon },
  { id: "code", label: "Code", caption: "Code", icon: CodeIcon },
  { id: "vision", label: "Oni Vision", caption: "Vision", icon: OniEyeIcon },
  { id: "inbox", label: "Inbox", caption: "Inbox", icon: TrayIcon },
  { id: "bots", label: "Bots", caption: "Bots", icon: Bot },
  { id: "routines", label: "Schedule", caption: "Schedule", icon: CalendarClock },
] as const;

export function ActivityRail({ activity, waiting, onSelect, onSettings, environment, openEnvironments, openDoctor }: {
  activity: Activity;
  waiting: number;
  onSelect: (activity: Activity) => void;
  onSettings: () => void;
  environment?: string;
  openEnvironments?: () => void;
  openDoctor?: () => void;
}) {
  const oni = useRailState();
  return (
    <nav className="activity-rail" aria-label="Workspace views">
      <Tooltip label="Dashboard" side="right" target={<button type="button" className="rail-mark" aria-label="Dashboard"
        aria-current={activity === "dashboard" ? "page" : undefined} onClick={() => onSelect("dashboard")} />} />
      <div className="activity-sections selection-track">
        <SelectionMotion selector=".rail-action[aria-current=page]" />
        {sections.map(({ id, label, caption, icon: Icon }) => {
          const state = id === "vision" ? oni : undefined;
          return <div className="rail-item" data-section-gap={id === "inbox" || undefined} key={id}>
            <Button className="rail-action" variant="ghost-muted" size="icon" title={label} tooltipSide="right"
              aria-label={id === "inbox" && waiting ? `Inbox, ${waiting} waiting` : state ? `${label}, ${railWords[state]}` : label} aria-current={activity === id || (id === "bots" && (activity === "chats" || activity === "goals" || activity === "tasks")) ? "page" : undefined}
              data-drag-open={id === "chat" || id === "code" || id === "bots" || undefined} onClick={() => onSelect(id === "bots" && contextDragging() ? "chats" : id)}>
              <Icon weight="fill" />
              <span>{state === "needs" ? railWords.needs : caption}</span>
            </Button>
            {state && <i className="rail-oni" data-state={state} aria-hidden="true" />}
            {id === "inbox" && waiting > 0 && <b className="rail-badge" aria-hidden="true">{waiting > 99 ? "99+" : waiting}</b>}
          </div>;
        })}
      </div>
      <div className="rail-end rail-item">
        {environment && <Button className="rail-action rail-ssh" variant="ghost-muted" size="icon" aria-label={`SSH environment ${environment}`}
          title={`SSH environment ${environment}`} tooltipSide="right" onClick={openEnvironments}>
          <HardDrivesIcon weight="duotone" /><span>SSH</span>
        </Button>}
        <RailUpdate />
        {openDoctor && <Button className="rail-action" variant="ghost-muted" size="icon" aria-label="Ask Doctor" title="Ask Doctor"
          tooltipSide="right" onClick={openDoctor}><StethoscopeIcon /><span>Doctor</span></Button>}
        <Button className="rail-action" variant="ghost-muted" size="icon" aria-label="Settings" title="Settings" tooltipSide="right"
          onClick={onSettings}><Settings weight="fill" /><span>Settings</span></Button>
      </div>
    </nav>
  );
}

export function Sidebar({ actions, expanded, onClose, onNewThread }: {
  actions: BotSidebarActions; expanded: boolean; onClose: () => void; onNewThread: () => void;
}) {
  return <>
    {expanded && <button className="nav-scrim" aria-label="Dismiss sidebar" onClick={onClose} />}
    <aside className="sidebar" data-expanded={expanded || undefined} aria-label="Bot conversations">
      <div className="sidebar-heading">
        <h2>Bots</h2>
        <div>
          <Menu.Root modal={false}>
            <Menu.Trigger asChild><Button variant="ghost-muted" size="icon-sm" title="Bot tools" aria-label="Bot tools"><DotsThreeIcon weight="bold" /></Button></Menu.Trigger>
            <Menu.Portal><Menu.Content align="start" sideOffset={6} className="omp-thread-menu" collisionPadding={8}>
              <Menu.Item aria-label="Work history" onSelect={actions.openWork}><ClipboardList /> Work history</Menu.Item>
              <Menu.Item onSelect={actions.openTeams}><UsersThreeIcon /> Teams and plans</Menu.Item>
              <Menu.Item onSelect={actions.openMap}><TreeStructureIcon /> Team map</Menu.Item>
            </Menu.Content></Menu.Portal>
          </Menu.Root>
          <Button variant="ghost-muted" size="icon-sm" aria-label="New conversation" title="Choose a bot for a new chat"
            onClick={onNewThread}><SquarePen /></Button>
          <Button className="close-nav" variant="ghost-muted" size="icon-sm" aria-label="Close sidebar" title="Close sidebar" aria-keyshortcuts="Control+B" onClick={onClose}><PanelLeftClose /></Button>
        </div>
      </div>
      <div className="bot-quick-actions">
        <Button type="button" variant="outline" size="sm" onClick={actions.createBot}><Bot />New bot</Button>
        <Button type="button" size="sm" onClick={actions.newGoal}><TargetIcon />New goal</Button>
      </div>
      <div className="sidebar-scroll omp-navigation-scroll selection-track">
        <BotSidebarGroup {...actions} />
        <SelectionMotion selector=".bot-sidebar-card[data-active]" />
      </div>
      <SidebarResizer />
    </aside>
  </>;
}
