package overlay

import (
	"encoding/binary"
	"io"
	"net"
	"path/filepath"
	"sync/atomic"
	"testing"

	"ryoni-vision/wl"
)

// The desktop may answer the opening of a window that is closed by then. To
// acknowledge that is a protocol error, and the desktop ends the connection.
func TestNoWordAboutAClosedWindow(t *testing.T) {
	path := filepath.Join(t.TempDir(), "wl")
	listener, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	t.Setenv("WAYLAND_DISPLAY", path)
	acks := make(chan uint32, 16)
	var pill, layer atomic.Uint32 // set before the round trip that has them answered
	go func() {
		c, err := listener.Accept()
		if err != nil {
			return
		}
		tell := func(obj uint32, op uint32, args ...uint32) {
			b := binary.LittleEndian.AppendUint32(nil, obj)
			b = binary.LittleEndian.AppendUint32(b, uint32(8+4*len(args))<<16|op)
			for _, a := range args {
				b = binary.LittleEndian.AppendUint32(b, a)
			}
			_, _ = c.Write(b)
		}
		head := make([]byte, 8)
		for {
			if _, err := io.ReadFull(c, head); err != nil {
				close(acks)
				return
			}
			obj, word := binary.LittleEndian.Uint32(head), binary.LittleEndian.Uint32(head[4:])
			body := make([]byte, word>>16-8)
			if _, err := io.ReadFull(c, body); err != nil {
				return
			}
			if obj == 1 && word&0xffff == 0 {
				for _, w := range []uint32{pill.Load(), layer.Load()} {
					if w != 0 {
						tell(w, 0, 7, 100, 100)
					}
				}
				tell(binary.LittleEndian.Uint32(body), 0, 0)
			} else if (obj == pill.Load() || obj == layer.Load()) && word&0xffff == 6 {
				acks <- obj
			}
		}
	}()
	c, err := wl.Dial()
	if err != nil {
		t.Fatal(err)
	}
	s := &waylandStage{c: c, hear: stageHears{redraw: func() {}, leave: func() {}}}
	for _, id := range []*uint32{&s.compositor, &s.shm, &s.subs, &s.ports, &s.layers} {
		*id = c.New(nil)
	}
	o := &waylandOut{outputInfo: outputInfo{Name: "A", Width: 100, Height: 100}, id: c.New(nil)}
	s.openPill(o, 10, 10, false)
	o.layer = s.openLayer(o)
	pill.Store(s.pill.role)
	layer.Store(o.layer.role)
	s.closePill()
	s.closeLayer(o)
	for range 2 {
		if err := c.Roundtrip(); err != nil {
			t.Fatal(err)
		}
	}
	c.Close()
	for id := range acks {
		t.Errorf("window %d was acknowledged after it was closed", id)
	}
}
