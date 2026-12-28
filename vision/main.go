// oni-vision is the part of Oni Vision that touches the desktop. docs/ONI-VISION.md
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"time"

	"ryoni-vision/hands"
	"ryoni-vision/overlay"
)

func main() {
	args := append(os.Args[1:], "")
	switch args[0] {
	case "hands":
		os.Exit(hands.Main(os.Args[2:]))
	case "overlay":
		hands.AdoptSession()
		os.Exit(overlay.Main())
	case "access":
		// an app only publishes its buttons when this was on before it started
		if err := hands.Access(); err != nil {
			fmt.Fprintln(os.Stderr, "oni-vision access:", err)
			os.Exit(1)
		}
	case "apps":
		_ = json.NewEncoder(os.Stdout).Encode(hands.Apps())
	case "held":
		// the talk key: 0 once it is let go after being held, 1 for a tap
		if !hands.Held() {
			os.Exit(1)
		}
	case "check":
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		hands.AdoptSession()
		parts := append(hands.Check(ctx), overlay.Check()...)
		desktop, backend := hands.Desktop()
		_ = json.NewEncoder(os.Stdout).Encode(map[string]any{"desktop": desktop, "backend": backend, "parts": parts})
	default:
		fmt.Fprintln(os.Stderr, "usage: oni-vision hands | overlay | check | apps | access | held")
		os.Exit(2)
	}
}
