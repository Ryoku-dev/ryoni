# Oni Vision

Oni Vision is Ryoni's computer use: an oni that reads the screen, points, draws, clicks and types on any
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
| `{"op":"style",mascot,pointer,size,speed,trail,glow,labels,follow,idle,still,dark}` | How it looks. Any time. It asks the desktop itself for `still` and `dark` |
| `{"op":"cursor",output,x,y,action,label,box,esc}` | Fly there and do that: click right double move drag scroll key type ask |
| `{"op":"status",state,title,detail,say,approve,hand,answer,until}` | The pill and the oni's mood |
| `{"op":"draw",output,kind,x,y,w,h,text,n,size,points,ink}` / `{"op":"erase"}` | Drawings over the screen |
| `{"op":"still","id":1}` / `{"op":"tuck","id":2}` / `{"op":"go"}` | Hold every animation, or leave the screen, while it is read. Answered with `{"ack":1}` once it is so |
| `{"op":"demo"}` | A short tour across the screen, for the settings page |

| Line out | Meaning |
|---|---|
| `{"event":"ready","backend","outputs","follow"}` | It draws. `follow` says whether the owner's pointer can be followed here |
| `{"event":"press","button","question"}` | stop, continue, yes, no, done, answer, copy or close was pressed |
