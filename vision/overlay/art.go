package overlay

import (
	"bytes"
	"image"
	"image/draw"

	xdraw "golang.org/x/image/draw"
	"golang.org/x/image/webp"

	"ryoni-vision/art"
)

// The cells of a sheet, in the order of desktop/src/ui/jelly/sheet.ts.
const (
	cellSide   = 208
	cellMargin = 20
	// a pointer's tip, as a part of its cell
	tipAt = 44.0 / 300
)

var faceNames = []string{"idle", "blink", "listen", "think", "work", "happy", "worry", "sleep"}
var pointerNames = []string{"tail", "jelly", "glass", "classic"}

// glows are the light around each oni: its own body colour, lifted so it shows on any wallpaper.
var glows = map[string]string{
	"crown": "#6a6cff", "cloud": "#6cc4ee", "brain": "#a55cff", "rocket": "#ff8a2a", "sprout": "#22c99a", "chat": "#ff5cb0",
	"barbell": "#3f83ff", "star": "#ffab24", "bunny": "#ff9fc4", "magnifier": "#c8713f", "mug": "#f7c545", "witch-hat": "#ff4a52",
	"book": "#8a6cff", "shield": "#2cc4c4", "ghost": "#b8a6ff", "lightbulb": "#f4d90c", "camera": "#ff9468", "bull": "#c455b0",
	"paint-brush": "#a2dc2c", "controller": "#3cc45c", "palette": "#ff4f7c", "cat": "#6474e6", "egg": "#ff7a66", "watering-can": "#3cc8ea",
}

type mascot struct {
	id            string
	body, pointer *image.RGBA
	faces         map[string]*image.RGBA
	glow          rgba
}

func toRGBA(src image.Image) *image.RGBA {
	if m, ok := src.(*image.RGBA); ok {
		return m
	}
	b := src.Bounds()
	m := image.NewRGBA(image.Rect(0, 0, b.Dx(), b.Dy()))
	draw.Draw(m, m.Rect, src, b.Min, draw.Src)
	return m
}

// loadMascot cuts the sheet up at about the size it will be shown, so turning it later stays sharp and cheap.
func loadMascot(id, pointer string, bodySide, pointerSide int) *mascot {
	raw, err := art.Sheets.ReadFile(id + ".webp")
	if err != nil {
		id = "crown"
		raw, _ = art.Sheets.ReadFile("crown.webp")
	}
	decoded, err := webp.Decode(bytes.NewReader(raw))
	if err != nil {
		return nil
	}
	sheet := toRGBA(decoded)
	cut := func(i, side int) *image.RGBA {
		side = min(side, cellSide)
		m := image.NewRGBA(image.Rect(0, 0, side, side))
		xdraw.CatmullRom.Scale(m, m.Rect, sheet, image.Rect(i*cellSide, 0, (i+1)*cellSide, cellSide), draw.Src, nil)
		return m
	}
	m := &mascot{id: id, body: cut(0, bodySide), faces: map[string]*image.RGBA{}, glow: hex(glows[id])}
	for i, name := range faceNames {
		m.faces[name] = cut(1+i, bodySide)
	}
	for i, name := range pointerNames {
		if name == pointer || i == 1 && m.pointer == nil {
			m.pointer = cut(1+len(faceNames)+i, pointerSide)
		}
	}
	return m
}
