package overlay

import (
	"math"
	"strconv"
	"strings"
)

// Drawings over the screen: what Oni shows instead of doing. They draw
// themselves on, stay for a while, and go with the next scroll or on request.

type note struct {
	noteLine
	id    int
	born  float64
	life  float64
	drawn float64 // the progress it was last drawn at
	fade  float64
}

const inkTime = .45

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
	noteCount++
	n := &note{noteLine: l, id: noteCount, born: s.now, life: 20, drawn: -1, fade: 1}
	if l.Kind == "write" || l.Kind == "step" {
		n.life = 60
	}
	s.notes = append(s.notes, n)
	if len(s.notes) > 24 {
		s.notes = s.notes[1:]
	}
}

func (s *scene) erase() {
	for _, n := range s.notes {
		n.life = math.Min(n.life, s.now-n.born+.25)
	}
}

func (n *note) time() float64 {
	if n.Kind != "pen" {
		return inkTime
	}
	l := 0.0
	for i := 1; i < len(n.Points); i++ {
		l += math.Hypot(float64(n.Points[i][0]-n.Points[i-1][0]), float64(n.Points[i][1]-n.Points[i-1][1]))
	}
	return clamp(l/900, .25, 4)
}

func (s *scene) stepNotes() (moving bool) {
	kept := s.notes[:0]
	for _, n := range s.notes {
		age := s.now - n.born
		if age > n.life {
			delete(s.pictures, n.name())
			continue
		}
		n.fade = clamp((n.life-age)/.25, 0, 1)
		moving = moving || age < n.time()+.3 || n.fade < 1
		kept = append(kept, n)
	}
	for i := len(kept); i < len(s.notes); i++ {
		s.notes[i] = nil
	}
	s.notes = kept
	return moving
}

func (s *scene) drawNotes() {
	for _, n := range s.notes {
		t := clamp((s.now-n.born)/n.time(), 0, 1)
		if s.style.Still {
			t = 1
		}
		if key := t + n.fade; key != n.drawn {
			n.drawn = key
			s.drawNote(n, t)
		} else if s.pictures[n.name()] == nil {
			s.drawNote(n, t)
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

func (s *scene) drawNote(n *note, t float64) {
	o := s.out(n.Output)
	if o == nil {
		if len(s.outs) == 0 {
			return
		}
		o = &s.outs[0]
	}
	e := 1 - math.Pow(1-t, 3)
	ink := s.art.glow.mix(rgba{1, 1, 1, 1}, .12)
	if len(n.Ink) >= 7 {
		ink = hex(n.Ink)
	}
	halo := rgba{1, 1, 1, .85}
	if len(n.Edge) >= 7 {
		halo = hex(n.Edge)
	}
	x, y, w, h := float64(n.X), float64(n.Y), float64(n.W), float64(n.H)
	var lines [][]pt
	var words para
	var wordsAt pt
	badge := pt{}
	wide := 3.4
	switch n.Kind {
	case "circle":
		var loop []pt
		for i := range 57 {
			a := -2.4 + float64(i)/56*math.Pi*2.12
			grow := 1 + .05*float64(i)/56 + .012*math.Sin(float64(i)*.9)
			loop = append(loop, pt{x + w/2 + math.Cos(a)*(w/2+12)*grow, y + h/2 + math.Sin(a)*(h/2+10)*grow})
		}
		lines = append(lines, loop)
	case "box":
		var loop []pt
		for i := range 97 {
			a := -2.6 + float64(i)/96*math.Pi*2
			c, d := math.Cos(a), math.Sin(a)
			loop = append(loop, pt{x + w/2 + math.Copysign(math.Pow(math.Abs(c), .22), c)*(w/2+7), y + h/2 + math.Copysign(math.Pow(math.Abs(d), .22), d)*(h/2+7)})
		}
		lines = append(lines, loop)
	case "underline":
		lines = append(lines, bow(pt{x - 4, y + h + 5}, pt{x + w + 6, y + h + 4}, -3))
	case "arrow":
		from := pt{x - 92, y - 70}
		if from.x < 8 {
			from.x = x + w + 92
		}
		if from.y < 8 {
			from.y = y + h + 70
		}
		to := pt{x - 7, y - 7}
		if from.x > x {
			to.x = x + w + 7
		}
		if from.y > y {
			to.y = y + h + 7
		}
		lines = append(lines, bow(from, to, 14))
	case "pen":
		var hand []pt
		for _, p := range n.Points {
			hand = append(hand, pt{float64(p[0]), float64(p[1])})
		}
		if len(hand) == 0 {
			return
		}
		lines = append(lines, smooth(hand))
		e = t
	case "step":
		badge = pt{x - 150, y - 80}
		if x < 180 {
			badge.x = x + w + 62
		}
		if y < 120 {
			badge.y = y + h + 80
		}
		badge.x = clamp(badge.x, 24, float64(o.Width)-24)
		badge.y = clamp(badge.y, 24, float64(o.Height)-24)
		to := pt{clamp(badge.x, x-6, x+w+6), y - 7}
		if badge.y > y {
			to.y = y + h + 7
		}
		if badge.x < x {
			to.x = x - 5
		} else if badge.x > x+w {
			to.x = x + w + 5
		}
		from := badge.add(pt{0, math.Copysign(19, to.y-badge.y)})
		bend := 20.0
		if (to.x > from.x) == (to.y > from.y) {
			bend = -bend
		}
		lines = append(lines, bow(from, to, bend))
	}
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
	if n.Text != "" {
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
			words, wordsAt = layout(n.Text, size*.82, strong, wrap, 8), pt{x, y}
		case "step":
			words = layout(n.Text, 14, strong, 300, 4)
			wordsAt = pt{badge.x + 26, badge.y - words.h/2}
			if wordsAt.x+words.w+20 > float64(o.Width) {
				wordsAt.x = badge.x - 26 - words.w - 20
			}
		case "pen":
		default:
			words = layout(n.Text, 14, strong, 340, 5)
			wordsAt = pt{x, y + h + 16}
			if n.Kind == "note" {
				wordsAt = pt{x, y}
			} else if wordsAt.y+words.h+20 > float64(o.Height) {
				wordsAt.y = y - 26 - words.h
			}
		}
		if n.Kind != "write" {
			wordsAt.x = clamp(wordsAt.x, 8, math.Max(8, float64(o.Width)-words.w-28))
		}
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
	c := newCanvas(math.Min(hi.x-lo.x, 8000)+2*pad, math.Min(hi.y-lo.y, 8000)+2*pad, o.Scale)
	c.at = corner
	for pass := range 3 {
		p := &path{}
		grow := []float64{2.6, 1.5, 0}[pass]
		for _, l := range lines {
			if k := part(l, e); len(k) > 1 {
				p.stroke(k, even(wide+2*grow))
			}
		}
		if head != nil {
			p.stroke(head, even(wide+2*grow))
		}
		if len(p.parts) == 0 {
			break
		}
		col := []rgba{{.03, .02, .08, .3}, halo, ink}[pass].fade(n.fade)
		if pass == 0 {
			c.shadow(p, 5, 1.5, col)
		} else {
			c.fill(p, flat(col))
		}
	}
	ground, edge, fg, _ := s.tone()
	in := clamp(t*1.6, 0, 1) * n.fade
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
