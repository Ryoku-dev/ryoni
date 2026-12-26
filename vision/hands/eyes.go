package hands

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	"image/draw"
	"image/jpeg"
	"image/png"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// eyes takes pictures. An output with a name is that whole output; without one
// it is the region given. The picture's long edge is at most maxEdge.
type eyes interface {
	Grab(ctx context.Context, output Output, maxEdge int, pointer bool) (image.Image, error)
}

// openEyes is grim where it works and the X server on X11; tests swap it.
var openEyes = func() eyes {
	if onX11() {
		return x11Eyes{}
	}
	return grimEyes{}
}

func onX11() bool { return os.Getenv("WAYLAND_DISPLAY") == "" && os.Getenv("DISPLAY") != "" }

func grabScale(o Output, maxEdge int) float64 {
	return math.Min(math.Max(1, o.Scale), float64(maxEdge)/float64(max(o.Width, o.Height)))
}

type grimEyes struct{}

func (grimEyes) Grab(ctx context.Context, o Output, maxEdge int, pointer bool) (image.Image, error) {
	args := []string{"-s", strconv.FormatFloat(grabScale(o, maxEdge), 'f', 4, 64), "-t", "ppm"}
	if pointer {
		args = append(args, "-c")
	}
	if o.Name != "" {
		args = append(args, "-o", o.Name)
	} else {
		args = append(args, "-g", fmt.Sprintf("%d,%d %dx%d", o.X, o.Y, o.Width, o.Height))
	}
	var said bytes.Buffer
	cmd := exec.CommandContext(ctx, "grim", append(args, "-")...)
	cmd.Stderr = &said
	frame, err := cmd.Output()
	if err != nil {
		return nil, errors.New("screenshot failed: " + strings.TrimSpace(said.String()+" "+err.Error()))
	}
	pixels, width, height := readPPM(frame)
	if width == 0 {
		return nil, errors.New("screenshot failed: grim gave no picture")
	}
	img := image.NewRGBA(image.Rect(0, 0, width, height))
	for i := range width * height {
		copy(img.Pix[i*4:], pixels[i*3:i*3+3])
		img.Pix[i*4+3] = 0xff
	}
	return img, nil
}

// rgbOf is a picture as three bytes a pixel, what place searches.
func rgbOf(img image.Image) ([]byte, int, int) {
	b := img.Bounds()
	rgba := image.NewRGBA(image.Rect(0, 0, b.Dx(), b.Dy()))
	draw.Draw(rgba, rgba.Bounds(), img, b.Min, draw.Src)
	out := make([]byte, 0, b.Dx()*b.Dy()*3)
	for i := 0; i < len(rgba.Pix); i += 4 {
		out = append(out, rgba.Pix[i:i+3]...)
	}
	return out, b.Dx(), b.Dy()
}

// blindError is a picture that was not given, and why.
type blindError struct {
	note    string
	private bool
}

func (e blindError) Error() string { return e.note }

func (e blindError) Unwrap() error {
	if e.private {
		return errPrivate
	}
	return nil
}

// grabShot is the one way a picture reaches the agent: tucked, sized to the
// capture and covered where it must not look.
func grabShot(ctx context.Context, shot capture) (*image.RGBA, error) {
	before, err := currentShield(ctx)
	if err != nil {
		return nil, err
	}
	if before.blind != "" {
		return nil, blindError{before.blind, before.private}
	}
	if c := current(); !c.SeeOni {
		tuck := map[string]any{"op": "tuck"}
		if c.SeeDraw {
			tuck["keep"] = "drawings"
		}
		overlay.sendWait(tuck)
		defer overlay.send(map[string]any{"op": "go"})
	}
	output := Output{Name: shot.Output, X: shot.X, Y: shot.Y, Width: shot.Width, Height: shot.Height, Scale: math.Max(1, shot.Scale)}
	if shot.region {
		output.Name = ""
	}
	img, err := openEyes().Grab(ctx, output, max(shot.ImageWidth, shot.ImageHeight), false)
	if err != nil {
		return nil, err
	}
	out := image.NewRGBA(image.Rect(0, 0, shot.ImageWidth, shot.ImageHeight))
	draw.Draw(out, out.Bounds(), img, img.Bounds().Min, draw.Src)
	// a window can move while the picture is taken, so both places are covered
	after, err := currentShield(ctx)
	if err != nil {
		return nil, err
	}
	if after.blind != "" {
		return nil, blindError{after.blind, after.private}
	}
	before.cover(out, shot)
	after.cover(out, shot)
	return out, nil
}

// shoot takes the picture a capture describes and writes it.
func shoot(ctx context.Context, shot capture) error {
	img, err := grabShot(ctx, shot)
	if err != nil {
		return err
	}
	var body bytes.Buffer
	if strings.HasSuffix(shot.Path, ".jpg") {
		err = jpeg.Encode(&body, img, &jpeg.Options{Quality: 88})
	} else {
		err = png.Encode(&body, img)
	}
	if err == nil {
		err = os.WriteFile(shot.Path, body.Bytes(), 0o600)
	}
	if dir, derr := agentRuntime(); derr == nil && filepath.Dir(shot.Path) == dir {
		pruneShots(dir, shot.Path)
	}
	return err
}

// pruneShots keeps the newest few images so a long session does not fill RAM.
func pruneShots(dir, keep string) {
	entries, _ := filepath.Glob(filepath.Join(dir, "*-*.[pj][np]g"))
	cutoff := time.Now().Add(-10 * time.Minute)
	for _, path := range entries {
		if info, err := os.Stat(path); err == nil && path != keep && info.ModTime().Before(cutoff) {
			_ = os.Remove(path)
		}
	}
}
