package overlay

import (
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"os"
	"path/filepath"
	"testing"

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
	run(s, .8)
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
