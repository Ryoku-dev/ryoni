import * as AlertDialog from "radix-ui/alert-dialog";
import { useCallback, useEffect, useRef, useState } from "react";
import { displayOmpTitle, type DeletedChat } from "../chat/chat-api";
import type { EngineCall } from "../engine-api";
import { chatTrashDays } from "../chat/thread-state";
import { Button } from "../ui/button";
import { Overlay } from "../ui/overlay";

const day = 86_400_000;
const name = (row: DeletedChat) => displayOmpTitle(row.title, row.draftPreview);

function remaining(deletedAt: number) {
  const left = Math.max(0, chatTrashDays - Math.floor((Date.now() - deletedAt) / day));
  return `${left} ${left === 1 ? "day" : "days"} left`;
}

export function RecentlyDeleted({ call, hiddenProjects }: { call: EngineCall; hiddenProjects?: string[] }) {
  const [rows, setRows] = useState<DeletedChat[]>();
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [confirm, setConfirm] = useState<DeletedChat>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const status = useRef<HTMLDivElement>(null);
  const restoreButtons = useRef(new Map<string, HTMLButtonElement>());
  const purgeButtons = useRef(new Map<string, HTMLButtonElement>());
  const afterPurge = useRef<() => void>(undefined);
  const read = useCallback(async () => {
    try {
      const reply = await call({ op: "omp-chat-trash" });
      if (!reply?.ompTrash) throw new Error();
      setRows(reply.ompTrash);
      setPicked(current => current.filter(id => reply.ompTrash!.some(row => row.id === id)));
    } catch { setError("Could not read Recently deleted."); }
  }, [call]);
  useEffect(() => { void read(); }, [read]);

  async function restore(ids: string[]) {
    setBusy(true);
    setError("");
    setNotice("");
    const restored: DeletedChat[] = [];
    let failure = "";
    for (let offset = 0; offset < ids.length; offset += 60) {
      try {
        const reply = await call({ op: "omp-chat-restore", chatIds: ids.slice(offset, offset + 60) });
        if (!reply) throw new Error();
        restored.push(...reply.ompRestored ?? []);
        failure ||= reply.ompRestoreFailures?.[0]?.reason ?? "";
      } catch { failure ||= "Could not restore every selected chat."; }
    }
    await read();
    if (restored.length) {
      const hidden = restored.filter(row => hiddenProjects?.includes(row.cwd)).length;
      const where = hidden ? hidden === 1 ? " One chat is in a hidden project." : ` ${hidden} chats are in hidden projects.` : "";
      setNotice(`Restored ${restored.length} ${restored.length === 1 ? "chat" : "chats"}.${where}`);
    }
    if (restored.length !== ids.length) setError(failure || "Could not restore the selected chats.");
    setBusy(false);
    requestAnimationFrame(() => (restoreButtons.current.values().next().value ?? status.current)?.focus());
  }

  async function showFiles(id: string) {
    const reply = await call({ op: "omp-chat-show-trash", chatId: id });
    setError(reply?.ompTrashError ?? (reply ? "" : "Could not open the trash folder."));
  }

  async function remove(row: DeletedChat) {
    const { id } = row;
    setBusy(true);
    setError("");
    try {
      const reply = await call({ op: "omp-chat-purge", chatId: id });
      if (!reply || reply.ompTrashError) throw new Error(reply?.ompTrashError || "Could not permanently remove this chat.");
      await read();
      const index = rows?.findIndex(item => item.id === id) ?? -1;
      const next = rows?.[index + 1]?.id ?? rows?.[index - 1]?.id;
      afterPurge.current = () => ((next && restoreButtons.current.get(next)) || status.current)?.focus();
      setNotice(`${row.own ? "Deleted" : "Removed"} “${name(row)}” for good.`);
      setConfirm(undefined);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not permanently remove this chat."); }
    finally { setBusy(false); }
  }

  function close() {
    if (busy) return;
    setError("");
    if (confirm) return;
    setOpen(false);
    setPicked([]);
    setNotice("");
  }

  return <>
    <div className="field settings-row" data-setting="recently-deleted">
      <span>Recently deleted<small>Ryoni keeps a deleted chat for {chatTrashDays} days.</small></span>
      <Button size="sm" variant="outline" onClick={() => { setError(""); void read(); setOpen(true); }}>{rows?.length ? `${rows.length} ${rows.length === 1 ? "chat" : "chats"}` : "Open"}</Button>
    </div>
    {open && <Overlay open aboveSettings close={close} title="Recently deleted" description="Restore returns chats to your list."
      footer={rows && rows.length > 1 ? <>
        <Button size="sm" variant="outline" disabled={busy || !picked.length} onClick={() => void restore(picked)}>Restore selected</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void restore(rows.map(row => row.id))}>Restore all</Button>
      </> : undefined}>
      {!confirm && error && <p role="alert">{error}</p>}
      <div className="omp-trash-status" ref={status} role="status" tabIndex={-1}>{busy && !confirm ? "Restoring…" : notice}</div>
        {rows?.length ? <ul className="omp-trash">{rows.map(row => <li key={row.id}>
          <label className="omp-trash-label">
            {rows.length > 1 && <input type="checkbox" disabled={busy} checked={picked.includes(row.id)} aria-label={`Select ${name(row)}`}
              onChange={event => setPicked(current => event.target.checked ? [...current, row.id] : current.filter(id => id !== row.id))} />}
            <span><strong>{name(row)}</strong><small>{row.cwd.split("/").filter(Boolean).at(-1)}{row.cwd && " · "}
              {row.attention ? <span className="omp-trash-attention">Needs attention</span> : remaining(row.deletedAt)}</small></span>
          </label>
          <span className="row-actions">
            {row.attention && <Button size="compact" variant="ghost-muted" disabled={busy} onClick={() => void showFiles(row.id)}>Show files</Button>}
            {(!row.attention || row.canPurge) && <Button size="compact" variant="ghost-muted" disabled={busy}
              ref={button => { if (button) purgeButtons.current.set(row.id, button); else purgeButtons.current.delete(row.id); }}
              onClick={() => { setError(""); afterPurge.current = () => purgeButtons.current.get(row.id)?.focus(); setConfirm(row); }}>
              {row.own ? "Delete now" : "Remove"}
            </Button>}
            {/* One solid action per screen: a longer list keeps its solid Restore for the footer's choice. */}
            <Button size="compact" variant={rows.length > 1 ? "outline" : "default"} disabled={busy} onClick={() => void restore([row.id])}
              ref={button => { if (button) restoreButtons.current.set(row.id, button); else restoreButtons.current.delete(row.id); }}>Restore</Button>
          </span>
          {row.attention && <small className="omp-trash-reason">{row.attentionReason ?? "An earlier change did not finish. Check this chat’s files."}</small>}
        </li>)}</ul> : !error && <p>{rows ? `Nothing was deleted in the last ${chatTrashDays} days.` : "Reading Recently deleted…"}</p>}
      {confirm && <AlertDialog.Root open onOpenChange={value => { if (!value && !busy) { setError(""); setConfirm(undefined); } }}>
        <AlertDialog.Portal>
          <AlertDialog.Overlay className="overlay-scrim trash-confirm-scrim" />
          <AlertDialog.Content className="overlay-content trash-confirm-popup" data-app-modal=""
            onEscapeKeyDown={event => { if (busy) event.preventDefault(); }}
            onCloseAutoFocus={event => { event.preventDefault(); afterPurge.current?.(); }}>
            <div className="overlay-heading"><div>
              <AlertDialog.Title>{confirm.own ? "Delete" : "Remove"} “{name(confirm)}” for good?</AlertDialog.Title>
              <AlertDialog.Description>{confirm.own ? "This cannot be undone." : "The original file stays. You can’t undo removing this chat from Ryoni."}</AlertDialog.Description>
            </div></div>
            {error && <div className="overlay-body"><p role="alert">{error}</p></div>}
            <div className="overlay-footer">
              <AlertDialog.Cancel asChild><Button size="sm" variant="ghost-muted" disabled={busy}>Cancel</Button></AlertDialog.Cancel>
              <Button size="sm" variant="destructive" disabled={busy} onClick={() => void remove(confirm)}>
                {confirm.own ? busy ? "Deleting…" : "Delete now" : busy ? "Removing…" : "Remove"}
              </Button>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>}
    </Overlay>}
  </>;
}
