package overlay

import (
	"errors"
	"image"
	"math"
	"slices"
	"time"

	"github.com/jezek/xgb"
	"github.com/jezek/xgb/shape"
	"github.com/jezek/xgb/xproto"

	"ryoni-vision/hands"
)

// The X11 stage, for X sessions and, through Xwayland, for desktops without a
// layer shell. Each picture is a small window no window manager touches and no click hits.

type x11Stage struct {
	c      *xgb.Conn
	root   xproto.Window
	visual xproto.Visualid
	colors xproto.Colormap
	gc     xproto.Gcontext
	bits   xproto.Gcontext // for shapes, one bit deep
	outs   []outputInfo
	// without a compositor there is no half transparent, only a cut out shape
	solid  bool
	parts  map[string]*xpart
	raised time.Time
	events chan func() error
	hear   stageHears
	down   bool
}

type xpart struct {
	win        xproto.Window
	at, size   image.Point
	rev        int
	shown      bool
	region     [4]int
	everPlaced bool
	mask       xproto.Pixmap // its cut out shape
	masked     image.Point   // the size of that
}

func openX11(hear stageHears) (*x11Stage, error) {
	c, err := xgb.NewConn()
	if err != nil {
		return nil, err
	}
	setup := xproto.Setup(c)
	screen := setup.DefaultScreen(c)
	s := &x11Stage{c: c, root: screen.Root, parts: map[string]*xpart{}, events: make(chan func() error, 64), hear: hear}
	fail := func(why string) (*x11Stage, error) { c.Close(); return nil, errors.New(why) }
	for _, d := range screen.AllowedDepths {
		for _, v := range d.Visuals {
			if d.Depth == 32 && v.Class == xproto.VisualClassTrueColor && v.RedMask == 0xff0000 {
				s.visual = v.VisualId
			}
		}
	}
	if s.visual == 0 || setup.ImageByteOrder != xproto.ImageOrderLSBFirst {
		return fail("this X screen has no transparent windows")
	}
	if shape.Init(c) != nil {
		return fail("this X server has no shaped windows")
	}
	s.colors, _ = xproto.NewColormapId(c)
	xproto.CreateColormap(c, xproto.ColormapAllocNone, s.colors, s.root, s.visual)
	if manager, err := xproto.InternAtom(c, false, 12, "_NET_WM_CM_S0").Reply(); err == nil {
		owner, err := xproto.GetSelectionOwner(c, manager.Atom).Reply()
		s.solid = err == nil && owner.Owner == 0
	}
	if s.outs, err = xOutputs(); err != nil || len(s.outs) == 0 {
		return fail("no screen is on")
	}
	xproto.ChangeWindowAttributes(c, s.root, xproto.CwEventMask, []uint32{xproto.EventMaskStructureNotify})
	go func() {
		for {
			e, err := c.WaitForEvent()
			if e == nil && err == nil {
				s.events <- func() error { return errors.New("the X server closed the connection") }
				return
			}
			if e != nil {
				s.events <- func() error { s.on(e); return nil }
			}
		}
	}()
	return s, nil
}

func xOutputs() ([]outputInfo, error) {
	found, err := hands.X11Outputs()
	var out []outputInfo
	for _, o := range found {
		out = append(out, outputInfo{Name: o.Name, X: o.X, Y: o.Y, Width: o.Width, Height: o.Height, Scale: 1})
	}
	return out, err
}

func (s *x11Stage) name() string              { return "x11" }
func (s *x11Stage) outputs() []outputInfo     { return s.outs }
func (s *x11Stage) pace() time.Duration       { return time.Second / 60 }
func (s *x11Stage) wake() <-chan func() error { return s.events }
func (s *x11Stage) close()                    { s.c.Close() }

func (s *x11Stage) ownerPointer() (pt, bool) {
	q, err := xproto.QueryPointer(s.c, s.root).Reply()
	if err != nil {
		return pt{}, false
	}
	return pt{float64(q.RootX), float64(q.RootY)}, true
}

func (s *x11Stage) on(e xgb.Event) {
	switch e := e.(type) {
	case xproto.ConfigureNotifyEvent:
		if e.Window == s.root {
			if outs, err := xOutputs(); err == nil && len(outs) > 0 {
				s.outs = outs
				s.hear.outputs()
			}
		}
	case xproto.MotionNotifyEvent:
		s.hear.point(float64(e.EventX), float64(e.EventY))
	case xproto.EnterNotifyEvent:
		s.hear.point(float64(e.EventX), float64(e.EventY))
	case xproto.LeaveNotifyEvent:
		if e.Mode == xproto.NotifyModeNormal {
			s.hear.leave()
		}
	case xproto.ButtonPressEvent:
		if e.Detail == 1 {
			s.hear.point(float64(e.EventX), float64(e.EventY))
			s.hear.press(true)
		}
	case xproto.ButtonReleaseEvent:
		if e.Detail == 1 {
			s.hear.point(float64(e.EventX), float64(e.EventY))
			s.hear.press(false)
		}
	}
}

func (s *x11Stage) window(pill bool) *xpart {
	id, _ := xproto.NewWindowId(s.c)
	mask := uint32(0)
	if pill {
		mask = xproto.EventMaskButtonPress | xproto.EventMaskButtonRelease | xproto.EventMaskPointerMotion | xproto.EventMaskEnterWindow | xproto.EventMaskLeaveWindow
	}
	xproto.CreateWindow(s.c, 32, id, s.root, 0, 0, 1, 1, 0, xproto.WindowClassInputOutput, s.visual,
		xproto.CwBackPixel|xproto.CwBorderPixel|xproto.CwOverrideRedirect|xproto.CwEventMask|xproto.CwColormap,
		[]uint32{0, 0, 1, mask, uint32(s.colors)})
	const class = "oni-vision\x00Oni Vision\x00"
	xproto.ChangeProperty(s.c, xproto.PropModeReplace, id, xproto.AtomWmClass, xproto.AtomString, 8, uint32(len(class)), []byte(class))
	shape.Rectangles(s.c, shape.SoSet, shape.SkInput, 0, id, 0, 0, nil)
	if s.gc == 0 {
		s.gc, _ = xproto.NewGcontextId(s.c)
		xproto.CreateGC(s.c, s.gc, xproto.Drawable(id), 0, nil)
	}
	return &xpart{win: id}
}

func (s *x11Stage) show(scene *scene, pictures map[string]*picture, after func()) error {
	var names []string
	for name := range pictures {
		if isNote(name) {
			names = append(names, name)
		}
	}
	slices.Sort(names)
	for _, name := range append(slices.Clone(layerOrder), "pill") {
		// a cut out shape cannot glow
		if pictures[name] != nil && !(s.solid && name[0] == '~') {
			names = append(names, name)
		}
	}
	raise := time.Since(s.raised) > time.Second
	for _, name := range names {
		pic := pictures[name]
		p := s.parts[name]
		if p == nil {
			p = s.window(name == "pill")
			s.parts[name] = p
			raise = true
		}
		if p.rev != pic.rev {
			s.paint(scene, p, pic)
		}
		if name == "pill" {
			q := scene.pill.shape
			if r := [4]int{int(q[0]), int(q[1]), int(math.Ceil(q[2])), int(math.Ceil(q[3]))}; r != p.region {
				p.region = r
				shape.Rectangles(s.c, shape.SoSet, shape.SkInput, 0, p.win, 0, 0,
					[]xproto.Rectangle{{X: int16(r[0]), Y: int16(r[1]), Width: uint16(r[2]), Height: uint16(r[3])}})
			}
		}
		if !p.shown {
			p.shown, raise = true, true
			xproto.MapWindow(s.c, p.win)
			// what was painted before it was on screen is gone
			s.put(p, pic.c)
		}
	}
	for name, p := range s.parts {
		if p.shown && !slices.Contains(names, name) {
			p.shown, p.rev = false, 0
			xproto.UnmapWindow(s.c, p.win)
			if isNote(name) && pictures[name] == nil && !scene.tucked {
				xproto.DestroyWindow(s.c, p.win)
				if p.mask != 0 {
					xproto.FreePixmap(s.c, p.mask)
				}
				delete(s.parts, name)
			}
		}
	}
	if raise && len(names) > 0 {
		s.raised = time.Now()
		for _, name := range names {
			xproto.ConfigureWindow(s.c, s.parts[name].win, xproto.ConfigWindowStackMode, []uint32{xproto.StackModeAbove})
		}
	}
	if after != nil {
		s.c.Sync()
		wait := 34 * time.Millisecond
		if s.solid {
			wait = 5 * time.Millisecond
		}
		time.AfterFunc(wait, func() { s.events <- func() error { after(); return nil } })
	}
	return nil
}

func (s *x11Stage) paint(scene *scene, p *xpart, pic *picture) {
	w, h := scene.stretched(pic)
	c := pic.c
	if b := c.Bounds(); b.Dx() != w || b.Dy() != h {
		// only the glow's strips are stretched
		wide := newCanvas(1, 1, 1)
		wide.RGBA = image.NewRGBA(image.Rect(0, 0, w, h))
		for y := range h {
			for x := range w {
				copy(wide.Pix[y*wide.Stride+x*4:][:4], c.Pix[min(y, b.Dy()-1)*c.Stride+min(x, b.Dx()-1)*4:])
			}
		}
		c = wide
	}
	at := image.Pt(int(pic.at.x), int(pic.at.y))
	for _, o := range s.outs {
		if o.Name == pic.output {
			at = at.Add(image.Pt(o.X, o.Y))
		}
	}
	if size := image.Pt(w, h); at != p.at || size != p.size || !p.everPlaced {
		p.at, p.size, p.everPlaced = at, size, true
		xproto.ConfigureWindow(s.c, p.win, xproto.ConfigWindowX|xproto.ConfigWindowY|xproto.ConfigWindowWidth|xproto.ConfigWindowHeight,
			[]uint32{uint32(int32(at.X)), uint32(int32(at.Y)), uint32(w), uint32(h)})
	}
	if s.solid {
		s.cut(p, c)
	}
	s.put(p, c)
	p.rev = pic.rev
}

// put sends pixels in pieces an X request can hold.
func (s *x11Stage) put(p *xpart, c *canvas) {
	w, h := c.Rect.Dx(), c.Rect.Dy()
	rows := max(1, 200_000/(w*4))
	for y := 0; y < h; y += rows {
		n := min(rows, h-y)
		data := make([]byte, w*n*4)
		bgra(data, c.Pix[y*c.Stride:(y+n)*c.Stride])
		xproto.PutImage(s.c, xproto.ImageFormatZPixmap, xproto.Drawable(p.win), s.gc, uint16(w), uint16(n), 0, int16(y), 0, 32, data)
	}
}

func (s *x11Stage) cut(p *xpart, c *canvas) {
	w, h := c.Rect.Dx(), c.Rect.Dy()
	stride := (w + 31) / 32 * 4
	data := make([]byte, stride*h)
	for y := range h {
		for x := range w {
			if c.Pix[y*c.Stride+x*4+3] > 127 {
				data[y*stride+x/8] |= 1 << (x % 8)
			}
		}
	}
	// kept, as xgb hands out each new id only once and there is one for every frame
	if size := image.Pt(w, h); p.masked != size {
		if p.mask != 0 {
			xproto.FreePixmap(s.c, p.mask)
		}
		p.mask, _ = xproto.NewPixmapId(s.c)
		xproto.CreatePixmap(s.c, 1, p.mask, xproto.Drawable(s.root), uint16(w), uint16(h))
		p.masked = size
	}
	id := p.mask
	if s.bits == 0 {
		s.bits, _ = xproto.NewGcontextId(s.c)
		xproto.CreateGC(s.c, s.bits, xproto.Drawable(id), xproto.GcForeground|xproto.GcBackground, []uint32{1, 0})
	}
	xproto.PutImage(s.c, xproto.ImageFormatXYBitmap, xproto.Drawable(id), s.bits, uint16(w), uint16(h), 0, 0, 0, 1, data)
	shape.Mask(s.c, shape.SoSet, shape.SkBounding, p.win, 0, 0, id)
}
