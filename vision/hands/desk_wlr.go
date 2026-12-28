package hands

import (
	"context"
	"encoding/binary"
	"errors"
)

// Any other compositor with the wlr protocols: its outputs are known from
// wl_output and xdg_output, its windows are not.
type wlrDesk struct{}

func (wlrDesk) Name() string { return "wlr" }

func (wlrDesk) State(context.Context) (State, error) {
	c, err := dialWayland()
	if err != nil {
		return State{}, err
	}
	defer c.conn.Close()
	if _, ok := c.global("zwlr_virtual_pointer_manager_v1"); !ok {
		return State{}, errNoDesk
	}
	manager := uint32(0)
	if g, ok := c.global("zxdg_output_manager_v1"); ok {
		if manager, err = c.bind(g, 3); err != nil {
			return State{}, err
		}
	}
	type head struct {
		out                   Output
		modeW, modeH          int
		logicalW, logicalH    int
		logicalX, logicalY    int
		hasLogical, hasCoords bool
	}
	heads, extra := map[uint32]*head{}, map[uint32]*head{}
	var order []*head
	pair := func(body []byte) (int, int) {
		return int(int32(binary.NativeEndian.Uint32(body))), int(int32(binary.NativeEndian.Uint32(body[4:])))
	}
	c.on = func(object uint32, opcode uint16, body []byte) {
		if h := heads[object]; h != nil {
			switch {
			case opcode == 0 && len(body) >= 8: // geometry
				h.out.X, h.out.Y = pair(body)
			case opcode == 1 && len(body) >= 12 && binary.NativeEndian.Uint32(body)&1 != 0: // current mode
				h.modeW, h.modeH = pair(body[4:])
			case opcode == 3 && len(body) >= 4: // scale
				h.out.Scale = float64(binary.NativeEndian.Uint32(body))
			case opcode == 4: // name
				h.out.Name, _ = wlString(body)
			}
		}
		if h := extra[object]; h != nil && len(body) >= 8 {
			switch opcode {
			case 0:
				h.logicalX, h.logicalY = pair(body)
				h.hasCoords = true
			case 1:
				h.logicalW, h.logicalH = pair(body)
				h.hasLogical = true
			}
		}
	}
	for _, g := range c.globals {
		if g.iface != "wl_output" {
			continue
		}
		id, err := c.bind(g, 4)
		if err != nil {
			return State{}, err
		}
		h := &head{out: Output{Scale: 1}}
		heads[id], order = h, append(order, h)
		if manager != 0 {
			xdg := c.newID()
			extra[xdg] = h
			if err := c.send(manager, 1, xdg, id); err != nil {
				return State{}, err
			}
		}
	}
	if err := c.roundtrip(); err != nil {
		return State{}, err
	}
	var state State
	for _, h := range order {
		o := h.out
		o.Width, o.Height = int(float64(h.modeW)/o.Scale), int(float64(h.modeH)/o.Scale)
		if h.hasLogical {
			o.Width, o.Height = h.logicalW, h.logicalH
			// a fractional scale is told only by the two sizes
			if h.logicalW > 0 {
				o.Scale = float64(max(h.modeW, h.modeH)) / float64(max(h.logicalW, h.logicalH))
			}
		}
		if h.hasCoords {
			o.X, o.Y = h.logicalX, h.logicalY
		}
		o.Focused = len(state.Outputs) == 0
		state.Outputs = append(state.Outputs, o)
	}
	return state, nil
}

func (wlrDesk) Focus(context.Context, string) error {
	return errors.New("this desktop does not let Oni Vision choose a window")
}

func (wlrDesk) Watch(context.Context, func(State)) error { return errNoWatch }
