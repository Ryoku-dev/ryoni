package hands

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

// No test may reach the real desktop: its sockets, devices and folders are
// taken out of the environment before anything runs.
func TestMain(m *testing.M) {
	box, err := os.MkdirTemp("", "hands-test-")
	if err != nil {
		panic(err)
	}
	for _, name := range []string{"WAYLAND_DISPLAY", "DISPLAY", "HYPRLAND_INSTANCE_SIGNATURE", "NIRI_SOCKET", "SWAYSOCK", "UMBRIEL_SOCKET", "AT_SPI_BUS_ADDRESS", "XDG_DATA_DIRS"} {
		os.Unsetenv(name)
	}
	os.Setenv("DBUS_SESSION_BUS_ADDRESS", "unix:path="+filepath.Join(box, "no-bus"))
	for _, name := range []string{"HOME", "XDG_RUNTIME_DIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME"} {
		dir := filepath.Join(box, name)
		_ = os.MkdirAll(dir, 0o700)
		os.Setenv(name, dir)
	}
	ownerWatching.Do(func() {})
	ownerInputDir = box
	procDir = box
	userManagerEnv = func() []byte { return nil }
	openDesk = func() desk { return &fakeDesk{} }
	code := m.Run()
	_ = os.RemoveAll(box)
	os.Exit(code)
}

type fakeDesk struct {
	state   State
	focused []string
}

func (*fakeDesk) Name() string                             { return "fake" }
func (f *fakeDesk) State(context.Context) (State, error)   { return f.state, nil }
func (*fakeDesk) Watch(context.Context, func(State)) error { return errNoWatch }
func (f *fakeDesk) Focus(_ context.Context, id string) error {
	f.focused = append(f.focused, id)
	for i := range f.state.Windows {
		if f.state.Windows[i].ID == id {
			f.state.Windows[i].FocusOrder = 0
		} else {
			f.state.Windows[i].FocusOrder++
		}
	}
	return nil
}

// withDesk puts one desktop in front of a test.
func withDesk(t *testing.T, state State) *fakeDesk {
	t.Helper()
	d, old := &fakeDesk{state: state}, openDesk
	openDesk = func() desk { return d }
	t.Cleanup(func() { openDesk = old })
	return d
}

// configured sets up a task as the engine would, and forgets it afterwards.
func configured(t *testing.T, c config) {
	t.Helper()
	if err := configure(c); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		settings.Lock()
		settings.configured, settings.config = false, config{}
		settings.Unlock()
	})
}

func allowedBox(t *testing.T) string {
	t.Helper()
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	t.Setenv("XDG_RUNTIME_DIR", t.TempDir())
	ownerInputAt.Store(0)
	configured(t, config{})
	dir, err := agentRuntime()
	if err != nil {
		t.Fatal(err)
	}
	return dir
}
