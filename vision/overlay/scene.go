package overlay

import (
	"math"
	"math/rand/v2"
	"slices"
	"strings"
	"time"
)

// What is on screen and how it moves. No window system in here: a stage shows
// the pictures it makes, and a test can look at them.

// picture is one thing on one output. rev changes when its pixels did.
type picture struct {
	name, output string
	c            *canvas
	at           pt // logical, on that output
	rev          int
}

type spring struct{ x, v float64 }

func (s *spring) to(target, k, c, dt float64) {
	for dt > 0 {
		h := math.Min(dt, 1.0/240)
		s.v += (k*(target-s.x) - c*s.v) * h
		s.x += s.v * h
		dt -= h
	}
}
func (s spring) rests(target float64) bool {
	return math.Abs(s.x-target) < .002 && math.Abs(s.v) < .02
}

// flight is one way from here to there: a low arc, slow at both ends.
type flight struct {
	from, bend, to pt
	start, length  float64
}

func (f flight) at(now float64) (p pt, u, angle float64) {
	u = clamp((now-f.start)/f.length, 0, 1)
	e := u * u * u * (u*(u*6-15) + 10)
	p = f.from.mul((1 - e) * (1 - e)).add(f.bend.mul(2 * e * (1 - e))).add(f.to.mul(e * e))
	t := f.bend.sub(f.from).mul(1 - e).add(f.to.sub(f.bend).mul(e))
	return p, u, math.Atan2(t.y, t.x)
}

type drop struct {
	at   pt
	born float64
}
type ripple struct {
	at     pt
	born   float64
	double bool
}
type spark struct {
	at, v pt
	born  float64
	size  float64
	white bool
}

type scene struct {
	outs  []outputInfo
	style style
	size  float64
	art   *mascot
	now   float64
	ahead float64 // how much of the next step now already holds
	wall  time.Time

	status   statusLine
	statusAt float64

	// the pointer's tip and the oni behind it, in global logical pixels
	awake   bool // it has been somewhere this task
	tip     pt
	flying  *flight
	angle   float64
	tilt    spring
	press   spring
	show    spring // 0 hidden, 1 here
	arrow   spring // the pointer itself; the oni can be here without it
	bx, by  spring
	squash  spring
	hopAt   float64
	sag1    [2]spring
	sag2    [2]spring
	gazeX   spring
	gazeY   spring
	blinkAt float64
	acted   float64 // last cursor line
	action  string
	label   string
	way     string // where a scroll goes
	tapAt   float64
	labelIn spring
	drops   []drop
	ripples []ripple
	sparks  []spark
	frame   []float64
	frameAt float64
	work    []float64 // what the last step was about, on its own output
	aim     []float64 // the pointer, the oni and its label there
	owner   *pt       // the owner's own pointer, when it is known
	glow    spring
	esc     bool

	frozen bool
	tucked bool
	keep   bool // drawings stay while tucked

	notes    []*note
	pen      *note   // what the pointer draws now
	penFree  float64 // when it is done with everything it was given
	side     pt      // the side of the tip the oni keeps to, 0 for the usual one
	pill     pill
	pictures map[string]*picture
	revs     int
}

func newScene(outs []outputInfo) *scene {
	s := &scene{outs: outs, pictures: map[string]*picture{}, blinkAt: 2}
	s.pill.scene = s
	s.restyle(style{Mascot: "crown", Pointer: "jelly", Size: "normal", Speed: "normal", Trail: true, Glow: true, Labels: true, Dark: true})
	return s
}

func (s *scene) restyle(next style) {
	s.style = next
	s.size = map[string]float64{"small": .8, "large": 1.35}[next.Size]
	if s.size == 0 {
		s.size = 1
	}
	k := 1.0
	for _, o := range s.outs {
		k = max(k, o.Scale)
	}
	id := next.Mascot
	if id == "" {
		id = "crown"
	}
	s.art = loadMascot(id, next.Pointer, int(math.Ceil(s.bodySide()*k*1.15)), int(math.Ceil(s.arrowSide()*k*1.15)))
	s.pill.changed = true
	s.revs++
	for _, n := range s.notes {
		n.drawn = -1
	}
}

func (s *scene) bodySide() float64 { return 52 * s.size * cellSide / (cellSide - 2*cellMargin) }
func (s *scene) arrowSide() float64 {
	if s.style.Pointer == "tail" {
		return 40 * s.size
	}
	return 42 * s.size
}

func (s *scene) out(name string) *outputInfo {
	for i := range s.outs {
		if s.outs[i].Name == name {
			return &s.outs[i]
		}
	}
	return nil
}

// outAt is the output a global place lies on, or the nearest.
func (s *scene) outAt(p pt) *outputInfo {
	var best *outputInfo
	least := math.Inf(1)
	for i := range s.outs {
		o := &s.outs[i]
		dx := math.Max(0, math.Max(float64(o.X)-p.x, p.x-float64(o.X+o.Width)))
		dy := math.Max(0, math.Max(float64(o.Y)-p.y, p.y-float64(o.Y+o.Height)))
		if d := math.Hypot(dx, dy); d < least {
			best, least = o, d
		}
	}
	return best
}

func (s *scene) home() pt {
	o := s.out(s.pill.output)
	if o == nil && len(s.outs) > 0 {
		o = &s.outs[0]
	}
	if o == nil {
		return pt{}
	}
	at := pt{float64(o.X) + float64(o.Width)/2 - s.pill.w/2 + 37, float64(o.Y+o.Height) - 104}
	if s.pill.high {
		at.y = float64(o.Y) + 54
	}
	return at
}

// offset is where the oni floats from the pointer's tip.
func (s *scene) offset() pt {
	o := pt{37, 38}
	if s.style.Pointer == "tail" {
		o = pt{46, 42}
	}
	o = o.mul(s.size)
	if s.side != (pt{}) {
		return pt{o.x * s.side.x, o.y * s.side.y}
	}
	// near the right or lower edge it changes sides, so it stays in view
	if at := s.outAt(s.tip); at != nil {
		if s.tip.x+o.x+36*s.size > float64(at.X+at.Width) {
			o.x = -o.x * .9
		}
		if s.tip.y+o.y+36*s.size > float64(at.Y+at.Height) {
			o.y = -o.y * .9
		}
	}
	return o
}

func (s *scene) resting() bool { return s.status.State == "" || s.status.State == "idle" }

// beside puts the pill on the screen the owner works on. While Oni works it stays where the pointer is.
func (s *scene) beside(output string) {
	if s.out(output) == nil || s.pill.output == output || s.awake && s.status.State != "listening" {
		return
	}
	s.pill.output, s.pill.changed = output, true
}

// wake brings the oni out, from the pill or from beside the owner's own pointer.
func (s *scene) wake(o *outputInfo) {
	s.pill.output = o.Name
	if s.awake && s.show.x >= .02 {
		return
	}
	s.tip = s.home()
	if s.resting() && s.owner != nil {
		s.tip = *s.owner
	}
	b := s.tip.add(s.offset())
	s.bx, s.by = spring{x: b.x}, spring{x: b.y}
	s.awake, s.acted = true, s.now
}

// fly sends the pointer's tip somewhere in a low arc.
func (s *scene) fly(to pt, length float64) {
	d := to.sub(s.tip)
	far := math.Max(d.len(), .001)
	up := pt{d.y / far, -d.x / far}
	if up.y > 0 || up.y == 0 && up.x < 0 {
		up = up.mul(-1)
	}
	if s.style.Still {
		length = .001
	}
	s.flying = &flight{from: s.tip, to: to, bend: s.tip.add(to).mul(.5).add(up.mul(math.Min(far*.2, 110))), start: s.now, length: length}
}

func (s *scene) cursor(e cursorLine) {
	o := s.out(e.Output)
	if o == nil {
		if len(s.outs) == 0 {
			return
		}
		o = &s.outs[0]
	}
	to := pt{float64(o.X) + clamp(float64(e.X), 0, float64(o.Width-1)), float64(o.Y) + clamp(float64(e.Y), 0, float64(o.Height-1))}
	s.finish()
	s.pen, s.side = nil, pt{}
	s.wake(o)
	s.acted, s.action, s.label, s.way, s.esc = s.now, e.Action, e.Label, e.Way, e.Esc
	if s.style.Hidden {
		s.tip = to // nobody sees a flight, so nothing waits for one
	}
	if far := to.sub(s.tip).len(); far > 1.5 {
		length := clamp(.13+far/3400, .15, .40)
		if e.Action == "ask" {
			length *= 1.9
		}
		length *= map[string]float64{"slow": 1.7, "fast": .62}[s.style.Speed] + map[bool]float64{true: 1}[s.style.Speed != "slow" && s.style.Speed != "fast"]
		s.fly(to, length)
	}
	at := s.now
	if s.flying != nil {
		at = s.flying.start + s.flying.length
	}
	switch e.Action {
	case "click", "right", "double":
		s.ripples = append(s.ripples, ripple{at: to, born: at, double: e.Action == "double"})
	case "ask":
		s.ripples = append(s.ripples, ripple{at: to, born: at, double: true})
	}
	s.frame = nil
	s.aim = []float64{to.x - float64(o.X) - 8, to.y - float64(o.Y) - 8, 150 * s.size, 80 * s.size}
	s.work = nil
	if len(e.Box) == 4 && e.Box[2] > 0 && e.Box[3] > 0 && float64(e.Box[2]*e.Box[3]) < .35*float64(o.Width*o.Height) {
		s.frame = []float64{float64(o.X + e.Box[0]), float64(o.Y + e.Box[1]), float64(e.Box[2]), float64(e.Box[3])}
		s.frameAt = s.now
		s.work = []float64{float64(e.Box[0]), float64(e.Box[1]), float64(e.Box[2]), float64(e.Box[3])}
	}
}

func (s *scene) setStatus(next statusLine) {
	was, another := s.status.State, next.Question != s.status.Question
	s.status = next
	if next.State != was || another && next.State == "waiting" {
		s.statusAt = s.now
		if next.State != "waiting" {
			s.frame = nil
		}
		switch next.State {
		case "done":
			s.squash.v -= 9
			s.burst()
		case "waiting":
			s.squash.v -= 7
			if s.pill.in.x > .9 && !s.style.Still {
				s.pill.in.v += 7
			}
		case "failed":
			s.squash.v += 6
			s.tilt.v = 11
		}
	}
	ended := next.State == "idle" || next.State == "listening" || next.State == "done" || next.State == "failed"
	for _, n := range s.notes {
		if n.Stay && ended {
			n.life = math.Min(n.life, s.now-n.born+20)
		}
	}
	if next.State == "working" && (was == "" || was == "idle" || was == "listening" || was == "done" || was == "failed") {
		s.erase()
		s.awake, s.label, s.frame, s.action, s.work, s.aim = false, "", nil, "", nil, nil
		s.pill.next = false
	}
	s.pill.changed = true
}

func (s *scene) burst() {
	if s.style.Still {
		return
	}
	at := pt{s.bx.x, s.by.x}
	if !s.awake {
		at = s.home()
	}
	for i := range 14 {
		a := float64(i)/14*2*math.Pi + rand.Float64()*.4
		v := 90 + rand.Float64()*130
		s.sparks = append(s.sparks, spark{at: at, v: pt{math.Cos(a) * v, math.Sin(a)*v - 60}, born: s.now, size: 2.2 + rand.Float64()*2.6, white: i%3 == 0})
	}
}

// face is what the oni feels right now.
func (s *scene) face() string {
	since := s.now - s.acted
	switch s.status.State {
	case "waiting", "listening":
		return "listen"
	case "paused":
		return "sleep"
	case "failed":
		return "worry"
	case "done":
		return "happy"
	case "working":
		if s.awake && since < 1.1 {
			return "work"
		}
		return "think"
	}
	if s.now-s.acted > 60 && s.now > 60 {
		return "sleep"
	}
	return "idle"
}

// here says whether the oni should be beside the pointer, and whether the pointer itself shows.
func (s *scene) here() (oni, arrow bool) {
	if s.style.Hidden || s.status.State == "listening" {
		return false, false
	}
	if s.resting() {
		return s.style.Idle && (s.style.Follow && s.owner != nil), false
	}
	if !s.awake {
		return false, false
	}
	switch s.status.State {
	case "done", "failed":
		return s.now-s.statusAt < 3.2, s.now-s.statusAt < .5
	case "paused":
		return true, s.now-s.statusAt < 4
	}
	return true, s.now-s.acted < 20 || s.status.State == "waiting"
}

// step moves everything on and answers whether anything still moves.
// catchUp brings the clock to where the next step will be, dt after the last. With
// nothing moving that one can be long ago, and what is stamped now would look old at once.
func (s *scene) catchUp(dt float64) {
	if !s.frozen {
		s.now += dt - s.ahead
		s.ahead = dt
	}
}

func (s *scene) step(dt float64) (moving bool) {
	s.wall = time.Now()
	if s.frozen {
		s.ahead = 0
		return false
	}
	s.now += dt - s.ahead
	s.ahead = 0
	dt = math.Min(dt, .05)
	soft := !s.style.Still
	oni, arrow := s.here()
	want := func(b bool) float64 {
		if b {
			return 1
		}
		return 0
	}
	s.show.to(want(oni), 260, 26, dt)
	s.arrow.to(want(arrow), 320, 32, dt)
	moving = !s.show.rests(want(oni)) || !s.arrow.rests(want(arrow))

	s.follow()
	if s.flying != nil {
		var u float64
		s.tip, u, s.angle = s.flying.at(s.now)
		if soft {
			away := math.Mod(s.angle+math.Pi*3/4+math.Pi*3, math.Pi*2) - math.Pi
			s.tilt.to(clamp(away, -.6, .6)*math.Sin(math.Pi*u), 900, 50, dt)
			if s.style.Trail && s.style.Pointer != "tail" && (len(s.drops) == 0 || s.drops[len(s.drops)-1].at.sub(s.tip).len() > 9) {
				s.drops = append(s.drops, drop{s.tip.add(pt{9, 11}.mul(s.size)), s.now})
			}
		}
		if u >= 1 {
			s.flying = nil
			if s.action == "click" || s.action == "right" || s.action == "double" {
				s.press.v = -9
				s.squash.v -= 3.2
			}
		}
		moving = true
	} else {
		s.tilt.to(0, 420, 30, dt)
	}
	s.press.to(0, 700, 34, dt)
	moving = moving || !s.tilt.rests(0) || !s.press.rests(0)

	if s.resting() && s.owner != nil && s.style.Follow {
		s.tip = *s.owner
	}
	at := s.tip.add(s.offset())
	if s.show.x < .02 && !oni {
		s.bx, s.by = spring{x: at.x}, spring{x: at.y}
	}
	if soft {
		s.bx.to(at.x, 120, 15.8, dt)
		s.by.to(at.y, 120, 15.8, dt)
	} else {
		s.bx, s.by = spring{x: at.x}, spring{x: at.y}
	}
	near := math.Abs(s.bx.x-at.x) < .2 && math.Abs(s.by.x-at.y) < .2 && math.Abs(s.bx.v)+math.Abs(s.by.v) < 2
	moving = moving || oni && !near

	// it taps along while it types
	if s.action == "type" && s.flying == nil && s.now-s.acted < 1 && s.now-s.tapAt > .13 && soft {
		s.tapAt = s.now
		s.squash.v -= 1.9
	}
	moving = moving || s.now-s.acted < .9
	s.squash.to(0, 260, 13, dt)
	if s.status.State == "waiting" && soft && s.now-s.hopAt > 1.7 {
		s.hopAt = s.now
		s.squash.v -= 4.5
	}
	gx, gy := 0.0, 0.0
	switch s.face() {
	case "work", "listen":
		d := s.tip.sub(pt{s.bx.x, s.by.x})
		if l := d.len(); l > 1 {
			gx, gy = d.x/l*2.6, d.y/l*2.2
		}
	case "idle":
		gx, gy = 1.8*math.Sin(s.now*.7), .8*math.Sin(s.now*.43)
	}
	s.gazeX.to(gx, 180, 22, dt)
	s.gazeY.to(gy, 180, 22, dt)
	if s.now > s.blinkAt+.13 {
		s.blinkAt = s.now + 2.4 + rand.Float64()*3.4
	}

	label := s.style.Labels && s.label != "" && oni && !s.resting() && s.status.State == "working" && s.now-s.acted < 6
	s.labelIn.to(want(label), 300, 30, dt)
	moving = moving || !s.labelIn.rests(want(label))
	lit := s.style.Glow && s.status.State == "working"
	s.glow.to(want(lit), 30, 11, dt)
	moving = moving || !s.glow.rests(want(lit))

	s.drops = slices.DeleteFunc(s.drops, func(d drop) bool { return s.now-d.born > .42 })
	s.ripples = slices.DeleteFunc(s.ripples, func(r ripple) bool { return s.now-r.born > .75 })
	s.sparks = slices.DeleteFunc(s.sparks, func(p spark) bool { return s.now-p.born > .9 })
	for i := range s.sparks {
		p := &s.sparks[i]
		p.v.y += 420 * dt
		p.v = p.v.mul(1 - 1.6*dt)
		p.at = p.at.add(p.v.mul(dt))
	}
	if s.frame != nil && s.now-s.frameAt > 1.5 && s.action != "ask" {
		s.frame = nil
	}
	moving = moving || len(s.drops)+len(s.ripples)+len(s.sparks) > 0 || s.frame != nil && s.now-s.frameAt < 1.6
	if s.stepNotes() {
		moving = true
	}
	if s.pill.step(dt) {
		moving = true
	}
	return moving
}

// restful is how long the stage may wait for the next frame when nothing moves:
// breathing needs few frames, an empty screen none.
func (s *scene) restful() time.Duration {
	if s.frozen {
		return time.Hour
	}
	if s.show.x > .02 || s.pill.visible() {
		if s.style.Still {
			return 500 * time.Millisecond
		}
		return 33 * time.Millisecond
	}
	if len(s.notes) > 0 {
		return 500 * time.Millisecond
	}
	return time.Hour
}

func (s *scene) put(name string, o *outputInfo, c *canvas, at pt) {
	s.revs++
	s.pictures[name] = &picture{name: name, output: o.Name, c: c, at: pt{math.Round(at.x), math.Round(at.y)}, rev: s.revs}
}

// draw makes this frame's pictures, back to front in layerOrder.
func (s *scene) draw() map[string]*picture {
	for name := range s.pictures {
		if name != "pill" && !isNote(name) && name[0] != '~' {
			delete(s.pictures, name)
		}
	}
	s.drawNotes()
	if s.tucked {
		for name := range s.pictures {
			if !(s.keep && isNote(name)) {
				delete(s.pictures, name)
			}
		}
		return s.pictures
	}
	s.drawGlow()
	if s.style.Hidden {
		s.pill.draw()
		return s.pictures
	}
	s.drawFrame()
	s.drawRipples()
	s.drawScroll()
	s.drawDrops()
	s.drawSparks()
	if s.show.x > .02 && s.style.Mascot != "" {
		if s.style.Pointer == "tail" && s.arrow.x > .02 {
			s.drawTail()
		}
		s.drawOni()
	}
	if s.arrow.x > .02 && s.show.x > .02 {
		s.drawArrow()
	}
	s.drawLabel()
	s.pill.draw()
	return s.pictures
}

// layerOrder is back to front.
var layerOrder = []string{"~top", "~bottom", "~left", "~right", "frame", "ripples", "scroll", "drops", "tail", "oni", "sparks", "arrow", "label"}

func (s *scene) local(o *outputInfo, p pt) pt { return pt{p.x - float64(o.X), p.y - float64(o.Y)} }

func (s *scene) drawArrow() {
	o := s.outAt(s.tip)
	if o == nil {
		return
	}
	tip := s.local(o, s.tip)
	pad := s.arrowSide() * .55
	corner := pt{math.Floor(tip.x - pad), math.Floor(tip.y - pad)}
	c := newCanvas(pad*3.2, pad*3.2, o.Scale)
	c.at = corner
	big := s.arrowSide() * (1 + clamp(s.press.x, -.3, .1)) * (.6 + .4*clamp(s.arrow.x, 0, 1.1))
	turn := s.tilt.x
	if s.status.State == "waiting" && s.action == "ask" && !s.style.Still {
		// it nudges towards what the owner is to press
		n := math.Max(0, math.Sin(s.now*4.2)) * 5
		tip = tip.add(pt{n, n})
	}
	c.sprite(s.art.pointer, place{at: tip, anchor: pt{tipAt, tipAt}, size: pt{big, big}, turn: turn, alpha: clamp(s.arrow.x, 0, 1)})
	s.put("arrow", o, c, corner)
}

func (s *scene) speed() (v pt, fast float64) {
	v = pt{s.bx.v, s.by.v}
	return v, clamp(v.len()/3600, 0, .24)
}

func (s *scene) drawOni() {
	mid := pt{s.bx.x, s.by.x}
	o := s.outAt(mid)
	if o == nil {
		return
	}
	at := s.local(o, mid)
	side := s.bodySide()
	pad := side * .95
	corner := pt{math.Floor(at.x - pad), math.Floor(at.y - pad)}
	c := newCanvas(pad*2, pad*2, o.Scale)
	c.at = corner
	s.paintOni(c, at, side*(.5+.5*clamp(s.show.x, 0, 1.15)), clamp(s.show.x*1.4, 0, 1), s.face())
	s.put("oni", o, c, corner)
}

// paintOni draws the oni with its middle at the point, breathing, squashed and leaning as it moves.
func (s *scene) paintOni(c *canvas, at pt, side, alpha float64, face string) {
	calm := 0.0
	if !s.style.Still {
		calm = math.Sin(s.now * 2.6)
	}
	v, fast := s.speed()
	stretch := .018*calm - clamp(s.squash.x, -.22, .3)*.9
	turn := clamp(v.x/3800, -.34, .34) + s.tilt.x*.15
	bob := 1.3 * calm
	if face == "sleep" {
		stretch -= .05
		turn += .1
	}
	if face == "think" && !s.style.Still {
		turn += .055 * math.Sin(s.now*1.9)
	}
	p := place{at: at.add(pt{0, side*.33 - bob - math.Max(0, -s.squash.x)*26}), anchor: pt{.5, .83}, size: pt{side, side}, turn: turn, stretchAlong: math.Pi / 2, stretch: stretch, alpha: alpha}
	if fast > .03 {
		p.stretchAlong, p.stretch = math.Atan2(v.y, v.x), fast
	}
	c.sprite(s.art.body, p)
	if face != "happy" && face != "sleep" && s.now > s.blinkAt && !s.style.Still {
		face = "blink"
	}
	look := pt{s.gazeX.x, s.gazeY.x}.mul(side / 70)
	f := p
	f.at = f.at.add(look)
	c.sprite(s.art.faces[face], f)
	head := at.add(pt{side * .34, -side * .36})
	white := rgba{1, 1, 1, alpha}
	switch face {
	case "think", "blink":
		if s.status.State != "working" || s.style.Still || s.labelIn.x > .3 {
			break
		}
		for i := range 3 {
			t := math.Mod(s.now*1.5-float64(i)*.28+3, 1.4)
			up := math.Max(0, math.Sin(math.Pi*clamp(t, 0, 1)))
			r := (1.5 + .75*float64(i)) * side / 64 * (.75 + .45*up)
			q := head.add(pt{float64(i) * 6.2 * side / 64, -float64(i)*4.6*side/64 - up*2.4})
			c.fill((&path{}).circle(q, r+1.1), flat(rgba{.06, .05, .12, .55 * alpha}))
			c.fill((&path{}).circle(q, r), flat(white.mix(s.art.glow, .25*(1-up))))
		}
	case "sleep":
		for i := range 2 {
			t := math.Mod(s.now*.45+float64(i)*.5, 1)
			z := layout("z", (7+4*t)*side/64, strong, 40, 1)
			q := head.add(pt{(2 + t*9) * side / 64, (-2 - t*15) * side / 64})
			c.write(z, q.add(pt{.8, .8}), rgba{.06, .05, .12, .5 * math.Sin(math.Pi*t) * alpha})
			c.write(z, q, white.fade(math.Sin(math.Pi*t)))
		}
	}
}

// drawTail runs from the spade to the oni and hangs a little, as something soft would.
func (s *scene) drawTail() {
	o := s.outAt(s.tip)
	if o == nil {
		return
	}
	tip, body := s.local(o, s.tip), s.local(o, pt{s.bx.x, s.by.x})
	a := math.Pi/4 + s.tilt.x
	axis := pt{math.Cos(a), math.Sin(a)}
	start := tip.add(axis.mul(s.arrowSide() * .62))
	way := body.sub(start)
	end := body.add(pt{0, s.bodySide() * .16})
	l := way.len()
	one, two := start.add(axis.mul(l*.45)), end.add(pt{-way.y, way.x}.mul(.42)).sub(way.mul(.1)).add(pt{0, l * .12})
	points := make([]pt, 0, 25)
	for i := range 25 {
		t := float64(i) / 24
		k := 1 - t
		wag := 0.0
		if !s.style.Still {
			wag = math.Sin(s.now*3.1-t*4) * 1.6 * math.Sin(math.Pi*t)
		}
		q := start.mul(k * k * k).add(one.mul(3 * k * k * t)).add(two.mul(3 * k * t * t)).add(end.mul(t * t * t))
		points = append(points, q.add(pt{-axis.y * wag, axis.x * wag}))
	}
	lo, hi := points[0], points[0]
	for _, p := range points {
		lo, hi = pt{math.Min(lo.x, p.x), math.Min(lo.y, p.y)}, pt{math.Max(hi.x, p.x), math.Max(hi.y, p.y)}
	}
	corner := pt{math.Floor(lo.x - 12), math.Floor(lo.y - 12)}
	c := newCanvas(hi.x-corner.x+12, hi.y-corner.y+12, o.Scale)
	c.at = corner
	fade := clamp(s.arrow.x*s.show.x, 0, 1)
	wide := func(t float64) float64 { return (3.4 + 2.4*t) * s.size }
	red, dark := hex("#ff3450").fade(fade), hex("#a80f45").fade(fade)
	c.fill((&path{}).stroke(points, func(t float64) float64 { return wide(t) + 2.2 }), flat(rgba{.05, .02, .08, .34 * fade}))
	c.fill((&path{}).stroke(points, wide), along(points[0], points[len(points)-1], red, dark))
	shine := make([]pt, len(points))
	for i, p := range points {
		shine[i] = p.add(pt{-.5, -.9}.mul(s.size))
	}
	c.fill((&path{}).stroke(shine[1:len(shine)-3], func(t float64) float64 { return wide(t) * .26 }), flat(hex("#ffc9b8").fade(.85*fade)))
	s.put("tail", o, c, corner)
}

func (s *scene) box(points []pt, pad float64) (o *outputInfo, corner, size pt) {
	o = s.outAt(points[len(points)-1])
	if o == nil {
		return nil, pt{}, pt{}
	}
	lo, hi := pt{math.Inf(1), math.Inf(1)}, pt{math.Inf(-1), math.Inf(-1)}
	for _, p := range points {
		q := s.local(o, p)
		lo, hi = pt{math.Min(lo.x, q.x), math.Min(lo.y, q.y)}, pt{math.Max(hi.x, q.x), math.Max(hi.y, q.y)}
	}
	corner = pt{math.Floor(math.Max(-pad, lo.x-pad)), math.Floor(math.Max(-pad, lo.y-pad))}
	size = pt{math.Min(hi.x+pad, float64(o.Width)+pad) - corner.x, math.Min(hi.y+pad, float64(o.Height)+pad) - corner.y}
	if size.x < 1 || size.y < 1 {
		return nil, corner, size
	}
	return o, corner, size
}

func (s *scene) drawDrops() {
	if len(s.drops) == 0 {
		return
	}
	points := make([]pt, len(s.drops))
	for i, d := range s.drops {
		points[i] = d.at
	}
	o, corner, size := s.box(points, 10)
	if o == nil {
		return
	}
	c := newCanvas(size.x, size.y, o.Scale)
	c.at = corner
	for _, d := range s.drops {
		t := (s.now - d.born) / .42
		at := s.local(o, d.at).add(pt{0, t * t * 6})
		c.fill((&path{}).circle(at, (4.4*(1-t)+.6)*s.size), flat(s.art.glow.fade(.62*(1-t))))
		c.fill((&path{}).circle(at.add(pt{-1, -1.2}.mul(s.size*(1-t))), 1.3*(1-t)*s.size), flat(rgba{1, 1, 1, .7 * (1 - t)}))
	}
	s.put("drops", o, c, corner)
}

func (s *scene) drawRipples() {
	var live []ripple
	for _, r := range s.ripples {
		if s.now >= r.born {
			live = append(live, r)
		}
	}
	if len(live) == 0 {
		return
	}
	last := live[len(live)-1]
	o := s.outAt(last.at)
	if o == nil {
		return
	}
	at := s.local(o, last.at)
	const reach = 46
	corner := pt{math.Floor(at.x - reach), math.Floor(at.y - reach)}
	c := newCanvas(reach*2, reach*2, o.Scale)
	c.at = corner
	for ring := range 2 {
		if ring == 1 && !last.double {
			break
		}
		t := (s.now - last.born - float64(ring)*.13) / .6
		if t <= 0 || t >= 1 {
			continue
		}
		e := 1 - math.Pow(1-t, 3)
		r := (7 + 29*e) * s.size
		c.fill(ringPath(at, r+2, 4.4*(1-t)+.4), flat(rgba{.05, .04, .1, .28 * (1 - t)}))
		c.fill(ringPath(at, r, 3.4*(1-t)+.6), flat(s.art.glow.mix(rgba{1, 1, 1, 1}, .25).fade(1-t)))
	}
	s.put("ripples", o, c, corner)
}

// drawScroll runs three chevrons beside the pointer, the way the page is turned.
func (s *scene) drawScroll() {
	t := (s.now - s.acted) / .85
	if s.action != "scroll" || t >= 1 || s.flying != nil || s.show.x < .02 {
		return
	}
	o := s.outAt(s.tip)
	if o == nil {
		return
	}
	d := map[string]pt{"up": {0, -1}, "left": {-1, 0}, "right": {1, 0}}[s.way]
	if d == (pt{}) {
		d = pt{0, 1}
	}
	mid := s.local(o, s.tip).add(pt{-20, 2}.mul(s.size))
	const reach = 40
	corner := pt{math.Floor(mid.x - reach), math.Floor(mid.y - reach)}
	c := newCanvas(reach*2, reach*2, o.Scale)
	c.at = corner
	for i := range 3 {
		a := math.Sin(math.Pi * clamp(t*1.7-float64(i)*.22, 0, 1))
		if s.style.Still {
			a = 1 - t
		}
		if a <= 0 {
			continue
		}
		at := mid.add(d.mul((float64(i-1)*9 + 6*t) * s.size))
		wing := pt{-d.y, d.x}.mul(6.5 * s.size)
		back := d.mul(-5 * s.size)
		line := []pt{at.add(back).add(wing), at, at.add(back).sub(wing)}
		c.fill((&path{}).stroke(line, even(5.4*s.size)), flat(rgba{.05, .04, .1, .4 * a}))
		c.fill((&path{}).stroke(line, even(3*s.size)), flat(s.art.glow.mix(rgba{1, 1, 1, 1}, .35).fade(a)))
	}
	s.put("scroll", o, c, corner)
}

func ringPath(at pt, r, wide float64) *path {
	points := make([]pt, 0, 49)
	for i := range 49 {
		a := float64(i) / 48 * 2 * math.Pi
		points = append(points, at.add(pt{math.Cos(a), math.Sin(a)}.mul(r)))
	}
	return (&path{}).stroke(points, even(wide))
}

func (s *scene) drawSparks() {
	if len(s.sparks) == 0 {
		return
	}
	points := make([]pt, len(s.sparks))
	for i, p := range s.sparks {
		points[i] = p.at
	}
	o, corner, size := s.box(points, 12)
	if o == nil {
		return
	}
	c := newCanvas(size.x, size.y, o.Scale)
	c.at = corner
	for _, p := range s.sparks {
		t := (s.now - p.born) / .9
		col := s.art.glow.mix(rgba{1, 1, 1, 1}, .15)
		if p.white {
			col = rgba{1, 1, 1, 1}
		}
		at, r := s.local(o, p.at), p.size*s.size*(1-t*t)
		c.fill((&path{}).circle(at, r+.8), flat(rgba{.05, .04, .1, .25 * (1 - t)}))
		c.fill((&path{}).circle(at, r), flat(col.fade(1-t*t)))
	}
	s.put("sparks", o, c, corner)
}

// drawFrame outlines the control a step is about.
func (s *scene) drawFrame() {
	if s.frame == nil {
		return
	}
	t := s.now - s.frameAt
	alpha := clamp(t/.14, 0, 1)
	if s.action != "ask" {
		alpha *= clamp((1.5-t)/.35, 0, 1)
	} else if !s.style.Still {
		alpha *= .78 + .22*math.Sin(s.now*4.2)
	}
	// it closes in, and gives with the press
	grow := 5 + 9*math.Pow(1-clamp(t/.22, 0, 1), 3) + 11*clamp(s.press.x, -.3, .1)
	x, y, w, h := s.frame[0]-grow, s.frame[1]-grow, s.frame[2]+2*grow, s.frame[3]+2*grow
	o := s.outAt(pt{x + w/2, y + h/2})
	if o == nil || alpha <= 0 {
		return
	}
	at := s.local(o, pt{x, y})
	const pad = 12
	corner := pt{math.Floor(at.x - pad), math.Floor(at.y - pad)}
	c := newCanvas(w+2*pad+1, h+2*pad+1, o.Scale)
	c.at = corner
	r := math.Min(11, math.Min(w, h)/2)
	rim := func(wide float64) *path {
		p := (&path{}).rounded(at.x-wide/2, at.y-wide/2, w+wide, h+wide, r+wide/2)
		// the hole winds the other way
		in := (&path{}).rounded(at.x+wide/2, at.y+wide/2, w-wide, h-wide, math.Max(1, r-wide/2))
		p.parts = append(p.parts, reversed(in.parts[0]))
		return p
	}
	c.shadowOf(rim(5), 9, s.art.glow.fade(.75*alpha))
	c.fill(rim(4.6), flat(rgba{.05, .04, .1, .32 * alpha}))
	c.fill(rim(2.6), flat(s.art.glow.mix(rgba{1, 1, 1, 1}, .3).fade(alpha)))
	s.put("frame", o, c, corner)
}

func (c *canvas) shadowOf(p *path, blur float64, col rgba) { c.shadow(p, blur, 0, col) }

func reversed(part []seg) []seg {
	end := func(q seg) pt { return []pt{q.a, q.a, q.b, q.c}[q.n] }
	out := []seg{{n: 0, a: end(part[len(part)-1])}}
	for i := len(part) - 1; i > 0; i-- {
		to := end(part[i-1])
		switch q := part[i]; q.n {
		case 1:
			out = append(out, seg{n: 1, a: to})
		case 2:
			out = append(out, seg{n: 2, a: q.a, b: to})
		case 3:
			out = append(out, seg{n: 3, a: q.b, b: q.a, c: to})
		}
	}
	return out
}

// tone is the ground and ink of labels and the pill.
func (s *scene) tone() (ground, edge, ink, quiet rgba) {
	if s.style.Dark {
		return hex("#14121cf2"), rgba{1, 1, 1, .13}, hex("#f7f5fb"), hex("#b3afc2")
	}
	return hex("#fdfcfff5"), rgba{.08, .06, .16, .13}, hex("#17151f"), hex("#625e70")
}

func (s *scene) drawLabel() {
	if s.labelIn.x < .02 || s.label == "" {
		return
	}
	mid := pt{s.bx.x, s.by.x}
	o := s.outAt(mid)
	if o == nil {
		return
	}
	if s.action == "key" {
		s.drawKeys(o, mid)
		return
	}
	p := layout(s.label, 12.5*math.Sqrt(s.size), strong, 260, 1)
	w, h := p.w+20, p.leading+9
	at := s.local(o, mid)
	x, y := at.x+s.bodySide()*.42, at.y-h/2+4
	if x+w+10 > float64(o.Width) {
		x = at.x - s.bodySide()*.42 - w
	}
	x = clamp(x, 6, math.Max(6, float64(o.Width)-w-6))
	y = clamp(y, 6, math.Max(6, float64(o.Height)-h-6))
	in := clamp(s.labelIn.x, 0, 1)
	x += (1 - in) * -6
	const pad = 12
	corner := pt{math.Floor(x - pad), math.Floor(y - pad)}
	c := newCanvas(w+2*pad+1, h+2*pad+1, o.Scale)
	c.at = corner
	ground, edge, ink, _ := s.tone()
	shape := (&path{}).rounded(x, y, w, h, h/2)
	c.shadow(shape, 8, 3, rgba{.02, .02, .06, .34})
	c.fill((&path{}).rounded(x-1, y-1, w+2, h+2, h/2+1), flat(edge))
	c.fill(shape, flat(ground))
	c.write(p, pt{x + 10, y + 4}, ink)
	c.dim(in)
	s.put("label", o, c, corner)
}

// drawKeys shows a shortcut as the keys it is, each going down in its turn.
func (s *scene) drawKeys(o *outputInfo, mid pt) {
	type key struct {
		words para
		w     float64
	}
	var keys []key
	w := 0.0
	size := math.Sqrt(s.size)
	for _, name := range strings.Split(s.label, "+") {
		if name = strings.TrimSpace(name); name == "" {
			name = "+"
		}
		r := []rune(name)
		p := layout(strings.ToUpper(string(r[:1]))+string(r[1:]), 12.5*size, strong, 180, 1)
		k := key{p, math.Max(p.w+16, 26*size)}
		keys, w = append(keys, k), w+k.w+5
	}
	w -= 5
	h := 26 * size
	at := s.local(o, mid)
	x, y := at.x+s.bodySide()*.42, at.y-h/2+4
	if x+w+10 > float64(o.Width) {
		x = at.x - s.bodySide()*.42 - w
	}
	x = clamp(x, 6, math.Max(6, float64(o.Width)-w-6))
	y = clamp(y, 6, math.Max(6, float64(o.Height)-h-9))
	const pad = 12
	corner := pt{math.Floor(x - pad), math.Floor(y - pad)}
	c := newCanvas(w+2*pad+1, h+2*pad+4, o.Scale)
	c.at = corner
	ground, edge, ink, _ := s.tone()
	ground.a, edge.a = 1, math.Min(1, edge.a*2.2)
	for i, k := range keys {
		down := 0.0
		if !s.style.Still {
			down = 2.6 * math.Sin(math.Pi*clamp((s.now-s.acted-.06-float64(i)*.07)/.2, 0, 1))
		}
		foot := (&path{}).rounded(x-1, y-1+2.6, k.w+2, h+2, 8)
		c.shadow(foot, 6, 2, rgba{.02, .02, .06, .3})
		c.fill(foot, flat(ground.mix(ink, .34)))
		c.fill((&path{}).rounded(x-1, y-1+down, k.w+2, h+2, 8), flat(edge.mix(ground, .5)))
		c.fill((&path{}).rounded(x, y+down, k.w, h, 7), flat(ground.mix(ink, .06)))
		c.write(k.words, pt{x + (k.w-k.words.w)/2, y + down + (h-k.words.leading)/2}, ink)
		x += k.w + 5
	}
	c.dim(clamp(s.labelIn.x, 0, 1))
	s.put("label", o, c, corner)
}

// drawGlow lights the edges of the output Oni works on, in thin strips the stage stretches.
func (s *scene) drawGlow() {
	names := []string{"~top", "~bottom", "~left", "~right"}
	if s.glow.x < .02 {
		for _, n := range names {
			delete(s.pictures, n)
		}
		return
	}
	o := s.out(s.pill.output)
	if o == nil {
		if len(s.outs) == 0 {
			return
		}
		o = &s.outs[0]
	}
	beat := 1.0
	if !s.style.Still {
		beat = .82 + .18*math.Sin(s.now*1.7)
	}
	const deep = 30
	level := math.Round(s.glow.x*beat*24) / 24
	if old := s.pictures["~top"]; old != nil && old.output == o.Name && old.c.k == level {
		return
	}
	for i, n := range names {
		w, h := 1.0, float64(deep)
		if i > 1 {
			w, h = h, w
		}
		c := newCanvas(w, h, 1)
		for d := range deep {
			t := 1 - (float64(d)+.5)/deep
			a := math.Pow(t, 2.4) * .62 * level
			x, y := 0, d
			switch i {
			case 1:
				y = deep - 1 - d
			case 2:
				x, y = d, 0
			case 3:
				x, y = deep-1-d, 0
			}
			over(c.Pix[y*c.Stride+x*4:], s.art.glow, a)
		}
		c.k = level
		at := []pt{{0, 0}, {0, float64(o.Height - deep)}, {0, 0}, {float64(o.Width - deep), 0}}[i]
		s.put(n, o, c, at)
	}
}

// stretched is the size a picture is shown at: the glow's strips run along a whole edge.
func (s *scene) stretched(p *picture) (w, h int) {
	o := s.out(p.output)
	b := p.c.Bounds()
	switch p.name {
	case "~top", "~bottom":
		return o.Width, b.Dy()
	case "~left", "~right":
		return b.Dx(), o.Height
	}
	return int(math.Round(float64(b.Dx()) / p.c.k)), int(math.Round(float64(b.Dy()) / p.c.k))
}
