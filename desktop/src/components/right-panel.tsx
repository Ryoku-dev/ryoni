// The tab strip, launcher and shortcuts follow T3 Code's right panel, MIT. See licenses/t3code-MIT.txt.
import {
  ArrowsInIcon, ArrowsOutIcon, BrowserIcon, ChatsCircleIcon, DotsSixVerticalIcon, FilesIcon, GitDiffIcon, HardDrivesIcon, MonitorIcon,
  PictureInPictureIcon, PlusIcon, TerminalWindowIcon, UsersIcon, XIcon, type Icon,
} from "@phosphor-icons/react";
import { DropdownMenu as Menu } from "radix-ui";
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { closedPanel, closeTab, moveTab, panelTab, readPanels, replaceTab, showTab, type PanelKind, type PanelState, type PanelTab } from "../lib/panel-state";
import { environmentStorageKey } from "../ssh-environment-api";
import { Button } from "../ui/button";
import { useFloatingBrowser } from "./floating-browser";
import { useVisualSplit } from "./visual-split";
import "./thread-menu.css";
import "./visual-workspace.css";
import "./right-panel.css";

const storageKey = () => environmentStorageKey("ryoni.right-panel.v1");
const keptChats = 60;

export const panelKinds: Record<PanelKind, { label: string; icon: Icon; key?: string }> = {
  browser: { label: "Browser", icon: BrowserIcon, key: "B" },
  terminal: { label: "Terminal", icon: TerminalWindowIcon, key: "T" },
  files: { label: "Files", icon: FilesIcon, key: "F" },
  diff: { label: "Diff", icon: GitDiffIcon, key: "D" },
  agents: { label: "Subagents", icon: UsersIcon, key: "A" },
  agent: { label: "Subagent", icon: UsersIcon },
  side: { label: "Side chat", icon: ChatsCircleIcon, key: "S" },
  computer: { label: "Desktop", icon: MonitorIcon, key: "M" },
  machine: { label: "Ryoport", icon: HardDrivesIcon, key: "V" },
};

export interface RightPanelControls {
  state: PanelState;
  tab?: PanelTab;
  show: (kind: PanelKind, options?: { ref?: string; title?: string; focus?: boolean }) => void;
  close: (id: string) => void;
  activate: (id?: string) => void;
  toggle: (open?: boolean) => void;
  maximize: () => void;
  replace: (id: string, tab: PanelTab) => void;
  move: (id: string, before: string) => void;
}

export function useRightPanel(scope: string): RightPanelControls {
  const [panels, setPanels] = useState(() => {
    try { return readPanels(localStorage.getItem(storageKey())); } catch { return {}; }
  });
  useEffect(() => {
    try { localStorage.setItem(storageKey(), JSON.stringify(Object.fromEntries(Object.entries(panels).slice(-keptChats)))); } catch { /* Session only. */ }
  }, [panels]);
  const state = panels[scope] ?? closedPanel;
  const change = useCallback((next: (state: PanelState) => PanelState) => {
    if (!scope) return;
    setPanels(({ [scope]: current = closedPanel, ...others }) => ({ ...others, [scope]: next(current) }));
  }, [scope]);
  return useMemo(() => ({
    state,
    tab: state.tabs.find(tab => tab.id === state.active),
    show: (kind, { ref, title, focus } = {}) => change(current => showTab(current, panelTab(kind, ref, title), focus)),
    close: id => change(current => closeTab(current, id)),
    activate: id => change(current => ({ ...current, open: true, active: id })),
    toggle: open => change(current => ({ ...current, open: open ?? !current.open, maximized: false })),
    maximize: () => change(current => ({ ...current, maximized: !current.maximized })),
    replace: (id, tab) => change(current => replaceTab(current, id, tab)),
    move: (id, before) => change(current => moveTab(current, id, before)),
  }), [state, change]);
}

export interface PanelChoice { kind: PanelKind; unavailable?: string }

function Launcher({ choices, launch }: { choices: PanelChoice[]; launch: (kind: PanelKind) => void }) {
  const ready = choices.filter(choice => !choice.unavailable);
  const [highlight, setHighlight] = useState(-1);
  const root = useRef<HTMLDivElement>(null);
  const shortcut = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role=menu], [role=dialog]')) return;
    const choice = ready.find(item => panelKinds[item.kind].key === event.key.toUpperCase());
    if (!choice) return;
    event.preventDefault();
    launch(choice.kind);
  });
  useEffect(() => {
    const receive = (event: KeyboardEvent) => shortcut(event);
    window.addEventListener("keydown", receive);
    return () => window.removeEventListener("keydown", receive);
  }, []);
  function keys(event: ReactKeyboardEvent) {
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (!step || !ready.length) return;
    event.preventDefault();
    const next = highlight < 0 && step < 0 ? ready.length - 1 : (highlight + step + ready.length) % ready.length;
    setHighlight(next);
    root.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")[next]?.focus();
  }
  return <div className="panel-launcher" ref={root} onKeyDown={keys}>
    <div>
      <h3>Open a surface</h3>
      {choices.map(({ kind, unavailable }) => {
        const { label, icon: Icon, key } = panelKinds[kind];
        return <button type="button" key={kind} disabled={!!unavailable} title={unavailable} onClick={() => launch(kind)}>
          <Icon size={16} /><span>{label}</span>{unavailable ? <small>{unavailable}</small> : key && <kbd>{key}</kbd>}
        </button>;
      })}
    </div>
  </div>;
}

export function RightPanel({ panel, choices, launch = panel.show, title, render, closed, waiting, onDockChange, leaving, still }: {
  onDockChange?: (docked: boolean) => void; leaving?: boolean; still?: boolean;
  panel: RightPanelControls; choices: PanelChoice[]; waiting?: boolean; launch?: (kind: PanelKind) => void;
  title?: (tab: PanelTab) => string | undefined; closed?: (tab: PanelTab) => void;
  render: (tab: PanelTab, view: { mini: boolean; resizing: boolean; active: boolean }) => ReactNode;
}) {
  const { state, tab } = panel;
  const floating = useFloatingBrowser();
  const split = useVisualSplit(floating.panel, tab?.kind === "browser" || tab?.kind === "computer" || tab?.kind === "machine");
  const strip = useRef<HTMLDivElement>(null);
  const dragged = useRef("");
  const mini = floating.active && tab?.kind === "browser";
  const expanded = !!state.maximized && !mini;
  useLayoutEffect(() => {
    if (mini || !onDockChange) return;
    onDockChange(true);
    return () => onDockChange(false);
  }, [mini, onDockChange]);
  const active = tab?.id;
  useEffect(() => { strip.current?.querySelector("[data-active]")?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [active]);
  function close(item: PanelTab) {
    panel.close(item.id);
    closed?.(item);
  }
  // Text-heavy tabs stay mounted, so a half-read diff or an unsent question survives a switch.
  const kept = state.tabs.filter(item => item.id === active || ["diff", "files", "side"].includes(item.kind));
  return <aside ref={floating.panel} className="visual-workspace right-panel" data-floating={mini || undefined} data-surface={tab?.kind}
    data-expanded={expanded || undefined} data-leaving={leaving || undefined} data-still={still || undefined} aria-label="Side panel" id="visual-workspace"
    style={mini ? floating.style : { flexBasis: split.basis }}>
    {!mini && !expanded && split.divider}
    <header className="visual-panel-header right-panel-strip">
      {mini ? <div className="floating-handle" {...floating.handle}><DotsSixVerticalIcon size={15} /><BrowserIcon size={14} />Browser</div> : <>
        <div className="panel-tabs" role="tablist" aria-label="Side panel tabs" ref={strip}
          onWheel={event => { if (!event.deltaX) event.currentTarget.scrollLeft += event.deltaY; }}>
          {state.tabs.map(item => {
            const { label, icon: Icon } = panelKinds[item.kind];
            const name = title?.(item) ?? item.title ?? label;
            return <div className="panel-tab" key={item.id} data-active={item.id === active || undefined} draggable
              onDragStart={event => { dragged.current = item.id; event.dataTransfer.effectAllowed = "move"; }}
              onDragEnd={() => { dragged.current = ""; }}
              onDragEnter={() => { if (dragged.current && dragged.current !== item.id) panel.move(dragged.current, item.id); }}
              onDragOver={event => { if (dragged.current) event.preventDefault(); }}
              onAuxClick={event => { if (event.button === 1) close(item); }}>
              <button type="button" role="tab" aria-selected={item.id === active} title={name} onClick={() => panel.activate(item.id)}>
                <Icon size={14} /><span>{name}</span></button>
              <button type="button" className="panel-tab-close" aria-label={`Close ${name}`} title="Close tab" onClick={() => close(item)}><XIcon size={11} /></button>
            </div>;
          })}
        </div>
        <Menu.Root modal={false}>
          <Menu.Trigger asChild><Button type="button" size="icon-xs" variant="ghost-muted" aria-label="Add a tab" title="Add a tab"><PlusIcon /></Button></Menu.Trigger>
          <Menu.Portal><Menu.Content align="start" sideOffset={5} collisionPadding={8} className="omp-thread-menu panel-add-menu">
            {choices.map(({ kind, unavailable }) => {
              const { label, icon: Icon } = panelKinds[kind];
              return <Menu.Item key={kind} disabled={!!unavailable} title={unavailable} onSelect={() => launch(kind)}><Icon /> {label}</Menu.Item>;
            })}
          </Menu.Content></Menu.Portal>
        </Menu.Root>
      </>}
      <div className="visual-panel-actions">
        {tab?.kind === "browser" && <Button type="button" size="icon-xs" variant={mini ? "secondary" : "ghost-muted"}
          title={mini ? "Dock browser" : "Float over chat"} aria-label={mini ? "Dock browser" : "Float over chat"}
          onClick={() => { if (expanded) panel.maximize(); floating.toggle(); }}><PictureInPictureIcon /></Button>}
        <Button className="visual-expand" type="button" size="icon-xs" variant="ghost-muted" aria-pressed={expanded}
          aria-label={expanded ? "Restore side panel" : "Maximize side panel"} title={expanded ? "Restore side panel" : "Maximize side panel"}
          onClick={() => { if (mini) floating.toggle(); panel.maximize(); }}>{expanded ? <ArrowsInIcon /> : <ArrowsOutIcon />}</Button>
        <Button type="button" size="icon-xs" variant="ghost-muted" aria-label="Close side panel" title="Close side panel"
          onClick={() => panel.toggle(false)}><XIcon /></Button>
      </div>
    </header>
    {waiting && !mini && <button type="button" className="panel-review" onClick={() => panel.toggle(false)}>
      Back to chat · Review request
    </button>}
    {mini && <div className="floating-resize" aria-label="Resize floating browser" {...floating.resize} />}
    {!tab && <Launcher choices={choices} launch={launch} />}
    {kept.map(item => <div className="visual-panel-content" role="tabpanel" key={item.id} data-kind={item.kind} hidden={item.id !== active}
      aria-label={title?.(item) ?? item.title ?? panelKinds[item.kind].label}>
      {render(item, { mini, resizing: split.dragging, active: item.id === active })}
    </div>)}
  </aside>;
}
