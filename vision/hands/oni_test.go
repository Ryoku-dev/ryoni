package hands

import (
	"bufio"
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	"image/draw"
	"io"
	"net"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/jezek/xgb/xproto"
)

// whiteEyes sees an all-white screen, so what is black was covered.
type whiteEyes struct{ grabs *int }

func (w whiteEyes) Grab(_ context.Context, o Output, maxEdge int, _ bool) (image.Image, error) {
	if w.grabs != nil {
		*w.grabs++
	}
	s := grabScale(o, maxEdge)
	img := image.NewRGBA(image.Rect(0, 0, int(float64(o.Width)*s+0.5), int(float64(o.Height)*s+0.5)))
	draw.Draw(img, img.Bounds(), image.White, image.Point{}, draw.Src)
	return img, nil
}

// spyFingers records what would have been pressed.
type spyFingers struct{ did []string }

func (s *spyFingers) Pointer() (pointerDevice, error) { return s, nil }
func (s *spyFingers) Hold([]string) (func(), error)   { return func() {}, nil }
func (s *spyFingers) Chord(context.Context, []string, string, int) error {
	s.did = append(s.did, "chord")
	return nil
}
func (s *spyFingers) Text(context.Context, string) error { s.did = append(s.did, "text"); return nil }
func (s *spyFingers) moveTo([2]int, [4]int) error        { s.did = append(s.did, "move"); return nil }
func (s *spyFingers) button(uint32, bool) error          { s.did = append(s.did, "button"); return nil }
func (s *spyFingers) scroll(uint32, int32) error         { s.did = append(s.did, "scroll"); return nil }
func (s *spyFingers) roundtrip() error                   { return nil }
func (s *spyFingers) close()                             {}

func spies(t *testing.T) *spyFingers {
	t.Helper()
	spy := &spyFingers{}
	oldFingers, oldEyes := openFingers, openEyes
	openFingers, openEyes = func() fingers { return spy }, func() eyes { return whiteEyes{} }
	t.Cleanup(func() { openFingers, openEyes = oldFingers, oldEyes })
	return spy
}

type answer struct {
	text   string
	failed bool
	reason string
}

// call runs one tool through the server, as the engine does.
func call(t *testing.T, name string, args map[string]any) answer {
	t.Helper()
	line, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": map[string]any{"name": name, "arguments": args}})
	in, say := io.Pipe()
	hear, answers := io.Pipe()
	go func() { answers.CloseWithError(serveMCP(in, answers)) }()
	_, _ = say.Write(append(line, '\n'))
	out, err := bufio.NewReader(hear).ReadBytes('\n')
	if err != nil {
		t.Fatal(err)
	}
	say.Close()
	var reply struct {
		Result struct {
			Content           []struct{ Text string }
			IsError           bool
			StructuredContent struct{ Reason string }
		}
	}
	if err := json.Unmarshal(out, &reply); err != nil {
		t.Fatal(err, string(out))
	}
	a := answer{failed: reply.Result.IsError, reason: reply.Result.StructuredContent.Reason}
	if len(reply.Result.Content) > 0 {
		a.text = reply.Result.Content[0].Text
	}
	return a
}

// two windows side by side on one 1000x500 output, "chosen" in front
func pair() State {
	return State{
		Outputs: []Output{{Name: "DP-1", Width: 1000, Height: 500, Scale: 1, Focused: true}},
		Windows: []Window{
			{ID: "1", AppID: "org.example.Chosen", Title: "mine", Output: "DP-1", FocusOrder: 0, Width: 500, Height: 500, Placed: true, Visible: true},
			{ID: "2", AppID: "other", Title: "theirs", Output: "DP-1", FocusOrder: 1, X: 500, Width: 500, Height: 500, Placed: true, Visible: true},
		},
	}
}

func shotOf(t *testing.T) capture {
	t.Helper()
	dir, _ := agentRuntime()
	shot := capture{Path: filepath.Join(dir, "look-1.png"), Output: "DP-1", Width: 1000, Height: 500, ImageWidth: 1000, ImageHeight: 500, Scale: 1}
	if err := saveCapture(shot); err != nil {
		t.Fatal(err)
	}
	return shot
}

func black(img *image.RGBA, x, y int) bool { return img.RGBAAt(x, y) == color.RGBA{0, 0, 0, 255} }

func TestNothingAnswersBeforeConfigure(t *testing.T) {
	t.Setenv("XDG_RUNTIME_DIR", t.TempDir())
	for _, tool := range []string{"look", "click", "wait", "apps", "annotate"} {
		if got := call(t, tool, map[string]any{}); got.reason != "off" {
			t.Errorf("%s: %+v", tool, got)
		}
	}
	configured(t, config{})
	if got := call(t, "wait", map[string]any{"seconds": 0.1}); got.failed {
		t.Errorf("after configure: %+v", got)
	}
	// the owner's own Ryoku setting keeps it off
	conf := filepath.Join(os.Getenv("XDG_CONFIG_HOME"), "ryoku")
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	conf = filepath.Join(os.Getenv("XDG_CONFIG_HOME"), "ryoku")
	_ = os.MkdirAll(conf, 0o700)
	_ = os.WriteFile(filepath.Join(conf, "agent.conf"), []byte("computer_use=false\n"), 0o600)
	if got := call(t, "wait", map[string]any{"seconds": 0.1}); got.reason != "off" {
		t.Errorf("with computer_use=false: %+v", got)
	}
}

func TestConfigureRefusesUnknownValues(t *testing.T) {
	for _, c := range []config{{Mode: "yolo"}, {Tolerance: "none"}, {Speed: "warp"}, {Mode: "drive background"}} {
		if err := configure(c); err == nil {
			t.Errorf("%+v was accepted", c)
		}
	}
}

func TestFailuresNameTheirReason(t *testing.T) {
	dir := allowedBox(t)
	spy := spies(t)
	withDesk(t, pair())
	shotOf(t)
	click := func() answer { return call(t, "click", map[string]any{"x": 10, "y": 10}) }

	ownerInputAt.Store(time.Now().UnixNano())
	if got := click(); got.reason != "busy" {
		t.Errorf("owner busy: %+v", got)
	}
	ownerInputAt.Store(0)
	_ = os.WriteFile(filepath.Join(dir, "secure-polkit"), []byte(strconv.Itoa(os.Getpid())), 0o600)
	if got := click(); got.reason != "held" {
		t.Errorf("password card: %+v", got)
	}
	_ = os.Remove(filepath.Join(dir, "secure-polkit"))
	if err := ownerStop(); err != nil {
		t.Fatal(err)
	}
	if got := click(); got.reason != "stopped" || !strings.Contains(got.text, "owner stopped computer use") {
		t.Errorf("stopped: %+v", got)
	}
	_ = os.Remove(stopPath())
	for _, mode := range []string{"guide", "dry"} {
		configured(t, config{Mode: mode})
		if got := click(); got.reason != "off" {
			t.Errorf("%s mode clicked: %+v", mode, got)
		}
		if got := call(t, "point", map[string]any{"x": 10, "y": 10}); got.failed {
			t.Errorf("%s mode cannot point: %+v", mode, got)
		}
		// showing how needs the right part in view; a dry run leaves even that alone
		if got := call(t, "scroll", map[string]any{"direction": "down"}); (got.reason == "off") != (mode == "dry") {
			t.Errorf("%s mode scrolled: %+v", mode, got)
		}
		if got := call(t, "key", map[string]any{"keys": "a"}); got.reason != "off" {
			t.Errorf("%s mode typed after a scroll: %+v", mode, got)
		}
	}
	spy.did = slices.DeleteFunc(spy.did, func(did string) bool { return did == "move" || strings.HasPrefix(did, "scroll") })
	if len(spy.did) != 0 {
		t.Errorf("pressed %v", spy.did)
	}
}

func TestBackgroundLeavesTheMouseAndKeys(t *testing.T) {
	allowedBox(t)
	spy := spies(t)
	d := withDesk(t, pair())
	shotOf(t)
	configured(t, config{Mode: "background"})
	// the owner using the mouse does not hold this mode back
	ownerInputAt.Store(time.Now().UnixNano())
	if err := inputBlocked(); err != nil {
		t.Errorf("held back by the owner: %v", err)
	}
	for tool, args := range map[string]map[string]any{
		"click": {"x": 1, "y": 1}, "move": {"x": 1, "y": 1}, "drag": {"path": []any{[]any{1, 1}, []any{5, 5}}},
		"scroll": {"direction": "down"}, "key": {"keys": "enter"}, "type": {"text": "hi"}, "focus": {"id": "2"},
	} {
		if got := call(t, tool, args); got.reason != "needs-mouse" || got.text != "This needs the mouse and keyboard, and Oni is working in the background." {
			t.Errorf("%s: %+v", tool, got)
		}
	}
	for _, do := range []string{"hover", "focus"} {
		serveRefs(t, "2")
		session.own = false
		if got := call(t, "ui_act", map[string]any{"ref": "e1", "do": do}); got.reason != "needs-mouse" {
			t.Errorf("ui_act %s: %+v", do, got)
		}
	}
	if len(spy.did) != 0 || len(d.focused) != 0 {
		t.Errorf("pressed %v, raised %v", spy.did, d.focused)
	}
	if err := ownerStop(); err != nil {
		t.Fatal(err)
	}
	if err := inputBlocked(); err != errStopped {
		t.Errorf("stop must still hold: %v", err)
	}
}

func serveRefs(t *testing.T, window string) {
	t.Helper()
	if err := saveUI(uiSnapshot{windowID: window, Refs: map[string]uiRef{"e1": {Bus: ":1.1", Path: "/x", Box: []int{1, 1, 4, 4}}}}); err != nil {
		t.Fatal(err)
	}
}

func TestPrivateModeShowsOnlyTheChosenApp(t *testing.T) {
	allowedBox(t)
	spies(t)
	state := pair()
	// a floating window of another app lies over part of the chosen one
	state.Windows = append(state.Windows, Window{ID: "3", AppID: "mail", Output: "DP-1", FocusOrder: 2, Floating: true, X: 100, Y: 100, Width: 50, Height: 50, Placed: true, Visible: true})
	withDesk(t, state)
	configured(t, config{Private: "ORG.example.chosen.desktop"})
	img, err := grabShot(context.Background(), shotOf(t))
	if err != nil {
		t.Fatal(err)
	}
	if black(img, 10, 10) || black(img, 499, 499) {
		t.Error("the chosen window is covered")
	}
	if !black(img, 700, 10) || !black(img, 120, 120) {
		t.Error("another app shows")
	}
	seen, err := lookAtDesktop(context.Background(), openDesk(), "", false, false)
	if err != nil || len(seen.Windows) != 1 || seen.Window != "1" {
		t.Errorf("look listed %+v, %v", seen.Windows, err)
	}
	if _, err := lookAtDesktop(context.Background(), openDesk(), "2", false, false); !errors.Is(err, errPrivate) {
		t.Errorf("look at another window: %v", err)
	}
}

func TestPrivateModeRefusesWhatIsOutside(t *testing.T) {
	allowedBox(t)
	spy := spies(t)
	d := withDesk(t, pair())
	shotOf(t)
	configured(t, config{Private: "org.example.chosen"})
	for tool, args := range map[string]map[string]any{
		"click": {"x": 700, "y": 10}, "move": {"x": 700, "y": 10}, "scroll": {"x": 700, "y": 10, "direction": "down"},
		"drag": {"path": []any{[]any{10, 10}, []any{700, 10}}}, "focus": {"id": "2"}, "open": {"target": "https://ryoku.dev"},
	} {
		if got := call(t, tool, args); got.reason != "private" {
			t.Errorf("%s: %+v", tool, got)
		}
	}
	if len(spy.did) != 0 || len(d.focused) != 0 {
		t.Errorf("pressed %v, raised %v", spy.did, d.focused)
	}
	if got := call(t, "click", map[string]any{"x": 10, "y": 10}); got.failed {
		t.Errorf("inside: %+v", got)
	}
	// keys go to whoever has the focus
	_ = d.Focus(context.Background(), "2")
	spy.did = nil
	for tool, args := range map[string]map[string]any{"key": {"keys": "enter"}, "type": {"text": "hi"}} {
		if got := call(t, tool, args); got.reason != "private" {
			t.Errorf("%s with another app in front: %+v", tool, got)
		}
	}
	if len(spy.did) != 0 {
		t.Errorf("typed %v", spy.did)
	}
}

func TestAnUnknownPlaceGivesNoPicture(t *testing.T) {
	allowedBox(t)
	grabs := 0
	old := openEyes
	openEyes = func() eyes { return whiteEyes{&grabs} }
	t.Cleanup(func() { openEyes = old })
	state := pair()
	state.Windows[0].Placed, state.Windows[0].Width = false, 0
	withDesk(t, state)
	for name, c := range map[string]config{"private": {Private: "org.example.chosen"}, "managers": {Managers: true}} {
		if name == "managers" {
			state.Windows[0].AppID = "org.keepassxc.KeePassXC"
			withDesk(t, state)
		}
		configured(t, c)
		var blind blindError
		if _, err := grabShot(context.Background(), shotOf(t)); !errors.As(err, &blind) || blind.note == "" {
			t.Errorf("%s: %v", name, err)
		}
	}
	if grabs != 0 {
		t.Errorf("took %d pictures", grabs)
	}
}

func TestNoPictureWhileTheSystemAsksForAPassword(t *testing.T) {
	old := passwordAsked
	passwordAsked = func() bool { return true }
	t.Cleanup(func() { passwordAsked = old })
	withDesk(t, pair())
	for managers, blind := range map[bool]bool{true: true, false: false} {
		configured(t, config{Managers: managers})
		s, err := currentShield(context.Background())
		if err != nil || (s.blind != "") != blind {
			t.Errorf("managers %v: %q, %v", managers, s.blind, err)
		}
	}
}

func TestPasswordManagersAreCoveredAndUnread(t *testing.T) {
	allowedBox(t)
	spies(t)
	state := pair()
	state.Windows[0].AppID, state.Windows[0].Title = "1Password", "Bank login"
	withDesk(t, state)
	configured(t, config{Managers: true})
	img, err := grabShot(context.Background(), shotOf(t))
	if err != nil {
		t.Fatal(err)
	}
	if !black(img, 10, 10) || black(img, 700, 10) {
		t.Error("the wrong window is covered")
	}
	seen, err := lookAtDesktop(context.Background(), openDesk(), "", false, false)
	if err != nil || len(seen.Controls) != 0 || seen.Windows[0].Title != "" || !strings.Contains(seen.Note, "password manager") {
		t.Errorf("read %+v, %v", seen, err)
	}
	for _, app := range []string{"Bitwarden", "org.keepassxc.KeePassXC", "org.gnome.seahorse.Application", "org.gnome.World.Secrets", "org.kde.kwalletmanager5", "proton-pass", "com.yubico.authenticator",
		"org.kde.polkit-kde-authentication-agent-1", "org.gnupg.pinentry-qt", "gcr-prompter"} {
		if !isManager(app) {
			t.Errorf("%s is not known", app)
		}
	}
	if isManager("firefox") {
		t.Error("firefox is no password manager")
	}
	// and nothing is pressed in one
	shotOf(t)
	spy := spies(t)
	for tool, args := range map[string]map[string]any{"click": {"x": 10, "y": 10}, "key": {"keys": "enter"}, "type": {"text": "hi"}} {
		if got := call(t, tool, args); got.reason != "private" || !strings.Contains(got.text, "password manager") {
			t.Errorf("%s: %+v", tool, got)
		}
	}
	if len(spy.did) != 0 {
		t.Errorf("did %v", spy.did)
	}
	if got := call(t, "click", map[string]any{"x": 700, "y": 10}); got.failed {
		t.Errorf("beside it: %+v", got)
	}
}

func events(kind, code uint16, value int32) []byte {
	b := make([]byte, 24)
	binary.NativeEndian.PutUint16(b[16:], kind)
	binary.NativeEndian.PutUint16(b[18:], code)
	binary.NativeEndian.PutUint32(b[20:], uint32(value))
	return b
}

type record struct {
	after      time.Duration
	kind, code uint16
	value      int32
}

// move is one mouse report: a step on x and its SYN.
func moves(gap time.Duration, steps ...int32) []record {
	var out []record
	for i, step := range steps {
		out = append(out, record{time.Duration(i) * gap, evRel, 0, step}, record{time.Duration(i) * gap, evSyn, 0, 0})
	}
	return out
}

func TestWhatCountsAsTheOwnerTakingOver(t *testing.T) {
	touch := func(xs ...int32) []record {
		out := []record{{0, evKey, btnTouch, 1}}
		for i, x := range xs {
			at := time.Duration(i) * 20 * time.Millisecond
			out = append(out, record{at, evAbs, 0, x}, record{at, evAbs, 1, 300}, record{at, evSyn, 0, 0})
		}
		return out
	}
	for name, c := range map[string]struct {
		events                         []record
		sensitive, standard, assistive bool
	}{
		"one nudge":            {moves(0, 2), true, false, false},
		"a moved mouse":        {moves(8*time.Millisecond, 3, 4, 3), true, true, false},
		"three slow nudges":    {moves(400*time.Millisecond, 2, 2, 2), true, false, false},
		"a real move":          {moves(20*time.Millisecond, 20, 20, 20), true, true, true},
		"one big report":       {moves(0, 60), true, false, true},
		"drift back and forth": {moves(10*time.Millisecond, 30, -30, 30, -30, 30, -30), true, true, false},
		"slow drift":           {moves(100*time.Millisecond, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6), true, true, false},
		"a resting finger":     {touch(5000, 5002, 5001, 5003), true, true, false},
		"a swipe":              {touch(5000, 5030, 5060), true, true, true},
		"a key":                {[]record{{0, evKey, 30, 1}}, true, true, true},
		"a click":              {[]record{{0, evKey, buttonLeft, 1}}, true, true, true},
		"a wheel":              {[]record{{0, evRel, 8, -1}}, true, true, true},
	} {
		for tolerance, want := range map[string]bool{"sensitive": c.sensitive, "standard": c.standard, "assistive": c.assistive} {
			var h hand
			start, got := time.Now(), false
			for _, e := range c.events {
				got = h.sees(e.kind, e.code, e.value, start.Add(e.after), tolerance) || got
			}
			if got != want {
				t.Errorf("%s, %s: owner is %v", name, tolerance, got)
			}
		}
	}
}

func TestEveryRecordedReportReachesTheOwnerMark(t *testing.T) {
	allowedBox(t)
	configured(t, config{Tolerance: "assistive"})
	readOwnerInput(io.NopCloser(bytes.NewReader(slices.Concat(events(evRel, 0, 3), events(evSyn, 0, 0)))))
	if ownerInputAt.Load() != 0 {
		t.Error("drift held the agent")
	}
	readOwnerInput(io.NopCloser(bytes.NewReader(events(evKey, 30, 1))))
	if ownerInputAt.Load() == 0 {
		t.Error("a key did not hold the agent")
	}
	ownerInputAt.Store(0)
}

func TestSwayTreeBecomesWindows(t *testing.T) {
	state, err := swayState([]byte(`[{"name":"eDP-1","active":true,"focused":true,"scale":1.5,"rect":{"x":0,"y":0,"width":1280,"height":800}}]`), []byte(`{"type":"root","focus":[2],"nodes":[
	 {"id":2,"type":"output","name":"eDP-1","focus":[3],"nodes":[
	  {"id":3,"type":"workspace","name":"1","focus":[5,4,6],"nodes":[
	    {"id":4,"type":"con","name":"Term","app_id":"foot","pid":11,"visible":true,"rect":{"x":0,"y":0,"width":640,"height":800},"window_rect":{"x":2,"y":20,"width":636,"height":778}},
	    {"id":5,"type":"con","name":"Page","window_properties":{"class":"Firefox"},"pid":12,"focused":true,"visible":true,"rect":{"x":640,"y":0,"width":640,"height":800},"window_rect":{"x":0,"y":0,"width":640,"height":800}}],
	   "floating_nodes":[{"id":6,"type":"floating_con","name":"Calc","app_id":"calc","pid":13,"visible":false,"rect":{"x":10,"y":10,"width":200,"height":100},"window_rect":{"x":0,"y":0,"width":200,"height":100}}]}]}]}`))
	if err != nil {
		t.Fatal(err)
	}
	if len(state.Outputs) != 1 || state.Outputs[0].Scale != 1.5 || len(state.Windows) != 3 {
		t.Fatalf("%+v", state)
	}
	page, term, calc := state.Windows[0], state.Windows[1], state.Windows[2]
	if page.AppID != "Firefox" || page.FocusOrder != 0 || page.X != 640 || term.X != 2 || term.Y != 20 || term.Width != 636 || term.Output != "eDP-1" || !calc.Floating || calc.Visible {
		t.Errorf("%+v %+v %+v", page, term, calc)
	}
}

func TestNiriRepliesBecomeWindows(t *testing.T) {
	old := niriAsk
	t.Cleanup(func() { niriAsk = old })
	niriAsk = func(_ context.Context, request any) (json.RawMessage, error) {
		return json.RawMessage(map[any]string{
			"Outputs":    `{"Outputs":{"DP-1":{"name":"DP-1","logical":{"x":1920,"y":0,"width":2560,"height":1440,"scale":1.0}},"HDMI-A-1":{"name":"HDMI-A-1","logical":null}}}`,
			"Workspaces": `{"Workspaces":[{"id":7,"output":"DP-1","is_active":true,"is_focused":true},{"id":8,"output":"DP-1","is_active":false}]}`,
			"Windows": `{"Windows":[{"id":1,"title":"a","app_id":"a","pid":5,"workspace_id":7,"is_focused":false,"focus_timestamp":{"secs":5,"nanos":0},"layout":{"window_size":[800,600],"tile_pos_in_workspace_view":null,"pos_in_scrolling_layout":[1,1]}},
			 {"id":2,"title":"b","app_id":"b","pid":6,"workspace_id":7,"is_focused":true,"is_floating":true,"layout":{"window_size":[300,200],"tile_pos_in_workspace_view":[10.0,20.0],"window_offset_in_tile":[1.0,2.0]}},
			 {"id":3,"title":"c","app_id":"c","pid":7,"workspace_id":8,"is_focused":false,"focus_timestamp":{"secs":9,"nanos":0},"layout":{"window_size":[10,10]}}]}`,
		}[request]), nil
	}
	state, err := niriDesk{}.State(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(state.Outputs) != 2 || len(state.Windows) != 3 {
		t.Fatalf("%+v", state)
	}
	b, c, a := state.Windows[0], state.Windows[1], state.Windows[2]
	if b.ID != "2" || !b.Placed || b.X != 1931 || b.Y != 22 || c.ID != "3" || c.Visible || a.Placed || a.Column != 1 || !a.Visible || a.FocusOrder != 2 {
		t.Errorf("%+v %+v %+v", b, c, a)
	}
}

func TestHyprlandRepliesBecomeWindows(t *testing.T) {
	state, err := hyprState(
		[]byte(`[{"id":0,"name":"eDP-1","x":0,"y":0,"width":2880,"height":1800,"scale":2,"focused":true,"activeWorkspace":{"id":1},"specialWorkspace":{"id":0}}]`),
		[]byte(`[{"address":"0xaa","class":"foot","title":"t","pid":4,"monitor":0,"at":[5,6],"size":[700,800],"workspace":{"id":1},"focusHistoryID":0,"mapped":true},
		 {"address":"0xbb","class":"mail","monitor":0,"at":[0,0],"size":[10,10],"workspace":{"id":3},"focusHistoryID":1,"mapped":true},
		 {"address":"0xcc","mapped":false}]`))
	if err != nil {
		t.Fatal(err)
	}
	if o := state.Outputs[0]; o.Width != 1440 || o.Height != 900 {
		t.Errorf("%+v", o)
	}
	if len(state.Windows) != 2 || state.Windows[0].X != 5 || !state.Windows[0].Visible || state.Windows[1].Visible {
		t.Errorf("%+v", state.Windows)
	}
}

// A Lua config refuses the plain dispatcher.
func TestHyprlandFocusFallsBackToLua(t *testing.T) {
	old := hyprAsk
	t.Cleanup(func() { hyprAsk = old })
	var asked []string
	hyprAsk = func(_ context.Context, request string) ([]byte, error) {
		asked = append(asked, request)
		if strings.Contains(request, "hl.dsp") {
			return []byte("ok"), nil
		}
		return []byte("error: unknown"), nil
	}
	if err := (hyprDesk{}).Focus(context.Background(), "0x1f"); err != nil || len(asked) != 2 {
		t.Errorf("%v %q", err, asked)
	}
	if err := (hyprDesk{}).Focus(context.Background(), `0x1" })`); err == nil {
		t.Error("an address with Lua in it was sent")
	}
}

func TestRyokuStateBecomesWindows(t *testing.T) {
	state, err := parseRyoku([]byte(`{"focusedOutput":"DP-1","outputs":[{"name":"DP-1","width":1920,"height":1080,"scale":1,"x":0,"y":0,"activeWorkspace":"2"}],
	 "windows":[{"id":"a","appId":"x","output":"DP-1","workspace":"2","focusOrder":0,"x":1,"y":2,"width":3,"height":4,"placed":true},{"id":"b","output":"DP-1","workspace":"5","focusOrder":1}]}`))
	if err != nil || !state.Outputs[0].Focused || !state.Windows[0].Visible || state.Windows[1].Visible || !state.Windows[0].Placed {
		t.Errorf("%+v %v", state, err)
	}
}

// Hyprland's scratchpads lie over the workspace Ryoku calls shown.
func TestAnOpenScratchpadIsOnScreen(t *testing.T) {
	old := hyprAsk
	t.Cleanup(func() { hyprAsk = old })
	windows := func() []Window {
		return []Window{{ID: "a", Workspace: "1", Visible: true}, {ID: "b", Workspace: "special:keys"}, {ID: "c", Workspace: "special:music"}}
	}
	hyprAsk = func(context.Context, string) ([]byte, error) {
		return []byte(`[{"id":0,"name":"DP-1","activeWorkspace":{"id":1},"specialWorkspace":{"id":-98,"name":"special:keys"}}]`), nil
	}
	got := windows()
	openScratchpads(context.Background(), got)
	if !got[0].Visible || !got[1].Visible || got[2].Visible {
		t.Errorf("%+v", got)
	}
	hyprAsk = func(context.Context, string) ([]byte, error) { return nil, errors.New("no answer") }
	got = windows()
	openScratchpads(context.Background(), got)
	if !got[1].Visible || !got[2].Visible {
		t.Error("what may be on screen has to be hidden")
	}
}

func TestStackingSaysWhatCoversWhat(t *testing.T) {
	mine, below, above := Window{Floating: true, Stack: 2}, Window{Floating: true, Stack: 1}, Window{Floating: true, Stack: 3, FocusOrder: 9}
	if below.covers(mine) || !above.covers(mine) {
		t.Error("the stacking order was not followed")
	}
	if !(Window{Floating: true}).covers(Window{}) || (Window{FocusOrder: 1}).covers(Window{}) {
		t.Error("without one, floating windows and the last used cover")
	}
}

// listen stands in for the overlay; it acks what has an id unless told not to.
func listen(t *testing.T, ack bool) <-chan map[string]any {
	t.Helper()
	dir := filepath.Join(os.Getenv("XDG_RUNTIME_DIR"), "ryoni")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	l, err := net.Listen("unix", filepath.Join(dir, "vision.sock"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = l.Close() })
	got := make(chan map[string]any, 64)
	go func() {
		for {
			conn, err := l.Accept()
			if err != nil {
				return
			}
			go func() {
				lines := bufio.NewScanner(conn)
				for lines.Scan() {
					var m map[string]any
					_ = json.Unmarshal(lines.Bytes(), &m)
					got <- m
					if id, ok := m["id"]; ok && ack {
						_ = json.NewEncoder(conn).Encode(map[string]any{"ack": id})
					}
				}
			}()
		}
	}()
	return got
}

func TestTuckWaitsForItsAck(t *testing.T) {
	t.Setenv("XDG_RUNTIME_DIR", t.TempDir())
	got := listen(t, true)
	began := time.Now()
	overlay.sendWait(map[string]any{"op": "tuck"})
	if took := time.Since(began); took > 200*time.Millisecond {
		t.Errorf("waited %v for an ack that came", took)
	}
	if line := <-got; line["op"] != "tuck" || line["id"] == nil {
		t.Errorf("sent %v", line)
	}
}

func TestTheOverlayNeverHoldsAnActionUp(t *testing.T) {
	t.Setenv("XDG_RUNTIME_DIR", t.TempDir())
	began := time.Now()
	overlay.sendWait(map[string]any{"op": "tuck"})
	overlay.send(map[string]any{"op": "go"})
	if took := time.Since(began); took > 100*time.Millisecond {
		t.Errorf("nobody listening held it %v", took)
	}
	listen(t, false)
	began = time.Now()
	overlay.sendWait(map[string]any{"op": "still"})
	if took := time.Since(began); took < 250*time.Millisecond || took > overlayBudget+50*time.Millisecond {
		t.Errorf("an ack that never came held it %v", took)
	}
}

func TestAPictureTucksTheOniUnlessItMaySeeIt(t *testing.T) {
	allowedBox(t)
	spies(t)
	got := listen(t, true)
	ops := func() []string {
		var out []string
		for {
			select {
			case line := <-got:
				op := line["op"].(string)
				if keep, _ := line["keep"].(string); keep != "" {
					op += " " + keep
				}
				out = append(out, op)
			case <-time.After(100 * time.Millisecond):
				return out
			}
		}
	}
	for _, c := range []struct {
		config config
		want   []string
	}{{config{}, []string{"tuck", "go"}}, {config{SeeDraw: true}, []string{"tuck drawings", "go"}}, {config{SeeOni: true}, nil}} {
		configured(t, c.config)
		if _, err := grabShot(context.Background(), shotOf(t)); err != nil {
			t.Fatal(err)
		}
		if said := ops(); !slices.Equal(said, c.want) {
			t.Errorf("%+v said %v", c.config, said)
		}
	}
}

func TestExecLinesLoseTheirFieldCodes(t *testing.T) {
	got, err := execArgs(`env "A B=1" /opt/x --open %U 100%% "%f"`)
	if err != nil || !slices.Equal(got, []string{"env", "A B=1", "/opt/x", "--open", "100%", ""}) {
		t.Errorf("%q %v", got, err)
	}
}

func TestAppsAndLaunch(t *testing.T) {
	allowedBox(t)
	home := t.TempDir()
	t.Setenv("XDG_DATA_HOME", home)
	t.Setenv("XDG_DATA_DIRS", filepath.Join(home, "none"))
	dir := filepath.Join(home, "applications")
	_ = os.MkdirAll(dir, 0o700)
	_ = os.WriteFile(filepath.Join(dir, "a.desktop"), []byte("[Desktop Entry]\nType=Application\nName=Aaa\nExec=aaa %u\n[Desktop Action x]\nName=No\n"), 0o600)
	_ = os.WriteFile(filepath.Join(dir, "h.desktop"), []byte("[Desktop Entry]\nName=Hidden\nExec=h\nNoDisplay=true\n"), 0o600)
	appCache.apps = nil
	t.Cleanup(func() { appCache.apps = nil })
	var ran []string
	old := startDetached
	t.Cleanup(func() { startDetached = old })
	startDetached = func(_ string, args []string) error { ran = args; return nil }
	if got := call(t, "apps", nil); got.text != `[{"id":"a.desktop","name":"Aaa"}]` {
		t.Errorf("apps %s", got.text)
	}
	if got := call(t, "launch", map[string]any{"id": "a.desktop"}); got.failed || !slices.Equal(ran, []string{"aaa"}) {
		t.Errorf("%+v %q", got, ran)
	}
	// "open Aaa" with one open brings it forward; a terminal can hold the owner's work, so that is a new one
	ran = nil
	d := &fakeDesk{state: State{Windows: []Window{{ID: "w9", AppID: "other"}, {ID: "w1", AppID: "a", FocusOrder: 1}}}}
	oldDesk := openDesk
	t.Cleanup(func() { openDesk = oldDesk })
	openDesk = func() desk { return d }
	if got := call(t, "launch", map[string]any{"id": "a.desktop"}); got.failed || ran != nil || !slices.Equal(d.focused, []string{"w1"}) {
		t.Errorf("open already: %+v ran %q focused %q", got, ran, d.focused)
	}
	// working in the background it is asked not to touch the desktop: the window it found is the answer
	configured(t, config{Mode: "background"})
	ran = nil
	if got := call(t, "launch", map[string]any{"id": "a.desktop"}); got.failed || ran != nil || !strings.Contains(got.text, "w1") {
		t.Errorf("open already, in the background: %+v ran %q", got, ran)
	}
	_ = os.WriteFile(filepath.Join(dir, "a.desktop"), []byte("[Desktop Entry]\nName=Aaa\nExec=aaa\nCategories=System;TerminalEmulator;\n"), 0o600)
	appCache.apps = nil
	if got := call(t, "launch", map[string]any{"id": "a.desktop"}); got.failed || !slices.Equal(ran, []string{"aaa"}) {
		t.Errorf("a terminal: %+v ran %q", got, ran)
	}
	configured(t, config{Private: "b"})
	if got := call(t, "launch", map[string]any{"id": "a.desktop"}); got.reason != "private" {
		t.Errorf("another app: %+v", got)
	}
}

func TestTheX11LayoutIsSearched(t *testing.T) {
	// two keysyms a key: a/A, Return, and two empty keys
	keys := []xproto.Keysym{'a', 'A', 0xff0d, 0, 0, 0, 0, 0}
	if at, ok := find(keys, 2, 8, 'A'); !ok || at.code != 8 || !at.shift {
		t.Errorf("A is %+v %v", at, ok)
	}
	if _, ok := find(keys, 2, 8, runeSym('é')); ok {
		t.Error("found a character the layout lacks")
	}
	if got := spareKeys(keys, 2, 8); !slices.Equal(got, []xproto.Keycode{10, 11}) {
		t.Errorf("spare %v", got)
	}
	if runeSym('€') != 0x010020ac || runeSym('\n') != 0xff0d {
		t.Error("keysyms are wrong")
	}
}
