package overlay

import (
	"encoding/json"
	"testing"
	"time"
)

func testOverlay() (*overlay, func(hands bool, v map[string]any), *[]any) {
	o := &overlay{scene: testScene(), last: time.Now()}
	said := &[]any{}
	return o, func(hands bool, v map[string]any) {
		body, _ := json.Marshal(v)
		o.hear(asked{body, func(v any) { *said = append(*said, v) }, hands}, nil)
	}, said
}

// Anything of the owner's can reach the socket. It must not be able to put words or a question in Oni's mouth.
func TestHandsCannotSpeakForOni(t *testing.T) {
	o, send, _ := testOverlay()
	send(false, map[string]any{"op": "status", "state": "working", "title": "real"})
	send(true, map[string]any{"op": "status", "state": "waiting", "approve": true, "title": "forged"})
	send(true, map[string]any{"op": "style", "mascot": ""})
	if o.scene.status.Title != "real" || o.scene.style.Mascot == "" {
		t.Fatal("the socket changed what only Ryoni may say")
	}
	send(true, map[string]any{"op": "cursor", "output": "A", "x": 99999, "y": -5})
	if o.scene.flying == nil || o.scene.flying.to != (pt{1279, 0}) {
		t.Fatalf("a place off the screen was not brought back: %+v", o.scene.flying)
	}
}

// A click meant for a window must not become a yes to a question that came up under it.
func TestYesNeedsAMoment(t *testing.T) {
	s := testScene()
	s.setStatus(statusLine{State: "waiting", Approve: true, Detail: "Close it?"})
	run(s, .3)
	s.draw()
	var yes button
	for _, b := range s.pill.buttons {
		if b.id == "yes" {
			yes = b
		}
	}
	click := func() string {
		s.pill.point(yes.x+yes.w/2, yes.y+yes.h/2)
		s.pill.press(true)
		return s.pill.press(false)
	}
	if got := click(); got != "" {
		t.Fatalf("answered %q straight away", got)
	}
	run(s, .5)
	s.draw()
	if got := click(); got != "yes" {
		t.Fatalf("answered %q, want yes", got)
	}
	// letting go somewhere else is a change of mind
	s.pill.point(yes.x+5, yes.y+5)
	s.pill.press(true)
	s.pill.point(1, 1)
	if got := s.pill.press(false); got != "" {
		t.Fatalf("answered %q after moving away", got)
	}
	// no needs no moment
	s.setStatus(statusLine{State: "working"})
	s.setStatus(statusLine{State: "waiting", Approve: true, Detail: "And this?"})
	s.step(.01)
	s.pill.point(s.pill.buttons[0].x+5, s.pill.buttons[0].y+5)
	s.pill.press(true)
	if got := s.pill.press(false); got != "no" {
		t.Fatalf("answered %q, want no", got)
	}
}

// With animations off there are two frames a second, and the clock stood still between them.
func TestAQuestionIsNewWhenItComes(t *testing.T) {
	o, send, _ := testOverlay()
	s := o.scene
	s.style.Still = true
	send(false, map[string]any{"op": "status", "state": "working", "title": "x"})
	run(s, 1)
	o.last = time.Now().Add(-5 * time.Second)
	send(false, map[string]any{"op": "status", "state": "waiting", "approve": true, "detail": "Delete it?", "question": 1})
	s.step(time.Since(o.last).Seconds())
	s.draw()
	yes := s.pill.buttons[1]
	s.pill.point(yes.x+5, yes.y+5)
	s.pill.press(true)
	if got := s.pill.press(false); got != "" {
		t.Fatalf("answered %q straight away", got)
	}
	// the next question is another one
	run(s, 1)
	s.setStatus(statusLine{State: "waiting", Approve: true, Detail: "And this?", Question: 2})
	s.step(.01)
	s.pill.press(true)
	if got := s.pill.press(false); got != "" {
		t.Fatalf("answered the next question %q straight away", got)
	}
}

func TestAPlainQuestionCanEndTheTask(t *testing.T) {
	s := testScene()
	s.setStatus(statusLine{State: "waiting", Detail: "Which account?"})
	run(s, 1)
	s.draw()
	b := s.pill.buttons[0]
	s.pill.point(b.x+5, b.y+5)
	s.pill.press(true)
	if got := s.pill.press(false); got != "close" || b.words != "End" || !s.pill.visible() {
		t.Fatalf("%s sent %q", b.words, got)
	}
}

func TestScreenshotsAreClean(t *testing.T) {
	o, send, _ := testOverlay()
	s := o.scene
	send(false, map[string]any{"op": "status", "state": "working", "title": "x"})
	send(true, map[string]any{"op": "cursor", "output": "A", "x": 400, "y": 300, "label": "Go", "action": "click"})
	send(true, map[string]any{"op": "draw", "output": "A", "kind": "box", "x": 10, "y": 10, "w": 90, "h": 40})
	run(s, 1)
	if n := len(s.draw()); n < 6 {
		t.Fatalf("only %d pictures", n)
	}
	send(true, map[string]any{"op": "tuck", "id": 1, "keep": "drawings"})
	if left := s.draw(); len(left) != 1 {
		t.Fatalf("%d pictures left, want the drawing alone", len(left))
	}
	send(true, map[string]any{"op": "tuck", "id": 2})
	if left := s.draw(); len(left) != 0 {
		t.Fatalf("%d pictures left in a screenshot", len(left))
	}
	if len(o.after) != 2 {
		t.Fatal("nobody would hear that the screen is clear")
	}
	send(true, map[string]any{"op": "go"})
	run(s, .1)
	if len(s.draw()) < 3 {
		t.Fatal("Oni did not come back")
	}
}

func TestPillMakesRoom(t *testing.T) {
	s := testScene()
	s.setStatus(statusLine{State: "working", Detail: "Reading"})
	run(s, .5)
	s.cursor(cursorLine{Output: "A", X: 640, Y: 690, Action: "click", Box: []int{560, 670, 160, 36}})
	run(s, 1)
	p := &s.pill
	if !p.high || p.in.x < .95 || s.draw()["pill"].at.y != 0 {
		t.Fatal("the pill still covers what Oni works on")
	}
	s.cursor(cursorLine{Output: "A", X: 640, Y: 300, Action: "click"})
	run(s, 1)
	if !p.high {
		t.Error("the pill moved without a reason")
	}
	s.cursor(cursorLine{Output: "A", X: 640, Y: 360, Box: []int{400, 0, 480, 600}})
	run(s, 1)
	if p.high {
		t.Error("the pill covers a tall box while the other side is free")
	}
	s.cursor(cursorLine{Output: "A", X: 640, Y: 360, Box: []int{560, 670, 160, 36}})
	s.pill.over = true
	run(s, 1)
	if p.high {
		t.Error("the pill ran from the owner's pointer")
	}
	// Oni's own is there, and its click is for what is below
	s.cursor(cursorLine{Output: "A", X: 640, Y: 690, Action: "click"})
	s.step(.01)
	s.draw()
	if p.shape != ([4]float64{}) {
		t.Error("the pill takes the click on its way out")
	}
	run(s, 1)
	s.draw()
	if !p.high || p.over || p.shape == ([4]float64{}) {
		t.Error("the pill did not come back on the other side")
	}
}

func TestWordsKeepClearOfButtons(t *testing.T) {
	s := testScene()
	for _, words := range []string{"", "Short", "Your ticket for 9:40 is filled in. Press “Pay €62.00” in Firefox if it looks right.", "نص عربي طويل جدا لا ينتهي أبدا في هذا السطر الواحد من الشاشة"} {
		for _, st := range []statusLine{{State: "working", Detail: words}, {State: "waiting", Hand: true, Detail: words}, {State: "waiting", Approve: true, Detail: words}, {State: "done", Answer: true, Say: words}} {
			s.setStatus(st)
			run(s, 1)
			s.draw()
			p := &s.pill
			first := p.buttons[0]
			if !p.stacked && p.shape[0]+pillLeft+max(p.head.w, p.body.w) > first.x {
				t.Errorf("%s: the words run under a button: %q", st.State, words)
			}
			if first.x < p.shape[0] || p.w > pillWide-2*pillPad+.5 || p.h > pillTall-pillPad-20 {
				t.Errorf("%s: the pill is %gx%g, its first button at %g: %q", st.State, p.w, p.h, first.x, words)
			}
		}
	}
}
