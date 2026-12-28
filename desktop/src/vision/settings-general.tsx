import { CheckCircleIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useEffect, useState, type KeyboardEvent } from "react";
import type { EngineCall } from "../engine-api";
import type { VisionCheck, VisionMode, VisionSettings } from "../vision-api";
import { modelLabel } from "../harness/pool-api";
import { said } from "../components/computer-task";
import { ModelPicker } from "../components/chat/model-picker";
import { CopyControl } from "../components/chat/message-code";
import { useSpeech } from "../components/read-aloud";
import { RyokuSettingsButton } from "../components/chat/message-link";
import { BotPortrait } from "../ui/bot-portrait";
import { Button } from "../ui/button";
import { SettingsGroup } from "../ui/settings-group";
import { Switch } from "../ui/switch";
import { Choices, Problem, Row, Segmented, Toggle, type Page } from "./settings-parts";
import { modeAbout, modeNames, partNames } from "./words";

type Checked = { check?: VisionCheck; checking: boolean; problem: string; run: () => Promise<void> };
// without these a task cannot run at all; the rest only narrow what Oni does
const needed = ["screen", "pointer", "keyboard", "overlay"];
const backends: Record<string, string> = { wayland: "Wayland", x11: "X11", portal: "the desktop portal" };
const modelText = (m: { provider: string; id: string }) => m.provider === "ember" ? "Ryoku Ember, included with your plan" : modelLabel(m.provider, m.id);

/** The one thing to say about Oni right now, and whether something is wrong. */
function status({ vision, settings, check }: Page): [text: string, wrong: boolean] {
  if (vision.ryokuOff) return ["Ryoku’s own settings turn computer use off.", true];
  if (!settings.model && !vision.models.automatic) return [vision.models.connected ? "Choose the model Oni uses, below." : "No model can answer yet. Add a provider in Models.", true];
  if (check?.parts.some(part => !part.ok && needed.includes(part.id))) return ["Something on this computer is in the way. See the check below.", true];
  return [settings.enabled ? "Oni can see and use this computer when you ask it to." : "Off. Oni sees nothing and touches nothing.", false];
}

function report(page: Page, checked: VisionCheck, version: string) {
  const { settings, vision } = page, automatic = vision.models.automatic;
  return [
    "Oni Vision report",
    `Ryoni: ${version || "unknown"}`,
    `Desktop: ${checked.desktop}`,
    `Backend: ${checked.backend}`,
    ...checked.parts.map(part => `${part.id}: ${part.ok ? "ok" : "failed"}${part.how ? ` (${part.how})` : ""}${part.why ? `: ${part.why}` : ""}`),
    `Mode: ${settings.mode}`,
    `Model: ${settings.model || (automatic ? `automatic, ${automatic.provider}/${automatic.id}` : "none")}`,
  ].join("\n");
}

function Status({ page, checked }: { page: Page; checked: Checked }) {
  const [version, setVersion] = useState("");
  useEffect(() => { void window.ryoni?.runtime?.("read").then(info => setVersion(info?.version ?? ""), () => {}); }, []);
  const [line, wrong] = status(page), { check, checking, problem } = checked;
  const failing = check?.parts.filter(part => !part.ok).length ?? 0;
  const summary = problem || (!check ? "Looking at what works here…"
    : `${check.desktop} on ${backends[check.backend] ?? check.backend}. ${!failing ? "Everything works." : failing === 1 ? "One thing does not work." : `${failing} things do not work.`}`);
  return <SettingsGroup>
    <div className="vision-status" data-setting="vision-enabled" data-on={page.settings.enabled || undefined}>
      <BotPortrait character={page.settings.mascot || "crown"} animate={page.settings.enabled} />
      <label htmlFor="vision-on"><strong>Oni Vision</strong><small data-tone={wrong ? "attention" : undefined}>{line}</small></label>
      {page.vision.ryokuOff && <RyokuSettingsButton page="voice-typing" />}
      <Switch id="vision-on" checked={page.settings.enabled && !page.vision.ryokuOff} disabled={page.vision.ryokuOff}
        onCheckedChange={enabled => void page.save({ enabled }, "vision-enabled")} />
      <Problem>{page.errors["vision-enabled"]}</Problem>
    </div>
    <div className="vision-check-block" data-setting="vision-check">
      <header>
        <span><strong>Check this computer</strong><small role="status">{summary}</small></span>
        {check && <CopyControl className="vision-copy" label="Copy a report" value={() => report(page, check, version)}>Copy a report</CopyControl>}
        <Button type="button" size="sm" variant="secondary" disabled={checking} onClick={() => void checked.run()}>{checking ? "Checking…" : "Check again"}</Button>
      </header>
      {check && <ul>{check.parts.map(part => <li key={part.id} data-ok={part.ok}>
        {part.ok ? <CheckCircleIcon weight="fill" aria-label="Works" /> : <WarningCircleIcon weight="fill" aria-label="Does not work" />}
        <span>{partNames[part.id] ?? part.id}{!part.ok && part.why && <small>{part.why}</small>}</span>
      </li>)}</ul>}
    </div>
  </SettingsGroup>;
}

function Model({ page, call, navigate }: { page: Page; call: EngineCall; navigate: (page: string) => void }) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const { model } = page.settings, automatic = page.vision.models.automatic;
  const [provider, id] = model.split(/\/(.*)/s);
  const chosen = provider && id ? { harness: "ryoni" as const, provider, id } : undefined;
  const save = async (next: string) => {
    setSaving(true);
    try { return await page.save({ model: next }, "vision-model"); }
    finally { setSaving(false); }
  };
  return <Row id="vision-model" label="Model for computer use" error={page.errors["vision-model"]}
      help={chosen ? modelText(chosen) : automatic ? `Automatic: ${modelText(automatic)}` : page.vision.models.connected ? "Choose which of your models Oni uses. One that sees pictures works best." : "Connect a provider in Models or use your Ryoku Ember account."}>
      {/* nothing to pick from: the page with the keys, not an empty list */}
      {!model && !automatic && !page.vision.models.connected ? <Button type="button" size="sm" variant="secondary" onClick={() => navigate("models")}>Models and providers</Button>
        : <ModelPicker call={call} settingsMenu={{ initial: "ryoni", choices: ["ryoni"] }} model={chosen} modelLocked={saving}
          open={open} setOpen={setOpen} triggerText={chosen ? "Change model" : "Choose model"}
          useDefault={chosen ? () => void save("") : undefined} defaultAction="Use automatic"
          onPick={async row => row.harness === "ryoni" && await save(`${row.provider}/${row.id}`)} />}
  </Row>;
}

const codes: Record<string, string> = {
  Space: "Space", Enter: "Enter", Escape: "Escape", Tab: "Tab", Backspace: "Backspace", Delete: "Delete", Insert: "Insert",
  Home: "Home", End: "End", PageUp: "PageUp", PageDown: "PageDown", ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right",
  PrintScreen: "Print", Minus: "-", Equal: "=", Comma: ",", Period: ".", Slash: "/",
  Backslash: "\\", Semicolon: ";", Quote: "'", BracketLeft: "[", BracketRight: "]", Backquote: "`",
};

/** The keys held, as "Super+Alt+O". Empty while only modifiers are down. The engine decides which are allowed. */
function chord(event: KeyboardEvent) {
  const key = /^(?:Key|Digit|Numpad)([A-Z0-9])$/.exec(event.code)?.[1] ?? (/^F\d+$/.test(event.code) ? event.code : codes[event.code]);
  if (!key) return "";
  return [event.metaKey && "Super", event.ctrlKey && "Ctrl", event.altKey && "Alt", event.shiftKey && "Shift", key].filter(Boolean).join("+");
}

function Shortcut({ page, which, label, help }: { page: Page; which: "ask" | "stop" | "talk" | "live"; label: string; help: string }) {
  const [recording, setRecording] = useState(false);
  const id = `vision-key-${which}`, keys = page.settings.keys[which];
  // saved is not the same as working: the desktop can refuse the keys
  const [refused, setRefused] = useState("");
  useEffect(() => {
    let here = true;
    setRefused("");
    if (keys) void window.ryoni?.visionKeys?.().then(all => { if (here && all[which] !== "ok") setRefused(all[which]); }).catch(() => {});
    return () => { here = false; };
  }, [keys, which]);
  const save = (next: string) => void page.save({ keys: { ...page.settings.keys, [which]: next } }, id);
  return <Row id={id} label={label} help={recording ? "Press the keys together. Escape leaves it as it was." : help} error={page.errors[id] || refused}>
    <span className="vision-controls">
      <Button type="button" size="sm" variant="secondary" data-recording={recording || undefined}
        aria-label={recording ? `${label}: press keys` : keys ? `${label}: ${keys}. Change` : `${label}: set shortcut`}
        onClick={() => setRecording(true)} onBlur={() => setRecording(false)}
        onKeyDown={event => {
          if (!recording || event.key === "Tab" && !event.ctrlKey && !event.altKey && !event.metaKey) return;
          // the dialog closes on Escape and the search opens on a slash; neither may while keys are taken
          event.preventDefault();
          event.stopPropagation();
          if (event.key === "Escape" && !event.ctrlKey && !event.altKey && !event.metaKey) return setRecording(false);
          const next = chord(event);
          if (!next) return;
          setRecording(false);
          save(next);
        }}
        // a space or Enter that was recorded must not press the button again on the way up
        onKeyUp={event => { if (event.key === " ") event.preventDefault(); }}>
        {recording ? "Press keys" : keys ? <kbd>{keys.split("+").join(" + ")}</kbd> : "Set shortcut"}
      </Button>
      {keys && !recording && <Button type="button" size="sm" variant="ghost-muted" aria-label={`Remove the shortcut for ${label}`} onClick={() => save("")}>Remove</Button>}
    </span>
  </Row>;
}

const commands = [["Open the ask box", "ryoni --oni-vision"], ["Stop Oni", "ryoni --oni-vision-stop"], ["Talk to Oni", "ryoni --oni-vision-talk"], ["Live voice", "ryoni --oni-vision-live"]] as const;

export function General({ page, call, navigate, checked }: { page: Page; call: EngineCall; navigate: (page: string) => void; checked: Checked }) {
  const { settings, errors, save } = page;
  const canSpeak = useSpeech().available;
  const [liveError, setLiveError] = useState("");
  return <>
    <Status page={page} checked={checked} />

    <h2 className="settings-subtitle">How Oni works</h2>
    <Choices<VisionMode> id="vision-mode" label="How Oni works" value={settings.mode} error={errors["vision-mode"]}
      change={mode => void save({ mode }, "vision-mode")}
      options={(Object.keys(modeNames) as VisionMode[]).map(mode => [mode, modeNames[mode],
        mode === "background" ? `${modeAbout.background} Asks when something needs it.` : modeAbout[mode],
        mode === "drive" && !settings.drive && "Turn on “Let Oni use the mouse and keyboard” below to choose this."] as const)} />
    <SettingsGroup>
      <Toggle page={page} id="vision-drive" name="drive" label="Let Oni use the mouse and keyboard"
        help="Off keeps them yours. Background, Guide and Dry run still work." />
      <Row id="vision-pace" label="Pace" help="Careful waits for the screen to settle after every step." error={errors["vision-pace"]}>
        <Segmented<VisionSettings["pace"]> label="Pace" value={settings.pace} change={pace => void save({ pace }, "vision-pace")}
          options={[["careful", "Careful"], ["normal", "Normal"], ["fast", "Fast"]]} />
      </Row>
    </SettingsGroup>

    <h2 className="settings-subtitle">Model and voice</h2>
    <SettingsGroup>
      <Model page={page} call={call} navigate={navigate} />
      <Row id="vision-speak" htmlFor="vision-speak" label="Speak answers" error={errors["vision-speak"]}
        help={canSpeak ? "Microphone, language and the reading voice are in Voice settings." : "Install espeak-ng and start Ryoni again to hear answers."}>
        <span className="vision-controls">
          <Button type="button" size="sm" variant="outline" onClick={() => navigate("voice")}>Voice settings</Button>
          <Switch id="vision-speak" checked={settings.speak} disabled={!canSpeak && !settings.speak} onCheckedChange={speak => void save({ speak }, "vision-speak")} />
        </span>
      </Row>
    </SettingsGroup>

    <h2 className="settings-subtitle">Live voice</h2>
    <SettingsGroup>
      <Row id="vision-live" label="Talk without keys" error={liveError}
        help="Oni listens, works and answers until you say “stop listening”. Your voice becomes text on this computer; only the words go to your model. It hears everyone in the room.">
        <Button type="button" size="sm" variant="secondary" disabled={!settings.enabled} onClick={() => {
          setLiveError("");
          void window.ryoni?.visionLiveStart().catch(cause => setLiveError(said(cause, "Live voice could not start.")));
        }}>Start</Button>
      </Row>
      <Row id="vision-live-pause" label="Answer after a pause" help="Long suits you if you think while you speak." error={errors["vision-live-pause"]}>
        <Segmented<VisionSettings["livePause"]> label="Answer after a pause" value={settings.livePause} change={livePause => void save({ livePause }, "vision-live-pause")}
          options={[["short", "Short"], ["normal", "Normal"], ["long", "Long"]]} />
      </Row>
    </SettingsGroup>

    <h2 className="settings-subtitle">Shortcuts</h2>
    <SettingsGroup>
      <Shortcut page={page} which="ask" label="Open the ask box" help="Ask Oni from any app." />
      <Shortcut page={page} which="stop" label="Stop Oni" help="Pauses what Oni is doing." />
      <Shortcut page={page} which="talk" label="Talk to Oni" help="Hold it while you speak and let go to start. Or press once to speak and again to start." />
      <Shortcut page={page} which="live" label="Live voice" help="Turns it on and off." />
      <div className="vision-commands">
        <p>Esc twice while Oni works stops it too, where the desktop allows it. To set the keys in your compositor’s own config, run these.</p>
        {commands.map(([name, command]) => <div key={command}>
          <span>{name}</span><code>{command}</code>
          <CopyControl className="vision-copy" label={`Copy the command: ${name}`} value={command} />
        </div>)}
      </div>
    </SettingsGroup>
  </>;
}
