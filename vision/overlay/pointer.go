package overlay

import (
	"encoding/json"
	"net"
	"os"
	"path/filepath"
	"time"
)

// Wayland tells no program where the owner's pointer is. Hyprland answers when
// asked, X11 always does; elsewhere the oni does not follow it.
func (o *overlay) follower() func() (pt, bool) {
	if x, ok := o.stage.(interface{ ownerPointer() (pt, bool) }); ok {
		return x.ownerPointer
	}
	sign := os.Getenv("HYPRLAND_INSTANCE_SIGNATURE")
	if sign == "" {
		return nil
	}
	path := filepath.Join(os.Getenv("XDG_RUNTIME_DIR"), "hypr", sign, ".socket.sock")
	ask := func() (pt, bool) {
		c, err := net.DialTimeout("unix", path, 20*time.Millisecond)
		if err != nil {
			return pt{}, false
		}
		defer c.Close()
		_ = c.SetDeadline(time.Now().Add(20 * time.Millisecond))
		if _, err := c.Write([]byte("j/cursorpos")); err != nil {
			return pt{}, false
		}
		var at struct{ X, Y float64 }
		if json.NewDecoder(c).Decode(&at) != nil {
			return pt{}, false
		}
		return pt{at.X, at.Y}, true
	}
	if _, ok := ask(); !ok {
		return nil
	}
	return ask
}
