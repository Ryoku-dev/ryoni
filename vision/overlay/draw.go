package overlay

import (
	"image"
	"math"
	"slices"

	"golang.org/x/image/vector"
)

// Small software drawing: every picture is premultiplied RGBA, drawn in logical
// pixels on a canvas that knows how many device pixels one of them is.

type rgba struct{ r, g, b, a float64 }

func hex(s string) rgba {
	v := func(i int) float64 {
		d := func(c byte) int {
			switch {
			case c >= '0' && c <= '9':
				return int(c - '0')
			case c >= 'a' && c <= 'f':
				return int(c-'a') + 10
			case c >= 'A' && c <= 'F':
				return int(c-'A') + 10
			}
			return 0
		}
		return float64(d(s[i])*16+d(s[i+1])) / 255
	}
	if len(s) < 7 {
		return rgba{0, 0, 0, 1}
	}
	c := rgba{v(1), v(3), v(5), 1}
	if len(s) >= 9 {
		c.a = v(7)
	}
	return c
}

func (c rgba) fade(a float64) rgba { c.a *= a; return c }
func (c rgba) mix(d rgba, t float64) rgba {
	return rgba{c.r + (d.r-c.r)*t, c.g + (d.g-c.g)*t, c.b + (d.b-c.b)*t, c.a + (d.a-c.a)*t}
}

type pt struct{ x, y float64 }

func (p pt) add(q pt) pt           { return pt{p.x + q.x, p.y + q.y} }
func (p pt) sub(q pt) pt           { return pt{p.x - q.x, p.y - q.y} }
func (p pt) mul(k float64) pt      { return pt{p.x * k, p.y * k} }
func (p pt) len() float64          { return math.Hypot(p.x, p.y) }
func lerp(a, b, t float64) float64 { return a + (b-a)*t }
func clamp(v, low, high float64) float64 {
	return math.Max(low, math.Min(high, v))
}

type canvas struct {
	*image.RGBA
	k float64
	// where logical 0,0 lies, so a picture can be cut out of a larger scene
	at pt
}

func newCanvas(w, h, k float64) *canvas {
	// whole pixels at a scale of 1.25, 1.5 or 1.75 too, or the compositor would blur it
	if w > 4 && h > 4 {
		w, h = math.Ceil(w/4)*4, math.Ceil(h/4)*4
	}
	return &canvas{RGBA: image.NewRGBA(image.Rect(0, 0, max(1, int(math.Ceil(w*k))), max(1, int(math.Ceil(h*k))))), k: k}
}

// path collects closed outlines. Shapes that overlap must wind the same way.
type path struct{ parts [][]seg }
type seg struct {
	n       int
	a, b, c pt
}

func (p *path) move(a pt)       { p.parts = append(p.parts, []seg{{n: 0, a: a}}) }
func (p *path) line(a pt)       { p.put(seg{n: 1, a: a}) }
func (p *path) quad(a, b pt)    { p.put(seg{n: 2, a: a, b: b}) }
func (p *path) cube(a, b, c pt) { p.put(seg{n: 3, a: a, b: b, c: c}) }
func (p *path) put(s seg)       { i := len(p.parts) - 1; p.parts[i] = append(p.parts[i], s) }
func (p *path) poly(points ...pt) {
	p.move(points[0])
	for _, q := range points[1:] {
		p.line(q)
	}
}

func (p *path) circle(at pt, r float64) *path {
	const k = .5522847498
	p.move(pt{at.x + r, at.y})
	p.cube(pt{at.x + r, at.y + r*k}, pt{at.x + r*k, at.y + r}, pt{at.x, at.y + r})
	p.cube(pt{at.x - r*k, at.y + r}, pt{at.x - r, at.y + r*k}, pt{at.x - r, at.y})
	p.cube(pt{at.x - r, at.y - r*k}, pt{at.x - r*k, at.y - r}, pt{at.x, at.y - r})
	p.cube(pt{at.x + r*k, at.y - r}, pt{at.x + r, at.y - r*k}, pt{at.x + r, at.y})
	return p
}

func (p *path) rounded(x, y, w, h, r float64) *path {
	r = math.Min(r, math.Min(w, h)/2)
	k := r * (1 - .5522847498)
	p.move(pt{x + r, y})
	p.line(pt{x + w - r, y})
	p.cube(pt{x + w - k, y}, pt{x + w, y + k}, pt{x + w, y + r})
	p.line(pt{x + w, y + h - r})
	p.cube(pt{x + w, y + h - k}, pt{x + w - k, y + h}, pt{x + w - r, y + h})
	p.line(pt{x + r, y + h})
	p.cube(pt{x + k, y + h}, pt{x, y + h - k}, pt{x, y + h - r})
	p.line(pt{x, y + r})
	p.cube(pt{x, y + k}, pt{x + k, y}, pt{x + r, y})
	return p
}

// stroke lays a line along the points, as wide as the function says at each part of its length.
// It is one outline between sharp corners: laid piece by piece, every joint showed as a knot.
func (p *path) stroke(points []pt, width func(t float64) float64) *path {
	n := len(points)
	half := func(i int) float64 { return width(float64(i)/math.Max(1, float64(n-1))) / 2 }
	var run []int
	for i := range points {
		if len(run) == 0 || points[i].sub(points[run[len(run)-1]]).len() >= .01 {
			run = append(run, i)
		}
	}
	if len(run) < 2 {
		for _, i := range run {
			p.circle(points[i], half(i))
		}
		return p
	}
	way := func(k int) pt { // from the k-th point kept to the next
		d := points[run[k+1]].sub(points[run[k]])
		return d.mul(1 / d.len())
	}
	last := len(run) - 1
	whole := last > 7 && points[run[0]].sub(points[run[last]]).len() < .02
	for from := 0; from < last; {
		to := from + 1
		for to < last && way(to-1).x*way(to).x+way(to-1).y*way(to).y > .8 {
			to++
		}
		round := whole && from == 0 && to == last
		left, right := make([]pt, 0, 2*(to-from+1)), make([]pt, 0, to-from+1)
		for k := from; k <= to; k++ {
			var d pt
			if k > from || round {
				d = way((k - 1 + last) % last)
			}
			if k < to || round {
				d = d.add(way(k % last))
			}
			side := pt{-d.y, d.x}.mul(half(run[k]) / math.Max(d.len(), .001))
			at := points[run[k]]
			left, right = append(left, at.sub(side)), append(right, at.add(side))
		}
		slices.Reverse(right)
		p.poly(append(left, right...)...)
		if !round {
			p.circle(points[run[from]], half(run[from]))
			p.circle(points[run[to]], half(run[to]))
		}
		from = to
	}
	return p
}

func even(w float64) func(float64) float64 { return func(float64) float64 { return w } }

// mask is the path's coverage, no larger than the path and as much more around it as asked.
func (c *canvas) mask(p *path, grow int) *image.Alpha {
	f := func(q pt) (float64, float64) { return (q.x - c.at.x) * c.k, (q.y - c.at.y) * c.k }
	x0, y0, x1, y1 := math.Inf(1), math.Inf(1), math.Inf(-1), math.Inf(-1)
	see := func(q pt) {
		x, y := f(q)
		x0, y0, x1, y1 = math.Min(x0, x), math.Min(y0, y), math.Max(x1, x), math.Max(y1, y)
	}
	for _, part := range p.parts {
		for _, s := range part {
			see(s.a)
			if s.n > 1 {
				see(s.b)
			}
			if s.n > 2 {
				see(s.c)
			}
		}
	}
	if x0 > x1 {
		return image.NewAlpha(image.Rectangle{})
	}
	b := image.Rect(int(math.Floor(x0))-grow, int(math.Floor(y0))-grow, int(math.Ceil(x1))+grow, int(math.Ceil(y1))+grow).Intersect(c.Rect.Inset(-grow))
	if b.Empty() {
		return image.NewAlpha(image.Rectangle{})
	}
	r := vector.NewRasterizer(b.Dx(), b.Dy())
	g := func(q pt) (float32, float32) {
		x, y := f(q)
		return float32(x - float64(b.Min.X)), float32(y - float64(b.Min.Y))
	}
	for _, part := range p.parts {
		for _, s := range part {
			ax, ay := g(s.a)
			switch s.n {
			case 0:
				r.MoveTo(ax, ay)
			case 1:
				r.LineTo(ax, ay)
			case 2:
				bx, by := g(s.b)
				r.QuadTo(ax, ay, bx, by)
			case 3:
				bx, by := g(s.b)
				cx, cy := g(s.c)
				r.CubeTo(ax, ay, bx, by, cx, cy)
			}
		}
		r.ClosePath()
	}
	m := image.NewAlpha(b)
	r.Draw(m, b, image.Opaque, image.Point{})
	return m
}

// paint is one colour, or one for each place.
type paint struct {
	all rgba
	at  func(x, y float64) rgba
}

func flat(c rgba) paint { return paint{all: c} }

// along runs from one colour to the next on the way from a to b.
func along(a, b pt, stops ...rgba) paint {
	d := b.sub(a)
	l := d.x*d.x + d.y*d.y
	return paint{at: func(x, y float64) rgba {
		t := clamp(((x-a.x)*d.x+(y-a.y)*d.y)/l, 0, 1) * float64(len(stops)-1)
		i := min(int(t), len(stops)-2)
		return stops[i].mix(stops[i+1], t-float64(i))
	}}
}

// lay puts paint over the canvas wherever the mask has coverage.
func (c *canvas) lay(m *image.Alpha, p paint, alpha float64) {
	b := m.Rect.Intersect(c.Rect)
	r, g, bl, a := uint32(p.all.r*255+.5), uint32(p.all.g*255+.5), uint32(p.all.b*255+.5), uint32(clamp(p.all.a*alpha, 0, 1)*65535)
	for y := b.Min.Y; y < b.Max.Y; y++ {
		row := m.Pix[m.PixOffset(b.Min.X, y):]
		out := c.Pix[c.PixOffset(b.Min.X, y):]
		for x := range b.Dx() {
			cover := row[x]
			if cover == 0 {
				continue
			}
			d := out[x*4 : x*4+4 : x*4+4]
			if p.at != nil {
				over(d, p.at(float64(x+b.Min.X)/c.k+c.at.x, float64(y)/c.k+c.at.y), float64(cover)/255*alpha)
				continue
			}
			f := a * uint32(cover) / 255
			k := 65535 - f
			d[0] = uint8((r*f + uint32(d[0])*k + 32767) / 65535)
			d[1] = uint8((g*f + uint32(d[1])*k + 32767) / 65535)
			d[2] = uint8((bl*f + uint32(d[2])*k + 32767) / 65535)
			d[3] = uint8((255*f + uint32(d[3])*k + 32767) / 65535)
		}
	}
}

func over(d []byte, c rgba, alpha float64) {
	a := c.a * alpha
	if a <= 0 {
		return
	}
	k := 1 - a
	d[0] = uint8(c.r*a*255 + float64(d[0])*k + .5)
	d[1] = uint8(c.g*a*255 + float64(d[1])*k + .5)
	d[2] = uint8(c.b*a*255 + float64(d[2])*k + .5)
	d[3] = uint8(a*255 + float64(d[3])*k + .5)
}

func (c *canvas) fill(p *path, col paint) { c.lay(c.mask(p, 0), col, 1) }

// dim fades all that was drawn as one, so light words do not vanish before their ground.
func (c *canvas) dim(by float64) {
	if by >= 1 {
		return
	}
	f := uint32(clamp(by, 0, 1) * 256)
	for i, v := range c.Pix {
		c.Pix[i] = uint8(uint32(v) * f >> 8)
	}
}

// shadow is the path, softened and moved down.
func (c *canvas) shadow(p *path, blur, down float64, col rgba) {
	r := int(math.Round(blur * c.k / 2))
	m := c.mask(p, 3*r+1)
	soften(m, r)
	m.Rect = m.Rect.Add(image.Pt(0, int(math.Round(down*c.k))))
	c.lay(m, flat(col), 1)
}

// soften is three box blurs, close enough to a round one.
func soften(m *image.Alpha, r int) {
	if r < 1 || m.Rect.Empty() {
		return
	}
	w, h := m.Rect.Dx(), m.Rect.Dy()
	turned := make([]uint8, w*h)
	for range 3 {
		blurTurned(turned, m.Pix, w, h, r)
		blurTurned(m.Pix, turned, h, w, r)
	}
}

// blurTurned blurs each row and writes it as a column, so both ways read memory in order.
func blurTurned(to, from []uint8, w, h, r int) {
	size := uint32(2*r + 1)
	for y := range h {
		row := from[y*w : (y+1)*w]
		sum := uint32(0)
		for i := range min(r+1, w) {
			sum += uint32(row[i])
		}
		for x := range w {
			to[x*h+y] = uint8(sum / size)
			if j := x - r; j >= 0 {
				sum -= uint32(row[j])
			}
			if j := x + r + 1; j < w {
				sum += uint32(row[j])
			}
		}
	}
}

// place describes where a sprite lands: its anchor on the canvas, turned, stretched and faded.
type place struct {
	at             pt
	anchor         pt // in the sprite, from 0 to 1
	size           pt // logical size of the whole sprite
	turn           float64
	stretchAlong   float64 // direction of the stretch
	stretch, alpha float64
}

// sprite blends a picture, turned and stretched around its anchor.
func (c *canvas) sprite(src *image.RGBA, p place) {
	if p.alpha <= 0 || p.size.x <= 0 || p.size.y <= 0 {
		return
	}
	sw, sh := float64(src.Rect.Dx()), float64(src.Rect.Dy())
	along := 1 + p.stretch
	across := 1 / along
	sin, cos := math.Sincos(p.turn)
	ds, dc := math.Sincos(p.stretchAlong)
	// from the canvas back to the sprite: undo the stretch, then the turn
	back := func(x, y float64) (float64, float64) {
		u, v := x*dc+y*ds, -x*ds+y*dc
		u, v = u/along, v/across
		x, y = u*dc-v*ds, u*ds+v*dc
		return x*cos + y*sin, -x*sin + y*cos
	}
	reach := math.Hypot(p.size.x, p.size.y) * math.Max(along, across)
	b := c.Bounds()
	x0, x1 := max(0, int((p.at.x-c.at.x-reach)*c.k)), min(b.Dx(), int((p.at.x-c.at.x+reach)*c.k)+1)
	y0, y1 := max(0, int((p.at.y-c.at.y-reach)*c.k)), min(b.Dy(), int((p.at.y-c.at.y+reach)*c.k)+1)
	for y := y0; y < y1; y++ {
		out := c.Pix[y*c.Stride:]
		for x := x0; x < x1; x++ {
			u, v := back((float64(x)+.5)/c.k+c.at.x-p.at.x, (float64(y)+.5)/c.k+c.at.y-p.at.y)
			u, v = (u/p.size.x+p.anchor.x)*sw-.5, (v/p.size.y+p.anchor.y)*sh-.5
			if u <= -1 || v <= -1 || u >= sw || v >= sh {
				continue
			}
			var s [4]float64
			iu, iv := math.Floor(u), math.Floor(v)
			fu, fv := u-iu, v-iv
			for _, q := range [4]struct{ dx, dy, w float64 }{{0, 0, (1 - fu) * (1 - fv)}, {1, 0, fu * (1 - fv)}, {0, 1, (1 - fu) * fv}, {1, 1, fu * fv}} {
				px, py := int(iu+q.dx), int(iv+q.dy)
				if px < 0 || py < 0 || px >= src.Rect.Dx() || py >= src.Rect.Dy() || q.w == 0 {
					continue
				}
				at := src.Pix[py*src.Stride+px*4:]
				for i := range s {
					s[i] += float64(at[i]) * q.w
				}
			}
			if s[3] < .5 {
				continue
			}
			d := out[x*4 : x*4+4 : x*4+4]
			k := 1 - s[3]/255*p.alpha
			for i := range s {
				d[i] = uint8(math.Min(255, s[i]*p.alpha+float64(d[i])*k+.5))
			}
		}
	}
}
