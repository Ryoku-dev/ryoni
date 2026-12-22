import { MagnifyingGlassIcon as Search, XIcon as X } from "@phosphor-icons/react";
import { Fragment, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { searchPages, type SettingsDestination, type SearchResult } from "../lib/settings-pages";
import { Tooltip } from "../ui/tooltip";
import { SelectionMotion } from "../ui/selection-motion";
import { Button } from "../ui/button";
import { Tabs, TabsList, TabsTrigger } from "../ui/tabs";
import { WorkspaceModal, WorkspaceModalClose } from "../ui/workspace-modal";
import { WorkspacePageContainer } from "../ui/workspace-page-container";

const compactNavigation = "(max-width: 767px)";

export function SettingsPage({ title, scope, sections, selected, change, close, beforeClose, formId, submit, actions, children, bot, initialRow }: {
  title: string;
  scope?: string;
  bot?: boolean;
  sections: readonly SettingsDestination[];
  selected: string;
  /** Open on this row of this page, the way a search result does. */
  initialRow?: SearchResult;
  /** `row` is the setting the owner picked from a search, when there was one. */
  change: (id: string, row?: string) => void;
  close: () => void;
  beforeClose?: () => boolean;
  formId?: string;
  submit?: (event: FormEvent<HTMLFormElement>) => void;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  // The dialog mounts its portal a commit later, so the reveal waits for the pane instead of missing it.
  const [pane, setPane] = useState<HTMLDivElement | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(-1);
  const [target, setTarget] = useState<SearchResult | undefined>(initialRow);
  const results = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [compact, setCompact] = useState(() => matchMedia(compactNavigation).matches);
  useEffect(() => {
    const media = matchMedia(compactNavigation);
    const update = () => setCompact(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  // A slow mount can leave the keyboard on the button behind the dialog; put it on the page.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (!document.activeElement?.closest("[data-app-modal]")) scroll.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  const active = sections.find(section => section.id === selected) ?? sections[0];
  // The index lives in lib/settings-pages, so a result can only name a row this machine shows.
  const { groups: searchGroups, matches: hits, terms } = searchPages(sections, query);
  const matches: readonly SearchResult[] = terms.length ? hits : sections;
  const preferred = matches.findIndex(item => !item.row && item.label?.toLocaleLowerCase() === terms.join(" "));
  const index = cursor >= 0 && cursor < matches.length ? cursor : terms.length
    ? preferred >= 0 ? preferred : Math.max(0, matches.findIndex(item => item.row))
    : sections.indexOf(active);
  const found = matches[index];
  const navigating = !!terms.length || cursor >= 0;

  useEffect(() => {
    const container = pane;
    if (!target?.row || target.id !== active.id || !container) return;
    let marked: HTMLElement | undefined;
    const reveal = () => {
      marked = Array.from(container.querySelectorAll<HTMLElement>("[data-setting]")).find(row => row.dataset.setting === target.row && row.getClientRects().length);
      if (!marked) return false;
      marked.scrollIntoView({ block: "nearest", behavior: "instant" });
      // A second search for the same row has to pulse again, and an animation already running does not restart.
      marked.classList.remove("settings-search-target-pulse");
      void marked.offsetWidth;
      marked.classList.add("settings-search-target-pulse");
      return true;
    };
    // Some panels load on demand. Wait for the row instead of mounting every page for search.
    const observer = new MutationObserver(() => { if (reveal()) observer.disconnect(); });
    if (!reveal()) {
      observer.observe(container, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "open"] });
      // A row this page cannot show must not keep the observer for the whole visit.
      const stop = window.setTimeout(() => observer.disconnect(), 4000);
      return () => { window.clearTimeout(stop); observer.disconnect(); marked?.classList.remove("settings-search-target-pulse"); };
    }
    return () => { marked?.classList.remove("settings-search-target-pulse"); };
  }, [target, active.id, pane]);

  function changeSection(id: string, row?: SearchResult) {
    change(id, row?.row);
    setTarget(row?.row ? row : undefined);
    setCursor(-1);
    const fromSearch = row || terms.length > 0;
    setQuery("");
    setExpanded(false);
    scroll.current?.scrollTo({ top: 0 });
    // Clearing the query unmounts the result button, so the dialog takes focus back
    // to its own root. Put it on the page on the next frame, so Tab goes on inside.
    if (fromSearch) requestAnimationFrame(() => scroll.current?.focus({ preventScroll: true }));
  }

  function focusSearch() {
    setExpanded(true);
    requestAnimationFrame(() => search.current?.focus());
  }

  return (
    <WorkspaceModal label={title} close={close} beforeClose={beforeClose} onKeyDown={event => {
      if (event.key === "/" && !(event.target instanceof HTMLElement && event.target.closest("input, textarea, [role=combobox], [role=listbox], [contenteditable]"))) {
        event.preventDefault();
        focusSearch();
      }
    }}>
      <Tabs className={bot ? "settings-screen bot-settings-screen" : "settings-screen"} value={active.id} onValueChange={changeSection} orientation="vertical">
        <nav className="settings-navigation" aria-label="Settings sections" data-search-expanded={expanded || undefined}>
          <div className="settings-search-bar">
            <Button className="settings-search-open" variant="ghost-muted" size="icon-sm" aria-label="Search settings" onClick={focusSearch}><Search /></Button>
            <label className="settings-search-field">
              <Search size={14} aria-hidden="true" />
              <input type="search" ref={search} value={query} placeholder="Search settings" aria-label="Search settings"
                onChange={event => { setQuery(event.target.value); setCursor(-1); }} onKeyDown={event => {
                  if (event.nativeEvent.isComposing) return;
                  if (matches.length && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
                    event.preventDefault();
                    const next = (index + (event.key === "ArrowUp" ? -1 : 1) + matches.length) % matches.length;
                    setCursor(next);
                    results.current?.querySelectorAll('button')[next]?.scrollIntoView({ block: "nearest" });
                  } else if (event.key === "Enter" && found) {
                    event.preventDefault();
                    changeSection(found.id, found);
                  } else if (event.key === "Escape" && (query || expanded)) {
                    event.preventDefault();
                    event.stopPropagation();
                    setQuery("");
                    setCursor(-1);
                    setExpanded(false);
                  }
                }} />
              <kbd aria-hidden="true">/</kbd>
            </label>
            <Button className="settings-search-close" variant="ghost-muted" size="icon-sm" aria-label="Close search"
              onClick={() => { setExpanded(false); setQuery(""); setCursor(-1); }}><X /></Button>
          </div>
          <span className="sr-only" role="status">{navigating && found ? `${found.label}, ${index + 1} of ${matches.length} results. Press Enter to open.` : ""}</span>
          {terms.length ? <div ref={results} className="settings-navigation-list settings-search-results" aria-label="Search results">
            {searchGroups.map(group => <div key={group.id} className="settings-search-group">
              {group.sectionMatch ? <button type="button" data-found={found?.id === group.id && !found.row || undefined}
                onClick={() => changeSection(group.id)}>{group.label}</button> : <p>{group.label}</p>}
              {group.rows.map(row => <button type="button" className="settings-search-row" key={row.row}
                data-found={found?.id === row.id && found.row === row.row || undefined}
                onClick={() => changeSection(row.id, row)}>{row.label}</button>)}
            </div>)}
            {!matches.length && <p className="settings-search-empty" role="status">No matching settings. Try a shorter search.</p>}
          </div> : <TabsList ref={results} className="settings-navigation-list selection-track" aria-label={title}>
            {sections.map(({ id, label, icon: Icon, group }, index) => {
              const tab = <TabsTrigger value={id} data-found={navigating && id === found?.id || undefined} aria-label={label} onClick={() => {
                if (id === active.id && (query || expanded)) changeSection(id);
              }}><Icon /><span>{label}</span></TabsTrigger>;
              return <Fragment key={id}>
                {group && group !== sections[index - 1]?.group && <div className="settings-navigation-group" aria-hidden="true">{group}</div>}
                {compact ? <Tooltip label={label} side="right" disabled={expanded} target={tab} /> : tab}
              </Fragment>;
            })}
            <SelectionMotion selector="[data-slot=tabs-trigger][data-state=active]" />
          </TabsList>}
        </nav>
        <main className="settings-page" aria-label={title}>
          <header className="settings-page-bar">
            <div className="settings-page-path">
              <span>{title}</span><span aria-hidden="true">/</span><strong>{active.label}</strong>
            </div>
            <div className="workspace-actions">{actions}<WorkspaceModalClose /></div>
          </header>
          <div className="settings-page-scroll" tabIndex={-1} ref={node => { scroll.current = node; setPane(node); }}>
            <WorkspacePageContainer className="settings-page-content">
              <div className="settings-section-heading">
                <h1>{active.heading ?? active.label}</h1>
                {scope && <p className="settings-scope">{scope}</p>}
                {active.description && <p>{active.description}</p>}
              </div>
              {formId ? <form id={formId} onSubmit={submit}>{children}</form> : children}
            </WorkspacePageContainer>
          </div>
        </main>
      </Tabs>
    </WorkspaceModal>
  );
}
