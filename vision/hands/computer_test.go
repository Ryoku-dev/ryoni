package hands

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"io"
	"net"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/godbus/dbus/v5"
)

func TestDialogOrigin(t *testing.T) {
	dialog, frame := a11yNode{path: "/dialog"}, a11yNode{path: "/frame"}
	screen := func(node a11yNode) []int {
		if node.path == dialog.path {
			return []int{510, 307, 460, 246}
		}
		return []int{100, 30, 1280, 800}
	}
	if x, y := dialogOrigin([]int{0, 0, 460, 246}, screen, dialog, frame); x != 410 || y != 277 {
		t.Errorf("a dialog measured from itself starts at %d,%d", x, y)
	}
	if x, y := dialogOrigin([]int{410, 277, 460, 246}, screen, dialog, frame); x != 0 || y != 0 {
		t.Errorf("one measured from the window moved by %d,%d", x, y)
	}
	if x, y := dialogOrigin([]int{0, 0, 460, 246}, func(a11yNode) []int { return nil }, dialog, frame); x != 0 || y != 0 {
		t.Errorf("one that does not say moved by %d,%d", x, y)
	}
}

func TestParseCombo(t *testing.T) {
	cases := map[string][2]string{
		"ctrl+s":       {"ctrl", "s"},
		"CTRL+SHIFT+T": {"ctrl shift", "t"},
		"enter":        {"", "Return"},
		"alt+f4":       {"alt", "F4"},
		"ctrl++":       {"ctrl", "plus"},
		"Page_Down":    {"", "Page_Down"},
		"control+a":    {"ctrl", "a"},
	}
	for combo, want := range cases {
		mods, key, err := parseCombo(combo)
		if err != nil {
			t.Errorf("parseCombo(%q): %v", combo, err)
			continue
		}
		if strings.Join(mods, " ") != want[0] || key != want[1] {
			t.Errorf("parseCombo(%q) = %v %q, want %v", combo, mods, key, want)
		}
	}
	for _, refused := range []string{"super+l", "ctrl+alt+delete", "ctrl+alt+f2", "ctrl+", "shift", "0xff0d", "U000d", "KP_Space", "ctrl+0xff0d", "enter\u0085", "\u0085enter", "ctrl+\u0085enter", "enter\u200b", "enter\n"} {
		if _, _, err := parseCombo(refused); err == nil {
			t.Errorf("parseCombo(%q) should be refused", refused)
		}
	}
}

func TestCaptureMapping(t *testing.T) {
	shot := capture{Width: 1920, Height: 1200, ImageWidth: 1568, ImageHeight: 980, Scale: 1568.0 / 1920}
	if x, y := shot.logical(784, 490); x != 960 || y != 600 {
		t.Errorf("centre maps to %d,%d", x, y)
	}
	if x, y := shot.logical(5000, -3); x != 1919 || y != 0 {
		t.Errorf("out of range maps to %d,%d", x, y)
	}
}

func TestWaylandString(t *testing.T) {
	// The length counts the NUL, and the body pads to four bytes.
	body := []byte{8, 0, 0, 0, 'w', 'l', '_', 's', 'e', 'a', 't', 0, 9, 0, 0, 0}
	got, rest := wlString(body)
	if got != "wl_seat" || len(rest) != 4 {
		t.Errorf("wlString = %q, rest %d", got, len(rest))
	}
}

// GTK 4 on Wayland reports every screen position as 0,0; window-relative
// extents plus the compositor's window origin are what land on the button.
func TestBoxMapperUsesWindowOrigin(t *testing.T) {
	window := Window{X: 490, Y: 264, Width: 280, Height: 260, Output: "eDP-1", Placed: true}
	shot := capture{Output: "eDP-1", X: 0, Y: 0, Scale: 0.5, ImageWidth: 960, ImageHeight: 600}
	if got := boxMapper(window, shot, true)([]int{132, 190, 120, 46}); !slices.Equal(got, []int{311, 227, 60, 23}) {
		t.Errorf("OK button box = %v", got)
	}
	// 400 wide and 60 down from the top, of which 280 and 30 show
	if got := boxMapper(window, shot, true)([]int{0, 230, 400, 60}); !slices.Equal(got, []int{245, 247, 140, 15}) {
		t.Errorf("a button half out of its window got box %v", got)
	}
	tiled := window
	tiled.Placed = false
	if got := boxMapper(tiled, shot, true)([]int{132, 190, 120, 46}); got != nil {
		t.Errorf("a window with no known place got box %v", got)
	}
}

// The glide eases in and out and lands exactly on the target; a tiny move
// is one step.
func TestGlidePathEases(t *testing.T) {
	path := glidePath([2]int{0, 0}, [2]int{1200, -600})
	if len(path) != glideSteps || path[len(path)-1] != [2]int{1200, -600} {
		t.Fatalf("path %v", path)
	}
	first, middle := path[0][0], path[glideSteps/2][0]-path[glideSteps/2-1][0]
	if first >= middle {
		t.Errorf("no ease in: first step %d, middle step %d", first, middle)
	}
	for i := 1; i < len(path); i++ {
		if path[i][0] < path[i-1][0] || path[i][1] > path[i-1][1] {
			t.Errorf("went back at %d: %v", i, path)
		}
	}
	if got := glidePath([2]int{5, 5}, [2]int{6, 7}); len(got) != 1 {
		t.Errorf("a short move glides: %v", got)
	}
}

// An accessibility action shows the agent cursor on the control's middle,
// in output pixels, named after it; key and type show where it was last.
func TestCursorAnnouncements(t *testing.T) {
	dir := allowedBox(t)
	body, _ := json.Marshal(capture{Output: "DP-1", Width: 1920, Height: 1080, ImageWidth: 3840, ImageHeight: 2160, Scale: 2})
	if err := os.WriteFile(filepath.Join(dir, "screen.json"), body, 0o600); err != nil {
		t.Fatal(err)
	}
	var seen []cursorEvent
	announce := announceCursor
	t.Cleanup(func() { announceCursor = announce })
	announceCursor = func(e cursorEvent) { seen = append(seen, e) }

	showRef("click", "e4", uiRef{Name: "Post", Box: []int{1600, 860, 48, 40}})
	showRef("set", "e5", uiRef{Box: []int{0, 0, 10, 10}})
	showRef("action", "e6", uiRef{Name: "Menu", Box: []int{0, 0, 10, 10}})
	showAtCursor("type", clip("a long sentence typed into the field by the agent", 30))
	showAtCursor("key", "ctrl+s")
	want := []cursorEvent{
		{Output: "DP-1", X: 812, Y: 440, Action: "click", Label: "Post", Box: []int{800, 430, 24, 20}},
		{Output: "DP-1", X: 2, Y: 2, Action: "type", Label: "e5", Box: []int{0, 0, 5, 5}},
		{Output: "DP-1", X: 2, Y: 2, Action: "type", Label: "a long sentence typed into th…", Box: []int{0, 0, 5, 5}},
		{Output: "DP-1", X: 2, Y: 2, Action: "key", Label: "ctrl+s"},
	}
	if !reflect.DeepEqual(seen, want) {
		t.Errorf("announced %+v\nwant %+v", seen, want)
	}
	if raw, _ := json.Marshal(want[0]); string(raw) != `{"output":"DP-1","x":812,"y":440,"action":"click","label":"Post","box":[800,430,24,20]}` {
		t.Errorf("cursor JSON %s", raw)
	}
	// a stopped agent shows nothing
	seen = nil
	if err := ownerStop(); err != nil {
		t.Fatal(err)
	}
	showAtCursor("key", "enter")
	if len(seen) != 0 {
		t.Errorf("announced while stopped: %+v", seen)
	}
}

// open, clipboard and save_screenshot are listed, gated, and open refuses
// schemes that would start an arbitrary handler.
func TestShareTools(t *testing.T) {
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	t.Setenv("XDG_RUNTIME_DIR", t.TempDir())
	ownerInputAt.Store(0)
	names := []string{}
	for _, tool := range mcpTools() {
		names = append(names, tool.Name)
	}
	for _, want := range []string{"open", "clipboard", "save_screenshot", "annotate"} {
		if !slices.Contains(names, want) {
			t.Errorf("tools lack %s", want)
		}
	}
	if _, err := openTarget("https://ryoku.dev"); err != errComputerOff {
		t.Errorf("open with computer use off = %v", err)
	}
	configured(t, config{})
	var opened []string
	var copied []string
	open, cp := xdgOpen, wlCopy
	t.Cleanup(func() { xdgOpen, wlCopy = open, cp })
	xdgOpen = func(target string) error { opened = append(opened, target); return nil }
	wlCopy = func(mime string, data io.Reader) error {
		body, _ := io.ReadAll(data)
		copied = append(copied, mime+" "+string(body[:min(len(body), 4)]))
		return nil
	}
	file := filepath.Join(t.TempDir(), "notes.txt")
	_ = os.WriteFile(file, []byte("hi"), 0o600)
	for _, ok := range []string{"https://ryoku.dev/x?y=1", "http://localhost:8080", "mailto:someone@example.com", file, "file://" + file} {
		if _, err := openTarget(ok); err != nil {
			t.Errorf("open %q: %v", ok, err)
		}
	}
	// opening a launcher or a program runs it
	launcher, program := filepath.Join(t.TempDir(), "x.desktop"), filepath.Join(t.TempDir(), "run.sh")
	_ = os.WriteFile(launcher, []byte("[Desktop Entry]"), 0o600)
	_ = os.WriteFile(program, []byte("#!/bin/sh"), 0o700)
	for _, bad := range []string{"javascript:alert(1)", "steam://run/1", "ftp://host/x", "notes.txt", "-h", "/no/such/file", "https://", launcher, "file://" + program} {
		if _, err := openTarget(bad); err == nil {
			t.Errorf("open %q must be refused", bad)
		}
	}
	if len(opened) != 5 {
		t.Errorf("opened %q", opened)
	}
	png := filepath.Join(t.TempDir(), "a.png")
	_ = os.WriteFile(png, append([]byte("\x89PNG\r\n\x1a\n"), 0), 0o600)
	if _, err := setClipboard("hello", ""); err != nil {
		t.Error(err)
	}
	if _, err := setClipboard("", png); err != nil {
		t.Error(err)
	}
	if _, err := setClipboard("", file); err == nil {
		t.Error("a text file copied as an image")
	}
	if _, err := setClipboard("a", png); err == nil {
		t.Error("text and image at once")
	}
	if !slices.Equal(copied, []string{"text/plain;charset=utf-8 hell", "image/png \x89PNG"}) {
		t.Errorf("copied %q", copied)
	}
}

// wtype uploads a keymap and sends the first key at once, and Umbriel 1.1.0
// dropped about half of those keys. Every wtype call settles first.
func TestWtypeSettlesBeforeTheFirstKey(t *testing.T) {
	for _, args := range [][]string{chordArgs([]string{"ctrl"}, "a", 2), typeArgs} {
		if len(args) < 2 || args[0] != "-s" || args[1] != keymapSettleMs {
			t.Errorf("wtype %q does not wait for its keymap first", args)
		}
	}
	if got := chordArgs([]string{"ctrl", "shift"}, "t", 1); !slices.Equal(got, []string{"-s", keymapSettleMs, "-M", "ctrl", "-M", "shift", "-k", "t", "-m", "shift", "-m", "ctrl"}) {
		t.Errorf("chord = %q", got)
	}
}

// A freehand stroke in a drawing app needs up to 40 points; past that the
// drag is refused before the pointer moves.
func TestDragTakesAFreehandStroke(t *testing.T) {
	for _, tool := range mcpTools() {
		if tool.Name != "drag" {
			continue
		}
		path := tool.InputSchema["properties"].(map[string]any)["path"].(map[string]any)
		if path["maxItems"] != 40 {
			t.Fatalf("drag advertises %v points", path["maxItems"])
		}
		long := make([]any, 41)
		for i := range long {
			long[i] = []any{float64(i), float64(i)}
		}
		if _, err := tool.run(context.Background(), map[string]any{"path": long}); err == nil || !strings.Contains(err.Error(), "2 to 40") {
			t.Fatalf("41 points: %v", err)
		}
		return
	}
	t.Fatal("no drag tool")
}

// Esc twice stops an agent at work; with none at work it is the owner's own.
func TestEscTwiceStopsAnAgentAtWork(t *testing.T) {
	t.Setenv("XDG_RUNTIME_DIR", t.TempDir())
	event := func(kind, code uint16, value uint32) []byte {
		b := make([]byte, 24)
		binary.NativeEndian.PutUint16(b[16:], kind)
		binary.NativeEndian.PutUint16(b[18:], code)
		binary.NativeEndian.PutUint32(b[20:], value)
		return b
	}
	tap := func(code uint16) []byte {
		return slices.Concat(event(4, 4, 1), event(1, code, 1), event(0, 0, 0), event(1, code, 0), event(0, 0, 0))
	}
	stops := 0
	old := onEscTwice
	t.Cleanup(func() { onEscTwice = old; ownerInputAt.Store(0) })
	onEscTwice = func() { stops++ }
	run := func(keys ...uint16) int {
		stops = 0
		var stream []byte
		for _, k := range keys {
			stream = append(stream, tap(k)...)
		}
		readOwnerInput(io.NopCloser(bytes.NewReader(stream)))
		return stops
	}
	if n := run(1, 1); n != 0 {
		t.Errorf("stopped %d times with no agent at work", n)
	}
	dir, err := agentRuntime()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "driving"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		keys []uint16
		want int
	}{{[]uint16{1, 1}, 1}, {[]uint16{1}, 0}, {[]uint16{1, 30, 1}, 0}, {[]uint16{1, 1, 1}, 1}} {
		if n := run(c.keys...); n != c.want {
			t.Errorf("keys %v stopped %d times, want %d", c.keys, n, c.want)
		}
	}
	var s stopKeys
	at := time.Now()
	if s.press(1, at) || s.press(1, at.Add(time.Second)) {
		t.Error("two slow presses stopped the agent")
	}
	// a held key repeats with value 2 and is one press
	stops = 0
	readOwnerInput(io.NopCloser(bytes.NewReader(slices.Concat(event(1, 1, 1), event(1, 1, 2), event(1, 1, 2)))))
	if stops != 0 {
		t.Error("a held Esc stopped the agent")
	}
}

// A bus that takes the socket and never answers must end in a plain message, not in a look that
// waits for it for ever.
func TestABusThatStaysSilentIsGivenUpOn(t *testing.T) {
	path := filepath.Join(t.TempDir(), "silent")
	l, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	opened := make(chan net.Conn, 4)
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			opened <- c // nothing is said back, which is the whole of the desktop here
		}
	}()
	t.Cleanup(func() {
		_ = l.Close()
		for {
			select {
			case c := <-opened:
				_ = c.Close()
			default:
				return
			}
		}
	})
	t.Setenv("DBUS_SESSION_BUS_ADDRESS", "unix:path="+path)
	type openedBus struct {
		conn *dbus.Conn
		err  error
	}
	bus, on := make(chan openedBus, 1), make(chan openedBus, 1)
	go func() { c, err := a11yBus(); bus <- openedBus{c, err} }()
	go func() { on <- openedBus{err: enableAccessibility()} }()
	since := time.Now()
	for _, ch := range []chan openedBus{bus, on} {
		select {
		case got := <-ch:
			if got.conn != nil {
				t.Error("a bus that says nothing was still handed over")
			}
			if got.err == nil || !strings.Contains(got.err.Error(), "did not answer in 3s") {
				t.Errorf("a bus that says nothing answered %v", got.err)
			}
		case <-time.After(10 * time.Second):
			t.Fatal("a bus that says nothing was waited on for over 10 s")
		}
	}
	if spent := time.Since(since); spent < 2*time.Second || spent > 8*time.Second {
		t.Errorf("3 s of patience took %v", spent)
	}
}
