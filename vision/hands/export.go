package hands

import (
	"context"
	"time"
)

// X11Outputs is the screens of an X session, named as the hands name them.
func X11Outputs() ([]Output, error) {
	x, err := openX()
	if err != nil {
		return nil, err
	}
	defer x.Close()
	return x.outputs(), nil
}

// FocusedOutput names the screen the owner works on, or nothing where the desktop does not say.
func FocusedOutput() string {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	state, err := openDesk().State(ctx)
	if err != nil {
		return ""
	}
	for _, o := range state.Outputs {
		if o.Focused && !o.Disabled {
			return o.Name
		}
	}
	return ""
}

// AdoptSession takes the desktop's address from the user manager when this
// process was started before there was one.
func AdoptSession() { adoptSessionEnv() }

// Apps is every installed app a person would start.
func Apps() []desktopApp { return installedApps() }

// Access asks every app to publish its controls.
func Access() error { return enableAccessibility() }
