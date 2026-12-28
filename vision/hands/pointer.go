package hands

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"time"
)

// The agent's pointer. Coordinates are pixels of the last picture, the way
// Claude and OpenAI computer-use models answer.

type pointerSession struct {
	ctx    context.Context
	client pointerDevice
	shot   capture
	layout [4]int // the bounding box of every output
	// the agent pointer's last point in global logical pixels, if known
	at    [2]int
	known bool
	moved bool
	// which points private mode leaves the agent
	shield shield
	// what the shell's cursor says, when the caller knows better than "Click",
	// and the control it is about
	label string
	box   []int
	way   string
}

func openPointerSession(ctx context.Context, d desk) (*pointerSession, error) {
	if err := allowMouse(); err != nil {
		return nil, err
	}
	shot, err := lastCapture()
	if err != nil {
		return nil, err
	}
	state, err := d.State(ctx)
	if err != nil {
		return nil, err
	}
	session := &pointerSession{ctx: ctx, shot: shot, layout: layoutBox(state.Outputs), shield: shieldFor(ctx, state)}
	if session.layout[2] <= session.layout[0] {
		return nil, errors.New("the desktop has no output to point at")
	}
	if session.client, err = openFingers().Pointer(); err != nil {
		return nil, err
	}
	session.at, session.known = agentPoint()
	return session, nil
}

// layoutBox is the bounding box of every enabled output, the space an unbound
// virtual pointer's absolute motion spans.
func layoutBox(outputs []Output) [4]int {
	var box [4]int
	first := true
	for _, o := range outputs {
		if o.Disabled {
			continue
		}
		if first {
			box = [4]int{o.X, o.Y, o.X + o.Width, o.Y + o.Height}
			first = false
			continue
		}
		box = [4]int{min(box[0], o.X), min(box[1], o.Y), max(box[2], o.X+o.Width), max(box[3], o.Y+o.Height)}
	}
	return box
}

// global maps an image point to global logical pixels.
func (p *pointerSession) global(x, y int) ([2]int, error) {
	if x < 0 || y < 0 || x >= p.shot.ImageWidth || y >= p.shot.ImageHeight {
		return [2]int{}, fmt.Errorf("(%d, %d) is outside the %dx%d screenshot", x, y, p.shot.ImageWidth, p.shot.ImageHeight)
	}
	lx, ly := p.shot.logical(x, y)
	at := [2]int{p.shot.X + lx, p.shot.Y + ly}
	if err := p.shield.refuses(at); err != nil {
		return [2]int{}, err
	}
	return at, nil
}

func (p *pointerSession) warp(at [2]int) error {
	p.at, p.known, p.moved = at, true, true
	return p.client.moveTo(at, p.layout)
}

func (p *pointerSession) move(x, y int) error {
	at, err := p.global(x, y)
	if err != nil {
		return err
	}
	return p.warp(at)
}

// glide moves to an image point along glidePath from where the agent left
// the pointer; with no such point it jumps.
func (p *pointerSession) glide(x, y int) error {
	to, err := p.global(x, y)
	if err != nil {
		return err
	}
	l := p.layout
	if !p.known || p.at[0] < l[0] || p.at[1] < l[1] || p.at[0] >= l[2] || p.at[1] >= l[3] {
		return p.warp(to)
	}
	path := glidePath(p.at, to)
	for i, at := range path {
		if err := p.warp(at); err != nil {
			return err
		}
		if i < len(path)-1 {
			time.Sleep(glideTime() / glideSteps)
			if err := p.held(); err != nil {
				return err
			}
		}
	}
	return nil
}

// held is why the pointer must not go on: the owner, or a call taken back.
func (p *pointerSession) held() error {
	if p.ctx != nil && p.ctx.Err() != nil {
		return p.ctx.Err()
	}
	return inputHeld()
}

// show puts the shell's agent cursor on an image point.
func (p *pointerSession) show(x, y int, action, label string) {
	lx, ly := p.shot.logical(x, y)
	e := cursorEvent{Output: p.shot.Output, X: lx, Y: ly, Action: action, Label: cmp.Or(p.label, label), Box: p.box, Way: p.way}
	showCursor(e)
}

// hover shows the cursor and glides there, to open a menu or a tooltip.
func (p *pointerSession) hover(x, y int) error {
	p.show(x, y, "move", "")
	if err := p.glide(x, y); err != nil {
		return err
	}
	return p.client.roundtrip()
}

// pressWait is the pause between arriving and pressing. The glide has already
// told the app where the pointer is, so it needs no more than a few frames.
const pressWait = 60 * time.Millisecond

// settle lets the compositor deliver the pointer's enter and motion before
// the next event: a press sent in the same burst as the move is dropped, and so
// is a release when the device goes away before the app has read it.
func (p *pointerSession) settle(wait time.Duration) error {
	if err := p.client.roundtrip(); err != nil {
		return err
	}
	time.Sleep(wait)
	return nil
}

func buttonCode(name string) (uint32, error) {
	switch name {
	case "", "left":
		return btnLeft, nil
	case "right":
		return btnRight, nil
	case "middle", "wheel":
		return btnMiddle, nil
	}
	return 0, fmt.Errorf("button must be left, right or middle, not %q", name)
}

// click presses a button count times at an image point, holding modifiers.
func (p *pointerSession) click(x, y int, button string, count int, modifiers []string) error {
	code, err := buttonCode(button)
	if err != nil {
		return err
	}
	if count < 1 || count > 3 {
		return errors.New("click count must be 1, 2 or 3")
	}
	action, label := "click", "Click"
	switch {
	case button == "right":
		action, label = "right", "Right-click"
	case button == "middle" || button == "wheel":
		label = "Middle-click"
	case count > 1:
		action, label = "double", "Double-click"
	}
	p.show(x, y, action, label)
	if err := p.glide(x, y); err != nil {
		return err
	}
	if err := p.settle(pressWait); err != nil {
		return err
	}
	release, err := holdModifiers(modifiers)
	if err != nil {
		return err
	}
	defer release()
	for range count {
		if err := p.held(); err != nil {
			return err
		}
		if err := p.client.button(code, true); err != nil {
			return err
		}
		if err := p.settle(30 * time.Millisecond); err != nil {
			return err
		}
		if err := p.client.button(code, false); err != nil {
			return err
		}
		if err := p.settle(60 * time.Millisecond); err != nil {
			return err
		}
	}
	return nil
}

// drag holds the left button along a path of image points.
func (p *pointerSession) drag(path [][2]int) error {
	if len(path) < 2 {
		return errors.New("a drag needs at least two points")
	}
	// every point is judged before the button goes down: a refusal halfway
	// would drop what is held wherever the pointer then is
	for i := 1; i < len(path); i++ {
		for step := 0; step <= 8; step++ {
			from, to := path[i-1], path[i]
			if _, err := p.global(from[0]+(to[0]-from[0])*step/8, from[1]+(to[1]-from[1])*step/8); err != nil {
				return err
			}
		}
	}
	p.show(path[0][0], path[0][1], "move", "Drag")
	if err := p.glide(path[0][0], path[0][1]); err != nil {
		return err
	}
	if err := p.settle(pressWait); err != nil {
		return err
	}
	if err := p.held(); err != nil {
		return err
	}
	if err := p.client.button(btnLeft, true); err != nil {
		return err
	}
	for i := 1; i < len(path); i++ {
		from, to := path[i-1], path[i]
		p.show(to[0], to[1], "drag", "Drag")
		for step := 1; step <= 8; step++ {
			x := from[0] + (to[0]-from[0])*step/8
			y := from[1] + (to[1]-from[1])*step/8
			err := p.move(x, y)
			if err == nil {
				time.Sleep(12 * time.Millisecond)
				err = p.held()
			}
			if err != nil {
				_ = p.client.button(btnLeft, false)
				return err
			}
		}
	}
	if err := p.client.button(btnLeft, false); err != nil {
		return err
	}
	return p.client.roundtrip()
}

// scroll turns wheel notches at an image point; dy > 0 scrolls down.
func (p *pointerSession) scroll(x, y, dx, dy int) error {
	switch {
	case dy < 0:
		p.way = "up"
	case dy > 0:
		p.way = "down"
	case dx < 0:
		p.way = "left"
	default:
		p.way = "right"
	}
	p.show(x, y, "scroll", "Scroll "+p.way)
	if err := p.glide(x, y); err != nil {
		return err
	}
	if err := p.settle(pressWait); err != nil {
		return err
	}
	if dy != 0 {
		if err := p.client.scroll(axisVertical, int32(dy)); err != nil {
			return err
		}
	}
	if dx != 0 {
		if err := p.client.scroll(axisHorizontal, int32(dx)); err != nil {
			return err
		}
	}
	return scrolled(p.client.roundtrip())
}

// Marks sit on the screen, not the page: after a scroll they point at the wrong
// words, so a scroll that went through wipes them.
func scrolled(err error) error {
	if err == nil {
		inked.rects = nil
		_ = eraseNotes()
	}
	return err
}

func (p *pointerSession) close() {
	if p.moved {
		saveAgentPoint(p.at)
	}
	p.client.close()
}

func scrollDelta(direction string, amount int) (int, int, error) {
	if amount < 1 || amount > 50 {
		return 0, 0, errors.New("scroll amount must be 1 to 50 notches")
	}
	switch direction {
	case "down":
		return 0, amount, nil
	case "up":
		return 0, -amount, nil
	case "right":
		return amount, 0, nil
	case "left":
		return -amount, 0, nil
	}
	return 0, 0, errors.New("scroll direction must be up, down, left or right")
}
