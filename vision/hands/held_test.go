package hands

import (
	"os"
	"testing"
	"time"
)

func TestATalkKeyIsHeldOrTapped(t *testing.T) {
	const space, super, stuck = 57, 125, 30
	down := func(codes ...int) (k keysDown) {
		for _, c := range codes {
			k[c/8] |= 1 << (c % 8)
		}
		return
	}
	for _, c := range []struct {
		name string
		at   func(past time.Duration) keysDown
		want bool
	}{
		{"nothing can be read or it is up already", func(time.Duration) keysDown { return down() }, false},
		{"only Super is still down", func(time.Duration) keysDown { return down(super) }, false},
		{"a tap", func(d time.Duration) keysDown {
			if d < 150*time.Millisecond {
				return down(super, space)
			}
			return down(super)
		}, false},
		{"held, Super let go first", func(d time.Duration) keysDown {
			if d < 200*time.Millisecond {
				return down(super, space)
			}
			if d < 3*time.Second {
				return down(space)
			}
			return down()
		}, true},
		{"held beside a key that is stuck", func(d time.Duration) keysDown {
			if d < time.Second {
				return down(space, stuck)
			}
			return down(stuck)
		}, true},
		{"stuck for good", func(time.Duration) keysDown { return down(stuck) }, false},
	} {
		past := time.Duration(0)
		got := held(func() []keysDown { return []keysDown{{}, c.at(past)} }, func(d time.Duration) { past += d })
		if got != c.want {
			t.Errorf("%s: held = %v", c.name, got)
		}
		if past > holdMost {
			t.Errorf("%s: waited %v", c.name, past)
		}
	}
	if held(func() []keysDown { return nil }, func(time.Duration) { t.Error("waited with no keyboard") }) {
		t.Error("held with no keyboard")
	}
}

func TestTheKernelSaysWhichKeysAreDown(t *testing.T) {
	if eviocgkey != 0x80604518 {
		t.Fatalf("EVIOCGKEY(96) is %#x", eviocgkey)
	}
	for device := range ownerDevices() {
		file, err := os.Open(device)
		if err != nil {
			continue
		}
		defer file.Close()
		var keys keysDown
		if err := askKeysDown(file, &keys); err != nil {
			t.Error(device, err)
		}
	}
}
