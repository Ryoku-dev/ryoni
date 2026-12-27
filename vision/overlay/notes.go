package overlay

import (
	"math"
	"slices"
	"strconv"
	"strings"
)

// Drawings over the screen: what Oni shows instead of doing. They draw
// themselves on, stay for a while, and go with the next scroll or on request.

type note struct {
	noteLine
	id    int
	given [4]int  // the target as asked, before it is cut to the screen
	born  float64 // when the pen touches down, which is later than now while it is on its way
	life  float64
	quick float64 // several in a row are drawn faster
	drawn float64 // the look it was last drawn with
	fade  float64

	lines   [][]pt
	badge   pt
	words   para
	wordsAt pt
}

const (
	inkTime = .5
	penWay  = .2 // from one drawing to the next
)

func isNote(name string) bool { return strings.HasPrefix(name, "note ") }

func (n *note) name() string { return "note " + strconv.Itoa(n.id) }

var noteCount int

func (s *scene) annotate(l noteLine) {
	for _, n := range s.notes {
		// drawings belong to what is on one screen
		if n.Output != l.Output {
			n.life = math.Min(n.life, s.now-n.born+.3)
		}
	}
	o := s.out(l.Output)
	if o == nil {
		if len(s.outs) == 0 {
			return
		}
		o = &s.outs[0]
	}
	// the same words on the same part again are one mark, and its place is free for the new label
	s.notes = slices.DeleteFunc(s.notes, func(n *note) bool {
		same := l.Text != "" && l.Kind != "pen" && n.Kind != "pen" && n.Text == l.Text && n.Output == l.Output && n.given == [4]int{l.X, l.Y, l.W, l.H}
		if same {
			delete(s.pictures, n.name())
		}
		return same
	})
	noteCount++
	n := &note{noteLine: l, id: noteCount, given: [4]int{l.X, l.Y, l.W, l.H}, born: s.now, life: 20, quick: 1, drawn: -1, fade: 1}
	if l.Kind == "write" || l.Kind == "step" {
		n.life = 60
	}
	if l.Stay {
		n.life = math.Inf(1)
	}
	n.arrange(o, s.notes)
	if n.way() != nil && !s.style.Still {
		if s.penFree > s.now+.6 {
			n.quick = .55
		}
		n.born = math.Max(s.now, s.penFree) + penWay*n.quick
		s.penFree = n.born + n.time()
		s.wake(o)
	}
	s.notes = append(s.notes, n)
	if len(s.notes) > 24 {
		s.notes = s.notes[1:]
	}
}

func (s *scene) erase() {
	for _, n := range s.notes {
		n.life = math.Min(n.life, s.now-n.born+.3)
	}
	s.penFree = 0
}

// finish puts down at once what the pen is still busy with, for a picture or for the next step.
func (s *scene) finish() {
	for _, n := range s.notes {
		if at := s.now - n.time(); n.born > at {
			n.born = at
			if n.way() != nil {
				s.pen = n // it still has to step aside
			}
		}
	}
	s.penFree = 0
}

func (n *note) time() float64 {
	if n.Kind != "pen" {
		return inkTime * n.quick
	}
	l := 0.0
	for i := 1; i < len(n.Points); i++ {
		l += math.Hypot(float64(n.Points[i][0]-n.Points[i-1][0]), float64(n.Points[i][1]-n.Points[i-1][1]))
	}
	return clamp(l/900, .25, 4)
}

// done is how much of the drawing is there, below 0 before the pen has come.
func (n *note) done(s *scene) float64 {
	if s.style.Still {
		return 1
	}
	return math.Min((s.now-n.born)/n.time(), 1)
}

// inked is how far along its line the pen is.
func (n *note) inked(t float64) float64 {
	if n.Kind == "pen" {
		return t
	}
	return t * t * (3 - 2*t)
}

// way is the line the pointer follows while it draws.
func (n *note) way() []pt {
	if n.Kind == "write" && n.words.lines != nil {
		y := n.wordsAt.y + math.Min(n.words.h, n.words.leading)*.8
		return []pt{{n.wordsAt.x, y}, {n.wordsAt.x + n.words.w, y}}
	}
	if len(n.lines) == 0 {
		return nil
	}
	return n.lines[0]
}

func (s *scene) stepNotes() (moving bool) {
	kept := s.notes[:0]
	for _, n := range s.notes {
		age := s.now - n.born
		if age > n.life {
			delete(s.pictures, n.name())
			continue
		}
		n.fade = clamp((n.life-age)/.3, 0, 1)
		moving = moving || age < n.time()+.35 || n.fade < 1
		kept = append(kept, n)
	}
	for i := len(kept); i < len(s.notes); i++ {
		s.notes[i] = nil
	}
	s.notes = kept
	return moving
}

// follow keeps the pointer on the line that is being drawn, and then puts it
// where neither it nor the oni covers what was drawn.
func (s *scene) follow() {
	for _, n := range s.notes {
		way, t := n.way(), n.done(s)
		if way == nil || t >= 1 || n.fade < 1 || s.now < n.born-penWay*n.quick {
			continue
		}
		o := s.out(n.Output)
		if o == nil {
			o = &s.outs[0]
		}
		global := func(p pt) pt { return p.add(pt{float64(o.X), float64(o.Y)}) }
		if s.pen != n {
			s.pen = n
			s.action, s.label, s.frame, s.work, s.side = "draw", "", nil, nil, pt{}
			s.pill.output = o.Name
			s.fly(global(way[0]), math.Max(n.born-s.now, .001))
		}
		if t >= 0 {
			drawn := part(way, n.inked(t))
			s.flying, s.tip = nil, global(drawn[len(drawn)-1])
		}
		s.acted = s.now
		return
	}
	if s.pen == nil {
		return
	}
	n := s.pen
	s.pen = nil
	if o := s.out(n.Output); o != nil && n.fade == 1 {
		at, side := s.aside(n, o)
		s.side = side
		s.aim = []float64{at.x - 8, at.y - 8, 90 * s.size, 80 * s.size}
		s.fly(at.add(pt{float64(o.X), float64(o.Y)}), .3)
	}
}

// aside is a place beside a drawing for the pointer's tip, and the side of it the oni goes to.
func (s *scene) aside(n *note, o *outputInfo) (at, side pt) {
	x, y, w, h := float64(n.X), float64(n.Y), float64(n.W), float64(n.H)
	if n.Kind == "write" {
		x, y, w, h = n.wordsAt.x, n.wordsAt.y, n.words.w, n.words.h
	}
	least := math.Inf(1)
	for i, q := range []pt{{1, 1}, {1, -1}, {-1, 1}, {-1, -1}} {
		p := pt{x + w + 18, y + h + 16}
		if q.x < 0 {
			p.x = x - 18
		}
		if q.y < 0 {
			p.y = y - 16
		}
		// the tip and the oni behind it, as one rectangle
		reach := 72 * s.size
		l, t := math.Min(p.x, p.x+q.x*reach), math.Min(p.y, p.y+q.y*reach)
		cost := float64(i) * .1
		if l < 0 || t < 0 || l+reach > float64(o.Width) || t+reach > float64(o.Height) {
			cost += 10
		}
		hit := func(x, y, w, h float64) {
			if w > 0 && h > 0 && l < x+w && l+reach > x && t < y+h && t+reach > y {
				cost++
			}
		}
		for _, b := range n.Near {
			if len(b) == 4 {
				hit(float64(b[0]), float64(b[1]), float64(b[2]), float64(b[3]))
			}
		}
		for _, m := range s.notes {
			hit(float64(m.X), float64(m.Y), float64(m.W), float64(m.H))
			hit(m.wordsAt.x, m.wordsAt.y, m.words.w, m.words.h)
			if m.Kind == "step" {
				hit(m.badge.x-18, m.badge.y-18, 36, 36)
			}
		}
		if cost < least {
			least, at, side = cost, p, q
		}
	}
	return pt{clamp(at.x, 4, float64(o.Width)-4), clamp(at.y, 4, float64(o.Height)-4)}, side
}

func (s *scene) drawNotes() {
	for _, n := range s.notes {
		t := n.done(s)
		if t < 0 {
			continue
		}
		// a line swells a little when it is finished
		swell := 0.0
		if !s.style.Still {
			swell = math.Sin(math.Pi * clamp((s.now-n.born-n.time())/.28, 0, 1))
		}
		if key := t + 2*n.fade + 5*swell; key != n.drawn || s.pictures[n.name()] == nil {
			n.drawn = key
			s.drawNote(n, t, swell)
		}
	}
}

// part of a line drawn so far
func part(points []pt, t float64) []pt {
	if t >= 1 || len(points) < 2 {
		return points
	}
	total := 0.0
	for i := 1; i < len(points); i++ {
		total += points[i].sub(points[i-1]).len()
	}
	left := total * t
	out := points[:1:1]
	for i := 1; i < len(points); i++ {
		d := points[i].sub(points[i-1])
		if l := d.len(); l < left {
			out, left = append(out, points[i]), left-l
		} else {
			return append(out, points[i-1].add(d.mul(left/math.Max(l, .001))))
		}
	}
	return out
}

// smooth runs a rounded line through a hand's points.
func smooth(points []pt) []pt {
	if len(points) < 3 {
		return points
	}
	at := func(i int) pt { return points[min(max(i, 0), len(points)-1)] }
	var out []pt
	for i := 0; i < len(points)-1; i++ {
		a, b, c, d := at(i-1), at(i), at(i+1), at(i+2)
		steps := int(clamp(c.sub(b).len()/5, 1, 12))
		for k := range steps {
			t := float64(k) / float64(steps)
			f := func(a, b, c, d float64) float64 {
				return .5 * (2*b + (c-a)*t + (2*a-5*b+4*c-d)*t*t + (3*b-a-3*c+d)*t*t*t)
			}
			out = append(out, pt{f(a.x, b.x, c.x, d.x), f(a.y, b.y, c.y, d.y)})
		}
	}
	return append(out, points[len(points)-1])
}

// bow is a line from a to b that bends to one side.
func bow(a, b pt, bend float64) []pt {
	d := b.sub(a)
	l := math.Max(d.len(), 1)
	side := pt{d.y / l, -d.x / l}
	out := make([]pt, 25)
	for i := range out {
		f := float64(i) / 24
		out[i] = a.add(d.mul(f)).add(side.mul(math.Sin(f*math.Pi) * bend))
	}
	return out
}

// ring is a closed line at one distance from a rectangle, with corners of radius r,
// from the upper left corner on and a little past where it began, as a hand closes it.
func ring(x, y, w, h, r float64) []pt {
	r = math.Min(r, math.Min(w, h)/2)
	var out []pt
	for i, c := range []pt{{x + w - r, y + r}, {x + w - r, y + h - r}, {x + r, y + h - r}, {x + r, y + r}} {
		if i == 0 {
			out = append(out, pt{x + r, y})
		}
		for k := range 9 {
			sin, cos := math.Sincos(-math.Pi/2 + (float64(i)+float64(k)/8)*math.Pi/2)
			out = append(out, c.add(pt{cos * r, sin * r}))
		}
	}
	return append(out, pt{x + r, y}, pt{x + r + math.Min(9, w/3), y})
}

// loop goes round a rectangle by hand: rounder than a box, and wide enough that no
// corner of the words in it is cut.
func loop(x, y, w, h float64) []pt {
	out := make([]pt, 0, 65)
	round := func(v float64) float64 { return math.Copysign(math.Sqrt(math.Abs(v)), v) }
	// the long way needs room for the bend, across it the next line of text is near
	wide, high := w/2+8+.3*math.Min(h, 40), h/2+7
	if h > w {
		wide, high = w/2+8, h/2+7+.3*math.Min(w, 40)
	}
	for i := range 65 {
		f := float64(i) / 64
		a := -2.4 + f*math.Pi*2.09
		// it ends outside of where it began, as a quick hand does
		off := 1.5*f + .6*math.Sin(float64(i)*.4) + 6*math.Pow(clamp((f-.88)/.12, 0, 1), 2)
		out = append(out, pt{x + w/2 + round(math.Cos(a))*(wide+off), y + h/2 + round(math.Sin(a))*(high+off)})
	}
	return out
}

// spot is where a step's number goes: near its part, with its words on the
// screen and on nothing that is marked already.
func (n *note) spot(o *outputInfo, others []*note) pt {
	x, y, w, h := float64(n.X), float64(n.Y), float64(n.W), float64(n.H)
	words := layout(n.Text, 14, strong, 300, 4)
	wide, high := words.w+66, math.Max(40, words.h+14)
	var best pt
	least := math.Inf(1)
	for i, at := range []pt{
		{x - 150, y - 80}, {x - 150, y + h + 80}, {x + w + 62, y - 80}, {x + w + 62, y + h + 80},
		{x - wide - 50, y + h/2 + 6}, {x + w + 80, y + h/2 + 6}, {x + w/2, y - 100}, {x + w/2, y + h + 100},
		{x - 190, y - 150}, {x - 190, y + h + 150}, {x + w + 100, y + h + 150},
	} {
		at = pt{clamp(at.x, 24, math.Max(24, float64(o.Width)-wide)), clamp(at.y, 24, float64(o.Height)-24)}
		cost := float64(i)*.1 + n.covers(others, at.x-18, at.y-high/2, wide, high)
		way := n.reach(at)
		for k := 0; k < len(way)*4/5; k += 3 {
			cost += .3 * n.covers(others, way[k].x-3, way[k].y-3, 6, 6)
		}
		if cost < least {
			best, least = at, cost
		}
	}
	return best
}

// reach is the arrow from a step's number to its part.
func (n *note) reach(badge pt) []pt {
	x, y, w, h := float64(n.X), float64(n.Y), float64(n.W), float64(n.H)
	// at the middle of the side it comes from
	to := pt{x + w/2, y - 8}
	if badge.y > y {
		to.y = y + h + 8
	}
	if badge.x < x-20 {
		to = pt{x - 9, y + h/2}
	} else if badge.x > x+w+20 {
		to = pt{x + w + 9, y + h/2}
	}
	from := badge.add(pt{0, math.Copysign(19, to.y-badge.y)})
	if math.Abs(to.y-badge.y) < 24 {
		from = badge.add(pt{math.Copysign(19, to.x-badge.x), 0})
	}
	bend := 20.0
	if (to.x > from.x) == (to.y > from.y) {
		bend = -bend
	}
	return bow(from, to, bend)
}

// covers is what a rectangle would hide: the part itself, other marks and their
// words, and what can be read and pressed around it.
func (n *note) covers(others []*note, l, t, w, h float64) (cost float64) {
	over := func(x, y, wide, high, by float64) {
		if wide > 0 && high > 0 && l < x+wide && l+w > x && t < y+high && t+h > y {
			cost += by
		}
	}
	over(float64(n.X)-8, float64(n.Y)-8, float64(n.W)+16, float64(n.H)+16, 20)
	if b := n.In; len(b) == 4 && (l < float64(b[0]) || t < float64(b[1]) || l+w > float64(b[0]+b[2]) || t+h > float64(b[1]+b[3])) {
		cost += 4
	}
	for _, b := range n.Near {
		if len(b) == 4 {
			over(float64(b[0]), float64(b[1]), float64(b[2]), float64(b[3]), 3)
		}
	}
	for _, m := range others {
		if m.Output != n.Output || m.fade < 1 {
			continue
		}
		over(float64(m.X)-8, float64(m.Y)-8, float64(m.W)+16, float64(m.H)+16, 4)
		over(m.wordsAt.x, m.wordsAt.y, m.words.w+20, m.words.h+10, 6)
		for _, line := range m.lines {
			for k := 0; k < len(line); k += 6 {
				over(line[k].x-3, line[k].y-3, 6, 6, 1)
			}
		}
		if m.Kind == "step" {
			over(m.badge.x-18, m.badge.y-18, 36, 36, 6)
		}
	}
	return cost
}

// beside is where a label goes: under its part, or on the side where it hides
// least. Above comes late: a field has its caption there.
func (n *note) beside(o *outputInfo, others []*note, words para) (best pt) {
	x, y, w, h := float64(n.X), float64(n.Y), float64(n.W), float64(n.H)
	wide, high := words.w+20, words.h+10
	least := math.Inf(1)
	for i, at := range []pt{{x, y + h + 18}, {x + w + 34, y + (h-high)/2}, {x, y - 18 - high}, {x - 34 - wide, y + (h-high)/2}} {
		cost := float64(i) * .1
		if at.y < 0 || at.y+high+10 > float64(o.Height) || i%2 == 1 && (at.x < 8 || at.x+wide+8 > float64(o.Width)) {
			cost += 10
		}
		at.x = clamp(at.x, 8, math.Max(8, float64(o.Width)-wide-8))
		for _, line := range n.lines {
			for _, p := range line {
				if p.x > at.x && p.x < at.x+wide && p.y > at.y && p.y < at.y+high {
					cost += .5
				}
			}
		}
		if cost += n.covers(others, at.x, at.y, wide, high); cost < least {
			best, least = at, cost
		}
	}
	return best
}

// arrow comes from the side where it crosses least.
func (n *note) arrow(o *outputInfo, others []*note) (best []pt) {
	x, y, w, h := float64(n.X), float64(n.Y), float64(n.W), float64(n.H)
	in, least := math.Min(w/2, 60), math.Inf(1)
	for i, a := range [][2]pt{
		{{x + in, y - 7}, {-66, -74}}, {{x + w - in, y - 7}, {66, -74}}, {{x + w + 8, y + h/2}, {92, -38}},
		{{x + in, y + h + 7}, {-66, 74}}, {{x + w - in, y + h + 7}, {66, 74}}, {{x - 8, y + h/2}, {-92, -38}},
	} {
		line := bow(a[0].add(a[1]), a[0], 14)
		cost := float64(i) * .1
		for _, p := range line[:len(line)*4/5] {
			if p.x < 8 || p.y < 8 || p.x > float64(o.Width)-8 || p.y > float64(o.Height)-8 {
				cost += 5
			}
			cost += n.covers(others, p.x-4, p.y-4, 8, 8)
		}
		if cost < least {
			best, least = line, cost
		}
	}
	return best
}

// arrange works out where everything of a drawing goes.
func (n *note) arrange(o *outputInfo, others []*note) {
	x, y, w, h := float64(n.X), float64(n.Y), float64(n.W), float64(n.H)
	switch n.Kind {
	case "circle", "box", "underline", "arrow", "step":
		// the mark is built round the part the screen shows, so it ends at its edges
		left, top := math.Max(x, 0), math.Max(y, 0)
		right, bottom := math.Min(x+w, float64(o.Width)), math.Min(y+h, float64(o.Height))
		if right < left || bottom < top {
			return // nothing of it can be seen
		}
		x, y, w, h = left, top, right-left, bottom-top
		n.X, n.Y, n.W, n.H = int(x), int(y), int(w), int(h)
	}
	switch n.Kind {
	case "circle":
		n.lines = [][]pt{loop(x, y, w, h)}
	case "box":
		n.lines = [][]pt{ring(x-6, y-6, w+12, h+12, 10)}
	case "underline":
		n.lines = [][]pt{bow(pt{x - 4, y + h + 4}, pt{x + w + 4, y + h + 4}, -2.5)}
	case "arrow":
		n.lines = [][]pt{n.arrow(o, others)}
	case "pen":
		var hand []pt
		for _, p := range n.Points {
			hand = append(hand, pt{float64(p[0]), float64(p[1])})
		}
		if len(hand) > 0 {
			n.lines = [][]pt{smooth(hand)}
		}
	case "step":
		badge := n.spot(o, others)
		n.badge, n.lines = badge, [][]pt{n.reach(badge)}
	}
	if n.Text == "" {
		return
	}
	var words para
	var at pt
	switch n.Kind {
	case "write":
		size := float64(n.Size)
		if size <= 0 {
			size = 26
		}
		wrap := w
		if wrap <= 0 {
			wrap = 460
		}
		n.words, n.wordsAt = layout(n.Text, size*.82, strong, wrap, 8), pt{x, y}
		return
	case "pen":
		return
	case "step":
		words = layout(n.Text, 14, strong, 300, 4)
		at = pt{n.badge.x + 26, n.badge.y - words.h/2}
		if at.x+words.w+20 > float64(o.Width) {
			at.x = n.badge.x - 26 - words.w - 20
		}
	default:
		words = layout(n.Text, 14, strong, 340, 5)
		if at = (pt{x, y}); n.Kind != "note" {
			at = n.beside(o, others, words)
		}
	}
	at.x = clamp(at.x, 8, math.Max(8, float64(o.Width)-words.w-28))
	n.words, n.wordsAt = words, at
}

func (s *scene) drawNote(n *note, t, swell float64) {
	o := s.out(n.Output)
	if o == nil {
		if len(s.outs) == 0 {
			return
		}
		o = &s.outs[0]
	}
	e := n.inked(t)
	ink := s.art.glow.mix(rgba{1, 1, 1, 1}, .12)
	if len(n.Ink) >= 7 {
		ink = hex(n.Ink)
	}
	halo := rgba{1, 1, 1, .85}
	if len(n.Edge) >= 7 {
		halo = hex(n.Edge)
	}
	lines, badge, words := n.lines, n.badge, n.words
	// cards come up into place
	in := clamp(t*1.8-.3, 0, 1)
	in = 1 - (1-in)*(1-in)
	wordsAt := n.wordsAt
	if n.Kind != "write" {
		wordsAt.y += 8 * (1 - in)
	}
	in *= n.fade
	wide := 3.4 + 1.3*swell
	// an open head where the arrow ends, once it is there
	var head []pt
	if (n.Kind == "arrow" || n.Kind == "step") && e > .8 {
		l := lines[0]
		tip, back := l[len(l)-1], l[len(l)-4].sub(l[len(l)-1])
		back = back.mul(15 / math.Max(back.len(), 1) * (e - .8) / .2)
		turn := func(a float64) pt {
			sin, cos := math.Sincos(a)
			return tip.add(pt{back.x*cos - back.y*sin, back.x*sin + back.y*cos})
		}
		head = []pt{turn(.52), tip, turn(-.52)}
	}
	lo, hi := pt{math.Inf(1), math.Inf(1)}, pt{math.Inf(-1), math.Inf(-1)}
	reach := func(p pt) {
		lo, hi = pt{math.Min(lo.x, p.x), math.Min(lo.y, p.y)}, pt{math.Max(hi.x, p.x), math.Max(hi.y, p.y)}
	}
	for _, l := range lines {
		for _, p := range l {
			reach(p)
		}
	}
	if words.lines != nil {
		reach(wordsAt)
		reach(wordsAt.add(pt{words.w + 22, words.h + 14}))
	}
	if n.Kind == "step" {
		reach(badge.sub(pt{18, 18}))
		reach(badge.add(pt{18, 18}))
	}
	if math.IsInf(lo.x, 0) {
		return
	}
	const pad = 20
	corner := pt{math.Floor(lo.x - pad), math.Floor(lo.y - pad)}
	// the canvas is only what the screen can show: a mark that sticks out loses invisible margin, not pixels
	left, top := math.Max(corner.x, -pad), math.Max(corner.y, -pad)
	right := math.Min(corner.x+math.Min(hi.x-lo.x, 8000)+2*pad, float64(o.Width)+pad)
	bottom := math.Min(corner.y+math.Min(hi.y-lo.y, 8000)+2*pad, float64(o.Height)+pad)
	if right <= left || bottom <= top {
		return
	}
	corner = pt{left, top}
	c := newCanvas(right-left, bottom-top, o.Scale)
	c.at = corner
	for pass := range 3 {
		p := &path{}
		grow := []float64{2.6, 1.5, 0}[pass]
		for _, l := range lines {
			k := part(l, e)
			if n.fade < 1 {
				// it goes the way it came, from its first end on
				back := slices.Clone(l)
				slices.Reverse(back)
				k = part(back, n.fade)
			}
			if len(k) > 1 {
				p.stroke(k, even(wide+2*grow))
			}
		}
		if head != nil {
			p.stroke(head, even(wide+2*grow))
		}
		if len(p.parts) == 0 {
			break
		}
		col := []rgba{{.03, .02, .08, .3}, halo, ink}[pass].fade(clamp(n.fade*2, 0, 1))
		if pass == 0 {
			c.shadow(p, 5, 1.5, col)
		} else {
			c.fill(p, flat(col))
		}
	}
	ground, edge, fg, _ := s.tone()
	card := func(x, y, w, h, r float64) {
		shape := (&path{}).rounded(x, y, w, h, r)
		c.shadow(shape, 9, 3, rgba{.02, .02, .06, .34 * in})
		c.fill((&path{}).rounded(x-1, y-1, w+2, h+2, r+1), flat(edge.fade(in)))
		c.fill(shape, flat(ground.fade(in)))
	}
	if words.lines != nil && n.Kind == "write" {
		// written from left to right, with an edge that keeps it readable on anything
		for _, d := range [8]pt{{1.6, 0}, {-1.6, 0}, {0, 1.6}, {0, -1.6}, {1.2, 1.2}, {-1.2, 1.2}, {1.2, -1.2}, {-1.2, -1.2}} {
			c.write(words, wordsAt.add(d), halo.fade(n.fade*.8))
		}
		c.write(words, wordsAt, ink.fade(n.fade))
		if t < 1 {
			to := int((wordsAt.x - corner.x + words.w*t) * c.k)
			for y := range c.Rect.Dy() {
				row := c.Pix[y*c.Stride : (y+1)*c.Stride]
				clear(row[min(max(0, to*4), len(row)):])
			}
		}
	} else if words.lines != nil {
		card(wordsAt.x, wordsAt.y, words.w+20, words.h+10, 11)
		c.write(words, wordsAt.add(pt{10, 5}), fg.fade(in))
	}
	if n.Kind == "step" {
		pop := 1.0
		if t < 1 {
			pop = .6 + .4*clamp(t*2.4, 0, 1) + .1*math.Sin(math.Pi*clamp(t*1.4, 0, 1))
		}
		c.shadow((&path{}).circle(badge, 16*pop), 8, 2, rgba{.02, .02, .06, .4 * in})
		c.fill((&path{}).circle(badge, 17*pop), flat(rgba{1, 1, 1, in}))
		c.fill((&path{}).circle(badge, 14.6*pop), flat(s.art.glow.fade(in)))
		num := layout(strconv.Itoa(n.N), 15*pop, strong, 60, 1)
		c.write(num, badge.sub(pt{num.w / 2, num.leading / 2}), onto(s.art.glow).fade(in))
	}
	s.put(n.name(), o, c, corner)
}

// onto is black or white, whichever reads better on the colour.
func onto(c rgba) rgba {
	lin := func(v float64) float64 { return math.Pow(v, 2.2) }
	if .2126*lin(c.r)+.7152*lin(c.g)+.0722*lin(c.b) > .24 {
		return hex("#14101c")
	}
	return rgba{1, 1, 1, 1}
}
