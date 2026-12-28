package hands

import (
	"context"
	"os"
	"os/exec"
	"time"
)

// Part is one thing computer use needs, and whether it works here.
type Part struct {
	ID  string `json:"id"`
	OK  bool   `json:"ok"`
	How string `json:"how,omitempty"`
	Why string `json:"why,omitempty"`
}

// Desktop names the desktop and the backend that reaches it; "" when none does.
func Desktop() (name, backend string) {
	adoptSessionEnv()
	backend = openDesk().Name()
	name = os.Getenv("XDG_CURRENT_DESKTOP")
	if name == "" {
		name = backend
	}
	return name, backend
}

// have looks a program up and names the package when it is missing.
func have(program, pkg string) string {
	if _, err := exec.LookPath(program); err != nil {
		return program + " is missing: install the " + pkg + " package"
	}
	return ""
}

// waylandHas asks the compositor for the protocols it offers.
func waylandHas(iface string) bool {
	c, err := dialWayland()
	if err != nil {
		return false
	}
	defer c.conn.Close()
	_, ok := c.global(iface)
	return ok
}

// Check says what works here. It presses nothing and opens no dialog.
func Check(ctx context.Context) []Part {
	adoptSessionEnv()
	ctx, cancel := context.WithTimeout(ctx, 1800*time.Millisecond)
	defer cancel()
	d := openDesk()
	part := func(id, how, why string) Part {
		if why != "" {
			return Part{ID: id, Why: why}
		}
		return Part{ID: id, OK: true, How: how}
	}
	_, none := d.(noDesk)
	var screen, pointer, keyboard Part
	switch {
	case onX11():
		why := ""
		if x, err := openX(); err != nil {
			why = err.Error()
		} else {
			x.Close()
		}
		screen = part("screen", "the X server", why)
		if x, err := openXTest(); err != nil {
			why = err.Error()
		} else {
			x.Close()
		}
		pointer, keyboard = part("pointer", "XTEST", why), part("keyboard", "XTEST", why)
		if keyboard.OK && have("xclip", "xclip") != "" {
			keyboard.How += "; " + have("xclip", "xclip") + " to use the clipboard"
		}
	default:
		why := have("grim", "grim")
		if why == "" && !waylandHas("zwlr_screencopy_manager_v1") {
			why = errNoDesk.Error()
		}
		screen = part("screen", "grim", why)
		why = ""
		if !waylandHas("zwlr_virtual_pointer_manager_v1") {
			why = errNoDesk.Error()
		}
		pointer = part("pointer", "the virtual pointer", why)
		why = have("wtype", "wtype")
		if !waylandHas("zwp_virtual_keyboard_manager_v1") {
			why = errNoDesk.Error()
		}
		keyboard = part("keyboard", "the virtual keyboard and wtype", why)
		if missing := have("wl-copy", "wl-clipboard"); keyboard.OK && missing != "" {
			keyboard.How += "; " + missing + " to use the clipboard"
		}
	}

	controls := part("controls", "the accessibility bus", "")
	if conn, err := a11yBus(); err != nil {
		controls = part("controls", "", err.Error())
	} else {
		conn.Close()
	}

	windows := part("windows", d.Name(), "")
	switch {
	case none:
		windows = part("windows", "", errNoDesk.Error())
	case d.Name() == "wlr":
		windows = part("windows", "", "this compositor does not say which windows are open, so Oni cannot read their controls, keep to one app or tell a password prompt")
	default:
		if _, err := d.State(ctx); err != nil {
			windows = part("windows", "", err.Error())
		}
	}

	stop := part("stop", "Esc twice and the stop button", "")
	if !keyboardReadable() {
		stop = Part{ID: "stop", How: "the stop button", Why: "Esc twice and noticing your own mouse and keys need read access to /dev/input: add yourself to the input group and sign in again"}
	}
	words := part("words", "tesseract", have("tesseract", "tesseract and an English language data"))
	return []Part{screen, pointer, keyboard, controls, windows, stop, words}
}

// keyboardReadable says one of the owner's keyboards or mice can be read.
func keyboardReadable() bool {
	for device := range ownerDevices() {
		if file, err := os.Open(device); err == nil {
			_ = file.Close()
			return true
		}
	}
	return false
}
