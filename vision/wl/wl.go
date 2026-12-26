// Package wl is the little of the Wayland wire protocol the overlay needs: ids,
// requests, events and passed file descriptors. No cgo, no generated bindings.
package wl

import (
	"encoding/binary"
	"errors"
	"fmt"
	"math"
	"net"
	"os"
	"path/filepath"

	"golang.org/x/sys/unix"
)

// Args reads an event's arguments in order.
type Args struct {
	b   []byte
	fds []int
}

func (a *Args) Uint() uint32 {
	if len(a.b) < 4 {
		return 0
	}
	v := binary.NativeEndian.Uint32(a.b)
	a.b = a.b[4:]
	return v
}
func (a *Args) Int() int32     { return int32(a.Uint()) }
func (a *Args) Fixed() float64 { return float64(a.Int()) / 256 }
func (a *Args) String() string {
	n := int(a.Uint())
	pad := (n + 3) &^ 3
	if n == 0 || pad > len(a.b) {
		return ""
	}
	s := string(a.b[:n-1])
	a.b = a.b[pad:]
	return s
}

type Handler func(op uint16, a *Args)

type event struct {
	obj uint32
	op  uint16
	a   Args
	err error
}

// Conn is used from one goroutine; Read runs in its own and hands events over.
type Conn struct {
	c        *net.UnixConn
	next     uint32
	free     []uint32
	handlers map[uint32]Handler
	out      []byte
	fds      []int
	Events   chan event
	Globals  map[string]Global
	All      []Global
	// Changed hears of globals that come or go after Dial
	Changed  func(g Global, here bool)
	registry uint32
}

type Global struct {
	Name, Version uint32
	Interface     string
}

// Nil is a null object or string.
type Nil struct{}

// FD is a file descriptor to pass along.
type FD int

func Dial() (*Conn, error) {
	path := os.Getenv("WAYLAND_DISPLAY")
	if path == "" {
		return nil, errors.New("no Wayland session")
	}
	if !filepath.IsAbs(path) {
		path = filepath.Join(os.Getenv("XDG_RUNTIME_DIR"), path)
	}
	s, err := net.DialUnix("unix", nil, &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		return nil, err
	}
	c := &Conn{c: s, next: 2, handlers: map[uint32]Handler{}, Events: make(chan event, 256), Globals: map[string]Global{}}
	c.handlers[1] = func(op uint16, a *Args) {
		if op == 1 { // delete_id
			id := a.Uint()
			delete(c.handlers, id)
			c.free = append(c.free, id)
		}
	}
	go c.read()
	c.registry = c.New(func(op uint16, a *Args) {
		g := Global{Name: a.Uint()}
		if op != 0 {
			for i, old := range c.All {
				if old.Name == g.Name {
					c.All = append(c.All[:i], c.All[i+1:]...)
					if c.Changed != nil {
						c.Changed(old, false)
					}
					break
				}
			}
			return
		}
		g.Interface, g.Version = a.String(), a.Uint()
		c.Globals[g.Interface] = g
		c.All = append(c.All, g)
		if c.Changed != nil {
			c.Changed(g, true)
		}
	})
	c.Send(1, 1, c.registry)
	return c, c.Roundtrip()
}

func (c *Conn) Close() { c.c.Close() }

// New takes a fresh id for an object and says who hears its events.
func (c *Conn) New(h Handler) uint32 {
	id := c.next
	if n := len(c.free); n > 0 {
		id, c.free = c.free[n-1], c.free[:n-1]
	} else {
		c.next++
	}
	if h == nil {
		h = func(uint16, *Args) {}
	}
	c.handlers[id] = h
	return id
}

// Bind takes a global at most at the version asked for, or returns 0.
func (c *Conn) Bind(iface string, version uint32, h Handler) (id, got uint32) {
	g, ok := c.Globals[iface]
	if !ok {
		return 0, 0
	}
	return c.BindTo(g, version, h)
}

func (c *Conn) BindTo(g Global, version uint32, h Handler) (id, got uint32) {
	got = min(version, g.Version)
	id = c.New(h)
	c.Send(c.registry, 0, g.Name, g.Interface, got, id)
	return id, got
}

// Send queues one request; Flush sends them all.
func (c *Conn) Send(obj uint32, op uint16, args ...any) {
	at := len(c.out)
	c.out = binary.NativeEndian.AppendUint32(c.out, obj)
	c.out = binary.NativeEndian.AppendUint32(c.out, 0)
	for _, arg := range args {
		switch v := arg.(type) {
		case uint32:
			c.out = binary.NativeEndian.AppendUint32(c.out, v)
		case int32:
			c.out = binary.NativeEndian.AppendUint32(c.out, uint32(v))
		case int:
			c.out = binary.NativeEndian.AppendUint32(c.out, uint32(int32(v)))
		case float64:
			c.out = binary.NativeEndian.AppendUint32(c.out, uint32(int32(math.Round(v*256))))
		case string:
			c.out = binary.NativeEndian.AppendUint32(c.out, uint32(len(v)+1))
			c.out = append(append(c.out, v...), 0)
			for len(c.out)%4 != 0 {
				c.out = append(c.out, 0)
			}
		case Nil:
			c.out = binary.NativeEndian.AppendUint32(c.out, 0)
		case FD:
			c.fds = append(c.fds, int(v))
		default:
			panic(fmt.Sprintf("wl: cannot send %T", arg))
		}
	}
	binary.NativeEndian.PutUint32(c.out[at+4:], uint32(len(c.out)-at)<<16|uint32(op))
	if len(c.out) > 3500 || len(c.fds) > 20 {
		c.Flush()
	}
}

func (c *Conn) Flush() error {
	if len(c.out) == 0 {
		return nil
	}
	var oob []byte
	if len(c.fds) > 0 {
		oob = unix.UnixRights(c.fds...)
	}
	n, _, err := c.c.WriteMsgUnix(c.out, oob, nil)
	if err == nil && n < len(c.out) {
		_, err = c.c.Write(c.out[n:])
	}
	c.out, c.fds = c.out[:0], c.fds[:0]
	return err
}

func (c *Conn) read() {
	defer close(c.Events)
	var pending []byte
	var fds []int
	buf, oob := make([]byte, 65536), make([]byte, 512)
	for {
		n, on, _, _, err := c.c.ReadMsgUnix(buf, oob)
		if err != nil || n == 0 {
			if err == nil {
				err = errors.New("the compositor closed the connection")
			}
			c.Events <- event{err: err}
			return
		}
		if on > 0 {
			if msgs, err := unix.ParseSocketControlMessage(oob[:on]); err == nil {
				for _, m := range msgs {
					if got, err := unix.ParseUnixRights(&m); err == nil {
						fds = append(fds, got...)
					}
				}
			}
		}
		pending = append(pending, buf[:n]...)
		for len(pending) >= 8 {
			size := int(binary.NativeEndian.Uint32(pending[4:]) >> 16)
			if size < 8 {
				c.Events <- event{err: errors.New("bad Wayland message")}
				return
			}
			if len(pending) < size {
				break
			}
			e := event{obj: binary.NativeEndian.Uint32(pending), op: uint16(binary.NativeEndian.Uint32(pending[4:]))}
			e.a.b = append([]byte(nil), pending[8:size]...)
			pending = pending[size:]
			if e.obj == 1 && e.op == 0 {
				obj, code := e.a.Uint(), e.a.Uint()
				c.Events <- event{err: fmt.Errorf("Wayland error on object %d, code %d: %s", obj, code, e.a.String())}
				return
			}
			// the overlay uses no event that carries a descriptor; do not leak those of others
			for _, fd := range fds {
				unix.Close(fd)
			}
			fds = fds[:0]
			c.Events <- e
		}
	}
}

// Dispatch runs one event's handler. ok is false when the channel was closed.
func (c *Conn) Dispatch(e event, ok bool) error {
	if !ok {
		return errors.New("the Wayland connection ended")
	}
	if e.err != nil {
		return e.err
	}
	if h := c.handlers[e.obj]; h != nil {
		h(e.op, &e.a)
	}
	return nil
}

// Roundtrip waits until the compositor has answered everything sent so far.
func (c *Conn) Roundtrip() error {
	done := false
	c.Send(1, 0, c.New(func(uint16, *Args) { done = true }))
	if err := c.Flush(); err != nil {
		return err
	}
	for !done {
		e, ok := <-c.Events
		if err := c.Dispatch(e, ok); err != nil {
			return err
		}
	}
	return nil
}

// Memory is shared with the compositor: one file, as many buffers as fit.
func Memory(size int) (fd int, data []byte, err error) {
	fd, err = unix.MemfdCreate("oni-vision", unix.MFD_CLOEXEC)
	if err != nil {
		return 0, nil, err
	}
	if err = unix.Ftruncate(fd, int64(size)); err == nil {
		data, err = unix.Mmap(fd, 0, size, unix.PROT_READ|unix.PROT_WRITE, unix.MAP_SHARED)
	}
	if err != nil {
		unix.Close(fd)
		return 0, nil, err
	}
	return fd, data, nil
}

func Unmap(data []byte) { _ = unix.Munmap(data) }
func CloseFD(fd int)    { _ = unix.Close(fd) }
