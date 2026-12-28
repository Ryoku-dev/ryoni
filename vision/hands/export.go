package hands

// X11Outputs is the screens of an X session, named as the hands name them.
func X11Outputs() ([]Output, error) {
	x, err := openX()
	if err != nil {
		return nil, err
	}
	defer x.Close()
	return x.outputs(), nil
}

// AdoptSession takes the desktop's address from the user manager when this
// process was started before there was one.
func AdoptSession() { adoptSessionEnv() }

// Apps is every installed app a person would start.
func Apps() []desktopApp { return installedApps() }

// Access asks every app to publish its controls.
func Access() error { return enableAccessibility() }
