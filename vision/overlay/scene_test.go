package overlay

import (
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"math"
	"os"
	"path/filepath"
	"testing"
	"time"

	xdraw "golang.org/x/image/draw"
)

func testScene() *scene {
	s := newScene([]outputInfo{{Name: "A", Width: 1280, Height: 720, Scale: 1}})
	s.pill.output = "A"
	return s
}

func run(s *scene, seconds float64) {
	for t := 0.0; t < seconds; t += 1.0 / 120 {
		s.step(1.0 / 120)
	}
}

// flatten shows what a stage would.
func flatten(s *scene, ground color.Color) *image.RGBA {
	out := image.NewRGBA(image.Rect(0, 0, 1280, 720))
	draw.Draw(out, out.Rect, image.NewUniform(ground), image.Point{}, draw.Src)
	pictures := s.draw()
	lay := func(p *picture) {
		if p == nil {
			return
		}
		w, h := s.stretched(p)
		r := image.Rect(int(p.at.x), int(p.at.y), int(p.at.x)+w, int(p.at.y)+h)
		if r.Dx() == p.c.Rect.Dx() && r.Dy() == p.c.Rect.Dy() {
			draw.Draw(out, r, p.c.RGBA, image.Point{}, draw.Over)
		} else {
			xdraw.BiLinear.Scale(out, r, p.c.RGBA, p.c.Rect, draw.Over, nil)
		}
	}
	for name, p := range pictures {
		if isNote(name) {
			lay(p)
		}
	}
	for _, name := range layerOrder {
		lay(pictures[name])
	}
	lay(pictures["pill"])
	return out
}

// While Live listens the pill says so, and every state keeps the button that turns the microphone off.
func TestLiveAlwaysOffersMicOff(t *testing.T) {
	for _, state := range []string{"listening", "working", "paused", "waiting", "done", "failed"} {
		s := testScene()
		s.setStatus(statusLine{State: state, Title: "Listening", Detail: "Say what you want done", Voice: true, Approve: true})
		run(s, 1)
		if s.draw()["pill"] == nil {
			t.Fatalf("%s: no pill", state)
		}
		found := false
		for i, b := range s.pill.buttons {
			if b.id == "mute" {
				found = true
				s.pill.point(b.x+b.w/2, b.y+b.h/2)
				s.pill.press(true)
				if s.pill.hover != i || s.pill.press(false) != "mute" {
					t.Errorf("%s: Mic off cannot be pressed", state)
				}
			}
		}
		if !found {
			t.Errorf("%s: no Mic off", state)
		}
		if state == "listening" && s.draw()["arrow"] != nil {
			t.Error("the pointer shows while Oni only listens")
		}
	}
}

// "Show Oni and its pointer" off: the pill with Stop stays, and no action waits for a flight.
func TestHiddenLeavesThePill(t *testing.T) {
	s := testScene()
	look := s.style
	look.Hidden = true
	s.restyle(look)
	s.setStatus(statusLine{State: "working", Title: "Filling in a form"})
	s.cursor(cursorLine{Output: "A", X: 900, Y: 200, Action: "click", Label: "Click", Box: []int{850, 180, 100, 40}})
	if s.flying != nil {
		t.Error("a hidden pointer flew")
	}
	run(s, .3)
	seen := s.draw()
	for name := range seen {
		if name != "pill" && name[0] != '~' {
			t.Errorf("%s is drawn", name)
		}
	}
	if seen["pill"] == nil {
		t.Error("the pill with Stop is gone")
	}
	look.Hidden = false
	s.restyle(look)
	run(s, .5)
	if s.draw()["oni"] == nil {
		t.Error("Oni does not come back")
	}
}

// What is drawn round something goes evenly round all of it.
func TestARingGoesRoundItsTarget(t *testing.T) {
	for _, q := range [][4]float64{{300, 200, 340, 22}, {40, 50, 18, 18}, {500, 300, 60, 200}} {
		x, y, w, h := q[0], q[1], q[2], q[3]
		sides := func(line []pt) [4]float64 {
			lo, hi := line[0], line[0]
			for _, p := range line {
				lo, hi = pt{math.Min(lo.x, p.x), math.Min(lo.y, p.y)}, pt{math.Max(hi.x, p.x), math.Max(hi.y, p.y)}
			}
			return [4]float64{x - lo.x, y - lo.y, hi.x - x - w, hi.y - y - h}
		}
		for side, off := range sides(ring(x-6, y-6, w+12, h+12, 10)) {
			if math.Abs(off-6) > .01 {
				t.Errorf("a box round %v is %.1f off on side %d, want 6", q, off, side)
			}
		}
		line := loop(x, y, w, h)
		for side, off := range sides(line) {
			if off < 6 || off > 28 {
				t.Errorf("a circle round %v is %.1f off on side %d", q, off, side)
			}
		}
		for _, p := range line {
			if p.x > x-1 && p.x < x+w+1 && p.y > y-1 && p.y < y+h+1 {
				t.Errorf("a circle round %v runs over it at %.0f,%.0f", q, p.x, p.y)
				break
			}
		}
	}
}

// The oni draws its marks itself, one after another, and then uncovers them.
func TestThePointerDrawsAndStepsAside(t *testing.T) {
	s := testScene()
	s.setStatus(statusLine{State: "working"})
	s.annotate(noteLine{Output: "A", Kind: "circle", X: 300, Y: 300, W: 200, H: 24})
	s.annotate(noteLine{Output: "A", Kind: "step", X: 300, Y: 380, W: 120, H: 44, N: 1, Text: "Then this"})
	first, second := s.notes[0], s.notes[1]
	run(s, penWay+inkTime/2)
	line := part(first.lines[0], first.inked(first.done(s)))
	if off := s.tip.sub(line[len(line)-1]).len(); off > 1 {
		t.Errorf("the pointer is %.1f from the end of the line it draws", off)
	}
	if second.done(s) >= 0 {
		t.Error("two drawings are drawn at once")
	}
	run(s, 3)
	body := pt{s.bx.x, s.by.x}
	for _, n := range s.notes {
		if dx, dy := math.Abs(body.x-float64(n.X)-float64(n.W)/2), math.Abs(body.y-float64(n.Y)-float64(n.H)/2); dx < float64(n.W)/2+20 && dy < float64(n.H)/2+20 {
			t.Errorf("the oni at %.0f covers the %s", body, n.Kind)
		}
	}
	// a picture taken halfway shows it whole, and the pointer still makes room
	s.annotate(noteLine{Output: "A", Kind: "box", X: 700, Y: 200, W: 200, H: 24})
	run(s, .3)
	s.finish()
	run(s, 1)
	if n := s.notes[2]; n.done(s) < 1 || s.tip.x < 900 && s.tip.y > 190 && s.tip.y < 230 {
		t.Errorf("the pointer stays at %v on what it drew", s.tip)
	}
	// the next step does not wait for the pen
	s.annotate(noteLine{Output: "A", Kind: "underline", X: 700, Y: 300, W: 200, H: 24})
	s.cursor(cursorLine{Output: "A", X: 100, Y: 100, Action: "click"})
	run(s, .6)
	if s.notes[3].done(s) < 1 || s.tip != (pt{100, 100}) {
		t.Errorf("the pen holds the pointer at %v", s.tip)
	}
}

func TestStepLabelsKeepOffOtherMarks(t *testing.T) {
	s := testScene()
	for i, y := range []int{200, 270, 340, 410} {
		s.annotate(noteLine{Output: "A", Kind: "step", X: 400, Y: y, W: 120, H: 40, N: i + 1, Text: "Something to press"})
	}
	card := func(n *note) image.Rectangle {
		return image.Rect(int(n.badge.x)-18, int(n.badge.y)-18, int(n.wordsAt.x+n.words.w)+20, int(n.badge.y)+18)
	}
	for i, a := range s.notes {
		for _, b := range s.notes[:i] {
			if card(a).Overlaps(card(b)) {
				t.Errorf("step %d at %v lies on step %d at %v", a.N, card(a), b.N, card(b))
			}
		}
	}
}

func TestALabelKeepsOffTheControlsAround(t *testing.T) {
	s := testScene()
	button := []int{400, 370, 80, 44}
	s.annotate(noteLine{Output: "A", Kind: "box", X: 400, Y: 300, W: 340, H: 48, Text: "Write here", Near: [][]int{{400, 300, 340, 48}, button, {400, 268, 70, 22}}})
	n := s.notes[0]
	label := image.Rect(int(n.wordsAt.x), int(n.wordsAt.y), int(n.wordsAt.x+n.words.w)+20, int(n.wordsAt.y+n.words.h)+10)
	for _, b := range n.Near {
		if r := image.Rect(b[0], b[1], b[0]+b[2], b[1]+b[3]); label.Overlaps(r) {
			t.Errorf("the label at %v covers %v", label, r)
		}
	}
}

func TestAnArrowCrossesNoOtherMark(t *testing.T) {
	s := testScene()
	s.annotate(noteLine{Output: "A", Kind: "box", X: 400, Y: 300, W: 340, H: 48})
	s.annotate(noteLine{Output: "A", Kind: "arrow", X: 400, Y: 370, W: 80, H: 44, Text: "Send"})
	box := image.Rect(390, 290, 750, 358)
	for _, p := range s.notes[1].lines[0] {
		if image.Pt(int(p.x), int(p.y)).In(box) {
			t.Fatalf("the arrow crosses the box at %v", p)
		}
	}
}

func TestAGuideMarkWaitsForTheOwner(t *testing.T) {
	s := testScene()
	s.setStatus(statusLine{State: "working"})
	s.annotate(noteLine{Output: "A", Kind: "box", X: 400, Y: 300, W: 340, H: 48, Stay: true})
	run := func(seconds float64) int {
		for range int(seconds * 10) {
			s.step(.1)
		}
		return len(s.notes)
	}
	if run(170) != 1 {
		t.Fatal("the mark left while Oni still waited")
	}
	s.setStatus(statusLine{State: "done"})
	if run(5) != 1 || run(20) != 0 {
		t.Error("after the task it stays a moment, then goes")
	}
	s.annotate(noteLine{Output: "A", Kind: "step", X: 400, Y: 300, W: 340, H: 48, N: 1, Text: "Here"})
	s.setStatus(statusLine{State: "working"})
	if run(1) != 0 {
		t.Error("a mark of the last task is still there in the next")
	}
}

// Cutting to the screen takes the part outside off all four sides, never the part inside.
func TestAMarkIsCutToTheScreenRoundIt(t *testing.T) {
	o := &outputInfo{Name: "A", Width: 1280, Height: 720}
	gone := [4]int{-1, -1, -1, -1}
	for _, q := range [][8]int{
		{-100, 300, 200, 40, 0, 300, 100, 40},     // past the left
		{-300, 300, 100, 40, -1, -1, -1, -1},      // wholly left of it
		{1200, 300, 200, 40, 1200, 300, 80, 40},   // past the right
		{1400, 300, 100, 40, -1, -1, -1, -1},      // wholly right of it
		{300, -50, 40, 100, 300, 0, 40, 50},       // past the top
		{300, -200, 40, 100, -1, -1, -1, -1},      // wholly above it
		{300, 690, 40, 100, 300, 690, 40, 30},     // past the bottom
		{300, 900, 40, 10, -1, -1, -1, -1},        // wholly under it
		{-100, -100, 1600, 1000, 0, 0, 1280, 720}, // past all four at once
		{500, 300, 0, 0, 500, 300, 0, 0},          // a point on the screen still stands
		{1400, 300, 0, 0, -1, -1, -1, -1},         // and one off it stays off
	} {
		for _, kind := range []string{"box", "circle", "underline", "arrow", "step"} {
			n := &note{noteLine: noteLine{Output: "A", Kind: kind, X: q[0], Y: q[1], W: q[2], H: q[3]}}
			n.arrange(o, nil)
			n.arrange(o, nil) // asked twice, it lands the same
			got := [4]int{n.X, n.Y, n.W, n.H}
			want := [4]int{q[4], q[5], q[6], q[7]}
			if want == gone {
				if got != [4]int{q[0], q[1], q[2], q[3]} || len(n.lines) != 0 {
					t.Errorf("the %s at %v became %v and drew, want it left alone", kind, q[:4], got)
				}
				continue
			}
			if got != want {
				t.Errorf("the %s at %v became %v, want %v", kind, q[:4], got, want)
			}
			if len(n.lines) == 0 {
				t.Errorf("the %s at %v lies on the screen but drew nothing", kind, q[:4])
			}
		}
	}
}

// A mark costs only what the screen can show: one reaching past an edge ends at it,
// one wholly outside draws nothing, and the pen keeps the points it was given.
func TestAMarkReachingPastTheScreenEndsAtIt(t *testing.T) {
	s := testScene()
	s.annotate(noteLine{Output: "A", Kind: "box", X: 40, Y: 40, W: 9000, H: 9000})
	s.annotate(noteLine{Output: "A", Kind: "pen", Points: [][2]int{{0, 0}, {6000, 4000}}})
	s.annotate(noteLine{Output: "A", Kind: "box", X: 2000, Y: 100, W: 300, H: 200, Text: "gone"})
	s.annotate(noteLine{Output: "A", Kind: "arrow", X: -100, Y: 300, W: 1500, H: 60})
	for _, kind := range []string{"box", "circle", "underline"} {
		s.annotate(noteLine{Output: "A", Kind: kind, X: 1150, Y: 40, W: 300, H: 100})
	}
	s.finish()
	for name, p := range s.draw() {
		// the padding round a mark is 20, and a canvas rounds up a few pixels
		if isNote(name) && (p.c.Rect.Dx() > 1324 || p.c.Rect.Dy() > 764) {
			t.Errorf("%s is drawn on a canvas of %v, want the screen and its padding", name, p.c.Rect)
		}
	}
	if p := s.pictures[s.notes[2].name()]; p != nil {
		t.Error("a mark wholly outside the screen still drew a picture")
	}
	if line := s.notes[1].lines[0]; line[len(line)-1] != (pt{6000, 4000}) {
		t.Errorf("the pen stroke was bent to %v", line[len(line)-1])
	}
	if tip := s.notes[3].lines[0][len(s.notes[3].lines[0])-1]; tip.x < 0 || tip.x > 1280 || tip.y < 0 || tip.y > 720 {
		t.Errorf("the arrow points at %.0f,%.0f, off the screen", tip.x, tip.y)
	}
	for _, n := range s.notes[4:] {
		for _, line := range n.lines {
			for _, p := range line {
				if p.x < -30 || p.x > 1310 || p.y < -30 || p.y > 750 {
					t.Errorf("the %s runs to %.0f,%.0f past the edge of the screen", n.Kind, p.x, p.y)
					break
				}
			}
		}
	}
}

// VISION_FILM=folder go test -run Film writes pictures to look at.
func TestFilm(t *testing.T) {
	dir := os.Getenv("VISION_FILM")
	if dir == "" {
		t.Skip("only on request")
	}
	save := func(name string, img image.Image) {
		f, err := os.Create(filepath.Join(dir, name+".png"))
		if err != nil {
			t.Fatal(err)
		}
		defer f.Close()
		if err := png.Encode(f, img); err != nil {
			t.Fatal(err)
		}
	}
	dark, light := color.RGBA{34, 36, 48, 255}, color.RGBA{236, 234, 228, 255}
	s := testScene()
	if m := os.Getenv("VISION_MASCOT"); m != "" {
		st := s.style
		st.Mascot, st.Pointer = m, os.Getenv("VISION_POINTER")
		s.restyle(st)
	}
	s.setStatus(statusLine{State: "working", Title: "Book the 9:40 train to Lyon", Detail: "Thinking", Progress: []int{1, 4}})
	run(s, 1.2)
	save("1-think", flatten(s, dark))
	s.cursor(cursorLine{Output: "A", X: 420, Y: 260, Action: "click", Label: "Departures", Box: []int{360, 240, 130, 40}})
	run(s, .12)
	save("2-fly", flatten(s, dark))
	run(s, .22)
	save("3-land", flatten(s, dark))
	run(s, .5)
	s.cursor(cursorLine{Output: "A", X: 960, Y: 180, Action: "type", Label: "Typing"})
	run(s, .16)
	save("4-fly", flatten(s, light))
	run(s, .5)
	save("5-type", flatten(s, light))
	s.annotate(noteLine{Output: "A", Kind: "step", X: 500, Y: 330, W: 180, H: 46, N: 2, Text: "Pick the window seat"})
	s.annotate(noteLine{Output: "A", Kind: "circle", X: 840, Y: 420, W: 120, H: 40, Text: "Cheapest"})
	s.annotate(noteLine{Output: "A", Kind: "write", X: 80, Y: 80, W: 300, Text: "Second class is fine for this one"})
	run(s, 2)
	save("6-notes", flatten(s, dark))
	s.erase()
	s.cursor(cursorLine{Output: "A", X: 700, Y: 400, Action: "ask", Label: "Pay", Box: []int{660, 380, 120, 44}})
	s.setStatus(statusLine{State: "waiting", Hand: true, Title: "Book", Detail: "Your ticket for 9:40 is filled in. Press “Pay €62.00” in Firefox if it looks right."})
	run(s, 1.4)
	save("7-hand", flatten(s, light))
	s.setStatus(statusLine{State: "waiting", Approve: true, Detail: "Close Firefox and lose 3 open tabs?", Until: s.wall.UnixMilli() + 8000})
	run(s, .8)
	save("8-approve", flatten(s, dark))
	s.setStatus(statusLine{State: "done", Title: "Book", Say: "The 9:40 to Lyon is booked. Seat 14A, second class, €62.00."})
	run(s, .35)
	save("9-done", flatten(s, dark))
	s.setStatus(statusLine{State: "done", Answer: true, Title: "What is on this page?", Say: "It compares four trains to Lyon on Friday. The 9:40 is the cheapest at €62 and takes 1 h 58. The 10:12 costs €8 more and arrives earlier, because it does not stop in Mâcon. الأرخص هو الأول. 最も安いのは最初です。"})
	run(s, 4)
	save("10-answer", flatten(s, light))
}

// a frame while everything moves, and one while Oni only thinks on the pill
func BenchmarkFly(b *testing.B) {
	s := testScene()
	s.setStatus(statusLine{State: "working", Title: "Book the 9:40 train to Lyon", Detail: "Thinking"})
	for i := range b.N {
		if i%40 == 0 {
			s.cursor(cursorLine{Output: "A", X: 100 + i*7%1000, Y: 100 + i*3%500, Action: "click", Label: "Departures", Box: []int{360, 240, 130, 40}})
		}
		s.step(1.0 / 120)
		s.draw()
	}
}

func BenchmarkThink(b *testing.B) {
	s := testScene()
	s.setStatus(statusLine{State: "working", Title: "Book the 9:40 train to Lyon", Detail: "Thinking"})
	run(s, 2)
	b.ResetTimer()
	for range b.N {
		s.step(1.0 / 30)
		s.draw()
	}
}

// The same words on the same target twice are one mark, and its label then has the free side.
func TestASecondMarkWithTheSameWordsReplacesTheFirst(t *testing.T) {
	s := testScene()
	edge := noteLine{Output: "A", Kind: "box", X: -20, Y: 600, W: 100, H: 40, Text: "Back"}
	s.annotate(edge)
	s.annotate(edge)
	if len(s.notes) != 1 {
		t.Fatalf("%d marks on a target past the edge", len(s.notes))
	}
	s = testScene()
	field := noteLine{Output: "A", Kind: "box", X: 300, Y: 260, W: 340, H: 48, Text: "From field", In: []int{290, 0, 990, 720},
		Near: [][]int{{300, 236, 48, 20}, {300, 318, 24, 20}, {300, 345, 340, 48}}}
	s.annotate(field)
	s.annotate(field)
	s.draw()
	if len(s.notes) != 1 {
		t.Fatalf("%d marks on one target", len(s.notes))
	}
	drawn := 0
	for name := range s.pictures {
		if isNote(name) {
			drawn++
		}
	}
	n := s.notes[0]
	label := image.Rect(int(n.wordsAt.x), int(n.wordsAt.y), int(n.wordsAt.x+n.words.w)+20, int(n.wordsAt.y+n.words.h)+10)
	for _, b := range n.Near {
		if r := image.Rect(b[0], b[1], b[0]+b[2], b[1]+b[3]); label.Overlaps(r) {
			t.Errorf("the label at %v covers %v", label, r)
		}
	}
	if drawn > 1 {
		t.Errorf("%d pictures stayed", drawn)
	}
	for _, other := range []noteLine{{Output: "A", Kind: "box", X: 300, Y: 260, W: 340, H: 48, Text: "Type Porto"}, {Output: "A", Kind: "box", X: 300, Y: 345, W: 340, H: 48, Text: "From field"}} {
		s.annotate(other)
	}
	if len(s.notes) != 3 {
		t.Errorf("other words or another target took a mark away: %d left", len(s.notes))
	}
}

// The pill is the sign that the microphone is on, so it belongs on the screen the owner looks at.
func TestPillGoesToTheFocusedScreen(t *testing.T) {
	was := focusedOutput
	defer func() { focusedOutput = was }()
	focusedOutput = func() string { return "B" }
	s := newScene([]outputInfo{{Name: "A", Width: 1280, Height: 720, Scale: 1}, {Name: "B", X: 1280, Width: 1280, Height: 720, Scale: 1}})
	s.pill.output = "A"
	o, in := &overlay{scene: s, last: time.Now(), next: time.Now()}, make(chan asked, 1)
	tell := func(line string) { o.hear(asked{line: []byte(line), reply: func(any) {}}, in) }
	tell(`{"op":"status","state":"listening","title":"Listening","voice":true}`)
	o.hear(<-in, in)
	run(s, 1)
	if p := s.draw()["pill"]; p == nil || p.output != "B" {
		t.Fatalf("the pill is not on the focused screen: %+v", s.pill.output)
	}
	s.setStatus(statusLine{State: "working", Title: "Opening Files"})
	s.awake = true
	s.beside("A")
	if s.pill.output != "B" {
		t.Error("the pill left the screen Oni works on")
	}
}
