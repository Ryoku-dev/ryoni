import { useState, type ReactNode } from "react";
import type { EngineRequest } from "../engine-api";
import type { VisionCheck, VisionReply, VisionSettings } from "../vision-api";
import { said } from "../components/computer-task";
import { Button } from "../ui/button";
import { Overlay } from "../ui/overlay";
import { SettingsGroup } from "../ui/settings-group";
import { Switch } from "../ui/switch";

export type Vision = NonNullable<VisionReply["vision"]>;

/** What every tab of the page is given. `save` names the row, so a refusal shows where it was asked. */
export interface Page {
  vision: Vision;
  settings: VisionSettings;
  errors: Record<string, string>;
  save: (patch: Partial<VisionSettings>, row: string) => Promise<boolean>;
  check?: VisionCheck;
}

// past call(), which queues behind writes
export const ask = (request: EngineRequest) => window.ryoni!.engine(request);

export function Problem({ children }: { children?: ReactNode }) {
  return children ? <p className="vision-error" role="alert">{children}</p> : null;
}

export function Row({ id, label, help, htmlFor, error, children }: {
  id?: string; label: ReactNode; help?: ReactNode; htmlFor?: string; error?: string; children?: ReactNode;
}) {
  const words = <>{label}{help && <small>{help}</small>}</>;
  return <div className="field settings-row" data-setting={id}>
    {htmlFor ? <label htmlFor={htmlFor}>{words}</label> : <span>{words}</span>}
    {children}
    <Problem>{error}</Problem>
  </div>;
}

type Flag = { [K in keyof VisionSettings]: VisionSettings[K] extends boolean ? K : never }[keyof VisionSettings];

export function Toggle({ page, id, name, label, help, off }: {
  page: Page; id: string; name: Flag; label: string; help?: string;
  /** Why it cannot be changed here. */
  off?: string;
}) {
  return <Row id={id} htmlFor={id} label={label} help={off ?? help} error={page.errors[id]}>
    <Switch id={id} checked={page.settings[name]} disabled={!!off} onCheckedChange={on => void page.save({ [name]: on }, id)} />
  </Row>;
}

export function Segmented<T extends string>({ label, value, options, change }: {
  label: string; value: T; options: readonly (readonly [T, string])[]; change: (value: T) => void;
}) {
  return <div className="reading-sizes" role="group" aria-label={label}>
    {options.map(([id, text]) => <button key={id} type="button" aria-pressed={value === id} onClick={() => change(id)}>{text}</button>)}
  </div>;
}

/** One of a few, each with the line that tells them apart. Native radios, so the arrow keys work. */
export function Choices<T extends string>({ id, label, value, options, change, error, children }: {
  id: string; label: string; value: T; change: (value: T) => void; error?: string; children?: ReactNode;
  options: readonly (readonly [value: T, title: string, line: string, off?: string | false])[];
}) {
  return <SettingsGroup data-setting={id} role="radiogroup" aria-label={label}>
    {options.map(([option, title, line, off]) => <label className="vision-choice" key={option}>
      <input type="radio" name={id} value={option} checked={value === option} disabled={!!off} onChange={() => change(option)} />
      <span><strong>{title}</strong><small>{off || line}</small></span>
    </label>)}
    {children}
    {error && <div className="settings-row"><Problem>{error}</Problem></div>}
  </SettingsGroup>;
}

/** A button that asks once more before it deletes. */
export function Confirmed({ label, title, description, action = label, run, disabled }: {
  label: string; title: string; description: string; action?: string; run: () => Promise<unknown>; disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  return <>
    <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => { setError(""); setOpen(true); }}>{label}</Button>
    <Overlay aboveSettings title={title} description={description} open={open} close={() => setOpen(false)}
      footer={<><Button type="button" variant="ghost-muted" onClick={() => setOpen(false)}>Cancel</Button>
        <Button type="button" variant="destructive" onClick={() => {
          void run().then(() => setOpen(false), cause => setError(said(cause, "That did not work. Try again.")));
        }}>{action}</Button></>}>
      <Problem>{error}</Problem>
    </Overlay>
  </>;
}
