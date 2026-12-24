// Adapted from T3 Code's AppRouteModal, MIT. See licenses/t3code-MIT.txt.
import { Dialog } from "@base-ui/react/dialog";
import { XIcon as X } from "@phosphor-icons/react";
import { useRef, useState, type KeyboardEventHandler, type ReactNode } from "react";
import { Tooltip } from "./tooltip";
import { Button } from "./button";

export function WorkspaceModal({ label, close, children, onKeyDown, beforeClose }: {
  label: string; close: () => void; beforeClose?: () => boolean; children: ReactNode; onKeyDown: KeyboardEventHandler<HTMLDivElement>;
}) {
  const [open, setOpen] = useState(true);
  const backdropPress = useRef(false);
  const popup = useRef<HTMLDivElement>(null);
  const [opener] = useState(() => document.activeElement instanceof HTMLElement ? document.activeElement : null);

  return (
    <Dialog.Root open={open} disablePointerDismissal onOpenChange={(next, details) => {
      if (next) return;
      // A dialog on top already used this key press.
      if (details.reason === "escape-key" && (details.event.repeat || details.event.defaultPrevented)) return details.cancel();
      if (beforeClose && !beforeClose()) return details.cancel();
      setOpen(false);
    }} onOpenChangeComplete={next => { if (!next) close(); }}>
      <Dialog.Portal>
        <Dialog.Backdrop className="settings-modal-backdrop" />
        <Dialog.Viewport className="settings-modal-viewport"
          onPointerDown={event => { backdropPress.current = event.target === event.currentTarget; }}
          onPointerUp={event => { if (event.target !== event.currentTarget) backdropPress.current = false; }}
          onClick={event => {
            if (backdropPress.current && event.target === event.currentTarget && (!beforeClose || beforeClose())) setOpen(false);
            backdropPress.current = false;
          }}>
          <Dialog.Popup ref={popup} initialFocus={popup}
            finalFocus={type => type === "keyboard" && opener?.isConnected ? opener : false}
            aria-label={label} data-app-modal="" className="settings-modal-popup" onKeyDown={onKeyDown}>
            {children}
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function WorkspaceModalClose() {
  return <Tooltip label="Close settings" shortcut="Esc" target={<Dialog.Close aria-label="Close settings"
    render={<Button variant="ghost-muted" size="icon-sm" />}><X /></Dialog.Close>} />;
}
