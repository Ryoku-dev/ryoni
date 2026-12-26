package hands

import (
	"bufio"
	"bytes"
	"fmt"
	"image"
	"image/draw"
	_ "image/jpeg"
	_ "image/png"
	"os"
	"strconv"
	"strings"
	"unicode"
)

type screenLine struct {
	text string
	box  []int
}

// screenLines joins tesseract's sure words into runs on one line. A gap wider
// than the text is tall starts a new run, so "Play" and "Pause" side by side
// stay two things to click.
func screenLines(tsv []byte) []screenLine {
	var lines []screenLine
	last := ""
	scanner := bufio.NewScanner(bytes.NewReader(tsv))
	for scanner.Scan() {
		f := strings.SplitN(scanner.Text(), "\t", 12)
		if len(f) != 12 || f[0] != "5" {
			continue
		}
		conf, _ := strconv.ParseFloat(f[10], 64)
		word := strings.TrimSpace(f[11])
		box, err := atoiAll(f[6], f[7], f[8], f[9])
		if err != nil || conf < 60 || word == "" || !strings.ContainsFunc(word, func(r rune) bool { return unicode.IsLetter(r) || unicode.IsDigit(r) }) {
			continue
		}
		key := strings.Join(f[1:5], "/")
		if n := len(lines); n > 0 && key == last {
			prev := lines[n-1].box
			if box[0]-(prev[0]+prev[2]) <= max(prev[3], box[3]) {
				x0, y0 := min(prev[0], box[0]), min(prev[1], box[1])
				lines[n-1].box = []int{x0, y0, max(prev[0]+prev[2], box[0]+box[2]) - x0, max(prev[1]+prev[3], box[1]+box[3]) - y0}
				lines[n-1].text += " " + word
				continue
			}
		}
		last = key
		lines = append(lines, screenLine{text: word, box: box})
	}
	return lines
}

// doubled writes a grey copy of a picture at twice its size.
func doubled(from, to string) error {
	in, err := os.Open(from)
	if err != nil {
		return err
	}
	defer in.Close()
	src, _, err := image.Decode(in)
	if err != nil {
		return err
	}
	b := src.Bounds()
	w, h := b.Dx(), b.Dy()
	gray := image.NewGray(image.Rect(0, 0, w, h))
	draw.Draw(gray, gray.Bounds(), src, b.Min, draw.Src)
	// each new point is the middle of its neighbours: stairs cost letters
	out := fmt.Appendf(nil, "P5 %d %d 255\n", 2*w, 2*h)
	for y := range 2 * h {
		up, down := gray.Pix[y/2*gray.Stride:], gray.Pix[min((y+1)/2, h-1)*gray.Stride:]
		for x := range 2 * w {
			l, r := x/2, min((x+1)/2, w-1)
			out = append(out, uint8((int(up[l])+int(up[r])+int(down[l])+int(down[r])+2)/4))
		}
	}
	return os.WriteFile(to, out, 0o600)
}
