package hands

import (
	"context"
	"os/exec"
	"slices"
)

// pointerDevice is one virtual mouse, for as long as an action takes.
type pointerDevice interface {
	moveTo(at [2]int, layout [4]int) error
	button(code uint32, pressed bool) error
	scroll(axis uint32, notches int32) error
	roundtrip() error
	close()
}

// fingers is what the agent presses with.
type fingers interface {
	Pointer() (pointerDevice, error)
	// Hold keeps modifiers down until the returned call.
	Hold(mods []string) (func(), error)
	Chord(ctx context.Context, mods []string, key string, repeat int) error
	Text(ctx context.Context, text string) error
}

// openFingers is the Wayland virtual devices and wtype, or XTEST; tests swap it.
var openFingers = func() fingers {
	if onX11() {
		return x11Fingers{}
	}
	return wlFingers{}
}

type wlFingers struct{}

func (wlFingers) Pointer() (pointerDevice, error) {
	c, err := openWlPointer()
	if err != nil {
		return nil, err
	}
	return c, nil
}

func (wlFingers) Hold(mods []string) (func(), error) { return openModifierKeyboard(mods) }

func (wlFingers) Chord(ctx context.Context, mods []string, key string, repeat int) error {
	if slices.Contains(mods, "shift") && len(key) == 1 && key[0] >= 'a' && key[0] <= 'z' {
		clearKeymap(ctx)
		return pressShifted(ctx, mods, key, repeat)
	}
	return runWtype(ctx, chordArgs(mods, key, repeat), "")
}

func (wlFingers) Text(ctx context.Context, text string) error {
	if _, err := exec.LookPath("wtype"); err != nil {
		return errNoWtype
	}
	return runWtype(ctx, typeArgs, text)
}
