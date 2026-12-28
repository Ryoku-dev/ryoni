// Package overlay draws Oni over the desktop: the oni, its pointer, a label,
// drawings and the pill that says what it does. docs/ONI-VISION.md has the lines it speaks.
package overlay

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"sync"
	"time"

	"ryoni-vision/hands"
)

// stage is a window system the scene can be shown on.
type stage interface {
	name() string
	outputs() []outputInfo
	pace() time.Duration
	// wake carries what the window system said, to be run by the loop
	wake() <-chan func() error
	// show puts the pictures up and calls after once they are what a screenshot would see
	show(s *scene, pictures map[string]*picture, after func()) error
	close()
}

// stageHears is what a stage tells the loop.
type stageHears struct {
	outputs, redraw, drawn, leave func()
	point                         func(x, y float64) (button bool)
	press                         func(down bool)
}

type asked struct {
	line  []byte
	reply func(any)
	hands bool // came over the socket
}

type overlay struct {
	scene  *scene
	stage  stage
	follow func() (pt, bool)
	say    func(any)
	moving bool
	last   time.Time
	next   time.Time
	tucked time.Time
	after  []func()
	landed []func()
	redo   bool
}

// Main runs until stdin ends, so the overlay never outlives Ryoni.
func Main() int {
	var lock sync.Mutex
	say := func(v any) {
		body, err := json.Marshal(v)
		if err != nil {
			return
		}
		lock.Lock()
		defer lock.Unlock()
		_, _ = os.Stdout.Write(append(body, '\n'))
	}
	o := &overlay{say: say, scene: newScene(nil), last: time.Now(), next: time.Now()}
	hear := stageHears{
		outputs: func() { o.redo = true },
		redraw:  func() { o.next = time.Now() },
		drawn: func() {
			if o.moving {
				o.next = time.Now()
			}
		},
		leave: func() { o.scene.pill.leave(); o.next = time.Now() },
		point: func(x, y float64) bool {
			o.scene.pill.point(x, y)
			o.next = time.Now()
			return o.scene.pill.hover >= 0
		},
		press: func(down bool) {
			o.scene.catchUp(time.Since(o.last).Seconds())
			question := o.scene.status.Question
			if id := o.scene.pill.press(down); id != "" {
				say(map[string]any{"event": "press", "button": id, "question": question})
			}
			o.next = time.Now()
		},
	}
	if err := o.open(hear); err != nil {
		say(map[string]any{"event": "failed", "why": err.Error()})
		return 1
	}
	defer o.stage.close()
	o.scene.outs = o.stage.outputs()
	o.follow = o.follower()
	in := make(chan asked, 64)
	gone := make(chan struct{})
	go func() {
		read(os.Stdin, in, say, false)
		close(gone)
	}()
	if stop := listen(in); stop != nil {
		defer stop()
	}
	go looks(in)
	// fonts for other scripts load beside the first frames
	go faceOf(regular).readSystem()
	go faceOf(strong).readSystem()
	say(map[string]any{"event": "ready", "backend": o.stage.name(), "outputs": o.scene.outs, "follow": o.follow != nil})

	timer := time.NewTimer(0)
	for {
		select {
		case a := <-in:
			o.hear(a, in)
		case f := <-o.stage.wake():
			if err := f(); err != nil {
				say(map[string]any{"event": "failed", "why": err.Error()})
				return 1
			}
		case <-timer.C:
		case <-gone:
			return 0
		}
		for more := true; more; {
			select {
			case a := <-in:
				o.hear(a, in)
			case f := <-o.stage.wake():
				if err := f(); err != nil {
					say(map[string]any{"event": "failed", "why": err.Error()})
					return 1
				}
			default:
				more = false
			}
		}
		if err := o.tick(); err != nil {
			say(map[string]any{"event": "failed", "why": err.Error()})
			return 1
		}
		timer.Reset(max(0, time.Until(o.next)))
	}
}

// Check says whether Oni can draw here, and whether it can follow the owner's pointer.
func Check() []hands.Part {
	o, nothing := &overlay{}, func() {}
	if err := o.open(stageHears{outputs: nothing, redraw: nothing, drawn: nothing, leave: nothing,
		point: func(_, _ float64) bool { return false }, press: func(bool) {}}); err != nil {
		return []hands.Part{{ID: "overlay", Why: err.Error()}, {ID: "follow", Why: "Oni cannot draw here."}}
	}
	defer o.stage.close()
	follow := hands.Part{ID: "follow", Why: "this desktop does not say where your pointer is"}
	if o.follower() != nil {
		follow = hands.Part{ID: "follow", OK: true}
	}
	return []hands.Part{{ID: "overlay", OK: true, How: o.stage.name()}, follow}
}

func (o *overlay) open(hear stageHears) error {
	if !waylandHere() && os.Getenv("DISPLAY") == "" {
		return errors.New("no desktop is running here")
	}
	var first error
	if waylandHere() {
		s, err := openWayland(hear)
		if err == nil {
			o.stage = s
			return nil
		}
		first = err
	}
	s, err := openX11(hear)
	if err != nil {
		if first == nil {
			first = err
		}
		return fmt.Errorf("Oni cannot draw on this desktop: %w", first)
	}
	o.stage = s
	return nil
}

func (o *overlay) tick() error {
	now := time.Now()
	if o.redo {
		o.redo = false
		o.scene.outs = o.stage.outputs()
		o.scene.restyle(o.scene.style)
		o.next = now
	}
	if (o.scene.tucked || o.scene.frozen) && now.Sub(o.tucked) > 4*time.Second {
		// whoever was reading the screen is gone
		o.scene.tucked, o.scene.frozen = false, false
		o.next = now
	}
	if now.Before(o.next) && len(o.after) == 0 {
		return nil
	}
	s := o.scene
	if s.style.Idle && s.style.Follow && s.resting() && o.follow != nil {
		if at, ok := o.follow(); ok {
			s.owner = &at
		} else {
			s.owner = nil
		}
	}
	o.moving = s.step(now.Sub(o.last).Seconds())
	o.last = now
	if s.flying == nil {
		for _, f := range o.landed {
			f()
		}
		o.landed = nil
	}
	var after func()
	if len(o.after) > 0 {
		all := o.after
		o.after = nil
		after = func() {
			for _, f := range all {
				f()
			}
		}
	}
	if err := o.stage.show(s, s.draw(), after); err != nil {
		return err
	}
	switch {
	case o.moving:
		// the desktop says when the frame was shown; this is for a screen that is off
		o.next = now.Add(max(o.stage.pace()*3, 50*time.Millisecond))
		if o.stage.name() != "wayland" {
			o.next = now.Add(o.stage.pace())
		}
	default:
		wait := s.restful()
		if s.style.Idle && s.style.Follow && s.resting() && o.follow != nil {
			wait = min(wait, 40*time.Millisecond)
		}
		if s.tucked || s.frozen {
			wait = min(wait, time.Second)
		}
		o.next = now.Add(wait)
	}
	return nil
}

// focusedOutput is swapped by tests.
var focusedOutput = hands.FocusedOutput

// hands may move the pointer and draw. What Oni says and asks comes from Ryoni alone.
var handsMay = map[string]bool{"cursor": true, "draw": true, "erase": true, "still": true, "tuck": true, "go": true}

func (o *overlay) hear(a asked, in chan<- asked) {
	var l line
	if json.Unmarshal(a.line, &l) != nil || a.hands && !handsMay[l.Op] {
		return
	}
	s := o.scene
	s.catchUp(time.Since(o.last).Seconds())
	ack := func() {
		if l.ID != 0 {
			a.reply(map[string]any{"ack": l.ID})
		}
	}
	o.next = time.Now()
	switch l.Op {
	case "style":
		next := s.style
		if json.Unmarshal(a.line, &next) == nil {
			s.restyle(next)
		}
	case "cursor":
		var c cursorLine
		if json.Unmarshal(a.line, &c) == nil {
			c.Label = clip(c.Label, 120)
			s.cursor(c)
			o.landed = append(o.landed, ack)
			return
		}
	case "status":
		var next statusLine
		if json.Unmarshal(a.line, &next) == nil {
			next.Title, next.Detail, next.Say = clip(next.Title, 200), clip(next.Detail, 1200), clip(next.Say, 1200)
			s.setStatus(next)
			if len(s.outs) > 1 && (next.State == "listening" || !s.awake && !s.resting()) {
				go func() {
					body, _ := json.Marshal(map[string]string{"op": "screen", "output": focusedOutput()})
					in <- asked{line: body, reply: func(any) {}}
				}()
			}
		}
	case "screen":
		var at struct{ Output string }
		if json.Unmarshal(a.line, &at) == nil {
			s.beside(at.Output)
		}
	case "draw":
		var n noteLine
		if json.Unmarshal(a.line, &n) == nil {
			n.Text = clip(n.Text, 600)
			s.annotate(n)
		}
	case "erase":
		s.erase()
	case "still", "tuck":
		s.frozen = l.Op == "still"
		s.tucked = l.Op == "tuck"
		s.keep = l.Keep == "drawings"
		s.finish()
		o.tucked = time.Now()
		o.after = append(o.after, ack)
		return
	case "go":
		s.frozen, s.tucked = false, false
	case "demo":
		go demo(in, s.outs)
	}
	ack()
}

func clip(s string, most int) string {
	if r := []rune(s); len(r) > most {
		return string(r[:most-1]) + "…"
	}
	return s
}

func read(r io.Reader, in chan<- asked, reply func(any), hands bool) {
	lines := bufio.NewScanner(r)
	lines.Buffer(make([]byte, 64<<10), 1<<20)
	for lines.Scan() {
		in <- asked{append([]byte(nil), lines.Bytes()...), reply, hands}
	}
}

// socketPath is where the hands find the overlay.
func socketPath() string {
	if p := os.Getenv("ONI_VISION_SOCK"); p != "" {
		return p
	}
	if dir := os.Getenv("XDG_RUNTIME_DIR"); dir != "" {
		return filepath.Join(dir, "ryoni", "vision.sock")
	}
	return ""
}

func listen(in chan<- asked) (stop func()) {
	path := socketPath()
	if path == "" {
		return nil
	}
	_ = os.MkdirAll(filepath.Dir(path), 0o700)
	// a second Ryoni takes the socket over; the first keeps its own lines on stdin
	own := fmt.Sprintf("%s.%d", path, os.Getpid())
	_ = os.Remove(own)
	l, err := net.Listen("unix", own)
	if err != nil {
		return nil
	}
	l.(*net.UnixListener).SetUnlinkOnClose(false)
	if os.Chmod(own, 0o600) != nil || os.Rename(own, path) != nil {
		l.Close()
		os.Remove(own)
		return nil
	}
	mine, _ := os.Stat(path)
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			go func() {
				defer c.Close()
				var lock sync.Mutex
				read(c, in, func(v any) {
					body, _ := json.Marshal(v)
					lock.Lock()
					defer lock.Unlock()
					_ = c.SetWriteDeadline(time.Now().Add(time.Second))
					_, _ = c.Write(append(body, '\n'))
				}, true)
			}()
		}
	}()
	return func() {
		l.Close()
		if now, err := os.Stat(path); err == nil && mine != nil && os.SameFile(now, mine) {
			os.Remove(path)
		}
	}
}

// demo shows what a task looks like, for somebody choosing how Oni should look.
func demo(in chan<- asked, outs []outputInfo) {
	if len(outs) == 0 {
		return
	}
	o := outs[0]
	at := func(x, y float64) map[string]any {
		return map[string]any{"op": "cursor", "output": o.Name, "x": int(x * float64(o.Width)), "y": int(y * float64(o.Height))}
	}
	with := func(m map[string]any, more map[string]any) map[string]any {
		for k, v := range more {
			m[k] = v
		}
		return m
	}
	for _, step := range []struct {
		wait time.Duration
		line map[string]any
	}{
		{0, map[string]any{"op": "status", "state": "working", "title": "A quick look at Oni Vision", "detail": "Nothing is clicked", "progress": []int{0, 3}}},
		{900, with(at(.34, .36), map[string]any{"action": "click", "label": "Click", "box": []int{int(.34*float64(o.Width)) - 70, int(.36*float64(o.Height)) - 20, 140, 40}})},
		{1100, map[string]any{"op": "status", "state": "working", "title": "A quick look at Oni Vision", "detail": "Nothing is clicked", "progress": []int{1, 3}}},
		{0, with(at(.66, .3), map[string]any{"action": "type", "label": "Type"})},
		{1100, map[string]any{"op": "status", "state": "working", "title": "A quick look at Oni Vision", "detail": "Nothing is clicked", "progress": []int{2, 3}}},
		{0, with(at(.56, .56), map[string]any{"action": "ask", "label": "Send"})},
		{1200, map[string]any{"op": "status", "state": "done", "say": "This is how Oni looks while it works."}},
		{3600, map[string]any{"op": "status", "state": "idle"}},
	} {
		time.Sleep(step.wait * time.Millisecond)
		body, _ := json.Marshal(step.line)
		in <- asked{line: body, reply: func(any) {}}
	}
}
