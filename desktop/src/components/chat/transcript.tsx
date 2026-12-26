import {
  BracketsCurlyIcon as Braces, CheckIcon as Check, CaretRightIcon as ChevronRight,
  WarningCircleIcon as CircleAlert, StopCircleIcon as CircleStop,
  FileCodeIcon as FileCode, HandPalmIcon as Waiting, ProhibitIcon as Prohibit, BrowserIcon, MonitorIcon, HardDrivesIcon, DesktopTowerIcon,
  GlobeHemisphereWestIcon as Globe2, ListChecksIcon as ListChecks, SpinnerGapIcon as LoaderCircle,
  StarIcon as Star, TerminalWindowIcon as Terminal, UsersIcon as Users, WrenchIcon as Wrench,
} from "@phosphor-icons/react";
import { AgentContext, agentLabel, runningAgent } from "./agent-context";
import { createContext, useContext, isValidElement, memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Markdown, { type Components } from "react-markdown";
import gfm from "remark-gfm";
import math from "remark-math";
import { mathMarks } from "../../lib/math-marks";
import { parseRyoniChatLink } from "../../chat-links-api";
import { ryokuSettingsLink, ryokuTargetLink } from "../../integrations/ryoku/ryoku-native-api";
import { CopyControl, Formula, MessageCode } from "./message-code";
import { InlineCode, MessageLink, SourceLink } from "./message-link";
import { ReadingContext } from "../chat-reading";
import { foldLiveSteps, foldRepeated, labelsForActivity, repeatPhrase, stays, type RepeatRow, type TimelineRow, madeFiles } from "../../lib/turn-fold";
import { citedSources, citesIn, isTurnPage, linksOwnAnswer, readSources, unreadOutlets } from "../../lib/answer-sources";
import { actionPhrase, commandExit, commandPhrase, deniedPhrase, deniedTitle, doctorTarget, doctorTitle, failureDetail, failureReason, reportsAnAction, stepPath, titleOnly, toolPhrase, waitingPhrase } from "../../lib/tool-phrase";
import { providerName } from "../../model";
import type { OmpLiveState } from "../../chat/chat-api";
import type { ChatImageRef } from "../../chat-images-api";
import { chatBrowserUrl, ompSourceUrl, projectCitation, type OmpActivity, type OmpActivityState, type OmpOutputPart, type OmpSource, type OmpTranscriptMessage } from "../../chat/transcript-api";
import { elapsed } from "../live-turn-status";
import { Button } from "../../ui/button";
import { PromptActions, PromptText } from "../prompt-actions";
import { ProviderMark } from "../../ui/provider-mark";
import { SentChatImages } from "../chat-images";
import { SentReferences } from "../composer-mentions";
import { SourceSeen, SourceSnippet } from "./source-facts";
import { AnswerMedia, ShownContext, ShownView } from "../shown-media";
import { PickCards } from "./picks";
import { ImageGallery } from "./image-gallery";
import { PageCard, PageCards } from "./page-card";
import { pageGroup, uniqueShots } from "../../lib/page-cards";
import { FileResultActions } from "./file-result-actions";
import "./transcript.css";

const elements = ["a", "p", "strong", "em", "del", "ol", "ul", "li", "input", "pre", "code", "blockquote", "hr", "br",
  "h1", "h2", "h3", "h4", "h5", "h6", "table", "thead", "tbody", "tr", "th", "td"];
const statusLabels: Record<OmpActivityState, string> = { running: "Running", complete: "Complete", error: "Failed", cancelled: "Interrupted" };
// A step that reports the action it took is named by its surface, and the action carries the tense.
const surfaces = new Map([["ryoni_ryoku", "Ryoku"], ["ryoni_ryoport", "Ryoport"], ["ryoni_bots", "Bots"],
  ["ryoni_automations", "Automations"]]);

/** True when the row's summary is the action word, and we can say it in words. */
function stepAction(row: OmpActivity, live: boolean) {
  return reportsAnAction(row.name, row.visual) ? actionPhrase(row.summary, live) : "";
}

function name(row: OmpActivity, waiting = false) {
  const live = row.state === "running";
  if (row.kind === "tool" && row.denied) return deniedTitle;
  if (row.kind === "tool" && live && waiting) return waitingPhrase(row.name);
  if (row.kind === "reasoning") return live ? "Thinking" : "Reasoning";
  if (row.kind === "subagent") return agentLabel(row.name);
  if (row.name === "ryoni_doctor") return doctorTitle(row.summary, live);
  if (stepAction(row, live)) return surfaces.get(row.name)
    ?? (row.visual === "computer" ? "Desktop" : row.visual === "machine" ? "Ryoport" : row.name === "ryoni_browser" ? "Visual browser" : "Browser");
  if (row.name === "bash") return row.children?.length ? (live ? "Running commands" : "Ran commands") : commandPhrase(live, row.summary, row.exit === undefined ? row.state : undefined, !!row.startedAt);
  return toolPhrase(row.name, row.visual, live || row.state === "error" && row.name === "ryoni_memory", row.summary);
}

/** The muted part of a step line: the action in the tense it reads in, or what it acted on. */
function target(row: OmpActivity, cwd?: string) {
  if (row.kind === "tool" && row.denied) return deniedPhrase(row.name);
  if (row.name === "ryoni_doctor") return doctorTarget(row.summary);
  if (titleOnly.has(row.name)) return "";
  return stepAction(row, row.state === "running") || stepPath(row.name, row.summary, cwd);
}

function ProwlMark() {
  return <span className="omp-prowl-mark" role="img" aria-label="Prowl" />;
}

function ProwlActivityRow({ row }: { row: OmpActivity }) {
  const project = useContext(ShownContext)?.project;
  const references = row.prowl?.references ?? [];
  const count = references.length;
  const status = row.prowl?.empty ? "No matches" : statusLabels[row.state];
  const Status = row.state === "running" ? LoaderCircle : row.state === "error" ? CircleAlert : row.state === "cancelled" ? CircleStop : Check;
  const expandable = !!(count || row.prowl?.error || row.prowl?.more);
  const line = <>
    <ProwlMark />
    <span className="omp-prowl-description"><strong>{row.prowl?.operation ?? "Code lookup"}</strong>
      {row.summary && <span title={row.summary}>{row.summary}</span>}
    </span>
    <small className="omp-prowl-status" aria-label={status}>
      <Status size={13} aria-hidden="true" />
      {count ? `${count}${row.prowl?.more ? "+" : ""} ${count === 1 && !row.prowl?.more ? "reference" : "references"}` : status}
    </small>
    {expandable && <ChevronRight size={12} className="omp-activity-chevron" aria-hidden="true" />}
  </>;
  return <li className="omp-activity-item omp-prowl-row" data-state={row.state}>
    {expandable ? <details>
      <summary className="omp-prowl-line">{line}</summary>
      <div className="omp-prowl-result">
        {!!count && <ul aria-label="Prowl references">{references.map(({ path, start, end }) => {
          const citation = `${path}${start ? `:${start}${end ? `-${end}` : ""}` : ""}`;
          const file = project && projectCitation(path, project.cwd);
          const label = <><FileCode size={13} aria-hidden="true" /><span title={path}>{path}</span>
            {start && <small>{start}{end ? `–${end}` : ""}</small>}</>;
          return <li key={citation} className="source-actions">
            {file && <button type="button" className="omp-prowl-reference" title={`Open ${citation}`} onClick={() => project.open(file.path, start)}>{label}</button>}
            <CopyControl value={citation} label={`Copy ${citation}`} className={file ? "message-copy" : "omp-prowl-reference"}>{!file && label}</CopyControl>
          </li>;
        })}</ul>}
        {row.prowl?.error && <p>{row.prowl.error}</p>}
        {row.prowl?.more && <p>Result preview</p>}
      </div>
    </details> : <div className="omp-prowl-line">{line}</div>}
  </li>;
}

function SubagentActivity({ row, chatId }: { row: OmpActivity; chatId?: string }) {
  const context = useContext(AgentContext);
  const id = row.id.split(":subagent:").at(-1) ?? row.name;
  const agent = context?.agents.find(item => item.id === id);
  const provider = agent?.model?.provider ?? row.provider ?? context?.provider;
  const latest = row.children?.at(-1);
  const description = agent?.activity || (latest ? [name(latest), target(latest)].filter(Boolean).join(" · ") : undefined)
    || agent?.assignment || row.summary || agent?.model?.id;
  const status = agent ? runningAgent(agent.status) ? "running" : agent.status === "failed" ? "error" :
    agent.status === "aborted" ? "cancelled" : "complete" : row.state === "running" && context && !context.busy ? "complete" : row.state;
  const start = agent?.startedAt ?? row.startedAt;
  const end = agent?.endedAt ?? row.endedAt;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (status !== "running" || !start) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [start, status]);
  const seconds = start && (end || status === "running") ? Math.max(0, Math.floor(((end ?? now) - start) / 1000)) : undefined;
  const duration = seconds === undefined ? "" : seconds < 60 ? seconds + "s" : Math.floor(seconds / 60) + "m " + seconds % 60 + "s";
  const line = <>
    <span className="omp-agent-mark"><ProviderMark provider={provider} size={16} /></span>
    <span className="omp-agent-description"><strong>{agentLabel(agent?.name ?? row.name)}</strong>
      {description && <small>{description}</small>}</span>
    <span className="omp-agent-state">{agent?.status === "archived" ? "Previous" : statusLabels[status]}</span>
    {duration && <span className="omp-agent-time">{duration}</span>}
    <ChevronRight size={12} className="omp-activity-chevron" />
  </>;
  return <li className="omp-activity-item omp-agent-activity" data-state={status}>
    {context ? <button className="omp-agent-line" type="button" aria-label={"Open " + id + " subagent transcript"}
      onClick={() => context.open(id)}>{line}</button> :
      <details><summary className="omp-agent-line">{line}</summary><div className="omp-activity-detail">
        {row.summary && <p>{row.summary}</p>}
        <OmpTranscriptActivity items={row.children} chatId={chatId} nested />
      </div></details>}
  </li>;
}

/** A result's own image never loads from its host. The engine cached a copy and the chat reads that. */
const localImages = new Map<string, Promise<string | undefined>>();

function localImage(image: ChatImageRef) {
  let load = localImages.get(image.id);
  if (!load) {
    load = window.ryoni?.engine({ op: "chat-image", image })
      .then(reply => reply.chatImage ? `data:${image.mimeType};base64,${reply.chatImage}` : undefined)
      .catch(() => undefined) ?? Promise.resolve(undefined);
    localImages.set(image.id, load);
    if (localImages.size > 36) localImages.delete(localImages.keys().next().value!);
  }
  return load;
}

export function useLocalImage(image?: ChatImageRef) {
  const [loaded, setLoaded] = useState<{ id: string; source: string }>();
  const id = image?.id;
  useEffect(() => {
    if (!image) return;
    let active = true;
    void localImage(image).then(source => { if (active && source) setLoaded({ id: image.id, source }); });
    return () => { active = false; };
  }, [id]);
  return loaded?.id === id ? loaded?.source : undefined;
}

/**
 * A cached picture, and whether the engine turned it down. A card takes its shape from the reference the
 * engine sent rather than from the wait, so a pick with a picture does not paint as a short row first.
 */
export function useLocalPicture(image?: ChatImageRef) {
  const [state, setState] = useState<{ id: string; source?: string }>();
  const id = image?.id;
  useEffect(() => {
    if (!image) return;
    let active = true;
    void localImage(image).then(source => { if (active) setState({ id: image.id, ...(source ? { source } : {}) }); });
    return () => { active = false; };
  }, [id]);
  const ready = state?.id === id ? state : undefined;
  return { source: ready?.source, failed: !!ready && ready.source === undefined };
}

export const hostOf = (url: string) => { try { return new URL(url).hostname; } catch { return url; } };
export const sourceLetter = (url: string) => hostOf(url).replace(/^www\./u, "").charAt(0).toUpperCase() || "•";

export function SourceMark({ image, letter }: { image?: ChatImageRef; letter: string }) {
  const source = useLocalImage(image);
  return <span className="omp-source-mark">
    {source ? <img src={source} alt="" decoding="async" /> : <b aria-hidden="true">{letter}</b>}
  </span>;
}

export const money = (source: Pick<OmpSource, "price" | "currency">) => {
  if (source.price === undefined) return undefined;
  if (source.currency) {
    // A three letter code is not always a currency, and Intl throws on one it does not know.
    try { return new Intl.NumberFormat(undefined, { style: "currency", currency: source.currency, maximumFractionDigits: 2 }).format(source.price); }
    catch { /* fall through to the plain amount */ }
  }
  return source.price.toFixed(2);
};

function SourceFacts({ source }: { source: OmpSource }) {
  const cost = money(source);
  if (!cost && source.rating === undefined) return null;
  return <span className="omp-source-facts">
    {cost && <strong>{cost}</strong>}
    {source.rating !== undefined && <span className="omp-source-rating"><Star size={11} aria-hidden="true" />{source.rating.toFixed(1)}</span>}
  </span>;
}

function SourceRow({ source }: { source: OmpSource }) {
  const url = ompSourceUrl(source.url);
  if (!url) return null;
  const host = hostOf(url), site = source.site && source.site !== host ? `${source.site} · ` : "";
  return <li className="source-actions omp-source-row">
    <SourceLink url={url} title={source.title}>
      <SourceMark image={source.favicon} letter={sourceLetter(url)} />
      <span className="omp-source-text">
        <span className="omp-source-title">{source.title}</span>
        <small>{site}{host}</small>
        {source.snippet && <span className="omp-source-snippet"><SourceSnippet text={source.snippet} /></span>}
        <SourceFacts source={source} />
      </span>
    </SourceLink>
  </li>;
}

function SourceCard({ source }: { source: OmpSource }) {
  const thumb = useLocalImage(source.image);
  const url = ompSourceUrl(source.url);
  if (!url) return null;
  return <li className="omp-source-card">
    <SourceLink url={url} title={source.title}>
      <span className="omp-source-thumb">{thumb
        ? <img src={thumb} alt="" decoding="async" />
        : <Globe2 size={18} aria-hidden="true" />}</span>
      <span className="omp-source-text">
        <span className="omp-source-title">{source.title}</span>
        <SourceFacts source={source} />
        <SourceSeen source={source} />
        <small>{hostOf(url)}</small>
      </span>
    </SourceLink>
  </li>;
}

/** Two or more results with a picture or a price read better as cards than as a link list. */
const listingSources = (sources?: readonly OmpSource[]) => {
  const rich = (sources ?? []).filter(source => source.image || source.price !== undefined);
  return rich.length > 1 ? uniqueShots(rich.slice(0, 6)) : [];
};

export function SourceList({ sources, cards, label }: { sources: readonly OmpSource[]; cards: readonly OmpSource[]; label: string }) {
  const [all, setAll] = useState(false);
  const rows = cards.length ? sources.filter(source => !cards.includes(source)) : [...sources];
  // Eight cards and rows would push the answer off the screen, so three show and the rest sit behind a count.
  const shownCards = all ? cards : cards.slice(0, 3), shownRows = all ? rows : rows.slice(0, Math.max(0, 3 - shownCards.length));
  const hidden = cards.length + rows.length - shownCards.length - shownRows.length;
  return <>
    {!!shownCards.length && <ul className="omp-source-grid" aria-label={`${label} listings`}>
      {shownCards.map(source => <SourceCard key={source.url} source={source} />)}</ul>}
    {!!shownRows.length && <ul className="omp-activity-sources" aria-label={`${label} sources`}>
      {shownRows.map(source => <SourceRow key={source.url} source={source} />)}</ul>}
    {hidden > 0 && <button type="button" className="omp-source-more" aria-label={`Show ${hidden} more sources`} onClick={() => setAll(true)}>
      and {hidden} more</button>}
  </>;
}

/** What a command printed. While it runs the view follows the newest line, unless the reader scrolled up to read. */
function CommandOutput({ text, live }: { text: string; live: boolean }) {
  const box = useRef<HTMLPreElement>(null), follow = useRef(true);
  useEffect(() => { if (box.current && follow.current) box.current.scrollTop = box.current.scrollHeight; }, [text]);
  return <div className="omp-command-output">
    <pre ref={box} tabIndex={0} aria-label="Command output" aria-live={live ? "off" : undefined}
      onScroll={event => { const el = event.currentTarget; follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24; }}>{text}</pre>
    <CopyControl value={text} label="Copy output" className="message-copy" />
  </div>;
}

function ActivityRow({ row, chatId }: { row: OmpActivity; chatId?: string }) {
  const context = useContext(ShownContext);
  const surface = row.name === "ryoni_browser" ? "browser" : row.visual === "computer" ? "computer" : undefined;
  const Icon = row.name === "ryoni_ryoport" ? HardDrivesIcon : row.name === "ryoni_ryoku" ? DesktopTowerIcon
    : row.visual === "browser" ? BrowserIcon : row.visual === "computer" ? MonitorIcon : row.name === "task" ? Users : row.name === "web_search" ? Globe2 : row.kind === "reasoning" ? Braces : row.name === "bash" ? Terminal : Wrench;
  const waiting = row.kind === "tool" && row.state === "running" && !!context?.approval;
  const Status = waiting ? Waiting : row.state === "running" ? LoaderCircle : row.state === "error" ? CircleAlert : row.state === "cancelled" ? CircleStop : row.denied ? Prohibit : Check;
  const statusText = row.denied ? "Denied by you" : waiting ? "Waiting" : statusLabels[row.state];
  const label = name(row, waiting), count = row.sources?.length ?? 0, step = target(row, context?.project?.cwd);
  const cards = row.name === "web_search" ? listingSources(row.sources) : [];
  const metadata = [row.provider && row.name !== "web_search" ? providerName(row.provider) : "",
    count ? `${count} ${count === 1 ? "source" : "sources"}` : ""].filter(Boolean).join(" · ");
  const exit = commandExit(row.name, row.state, row.exit);
  const expanded = !!(count || failureDetail(row.error) || row.children?.length || row.output || (row.summary && row.summary.length > 72));
  const needsStatusText = row.state === "error" || row.state === "cancelled";
  // A failed command says what went wrong at the end of what it printed, not at the start.
  const reason = failureReason(row.name, row.error) ?? (row.error && row.output ? row.output.split("\n").at(-1) : failureDetail(row.error));
  const line = <>
    <Icon size={13} className="omp-activity-icon" />
    <strong title={label}>{label}{row.mode === "help" ? " help" : ""}</strong>
    {step && <span className="omp-activity-summary" title={row.summary || step}>{step}</span>}
    {exit && <small className="omp-activity-exit">{exit}</small>}
    {reason && <span className="omp-activity-reason" title={reason}>{reason}</span>}
    {!!count && row.name === "web_search" && <span className="omp-source-marks" aria-hidden="true">
      {row.sources!.slice(0, 3).map(source => <SourceMark key={source.url} image={source.favicon} letter={sourceLetter(source.url)} />)}
    </span>}
    {metadata && <small className="omp-activity-count">{metadata}</small>}
    {needsStatusText
      ? <small className="omp-activity-status omp-activity-status-text"><Status size={13} aria-hidden="true" />{statusText}</small>
      : !exit && <Status size={13} className="omp-activity-status" aria-label={statusText} role="img" />}
    {expanded && <ChevronRight size={12} className="omp-activity-chevron" />}
  </>;
  return <li className="omp-activity-item" data-state={row.state}>
    {expanded ? <details open={!!cards.length || undefined}>
      <summary className="omp-activity-line">{line}</summary>
      <div className="omp-activity-detail">
        {row.summary && row.summary.length > 72 && <p className="omp-activity-expanded-summary">{row.summary}</p>}
        {failureDetail(row.error) && !row.output && <p className="omp-activity-expanded-summary">{row.error}</p>}
        {row.output && <CommandOutput text={row.output} live={row.state === "running"} />}
        {!!row.sources?.length && <SourceList sources={row.sources} cards={cards} label={label} />}
        <OmpTranscriptActivity items={row.children} chatId={chatId} nested />
      </div>
    </details> : <div className="omp-activity-line">{line}</div>}
    {surface && context?.showPanel && <button type="button" className="watch-action" data-surface={surface} onClick={() => context.showPanel?.(surface)}>
      {surface === "browser" ? <><BrowserIcon /> Show browser</> : <><MonitorIcon /> Show desktop</>}<ChevronRight />
    </button>}
    {row.state === "complete" && row.resultFile && <FileResultActions path={row.resultFile} />}
    {!!row.images?.length && <div className="omp-tool-screenshots"><SentChatImages images={row.images} chatId={chatId} label="Tool screenshots" /></div>}
  </li>;
}

/** Several identical steps, on one line that opens back into them. */
function RepeatedSteps({ row, chatId }: { row: RepeatRow; chatId?: string }) {
  const tool = row.tool;
  const Icon = tool.visual === "browser" ? BrowserIcon : tool.visual === "computer" ? MonitorIcon : tool.name === "bash" ? Terminal : Wrench;
  const state = row.failed ? "error" : row.cancelled === row.items.length ? "cancelled" : "complete";
  const detail = state === "error" ? `${row.failed} ${row.failed === 1 ? "attempt" : "attempts"} failed`
    : state === "cancelled" ? "Interrupted" : "Complete";
  return <li className="omp-activity-item omp-repeat-row" data-state={state}>
    <details>
      <summary className="omp-activity-line">
        <Icon size={13} className="omp-activity-icon" />
        <strong>{name(tool)}</strong>
        <span className="omp-activity-summary">{repeatPhrase(row.items.length, row.action)}</span>
        {!!tool.summary && !row.action && !titleOnly.has(tool.name) && <span className="omp-activity-target" title={tool.summary}>{tool.summary}</span>}
        <small className="omp-activity-status omp-activity-status-text">
          {state === "error" ? <CircleAlert size={13} aria-hidden="true" /> : state === "cancelled" ? <CircleStop size={13} aria-hidden="true" /> : <Check size={13} aria-hidden="true" />}
          {detail}
        </small>
        <ChevronRight size={12} className="omp-activity-chevron" />
      </summary>
      <div className="omp-activity-detail"><ul className="omp-activity-list omp-activity-nested" aria-label="Folded steps">
        {row.items.map(item => <ActivityRow row={item} chatId={chatId} key={item.id} />)}
      </ul></div>
    </details>
  </li>;
}

export function OmpTranscriptActivity({ items, chatId, live = false, nested = false }: {
  items?: readonly OmpActivity[]; chatId?: string; live?: boolean; nested?: boolean;
}) {
  if (!items?.length) return null;
  return <ul className={`omp-activity-list${nested ? " omp-activity-nested" : ""}`} aria-label={nested ? "Subactivities" : live ? "Current response activity" : "Response activity"}>
    {foldRepeated(items).map(row => {
      if ("items" in row) return <RepeatedSteps row={row} chatId={chatId} key={row.key} />;
      if (row.kind === "subagent") return <SubagentActivity row={row} chatId={chatId} key={row.id} />;
      if (row.name === "ryoni_prowl") return <ProwlActivityRow row={row} key={row.id} />;
      if (row.name === "show_picks" && row.picks?.length) return <PickCards row={row} key={row.id} />;
      if ((row.name === "web_images" || row.name === "show_image") && row.gallery?.length) return <ImageGallery row={row} key={row.id} />;
      if (row.name === "web_read" && row.page) return <PageCard row={row} key={row.id} />;
      return <ActivityRow row={row} chatId={chatId} key={row.id} />;
    })}
  </ul>;
}

export function ompTimeline(messages: OmpTranscriptMessage[], forkIndex: number, hasFork: boolean): TimelineRow[] {
  const rows: TimelineRow[] = [];
  let pending: { key: string; activity: OmpActivity[] } | undefined;
  function flush() {
    if (pending) rows.push(pending);
    pending = undefined;
  }
  messages.forEach((message, index) => {
    if (hasFork && index === forkIndex) { flush(); rows.push({ key: "fork-origin" }); }
    if (message.role === "bot" && !message.text && message.activity?.length) {
      pending ??= { key: message.id, activity: [] };
      pending.activity.push(...message.activity);
      return;
    }
    if (pending && message.role === "bot" && message.activity?.length && !message.sequence) {
      rows.push({ key: message.id, message: { ...message, activity: [...pending.activity, ...message.activity] } });
      pending = undefined;
    } else {
      flush();
      rows.push({ key: message.id, message });
    }
  });
  flush();
  if (hasFork && forkIndex < 0) rows.push({ key: "fork-origin" });
  return rows;
}

/** The mark a stopped turn leaves in the transcript, so a cut-off reply does not read as finished. */
export function StoppedTurn({ onContinue }: { onContinue: () => void }) {
  return <div className="omp-stopped-turn" role="status">
    <span>Stopped</span>
    <Button type="button" size="xs" variant="outline" onClick={onContinue}>Continue</Button>
  </div>;
}

/** Set inside an opened Worked for fold, whose own summary already says what the steps were. */
const InsideFold = createContext(false);

/** The provider line belongs to the turn's answer, so the steps inside a fold leave it out. */
export function OutsideFold({ children }: { children: ReactNode }) {
  return useContext(InsideFold) ? null : <>{children}</>;
}

/** The steps of a finished turn, behind one row. */
export function WorkedFor({ ms, items, failed = 0, children }: { ms: number; items: readonly OmpActivity[]; failed?: number; children: ReactNode }) {
  const { activity } = useContext(ReadingContext);
  const label = <><span>Worked for {elapsed(Math.max(1, Math.round(ms / 1000)))}</span>
    {!!(items.length || failed) && <small>{labelsForActivity(items, failed)}</small>}</>;
  if (!children) return <div className="flex flex-wrap items-baseline gap-x-3 py-1 ps-1 text-[13px] text-muted-foreground">{label}</div>;
  return <details className="turn-fold" open={activity === "expanded" || undefined}><summary><ChevronRight size={13} />{label}</summary>
    <div className="turn-fold-body"><InsideFold value>{children}</InsideFold></div></details>;
}

function AgentBatch({ rows, chatId }: { rows: OmpActivity[]; chatId?: string }) {
  const context = useContext(AgentContext);
  const [all, setAll] = useState(false);
  const running = rows.filter(row => {
    const id = row.id.split(":subagent:").at(-1);
    const worker = context?.agents.find(agent => agent.id === id);
    return worker ? runningAgent(worker.status) : row.state === "running" && context?.busy;
  });
  const visible = all ? rows : [...running, ...rows.filter(row => !running.includes(row))].slice(0, 3);
  return <div className="omp-agent-batch">
    <button className="omp-agent-toggle" aria-expanded={all} onClick={() => setAll(!all)}>
      <Users size={14} /><strong>{rows.length} subagents</strong>
      {running.length !== rows.length && <span>{running.length ? running.length + " running" : "Finished"}</span>}
      <span>{all ? "Show less" : "Show all"}</span><ChevronRight size={12} />
    </button>
    <OmpTranscriptActivity items={visible} chatId={chatId} live={!!running.length} />
  </div>;
}

export function OmpActivityGroup({ items, chatId }: { items?: readonly OmpActivity[]; chatId?: string }) {
  const folded = useContext(InsideFold);
  if (!items?.length) return null;
  const at = items.findIndex(row => row.shown), shown = items[at]?.shown;
  if (shown) return <>
    <OmpActivityGroup items={items.slice(0, at)} chatId={chatId} />
    <ShownView media={shown} markdown={text => <OmpAnswerBody text={text} />} />
    {items[at].state === "complete" && items[at].resultFile && <FileResultActions path={items[at].resultFile} />}
    <OmpActivityGroup items={items.slice(at + 1)} chatId={chatId} />
  </>;
  const unique = new Map<string, OmpActivity>();
  for (const item of items) {
    const agents = (item.name === "task" || item.name === "spawn_agent") && item.children?.filter(row => row.kind === "subagent");
    for (const row of agents && agents.length ? agents : [item]) unique.set(row.id, row);
  }
  items = [...unique.values()];
  const prowl = items.filter(row => row.name === "ryoni_prowl" && !stays(row));
  const pages = pageGroup(items);
  const foreground = pages.rest.filter(row => stays(row) || row.kind === "subagent");
  const complete = pages.rest.filter(row => !foreground.includes(row) && !prowl.includes(row));
  const agents = foreground.filter(row => row.kind === "subagent");
  const grouped = agents.length > 4;
  const visible = grouped ? foreground.filter(row => row.kind !== "subagent") : foreground;
  return <>
    {complete.length === 1 && <OmpTranscriptActivity items={complete} chatId={chatId} />}
    {complete.length > 1 && folded && <OmpTranscriptActivity items={complete} chatId={chatId} />}
    {complete.length > 1 && !folded && <details className="omp-activity-group">
      <summary><ChevronRight size={13} /><ListChecks size={13} /><span>{labelsForActivity(complete)}</span></summary>
      <div className="omp-activity-group-body"><OmpTranscriptActivity items={complete} chatId={chatId} nested /></div>
    </details>}
    {prowl.length > 1 && !folded ? <details className="omp-activity-group omp-prowl-group">
      <summary><ChevronRight size={13} /><ProwlMark /><span>{prowl.length} lookups</span></summary>
      <div className="omp-activity-group-body"><OmpTranscriptActivity items={prowl} nested /></div>
    </details> : <OmpTranscriptActivity items={prowl} />}
    {grouped && <AgentBatch rows={agents} chatId={chatId} />}
    {!!visible.length && <OmpTranscriptActivity items={visible} chatId={chatId} live={visible.some(row => row.state === "running")} />}
    {!!pages.rows.length && <ul className="omp-activity-list"><PageCards rows={pages.rows} open={pages.open} /></ul>}
  </>;
}

/** A table that can leave the chat: tabs between cells paste as columns into a spreadsheet and read as a table in plain text. */
function AnswerTable({ children }: { children?: ReactNode }) {
  const table = useRef<HTMLTableElement>(null);
  const cells = () => [...table.current?.rows ?? []].map(row => [...row.cells].map(cell => cell.innerText.replace(/\s+/g, " ").trim()).join("\t")).join("\n");
  return <div className="omp-table"><div className="omp-markdown-table"><table ref={table}>{children}</table></div>
    <CopyControl value={cells} label="Copy table" className="message-copy omp-table-copy" /></div>;
}

const markdownComponents: Components = {
  ul: ({ children, className }) => <ul dir="auto" className={className}>{children}</ul>,
  ol: ({ children, start, className }) => <ol dir="auto" start={start} className={className}>{children}</ol>,
  input: ({ type, checked }) => type === "checkbox" ? <input type="checkbox" checked={checked === true} disabled aria-label="Task status" /> : null,
  table: AnswerTable,
  a: MessageLink,
  code: InlineCode,
  pre: ({ children }) => {
    const code = isValidElement<{ className?: string; children?: ReactNode }>(children) ? children.props : undefined;
    const text = typeof code?.children === "string" ? code.children : "";
    const language = /^language-([a-z0-9_+#.-]{1,30})$/i.exec(code?.className ?? "")?.[1];
    if (text && code?.className?.includes("math-display")) return <Formula text={text} display />;
    return text ? <MessageCode text={text} language={language} /> : <pre>{children}</pre>;
  },
};

/** A small numbered chip that opens the page a paragraph came from. */
function AnswerCite({ source, n, named = false }: { source: OmpSource; n: number; named?: boolean }) {
  const browse = useContext(ShownContext)?.browse;
  const url = ompSourceUrl(source.url);
  if (!url) return null;
  const site = hostOf(url);
  const label = `${source.title?.trim() || site} · ${site}`;
  // The closing row has no sentence beside a chip, so it carries the site name a bare number lacks.
  const shown = named ? `${n} ${site.replace(/^www\./u, "")}` : n;
  if (!browse) return <a className="omp-citation" href={url} title={label} aria-label={`Open source ${n}: ${label}`}>{shown}</a>;
  return <button type="button" className="omp-citation" title={label} aria-label={`Open source ${n}: ${label}`} onClick={() => browse(url)}>{shown}</button>;
}

/** The plain words of a rendered paragraph, which is what a source is named by. */
function said(children: ReactNode, own = false): string {
  if (typeof children === "string" || typeof children === "number") return String(children);
  if (Array.isArray(children)) return children.map(child => said(child, own)).join(" ");
  if (isValidElement<{ children?: ReactNode; node?: { tagName?: string } }>(children)) {
    const tag = typeof children.type === "string" ? children.type : children.props.node?.tagName;
    return own && (tag === "ul" || tag === "ol") ? "" : said(children.props.children, own);
  }
  return "";
}

// GitHub descriptions often use image syntax. Keep attachments available
// without fetching third-party content just because the owner opened a chat.
function ChatMedia({ src, alt }: { src?: string; alt?: string }) {
  if (src && /^https:\/\/(?:github\.com\/user-attachments\/assets\/|user-images\.githubusercontent\.com\/)/i.test(src))
    return <MessageLink href={src}>{alt || "GitHub attachment"}</MessageLink>;
  return <AnswerMedia src={src} alt={alt} />;
}

type TextNode = { type: string; value?: string; url?: string; children?: TextNode[] };
/** A reply that names a file it made links it, also when the model wrote the name plain or bold. */
const linkMade = (files: readonly string[]) => () => (tree: TextNode) => {
  const paths = new Map(files.map(file => [file.split("/").at(-1)!, file]));
  const names = [...paths.keys()].sort((a, b) => b.length - a.length).map(name => name.replace(/[^\w\s]/g, "\\$&"));
  const named = new RegExp(`(?<![\\w./-])(${names.join("|")})(?![\\w/-]|\\.\\w)`);
  const walk = (node: TextNode) => {
    if (node.type === "link") return;
    node.children = node.children?.flatMap(child => {
      if (child.type !== "text") { walk(child); return [child]; }
      return child.value!.split(named).map((value, at) => at % 2 ? { type: "link", url: encodeURI(paths.get(value)!), children: [{ type: "text", value }] } : { type: "text", value });
    });
  };
  walk(tree);
};

export const OmpAnswerBody = memo(function OmpAnswerBody({ text, image, documentLink, sources, made, anyLink }: { text: string; made?: readonly string[];
  image?: Components["img"]; documentLink?: { resolve: (url: string) => string | undefined; open: (path: string) => void };
  /** The pages this turn read. A paragraph that names one of them gets a chip pointing at it. */
  sources?: readonly OmpSource[];
  /** Keeps links to pages the turn did not read. A saved bot reply holds links a connector added, which no search row lists. */
  anyLink?: boolean }) {
  const context = useContext(ShownContext);
  const media = !image && !!context;
  if (media) image = ChatMedia;
  if (!text.trim()) return null;
  // A model that linked its own facts needs nothing from us. Each render starts from nothing cited, so a
  // re-render of the same answer cannot leave a paragraph that lost its chip.
  const owed = sources?.length && !linksOwnAnswer(text) ? sources : undefined;
  const seen = new Set<string>();
  // Every answer closes with the pages it read and says which named outlets it never read, so none passes as checked.
  const footer = sources?.length ? readSources(sources) : [], unread = sources?.length ? unreadOutlets(text, sources) : [];
  // A tight list item or table cell has no paragraph, so these carry the chips for the answers that
  // are lists. A nested list is left to its own items.
  const cited = (children: ReactNode) => {
    const named = citesIn(said(children, true), owed!, seen);
    for (const source of named) seen.add(source.url);
    return named.map(source => <AnswerCite key={source.url} source={source} n={owed!.indexOf(source) + 1} />);
  };
  const components: Components = { ...markdownComponents, ...(owed && {
    p: ({ children }) => <p>{children}{cited(children)}</p>,
    li: ({ children }) => <li>{children}{cited(children)}</li>,
    td: ({ children }) => <td>{children}{cited(children)}</td>,
  }), ...(image && { img: image }), ...(documentLink && {
    a: (props: { href?: string; children?: ReactNode }) => {
      const destination = props.href && documentLink.resolve(props.href);
      return destination ? <button type="button" className="omp-inline-source" onClick={() => documentLink.open(destination)}>{props.children}</button>
        : <MessageLink {...props} />;
    },
  }) };
  return <div className="message-content omp-native-response">
    <Markdown remarkPlugins={[[gfm, { singleTilde: false }], [math, { singleDollarTextMath: false }], ...(made?.length ? [linkMade(made)] : [])]} skipHtml allowedElements={image ? [...elements, "img"] : elements} unwrapDisallowed components={components}
      urlTransform={(url, key) => {
        // A link to a page this turn never read or searched is plain text, even when the turn read nothing.
        // Dropped here, not by wrapping `a`: a new link type each render remounts the chips and loses their state.
        if (key === "href" && sources && !anyLink && !isTurnPage(url, sources)) return "";
        if (key === "href") return parseRyoniChatLink(url) || ryokuSettingsLink(url) || ryokuTargetLink(url) || chatBrowserUrl(url) || documentLink?.resolve(url)
          || context?.project && projectCitation(url, context.project.cwd) ? url : "";
        return media && url.startsWith("/") || ompSourceUrl(url) || documentLink?.resolve(url) ? url : "";
      }}>{mathMarks(text)}</Markdown>
    {(footer.length > 0 || unread.length > 0) && <p className="omp-sources">
      {footer.length > 0 && <><span>Sources</span>{footer.map(source => <AnswerCite key={source.url} source={source} n={sources!.indexOf(source) + 1} named />)}</>}
      {unread.length > 0 && <span className="omp-unopened">{footer.length > 0 ? " · " : ""}Not read: {unread.join(", ")}</span>}
    </p>}
  </div>;
});

function LiveReasoning({ text, thinking }: { text: string; thinking: boolean }) {
  const excerpt = text.replace(/(?:^|\n)#{1,6}\s+|[*_`]+/g, "").replace(/\s+/g, " ").trim();
  const preview = excerpt.length > 112 ? "…" + excerpt.slice(-112).replace(/^\S+\s+/, "") : excerpt;
  const { activity } = useContext(ReadingContext);
  return <details className="omp-live-reasoning" data-thinking={thinking || undefined}>
    <summary><ChevronRight size={12} /><span className={thinking ? "text-live" : undefined}>{thinking ? "Thinking" : "Reasoning"}</span>{activity === "expanded" && preview && <small>{preview}</small>}</summary>
    <div className="omp-live-thoughts">{text}</div>
  </details>;
}

function OrderedLiveResponse({ parts, thinking, writing, name, mark, chatId }: {
  parts: OmpOutputPart[]; thinking: boolean; writing: boolean; name: string; mark?: React.ReactNode; chatId?: string;
}) {
  const groups: ({ key: string; output: Exclude<OmpOutputPart, { kind: "prompt" }>[] }
    | { key: string; message: OmpTranscriptMessage })[] = [];
  for (const part of parts) {
    if (part.kind === "prompt") {
      if (chatId) groups.push({ key: part.id, message: part.message });
    } else {
      if (part.kind !== "activity" && !part.text) continue;
      const latest = groups.at(-1);
      if (latest && "output" in latest) latest.output.push(part);
      else groups.push({ key: part.id, output: [part] });
    }
  }
  return <>{groups.map(group => {
    if ("message" in group) {
      const { message } = group;
      return <div className="user-message" key={group.key}><div className="user-bubble" id={message.promptId ? `prompt-${message.promptId}` : undefined}>
        <SentReferences references={message.references} /><SentChatImages images={message.images} chatId={chatId} />{message.text && <PromptText text={message.text} />}
      </div><PromptActions at={message.at} text={message.text} reference={chatId && message.promptId
        ? { kind: "omp", id: chatId, prompt: message.promptId } : undefined} /></div>;
    }
    const ordered = group.output;
    return <article className="bot-message omp-live-response" data-writing={writing && group === groups.at(-1) || undefined} key={group.key} aria-label={`Live ${name} response`}>
      {mark}
      <div className="message-body">{mark && <div className="message-meta"><strong>{name}</strong></div>}
        <OrderedResponseBody live ordered={ordered} thinking={thinking && group === groups.at(-1)} chatId={chatId} />
      </div>
    </article>;
  })}</>;
}

/** The pages a saved message read, cheap enough to recompute on the paths that have no order to keep. */
const savedSources = (rows?: readonly OmpActivity[]) => citedSources(rows ?? []);

function OrderedResponseBody({ ordered: parts, live, thinking = false, chatId }: {
  ordered: Exclude<OmpOutputPart, { kind: "prompt" }>[]; live?: boolean; thinking?: boolean; chatId?: string;
}) {
  const reading = useContext(ReadingContext);
  // The pages this turn read, kept stable so a re-render of the same answer does not re-render its markdown.
  const read = parts.flatMap(part => part.kind === "activity" ? [part.activity] : []);
  const seen = read.map(row => `${row.id}:${row.sources?.length ?? 0}:${row.picks?.length ?? 0}:${row.page ? 1 : 0}`).join("|");
  const sources = useMemo(() => citedSources(read), [seen]);
  const files = madeFiles(read).join("\n");
  const made = useMemo(() => files.split("\n").filter(Boolean), [files]);
  const ordered = live && reading.activity !== "expanded" ? foldLiveSteps(parts, thinking) : parts;
  let previousReasoning: string | undefined;
  return <>{ordered.map((part, index) => {
    if (part.kind === "steps") return <details key={part.id} className="turn-fold live-steps">
      <summary><ChevronRight size={13} /><span>{part.items.length ? labelsForActivity(part.items) : "Reasoning"}</span></summary>
      <div className="turn-fold-body">{part.parts.map(step => step.kind === "activity"
        ? <OmpTranscriptActivity key={step.id} items={[step.activity]} chatId={chatId} />
        : <LiveReasoning key={step.id} text={step.text} thinking={false} />)}</div>
    </details>;
    if (part.kind === "text") previousReasoning = undefined;
    if (part.kind === "thinking") {
      if (previousReasoning === part.text && !(thinking && index === ordered.length - 1)) return null;
      previousReasoning = part.text;
    }
    if (part.kind === "text") return <OmpAnswerBody key={part.id} text={part.text} sources={sources} made={made} />;
    if (part.kind === "thinking") return <LiveReasoning key={part.id} text={part.text}
      thinking={thinking && index === ordered.length - 1} />;
    if (part.kind !== "activity" || ordered[index - 1]?.kind === "activity") return null;
    const activity: OmpActivity[] = [];
    for (let i = index; i < ordered.length; i++) {
      const step = ordered[i];
      if (step.kind !== "activity") break;
      activity.push(step.activity);
    }
    return <OmpActivityGroup key={part.id} items={activity} chatId={chatId} />;
  })}</>;
}

export function OmpSavedResponse({ message, chatId }: { message: OmpTranscriptMessage; chatId: string }) {
  if (!message.sequence) return <><OmpActivityGroup items={message.activity} chatId={chatId} />
    {message.text && <OmpAnswerBody text={message.text} sources={message.sources ?? savedSources(message.activity)} made={message.made ?? madeFiles(message.activity ?? [])} />}</>;
  const ordered = message.sequence.flatMap<Exclude<OmpOutputPart, { kind: "prompt" }>>((part, index) => {
    if (part.kind === "text") return [{ id: `${message.id}:text:${index}`, ...part }];
    const activity = message.activity?.find(row => row.id === part.id);
    return activity ? [{ ...part, activity }] : [];
  });
  return <OrderedResponseBody ordered={ordered} chatId={chatId} />;
}

export function OmpLiveResponse({ output, name = "agent", mark, chatId }: {
  output: OmpLiveState; name?: string; mark?: React.ReactNode; chatId?: string;
}) {
  const rows = output.streamActivity ?? [];
  const thinking = rows.some(row => row.kind === "reasoning" && row.state === "running");
  if (output.streamParts?.length) return <OrderedLiveResponse parts={output.streamParts} thinking={thinking} writing={!!output.writing} name={name} mark={mark} chatId={chatId} />;
  const activity = rows.filter(row => row.kind !== "reasoning").flatMap(row => {
    const agents = row.children?.filter(child => child.kind === "subagent");
    return (row.name === "task" || row.name === "spawn_agent") && agents?.length ? agents : [row];
  });
  const trace = output.streamThinking?.trim();
  if (!trace && !activity.length && !output.stream) return null;
  return <article className="bot-message omp-live-response" data-writing={output.writing || undefined} aria-label={`Live ${name} response`}>
    {mark}
    <div className="message-body">
      {mark && <div className="message-meta"><strong>{name}</strong></div>}
      {trace && <LiveReasoning text={trace} thinking={thinking} />}
      <OmpActivityGroup items={activity} chatId={chatId} />
      {output.stream && <OmpAnswerBody text={output.stream} sources={savedSources(rows)} />}
    </div>
  </article>;
}
