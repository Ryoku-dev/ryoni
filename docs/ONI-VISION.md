# Oni Vision

Oni Vision is Ryoni's computer use: an oni that reads the screen, points, draws, clicks and types on a
Linux desktop, and knows Ryoku's own commands when it runs on Ryoku.

| Part | Where | What it does |
|---|---|---|
| The loop | `engine/src/computer.ts` | One task at a time: model, plan, notes, steps, pause, resume |
| Safety | `engine/src/computer-safety.ts` | Decides per step: run, ask, leave to the owner, refuse |
| Settings and stores | `engine/src/vision/` | Settings, memory, notes for one app, history, instant commands |
| Hands | `vision/hands` (Go) | Reads the screen and moves the mouse, as an MCP server on stdio |
| Overlay | `vision/overlay` (Go) | Draws the pointer, the oni, its label, drawings and the status pill |
| Art | `vision/art` | One sheet per oni, painted by `desktop/draw-vision.mjs` from the jelly painter |
| UI | `desktop/src/vision/` | The Oni Vision page, its settings and the ask box |

`vision/` builds one static program, `oni-vision`, without cgo:

    oni-vision hands      MCP on stdio (engine/src/vision/hands.ts is its client)
    oni-vision overlay    NDJSON on stdin and stdout, and a socket for the hands
    oni-vision check      what works on this desktop, as JSON
    oni-vision apps       the installed apps, as JSON
    oni-vision access     asks apps to publish their controls, when the engine starts

## Modes

| Mode | What may happen |
|---|---|
| `drive` | Uses the real mouse and keyboard |
| `background` | Only what an app offers through its own controls (AT-SPI). The mouse stays the owner's |
| `guide` | Points and draws. The owner clicks |
| `dry` | Points at each step it would do. Nothing is touched |

## Desktops

| Desktop | Windows from | Mouse and keys | Pictures | Oni on screen |
|---|---|---|---|---|
| Ryoku | `ryoku wm`, and Hyprland itself for open scratchpads | Wayland virtual devices and `wtype` | `grim` | Layer shell |
| Hyprland, niri, Sway | Their own sockets | the same | the same | the same |
| Others with the wlroots protocols | The foreign toplevel list, without places | the same | the same | the same |
| X11 | EWMH | XTEST | The root window | Shaped windows |
| GNOME and KDE on Wayland | Nothing yet | Nothing yet | Nothing yet | Through Xwayland |

Buttons and fields come from AT-SPI, and `oni-vision access` asks apps to publish them before they start.
Where an app offers none, `tesseract` reads the words in the picture. **Ready** on the page runs
`oni-vision check` and says in plain words what is missing.

The owner's own hands are read from `/dev/input`, which needs the `input` group. Without it, taking the
mouse does not pause Oni, Esc twice does nothing, and Stop on the screen and the shortcut remain.

A stop ends with its task: Cancel, or the next task you start, lifts the one made with Esc twice. A stop made while no task
was at work is for every agent, and stays until you resume it.

## Who gets the screen

`agreed` in the settings lists the providers the owner said yes to. Nothing goes to any other, and before
the first yes to none. A model that runs on this computer needs no yes. The page asks; a task started from
the ask box, a chat or by voice is refused with where to say yes.

`press` is who makes the last press: `owner` (Oni leaves it to them), `ask` (after a yes) or `auto` (Oni
itself, for a plain send or save on a page without a word or sum about money). What runs by itself later,
passwords and card numbers stay the owner's at every level.

## From a shortcut

Set the keys in Settings. On Ryoku they become Ryoku shortcuts, listed in Ryoku Settings too, and they also start a closed Ryoni.
On another Hyprland or niri desktop, bind these commands yourself:

    ryoni --oni-vision         opens or closes the ask box
    ryoni --oni-vision-stop    pauses the task, also when no Ryoni window is open
    ryoni --oni-vision-live    turns Live voice on or off
    ryoni --oni-vision-talk    opens the ask box and listens; run again, it starts the task with what you said

Hold the talk key while you speak and let go to start, or press it once to speak and again to start. Bind only the press:
most compositors do not tell when a shortcut is let go, so `oni-vision held` asks the kernel which key is still down. That
needs the `input` group too; without it, press twice.

## Live voice

Live keeps the microphone open, so the owner talks while Oni works and answers, without a key. It is off until they start
it, from the ask box, the Vision page, Settings or its shortcut, and the pill shows **Mic off** for as long as it is on. Where no pill can
be drawn, the ask box stays in sight instead. "Stop listening" ends it too.

- Speech becomes text on this computer, also when Voice settings name a cloud service: an open microphone hears the whole
  room. Only the words go to the model, so it works with every model Oni Vision does.
- `desktop/src/vision/ear.ts` cuts sentences at a pause and learns the noise of the room. The owner can talk over Oni.
  Chromium takes Oni's voice out of the microphone, and a sentence made of what Oni just said is dropped.
- A room is full of loose yeses. While Oni waits to be let to send, pay or delete, only the words on the button count:
  "yes, go on". A bare "yes" does not.
- A page that is gone, or an overlay that cannot come back, turns it off.

## Hands

The tools and their answers are the ones of `ryoku agent mcp` (Ryoku, `cli/internal/agentdesktop`), so the
loop reads both the same way: `look words zoom click move point drag scroll key type ui_act annotate open
clipboard save_screenshot wait`. Oni Vision adds four of its own:

- `configure {mode, private, managers, seeOni, seeDrawings, tolerance, speed}`: sent once per task, before the first look.
- `focus {id}`: brings a window of `look` to the front.
- `apps {}` answers `[{id,name}]`, `launch {id}` starts one.

Every failed tool names its reason in `structuredContent.reason` when the loop has to know it: `busy` (the
owner is using the mouse), `stopped` (the owner pressed stop), `held` (a password card, a panel or the lock
screen is up), `needs-mouse` (background mode cannot do this), `private` (outside the chosen app), `off`.

Runtime files stay in `$XDG_RUNTIME_DIR/ryoku-agent/` on every desktop, so Ryoku's own stop key, voice and
password cards hold Oni Vision too: `stopped`, `driving`, `task.json`, `secure-*`.

## Overlay

One JSON object a line. The engine writes to stdin; the hands write to `$XDG_RUNTIME_DIR/ryoni/vision.sock`.
Places are logical pixels of the named output.

| Line in | Meaning |
|---|---|
| `{"op":"style",mascot,pointer,size,speed,trail,glow,labels,follow,idle,hidden,still,dark}` | How it looks. Any time. `hidden` leaves the pill, the drawings and the edge light. It asks the desktop itself for `still` and `dark` |
| `{"op":"cursor",output,x,y,action,label,box,esc}` | Fly there and do that: click right double move drag scroll key type ask |
| `{"op":"status",state,title,detail,say,approve,hand,answer,until}` | The pill and the oni's mood |
| `{"op":"draw",output,kind,x,y,w,h,text,n,size,points,ink,near,in,stay}` / `{"op":"erase"}` | Drawings over the screen. Labels and arrows keep off the boxes in `near` and inside the window `in`; with `stay` a mark waits until it is erased or the task ends |
| `{"op":"still","id":1}` / `{"op":"tuck","id":2}` / `{"op":"go"}` | Hold every animation, or leave the screen, while it is read. Answered with `{"ack":1}` once it is so |
| `{"op":"demo"}` | A short tour across the screen, for the settings page |

| Line out | Meaning |
|---|---|
| `{"event":"ready","backend","outputs","follow"}` | It draws. `follow` says whether the owner's pointer can be followed here |
| `{"event":"press","button","question"}` | stop, continue, yes, no, done, answer, copy or close was pressed |
