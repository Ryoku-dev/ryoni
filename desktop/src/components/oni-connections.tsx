import { ArrowsClockwiseIcon, ArrowUpRightIcon, CaretRightIcon, GlobeHemisphereWestIcon, PlugsConnectedIcon } from "@phosphor-icons/react";
import { Fragment, useState } from "react";
import { oniBrowserControls, oniBrowserInstruction, oniDefaultHint } from "../../electron/oni-browser-controls.mjs";
import type { OniAction, OniBrowser, OniReply } from "../../electron/oni-helper.mjs";
import { Button } from "../ui/button";
import { SettingsGroup } from "../ui/settings-group";

export function OniConnections({ browsers, pending, run, note }: {
  browsers: OniBrowser[]; pending: boolean; run: (action: OniAction, id?: string) => void;
  /** What the last browser verb said, and which row it was about. */
  note?: Pick<OniReply, "notice" | "noticeRole"> & { browser?: string };
}) {
  const [confirm, setConfirm] = useState("");
  // A browser the helper already sees belongs in the list the owner reads first,
  // whatever its registered or installed flags say.
  const seen = (row: OniBrowser) => row.state === "ready" || row.state === "awaiting-selection" || row.state === "palette-only";
  const primary = browsers.filter(row => row.default || seen(row) || row.connected || row.pending || row.registered && row.installed);
  const others = browsers.filter(row => !primary.includes(row));
  const line = note?.notice && <p className="oni-setup-note oni-browser-note" data-tone={note.noticeRole}
    role={note.noticeRole === "error" ? "alert" : "status"}>{note.notice}</p>;
  const owned = browsers.some(row => row.id === note?.browser);
  function render(row: OniBrowser) {
    // The buttons and the sentence above them come from the same answer, so a row
    // cannot name a step that is not on it.
    const controls = oniBrowserControls(row);
    const blocked = !controls.length;
    return <Fragment key={row.id}><div className="field settings-row oni-browser" data-live={row.state === "ready" || undefined}>
      {row.state === "ready" ? <PlugsConnectedIcon weight="duotone" size={21} /> : <GlobeHemisphereWestIcon size={21} />}
      <div className="oni-browser-label">
        <strong>{row.name}</strong>{row.default && <span>Default</span>}
        <small>{confirm === row.id ? (row.gecko ? "Firefox, Zen and LibreWolf share this connection. " : "") +
          "Oni will stop receiving selections through this browser connection." : oniBrowserInstruction(row)}</small>
        {controls.includes("Open") && row.unpacked && <code>{row.unpacked}</code>}
      </div>
      <div className="oni-browser-actions">
        {!blocked && (confirm === row.id ? <>
          <Button variant="ghost-muted" size="xs" disabled={pending} onClick={() => setConfirm("")}>Cancel</Button>
          <Button variant="outline" size="xs" disabled={pending} onClick={() => { setConfirm(""); run("browser-remove", row.id); }}>Disconnect</Button>
        </> : controls.map(control => control === "Disconnect"
          ? <Button key={control} size="xs" variant="ghost-muted" aria-label={`Disconnect ${row.name}`}
            disabled={pending} onClick={() => setConfirm(row.id)}>Disconnect</Button>
          : control === "Open"
            ? <Button key={control} size="xs" variant="outline" disabled={pending}
              aria-label={`Open ${row.name}`} onClick={() => run("browser-open", row.id)}>Open <ArrowUpRightIcon /></Button>
            : <Button key={control} size="xs" variant="outline" disabled={pending} aria-label={`${control} ${row.name}`}
              onClick={() => run(control === "Check again" ? "browser-check" : "browser-install", row.id)}>{control}</Button>))}
      </div>
    </div>{note?.browser === row.id && line}</Fragment>;
  }
  return <section className="settings-subsection" aria-labelledby="oni-extension">
    <div className="settings-section-heading oni-heading">
      <div><h2 id="oni-extension">Ryoku browser extension</h2>
        <p>One toolbar menu for the desktop palette and Oni Helper. The default browser connects automatically where supported.</p>
      </div>
      <Button size="icon-sm" variant="ghost-muted" aria-label="Refresh browser connections" title="Refresh browser connections"
        disabled={pending} onClick={() => run("integrations")}><ArrowsClockwiseIcon /></Button>
    </div>
    {!owned && line}
    {oniDefaultHint(browsers) && <p className="oni-setup-note">{oniDefaultHint(browsers)}</p>}
    {!!primary.length && <SettingsGroup>{primary.map(render)}</SettingsGroup>}
    {!!others.length && <details className="oni-more-browsers" open={!primary.length || undefined}>
      <summary><CaretRightIcon size={13} />{primary.length ? "Other browsers" : "Connect a browser"}</summary>
      <SettingsGroup>{others.map(render)}</SettingsGroup>
    </details>}
    {!browsers.length && <p className="oni-setup-note">No supported browsers found on this computer.</p>}
  </section>;
}
