package hands

import (
	"encoding/binary"
	"errors"
	"io"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// The owner's hands win. Physical keyboards, mice and touchpads are evdev
// devices; the virtual pointer and keyboard an agent drives are not, so any
// event read here is the owner and agent input waits until they stop.
// ponytail: needs read access to /dev/input (the input group); without it
// the check is skipped and the stop button and Super+Ctrl+Escape remain the way to stop.
const ownerQuiet = 1500 * time.Millisecond

// ownerInputDir is where the owner's keyboards and mice are. Only a test
// build moves it (-ldflags -X), so a nested sandbox ignores the real
// keyboard; no setting or variable can, since an agent could set those.
var ownerInputDir = "/dev/input"

var (
	ownerInputAt  atomic.Int64
	ownerWatching sync.Once
	errOwnerBusy  = errors.New("the owner is using the mouse or keyboard. Wait until they stop, then look at the screen again before acting")
)

// keyboards counts the ones being read; with none, Esc twice cannot work and
// the pill does not offer it.
var keyboards atomic.Int32

const (
	keyEscape  = 1
	keyA       = 30
	buttonLeft = 0x110
	escTwice   = 500 * time.Millisecond
	// how long after its last action an agent still counts as working
	drivingFor = 20 * time.Second
)

// stopKeys watches one keyboard for Esc pressed twice in a row, the stop
// anyone finds without knowing a shortcut.
type stopKeys struct{ last time.Time }

func (s *stopKeys) press(code uint16, at time.Time) bool {
	if code != keyEscape {
		s.last = time.Time{}
		return false
	}
	twice := !s.last.IsZero() && at.Sub(s.last) <= escTwice
	s.last = at
	if twice {
		s.last = time.Time{}
	}
	return twice
}

// agentDriving says an agent acted moments ago. Otherwise Esc twice is the
// owner's own business.
func agentDriving() bool {
	dir, err := agentRuntime()
	if err != nil {
		return false
	}
	if readTask().State == "working" {
		return true
	}
	info, err := os.Stat(filepath.Join(dir, "driving"))
	return err == nil && time.Since(info.ModTime()) < drivingFor
}

// onEscTwice is swapped by tests.
var onEscTwice = func() { _ = ownerStop() }

func ownerBusy() bool {
	ownerWatching.Do(watchOwnerInput)
	at := ownerInputAt.Load()
	return at != 0 && time.Since(time.Unix(0, at)) < ownerQuiet
}

// watchOwnerInput reads every keyboard and mouse there is, and looks for new
// ones as long as the process lives: a keyboard plugged in or connected later
// has to stop an agent too.
func watchOwnerInput() {
	var lock sync.Mutex
	reading := map[string]bool{}
	scan := func() {
		for device, keys := range ownerDevices() {
			lock.Lock()
			known := reading[device]
			reading[device] = true
			lock.Unlock()
			if known {
				continue
			}
			go func() {
				defer func() {
					lock.Lock()
					delete(reading, device)
					lock.Unlock()
				}()
				file, err := os.Open(device)
				if err != nil {
					return
				}
				if keys {
					keyboards.Add(1)
					defer keyboards.Add(-1)
				}
				readOwnerInput(file)
			}()
		}
	}
	scan()
	go func() {
		for range time.Tick(3 * time.Second) {
			scan()
		}
	}()
}

// ownerDevices lists the event devices of real keyboards and mice, and whether
// each has an Esc key. udev gives a Bluetooth one no link of its own, so what
// a device can do is read from sysfs. A uinput device sits right under
// virtual/input and is some program's, not the owner's hands, but for a key
// remapper's: it keeps the real keyboard to itself and sends their keys on.
func ownerDevices() map[string]bool {
	found := map[string]bool{}
	for _, pattern := range []string{"by-path/*-event-kbd", "by-path/*-event-mouse", "by-id/*-event-kbd", "by-id/*-event-mouse"} {
		links, _ := filepath.Glob(filepath.Join(ownerInputDir, pattern))
		for _, link := range links {
			if device, err := filepath.EvalSymlinks(link); err == nil {
				found[device] = found[device] || strings.HasSuffix(link, "-kbd")
			}
		}
	}
	if ownerInputDir != "/dev/input" {
		return found
	}
	nodes, _ := filepath.Glob("/sys/class/input/event*/device")
	for _, node := range nodes {
		where, err := filepath.EvalSymlinks(node)
		if err != nil {
			continue
		}
		if name, _ := os.ReadFile(filepath.Join(node, "name")); strings.HasPrefix(where, "/sys/devices/virtual/input/") && !remapper.Match(name) {
			continue
		}
		body, _ := os.ReadFile(filepath.Join(node, "capabilities", "key"))
		device := filepath.Join(ownerInputDir, filepath.Base(filepath.Dir(node)))
		switch keys := keyBits(string(body)); {
		case keys(keyEscape) && keys(keyA):
			found[device] = true
		case keys(buttonLeft):
			found[device] = found[device]
		}
	}
	return found
}

var remapper = regexp.MustCompile(`(?i)\b(?:keyd|kanata|kmonad|xremap|input-remapper|evremap|makima|logiops)\b`)

// keyBits reads sysfs's list of the keys a device has: 64-bit words in hex,
// the highest first.
func keyBits(text string) func(code int) bool {
	words := strings.Fields(text)
	return func(code int) bool {
		at := len(words) - 1 - code/64
		if at < 0 {
			return false
		}
		word, err := strconv.ParseUint(words[at], 16, 64)
		return err == nil && word&(1<<(code%64)) != 0
	}
}

// What counts as the owner taking over. Keys and buttons always do. Motion
// depends on the tolerance: any report (sensitive), three within 250 ms
// (standard), or 48 units of straight travel within 500 ms (assistive), which
// lets the drift of a head or gamepad pointer pass.
const (
	motionReports = 3
	motionWindow  = 250 * time.Millisecond
	travelUnits   = 48
	travelWindow  = 500 * time.Millisecond
)

const (
	evSyn, evKey, evRel, evAbs = 0, 1, 2, 3
	// BTN_TOOL_* and BTN_TOUCH: a finger or pen arriving, not a press
	firstTool, lastTool = 0x140, 0x14f
	btnTouch            = 0x14a
)

type motionAt struct {
	at   time.Time
	x, y int
}

// hand follows one device's motion.
type hand struct {
	moved   bool        // the report being read holds motion
	x, y    int         // the sum of relative motion, or the absolute position
	placed  [2]bool     // an absolute position is known since the touch began
	reports []time.Time // recent motion reports
	path    []motionAt  // recent positions, each from before a report
	before  motionAt
}

// sees takes one evdev record and says the owner is at work.
func (h *hand) sees(kind, code uint16, value int32, at time.Time, tolerance string) bool {
	switch kind {
	case evKey:
		if code >= firstTool && code <= lastTool {
			if code == btnTouch {
				h.placed, h.path = [2]bool{}, nil
			}
			return tolerance != "assistive"
		}
		return true
	case evRel:
		if code > 1 {
			return true // a wheel is turned on purpose
		}
		h.begin(at)
		if code == 0 {
			h.x += int(value)
		} else {
			h.y += int(value)
		}
	case evAbs:
		if code > 1 {
			return tolerance == "sensitive"
		}
		h.begin(at)
		axis := &h.x
		if code == 1 {
			axis = &h.y
		}
		*axis = int(value)
		if !h.placed[code] {
			// travel is counted from where the touch began
			if code == 0 {
				h.before.x = h.x
			} else {
				h.before.y = h.y
			}
			h.placed[code] = true
		}
	case evSyn:
		if !h.moved || code != 0 {
			return false
		}
		h.moved = false
		return h.moving(at, tolerance)
	default:
		return false
	}
	return tolerance == "sensitive"
}

func (h *hand) begin(at time.Time) {
	if !h.moved {
		h.moved, h.before = true, motionAt{at, h.x, h.y}
	}
}

// moving judges a finished motion report.
func (h *hand) moving(at time.Time, tolerance string) bool {
	switch tolerance {
	case "sensitive":
		return true
	case "assistive":
		h.path = append(h.path, h.before)
		for len(h.path) > 0 && at.Sub(h.path[0].at) > travelWindow {
			h.path = h.path[1:]
		}
		for _, p := range h.path {
			if math.Hypot(float64(h.x-p.x), float64(h.y-p.y)) >= travelUnits {
				return true
			}
		}
		return false
	}
	h.reports = append(h.reports, at)
	for at.Sub(h.reports[0]) > motionWindow {
		h.reports = h.reports[1:]
	}
	return len(h.reports) >= motionReports
}

// readOwnerInput reads 64-bit struct input_event records: a 16 byte time,
// then type, code and value.
func readOwnerInput(file io.ReadCloser) {
	defer file.Close()
	var stop stopKeys
	var motion hand
	buf := make([]byte, 24*32)
	for {
		n, err := file.Read(buf)
		if err != nil {
			return
		}
		for i := 0; i+24 <= n; i += 24 {
			kind, code, value := binary.NativeEndian.Uint16(buf[i+16:]), binary.NativeEndian.Uint16(buf[i+18:]), binary.NativeEndian.Uint32(buf[i+20:])
			if motion.sees(kind, code, int32(value), time.Now(), current().Tolerance) {
				ownerInputAt.Store(time.Now().UnixNano())
			}
			if kind == evKey && value == 1 && stop.press(code, time.Now()) && agentDriving() {
				onEscTwice()
			}
		}
	}
}
