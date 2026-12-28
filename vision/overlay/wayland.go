package overlay

import (
	"errors"
	"math"
	"os"
	"slices"
	"strconv"
	"time"

	"ryoni-vision/wl"
)

// The Wayland stage. Each output gets one see-through layer over everything,
// with a subsurface per picture; the pill has a layer of its own, because it
// keeps clear of bars and takes clicks, which the rest never does.

type waylandStage struct {
	c *wl.Conn
	compositor, shm, subs, ports, layers,
	shapes, seat, sizes uint32
	outs    []*waylandOut
	pointer uint32
	shape   uint32
	touch   uint32
	pill    *waylandPill
	over    bool // the pointer is on the pill
	events  chan func() error
	hear    stageHears
	waiting int // frame callbacks still to come
	settled []func()
	starved bool // a picture found no free buffer
}

type waylandOut struct {
	outputInfo
	global    uint32
	id        uint32
	mode      [2]int
	turned    bool
	whole     int32
	x, y      int
	logical   bool // the size came from xdg-output
	rate      float64
	layer     *waylandLayer
	restUntil time.Time
}

type waylandLayer struct {
	surface, role, port uint32
	ready, mapped       bool
	blank               *slab
	parts               map[string]*piece
	order               []string
}

type waylandPill struct {
	piece
	role   uint32
	output string
	high   bool
	ready  bool
	region [4]int
	blank  *slab
}

// piece is one picture on screen.
type piece struct {
	surface, sub, port uint32
	at                 pt
	rev                int
	w, h               int
	slabs              []*slab
	hidden             bool
}

// slab is one piece of shared memory with one buffer in it.
type slab struct {
	pool, buffer uint32
	fd, w, h     int
	data         []byte
	busy         bool
}

const allSides = 1 | 2 | 4 | 8

func openWayland(hear stageHears) (*waylandStage, error) {
	c, err := wl.Dial()
	if err != nil {
		return nil, err
	}
	s := &waylandStage{c: c, hear: hear}
	fail := func(err error) (*waylandStage, error) { c.Close(); return nil, err }
	s.compositor, _ = c.Bind("wl_compositor", 4, nil)
	s.shm, _ = c.Bind("wl_shm", 1, nil)
	s.subs, _ = c.Bind("wl_subcompositor", 1, nil)
	s.ports, _ = c.Bind("wp_viewporter", 1, nil)
	s.layers, _ = c.Bind("zwlr_layer_shell_v1", 4, nil)
	if s.layers == 0 {
		return fail(errors.New("this desktop has no layer shell"))
	}
	if s.compositor*s.shm*s.subs*s.ports == 0 {
		return fail(errors.New("this desktop lacks viewports or subsurfaces"))
	}
	s.shapes, _ = c.Bind("wp_cursor_shape_manager_v1", 1, nil)
	s.sizes, _ = c.Bind("zxdg_output_manager_v1", 3, nil)
	for _, g := range slices.Clone(c.All) {
		if g.Interface == "wl_output" {
			s.addOutput(g)
		}
	}
	s.seat, _ = c.Bind("wl_seat", 5, s.onSeat)
	for range 2 {
		if err := c.Roundtrip(); err != nil {
			return fail(err)
		}
	}
	if len(s.outs) == 0 {
		return fail(errors.New("no screen is on"))
	}
	c.Changed = func(g wl.Global, here bool) {
		if g.Interface != "wl_output" {
			return
		}
		if here {
			s.addOutput(g)
			return
		}
		for i, o := range s.outs {
			if o.global == g.Name {
				if s.pill != nil && s.pill.output == o.Name {
					s.closePill()
				}
				s.closeLayer(o)
				s.outs = append(s.outs[:i], s.outs[i+1:]...)
				s.hear.outputs()
				break
			}
		}
	}
	s.events = make(chan func() error, 64)
	go func() {
		for e := range c.Events {
			s.events <- func() error { return c.Dispatch(e, true) }
		}
		s.events <- func() error { return errors.New("the desktop closed the connection") }
	}()
	return s, nil
}

func (s *waylandStage) name() string              { return "wayland" }
func (s *waylandStage) wake() <-chan func() error { return s.events }
func (s *waylandStage) close()                    { s.c.Flush(); s.c.Close() }

func (s *waylandStage) outputs() []outputInfo {
	var out []outputInfo
	for _, o := range s.outs {
		if o.Width > 0 && o.Height > 0 {
			out = append(out, o.outputInfo)
		}
	}
	return out
}

// pace is the time of one frame on the fastest screen.
func (s *waylandStage) pace() time.Duration {
	rate := 60.0
	for _, o := range s.outs {
		rate = max(rate, o.rate)
	}
	return time.Duration(float64(time.Second) / min(rate, 165))
}

func (s *waylandStage) addOutput(g wl.Global) {
	o := &waylandOut{global: g.Name, whole: 1}
	o.Name = "output-" + strconv.Itoa(int(g.Name))
	o.Scale = 1
	done := func() {
		w, h := o.mode[0], o.mode[1]
		if o.turned {
			w, h = h, w
		}
		if !o.logical {
			o.X, o.Y = o.x, o.y
			o.Width, o.Height = w/int(o.whole), h/int(o.whole)
		}
		if o.Width > 0 {
			o.Scale = math.Round(float64(w)/float64(o.Width)*120) / 120
		}
		s.hear.outputs()
	}
	id, version := s.c.BindTo(g, 4, func(op uint16, a *wl.Args) {
		switch op {
		case 0:
			o.x, o.y = int(a.Int()), int(a.Int())
			a.Int()
			a.Int()
			a.Int()
			_, _ = a.String(), a.String()
			o.turned = a.Int()%2 == 1
		case 1:
			if a.Uint()&1 != 0 {
				o.mode = [2]int{int(a.Int()), int(a.Int())}
				o.rate = float64(a.Int()) / 1000
			}
		case 2:
			done()
		case 3:
			o.whole = max(1, a.Int())
		case 4:
			o.Name = a.String()
		}
	})
	o.id = id
	if s.sizes != 0 {
		s.c.Send(s.sizes, 1, s.c.New(func(op uint16, a *wl.Args) {
			switch op {
			case 0:
				o.X, o.Y = int(a.Int()), int(a.Int())
			case 1:
				o.Width, o.Height, o.logical = int(a.Int()), int(a.Int()), true
			case 3:
				if version < 4 {
					o.Name = a.String()
				}
			case 2:
				done()
			}
		}), id)
	}
	s.outs = append(s.outs, o)
}

func (s *waylandStage) onSeat(op uint16, a *wl.Args) {
	if op != 0 {
		return
	}
	can := a.Uint()
	if can&1 != 0 && s.pointer == 0 {
		serial := uint32(0)
		s.pointer = s.c.New(func(op uint16, a *wl.Args) {
			if s.pill == nil {
				return
			}
			at := func() { x, y := a.Fixed(), a.Fixed(); s.hand(serial, s.hear.point(x, y)) }
			switch op {
			case 0:
				serial = a.Uint()
				if a.Uint() == s.pill.surface {
					s.over = true
					at()
				}
			case 1:
				if s.over {
					s.over = false
					s.hear.leave()
				}
			case 2:
				if s.over {
					a.Uint()
					at()
				}
			case 3:
				if s.over {
					a.Uint()
					a.Uint()
					if a.Uint() == 0x110 {
						s.hear.press(a.Uint() == 1)
					}
				}
			}
		})
		s.c.Send(s.seat, 0, s.pointer)
		if s.shapes != 0 {
			s.shape = s.c.New(nil)
			s.c.Send(s.shapes, 1, s.shape, s.pointer)
		}
	}
	if can&4 != 0 && s.touch == 0 {
		s.touch = s.c.New(func(op uint16, a *wl.Args) {
			switch op {
			case 0:
				a.Uint()
				a.Uint()
				if a.Uint() == surfaceOf(s.pill) {
					a.Int()
					s.hear.point(a.Fixed(), a.Fixed())
					s.hear.press(true)
				}
			case 1:
				s.hear.press(false)
				s.hear.leave()
			case 4:
				s.hear.leave()
			}
		})
		s.c.Send(s.seat, 2, s.touch)
	}
}

func surfaceOf(p *waylandPill) uint32 {
	if p == nil {
		return 0
	}
	return p.surface
}

func (s *waylandStage) hand(serial uint32, button bool) {
	if s.shape != 0 {
		s.c.Send(s.shape, 1, serial, map[bool]uint32{false: 1, true: 4}[button])
	}
}

func (s *waylandStage) surface(takesClicks bool) (surface, port uint32) {
	surface = s.c.New(nil)
	s.c.Send(s.compositor, 0, surface)
	port = s.c.New(nil)
	s.c.Send(s.ports, 1, port, surface)
	if !takesClicks {
		s.region(surface, 0, 0, 0, 0)
	}
	return surface, port
}

func (s *waylandStage) region(surface uint32, x, y, w, h int) {
	r := s.c.New(nil)
	s.c.Send(s.compositor, 1, r)
	if w > 0 && h > 0 {
		s.c.Send(r, 1, x, y, w, h)
	}
	s.c.Send(surface, 5, r)
	s.c.Send(r, 0)
}

func (s *waylandStage) openLayer(o *waylandOut) *waylandLayer {
	l := &waylandLayer{parts: map[string]*piece{}}
	l.surface, l.port = s.surface(false)
	l.role = s.c.New(func(op uint16, a *wl.Args) {
		if o.layer != l {
			return // as for the pill
		}
		if op == 1 {
			s.closeLayer(o)
			return
		}
		serial, w, h := a.Uint(), a.Uint(), a.Uint()
		s.c.Send(l.role, 6, serial)
		if w == 0 || h == 0 {
			w, h = uint32(o.Width), uint32(o.Height)
		}
		s.c.Send(l.port, 2, int(w), int(h))
		l.ready = true
		s.hear.redraw()
	})
	s.c.Send(s.layers, 0, l.role, l.surface, o.id, uint32(3), "ryoni-vision")
	s.c.Send(l.role, 1, uint32(allSides))
	s.c.Send(l.role, 2, -1)
	s.c.Send(l.surface, 6)
	return l
}

func (s *waylandStage) closeLayer(o *waylandOut) {
	l := o.layer
	if l == nil {
		return
	}
	o.layer = nil
	for _, p := range l.parts {
		s.drop(p)
	}
	s.c.Send(l.role, 7)
	s.c.Send(l.port, 0)
	s.c.Send(l.surface, 0)
	if l.blank != nil {
		s.release(l.blank)
	}
}

func (s *waylandStage) drop(p *piece) {
	if p.sub != 0 {
		s.c.Send(p.sub, 0)
	}
	s.c.Send(p.port, 0)
	s.c.Send(p.surface, 0)
	for _, m := range p.slabs {
		s.release(m)
	}
	p.slabs = nil
}

func (s *waylandStage) openPill(o *waylandOut, w, h int, high bool) {
	p := &waylandPill{output: o.Name, high: high}
	p.surface, p.port = s.surface(true)
	p.role = s.c.New(func(op uint16, a *wl.Args) {
		// closed before the desktop answered: a word about it now ends the connection
		if s.pill != p {
			return
		}
		if op == 1 {
			s.closePill()
			return
		}
		s.c.Send(p.role, 6, a.Uint())
		p.ready = true
		p.rev = 0
		s.hear.redraw()
	})
	s.c.Send(s.layers, 0, p.role, p.surface, o.id, uint32(3), "ryoni-vision-pill")
	s.c.Send(p.role, 0, w, h)
	side := uint32(2) // the bottom
	if high {
		side = 1
	}
	s.c.Send(p.role, 1, side)
	s.region(p.surface, 0, 0, 0, 0)
	s.c.Send(p.surface, 6)
	s.pill = p
}

func (s *waylandStage) closePill() {
	if s.pill == nil {
		return
	}
	s.c.Send(s.pill.role, 7)
	s.drop(&s.pill.piece)
	if s.pill.blank != nil {
		s.release(s.pill.blank)
	}
	s.pill = nil
	if s.over {
		s.over = false
		s.hear.leave()
	}
}

// memory is a buffer of that size the desktop is not reading from.
func (s *waylandStage) memory(p *piece, w, h int) *slab {
	need := w * h * 4
	var m *slab
	for _, q := range p.slabs {
		if !q.busy && (m == nil || len(q.data) >= need) {
			m = q
		}
	}
	if m == nil && len(p.slabs) >= 4 {
		s.starved = true
		return nil
	}
	if m == nil {
		m = &slab{}
		p.slabs = append(p.slabs, m)
	}
	if len(m.data) < need {
		s.release(m)
		size := max(need*5/4, 4096)
		fd, data, err := wl.Memory(size)
		if err != nil {
			return nil
		}
		m.fd, m.data = fd, data
		m.pool = s.c.New(nil)
		s.c.Send(s.shm, 0, m.pool, wl.FD(fd), size)
		s.c.Flush()
	}
	if m.buffer == 0 || m.w != w || m.h != h {
		if m.buffer != 0 {
			s.c.Send(m.buffer, 0)
		}
		m.w, m.h = w, h
		m.buffer = s.c.New(func(uint16, *wl.Args) {
			m.busy = false
			if s.starved {
				s.starved = false
				s.hear.redraw()
			}
		})
		s.c.Send(m.pool, 0, m.buffer, 0, w, h, w*4, uint32(0))
	}
	return m
}

func (s *waylandStage) release(m *slab) {
	if m.data == nil {
		return
	}
	if m.buffer != 0 {
		s.c.Send(m.buffer, 0)
	}
	s.c.Send(m.pool, 1)
	wl.Unmap(m.data)
	wl.CloseFD(m.fd)
	*m = slab{}
}

// upload hands the picture's pixels over. false means every buffer is still being read.
func (s *waylandStage) upload(p *piece, pic *picture, w, h int) bool {
	b := pic.c.Bounds()
	m := s.memory(p, b.Dx(), b.Dy())
	if m == nil {
		return false
	}
	bgra(m.data, pic.c.Pix)
	m.busy = true
	s.c.Send(p.surface, 1, m.buffer, 0, 0)
	s.c.Send(p.surface, 9, 0, 0, b.Dx(), b.Dy())
	if p.w != w || p.h != h {
		s.c.Send(p.port, 2, w, h)
		p.w, p.h = w, h
	}
	p.rev, p.hidden = pic.rev, false
	return true
}

func bgra(to, from []byte) {
	to = to[:len(from)]
	for i := 0; i+3 < len(from); i += 4 {
		to[i], to[i+1], to[i+2], to[i+3] = from[i+2], from[i+1], from[i], from[i+3]
	}
}

// show puts this frame's pictures up. after is called once they really are on screen.
func (s *waylandStage) show(scene *scene, pictures map[string]*picture, after func()) error {
	pill := pictures["pill"]
	for _, o := range s.outs {
		var names []string
		for name, p := range pictures {
			if p.output == o.Name && isNote(name) {
				names = append(names, name)
			}
		}
		slices.Sort(names)
		for _, name := range layerOrder {
			if p := pictures[name]; p != nil && p.output == o.Name {
				names = append(names, name)
			}
		}
		if len(names) == 0 && (o.layer == nil || !o.layer.mapped) {
			continue
		}
		if o.layer == nil {
			o.layer = s.openLayer(o)
		}
		l := o.layer
		if !l.ready {
			continue
		}
		if len(names) > 0 {
			o.restUntil = time.Now().Add(1500 * time.Millisecond)
		} else if time.Now().After(o.restUntil) && !scene.tucked {
			// an empty layer over everything would still keep a game off the screen's own plane
			s.closeLayer(o)
			continue
		}
		s.fill(o, l, scene, pictures, names, after != nil)
	}
	if pill == nil {
		if p := s.pill; p != nil && scene.tucked {
			// a clear picture, not none: taking the layer away would play the desktop's closing animation at every look
			if p.ready && !p.hidden {
				p.hidden, p.rev = true, 0
				if p.blank == nil {
					p.blank = &slab{}
				}
				s.clearBuffer(p.surface, p.blank)
				s.frame(p.surface)
				s.c.Send(p.surface, 6)
			}
		} else if p != nil {
			s.closePill()
		}
	} else if o := s.byName(pill.output); o != nil {
		w, h := scene.stretched(pill)
		if s.pill != nil && (s.pill.output != pill.output || s.pill.high != scene.pill.high) {
			s.closePill()
		}
		if s.pill == nil {
			s.openPill(o, w, h, scene.pill.high)
		}
		if p := s.pill; p.ready && (p.rev != pill.rev || p.hidden) && s.upload(&p.piece, pill, w, h) {
			q := scene.pill.shape
			r := [4]int{int(q[0]), int(q[1]), int(math.Ceil(q[2])), int(math.Ceil(q[3]))}
			if r != p.region {
				p.region = r
				s.region(p.surface, r[0], r[1], r[2], r[3])
			}
			s.frame(p.surface)
			s.c.Send(p.surface, 6)
		}
	}
	if after != nil {
		s.settled = append(s.settled, after)
		if s.waiting == 0 {
			// nothing was on screen; the desktop only has to have read what we sent
			s.c.Send(1, 0, s.c.New(func(uint16, *wl.Args) { s.settledNow() }))
		} else {
			time.AfterFunc(60*time.Millisecond, func() {
				s.events <- func() error { s.waiting = 0; s.settledNow(); return nil }
			})
		}
	}
	return s.c.Flush()
}

func (s *waylandStage) clearBuffer(surface uint32, m *slab) {
	m.busy = false
	if m = s.memory(&piece{slabs: []*slab{m}}, 1, 1); m != nil {
		clear(m.data)
		s.c.Send(surface, 1, m.buffer, 0, 0)
		s.c.Send(surface, 9, 0, 0, 1, 1)
	}
}

func (s *waylandStage) settledNow() {
	for _, f := range s.settled {
		f()
	}
	s.settled = nil
}

func (s *waylandStage) byName(name string) *waylandOut {
	for _, o := range s.outs {
		if o.Name == name {
			return o
		}
	}
	return nil
}

func (s *waylandStage) fill(o *waylandOut, l *waylandLayer, scene *scene, pictures map[string]*picture, names []string, must bool) {
	changed := !l.mapped || must
	if !l.mapped {
		l.blank = &slab{}
		s.clearBuffer(l.surface, l.blank)
		l.mapped = true
	}
	restack := false
	for _, name := range names {
		pic := pictures[name]
		p := l.parts[name]
		if p == nil {
			p = &piece{hidden: true, at: pt{math.Inf(1), 0}}
			p.surface, p.port = s.surface(false)
			p.sub = s.c.New(nil)
			s.c.Send(s.subs, 1, p.sub, p.surface, l.surface)
			l.parts[name] = p
			restack = true
		}
		if p.rev != pic.rev || p.hidden {
			w, h := scene.stretched(pic)
			if s.upload(p, pic, w, h) {
				s.c.Send(p.surface, 6)
				if p.at != pic.at {
					p.at = pic.at
					s.c.Send(p.sub, 1, int(p.at.x), int(p.at.y))
				}
				changed = true
			}
		}
	}
	for name, p := range l.parts {
		if !p.hidden && !slices.Contains(names, name) {
			p.hidden = true
			s.c.Send(p.surface, 1, wl.Nil{}, 0, 0)
			s.c.Send(p.surface, 6)
			changed = true
			if isNote(name) && pictures[name] == nil && !scene.tucked {
				s.drop(p)
				delete(l.parts, name)
			}
		}
	}
	if restack {
		below := l.surface
		for _, name := range names {
			p := l.parts[name]
			s.c.Send(p.sub, 2, below)
			below = p.surface
		}
		changed = true
	}
	if changed {
		s.frame(l.surface)
		s.c.Send(l.surface, 6)
	}
}

// frame asks to hear when this commit was drawn.
func (s *waylandStage) frame(surface uint32) {
	s.waiting++
	s.c.Send(surface, 3, s.c.New(func(uint16, *wl.Args) {
		s.waiting--
		if s.waiting <= 0 {
			s.waiting = 0
			s.settledNow()
			s.hear.drawn()
		}
	}))
}

func waylandHere() bool { return os.Getenv("WAYLAND_DISPLAY") != "" }
