package hands

import (
	"context"
	"errors"
	"fmt"
	"image"
	"io"
	"log"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/jezek/xgb"
	"github.com/jezek/xgb/randr"
	"github.com/jezek/xgb/xproto"
	"github.com/jezek/xgb/xtest"
	"golang.org/x/image/draw"
)

// X11: EWMH for windows, RandR for outputs, the root window for pictures and
// XTEST for input.

type x11 struct {
	*xgb.Conn
	root   xproto.Window
	screen *xproto.ScreenInfo
}

// xgb logs each missing authority file to stderr; the error it returns is enough.
func init() { xgb.Logger = log.New(io.Discard, "", 0) }

func openX() (x11, error) {
	conn, err := xgb.NewConn()
	if err != nil {
		return x11{}, fmt.Errorf("the X server is not reachable: %w", err)
	}
	screen := xproto.Setup(conn).DefaultScreen(conn)
	return x11{conn, screen.Root, screen}, nil
}

func (x x11) atom(name string) xproto.Atom {
	reply, err := xproto.InternAtom(x.Conn, false, uint16(len(name)), name).Reply()
	if err != nil {
		return 0
	}
	return reply.Atom
}

func (x x11) property(window xproto.Window, name string) []byte {
	reply, err := xproto.GetProperty(x.Conn, false, window, x.atom(name), xproto.GetPropertyTypeAny, 0, 1<<16).Reply()
	if err != nil {
		return nil
	}
	return reply.Value
}

func (x x11) cardinals(window xproto.Window, name string) []uint32 {
	body := x.property(window, name)
	out := make([]uint32, 0, len(body)/4)
	for i := 0; i+4 <= len(body); i += 4 {
		out = append(out, xgb.Get32(body[i:]))
	}
	return out
}

func (x x11) outputs() []Output {
	var out []Output
	if randr.Init(x.Conn) == nil {
		if res, err := randr.GetScreenResourcesCurrent(x.Conn, x.root).Reply(); err == nil {
			primary, _ := randr.GetOutputPrimary(x.Conn, x.root).Reply()
			for _, id := range res.Outputs {
				info, err := randr.GetOutputInfo(x.Conn, id, res.ConfigTimestamp).Reply()
				if err != nil || info.Crtc == 0 {
					continue
				}
				crtc, err := randr.GetCrtcInfo(x.Conn, info.Crtc, res.ConfigTimestamp).Reply()
				if err != nil || crtc.Width == 0 {
					continue
				}
				// Xvfb and panned screens report a mode larger than what is there
				w := min(int(crtc.Width), int(x.screen.WidthInPixels)-int(crtc.X))
				h := min(int(crtc.Height), int(x.screen.HeightInPixels)-int(crtc.Y))
				out = append(out, Output{Name: string(info.Name), X: int(crtc.X), Y: int(crtc.Y), Width: w, Height: h,
					Scale: 1, Focused: primary != nil && primary.Output == id})
			}
		}
	}
	if len(out) == 0 {
		out = []Output{{Name: "screen", Width: int(x.screen.WidthInPixels), Height: int(x.screen.HeightInPixels), Scale: 1, Focused: true}}
	}
	return out
}

type x11Desk struct{}

func (x11Desk) Name() string { return "x11" }

// visibleWindow cuts the edges a GTK client draws around itself out of its X window,
// as a Wayland compositor hands out the frame already, and keeps them for the boxes.
func visibleWindow(w Window, ext []uint32) Window {
	if len(ext) != 4 {
		return w
	}
	left, right, top, bottom := int(ext[0]), int(ext[1]), int(ext[2]), int(ext[3])
	if w.Width-left-right <= 0 || w.Height-top-bottom <= 0 {
		return w // bigger than the window: not edges it drew around itself
	}
	w.Extents = []int{left, right, top, bottom}
	w.X, w.Y = w.X+left, w.Y+top
	w.Width, w.Height = w.Width-left-right, w.Height-top-bottom
	return w
}

func (x11Desk) State(context.Context) (State, error) {
	x, err := openX()
	if err != nil {
		return State{}, err
	}
	defer x.Close()
	state := State{Outputs: x.outputs()}
	stacked := x.cardinals(x.root, "_NET_CLIENT_LIST_STACKING")
	ordered := len(stacked) > 0
	if !ordered {
		stacked = x.cardinals(x.root, "_NET_CLIENT_LIST")
	}
	active := x.cardinals(x.root, "_NET_ACTIVE_WINDOW")
	desktop := x.cardinals(x.root, "_NET_CURRENT_DESKTOP")
	hidden := x.atom("_NET_WM_STATE_HIDDEN")
	order := 1
	// topmost first, the nearest thing X has to a focus history
	for i, id := range slices.Backward(stacked) {
		window := xproto.Window(id)
		geometry, err := xproto.GetGeometry(x.Conn, xproto.Drawable(window)).Reply()
		if err != nil {
			continue
		}
		at, err := xproto.TranslateCoordinates(x.Conn, window, x.root, 0, 0).Reply()
		if err != nil {
			continue
		}
		w := Window{ID: strconv.FormatUint(uint64(id), 10), X: int(at.DstX), Y: int(at.DstY),
			Width: int(geometry.Width), Height: int(geometry.Height), Placed: true, Floating: true, Visible: true}
		if ordered {
			w.Stack = i + 1
		}
		w = visibleWindow(w, x.cardinals(window, "_GTK_FRAME_EXTENTS"))
		if class := strings.Split(string(x.property(window, "WM_CLASS")), "\x00"); len(class) > 1 {
			w.AppID = class[1]
		}
		if w.Title = string(x.property(window, "_NET_WM_NAME")); w.Title == "" {
			w.Title = string(x.property(window, "WM_NAME"))
		}
		if pid := x.cardinals(window, "_NET_WM_PID"); len(pid) > 0 {
			w.Pid = int(pid[0])
		}
		if on := x.cardinals(window, "_NET_WM_DESKTOP"); len(on) > 0 && len(desktop) > 0 && on[0] != desktop[0] && on[0] != 0xffffffff {
			w.Visible = false
		}
		if slices.Contains(x.cardinals(window, "_NET_WM_STATE"), uint32(hidden)) {
			w.Visible = false
		}
		for _, o := range state.Outputs {
			if image.Pt(w.X+w.Width/2, w.Y+w.Height/2).In(image.Rect(o.X, o.Y, o.X+o.Width, o.Y+o.Height)) {
				w.Output = o.Name
				break
			}
		}
		if len(active) > 0 && active[0] == id {
			w.FocusOrder = 0
		} else {
			w.FocusOrder = order
			order++
		}
		state.Windows = append(state.Windows, w)
	}
	return state, nil
}

func (x11Desk) Focus(_ context.Context, id string) error {
	n, err := strconv.ParseUint(id, 10, 32)
	if err != nil {
		return fmt.Errorf("no window with ID %q", id)
	}
	x, err := openX()
	if err != nil {
		return err
	}
	defer x.Close()
	// source 2 is a pager: the owner's order, which a window manager follows
	event := xproto.ClientMessageEvent{Format: 32, Window: xproto.Window(n), Type: x.atom("_NET_ACTIVE_WINDOW"),
		Data: xproto.ClientMessageDataUnionData32New([]uint32{2, 0, 0, 0, 0})}
	return xproto.SendEventChecked(x.Conn, false, x.root,
		xproto.EventMaskSubstructureNotify|xproto.EventMaskSubstructureRedirect, string(event.Bytes())).Check()
}

func (d x11Desk) Watch(ctx context.Context, report func(State)) error {
	return pollWatch(ctx, d, report)
}

type x11Eyes struct{}

func (x11Eyes) Grab(_ context.Context, o Output, maxEdge int, _ bool) (image.Image, error) {
	x, err := openX()
	if err != nil {
		return nil, err
	}
	defer x.Close()
	if x.screen.RootDepth != 24 && x.screen.RootDepth != 32 || xproto.Setup(x.Conn).ImageByteOrder != xproto.ImageOrderLSBFirst {
		return nil, errors.New("screenshot failed: this X screen's colour format is not read")
	}
	// GetImage refuses anything outside the root window
	r := image.Rect(o.X, o.Y, o.X+o.Width, o.Y+o.Height).Intersect(image.Rect(0, 0, int(x.screen.WidthInPixels), int(x.screen.HeightInPixels)))
	if r.Empty() {
		return nil, errors.New("screenshot failed: nothing of that is on the screen")
	}
	reply, err := xproto.GetImage(x.Conn, xproto.ImageFormatZPixmap, xproto.Drawable(x.root),
		int16(r.Min.X), int16(r.Min.Y), uint16(r.Dx()), uint16(r.Dy()), 0xffffffff).Reply()
	if err != nil || len(reply.Data) < r.Dx()*r.Dy()*4 {
		return nil, fmt.Errorf("screenshot failed: %v", err)
	}
	full := image.NewRGBA(image.Rect(0, 0, o.Width, o.Height))
	for y := range r.Dy() {
		for i := range r.Dx() {
			from := reply.Data[(y*r.Dx()+i)*4:]
			at := full.PixOffset(r.Min.X-o.X+i, r.Min.Y-o.Y+y)
			full.Pix[at], full.Pix[at+1], full.Pix[at+2], full.Pix[at+3] = from[2], from[1], from[0], 0xff
		}
	}
	scale := grabScale(o, maxEdge)
	if scale == 1 {
		return full, nil
	}
	out := image.NewRGBA(image.Rect(0, 0, int(float64(o.Width)*scale+0.5), int(float64(o.Height)*scale+0.5)))
	draw.ApproxBiLinear.Scale(out, out.Bounds(), full, full.Bounds(), draw.Src, nil)
	return out, nil
}

type x11Fingers struct{}

// xtestDevice is a connection that can fake input.
type xtestDevice struct {
	x11
	keys *xproto.GetKeyboardMappingReply
	min  xproto.Keycode
}

func openXTest() (*xtestDevice, error) {
	x, err := openX()
	if err != nil {
		return nil, err
	}
	if err := xtest.Init(x.Conn); err != nil {
		x.Close()
		return nil, errors.New("this X server has no XTEST extension, so Oni cannot use the mouse or keyboard")
	}
	setup := xproto.Setup(x.Conn)
	keys, err := xproto.GetKeyboardMapping(x.Conn, setup.MinKeycode, byte(setup.MaxKeycode-setup.MinKeycode+1)).Reply()
	if err != nil {
		x.Close()
		return nil, err
	}
	return &xtestDevice{x11: x, keys: keys, min: setup.MinKeycode}, nil
}

func (d *xtestDevice) fake(kind, detail byte, x, y int) error {
	return xtest.FakeInputChecked(d.Conn, kind, detail, 0, d.root, int16(x), int16(y), 0).Check()
}

func (d *xtestDevice) press(code xproto.Keycode, down bool) error {
	if down {
		return d.fake(xproto.KeyPress, byte(code), 0, 0)
	}
	return d.fake(xproto.KeyRelease, byte(code), 0, 0)
}

func (d *xtestDevice) moveTo(at [2]int, _ [4]int) error {
	return d.fake(xproto.MotionNotify, 0, at[0], at[1])
}

var xButtons = map[uint32]byte{btnLeft: 1, btnMiddle: 2, btnRight: 3}

func (d *xtestDevice) button(code uint32, pressed bool) error {
	if pressed {
		return d.fake(xproto.ButtonPress, xButtons[code], 0, 0)
	}
	return d.fake(xproto.ButtonRelease, xButtons[code], 0, 0)
}

func (d *xtestDevice) scroll(axis uint32, notches int32) error {
	button := byte(5) // down; 4 up, 6 left, 7 right
	switch {
	case axis == axisVertical && notches < 0:
		button = 4
	case axis == axisHorizontal && notches < 0:
		button = 6
	case axis == axisHorizontal:
		button = 7
	}
	for range max(notches, -notches) {
		if err := d.fake(xproto.ButtonPress, button, 0, 0); err != nil {
			return err
		}
		if err := d.fake(xproto.ButtonRelease, button, 0, 0); err != nil {
			return err
		}
	}
	return nil
}

func (d *xtestDevice) roundtrip() error {
	_, err := xproto.GetInputFocus(d.Conn).Reply()
	return err
}

func (d *xtestDevice) close() {
	_ = d.roundtrip()
	d.Close()
}

var keysyms = map[string]xproto.Keysym{
	"Return": 0xff0d, "Escape": 0xff1b, "Tab": 0xff09, "BackSpace": 0xff08, "Delete": 0xffff, "Insert": 0xff63, "space": 0x20,
	"Up": 0xff52, "Down": 0xff54, "Left": 0xff51, "Right": 0xff53, "Home": 0xff50, "End": 0xff57, "Page_Up": 0xff55,
	"Page_Down": 0xff56, "Menu": 0xff67, "plus": '+', "minus": '-', "comma": ',', "period": '.', "slash": '/', "Print": 0xff61,
	"shift": 0xffe1, "ctrl": 0xffe3, "alt": 0xffe9,
}

func runeSym(r rune) xproto.Keysym {
	switch {
	case r == '\t':
		return keysyms["Tab"]
	case strings.ContainsRune(lineBreaks, r):
		return keysyms["Return"]
	case r >= 0x20 && r <= 0x7e || r >= 0xa0 && r <= 0xff:
		return xproto.Keysym(r)
	}
	return xproto.Keysym(0x01000000 | r)
}

func keySym(name string) (xproto.Keysym, error) {
	if sym, ok := keysyms[name]; ok {
		return sym, nil
	}
	if n, err := strconv.Atoi(strings.TrimPrefix(name, "F")); err == nil && len(name) > 1 && name[0] == 'F' && n >= 1 && n <= 35 {
		return xproto.Keysym(0xffbe + n - 1), nil
	}
	if r := []rune(name); len(r) == 1 {
		return runeSym(r[0]), nil
	}
	return 0, fmt.Errorf("%q is not a key", name)
}

type stroke struct {
	code  xproto.Keycode
	shift bool
}

// find is where the layout already has a keysym, plain or with Shift.
func find(keys []xproto.Keysym, per int, min xproto.Keycode, sym xproto.Keysym) (stroke, bool) {
	for _, level := range []int{0, 1} {
		if level >= per {
			break
		}
		for i := 0; i+per <= len(keys); i += per {
			if keys[i+level] == sym {
				return stroke{min + xproto.Keycode(i/per), level == 1}, true
			}
		}
	}
	return stroke{}, false
}

// spareKeys are the keycodes nothing is mapped to.
func spareKeys(keys []xproto.Keysym, per int, min xproto.Keycode) []xproto.Keycode {
	var out []xproto.Keycode
	for i := 0; per > 0 && i+per <= len(keys); i += per {
		if !slices.ContainsFunc(keys[i:i+per], func(s xproto.Keysym) bool { return s != 0 }) {
			out = append(out, min+xproto.Keycode(i/per))
		}
	}
	return out
}

// mapSettle lets apps read a changed keyboard mapping before its keys arrive,
// and finish reading them before the mapping goes back.
const mapSettle = 120 * time.Millisecond

func (d *xtestDevice) remap(code xproto.Keycode, sym xproto.Keysym) error {
	per := int(d.keys.KeysymsPerKeycode)
	syms := make([]xproto.Keysym, per)
	// both levels, so a held Shift changes nothing
	for i := range min(per, 2) {
		syms[i] = sym
	}
	return xproto.ChangeKeyboardMappingChecked(d.Conn, 1, code, byte(per), syms).Check()
}

// syms types keysyms in order. Those the layout lacks are mapped to spare keys
// before a run of them is typed and given back afterwards, so none is lost.
func (d *xtestDevice) syms(ctx context.Context, all []xproto.Keysym) error {
	per := int(d.keys.KeysymsPerKeycode)
	spare := spareKeys(d.keys.Keysyms, per, d.min)
	shift, ok := find(d.keys.Keysyms, per, d.min, keysyms["shift"])
	for len(all) > 0 {
		mapped := map[xproto.Keysym]stroke{}
		n := 0
		for ; n < len(all); n++ {
			sym := all[n]
			if _, done := mapped[sym]; done {
				continue
			}
			if at, found := find(d.keys.Keysyms, per, d.min, sym); found && (!at.shift || ok) {
				mapped[sym] = at
				continue
			}
			used := 0
			for _, at := range mapped {
				if slices.Contains(spare, at.code) {
					used++
				}
			}
			if used >= len(spare) {
				break
			}
			mapped[sym] = stroke{code: spare[used]}
		}
		if n == 0 {
			return errors.New("the keyboard layout has no free key left for these characters")
		}
		var borrowed []xproto.Keycode
		giveBack := func() {
			if len(borrowed) == 0 {
				return
			}
			time.Sleep(mapSettle)
			for _, code := range borrowed {
				_ = d.remap(code, 0)
			}
		}
		for sym, at := range mapped {
			if slices.Contains(spare, at.code) {
				borrowed = append(borrowed, at.code)
				if err := d.remap(at.code, sym); err != nil {
					giveBack()
					return err
				}
			}
		}
		if len(borrowed) > 0 {
			time.Sleep(mapSettle)
		}
		for _, sym := range all[:n] {
			if err := context.Cause(ctx); err != nil {
				giveBack()
				return fmt.Errorf("the typing was cut short, so look at what is there: %w", err)
			}
			at := mapped[sym]
			var err error
			if at.shift {
				err = d.press(shift.code, true)
			}
			if err == nil {
				err = d.press(at.code, true)
			}
			if err == nil {
				err = d.press(at.code, false)
			}
			if at.shift {
				_ = d.press(shift.code, false)
			}
			if err != nil {
				giveBack()
				return err
			}
			time.Sleep(2 * time.Millisecond)
		}
		giveBack()
		all = all[n:]
	}
	return nil
}

func (x11Fingers) Pointer() (pointerDevice, error) {
	d, err := openXTest()
	if err != nil {
		return nil, err
	}
	return d, nil
}

// hold presses the modifiers and returns what lets them go.
func (d *xtestDevice) hold(mods []string) (func(), error) {
	var down []xproto.Keycode
	release := func() {
		for _, code := range slices.Backward(down) {
			_ = d.press(code, false)
		}
	}
	for _, mod := range mods {
		at, ok := find(d.keys.Keysyms, int(d.keys.KeysymsPerKeycode), d.min, keysyms[mod])
		if !ok {
			release()
			return nil, fmt.Errorf("the keyboard layout has no %s key", mod)
		}
		if err := d.press(at.code, true); err != nil {
			release()
			return nil, err
		}
		down = append(down, at.code)
	}
	return release, nil
}

func (x11Fingers) Hold(mods []string) (func(), error) {
	d, err := openXTest()
	if err != nil {
		return nil, err
	}
	release, err := d.hold(mods)
	if err != nil {
		d.close()
		return nil, err
	}
	return func() { release(); d.close() }, nil
}

func (x11Fingers) Chord(ctx context.Context, mods []string, key string, repeat int) error {
	sym, err := keySym(key)
	if err != nil {
		return err
	}
	d, err := openXTest()
	if err != nil {
		return err
	}
	defer d.close()
	release, err := d.hold(mods)
	if err != nil {
		return err
	}
	defer release()
	ctx, cancel := watchHeld(ctx)
	defer cancel(nil)
	return d.syms(ctx, slices.Repeat([]xproto.Keysym{sym}, repeat))
}

func (x11Fingers) Text(ctx context.Context, text string) error {
	d, err := openXTest()
	if err != nil {
		return err
	}
	defer d.close()
	ctx, cancel := watchHeld(ctx)
	defer cancel(nil)
	var all []xproto.Keysym
	for _, r := range strings.ReplaceAll(text, "\r\n", "\n") {
		all = append(all, runeSym(r))
	}
	return d.syms(ctx, all)
}
