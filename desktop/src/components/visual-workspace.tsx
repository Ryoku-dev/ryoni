import { ArrowClockwiseIcon, ArrowLeftIcon, ArrowRightIcon, CameraIcon, CursorIcon, EyeSlashIcon, GlobeIcon, HandPalmIcon,
  MonitorIcon, PlusIcon, ScreencastIcon, SquareIcon, XIcon } from "@phosphor-icons/react";
import { useEffect, useEffectEvent, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import type { ChatImageRef } from "../chat-images-api";
import type { OmpActivity, OmpTranscriptMessage } from "../chat/transcript-api";
import type { ConversationApproval } from "../conversation-tools-api";
import { browserViewports, type VisualBrowserAction, type VisualBrowserReply, type VisualBrowserState } from "../visual-browser-api";
import { useAppModal } from "../lib/app-modal";
import { ChoiceSelect } from "../ui/choice-select";
import { Tooltip } from "../ui/tooltip";
import { Button } from "../ui/button";
import { SentChatImages } from "./chat-images";
import { ComputerTask } from "./computer-task";
import { MachineWorkspace } from "../integrations/ryoku/machine-workspace";
import { useRyokuHost } from "../integrations/ryoku/use-ryoku-native";
import { useBrowserCapture, type AttachCapture } from "./browser-capture";
import { opensForReading, panelReads } from "../lib/agent-reading";
import { nextPanelOpen, opensPanel, visualRows } from "../lib/visual-open";
import { AgentBrowserProgress, AgentBrowserState, agentBrowserWork, browserPageAddress } from "./visual-agent-state";
import type { RightPanelControls } from "./right-panel";
import "./visual-workspace.css";

type Surface = "browser" | "computer" | "machine";

export const agentBrowserTab = "agent";

/** Opens the panel when an agent starts using a browser, the desktop or a machine in this chat. */
export function useVisualAutoOpen(panel: RightPanelControls, scope: string, live: readonly OmpActivity[] | undefined, autoOpen: boolean, approved?: ConversationApproval) {
  const { machines } = useRyokuHost();
  const { show, state } = panel;
  const { open } = state;
  const browser = state.tabs.some(tab => tab.kind === "browser");
  const dismissed = useRef("");
  const seen = useRef<{ scope: string; calls: Set<string> }>({ scope, calls: new Set() });
  const previous = useRef({ scope, open, browser });
  const handledApproval = useRef("");
  useEffect(() => {
    if (!approved || handledApproval.current === approved.id || !machines || !autoOpen) return;
    const owner = approved.origin;
    if (scope !== `${owner.kind === "project" ? "omp" : "bot"}-${owner.id}`) return;
    handledApproval.current = approved.id;
    show("machine", { ref: approved.target });
  }, [approved, scope, machines, autoOpen, show]);
  useEffect(() => {
    if (seen.current.scope !== scope) seen.current = { scope, calls: new Set() };
    // Closing the panel mid-turn keeps it closed until the turn ends.
    if (previous.current.scope === scope && live?.length && (previous.current.open && !open || previous.current.browser && !browser)) dismissed.current = scope;
    previous.current = { scope, open, browser };
    if (!live?.length && dismissed.current === scope) dismissed.current = "";
    if (!scope || !autoOpen || dismissed.current === scope) return;
    function check() {
      const now = Date.now();
      const newest = opensPanel(live, now);
      // A browse step the live-row check missed still opens it; a quick read does not.
      const reading = !newest && opensForReading(live);
      if (reading && !seen.current.calls.has(reading.id)) {
        if (seen.current.calls.size > 100) seen.current.calls.clear();
        seen.current.calls.add(reading.id);
        if (!open || !browser) show("browser", { ref: agentBrowserTab, focus: !open });
      }
      if (newest?.visual && !seen.current.calls.has(newest.id)) {
        if (seen.current.calls.size > 100) seen.current.calls.clear();
        seen.current.calls.add(newest.id);
        if (newest.visual !== "browser") show(newest.visual, { focus: !open });
        // Keep the source through restores and tab switches so an agent tab
        // never falls back to the invitation meant for a user-opened tab.
        else if (!open || !browser) show("browser", { ref: agentBrowserTab, focus: !open });
      }
      const at = nextPanelOpen(live, now);
      return Number.isFinite(at) ? window.setTimeout(() => { timer = check(); }, at - now) : undefined;
    }
    let timer = check();
    return () => window.clearTimeout(timer);
  }, [scope, live, autoOpen, open, browser, show]);
}

function pauseMedia(scope: string) {
  // Nothing to resume here: the page keeps its own controls and the agent keeps its turn.
  void window.ryoni?.engine({ op: "visual-browser-action", scope, action: "pause" }).catch(() => { /* No session, nothing playing. */ });
}

function BrowserView({ scope, agent, reads, busy, userOpened, close, attach, mini, resizing, browserLock }: {
  scope: string; agent?: OmpActivity; reads?: readonly OmpActivity[]; busy?: boolean; userOpened: boolean; close: () => void;
  browserLock?: string; attach?: AttachCapture; mini: boolean; resizing: boolean;
}) {
  const [state, setState] = useState<VisualBrowserState>();
  const [problem, setProblem] = useState<VisualBrowserReply["problem"]>();
  const [pending, setPending] = useState<VisualBrowserReply["pending"]>();
  const [address, setAddress] = useState("");
  const [error, setError] = useState("");
  const [streamError, setStreamError] = useState("");
  const [starting, setStarting] = useState(false);
  const [marker, setMarker] = useState(0);
  const [minimized, setMinimized] = useState(() => document.hidden);
  const modal = useAppModal();
  const pinned = useRef(false);
  const inFlight = useRef(0);
  const commands = useRef<Promise<void>>(Promise.resolve());
  const mounted = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const stateRef = useRef<VisualBrowserState>(undefined);
  const scrollAt = useRef(0);
  const activeTab = state?.tabs.find(tab => tab.id === state.active);
  const currentAddress = browserPageAddress(state);
  const frame = currentAddress ? state?.frame : undefined;
  const work = (!problem || pending) ? agentBrowserWork(agent, pending, !!frame) : undefined;
  const openingHost = frame ? undefined : work?.host;
  const userControl = !!browserLock || state?.control === "user";
  const capture = useBrowserCapture(scope, state, attach, userControl && frame ? text => void act({ action: "key", text }) : undefined);
  const controlling = userControl && !capture.picking && !work;
  const away = modal || minimized;

  function report(cause: unknown) {
    setError(cause instanceof Error ? cause.message.split(": Error: ").at(-1) ?? cause.message : "The browser could not complete the action.");
  }

  function update(next?: VisualBrowserState) {
    const previous = stateRef.current;
    if (next && previous && next.revision < previous.revision) return;
    const retainFrame = next?.active && previous && next.active === previous.active &&
      next.width === previous.width && next.height === previous.height &&
      next.tabs.find(tab => tab.id === next.active)?.url === previous.tabs.find(tab => tab.id === previous.active)?.url;
    const updated = next && { ...next, frame: browserPageAddress(next) ? next.frame ?? (retainFrame ? previous?.frame : undefined) : undefined };
    stateRef.current = updated;
    setState(updated);
  }

  useEffect(() => {
    mounted.current = true;
    let retry: number | undefined;
    let stop: (() => void) | undefined;
    function watch() {
      if (away) return;
      stop = window.ryoni?.watchVisualBrowser(scope, reply => {
        if (!reply) { stop?.(); retry = window.setTimeout(watch, 650); return; }
        if (reply.error) { setStreamError(reply.error); return; }
        setStreamError("");
        setProblem(reply.problem);
        setPending(reply.pending);
        if (reply.visualBrowser || !reply.pending && !inFlight.current) update(reply.visualBrowser);
      });
    }
    function changeVisibility() { setMinimized(document.hidden); stop?.(); window.clearTimeout(retry); watch(); }
    document.addEventListener("visibilitychange", changeVisibility);
    watch();
    return () => {
      stop?.();
      window.clearTimeout(retry);
      document.removeEventListener("visibilitychange", changeVisibility);
    };
  }, [scope, away]);

  useEffect(() => () => { mounted.current = false; }, []);

  // A page nobody can watch keeps playing. Pausing is one-way, the page owns the play button.
  useEffect(() => { if (away) pauseMedia(scope); }, [scope, away]);
  useEffect(() => () => { pauseMedia(scope); }, [scope]);

  useEffect(() => {
    if (!pinned.current) setAddress(currentAddress);
  }, [currentAddress, activeTab?.id]);

  useEffect(() => {
    const at = state?.pointer?.at;
    if (!at || Date.now() - at > 2400) return;
    setMarker(at);
    const timer = window.setTimeout(() => setMarker(0), 2400);
    return () => window.clearTimeout(timer);
  }, [state?.pointer?.at]);

  function act(action: VisualBrowserAction) {
    inFlight.current++;
    if (!stateRef.current) setStarting(true);
    commands.current = commands.current.then(async () => {
      try {
        if (!mounted.current) return;
        const result = await window.ryoni?.engine({ op: "visual-browser-action", scope, ...action });
        if (!mounted.current) return;
        if (action.action === "stop") stateRef.current = undefined;
        update(result?.visualBrowser);
        if (action.action !== "viewport") setProblem(result?.problem);
        setError("");
      } catch (cause) {
        if (mounted.current) report(cause);
      } finally {
        inFlight.current--;
        if (mounted.current) setStarting(false);
      }
    });
    return commands.current;
  }

  const stage = useRef<HTMLDivElement>(null);
  const autoFit = !!currentAddress && !work && !problem && state?.viewport === "fit" && !mini && !resizing && !capture.picking;
  const fit = useEffectEvent(() => {
    const node = stage.current;
    if (!node || !state || !autoFit) return;
    const width = node.clientWidth, height = node.clientHeight;
    if (!width || !height || width === state.width && height === state.height) return;
    void act({ action: "viewport", viewport: "fit", width, height, automatic: true });
  });
  // A floating preview mirrors the current page. Picking must also keep the inspected pixels stable.
  useEffect(() => {
    if (!stage.current || !autoFit) return;
    let timer: number;
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(fit, 100);
    });
    observer.observe(stage.current);
    return () => { observer.disconnect(); window.clearTimeout(timer); };
  }, [autoFit]);

  function point(event: MouseEvent<HTMLDivElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    return { x: (event.clientX - bounds.left) * (state?.width ?? 1) / bounds.width,
      y: (event.clientY - bounds.top) * (state?.height ?? 1) / bounds.height };
  }

  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (!controlling || event.ctrlKey || event.metaKey || event.altKey || event.key === "Tab") return;
    if (event.key === "Escape") { event.currentTarget.blur(); return; }
    event.preventDefault();
    if (event.key === " ") void act({ action: "key", text: " " });
    else if (event.key.length === 1) void act({ action: "type", text: event.key });
    else if (["Enter", "Backspace", "Delete", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(event.key)) {
      void act({ action: "key", text: event.key });
    }
  }

  return <>
    <div className="visual-browser-chrome">
      {state && <div className="visual-tabs" aria-label="Browser tabs">
        <div>{state.tabs.map(tab => <div className="visual-tab" key={tab.id} data-selected={tab.id === state.active || undefined}>
          <button type="button" aria-current={tab.id === state.active ? "page" : undefined}
            onClick={() => void act({ action: "select", tabId: tab.id })}><GlobeIcon size={12} /><span>{tab.title || "New tab"}</span></button>
          <Tooltip label="Close tab" target={<button type="button" aria-label={`Close ${tab.title || "tab"}`}
            onClick={() => void act({ action: "close", tabId: tab.id })}><XIcon size={11} /></button>} />
        </div>)}</div>
        <Button type="button" aria-label="New browser tab" title="New tab" variant="ghost-muted" size="icon-xs" onClick={() => void act({ action: "new", url: "about:blank" })}><PlusIcon /></Button>
      </div>}
      <form className="visual-location" onSubmit={event => {
        event.preventDefault();
        if (openingHost || !address.trim()) return;
        pinned.current = false;
        input.current?.blur();
        void act({ action: "navigate", url: address });
      }}>
        <Button type="button" aria-label="Go back" title="Back" disabled={!activeTab} variant="ghost-muted" size="icon-xs" onClick={() => void act({ action: "back" })}><ArrowLeftIcon /></Button>
        <Button type="button" aria-label="Go forward" title="Forward" disabled={!activeTab} variant="ghost-muted" size="icon-xs" onClick={() => void act({ action: "forward" })}><ArrowRightIcon /></Button>
        <Button type="button" aria-label="Reload page" title="Reload" disabled={!activeTab} variant="ghost-muted" size="icon-xs" onClick={() => void act({ action: "reload" })}><ArrowClockwiseIcon /></Button>
        <label className="visual-address"><GlobeIcon size={13} /><input ref={input} aria-label="Browser address" value={openingHost ?? address} readOnly={!!openingHost}
          onFocus={() => { pinned.current = true; }} onChange={event => setAddress(event.target.value)}
          onBlur={() => { pinned.current = false; if (activeTab) setAddress(currentAddress); }}
          onKeyDown={event => {
            if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.stopPropagation();
            setAddress(currentAddress);
            event.currentTarget.blur();
          }}
          spellCheck={false} placeholder="Enter a web address" maxLength={4096} /></label>
        {capture.toolbar}
        {!state && !openingHost && <Button type="submit" size="compact" variant="secondary" disabled={starting || !address.trim()}>Open</Button>}
      </form>
      {!away && <AgentBrowserProgress work={work} />}
    </div>
    {(error || streamError) && <p className="visual-error" role="alert">{error || streamError}</p>}
    <div className="visual-stage" ref={stage}>
      {away ? <div className="visual-idle" data-hidden><EyeSlashIcon size={24} weight="duotone" /><strong>Page hidden</strong>
        <span>{modal ? "Close the dialog to bring the live view back." : "The live view returns when Ryoni is back on screen."}</span></div>
        : <>{frame && state && <div className="visual-frame" style={mini ? undefined : {
        aspectRatio: `${state.width} / ${state.height}`, width: `min(100cqw, calc(100cqh * ${state.width / state.height}))`,
      }} data-control={userControl ? "user" : "agent"} data-agent-working={!!work || undefined} tabIndex={controlling ? 0 : -1}
        role={controlling ? "application" : undefined} aria-label={controlling ? "Interactive browser viewport" : undefined}
        onClick={event => { if (controlling) void act({ action: "click", ...point(event) }); }}
        onKeyDown={keyboard} onPaste={event => {
          if (!controlling) return;
          event.preventDefault();
          void act({ action: "type", text: event.clipboardData.getData("text/plain") });
        }}
        onWheel={event => {
          if (!controlling || performance.now() - scrollAt.current < 65) return;
          scrollAt.current = performance.now();
          void act({ action: "scroll", ...point(event), deltaX: event.deltaX, deltaY: event.deltaY });
        }}>
        <img src={`data:image/jpeg;base64,${capture.frame ?? frame}`} style={{ aspectRatio: `${state.width} / ${state.height}` }}
          alt={activeTab?.title ? `Live view of ${activeTab.title}` : "Live browser view"} draggable={false} />
        {capture.overlay}
        {!capture.picking && state.pointer && marker === state.pointer.at && <span aria-hidden="true" className="visual-pointer" data-by={state.pointer.by}
          style={{ left: `${state.pointer.x / state.width * 100}%`, top: `${state.pointer.y / state.height * 100}%` }}>
          <CursorIcon weight="fill" size={16} /><small>{state.pointer.by === "agent" ? "Agent" : "You"}</small>
        </span>}
      </div>}
        <AgentBrowserState agent={agent} reads={reads} busy={busy} work={work} problem={problem} framed={!!frame} blank={!!activeTab && !currentAddress && (userOpened || userControl)}
          starting={starting} waitingForFrame={!!currentAddress} locked={!!browserLock} userOpened={userOpened} close={close}
          retry={url => void act({ action: "navigate", url })} takeControl={() => void act({ action: "take" })} />
      </>}
    </div>
    {capture.feedback}
    {(state || work) && <footer className="visual-browser-footer">
      <span className="visual-owner" role="status" data-owner={userControl ? "user" : "agent"}>
        <i />{userControl ? "You have control" : "Agent control"}{browserLock && <small>{browserLock}</small>}
      </span>
      {state && <>{capture.attachView}
      <ChoiceSelect compact value={state.viewport}
        aria-label="Browser viewport" onValueChange={selectedValue => void act({ action: "viewport", viewport: selectedValue as keyof typeof browserViewports,
          width: stage.current?.clientWidth, height: stage.current?.clientHeight })}>
        {Object.entries(browserViewports).map(([id, viewport]) => <option key={id} value={id}>{viewport.label}</option>)}
      </ChoiceSelect>
      {!browserLock && problem?.kind !== "blocked" && <Button type="button" size="compact" variant={userControl ? "secondary" : "outline"} disabled={capture.picking}
        aria-label={userControl ? "Return control to agent" : "Take control of browser"} onClick={() => void act({ action: userControl ? "release" : "take" })}>
        <HandPalmIcon />{userControl ? "Return control" : "Take control"}
      </Button>}
      <Button type="button" size="icon-xs" variant="ghost-muted" aria-label="End browser session" title="End session" onClick={() => void act({ action: "stop" })}><SquareIcon /></Button></>}
    </footer>}
    {state?.action && !browserLock && <div className="visual-last-action"><CursorIcon size={12} /><span>{state.action}</span></div>}
  </>;
}

function DesktopView({ recent, stopAgent, attach, addResult }: { addResult?: (text: string) => void; recent?: OmpActivity; stopAgent?: () => void; attach?: AttachCapture }) {
  const { status } = useRyokuHost();
  const [local] = useState(() => !window.ryoni?.currentEnvironment());
  const [stream, setStream] = useState<MediaStream>();
  const [error, setError] = useState("");
  const [opening, setOpening] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [notice, setNotice] = useState("");
  const video = useRef<HTMLVideoElement>(null);
  const source = useRef<MediaStream>(undefined);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; source.current?.getTracks().forEach(track => track.stop()); };
  }, []);
  useEffect(() => { if (video.current) video.current.srcObject = stream ?? null; }, [stream]);

  function stop() {
    source.current?.getTracks().forEach(track => track.stop());
    source.current = undefined;
    setStream(undefined);
    setNotice("");
  }

  async function addFrame() {
    const player = video.current;
    if (!player || !attach || capturing) return;
    setCapturing(true);
    setError("");
    setNotice("");
    try {
      const canvas = document.createElement("canvas");
      canvas.width = player.videoWidth;
      canvas.height = player.videoHeight;
      const context = canvas.getContext("2d");
      if (!context || !canvas.width || !canvas.height) throw new Error();
      context.drawImage(player, 0, 0);
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"));
      if (!alive.current || player !== video.current || !source.current) return;
      if (!blob || !await attach(new File([blob], "Desktop.png", { type: blob.type }))) throw new Error();
      if (player === video.current) setNotice("Screenshot added to your draft");
    } catch { setError("Could not attach the preview. Check the image limit and try again."); }
    finally { setCapturing(false); }
  }

  async function share() {
    setOpening(true);
    setError("");
    try {
      const share = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 12, max: 20 } }, audio: false });
      if (!alive.current) { share.getTracks().forEach(track => track.stop()); return; }
      source.current = share;
      share.getVideoTracks()[0]?.addEventListener("ended", () => { if (source.current === share) stop(); }, { once: true });
      setStream(share);
    } catch (cause) {
      if (alive.current && (!(cause instanceof Error) || cause.name !== "NotAllowedError")) setError("Desktop preview is unavailable on this display.");
    } finally { if (alive.current) setOpening(false); }
  }

  return <>
    {local && status?.shell && <ComputerTask addResult={addResult} />}
    <div className="visual-stage visual-desktop-stage">
      {stream ? <video ref={video} autoPlay playsInline muted aria-label="Live desktop view" />
        : <div className="visual-idle"><MonitorIcon size={27} weight="duotone" /><strong>Preview your desktop</strong>
          <span>The preview stays in Ryoni. Add a screenshot to your draft to share one frame. Desktop tasks have separate screen access.</span>
          <Button type="button" size="compact" variant="outline" aria-label="Choose a window or display" disabled={opening} onClick={() => void share()}><ScreencastIcon />{opening ? "Choosing a source…" : "Choose a window or display"}</Button>
        </div>}
    </div>
    {(stream || recent) && <div className="visual-browser-footer">
      {stream && <span className="visual-owner" data-owner="user"><i />Local preview</span>}
      {stream && attach && <Button type="button" size="compact" variant="outline" disabled={capturing} onClick={() => void addFrame()}
        aria-label="Attach desktop screenshot to draft" title="Add a screenshot to your message"><CameraIcon /> Add to chat</Button>}
      {recent && <span className="visual-desktop-status">{recent.state === "running" ? "Agent using desktop" : recent.state === "complete" ? "Desktop action complete" : "Desktop action interrupted"}</span>}
      {recent?.state === "running" && stopAgent && <Button type="button" size="compact" variant="outline" onClick={stopAgent}><HandPalmIcon />Stop agent</Button>}
      {stream && <Button type="button" size="compact" variant="outline" aria-label="Stop preview" onClick={stop}>Stop preview</Button>}
    </div>}
    {notice && <p className="visual-last-action" role="status">{notice}</p>}
    {error && <p className="visual-error" role="alert">{error}</p>}
  </>;
}

export function VisualSurface({ scope, chatId, surface, initialMachine, openBrowser, close, userOpened, messages, live, stopAgent, attach, addResult, mini, resizing, browserLock }: {
  scope: string; chatId?: string; surface: Surface; browserLock?: string; openBrowser: () => void; close: () => void; userOpened: boolean; mini: boolean; resizing: boolean;
  attach?: AttachCapture; addResult?: (text: string) => void; initialMachine?: string; messages?: OmpTranscriptMessage[]; live?: readonly OmpActivity[]; stopAgent?: () => void;
}) {
  const [selection, setSelection] = useState<{ initial?: string; name: string }>();
  const { machines } = useRyokuHost();
  const machine = selection?.initial === initialMachine ? selection?.name ?? initialMachine : initialMachine;
  const ongoing = visualRows(live ?? []).filter(row => row.visual === surface).at(-1);
  const reads = panelReads(live, messages, userOpened);
  const captures = new Map<string, ChatImageRef>();
  for (const row of [...(messages ?? []).flatMap(message => visualRows(message.activity ?? [])), ...visualRows(live ?? [])]) {
    if (row.visual === surface) for (const image of row.images ?? []) captures.set(image.id, image);
  }
  const images = [...captures.values()].slice(-12).reverse();
  return <>
    {surface === "browser" ? <BrowserView scope={scope} agent={ongoing} reads={reads} busy={!!live?.length} userOpened={userOpened} close={close}
      browserLock={browserLock} attach={attach} mini={mini} resizing={resizing} /> : surface === "computer" ? <DesktopView addResult={addResult} recent={ongoing} stopAgent={stopAgent} attach={attach} />
      : !machines ? <p className="visual-desktop-status p-4">Enable Ryoport in Settings → Ryoku to access this panel.</p>
      : <MachineWorkspace selection={machine} select={name => setSelection({ initial: initialMachine, name })} browse={async port => {
        const browser = await window.ryoni?.engine({ op: "visual-browser-state", scope });
        await window.ryoni?.engine({ op: "visual-browser-action", scope, action: browser?.visualBrowser?.active ? "new" : "navigate",
          url: `http://127.0.0.1:${port}/` });
        openBrowser();
      }} />}
    {!!images.length && !mini && <details className="visual-captures"><summary><CameraIcon size={14} />Agent captures <small>{images.length}</small></summary>
      <SentChatImages images={images} chatId={chatId} label="Agent screenshots" />
    </details>}
  </>;
}
