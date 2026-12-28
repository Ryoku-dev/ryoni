package hands

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"math"
	"os"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Drawings over the screen: they show the owner something and never click.

type agentNote struct {
	Output string   `json:"output"`
	Kind   string   `json:"kind"`
	X      int      `json:"x"`
	Y      int      `json:"y"`
	W      int      `json:"w"`
	H      int      `json:"h"`
	Text   string   `json:"text,omitempty"`
	N      int      `json:"n,omitempty"`
	Size   int      `json:"size,omitempty"`
	Points [][2]int `json:"points,omitempty"`
	Ink    string   `json:"ink,omitempty"`
	Edge   string   `json:"edge,omitempty"`
	// what is there to read and press around it, for the label to keep off
	Near [][]int `json:"near,omitempty"`
	// the window it is about
	In []int `json:"in,omitempty"`
	// it waits for the owner to do what it shows
	Stay bool   `json:"stay,omitempty"`
	at   []int  // a listed control's exact place on its output
	on   string // the listed control a mark was moved onto, for the answer to name it
}

// drawNote and eraseNotes are how the overlay is told; tests swap them.
var drawNote = func(n agentNote) error {
	line := map[string]any{"op": "draw", "output": n.Output, "kind": n.Kind, "x": n.X, "y": n.Y, "w": n.W, "h": n.H}
	for key, value := range map[string]any{"text": n.Text, "n": n.N, "size": n.Size, "ink": n.Ink, "edge": n.Edge} {
		if value != "" && value != 0 {
			line[key] = value
		}
	}
	if n.Points != nil {
		line["points"] = n.Points
	}
	if n.Near != nil {
		line["near"] = n.Near
	}
	if n.In != nil {
		line["in"] = n.In
	}
	if n.Stay {
		line["stay"] = true
	}
	overlay.send(line)
	return nil
}

var eraseNotes = func() error {
	overlay.send(map[string]any{"op": "erase"})
	return nil
}

var noteKinds = []string{"circle", "arrow", "underline", "note", "box", "step", "pen", "write"}

// drawOnShot draws a note given in pixels of the newest screenshot; it
// points, it never clicks.
func drawOnShot(note agentNote) (string, error) {
	if err := allowComputer(false); err != nil {
		return "", err
	}
	if !slices.Contains(noteKinds, note.Kind) {
		return "", errors.New("draw a circle, arrow, underline, note, box, step, pen or write")
	}
	if (note.Kind == "note" || note.Kind == "write") && note.Text == "" {
		return "", errors.New("a " + note.Kind + " needs its words")
	}
	if note.Kind == "step" && (note.N < 1 || note.N > 99) {
		return "", errors.New("a step needs its number n, 1 to 99")
	}
	if note.Kind == "pen" && (len(note.Points) < 2 || len(note.Points) > 400) {
		return "", errors.New("a pen stroke needs 2 to 400 points")
	}
	shot, err := lastCapture()
	if err != nil {
		return "", err
	}
	drew := "drew a " + note.Kind
	if note.on != "" {
		drew += " on “" + note.on + "”"
	}
	if note.Kind != "step" && note.Kind != "note" {
		if img, err := readShot(shot.Path); err == nil {
			if placeAndInk(inkedSince(img, shot.Path), &note, shot.Scale) {
				drew = "drew a " + note.Kind + ", moved to a clear spot at " + strconv.Itoa(note.X) + "," + strconv.Itoa(note.Y)
			}
			if note.Kind == "write" {
				inked.rects = append(inked.rects, textBox(note, cmp.Or(note.Size, int(math.Round(30*shot.Scale)))))
			}
		}
	}
	if note.Kind == "pen" {
		lo, hi := [2]int{math.MaxInt, math.MaxInt}, [2]int{math.MinInt, math.MinInt}
		for i, p := range note.Points {
			x, y := shot.logical(p[0], p[1])
			note.Points[i] = [2]int{x, y}
			lo, hi = [2]int{min(lo[0], x), min(lo[1], y)}, [2]int{max(hi[0], x), max(hi[1], y)}
		}
		note.X, note.Y, note.W, note.H = lo[0], lo[1], hi[0]-lo[0], hi[1]-lo[1]
	} else {
		x, y := shot.logical(note.X, note.Y)
		right, bottom := shot.logical(note.X+note.W, note.Y+note.H)
		note.X, note.Y, note.W, note.H = x, y, right-x, bottom-y
	}
	if note.at != nil && note.Kind != "write" {
		note.X, note.Y, note.W, note.H = note.at[0], note.at[1], note.at[2], note.at[3]
	}
	if note.Size > 0 {
		note.Size = max(1, int(math.Round(float64(note.Size)/shot.Scale)))
	}
	note.Output, note.Stay = shot.Output, current().Mode == "guide"
	if note.Text != "" && note.Kind != "write" {
		note.Near = around(note)
	}
	if w := shot.Window; len(w) == 4 {
		x, y := shot.logical(w[0], w[1])
		right, bottom := shot.logical(w[0]+w[2], w[1]+w[3])
		note.In = []int{x, y, right - x, bottom - y}
	}
	return drew, drawNote(note)
}

// around lists the words and controls a label beside this drawing could cover.
func around(n agentNote) (near [][]int) {
	if session.ui == nil {
		return nil
	}
	for _, b := range session.ui.taken {
		if b[0] > n.X+n.W+400 || b[0]+b[2] < n.X-400 || b[1] > n.Y+n.H+200 || b[1]+b[3] < n.Y-200 {
			continue
		}
		if near = append(near, b); len(near) == 60 {
			break
		}
	}
	return near
}

// findListed takes the smallest listed control with these words in it: small print on a big
// screen is lost in the picture, and the app still says where it stands. Controls that hold the
// words equally well in different places are refused, as on the picture: which row to mark is not
// to be guessed from the order the app listed them in.
func (n *agentNote) findListed(phrase string) (bool, error) {
	if session.ui == nil {
		return false, nil
	}
	size, best := math.MaxInt, []uiRef(nil)
	for _, ref := range session.ui.Refs {
		if len(ref.Box) != 4 || !strings.Contains(strings.ToLower(ref.Name), strings.ToLower(phrase)) {
			continue
		}
		switch area := ref.Box[2] * ref.Box[3]; {
		case area < size:
			size, best = area, []uiRef{ref}
		case area == size:
			best = append(best, ref)
		}
	}
	// a control inside another with the same words is one place, two rows that both say it are two
	spot, places := []int(nil), 0
	for _, ref := range best {
		if !slices.Equal(ref.Box, spot) {
			spot, places = ref.Box, places+1
		}
	}
	switch {
	case places == 0:
		return false, nil
	case places > 1:
		return false, fmt.Errorf("%q stands in %d controls. Give more of the words around the one you mean, or x, y, w and h", phrase, places)
	}
	ref := best[0]
	n.X, n.Y, n.W, n.H, n.at = ref.Box[0], ref.Box[1], ref.Box[2], ref.Box[3], ref.At
	return true, nil
}

// snap puts a mark given as x,y,w,h exactly on the listed control it is about. The reading
// gives centres, and a model that took one for a corner circled the space beside a price.
func (n *agentNote) snap() {
	if session.ui == nil || n.Kind == "write" || n.Kind == "pen" || n.Kind == "note" {
		return
	}
	given, best := *n, 0.0
	var spot image.Rectangle
	var name string
	tied := false
	like := func(a, b int) bool { return a <= 2*b && b <= 2*a }
	for _, ref := range session.ui.Refs {
		if len(ref.Box) != 4 {
			continue
		}
		b := image.Rect(ref.Box[0], ref.Box[1], ref.Box[0]+ref.Box[2], ref.Box[1]+ref.Box[3])
		both := image.Rect(given.X, given.Y, given.X+given.W, given.Y+given.H).Intersect(b)
		shared, middle := float64(both.Dx()*both.Dy()), b.Min.Add(b.Max).Div(2)
		// how well it covers the control; below half, a centre taken for the corner, the closest first
		fit := shared / max(1, float64(given.W*given.H+b.Dx()*b.Dy())-shared)
		if fit < 0.5 {
			off := math.Hypot(float64(given.X-middle.X), float64(given.Y-middle.Y))
			if !(given.W+given.H == 0 && off <= 3 || off <= 12 && like(given.W, b.Dx()) && like(given.H, b.Dy())) {
				continue
			}
			fit = 0.5 / (off + 1.1)
		}
		switch {
		case fit > best:
			best, tied, spot, name = fit, false, b, ref.Name
			n.at = ref.At
			n.X, n.Y, n.W, n.H = b.Min.X, b.Min.Y, b.Dx(), b.Dy()
		case fit == best && b != spot:
			tied = true
		}
	}
	if tied {
		*n = given // two controls fit as well as each other: the mark stays where it was put
		return
	}
	if n.X != given.X || n.Y != given.Y || n.W != given.W || n.H != given.H {
		n.on = name
	}
}

// findOnShot puts a note around words that stand on the newest picture. It also says how many
// places they stand in, so words found twice are not looked for in the list afterwards.
func (n *agentNote) findOnShot(ctx context.Context, phrase string) (int, error) {
	if err := allowComputer(false); err != nil {
		return 0, err
	}
	shot, err := lastCapture()
	if err != nil {
		return 0, err
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	if _, gone := os.Stat(shot.Path); gone != nil {
		// that look read the controls and needed no picture
		if err := shoot(ctx, shot); err != nil {
			return 0, err
		}
	}
	lines, err := sureLines(ctx, shot.Path)
	if err != nil {
		return 0, errors.New("cannot search the picture for words. Look with picture first, or give x, y, w and h")
	}
	lines = slices.DeleteFunc(lines, func(line screenLine) bool { return outside(line.box, shot.Window) })
	box, places := placeOf(lines, phrase)
	switch {
	case places == 0:
		return places, fmt.Errorf("the words %q do not stand on the newest picture. Copy them exactly as shown, or give x, y, w and h", phrase)
	case places > 1:
		return places, fmt.Errorf("%q stands in %d places. Give more of the words around the one you mean, or x, y, w and h", phrase, places)
	}
	n.X, n.Y, n.W, n.H = box[0], box[1], box[2], box[3]
	return places, nil
}

// findWords puts a note around words the model named, on the picture where it saw them and in
// what the app lists when the picture lost them in small print.
func (n *agentNote) findWords(ctx context.Context, phrase string) error {
	spots, err := n.findOnShot(ctx, phrase)
	if err == nil || spots > 1 {
		return err
	}
	if placed, why := n.findListed(phrase); placed || why != nil {
		return why
	}
	return err
}

func clearNotes() (string, error) {
	inked.rects = nil
	return "cleared the notes", eraseNotes()
}

// Notes written since the newest screenshot are not in it, so two notes in a row
// landed on each other. They count as taken until the next screenshot shows them.
var inked struct {
	path  string
	rects []image.Rectangle
}

func inkedSince(img image.Image, path string) image.Image {
	if inked.path != path {
		inked.path, inked.rects = path, nil
	}
	if len(inked.rects) == 0 {
		return img
	}
	out := image.NewRGBA(img.Bounds())
	draw.Draw(out, out.Bounds(), img, img.Bounds().Min, draw.Src)
	for _, r := range inked.rects {
		r = r.Intersect(out.Bounds())
		for y := r.Min.Y; y < r.Max.Y; y++ {
			for x := r.Min.X; x < r.Max.X; x++ {
				if (x+y)%2 == 0 {
					out.Set(x, y, color.Black)
				} else {
					out.Set(x, y, color.White)
				}
			}
		}
	}
	return out
}
