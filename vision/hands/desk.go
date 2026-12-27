package hands

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"slices"
	"sync"
	"time"
)

// The desktop seam: what every compositor has to say about its screens and
// windows, so nothing above this file knows which one it runs on.

type Output struct {
	Name                string
	X, Y, Width, Height int // logical, global
	Scale               float64
	Focused, Disabled   bool
}

type Window struct {
	ID, AppID, Title, Workspace, Output string
	Pid, FocusOrder                     int
	Floating                            bool
	X, Y, Width, Height                 int
	// Extents are the edges a client draws around itself, left, right, top and bottom.
	// Where they are known, X, Y, Width and Height are the visible part without them.
	Extents     []int
	Placed      bool
	Column, Row int
	Visible     bool
	// Stack is known where the desktop says what lies over what: higher is above
	Stack int
}

// covers says whether w may lie over another window that shares its place.
// Without a stacking order floating ones are above tiles, and one used more recently may be.
func (w Window) covers(other Window) bool {
	if w.Stack > 0 && other.Stack > 0 {
		return w.Stack > other.Stack
	}
	return w.Floating || !other.Floating && w.FocusOrder < other.FocusOrder
}

type State struct {
	Outputs []Output
	Windows []Window
}

type desk interface {
	Name() string
	State(context.Context) (State, error)
	Focus(context.Context, string) error
	// Watch reports the windows now and after every change of focus, until ctx ends.
	Watch(context.Context, func(State)) error
}

var (
	errNoWatch = errors.New("this desktop does not report focus changes")
	errNoDesk  = errors.New("Oni Vision cannot use the mouse on this desktop yet.")
)

var deskSeen struct {
	sync.Mutex
	d desk
}

// openDesk is the backend that answers here; tests swap it.
var openDesk = func() desk {
	deskSeen.Lock()
	defer deskSeen.Unlock()
	if deskSeen.d == nil {
		ctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
		defer cancel()
		d := detectDesk(ctx)
		if _, none := d.(noDesk); none {
			return d // ask again next time: a compositor can start late
		}
		deskSeen.d = d
	}
	return deskSeen.d
}

// detectDesk takes the first backend with both its handle and a working answer.
// GNOME and KDE on Wayland offer neither a virtual pointer nor a window list to
// a plain client; they will come through portals as a backend of their own.
func detectDesk(ctx context.Context) desk {
	wayland := os.Getenv("WAYLAND_DISPLAY") != ""
	var tries []desk
	if _, err := exec.LookPath("ryoku"); err == nil {
		tries = append(tries, ryokuDesk{})
	}
	if os.Getenv("HYPRLAND_INSTANCE_SIGNATURE") != "" {
		tries = append(tries, hyprDesk{})
	}
	if os.Getenv("NIRI_SOCKET") != "" {
		tries = append(tries, niriDesk{})
	}
	if os.Getenv("SWAYSOCK") != "" {
		tries = append(tries, swayDesk{})
	}
	if !wayland && os.Getenv("DISPLAY") != "" {
		tries = append(tries, x11Desk{})
	}
	if wayland {
		tries = append(tries, wlrDesk{})
	}
	for _, d := range tries {
		if state, err := d.State(ctx); err == nil && len(state.Outputs) > 0 {
			return d
		}
	}
	return noDesk{}
}

type noDesk struct{}

func (noDesk) Name() string                             { return "" }
func (noDesk) State(context.Context) (State, error)     { return State{}, errNoDesk }
func (noDesk) Focus(context.Context, string) error      { return errNoDesk }
func (noDesk) Watch(context.Context, func(State)) error { return errNoWatch }

// pollGap is how often a desktop behind a socket is asked who has the focus,
// as often as typing checks for the owner's stop.
const pollGap = 40 * time.Millisecond

// pollWatch is Watch for desktops whose state is cheap to ask for.
func pollWatch(ctx context.Context, d desk, report func(State)) error {
	var last []byte
	for {
		state, err := d.State(ctx)
		if err != nil {
			return err
		}
		ids := []string{}
		for _, w := range state.Windows {
			if w.FocusOrder == 0 {
				ids = append(ids, w.ID)
			}
		}
		slices.Sort(ids)
		if now, _ := json.Marshal(ids); !bytes.Equal(now, last) {
			last = now
			report(state)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(pollGap):
		}
	}
}
