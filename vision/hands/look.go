package hands

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
)

// look is everything an agent needs before its next step, in one call: the
// open windows, the controls of the one in front, and a picture only when
// that window lists none or the agent asks for one.

// lookEdge keeps a picture small enough to send and still easy to read.
const lookEdge = 1280

// zoomEdge is the long edge of a closer look.
const zoomEdge = 1568

// capture maps a picture's pixels to the screen.
type capture struct {
	Path        string  `json:"path"`
	Output      string  `json:"output"`
	X           int     `json:"x"`
	Y           int     `json:"y"`
	Width       int     `json:"width"`
	Height      int     `json:"height"`
	ImageWidth  int     `json:"imageWidth"`
	ImageHeight int     `json:"imageHeight"`
	Scale       float64 `json:"scale"`
	Note        string  `json:"note,omitempty"`
	// where the window that was read is, in image pixels, when that is known
	Window []int `json:"window,omitempty"`
	region bool  // part of an output, not all of it
}

// logical maps image pixels to output-local logical pixels.
func (c capture) logical(x, y int) (int, int) {
	clamp := func(v, hi int) int { return min(max(v, 0), hi) }
	return clamp(int(math.Round(float64(x)/c.Scale)), c.Width-1), clamp(int(math.Round(float64(y)/c.Scale)), c.Height-1)
}

func lastCapture() (capture, error) {
	dir, err := agentRuntime()
	if err != nil {
		return capture{}, err
	}
	if session.shot != nil {
		return *session.shot, nil
	}
	body, err := os.ReadFile(filepath.Join(dir, "screen.json"))
	var shot capture
	if err != nil || json.Unmarshal(body, &shot) != nil || shot.ImageWidth <= 0 || shot.ImageHeight <= 0 {
		return capture{}, errors.New("look at the screen first; pointer coordinates are pixels of the last picture")
	}
	return shot, nil
}

type lookWindow struct {
	ID      string `json:"id"`
	App     string `json:"app,omitempty"`
	Title   string `json:"title,omitempty"`
	Focused bool   `json:"focused,omitempty"`
}

type deskLook struct {
	Windows  []lookWindow `json:"windows"`
	Window   string       `json:"window,omitempty"`
	Controls []uiElement  `json:"controls"`
	// words of the page that no control says; untrusted, and never a control
	Text []string `json:"text,omitempty"`
	Note string   `json:"note,omitempty"`
	// not every control of the window is listed
	Cut    bool   `json:"cut,omitempty"`
	Output string `json:"output"`
	// the pixels every box and pointer coordinate is in
	Width  int `json:"width"`
	Height int `json:"height"`
	// where the window is in the picture, when the compositor says
	Box []int `json:"box,omitempty"`
	// the owner is using the mouse or keyboard right now
	OwnerBusy bool `json:"ownerBusy,omitempty"`
	// what typed text would reach in this window's terminals: open, secret or unknown
	Typing string `json:"typing,omitempty"`
	// a password card, a panel of the desktop or the lock screen takes no agent's input
	Held bool `json:"held"`
	// tells one clipboard from another; only when asked for
	Clip string `json:"clip,omitempty"`
	shot capture
}

func lookAtDesktop(ctx context.Context, d desk, windowID string, picture, settle bool) (deskLook, error) {
	if err := allowComputer(false); err != nil {
		return deskLook{}, err
	}
	state, err := d.State(ctx)
	if err != nil {
		return deskLook{}, err
	}
	// newest in front first, so the model reads them in the order the owner used them
	slices.SortStableFunc(state.Windows, func(a, b Window) int { return a.FocusOrder - b.FocusOrder })
	config := current()
	out := deskLook{Windows: []lookWindow{}, Controls: []uiElement{}, OwnerBusy: ownerBusy()}
	target, name := (*Window)(nil), ""
	for i, window := range state.Windows {
		if config.Private != "" && !sameApp(window.AppID, config.Private) {
			if windowID != "" && window.ID == windowID {
				return deskLook{}, errPrivate
			}
			continue
		}
		title := cleanLabel(window.Title)
		if config.Managers && isManager(window.AppID) {
			title = ""
		}
		out.Windows = append(out.Windows, lookWindow{ID: window.ID, App: window.AppID, Title: title, Focused: window.FocusOrder == 0})
		// the named window, else the one in front; in private mode the chosen
		// app's newest, wherever it is
		front := window.FocusOrder == 0 || config.Private != "" && (target == nil || window.FocusOrder < target.FocusOrder)
		if (windowID != "" && window.ID == windowID) || (windowID == "" && front) {
			target, name = &state.Windows[i], window.Output
		}
	}
	if windowID != "" && target == nil {
		return deskLook{}, errors.New("no window with ID " + windowID + " is open")
	}
	output, err := focusedOutput(state, name)
	if err != nil {
		return deskLook{}, err
	}
	if settle {
		waitUntilStill(ctx, output)
	}
	shot, err := frameFor(output, lookEdge, "look", "jpg")
	if err != nil {
		return deskLook{}, err
	}
	if err := saveCapture(shot); err != nil {
		return deskLook{}, err
	}
	out.Output, out.Width, out.Height = shot.Output, shot.ImageWidth, shot.ImageHeight
	if target != nil {
		out.Window = target.ID
		if target.Visible {
			place(ctx, target, state)
		} else {
			target.Placed = false // nothing of it is in the picture
		}
		out.Typing = typingInto(target.Pid)
		if target.Placed {
			scaled := func(v int) int { return int(math.Round(float64(v) * shot.Scale)) }
			shot.Window = []int{scaled(target.X - shot.X), scaled(target.Y - shot.Y), scaled(target.Width), scaled(target.Height)}
			out.Box = shot.Window
			if err := saveCapture(shot); err != nil {
				return deskLook{}, err
			}
		}
		if config.Managers && isManager(target.AppID) {
			out.Note = "This is a password manager: Oni does not read it."
			if err := saveUI(uiSnapshot{Refs: map[string]uiRef{}, windowID: target.ID}); err != nil {
				return deskLook{}, err
			}
		} else {
			snap, err := readWindow(ctx, *target)
			if err != nil {
				snap.Note = err.Error()
			}
			if len(snap.Elements) > 0 && !onlyFrame(snap.Elements, out.Windows, target.ID) {
				out.Controls, out.Text = snap.Elements, snap.Text
			}
			out.Note, out.Cut = snap.Note, snap.cut
		}
	}
	out.Held = secureOpen()
	if picture || target != nil && len(out.Controls) == 0 {
		var blind blindError
		switch err := shoot(ctx, shot); {
		case errors.As(err, &blind):
			out.Note = strings.TrimSpace(out.Note + " " + blind.note)
		case err != nil:
			return deskLook{}, err
		default:
			out.shot = shot
		}
	}
	return out, nil
}

// focusedOutput is the named output, or with no name the one with the focus.
func focusedOutput(state State, name string) (Output, error) {
	for _, output := range state.Outputs {
		if !output.Disabled && (name != "" && output.Name == name || name == "" && output.Focused) {
			return output, nil
		}
	}
	if name == "" && len(state.Outputs) > 0 {
		return state.Outputs[0], nil
	}
	return Output{}, fmt.Errorf("no output named %q", name)
}

// zoom captures part of the last picture at full detail without changing
// the coordinate space later clicks use.
func zoom(ctx context.Context, x0, y0, x1, y1 int) (capture, error) {
	if err := allowComputer(false); err != nil {
		return capture{}, err
	}
	last, err := lastCapture()
	if err != nil {
		return capture{}, err
	}
	if x1 <= x0 || y1 <= y0 {
		return capture{}, errors.New("zoom needs a region with x1 > x0 and y1 > y0")
	}
	lx, ly := last.logical(x0, y0)
	rx, ry := last.logical(x1, y1)
	dir, err := agentRuntime()
	if err != nil {
		return capture{}, err
	}
	shot := capture{Path: filepath.Join(dir, fmt.Sprintf("zoom-%d.png", time.Now().UnixMilli())), Output: last.Output,
		X: last.X + lx, Y: last.Y + ly, Width: max(1, rx-lx), Height: max(1, ry-ly), region: true}
	shot.Scale = math.Min(4, float64(zoomEdge)/float64(max(shot.Width, shot.Height)))
	shot.ImageWidth = int(math.Round(float64(shot.Width) * shot.Scale))
	shot.ImageHeight = int(math.Round(float64(shot.Height) * shot.Scale))
	if err := shoot(ctx, shot); err != nil {
		return capture{}, err
	}
	shot.Note = "A closer look only. Keep using the last picture's pixels for pointer actions."
	return shot, nil
}

// onlyFrame says the app names nothing but its title bar, as a drawing or a
// game does: the agent needs a picture of what is inside.
func onlyFrame(elements []uiElement, windows []lookWindow, id string) bool {
	title := ""
	for _, window := range windows {
		if window.ID == id {
			title = window.Title
		}
	}
	return !slices.ContainsFunc(elements, func(el uiElement) bool {
		return el.Name != "" && el.Name != title && !slices.Contains([]string{"Minimize", "Maximize", "Restore", "Close"}, el.Name)
	})
}

// stillFrame is one unscaled frame of an output; tests swap it.
var stillFrame = func(ctx context.Context, output Output) []byte {
	img, err := openEyes().Grab(ctx, output, int(float64(max(output.Width, output.Height))*math.Max(1, output.Scale)), false)
	if err != nil {
		return nil
	}
	if rgba, ok := img.(*image.RGBA); ok {
		return rgba.Pix
	}
	pixels, _, _ := rgbOf(img)
	return pixels
}

const stillGap = 70 * time.Millisecond

// waitUntilStill returns once the screen stops changing, so a look shows
// what an action did and not the middle of an animation. A video never
// stops, so it gives up after stillMax. The oni holds still meanwhile: an
// animated one must never look like a changing screen.
func waitUntilStill(ctx context.Context, output Output) {
	overlay.sendWait(map[string]any{"op": "still"})
	defer overlay.send(map[string]any{"op": "go"})
	end := time.Now().Add(stillMax())
	time.Sleep(stillGap)
	last := stillFrame(ctx, output)
	for time.Now().Before(end) && ctx.Err() == nil {
		time.Sleep(stillGap)
		next := stillFrame(ctx, output)
		if sameFrame(last, next) {
			return
		}
		last = next
	}
}

// sameFrame allows for a blinking caret and the agent's own pointer: under
// one sampled byte in 200 may differ.
func sameFrame(a, b []byte) bool {
	if len(a) != len(b) || len(a) == 0 {
		return len(a) == len(b)
	}
	const step = 13 // prime, so samples walk across columns and colours
	differ := 0
	for i := 0; i < len(a); i += step {
		if a[i] != b[i] {
			differ++
		}
	}
	return differ*200 < len(a)/step
}

// lookTool runs the MCP tool: the reading as JSON, then the picture if any.
func lookTool(ctx context.Context, args map[string]any) ([]map[string]any, error) {
	picture, _ := args["picture"].(bool)
	settle, _ := args["settle"].(bool)
	seen, err := lookAtDesktop(ctx, openDesk(), str(args, "window"), picture, settle)
	if err != nil {
		return nil, err
	}
	if clip, _ := args["clipboard"].(bool); clip {
		seen.Clip = clipboardSum(ctx)
	}
	body, err := json.Marshal(seen)
	if err != nil {
		return nil, err
	}
	content := text(string(body))
	if seen.shot.Path != "" {
		image, err := os.ReadFile(seen.shot.Path)
		if err != nil {
			return nil, err
		}
		content = append(content, map[string]any{"type": "image", "data": base64.StdEncoding.EncodeToString(image), "mimeType": "image/jpeg"})
	}
	return content, nil
}

// wordsOnShot reads the newest picture with OCR. The engine asks for it while
// the model thinks, to know what a click on bare pixels would press.
func wordsOnShot(ctx context.Context) ([]uiElement, error) {
	if err := allowComputer(false); err != nil {
		return nil, err
	}
	shot, err := lastCapture()
	if err != nil {
		return nil, err
	}
	if _, err := os.Stat(shot.Path); err != nil {
		return []uiElement{}, nil // the last look needed no picture
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	lines, err := sureLines(ctx, shot.Path)
	if err != nil {
		return nil, err
	}
	words := []uiElement{}
	for _, line := range lines {
		words = append(words, uiElement{Role: "screen text", Name: line.text, Box: line.box, Outside: outside(line.box, shot.Window)})
	}
	return words, nil
}

// sureLines reads a picture twice, at twice its size: plainly, and with a
// threshold for each spot, which finds the grey "Password" in a dark field and
// a lone prompt in a black terminal.
func sureLines(ctx context.Context, path string) ([]screenLine, error) {
	big := path + ".2x.pgm"
	if err := doubled(path, big); err != nil {
		return nil, err
	}
	defer os.Remove(big)
	read := func(method string) ([]screenLine, error) {
		tsv, err := exec.CommandContext(ctx, "tesseract", big, "stdout", "--psm", "11", "-c", "thresholding_method="+method, "tsv").Output()
		return screenLines(tsv), err
	}
	var spots []screenLine
	done := make(chan struct{})
	go func() { defer close(done); spots, _ = read("2") }()
	lines, err := read("0")
	<-done
	if err != nil {
		return nil, err
	}
	plain := lines
	for _, line := range spots {
		if !slices.ContainsFunc(plain, func(had screenLine) bool { return overlap(had.box, line.box) }) {
			lines = append(lines, line)
		}
	}
	half := func(b []int) []int { return []int{b[0] / 2, b[1] / 2, (b[2] + 1) / 2, (b[3] + 1) / 2} }
	for i, line := range lines {
		lines[i].box = half(line.box)
		for j, word := range line.words {
			line.words[j].box = half(word.box)
		}
	}
	return lines, nil
}

func overlap(a, b []int) bool {
	return a[0] < b[0]+b[2] && b[0] < a[0]+a[2] && a[1] < b[1]+b[3] && b[1] < a[1]+a[3]
}

// outside says a word's middle is not in the window. With no window known every word counts.
func outside(word, window []int) bool {
	if window == nil {
		return false
	}
	x, y := word[0]+word[2]/2, word[1]+word[3]/2
	return x < window[0] || y < window[1] || x >= window[0]+window[2] || y >= window[1]+window[3]
}

// frameFor is the mapping between an output and a picture of it whose long
// edge fits maxEdge.
func frameFor(output Output, maxEdge int, prefix, kind string) (capture, error) {
	if output.Width <= 0 || output.Height <= 0 {
		return capture{}, errors.New("output " + output.Name + " reports no size")
	}
	dir, err := agentRuntime()
	if err != nil {
		return capture{}, err
	}
	scale := math.Min(math.Max(1, output.Scale), float64(maxEdge)/float64(max(output.Width, output.Height)))
	return capture{
		Path:   filepath.Join(dir, prefix+"-"+strconv.FormatInt(time.Now().UnixMilli(), 10)+"."+kind),
		Output: output.Name, X: output.X, Y: output.Y, Width: output.Width, Height: output.Height,
		ImageWidth:  int(math.Round(float64(output.Width) * scale)),
		ImageHeight: int(math.Round(float64(output.Height) * scale)),
		Scale:       scale,
	}, nil
}

func saveCapture(shot capture) error {
	if session.own {
		session.shot = &shot
	}
	body, err := json.Marshal(shot)
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(filepath.Dir(shot.Path), "screen.json"), body, 0o600)
}
