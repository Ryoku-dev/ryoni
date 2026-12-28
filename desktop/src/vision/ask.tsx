// Oni Vision's ask box: its own small window, so asking Oni does not mean opening Ryoni.
import "@fontsource-variable/ibm-plex-sans";
import { CaretDownIcon, IconContext, WaveformIcon } from "@phosphor-icons/react";
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { SpeechProvider, useSpeech } from "../components/read-aloud";
import { VoiceComposerControl, type DictationTarget, type VoiceSubmitHandle } from "../components/voice-composer-control";
import type { ComputerResult, EngineRequest } from "../engine-api";
import { useRyokuNative } from "../integrations/ryoku/use-ryoku-native";
import type { Workspace } from "../model";
import { BotPortrait } from "../ui/bot-portrait";
import { Button } from "../ui/button";
import { TooltipProvider } from "../ui/tooltip";
import { mayStart, type VisionMode, type VisionReply } from "../vision-api";
import { updateVoicePreferences, useVoicePreferences } from "../voice-input";
import { Live } from "./live";
import { modeAbout, modeNames } from "./words";
import "../styles.css";
import "./ask.css";

type Vision = NonNullable<VisionReply["vision"]>;
const engine = (request: EngineRequest) => window.ryoni!.engine(request);
const reason = (error: unknown) => (error instanceof Error ? error.message : "Oni Vision did not answer.")
  .replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
const silent = () => {};
const startAgain = "Oni did not get that. Try again.";

// The voice is picked in Ryoni's window; this one hears about a change through storage.
window.addEventListener("storage", event => {
  if (event.key === "ryoni.voice.v1" && event.newValue) updateVoicePreferences(JSON.parse(event.newValue));
});

function Speaker({ say }: { say?: { text: string } }) {
  const { available, read, stop } = useSpeech();
  const spoken = useRef<object>(undefined);
  useEffect(() => {
    if (!say) stop();
    else if (available && spoken.current !== say) { spoken.current = say; read("oni-vision", say.text); }
  }, [say, available]);
  return null;
}

function Ask() {
  const [shown, setShown] = useState({ now: false, times: 0 });
  const [task, setTask] = useState<ComputerResult | null>();
  const [lost, setLost] = useState(false);
  const [say, setSay] = useState<{ text: string }>();
  const [vision, setVision] = useState<Vision>();
  const [workspace, setWorkspace] = useState<Workspace>();
  const [text, setText] = useState("");
  const [added, setAdded] = useState("");
  const [modes, setModes] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [told, setTold] = useState<string>();
  const [talks, setTalks] = useState({ times: 0, over: false });
  // Live voice, and what Oni said last, to know its own voice by
  const [listens, setListens] = useState(false);
  const [said, setSaid] = useState("");
  const stopped = useRef("");
  const dictates = useVoicePreferences().enabled;
  const root = useRef<HTMLElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const modeButton = useRef<HTMLButtonElement>(null);
  const voice = useRef<VoiceSubmitHandle>(null);
  const visible = useRef(false);
  const followed = useRef<string>(undefined);
  const showing = useRef<string>(undefined);
  const lock = useRef(false);

  useRyokuNative(workspace?.preferences.ryoku, !workspace || workspace.preferences.systemTheme ? "system" : workspace.theme);

  const live = task?.state === "working" || task?.state === "paused" ? task : undefined;
  if (live) followed.current = live.id;
  const result = !live && task && task.id === followed.current && task.id !== told && (task.state === "done" || task.state === "failed") ? task : undefined;
  showing.current = result?.id;
  const settings = vision?.settings;
  const route = vision?.models.route;
  const noModel = route?.length === 0;
  // the same waiting as on the page: while no model can take the task nothing starts here either
  const startable = !vision || mayStart(vision);
  const words = live ? added : text;
  const setWords = live ? setAdded : setText;

  function speak(text: string) { setSaid(text); setSay({ text }); }

  async function load() {
    void engine({ op: "get" }).then(reply => setWorkspace(reply.workspace), silent);
    try {
      const next = (await engine({ op: "vision-settings" })).vision;
      if (!next) throw new Error("Oni Vision did not answer.");
      setVision(next);
      // Turning it on and saying who gets the screen both happen on its page.
      if (visible.current && (!next.settings.enabled || next.models.route.length && !mayStart(next))) window.ryoni?.visionOpen();
    } catch (cause) { setError(reason(cause)); }
  }

  useEffect(() => {
    const stop = window.ryoni?.onVisionAsk(event => {
      if (event.type === "task") {
        setLost(event.task === undefined);
        if (event.task !== undefined) setTask(event.task);
      } else if (event.type === "say") speak(event.text);
      else if (event.type === "live") { setError(""); setListens(event.on); }
      else if (event.type === "quiet") setSay(undefined);
      else if (event.type === "talk") setTalks(last => ({ times: last.times + 1, over: false }));
      else if (event.type === "talked") setTalks(last => ({ times: last.times + 1, over: true }));
      else {
        visible.current = event.type === "open";
        setShown(last => ({ now: event.type === "open", times: last.times + (event.type === "open" ? 1 : 0) }));
        setModes(false);
        // Live voice opens the box to say why it ended.
        if (event.type === "open") { setError(stopped.current); stopped.current = ""; }
        // An answer that was on screen has been read.
        else if (showing.current) setTold(showing.current);
      }
    });
    void window.ryoni?.visionAskReady();
    return stop;
  }, []);

  // Once before the first showing, so it opens filled in, then afresh every time.
  useEffect(() => { void load(); }, [shown.times]);
  useEffect(() => { input.current?.focus(); input.current?.select(); }, [shown.times, !!live]);
  useEffect(() => { if (listens && vision && (noModel || !startable)) setListens(false); }, [listens, vision]);
  // What went wrong while starting says nothing about a task that is running now.
  useEffect(() => { setError(""); }, [live?.id]);

  useLayoutEffect(() => {
    const card = root.current!;
    const sized = new ResizeObserver(() => window.ryoni?.visionAskSize(card.offsetHeight));
    sized.observe(card);
    return () => sized.disconnect();
  }, []);

  useEffect(() => {
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      if (modes) { setModes(false); modeButton.current?.focus(); }
      else window.ryoni?.visionAskClose();
    }
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [modes]);

  async function run(request: EngineRequest, done?: () => void) {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    setError("");
    try {
      const reply = await engine(request);
      if (request.op.startsWith("computer-") && !reply.computerTask) throw new Error(startAgain);
      done?.();
    } catch (cause) {
      const why = reason(cause);
      // The route is read again, and the next Enter goes to what is shown now.
      if (why.includes("model changed")) void load();
      setError(why);
    } finally { lock.current = false; setPending(false); }
  }

  const expected = live && { id: live.id!, state: live.state!, question: live.question };

  function send() {
    // Dictation can put words in the field just before this runs, so read the field itself.
    const wish = input.current?.value.trim();
    if (!wish) return;
    if (expected) void run({ op: "computer-task", text: wish, expected, wait: 0 }, () => setAdded(""));
    else if (settings && route?.length && startable) void run({ op: "computer-task", text: wish, wait: 0, expected: null, reviewedModels: route, mode: settings.mode }, () => {
      setText("");
      window.ryoni?.visionAskClose();
    });
  }

  // The talk shortcut: the first press listens, the next one or letting go of a held key sends what was said.
  useEffect(() => {
    if (!talks.times || listens) return;
    if (talks.over) voice.current?.finalize(send);
    else if (!dictates) setError("Dictation is not set up. Turn it on in Ryoni's Voice settings.");
    else if (!pending && !voice.current!.finalize(send)) voice.current!.start();
  }, [talks]);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!voice.current?.finalize(send)) send();
  }

  // It asks what Start asks: a model that may take the task.
  function listen() {
    if (!listens && !startable) { window.ryoni?.visionOpen(); return; }
    setError("");
    setListens(on => !on);
  }

  const control = (action: "pause" | "resume" | "cancel" | "yes" | "no") => expected &&
    void run({ op: "computer-control", action, expected, ...(action === "yes" || action === "no" ? { question: live!.question } : {}) });

  function choose(mode: VisionMode) {
    setVision(last => last && { ...last, settings: { ...last.settings, mode } });
    void run({ op: "vision-settings-set", patch: { mode } });
  }

  const dictation = useRef<DictationTarget>({
    focus: () => input.current?.focus(),
    captureText() {
      const field = input.current, from = field?.selectionStart ?? 0, to = field?.selectionEnd ?? 0, before = field?.value;
      return spoken => {
        if (!spoken || !field || input.current !== field) return false;
        const now = field.value, start = now.slice(0, now === before ? from : now.length), end = now === before ? now.slice(to) : "";
        const whole = start + (/\S$/.test(start) ? " " : "") + spoken + (/^\S/.test(end) ? " " : "") + end;
        (field.dataset.live ? setAdded : setText)(whole);
        return true;
      };
    },
  });

  const oni = settings?.mascot && <BotPortrait character={settings.mascot} animate={shown.now} working={shown.now && live?.state === "working"} />;
  const answers = live?.question && (live.approve ? ["No", "Yes, go on"] : live.hand ? ["Leave it", "I did it"] : undefined);

  return <SpeechProvider scope="oni-vision" notice={silent}>
    <Speaker say={say} />
    {listens && settings && startable && !noModel && <Live task={live} said={said} engine={engine} say={speak} over={why => {
      setListens(false);
      setSay(undefined);
      if (why) { setError(why); if (!visible.current) stopped.current = why; }
      window.ryoni?.visionLive(false, !why);
    }} />}
    <main className="vision-ask" aria-label="Ask Oni" ref={root}>
      <form onSubmit={submit}>
        {live && <header className="vision-ask-task">
          {oni}
          <div>
            <p className="vision-ask-goal">{live.goal}</p>
            <p className="vision-ask-now" role="status">
              <b data-state={live.question ? "asking" : live.state}>{live.question ? "Needs you" : live.state === "paused" ? "Paused" : "Working"}</b>
              <span>{live.question ? "" : live.detail || live.trail?.at(-1) || live.title}</span>
            </p>
          </div>
        </header>}
        {live?.question && <div className="vision-ask-question">
          <p>{live.question}</p>
          {answers && <div role="group" aria-label="Your answer">
            <Button size="sm" variant="outline" disabled={pending} onClick={() => control("no")}>{answers[0]}</Button>
            <Button size="sm" disabled={pending} onClick={() => control("yes")}>{answers[1]}</Button>
          </div>}
        </div>}
        {result && <p className="vision-ask-result" data-state={result.state} role="status">{result.reply}</p>}
        <div className="vision-ask-field">
          {!live && oni}
          <input ref={input} data-live={live ? true : undefined} value={words} maxLength={2000} autoFocus autoComplete="off" spellCheck={false}
            aria-label={live ? "Add an instruction" : "What should Oni do?"}
            placeholder={!live ? "What should Oni do?" : answers ? "Or say what to do instead" : live.question ? "Your answer" : "Add an instruction"}
            onChange={event => setWords(event.target.value)}
            // A disabled Start would swallow Enter, also while dictation has not filled the field yet.
            onKeyDown={event => {
              if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
              event.preventDefault();
              event.currentTarget.form!.requestSubmit();
            }} />
          {!listens && <VoiceComposerControl ref={voice} composer={dictation} disabled={pending || !shown.now} label="Dictate" />}
        </div>
        {modes && !live && settings && <fieldset className="vision-ask-modes" id="vision-ask-modes">
          <legend>Mode</legend>
          {(Object.keys(modeNames) as VisionMode[]).map(mode => {
            const off = mode === "drive" && !settings.drive;
            return <label key={mode} data-off={off || undefined}>
              <input type="radio" name="vision-mode" checked={settings.mode === mode} disabled={off} autoFocus={settings.mode === mode}
                onChange={() => choose(mode)}
                // Arrow keys pick as they pass; a click or Enter is the choice that closes the list.
                onClick={event => { if (event.detail) { setModes(false); input.current?.focus(); } }}
                onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); setModes(false); input.current?.focus(); } }} />
              <b>{modeNames[mode]}</b>
              <span>{off ? "Off in Oni Vision's settings." : modeAbout[mode]}</span>
            </label>;
          })}
        </fieldset>}
        {(error || lost) && <p className="vision-ask-error" role="alert">{error || "Connection lost. The task may still be running."}</p>}
        <footer>
          {!noModel && settings && <Button size="sm" variant={listens ? "outline" : "ghost-muted"} aria-pressed={listens} onClick={listen}
            title={listens ? "Turn the microphone off" : "Talk without keys while Oni listens, works and answers"}><WaveformIcon weight="bold" />{listens ? "Mic off" : "Live"}</Button>}
          {live ? <>
            <span className="vision-ask-hint">{live.mode ? `${modeNames[live.mode === "show" ? "guide" : live.mode]} mode` : ""}</span>
            <Button size="sm" variant="ghost-destructive" disabled={pending} onClick={() => control("cancel")}>End</Button>
            {live.state === "working" ? <Button size="sm" variant="outline" disabled={pending} onClick={() => control("pause")}>Pause</Button>
              : !live.question && <Button size="sm" variant={words.trim() ? "outline" : "default"} disabled={pending} onClick={() => control("resume")}>Continue</Button>}
            {!!words.trim() && <Button size="sm" type="submit" variant={answers ? "outline" : "default"} disabled={pending}>Send</Button>}
          </> : noModel ? <>
            <span className="vision-ask-hint">Connect a model in Ryoni to start.</span>
            <Button size="sm" onClick={() => window.ryoni?.visionOpen()}>Choose a model</Button>
          </> : <>
            {settings && <Button ref={modeButton} size="sm" variant="ghost-muted" aria-expanded={modes} aria-controls="vision-ask-modes"
              aria-label={`Mode: ${modeNames[settings.mode]}`} onClick={() => setModes(open => !open)}>
              {modeNames[settings.mode]}<CaretDownIcon weight="bold" />
            </Button>}
            <span className="vision-ask-hint">{settings && !modes ? modeAbout[settings.mode] : ""}</span>
            <Button size="sm" type="submit" disabled={pending || !words.trim() || !route || !startable}>Start</Button>
          </>}
        </footer>
      </form>
    </main>
  </SpeechProvider>;
}

createRoot(document.getElementById("root")!).render(
  <IconContext.Provider value={{ size: "1em", weight: "regular", "aria-hidden": true }}>
    <TooltipProvider delay={475} closeDelay={50} timeout={0}><Ask /></TooltipProvider>
  </IconContext.Provider>,
);
