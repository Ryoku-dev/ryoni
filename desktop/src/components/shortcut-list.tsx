import { Fragment } from "react";
import "./chat/chats.css";

export type ShortcutRows = readonly (readonly [label: string, keys: string])[];

/** What every composer answers to, whichever chat is open. */
export const composerShortcuts: ShortcutRows = [["Send message", "Enter"], ["Add a line, or carry a list on", "Shift Enter"], ["Stop the reply", "Esc"],
  ["Earlier messages, in an empty composer", "↑ ↓"], ["Paste long text in place", "Ctrl Shift V"],
  ["Add a file, folder, chat or bot as context", "@"],
  ["Wrap the selected text as code or bold", "` *"], ["Stash or restore the draft", "Ctrl S"], ["This list", "Ctrl /"]];

/** The keyboard shortcut list behind Ctrl+/. */
export function ShortcutList({ rows }: { rows: ShortcutRows }) {
  return <dl className="omp-shortcuts">{rows.map(([label, keys]) => <Fragment key={label}>
    <dt>{label}</dt><dd>{keys.split(" ").map((key, index) => <Fragment key={key}>{index ? " " : ""}<kbd>{key}</kbd></Fragment>)}</dd>
  </Fragment>)}</dl>;
}
