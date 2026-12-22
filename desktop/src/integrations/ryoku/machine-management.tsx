import { KeyIcon, PencilSimpleIcon, TrashIcon, XIcon } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { machineFields, type RyoportGuest, type RyoportInstaller, type RyoportMachine, type RyoportMachineField,
  type RyoportOperation } from "./ryoku-native-api";
import { ChoiceSelect } from "../../ui/choice-select";
import { Button } from "../../ui/button";
import { Overlay } from "../../ui/overlay";

type Field = RyoportMachineField | "rename" | "resize";

export function InstallerFields({ select }: { select: (installer?: RyoportInstaller) => void }) {
  const [rows, setRows] = useState<RyoportInstaller[]>();
  const [os, setOs] = useState("");
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    void window.ryoni?.engine({ op: "ryoport-installers" }).then(reply => {
      if (active) setRows(reply.ryoportInstallers ?? []);
    }, () => { if (active) setError(true); });
    return () => { active = false; };
  }, []);
  const names = [...new Map(rows?.map(row => [row.os, row.name])).entries()];
  const choices = rows?.filter(row => row.os === os);
  return <>
    <ChoiceSelect aria-label="Operating system" value={os} disabled={!rows?.length} onValueChange={selectedValue => {
      setOs(selectedValue);
      select(undefined);
    }}>
      <option value="">{error ? "Installer catalog unavailable" : rows ? "Choose an operating system" : "Reading Ryoport catalog…"}</option>
      {names.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
    </ChoiceSelect>
    {os && <ChoiceSelect key={os} aria-label="Release and edition" defaultValue="" onValueChange={selectedValue => select(selectedValue ? choices?.[Number(selectedValue)] : undefined)}>
      <option value="">Choose a release</option>
      {choices?.map((row, index) => <option key={`${row.release}:${row.edition ?? ""}:${index}`} value={index}>
        {row.release}{row.edition ? ` · ${row.edition}` : ""}</option>)}
    </ChoiceSelect>}
  </>;
}

export function MachineSettings({ machine, busy, run }: { machine: RyoportMachine; busy: boolean; run: (operation: RyoportOperation) => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [field, setField] = useState<Field>("cores");
  const [value, setValue] = useState(machine.cores);
  const [confirm, setConfirm] = useState(false);
  const [credentials, showCredentials] = useState(false);
  const [login, setLogin] = useState<RyoportGuest>();
  const [failed, setFailed] = useState(false);
  const [revealed, setRevealed] = useState(false);
  useEffect(() => {
    if (!credentials) return;
    let active = true;
    setRevealed(false);
    setLogin(undefined);
    setFailed(false);
    void window.ryoni?.engine({ op: "ryoport-guest", name: machine.name }).then(reply => {
      if (active) setLogin(reply.ryoportGuest);
    }, () => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [credentials, machine.name]);

  function change(next: Field) {
    const current: Record<Field, string> = {
      cores: machine.cores, ram: machine.ram, tpm: machine.tpm ? "on" : "off", secureBoot: machine.secureboot ? "on" : "off",
      rename: machine.name, resize: machine.disk ?? "", iso: "", sshUser: "",
    };
    setField(next);
    setValue(current[next]);
  }

  return <>
    <div className="machine-management">
      <Button size="compact" variant="ghost-muted" disabled={machine.running || busy} onClick={() => {
        if (!editing) change("cores");
        setEditing(!editing);
      }}><PencilSimpleIcon /> Edit</Button>
      <Button size="compact" variant="ghost-muted" onClick={() => showCredentials(true)}><KeyIcon /> Guest login</Button>
      <Button className="ml-auto" size="icon-xs" variant="ghost-muted" disabled={machine.running || busy}
        aria-label={`Remove ${machine.name}`} title="Remove machine" onClick={() => setConfirm(true)}><TrashIcon /></Button>
    </div>
    {editing && !machine.running && <form className="machine-create" onSubmit={event => {
      event.preventDefault();
      const name = machine.name;
      if (field === "rename") void run({ action: field, name, newName: value });
      else if (field === "resize") void run({ action: field, name, size: value });
      else void run({ action: "edit", name, field, value });
    }}>
      <header><strong>Edit {machine.name}</strong><Button type="button" size="icon-xs" variant="ghost-muted" aria-label="Close machine settings"
        onClick={() => setEditing(false)}><XIcon /></Button></header>
      <ChoiceSelect aria-label="Machine setting" value={field} onValueChange={selectedValue => change(selectedValue as Field)}>
        {Object.entries(machineFields).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        <option value="rename">Name</option><option value="resize">Grow disk</option>
      </ChoiceSelect>
      {field === "tpm" || field === "secureBoot" ? <ChoiceSelect value={value} aria-label="Setting value" onValueChange={selectedValue => setValue(selectedValue)}>
        <option value="on">On</option><option value="off">Off</option>
      </ChoiceSelect> : field === "iso" ? <Button type="button" size="compact" variant="outline" onClick={() => {
        void window.ryoni?.selectIso().then(path => { if (path) setValue(path); });
      }}>{value.split("/").at(-1) || "Choose an ISO"}</Button> : <input aria-label="Setting value" value={value}
        placeholder={field === "resize" || field === "ram" ? "Size, such as 64G" : undefined} onChange={event => setValue(event.target.value)} />}
      {field === "iso" && <p>Save with no image selected to eject the boot ISO.</p>}
      <Button type="submit" size="compact" disabled={busy || (!value && field !== "iso" && field !== "sshUser")}>Save setting</Button>
    </form>}
    {confirm && <Overlay open title={`Remove ${machine.name}?`} description="This deletes the virtual machine, its disk, and its snapshots."
      close={() => setConfirm(false)} footer={<>
      <Button variant="outline" onClick={() => setConfirm(false)}>Cancel</Button>
      <Button variant="destructive" disabled={machine.running || busy} onClick={() => {
        setConfirm(false);
        void run({ action: "remove", name: machine.name });
      }}>Remove machine</Button>
    </>}>{null}</Overlay>}
    {credentials && <Overlay open title={`${machine.name} guest login`} close={() => showCredentials(false)}>
      {login ? <div className="machine-login">
        {login.username && <div><strong>Username</strong><code>{login.username}</code></div>}
        <div><strong>SSH</strong><span>{login.sshReady ? "Ready" : login.sshForwarded ? "Port forwarded" : "Unavailable"}</span></div>
        {login.factoryPassword && <div><strong>Factory password</strong>{revealed ? <code>{login.factoryPassword}</code>
          : <Button size="compact" variant="outline" onClick={() => setRevealed(true)}>Reveal</Button>}</div>}
        <p>{login.hint}</p>
      </div> : <p role="status">{failed ? "Ryoport could not read this guest." : "Reading guest login…"}</p>}
    </Overlay>}
  </>;
}
