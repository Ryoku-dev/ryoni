import { AlertDialog } from "@base-ui/react/alert-dialog";
import { useRef } from "react";
import { Button } from "../ui/button";

export function ConfirmBotRemoval({ remove }: { remove: () => void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <AlertDialog.Root>
      <AlertDialog.Trigger render={<Button size="sm" variant="ghost-destructive" />}>Delete bot</AlertDialog.Trigger>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="overlay-scrim settings-confirm-scrim" />
        <AlertDialog.Popup className="overlay-content settings-confirm-popup" initialFocus={cancel}>
          <div className="overlay-heading">
            <div>
              <AlertDialog.Title>Delete this bot?</AlertDialog.Title>
              <AlertDialog.Description>Its chats, tasks and routines are deleted for good. They do not go to Recently deleted.</AlertDialog.Description>
            </div>
          </div>
          <div className="overlay-footer">
            <AlertDialog.Close render={<Button variant="outline" ref={cancel} />}>Cancel</AlertDialog.Close>
            <Button variant="destructive" onClick={remove}>Delete bot</Button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
