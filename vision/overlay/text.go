package overlay

import (
	"bytes"
	"image"
	_ "image/png"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"github.com/go-text/typesetting/di"
	"github.com/go-text/typesetting/font"
	"github.com/go-text/typesetting/font/opentype"
	"github.com/go-text/typesetting/fontscan"
	"github.com/go-text/typesetting/language"
	"github.com/go-text/typesetting/shaping"
	"golang.org/x/image/math/fixed"

	"ryoni-vision/art"
)

// Text in Ryoni's own font, and in the system's for what that one lacks, so a
// button named in Arabic, Thai or Japanese reads as it does in its app.

type weight int

const (
	regular weight = 460
	strong  weight = 620
)

type quiet struct{}

func (quiet) Printf(string, ...any) {}

type typeface struct {
	system *fontscan.FontMap
	once   sync.Once
	faces  []*font.Face
	weight weight
	script language.Script
}

var typefaces = map[weight]*typeface{}

func faceOf(w weight) *typeface {
	if t := typefaces[w]; t != nil {
		return t
	}
	t := &typeface{weight: w}
	files, _ := art.Fonts.ReadDir("fonts")
	for _, f := range files {
		raw, err := art.Fonts.ReadFile("fonts/" + f.Name())
		if err != nil {
			continue
		}
		face, err := font.ParseTTF(bytes.NewReader(raw))
		if err != nil {
			continue
		}
		face.SetVariations([]font.Variation{{Tag: opentype.MustNewTag("wght"), Value: float32(w)}})
		t.faces = append(t.faces, face)
	}
	typefaces[w] = t
	return t
}

// SetScript is what the system's fonts are asked for: without it an Arabic letter finds none.
func (t *typeface) SetScript(s language.Script) { t.script = s }

// readSystem takes a second or two the first time ever, and a few ms after that.
func (t *typeface) readSystem() {
	t.once.Do(func() {
		cache, err := os.UserCacheDir()
		if err != nil {
			cache = os.TempDir()
		}
		dir := filepath.Join(cache, "ryoni", "fonts")
		_ = os.MkdirAll(dir, 0o700)
		m := fontscan.NewFontMap(quiet{})
		if m.UseSystemFonts(dir) == nil {
			aspect := font.Aspect{Weight: font.WeightNormal}
			if t.weight == strong {
				aspect.Weight = font.WeightSemibold
			}
			m.SetQuery(fontscan.Query{Families: []string{"sans-serif", "emoji"}, Aspect: aspect})
			t.system = m
		}
	})
}

// ResolveFace takes our own font where it has the letter and reads the system's fonts only when one is missing.
func (t *typeface) ResolveFace(r rune) *font.Face {
	for _, f := range t.faces {
		if _, ok := f.NominalGlyph(r); ok {
			return f
		}
	}
	t.readSystem()
	if t.system != nil {
		t.system.SetScript(t.script)
		if f := t.system.ResolveFace(r); f != nil {
			return f
		}
	}
	return t.faces[0]
}

type para struct {
	lines   []shaping.Line
	size    float64
	w, h    float64
	leading float64
	ascent  float64
	cut     bool
}

// layout breaks text into at most so many lines of at most this width.
func layout(s string, size float64, w weight, width float64, lines int) para {
	t := faceOf(w)
	p := para{size: size, leading: size * 1.36, ascent: size * 1.02}
	text := []rune(strings.TrimSpace(strings.Map(func(r rune) rune {
		if r == '\n' || r == '\t' || r == '\r' {
			return ' '
		}
		if r < 32 || r == 127 {
			return -1
		}
		return r
	}, s)))
	if len(text) == 0 {
		return p
	}
	var seg shaping.Segmenter
	in := shaping.Input{Text: text, RunEnd: len(text), Direction: di.DirectionLTR, Size: fixed.Int26_6(size * 64), Language: language.DefaultLanguage()}
	var out []shaping.Output
	var shaper shaping.HarfbuzzShaper
	for _, run := range seg.Split(in, t) {
		out = append(out, shaper.Shape(run))
	}
	mark := in
	mark.Text, mark.RunEnd = []rune("…"), 1
	mark.Face = t.ResolveFace('…')
	var wrap shaping.LineWrapper
	got, cut := wrap.WrapParagraphF(shaping.WrapConfig{TruncateAfterLines: lines, Truncator: shaper.Shape(mark), BreakPolicy: shaping.WhenNecessary},
		fixed.Int26_6(width*64), text, shaping.NewSliceIterator(out))
	p.lines, p.cut = got, cut > 0
	for _, l := range got {
		p.w = max(p.w, advance(l))
	}
	p.h = p.leading * float64(len(got))
	return p
}

func advance(l shaping.Line) float64 {
	sum := fixed.Int26_6(0)
	for _, r := range l {
		sum += r.Advance
	}
	return float64(sum) / 64
}

// write draws the paragraph with its top left corner at the point.
func (c *canvas) write(p para, at pt, col rgba) {
	shapes := &path{}
	for i, line := range p.lines {
		x, y := at.x, at.y+p.ascent+float64(i)*p.leading
		runs := make([]*shaping.Output, len(line))
		for j := range line {
			if k := int(line[j].VisualIndex); k < len(runs) && runs[k] == nil {
				runs[k] = &line[j]
			}
		}
		for _, run := range runs {
			if run == nil {
				continue
			}
			scale := p.size / float64(run.Face.Upem())
			for _, g := range run.Glyphs {
				ox, oy := x+float64(g.XOffset)/64, y-float64(g.YOffset)/64
				q := func(a opentype.SegmentPoint) pt { return pt{ox + float64(a.X)*scale, oy - float64(a.Y)*scale} }
				switch data := run.Face.GlyphData(g.GlyphID).(type) {
				case font.GlyphOutline:
					for _, s := range data.Segments {
						switch s.Op {
						case opentype.SegmentOpMoveTo:
							shapes.move(q(s.Args[0]))
						case opentype.SegmentOpLineTo:
							shapes.line(q(s.Args[0]))
						case opentype.SegmentOpQuadTo:
							shapes.quad(q(s.Args[0]), q(s.Args[1]))
						case opentype.SegmentOpCubeTo:
							shapes.cube(q(s.Args[0]), q(s.Args[1]), q(s.Args[2]))
						}
					}
				case font.GlyphBitmap:
					// colour emoji
					if img, _, err := image.Decode(bytes.NewReader(data.Data)); err == nil {
						wide := float64(g.Advance) / 64
						c.sprite(toRGBA(img), place{at: pt{ox, oy + p.size*.2}, anchor: pt{0, 1}, size: pt{wide, wide * float64(img.Bounds().Dy()) / float64(img.Bounds().Dx())}, alpha: col.a})
					}
				}
				x += float64(g.Advance) / 64
			}
		}
	}
	c.fill(shapes, flat(col))
}
