package hands

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// Near words on one line join; a wide gap, a new line, a guess and a lone
// mark do not.
func TestScreenLinesGroupsWhatCanBeClicked(t *testing.T) {
	row := func(block, line, x, y, w, h, conf, text string) string {
		return strings.Join([]string{"5", "1", block, "1", line, "1", x, y, w, h, conf, text}, "\t")
	}
	tsv := strings.Join([]string{
		"level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext",
		"4\t1\t1\t1\t1\t0\t10\t10\t300\t20\t-1\t",
		row("1", "1", "10", "10", "40", "20", "96", "Now"),
		row("1", "1", "58", "12", "60", "18", "91", "Playing"),
		row("1", "1", "300", "10", "50", "20", "95", "Pause"),
		row("1", "2", "10", "50", "40", "20", "30", "Ghost"),
		row("1", "2", "60", "50", "10", "20", "90", "|"),
		row("2", "1", "10", "90", "70", "20", "88", "Library"),
	}, "\n")
	got := screenLines([]byte(tsv))
	want := []screenLine{
		{"Now Playing", []int{10, 10, 108, 20}, []screenWord{{"Now", []int{10, 10, 40, 20}}, {"Playing", []int{58, 12, 60, 18}}}},
		{"Pause", []int{300, 10, 50, 20}, []screenWord{{"Pause", []int{300, 10, 50, 20}}}},
		{"Library", []int{10, 90, 70, 20}, []screenWord{{"Library", []int{10, 90, 70, 20}}}},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v\nwant %+v", got, want)
	}
}

// A phrase is boxed by its own words, not the whole line, and one that stands
// twice is not guessed at.
func TestPlaceOfAPhrase(t *testing.T) {
	line := func(y int, words ...string) screenLine {
		var l screenLine
		for i, word := range words {
			l.words = append(l.words, screenWord{word, []int{10 + i*50, y, 40, 20}})
		}
		return l
	}
	lines := []screenLine{line(10, "In", "(1991)", "Linus", "wrote"), line(40, "a", "kernel.", "Linus", "left")}
	for _, c := range []struct {
		phrase string
		box    []int
		places int
	}{
		{"1991", []int{60, 10, 40, 20}, 1},
		{"Linus wrote a kernel", []int{10, 10, 190, 50}, 1},
		{"linus", []int{110, 10, 40, 20}, 2},
		{"penguin", nil, 0}, {" . ", nil, 0},
	} {
		if box, places := placeOf(lines, c.phrase); !reflect.DeepEqual(box, c.box) || places != c.places {
			t.Errorf("%q: got %v in %d places", c.phrase, box, places)
		}
	}
}

// Small print is read from a copy twice the size: the infobox's "0.02" was
// missed at the agent's scale. Points between two pixels are their middle.
func TestWordsAreReadFromADoubledCopy(t *testing.T) {
	src := image.NewGray(image.Rect(0, 0, 3, 2))
	src.SetGray(2, 1, color.Gray{Y: 200})
	dir := t.TempDir()
	from, to := filepath.Join(dir, "a.png"), filepath.Join(dir, "b.pgm")
	f, _ := os.Create(from)
	if err := png.Encode(f, src); err != nil {
		t.Fatal(err)
	}
	f.Close()
	if err := doubled(from, to); err != nil {
		t.Fatal(err)
	}
	got, _ := os.ReadFile(to)
	want := append([]byte("P5 6 4 255\n"), 0, 0, 0, 0, 0, 0, 0, 0, 0, 50, 100, 100, 0, 0, 0, 100, 200, 200, 0, 0, 0, 100, 200, 200)
	if !bytes.Equal(got, want) {
		t.Errorf("wrote %q, want %q", got, want)
	}
}
