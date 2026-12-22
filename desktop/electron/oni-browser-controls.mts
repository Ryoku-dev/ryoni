// Pure words and rules for a browser row, shared by the page and the main process.
import type { OniBrowser } from "./oni-helper.mjs";

// The controls a browser row really shows, in the order the page shows them. Both the
// buttons and the sentence under them are picked from this one answer, so a notice
// cannot point at a step the owner cannot press.
const oniControls = ["Check again", "Disconnect", "Connect", "Install", "Open"];

export function oniBrowserControls(row?: OniBrowser): string[] {
  if (!row || row.reason) return [];
  // A row nobody could read is not an invitation to install: the one thing that
  // finishes it is another read, and that read is the person's own command.
  if (row.unknown === true) return ["Check again"];
  const connect = !row.registered || (!row.installed && !!row.automatic);
  const manual = row.registered && !row.connected && !row.installed && !row.automatic;
  return [
    ...(row.registered && !connect ? ["Disconnect"] : []),
    ...(connect ? ["Connect"] : []),
    ...(manual ? ["Open"] : []),
  ];
}

// The helper ends its browser lines with the terminal verb. Where the row shows the
// control that runs it, saying both is the step twice.
export const oniNoCommand = (line: string) => line
  .replace(/\s*Run `?ryoku browser remove [a-z-]+`? to take it back\./gi, "")
  .replace(/,?\s*or run `?ryoku browser remove [a-z-]+`?\./gi, ".")
  .replace(/\.\.+/g, ".");

// The controls a sentence points at. The guard test and the notice chooser both use
// this, so they read the same words the same way.
export function oniNamedControls(line: string) {
  return oniControls.filter(name => new RegExp(String.raw`\bpress ${name}\b`, "i").test(line));
}

// One sentence per state, and only what the helper really saw. It lives beside the
// controls it may name, so a row never tells the owner to press something the page
// does not show.
export function oniBrowserInstruction(row: OniBrowser) {
  if (row.reason) return row.reason;
  if (row.unknown === true)
    return `${row.name} was not read, so it may still hold the Ryoku extension. Press Check again to read it again.`;
  if (!row.registered)
    return row.automatic ? `Install the signed Ryoku extension in ${row.name}.` : "Connect this browser to the desktop.";
  // The helper sees this add-on but it cannot write to a page: the build is old.
  if (row.update && (row.state === "ready" || row.state === "awaiting-selection"))
    return `Update the Ryoku browser extension in ${row.name}, then restart it. Until then Oni cannot replace text.`;
  if (row.focus && (row.state === "ready" || row.state === "awaiting-selection")) return row.focus;
  if (row.state === "ready") return "Ready. Oni received a selection from this browser.";
  if (row.state === "helper-off") return "Helper off. Turn on Oni Helper and Show on browser selections to use it here.";
  if (row.state === "awaiting-selection") return "Waiting for a selection. Select text on a web page to check that Oni receives it.";
  if (row.state === "palette-only") return `Palette only. Open the Ryoku menu in ${row.name} and turn on Help with selections.`;
  // The same words the helper's own Connect notice uses (browser/register.py).
  if (row.pending) return `Restart ${row.name} to load Ryoku. ${row.gecko ? `Then open the Ryoku menu in ${row.name} and turn on Help with selections.` : "Confirm the extension when prompted."}`;
  if (row.installed) return `Open or restart ${row.name} to reconnect.`;
  // A system Firefox or Zen is registered with the host but has no add-on yet.
  if (row.automatic) return `${row.name} is connected to Oni but has no Ryoku extension. Press Connect to add it.`;
  if (row.signed && row.gecko)
    return "Open the signed extension to approve installation. Sends: your selected text · site name.";
  return row.gecko ? "Choose Load Temporary Add-on, then select this manifest." : "Enable Developer mode, then choose Load unpacked.";
}

// A fresh machine can have two browsers to connect and no way to tell which one the
// owner reads in, so the page says what to press instead of leaving two equal buttons.
export function oniDefaultHint(rows: OniBrowser[]): string | undefined {
  const open = rows.filter(row => oniBrowserControls(row).includes("Connect") && !row.registered);
  return open.length > 1 && !rows.some(row => row.default || row.registered)
    ? "Ryoku could not tell which browser is your default. Press Connect on the one you use most." : undefined;
}

// A connected browser that has not sent a selection yet, or is waiting for a restart,
// is the only row whose state changes without the owner pressing anything here.
// Palette-only and never-opened rows change when the owner acts, and the page reads again on focus.
export const oniNeedsPoll = (rows: OniBrowser[]) =>
  rows.some(row => row.registered && !row.reason && !row.unknown && (row.pending || row.state === "awaiting-selection"));

// A browser verb can end with the very sentence its row now shows. The page keeps the row's.
export const oniRowSaysIt = (notice: string | undefined, rows: OniBrowser[] | undefined) => {
  const line = oniNoCommand((notice ?? "").trim());
  return !!line && !!rows?.some(row => oniBrowserInstruction(row) === line);
};
