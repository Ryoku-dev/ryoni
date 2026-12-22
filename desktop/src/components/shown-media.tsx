import { ArrowsOutSimpleIcon, DownloadSimpleIcon, PauseIcon, PlayIcon } from "@phosphor-icons/react";
import { createContext, Fragment, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { EngineCall } from "../engine-api";
import { parseCsv } from "../lib/csv";
import { shownUrl, type ShownMedia } from "../shown-media-api";
import { Button } from "../ui/button";
import { Overlay } from "../ui/overlay";
import "./shown-media.css";

/** The conversation around a transcript, so text and files named in an answer can be read through it. */
export const ShownContext = createContext<{
  call: EngineCall; chatId?: string; threadId?: string;
  browse?: (url: string) => void;
  project?: { cwd: string; open: (path: string, line?: number) => void };
  showPanel?: (kind: "browser" | "computer") => void;
  /** An approval is open, so a running step is waiting on it. */
  approval?: boolean;
} | undefined>(undefined);

const variables: Record<string, string> = {
  "--background": "--paper", "--foreground": "--ink", "--card": "--surface", "--card-foreground": "--ink", "--muted": "--raised", "--muted-foreground": "--muted",
  "--border": "--line", "--input": "--edge", "--ring": "--focus", "--primary": "--action", "--primary-foreground": "--on-action",
  "--accent": "--signal", "--accent-surface": "--signal-wash", "--destructive": "--danger", "--warning": "--warning", "--success": "--success", "--info": "--signal",
  "--chart-1": "--signal", "--chart-2": "--success", "--chart-3": "--warning", "--chart-4": "--code-keyword", "--chart-5": "--danger", "--chart-6": "--code-name",
  "--radius": "--control-radius", "--font-mono": "--font-mono",
};

function pageTheme() {
  const root = document.documentElement, style = getComputedStyle(root);
  return { dark: root.classList.contains("dark"), variables: {
    ...Object.fromEntries(Object.entries(variables).map(([name, source]) => [name, style.getPropertyValue(source).trim()])),
    "--font-sans": getComputedStyle(document.body).fontFamily,
  } };
}

const minHeight = 40, maxHeight = 4000;
// A reply's frame is built again when the turn is saved. Keeping its height stops the transcript from jumping.
const heights = new Map<string, number>();

function PageFrame({ media, large, missing, close }: { media: ShownMedia; large?: boolean; missing: () => void; close?: () => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [theme, setTheme] = useState(pageTheme);
  const [src] = useState(() => `${shownUrl(media.id)}#${encodeURIComponent(JSON.stringify(theme))}`);
  const [fitted, setFitted] = useState(() => heights.get(media.id) ?? 240);
  const linked = useRef(0), loads = useRef(0);
  useEffect(() => {
    const observer = new MutationObserver(() => setTheme(pageTheme()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style", "data-ryoku-colours"] });
    return () => observer.disconnect();
  }, []);
  useEffect(() => { frame.current?.contentWindow?.postMessage({ ryoniTheme: theme }, "*"); }, [theme]);
  useEffect(() => {
    function receive(event: MessageEvent) {
      if (!frame.current || event.source !== frame.current.contentWindow) return;
      const message = (event.data as { ryoniShow?: Record<string, unknown> } | null)?.ryoniShow;
      if (!message || typeof message !== "object") return;
      if (message.missing === true) missing();
      if (message.ready === true) frame.current.contentWindow?.postMessage({ ryoniTheme: pageTheme() }, "*");
      if (message.escape === true && document.activeElement === frame.current) { frame.current.blur(); close?.(); }
      if (typeof message.height === "number" && Number.isFinite(message.height)) {
        const height = Math.min(maxHeight, Math.max(minHeight, Math.ceil(message.height)));
        setFitted(height);
        if (!large) {
          heights.delete(media.id);
          heights.set(media.id, height);
          if (heights.size > 200) heights.delete(heights.keys().next().value!);
        }
      }
      // A page can send this without a click, so the user must have just used that page.
      if (typeof message.link === "string" && message.link.length <= 3000 && document.activeElement === frame.current
        && navigator.userActivation.isActive && Date.now() - linked.current > 1000) {
        linked.current = Date.now();
        void window.ryoni?.openDocumentLink(message.link);
      }
    }
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [media.id, large, missing, close]);
  return <iframe ref={frame} className="shown-page" title={media.title} src={src} sandbox="allow-scripts" referrerPolicy="no-referrer" allow="" onLoad={() => { if (loads.current++) missing(); }}
    style={{ height: large ? `min(${Math.max(fitted, 320)}px, 100dvh - 130px)` : media.height ?? fitted, colorScheme: theme.dark ? "dark" : "light" }} />;
}

const players = new Map<string, HTMLAudioElement>();
const users = new Map<string, number>();

/** Playback outlives the component: a live reply is replaced by its saved copy when the turn ends. */
function usePlayer(id: string) {
  const [player] = useState(() => {
    const current = players.get(id) ?? Object.assign(new Audio(shownUrl(id)), { preload: "metadata" });
    players.set(id, current);
    return current;
  });
  const [, refresh] = useState(0);
  useEffect(() => {
    players.set(id, player);
    users.set(id, (users.get(id) ?? 0) + 1);
    const update = () => refresh(value => value + 1);
    const events = ["play", "pause", "ended", "timeupdate", "seeked", "durationchange", "error"];
    for (const event of events) player.addEventListener(event, update);
    update();
    return () => {
      for (const event of events) player.removeEventListener(event, update);
      users.set(id, users.get(id)! - 1);
      window.setTimeout(() => {
        if (users.get(id)) return;
        player.pause();
        players.delete(id);
        users.delete(id);
      }, 1000);
    };
  }, [id, player]);
  return player;
}

function clock(seconds: number) {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const hours = Math.floor(total / 3600), minutes = Math.floor(total / 60) % 60;
  return `${hours ? `${hours}:${String(minutes).padStart(2, "0")}` : minutes}:${String(total % 60).padStart(2, "0")}`;
}

function AudioPlayer({ media, missing }: { media: ShownMedia; missing: () => void }) {
  const player = usePlayer(media.id);
  const failed = !!player.error;
  useEffect(() => { if (failed) missing(); }, [failed, missing]);
  const duration = Number.isFinite(player.duration) ? player.duration : 0;
  const playing = !player.paused && !player.ended;
  const time = `${clock(player.currentTime)} of ${clock(duration)}`;
  return <span className="shown-audio">
    <Button variant="ghost" size="icon" aria-label={playing ? `Pause ${media.title}` : `Play ${media.title}`} onClick={() => {
      if (playing) { player.pause(); return; }
      for (const other of players.values()) if (other !== player) other.pause();
      void player.play().catch(() => undefined);
    }}>{playing ? <PauseIcon weight="fill" /> : <PlayIcon weight="fill" />}</Button>
    <span className="shown-audio-title" title={media.title}>{media.title}</span>
    <input type="range" min={0} max={duration || 1} step={0.1} value={Math.min(player.currentTime, duration || 1)} disabled={!duration} aria-label={`Position in ${media.title}`} aria-valuetext={time}
      style={{ "--played": `${duration ? player.currentTime / duration * 100 : 0}%` } as React.CSSProperties}
      onChange={event => { player.currentTime = Number(event.target.value); }}
      onKeyDown={event => {
        const step = event.key === "ArrowLeft" || event.key === "ArrowDown" ? -5 : event.key === "ArrowRight" || event.key === "ArrowUp" ? 5 : 0;
        if (!step) return;
        event.preventDefault();
        player.currentTime = Math.min(duration, Math.max(0, player.currentTime + step));
      }} />
    <span className="shown-audio-time">{clock(player.currentTime)} / {clock(duration)}</span>
  </span>;
}

const rowLimit = 500;

function TextDocument({ media, missing, markdown }: { media: ShownMedia; missing: () => void; markdown: (text: string) => ReactNode }) {
  const context = useContext(ShownContext);
  const call = context?.call;
  const [text, setText] = useState<string>();
  useEffect(() => {
    let current = true;
    if (!call) { missing(); return; }
    void call({ op: "shown-text", id: media.id }).then(reply => {
      if (!current) return;
      if (reply?.shownText === undefined) missing();
      else setText(reply.shownText);
    });
    return () => { current = false; };
  }, [call, media.id, missing]);
  if (text === undefined) return <div className="shown-document" aria-busy="true" />;
  if (media.kind === "markdown") return <div className="shown-document" tabIndex={0}>{markdown(text)}</div>;
  if (media.kind === "text") return <pre className="shown-document" tabIndex={0}>{text}</pre>;
  const [head = [], ...rows] = parseCsv(text, rowLimit + 2);
  return <div className="shown-document" data-table="" tabIndex={0}><table>
    <thead><tr>{head.map((cell, index) => <th key={index}>{cell}</th>)}</tr></thead>
    <tbody>{rows.slice(0, rowLimit).map((row, index) => <tr key={index}>{row.map((cell, at) => <td key={at}>{cell}</td>)}</tr>)}</tbody>
  </table>{rows.length > rowLimit && <p>First {rowLimit} rows. Save a copy to see the rest.</p>}</div>;
}

const plain = (text: string) => <pre>{text}</pre>;

/** One thing an agent showed, in its place in the transcript. Inline elements only, as an answer can name media inside a paragraph. */
export function ShownView({ media, markdown = plain }: { media: ShownMedia; markdown?: (text: string) => ReactNode }) {
  const [gone, setGone] = useState(false);
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const missing = useRef(() => setGone(true)).current;
  const close = useRef(() => setOpen(false)).current;
  const { kind, title } = media, url = shownUrl(media.id);
  if (gone) return <span className="shown-missing">{title} can no longer be shown.</span>;
  const documentKind = kind === "markdown" || kind === "csv" || kind === "text";
  const content = (large: boolean) => <Fragment>
    {kind === "html" && <PageFrame media={media} large={large} missing={missing} close={large ? close : undefined} />}
    {kind === "image" && (large ? <img src={url} alt={title} /> : <button type="button" className="shown-image" aria-label={`Enlarge ${title}`} onClick={() => setOpen(true)}>
      <img src={url} alt={title} onError={missing} /></button>)}
    {kind === "video" && <video src={url} controls preload="metadata" aria-label={title} onError={missing} controlsList="nodownload noremoteplayback" disablePictureInPicture />}
    {kind === "pdf" && <iframe className="shown-pdf" title={title} src={`${url}#toolbar=0&navpanes=0`} />}
    {documentKind && <TextDocument media={media} missing={missing} markdown={markdown} />}
  </Fragment>;
  async function save() {
    setNote("");
    try { if (await window.ryoni?.saveShown(media.id, title)) setNote("Saved"); }
    catch { setNote("Could not save. Try again."); }
  }
  const canEnlarge = kind !== "audio" && kind !== "video";
  return <span className="shown" role="figure" aria-label={title} data-kind={kind}>
    {kind === "audio" ? <AudioPlayer media={media} missing={missing} /> : content(false)}
    <span className="shown-tools">
      {note && <span role="status">{note}</span>}
      {canEnlarge && <Button variant="ghost-muted" size="icon-xs" aria-label={`Enlarge ${title}`} title="Enlarge" onClick={() => setOpen(true)}><ArrowsOutSimpleIcon /></Button>}
      <Button variant="ghost-muted" size="icon-xs" aria-label={`Save a copy of ${title}`} title="Save a copy" onClick={() => void save()}><DownloadSimpleIcon /></Button>
    </span>
    {canEnlarge && <Overlay title={title} open={open} close={close}><div className="shown-large" data-kind={kind}>{content(true)}</div></Overlay>}
  </span>;
}

/** Media an answer names by absolute path. Anything outside the conversation's folder stays a quiet line. */
export function AnswerMedia({ src, alt }: { src?: string; alt?: string }) {
  const context = useContext(ShownContext);
  const { call, chatId, threadId } = context ?? {};
  const [media, setMedia] = useState<ShownMedia | null>();
  useEffect(() => {
    let current = true;
    let path: string | undefined;
    try { path = src?.startsWith("/") ? decodeURIComponent(src) : undefined; } catch { path = src; }
    if (!call || !path) return;
    void call({ op: "shown-path", path, chatId, threadId }).then(reply => { if (current) setMedia(reply?.shown ?? null); });
    return () => { current = false; };
  }, [call, chatId, threadId, src]);
  if (!src?.startsWith("/") || media === undefined) return null;
  return media ? <ShownView media={alt ? { ...media, title: alt.slice(0, 120) } : media} /> : <span className="shown-missing">{alt || src} cannot be shown here.</span>;
}
