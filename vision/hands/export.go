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
