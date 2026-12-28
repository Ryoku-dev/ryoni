package overlay

import (
	"image/draw"
	"math"
	"strconv"
	"strings"
)

// The pill says what Oni does, always with Stop in the same place, and asks
// what only the owner can answer. The oni waits on it until there is somewhere to point.

type button struct {
	id, words  string
	main       bool
	x, y, w, h float64 // on the pill's picture
	in         spring  // under the pointer
}

type pill struct {
	scene   *scene
	output  string
	high    bool // at the top of the output, not the bottom
	next    bool // the side it belongs on; it leaves before it comes back there
	changed bool
	buttons []button
	w, h    float64 // of the pill itself; the picture has room around it
	wide    spring
	tall    spring
	in      spring
	seat    spring // the oni sits on it
	at      float64
	hover   int
	over    bool
	down    int
	closed  bool
	shape   [4]float64 // x, y, w, h on the picture, for clicks
	head    para
	body    para
	stacked bool // the buttons have a row of their own
	changes int  // counts what a kept picture does not show yet
	kept    *canvas
	keptKey [8]float64
	bar     spring
	said    [2]string  // the two lines it shows
	saidAt  [2]float64 // and since when
	left    int64      // seconds until a question turns into a no
}

const (
	pillPad  = 26.0
	pillWide = 580.0
	pillTall = 300.0
	pillLeft = 70.0 // where the words start
	// a click meant for the window below must not answer a question that just came up
	settle = .6
)

func (p *pill) visible() bool {
	st := p.scene.status.State
	if p.closed || st == "" || st == "idle" {
		return false
	}
	age := p.scene.now - p.at
	if p.over {
		return true
	}
	switch st {
	case "done":
		words := float64(len(strings.Fields(p.scene.status.Say + p.scene.status.Detail)))
		if p.scene.status.Answer {
			return age < math.Max(20, 8+words*.6)
		}
		return age < math.Max(6, 3+words*.35)
	case "failed":
		return age < 20
	}
	return true
}

// compose says which words and buttons belong to the state.
func (p *pill) compose() {
	s := p.scene
	st := s.status
	head, body := st.Title, st.Detail
	if st.Say != "" {
		body = st.Say
	}
	var b []button
	switch st.State {
	case "working":
		b = []button{{id: "stop", words: "Stop"}}
	case "listening":
	case "paused":
		if body == "" {
			body = "Paused"
		}
		b = []button{{id: "close", words: "End"}, {id: "continue", words: "Continue", main: true}}
	case "waiting":
		head, body = "Oni asks", st.Detail
		no := "No"
		if st.Until > 0 {
			if left := int(math.Ceil(float64(st.Until-s.wall.UnixMilli()) / 1000)); left > 0 {
				no = "No (" + strconv.Itoa(left) + ")"
			}
		}
		switch {
		case st.Hand:
			head = "Your turn"
			b = []button{{id: "no", words: "Leave it"}, {id: "done", words: "I did it", main: true}}
		case st.Approve:
			head = "May I?"
			b = []button{{id: "no", words: no}, {id: "yes", words: "Yes, go on", main: true}}
		default:
			b = []button{{id: "close", words: "End"}, {id: "answer", words: "Answer", main: true}}
		}
	case "done":
		head = "Done"
		b = []button{{id: "close", words: "Close"}}
		if st.Answer {
			head = st.Title
			b = []button{{id: "close", words: "Close"}, {id: "copy", words: "Copy", main: true}}
		}
	case "failed":
		head = "That did not work"
		b = []button{{id: "close", words: "Close"}}
	}
	if st.Voice {
		b = append([]button{{id: "mute", words: "Mic off"}}, b...)
	}
	for i := range b {
		for _, old := range p.buttons {
			if old.id == b[i].id {
				b[i].in = old.in
			}
		}
	}
	lines := 1
	if st.State == "waiting" || st.State == "failed" {
		lines = 4
	} else if st.State == "done" {
		lines = 3
		if st.Answer {
			lines = 7
		}
	} else if st.Say != "" {
		lines = 2
	}
	p.buttons = b
	for i, words := range []string{head, body} {
		if words != p.said[i] {
			p.said[i], p.saidAt[i] = words, s.now
		}
	}
	p.head = layout(head, 13.5, strong, 340, 1)
	p.body = layout(body, 13, regular, 380, lines)
	side := 0.0
	for i := range b {
		b[i].w, b[i].h = layout(b[i].words, 13, strong, 200, 1).w+28, 34
		if b[i].id == "stop" || b[i].id == "mute" {
			b[i].w += 16
		}
		side += b[i].w + 8
	}
	text := math.Max(p.head.w, p.body.w)
	p.h = math.Max(54, p.head.leading+p.body.h+20)
	p.w = pillLeft + text + 18 + side + 4
	p.stacked = len(p.body.lines) > 2 || p.w > pillWide-2*pillPad
	if p.stacked {
		p.w, p.h = pillLeft+math.Max(text, side)+22, p.h+44
	}
	p.changes++
}

// covers says how much the pill would be in the way on that side: 2 over the
// pointer, where its own clicks would hit the pill, 1 over the rest of what Oni works on or has drawn.
func (p *pill) covers(high bool) int {
	s := p.scene
	o := s.out(p.output)
	if o == nil {
		return 0
	}
	const room = 20
	wide := math.Max(p.w, 380) + 2*room // one that grew and shrank with its words would change sides with them
	x, y, h := (float64(o.Width)-wide)/2, 0.0, pillPad+p.h+room
	if !high {
		y = float64(o.Height) - h
	}
	hit := func(q []float64) bool {
		return len(q) == 4 && q[0] < x+wide && q[0]+q[2] > x && q[1] < y+h && q[1]+q[3] > y
	}
	if hit(s.aim) {
		return 2
	}
	if hit(s.work) {
		return 1
	}
	for _, n := range s.notes {
		if n.Output == p.output && hit([]float64{float64(n.X), float64(n.Y), float64(n.W), float64(n.H)}) {
			return 1
		}
	}
	return 0
}

// leaving says it is on its way out, and no click is meant for it any more.
func (p *pill) leaving() bool { return p.next != p.high || !p.visible() }

func (p *pill) step(dt float64) (moving bool) {
	s := p.scene
	if p.changed {
		p.changed = false
		if p.at < s.statusAt || s.status.State != "" && p.in.x < .01 {
			p.at, p.closed = s.statusAt, false
		}
		p.compose()
	}
	if s.status.Until > 0 && s.status.State == "waiting" {
		if left := (s.status.Until - s.wall.UnixMilli() + 999) / 1000; left != p.left {
			p.left = left
			p.compose()
		}
	}
	if st := s.status.State; (st == "working" || st == "waiting") && p.next == p.high {
		// a pointer on it is the owner's, unless Oni's own has just gone there
		if here := p.covers(p.high); here > p.covers(!p.high) && (here == 2 || !p.over) {
			p.next = !p.high
		}
	}
	if p.next != p.high && p.in.x < .01 {
		p.high = p.next
		p.leave()
		if s.status.State == "waiting" {
			p.at = s.now
		}
	}
	want := 0.0
	if p.visible() && p.next == p.high {
		want = 1
	}
	if p.in.x < .01 {
		p.wide, p.tall = spring{x: p.w}, spring{x: p.h}
	}
	soft := !s.style.Still
	if soft {
		p.in.to(want, 300, 27, dt)
		p.wide.to(p.w, 380, 32, dt)
		p.tall.to(p.h, 380, 32, dt)
	} else {
		p.in, p.wide, p.tall = spring{x: want}, spring{x: p.w}, spring{x: p.h}
	}
	seat := 1.0
	if s.show.x > .3 {
		seat = 0
	}
	p.seat.to(seat, 240, 20, dt)
	bar := 0.0
	if pr := s.status.Progress; len(pr) == 2 && pr[1] > 0 {
		bar = float64(pr[0]) / float64(pr[1])
	}
	if soft && bar > 0 {
		p.bar.to(bar, 90, 19, dt)
	} else {
		p.bar = spring{x: bar}
	}
	moving = !p.bar.rests(bar) || p.fresh(0)+p.fresh(1) < 2 || !p.in.rests(want) || math.Abs(p.wide.x-p.w) > .2 || math.Abs(p.tall.x-p.h) > .2 || !p.seat.rests(seat) || p.next != p.high
	for i := range p.buttons {
		on := 0.0
		if p.over && p.hover == i {
			on = 1
		}
		p.buttons[i].in.to(on, 500, 42, dt)
		moving = moving || !p.buttons[i].in.rests(on)
	}
	return moving
}

func (p *pill) draw() {
	s := p.scene
	if p.in.x < .01 {
		delete(s.pictures, "pill")
		return
	}
	o := s.out(p.output)
	if o == nil {
		if len(s.outs) == 0 {
			return
		}
		o = &s.outs[0]
		p.output = o.Name
	}
	in := clamp(p.in.x, 0, 1)
	w, h := p.wide.x, p.tall.x
	x := (pillWide - w) / 2
	y, top := pillTall-pillPad-h+(1-p.in.x)*26, float64(o.Height)-pillTall
	if p.high {
		y, top = pillPad-(1-p.in.x)*26, 0
	}
	p.shape = [4]float64{x, y, w, h}
	if p.leaving() {
		p.shape = [4]float64{}
	}
	mark := s.art.glow
	switch s.status.State {
	case "waiting":
		mark = hex("#ffb42e")
	case "failed":
		mark = hex("#ff5470")
	case "done":
		mark = hex("#38c98b")
	case "paused":
		_, _, _, mark = s.tone()
	}
	lit := 0.0
	for i, b := range p.buttons {
		lit += b.in.x * float64(i+1)
	}
	key := [8]float64{math.Round(p.bar.x * 400), math.Round((p.fresh(0) + 2*p.fresh(1)) * 12), float64(p.changes), math.Round(w * 8), math.Round(h * 8), math.Round(p.in.x * 500), math.Round(lit*100)*100 + float64(p.down*10+p.hover), math.Round(p.ready()*20) + 100*o.Scale}
	if p.kept == nil || key != p.keptKey {
		p.kept, p.keptKey = newCanvas(pillWide, pillTall, o.Scale), key
		p.still(p.kept, x, y, w, h, mark)
	}
	c := newCanvas(pillWide, pillTall, o.Scale)
	copy(c.Pix, p.kept.Pix)
	// where the oni sits, or the state's own mark while it is out
	mid := pt{x + 37, y + math.Min(h, 74)/2}
	away := 1 - clamp(p.seat.x, 0, 1)
	if s.style.Mascot == "" {
		away = 1
	}
	if away > .02 {
		p.mark(c, mid, mark, away)
	}
	if away < .98 {
		side := 56.0 * cellSide / (cellSide - 2*cellMargin)
		s.paintOni(c, mid.add(pt{0, -7}), side*(.6+.4*clamp(p.seat.x, 0, 1.1)), 1-away, s.face())
	}
	c.dim(in)
	s.put("pill", o, c, pt{(float64(o.Width) - pillWide) / 2, top})
}

// fresh is how far a line's new words have come in.
func (p *pill) fresh(line int) float64 {
	if p.scene.style.Still {
		return 1
	}
	t := clamp((p.scene.now-p.saidAt[line])/.2, 0, 1)
	return 1 - (1-t)*(1-t)
}

// ready is how awake the button is that lets Oni go on: it wakes a moment after the question came.
func (p *pill) ready() float64 {
	if p.scene.status.State != "waiting" {
		return 1
	}
	return .45 + .55*clamp((p.scene.now-p.at)/settle, 0, 1)
}

// still is all of the pill that keeps its looks between two frames.
func (p *pill) still(c *canvas, x, y, w, h float64, mark rgba) {
	s := p.scene
	ground, edge, ink, quiet := s.tone()
	shape := (&path{}).rounded(x, y, w, h, 22)
	c.shadow(shape, 20, 7, rgba{.02, .01, .06, .42})
	c.fill((&path{}).rounded(x-1, y-1, w+2, h+2, 23), flat(edge))
	c.fill(shape, flat(ground))
	// a wash of the state's colour from the left
	c.lay(c.mask(shape, 0), along(pt{x, y}, pt{x + 190, y + 40}, mark.fade(.2), mark.fade(0)), 1)
	// the words stay inside while the pill grows or shrinks to fit them, and come in as it does
	under, whole := c, c.mask(shape, 0)
	c = newCanvas(pillWide, pillTall, c.k)
	defer func() { draw.DrawMask(under, whole.Rect, c, whole.Rect.Min, whole, whole.Rect.Min, draw.Over) }()
	fits := clamp(1.25-(math.Abs(w-p.w)+math.Abs(h-p.h))/80, 0, 1)
	left := x + pillLeft
	top := y + (h-p.head.leading-p.body.h)/2 - .5
	if p.stacked {
		top = y + 12
	}
	if p.body.lines == nil {
		top = y + (h-p.head.leading)/2
	}
	body := quiet
	if s.status.State == "waiting" || s.status.Answer {
		body = quiet.mix(ink, .75)
	}
	// new words come up into their line
	one, two := p.fresh(0), p.fresh(1)
	c.write(p.head, pt{left, top + 5*(1-one)}, ink.fade(fits*one))
	c.write(p.body, pt{left, top + p.head.leading + 5*(1-two)}, body.fade(fits*two))
	// the plan, as a line along the bottom
	if pr := s.status.Progress; len(pr) == 2 && pr[1] > 1 && s.status.State == "working" {
		full := w - 44
		c.fill((&path{}).rounded(x+22, y+h-4.5, full, 2, 1), flat(ink.fade(.12)))
		if done := full * clamp(p.bar.x, 0, 1); done > 1 {
			c.fill((&path{}).rounded(x+22, y+h-4.5, done, 2, 1), flat(mark))
		}
	}
	right := x + w - 12
	for i := len(p.buttons) - 1; i >= 0; i-- {
		b := &p.buttons[i]
		b.x, b.y = right-b.w, y+(h-b.h)/2
		if p.stacked {
			b.y = y + h - b.h - 11
		}
		right -= b.w + 8
		p.paint(c, b, mark, ink, p.down == i+1 && p.hover == i)
	}
}

func (p *pill) paint(c *canvas, b *button, mark, ink rgba, down bool) {
	x, y, w, h := b.x, b.y, b.w, b.h
	if down {
		x, y, w, h = x+1, y+1, w-2, h-2
	}
	shape := (&path{}).rounded(x, y, w, h, h/2)
	words := layout(b.words, 13, strong, 200, 1)
	fg := ink
	ready := 1.0
	if b.main {
		ready = p.ready()
		c.fill(shape, flat(mark.mix(rgba{1, 1, 1, 1}, .16*b.in.x).fade(ready)))
		fg = onto(mark)
	} else {
		c.fill(shape, flat(ink.fade(.09+.1*b.in.x)))
	}
	at := pt{x + (w-words.w)/2, y + (h-words.leading)/2}
	if b.id == "stop" {
		at.x += 8
		c.fill((&path{}).rounded(at.x-17, y+h/2-4.5, 9, 9, 2.2), flat(hex("#ff5470")))
	}
	if b.id == "mute" {
		at.x += 8
		c.fill((&path{}).circle(pt{at.x - 12.5, y + h/2}, 4), flat(hex("#38c98b")))
	}
	c.write(words, at, fg.fade(ready))
}

// mark is the state as a sign, for when the oni is out working.
func (p *pill) mark(c *canvas, at pt, col rgba, a float64) {
	s := p.scene
	switch s.status.State {
	case "done":
		// the tick is drawn as a hand would
		t := 1.0
		if !s.style.Still {
			t = clamp((s.now-s.statusAt-.12)/.3, 0, 1)
		}
		c.fill((&path{}).circle(at, 13*(.7+.3*clamp(t*2, 0, 1)+.09*math.Sin(math.Pi*t))), flat(col.fade(.22*a)))
		if tick := part([]pt{at.add(pt{-5.2, .4}), at.add(pt{-1.4, 4.2}), at.add(pt{5.6, -4})}, t); t > 0 && len(tick) > 1 {
			c.fill((&path{}).stroke(tick, even(2.6)), flat(col.fade(a)))
		}
	case "waiting", "failed":
		c.fill((&path{}).circle(at, 13), flat(col.fade(.22*a)))
		c.fill((&path{}).rounded(at.x-1.4, at.y-6.4, 2.8, 8.2, 1.4), flat(col.fade(a)))
		c.fill((&path{}).circle(at.add(pt{0, 5}), 1.7), flat(col.fade(a)))
	case "paused":
		c.fill((&path{}).rounded(at.x-5.4, at.y-6, 3.6, 12, 1.6), flat(col.fade(a)))
		c.fill((&path{}).rounded(at.x+1.8, at.y-6, 3.6, 12, 1.6), flat(col.fade(a)))
	default:
		for i := range 3 {
			k := .5
			if !s.style.Still {
				k = .5 + .5*math.Sin(s.now*5-float64(i)*.9)
			}
			c.fill((&path{}).circle(at.add(pt{float64(i-1) * 8, -1.6 * k}), 2.3+.7*k), flat(col.mix(rgba{1, 1, 1, 1}, .25*k).fade((.55+.45*k)*a)))
		}
	}
}

// under is the button at a place of the picture, or -1.
func (p *pill) under(x, y float64) int {
	for i, b := range p.buttons {
		if x >= b.x-3 && x <= b.x+b.w+3 && y >= b.y-5 && y <= b.y+b.h+5 {
			return i
		}
	}
	return -1
}

func (p *pill) point(x, y float64) {
	was, had := p.hover, p.over
	p.over = x >= p.shape[0] && x <= p.shape[0]+p.shape[2] && y >= p.shape[1] && y <= p.shape[1]+p.shape[3]
	p.hover = p.under(x, y)
	if was != p.hover || had != p.over {
		p.changes++
	}
}

func (p *pill) leave() { p.over, p.hover, p.down = false, -1, 0 }

// press answers with the button that was really meant, once it is let go on the same one.
func (p *pill) press(down bool) (id string) {
	if down {
		p.down = p.hover + 1
		return ""
	}
	i := p.down - 1
	p.down = 0
	if i < 0 || i != p.hover || i >= len(p.buttons) {
		return ""
	}
	b := p.buttons[i]
	s := p.scene
	if b.main && s.status.State != "done" && (s.now-p.at < settle || s.now-s.acted < settle) {
		return ""
	}
	// here it ends the task, and Ryoni says when that is so
	if b.id == "close" && s.status.State != "paused" && s.status.State != "waiting" {
		p.closed = true
	}
	return b.id
}
