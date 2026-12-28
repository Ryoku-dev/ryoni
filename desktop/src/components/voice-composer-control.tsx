import { CircleNotchIcon, MicrophoneIcon, SquareIcon, XIcon } from "@phosphor-icons/react";
import { memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef, type Ref, type RefObject } from "react";
import { flushSync } from "react-dom";
import { useVoiceCapture, useVoicePreferences } from "../voice-input";
import { useVoiceProjectDictionary } from "../voice-project-dictionary";
import { Button } from "../ui/button";
import { useSpeech } from "./read-aloud";
import type { ComposerInputHandle } from "./chat-composer-input";
import "./voice-input.css";

function duration(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

const waveformBars = Array.from({ length: 24 }, (_, index) => index);

// Adapted from T3 Code's VoiceInputPill.tsx, MIT. See licenses/t3code-MIT.txt.
const VoiceWaveform = memo(function VoiceWaveform({ level }: { level: { value: number } }) {
  const bars = useRef<Array<HTMLSpanElement | null>>([]);
  const history = useRef(Array<number>(waveformBars.length).fill(0));

  useEffect(() => {
    const levels = history.current;
    levels.copyWithin(0, 1);
    levels[levels.length - 1] = level.value;
    bars.current.forEach((bar, index) => {
      if (!bar) return;
      const value = levels[index] ?? 0;
      bar.style.opacity = String(0.3 + value * 0.55);
      bar.style.transform = `scaleY(${Math.max(0.2, value)})`;
    });
  }, [level]);

  return <div className="voice-meter" aria-hidden="true">
    {waveformBars.map(index => <span key={index} ref={bar => { bars.current[index] = bar; }} />)}
  </div>;
});

export function VoiceTake({ capture }: { capture: ReturnType<typeof useVoiceCapture> }) {
  const { phase, elapsed, level, finish, cancel } = capture;
  return <div className="voice-take" role="group" aria-label="Dictation controls">
    {phase === "recording" ? <><VoiceWaveform level={level} /><span className="voice-duration" aria-label="Recording time">{duration(elapsed)}</span></> :
      <span className="voice-progress" role="status"><CircleNotchIcon className="voice-spinner" />{phase === "starting" ? "Opening mic…" : "Transcribing…"}</span>}
    {phase === "recording" && <Button size="icon-xs" variant="ghost-muted" aria-label="Finish recording" title="Finish recording" onClick={finish}><SquareIcon weight="fill" /></Button>}
    <Button size="icon-xs" variant="ghost-muted" aria-label="Discard recording" title="Discard recording" tooltipShortcut="Esc" onClick={cancel}><XIcon /></Button>
  </div>;
}

export type DictationTarget = Pick<ComposerInputHandle, "captureText" | "focus">;
export type VoiceSubmitHandle = { finalize: (submit: () => void) => boolean; start: () => void };

export function VoiceComposerControl({ ref, composer, disabled, openSettings, onActiveChange, label = "Dictate message", project }: {
  ref?: Ref<VoiceSubmitHandle>;
  composer: RefObject<DictationTarget | null>;
  disabled?: boolean;
  openSettings?: () => void;
  onActiveChange?: (active: boolean) => void;
  label?: string;
  project?: string;
}) {
  const prefs = useVoicePreferences();
  const { stop } = useSpeech();
  const { dictionary } = useVoiceProjectDictionary(project);
  const captureOptions = useMemo(() => ({ ...prefs, projectDictionary: dictionary }), [prefs, dictionary]);
  const capture = useVoiceCapture(captureOptions);
  const { phase, begin, cancel, finish } = capture;
  const root = useRef<HTMLDivElement>(null);
  const held = useRef(false);
  const afterTake = useRef<(() => void) | undefined>(undefined);
  useEffect(() => { onActiveChange?.(phase !== "idle"); }, [onActiveChange, phase]);
  useEffect(() => () => onActiveChange?.(false), [onActiveChange]);

  const start = useCallback(() => {
    if (!prefs.enabled) { openSettings?.(); return; }
    const input = composer.current;
    if (!input) return;
    stop();
    const place = input.captureText();
    void begin(text => {
      const submit = afterTake.current;
      afterTake.current = undefined;
      if (!text) { place(); return; }
      // The submit handler must read the newly committed controlled draft.
      const inserted = submit ? flushSync(() => place(text)) : place(text);
      if (!inserted || composer.current !== input) return;
      input.focus();
      submit?.();
    });
  }, [begin, composer, openSettings, prefs.enabled, stop]);

  useImperativeHandle(ref, () => ({
    finalize(submit) {
      if (afterTake.current) return true;
      afterTake.current = submit;
      if (finish()) return true;
      afterTake.current = undefined;
      return false;
    },
    start,
  }), [finish, start]);

  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (event.key === "Escape" && phase !== "idle") {
        event.preventDefault();
        event.stopPropagation();
        held.current = false;
        cancel();
        return;
      }
      if (disabled || !prefs.enabled || event.repeat || !(event.ctrlKey || event.metaKey) || !event.shiftKey || event.altKey || event.code !== "KeyD" ||
          document.querySelector('[data-app-modal], [role="dialog"][aria-modal="true"]')) return;
      const active = document.activeElement;
      if (active instanceof HTMLElement && (active.isContentEditable || active.matches("input, textarea, select")) && !root.current?.closest("form")?.contains(active)) return;
      event.preventDefault();
      event.stopPropagation();
      if (phase === "idle") {
        held.current = prefs.shortcut === "hold";
        start();
      } else if (prefs.shortcut === "toggle" && phase === "recording") finish();
    }
    function keyup(event: KeyboardEvent) {
      if (!held.current || !["KeyD", "ShiftLeft", "ShiftRight", "ControlLeft", "ControlRight", "MetaLeft", "MetaRight"].includes(event.code)) return;
      held.current = false;
      finish();
    }
    function release() { if (held.current) { held.current = false; finish(); } }
    document.addEventListener("keydown", keydown, true);
    document.addEventListener("keyup", keyup, true);
    window.addEventListener("blur", release);
    return () => {
      document.removeEventListener("keydown", keydown, true);
      document.removeEventListener("keyup", keyup, true);
      window.removeEventListener("blur", release);
    };
  }, [cancel, disabled, finish, phase, prefs.enabled, prefs.shortcut, start]);

  useEffect(() => { if (disabled || !prefs.enabled) cancel(); }, [cancel, disabled, prefs.enabled]);
  if (!prefs.enabled && !openSettings) return null;
  return <div ref={root} className="voice-control">
    {phase === "idle" ? <Button size="icon-sm" variant="ghost-muted" disabled={disabled}
      aria-label={prefs.enabled ? label : "Set up dictation"} title={prefs.enabled ? label : "Set up dictation"}
      tooltipShortcut={prefs.enabled ? "Ctrl Shift D" : undefined} onMouseDown={event => event.preventDefault()} onClick={start}><MicrophoneIcon /></Button> :
      <VoiceTake capture={capture} />}
    {capture.error && <span className="voice-error" role="alert">{capture.error}</span>}
  </div>;
}
