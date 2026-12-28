import { CheckCircleIcon, CloudArrowUpIcon, EyeIcon, GearSixIcon, HandPalmIcon, LockSimpleIcon, WarningCircleIcon, WaveformIcon, XIcon } from "@phosphor-icons/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { mayStart, type VisionCheck, type VisionMode, type VisionReply, type VisionSettings } from "../vision-api";
import { CopyControl } from "../components/chat/message-code";
import { RyokuSettingsButton } from "../components/chat/message-link";
import { DesktopProblem, isActive, LiveTask, railWords, said, useDesktop, useDesktopRequest, useRailState } from "../components/computer-task";
import { VoiceComposerControl, type DictationTarget, type VoiceSubmitHandle } from "../components/voice-composer-control";
import { BotPortrait } from "../ui/bot-portrait";
import { Button } from "../ui/button";
import { ChoiceSelect } from "../ui/choice-select";
import { History } from "./history";
import { VisionPreview } from "./preview";
import { modeAbout, modeNames, offNote, partNames, picturesWait, recipients, screenGoes, worksGoes } from "./words";
import "./page.css";

type Vision = NonNullable<VisionReply["vision"]>;

const everywhere = ["Show me how to add a second keyboard layout", "Find the biggest file in Downloads and tell me its size"];
const form = "Fill in this form with the details from my open PDF";
const examples = {
  ryoku: [...everywhere, "Turn on night light and set my volume to 40", form],
  linux: [...everywhere, "Set my volume to 40 and pause the music", form],
};

/** What works on this desktop, folded to one line when everything does. */
function Check({ close }: { close: () => void }) {
  const [check, setCheck] = useState<VisionCheck>();
  const [error, setError] = useState("");
  const run = useCallback(async () => {
    setCheck(undefined);
    setError("");
    try {
      const reply = await window.ryoni!.engine({ op: "vision-check" });
      if (!reply.visionCheck) throw new Error();
      setCheck(reply.visionCheck);
    } catch (cause) { setError(said(cause, "Could not check this computer.")); }
  }, []);
  useEffect(() => { void run(); }, [run]);
  const fine = check?.parts.every(part => part.ok);
  // What needs the owner comes first.
  const list = check && <ul>{[...check.parts].sort((a, b) => Number(a.ok) - Number(b.ok)).map(part => <li key={part.id} data-ok={part.ok}>
    {part.ok ? <CheckCircleIcon weight="fill" aria-label="Works" /> : <WarningCircleIcon weight="fill" aria-label="Does not work" />}
    <span>{partNames[part.id] ?? part.id}{!part.ok && part.why && <small>{part.why}</small>}</span>
  </li>)}</ul>;
  return <section className="vision-check" aria-label="This computer">
    <header>
      {fine ? <details><summary><CheckCircleIcon weight="fill" aria-hidden="true" />Everything works on {check!.desktop}</summary>{list}</details>
        : <h2>This computer</h2>}
      {check && !fine && <Button size="xs" variant="outline" onClick={() => void run()}>Check again</Button>}
      <Button size="icon-xs" variant="ghost-muted" aria-label="Hide" title="Hide" onClick={close}><XIcon /></Button>
    </header>
    {!check && !error && <p className="vision-quiet" role="status">Checking this computer…</p>}
    {error && <p className="desktop-problem" role="alert">{error}<Button size="xs" variant="outline" onClick={() => void run()}>Try again</Button></p>}
    {!fine && list}
  </section>;
}

function useDemo() {
  const [showing, setShowing] = useState(false);
  const [error, setError] = useState("");
  return { showing, error, show: async () => {
    setShowing(true);
    setError("");
    try { await window.ryoni!.engine({ op: "vision-demo" }); }
    catch (cause) { setError(said(cause, "Oni could not come on screen.")); }
    finally { setShowing(false); }
  } };
}

const needsModel = ({ models }: Vision) => models.connected ? "Oni does not pick between your models by itself. One that sees pictures works best."
  : "Oni needs a model to work with. Ryoku Ember works without a key.";
/** With models connected, the choice is in Oni Vision's own settings. */
const modelPage = ({ models }: Vision) => models.connected ? "vision" : "providers";

function Welcome({ vision, turnOn, openSettings }: { vision: Vision; turnOn: () => void; openSettings: (section: string) => void }) {
  const demo = useDemo();
  // a model that cannot take the task gets nothing, so it is not named here either
  const route = vision.models.off ? [] : vision.models.route;
  const names = recipients(vision, route);
  return <section className="vision-welcome">
    <VisionPreview settings={vision.settings} />
    <h2>Oni can use this computer for you</h2>
    <p>Say what you want done, and watch Oni do it on your screen.</p>
    <ul>
      <li><EyeIcon aria-hidden="true" />Oni sees your screen, moves the mouse and types. You can watch every step.</li>
      <li>{route.length && !names ? <><LockSimpleIcon aria-hidden="true" />Nothing leaves this computer.</>
        : <><CloudArrowUpIcon aria-hidden="true" />{route.length ? worksGoes(vision, route) : <>While Oni works, pictures of your screen and the text of the app in use go to the model you choose.</>}</>}</li>
      <li><HandPalmIcon aria-hidden="true" />To stop it, press Stop on the screen or take the mouse.</li>
    </ul>
    {vision.ryokuOff ? <p className="vision-quiet">Ryoku’s own settings turn computer use off. <RyokuSettingsButton page="voice-typing" /></p> : <>
      <div>
        {route.length ? <Button onClick={turnOn}>Turn on Oni Vision</Button> : <Button onClick={() => openSettings(modelPage(vision))}>Choose a model</Button>}
        <Button variant="ghost-muted" disabled={demo.showing} onClick={() => void demo.show()}>{demo.showing ? "Look at your screen" : "See it on my screen"}</Button>
      </div>
      {!route.length && <p className="vision-quiet">{needsModel(vision)}</p>}
    </>}
    {demo.error && <p className="desktop-problem" role="alert">{demo.error}</p>}
  </section>;
}

function Ask({ vision, save, start, pending, openSettings }: {
  vision: Vision; save: (patch: Partial<VisionSettings>) => void; start: (text: string, mode: VisionMode) => void; pending: boolean;
  openSettings: (section: string) => void;
}) {
  const { instruction, setInstruction, disconnected } = useDesktop();
  const [apps, setApps] = useState<{ id: string; name: string }[]>([]);
  const box = useRef<HTMLTextAreaElement>(null);
  const voice = useRef<VoiceSubmitHandle>(null);
  const dictating = useRef(false);
  const dictation = useRef<DictationTarget>({
    focus: () => box.current?.focus(),
    captureText: () => {
      const from = box.current?.selectionStart, to = box.current?.selectionEnd;
      return text => {
        if (!text?.trim()) return false;
        setInstruction(value => {
          const before = value.slice(0, from ?? value.length), after = value.slice(to ?? value.length);
          return `${before}${before && !/\s$/.test(before) ? " " : ""}${text.trim()}${after}`.slice(0, 2000);
        });
        return true;
      };
    },
  });
  useEffect(() => {
    void window.ryoni!.engine({ op: "vision-apps" }).then(reply => setApps(reply.visionApps ?? []), () => {});
  }, []);

  const { settings, models: { route }, newRecipients } = vision;
  const newNames = recipients(vision, newRecipients) || newRecipients.join(", ");
  const waits = picturesWait(vision);
  const chosen = settings.privateApp;
  const blocked = pending || !mayStart(vision) || disconnected;
  // Read from the box: dictation may have added words since this was rendered.
  const submit = () => {
    const text = box.current?.value.trim();
    if (text && !blocked) start(text, settings.mode);
  };

  return <section className="vision-ask" aria-label="Ask Oni">
    <BotPortrait character={settings.mascot || "crown"} animate />
    <form className="vision-composer" onSubmit={event => {
      event.preventDefault();
      // Words still being dictated belong to this request.
      if (!(dictating.current && voice.current?.finalize(submit))) submit();
    }}>
      <textarea ref={box} rows={2} autoFocus maxLength={2000} aria-label="What should Oni do?" placeholder="What should Oni do?" value={instruction}
        onChange={event => setInstruction(event.target.value)} onKeyDown={event => {
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          event.currentTarget.form?.requestSubmit();
        }} />
      <div>
        <ChoiceSelect aria-label="How Oni helps" value={settings.mode} onValueChange={mode => save({ mode: mode as VisionMode })}>
          {(Object.keys(modeNames) as VisionMode[]).map(mode => <option key={mode} value={mode} disabled={mode === "drive" && !settings.drive}>
            {mode === "drive" && !settings.drive ? "Drive, off in settings" : modeNames[mode]}</option>)}
        </ChoiceSelect>
        <ChoiceSelect aria-label="What Oni may see" value={chosen} onValueChange={privateApp => save({ privateApp })}>
          <option value="">Whole screen</option>
          {chosen && !apps.some(app => app.id === chosen) && <option value={chosen}>{chosen}</option>}
          {apps.map(app => <option key={app.id} value={app.id}>Only {app.name}</option>)}
        </ChoiceSelect>
        <span>
          <VoiceComposerControl ref={voice} composer={dictation} openSettings={() => openSettings("voice")} onActiveChange={active => { dictating.current = active; }} />
          <Button type="button" size="sm" variant="ghost-muted" disabled={blocked} title="Talk without keys while Oni listens, works and answers"
            onClick={() => void window.ryoni!.visionLiveStart().catch(() => undefined)}><WaveformIcon weight="bold" />Live</Button>
          <Button type="submit" size="sm" disabled={!instruction.trim() || blocked}>Start</Button>
        </span>
      </div>
    </form>
    <div className="vision-under">
      <p>{modeAbout[settings.mode]}</p>
      {vision.models.off ? <p>{offNote(vision.models.off)}
        <button type="button" onClick={() => openSettings("vision")}>Change</button></p>
        : !route.length ? <p>{needsModel(vision)}
        <button type="button" onClick={() => openSettings(modelPage(vision))}>Choose a model</button></p>
        : (!newRecipients.length || waits) && <p>{screenGoes(vision)}
          <button type="button" onClick={() => openSettings("vision")}>Change</button></p>}
    </div>
    {!vision.models.off && !!newRecipients.length && <div className="vision-new" role="status">
      <p>{waits || (mayStart(vision) ? <>New since you agreed: {newNames}. Your screen is not sent there until you allow it.</>
        : <>{worksGoes(vision, newRecipients)} Nothing is sent until you allow it.</>)}</p>
      <Button size="sm" variant="outline" onClick={() => save({ agreed: [...new Set([...settings.agreed, ...newRecipients])] })}>Allow</Button>
    </div>}
    <ul className="vision-examples" aria-label="Examples">
      {examples[vision.ryoku ? "ryoku" : "linux"].map(text => <li key={text}>
        <button type="button" onClick={() => { setInstruction(text); box.current?.focus(); }}>{text}</button></li>)}
    </ul>
    {mayStart(vision) && <p className="vision-quiet">Quick ones need no model: scroll down, next tab, open Firefox, again.</p>}
  </section>;
}

export function VisionPage({ environment, settingsOpen, openSettings }: {
  /** The name of the other computer this window shows, when it does. */
  environment?: string; settingsOpen?: boolean; openSettings: (section: string) => void;
}) {
  const [vision, setVision] = useState<Vision>();
  const [loadError, setLoadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [checking, setChecking] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const { task, finished, dismiss, setInstruction } = useDesktop();
  const rail = useRailState();

  const load = useCallback(async () => {
    try {
      const reply = await window.ryoni!.engine({ op: "vision-settings" });
      if (!reply.vision) throw new Error("Update the Ryoni engine to use Oni Vision.");
      setVision(reply.vision);
      setLoadError("");
    } catch (cause) { setLoadError(said(cause, "Could not read Oni Vision’s settings.")); }
  }, []);
  // Settings and Ryoku's own panels change these behind the page's back.
  useEffect(() => {
    if (environment || settingsOpen) return;
    void load();
    const again = () => void load();
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, [environment, settingsOpen, load]);

  const { send, pending, error } = useDesktopRequest(() => void load());

  async function save(patch: Partial<VisionSettings>) {
    setSaveError("");
    setVision(current => current && { ...current, settings: { ...current.settings, ...patch } });
    try {
      const reply = await window.ryoni!.engine({ op: "vision-settings-set", patch });
      if (reply.vision) setVision(reply.vision);
      else await load();
      return true;
    } catch (cause) {
      setSaveError(said(cause, "Could not save that. Try again."));
      await load();
      return false;
    }
  }

  function start(text: string, mode: VisionMode) {
    if (!vision) return;
    dismiss(finished);
    scroller.current?.scrollTo({ top: 0 });
    void send({ op: "computer-task", text, wait: 0, expected: null, reviewedModels: vision.models.route, mode })
      .then(ok => { if (ok) setInstruction(current => current.trim() === text ? "" : current); });
  }

  const active = isActive(task);
  const result = task && task.id === finished && task.reply ? task : undefined;
  const on = !!vision?.settings.enabled && !vision.ryokuOff;
  const state = rail ? railWords[rail] : on ? "Ready" : "Off";

  return <main className="vision">
    <header className="workspace-bar">
      <div className="workspace-path"><h1>Oni Vision</h1></div>
      {!environment && vision && <div className="workspace-actions">
        {on ? <Button size="compact" variant="ghost-muted" className="vision-state" data-state={rail ?? "ready"} aria-expanded={checking}
          aria-label={`${state}. What works on this computer`} title="What works on this computer" onClick={() => setChecking(value => !value)}><i aria-hidden="true" />{state}</Button>
          : <span className="vision-state" data-state="off"><i aria-hidden="true" />{state}</span>}
        <Button size="icon-sm" variant="ghost-muted" aria-label="Oni Vision settings" title="Oni Vision settings" onClick={() => openSettings("vision")}><GearSixIcon /></Button>
      </div>}
    </header>
    <div className="vision-scroll" ref={scroller}>
      <div className="vision-column">
        {environment ? <section className="vision-away">
          <p>Oni Vision works on the computer in front of you. Switch to This computer to use it.</p>
          <Button variant="outline" onClick={() => openSettings("environments")}>Switch computer</Button>
        </section> : <>
          {checking && on && <Check close={() => setChecking(false)} />}
          {active ? <section className="vision-card" aria-label="Current task">
            <LiveTask send={send} pending={pending} mascot={vision?.settings.mascot || "crown"} model={vision?.settings.model} />
          </section>
            : !vision ? !loadError && <p className="vision-quiet" role="status">Opening Oni Vision…</p>
            : !vision.settings.enabled ? <Welcome vision={vision} openSettings={openSettings}
              turnOn={() => void save({ enabled: true, agreed: [...new Set([...vision.models.route.map(key => key.split("/")[0]), ...vision.newRecipients])] })
                .then(ok => ok && setChecking(true))} />
            : vision.ryokuOff ? <section className="vision-away">
              <p>Ryoku’s own settings turn computer use off. Turn it on there, then come back.</p>
              <RyokuSettingsButton page="voice-typing" />
            </section>
            : result ? <section className="vision-card vision-result" aria-label="Result">
              <p className="desktop-goal">{result.goal || result.title}</p>
              {result.state === "failed" && <strong>Oni could not finish</strong>}
              <p className="vision-reply" role="status">{result.reply}</p>
              <footer>
                <CopyControl value={result.reply} className="desktop-copy" label="Copy answer">Copy</CopyControl>
                {result.state === "failed" && result.goal && <Button size="sm" variant="outline" onClick={() => { setInstruction(result.goal!); dismiss(result.id); }}>Try again</Button>}
                <Button size="sm" autoFocus onClick={() => dismiss(result.id)}>Do another</Button>
              </footer>
            </section>
            : <Ask vision={vision} save={patch => void save(patch)} start={start} pending={pending} openSettings={openSettings} />}
          <DesktopProblem error={error || saveError} />
          {loadError && <p className="desktop-problem" role="alert">{loadError}<Button size="xs" variant="outline" onClick={() => void load()}>Try again</Button></p>}
          {vision?.settings.enabled && <History changed={`${task?.id}/${task?.state}`} kept={vision.settings.history} busy={pending || !!active || !on || !mayStart(vision)} again={start} />}
        </>}
      </div>
    </div>
  </main>;
}
