package hands

import (
	"os"
	"time"
	"unsafe"

	"golang.org/x/sys/unix"
)

// A compositor starts a command when a shortcut goes down and few say when it
// comes up again, so the talk key asks the keyboards themselves.
const (
	// let go sooner and it was a tap
	holdFrom = 400 * time.Millisecond
	// a key the kernel believes is down forever must not keep the talk key busy
	holdMost = 5 * time.Minute
	holdLook = 20 * time.Millisecond
)

type keysDown [96]byte // KEY_MAX is 0x2ff

func (k *keysDown) has(code int) bool { return k[code/8]&(1<<(code%8)) != 0 }

// Ctrl, Shift, Alt and Super: people let go of these early, or keep them.
var easedKeys = map[int]bool{29: true, 97: true, 42: true, 54: true, 56: true, 100: true, 125: true, 126: true}

// Held waits until the key of the shortcut that started this program is let go,
// and says whether it was held rather than tapped. Without read access to the
// keyboards every press is a tap.
func Held() bool {
	var files []*os.File
	for device, keys := range ownerDevices() {
		if !keys {
			continue
		}
		if file, err := os.Open(device); err == nil {
			defer file.Close()
			files = append(files, file)
		}
	}
	return held(func() []keysDown {
		all := make([]keysDown, len(files))
		for i, file := range files {
			if askKeysDown(file, &all[i]) != nil {
				all[i] = keysDown{} // unplugged: nothing is down
			}
		}
		return all
	}, time.Sleep)
}

func held(look func() []keysDown, sleep func(time.Duration)) bool {
	first := look()
	type key struct{ board, code int }
	var pressed []key
	for board := range first {
		for code := 1; code < 0x100; code++ {
			if first[board].has(code) && !easedKeys[code] {
				pressed = append(pressed, key{board, code})
			}
		}
	}
	if len(pressed) == 0 {
		return false
	}
	for past := time.Duration(0); past < holdMost; past += holdLook {
		now := look()
		for _, k := range pressed {
			if !now[k.board].has(k.code) {
				return past >= holdFrom
			}
		}
		sleep(holdLook)
	}
	return false
}

// eviocgkey is EVIOCGKEY(len(keysDown)): read, 'E', 0x18.
const eviocgkey = 2<<30 | len(keysDown{})<<16 | 'E'<<8 | 0x18

func askKeysDown(file *os.File, into *keysDown) error {
	raw, err := file.SyscallConn()
	if err != nil {
		return err
	}
	var failed unix.Errno
	err = raw.Control(func(fd uintptr) {
		_, _, failed = unix.Syscall(unix.SYS_IOCTL, fd, uintptr(eviocgkey), uintptr(unsafe.Pointer(into)))
	})
	if failed != 0 {
		return failed
	}
	return err
}
