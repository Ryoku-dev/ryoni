package hands

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// The gate every pixel and input action passes. Nothing works until the engine
// has configured a task, and the owner's stop holds every input until they
// resume it.

var (
	errComputerOff = errors.New("computer use is off.")
	errStopped     = errors.New("the owner stopped computer use with Super+Ctrl+Escape. Wait for them to resume it; never resume it yourself")
	errNeedsMouse  = errors.New("This needs the mouse and keyboard, and Oni is working in the background.")
	errPrivate     = errors.New("that is outside the app the owner chose. Oni only sees and uses that one now")
	errManager     = errors.New("a password manager is there, and only the owner uses those")
	errPointsOnly  = errors.New("Oni only points and draws in this mode: the owner does the clicking")
)

// reasons are what the loop reads from a failed tool.
var reasons = []struct {
	err    error
	reason string
}{
	{errOwnerBusy, "busy"}, {errStopped, "stopped"}, {errSecure, "held"}, {errWaitsForSecret, "held"},
	{errNeedsMouse, "needs-mouse"}, {errPrivate, "private"}, {errManager, "private"}, {errComputerOff, "off"}, {errPointsOnly, "off"},
}

func reasonOf(err error) string {
	for _, r := range reasons {
		if errors.Is(err, r.err) {
			return r.reason
		}
	}
	return ""
}

type config struct {
	Mode      string `json:"mode"`
	Private   string `json:"private"`
	Managers  bool   `json:"managers"`
	SeeOni    bool   `json:"seeOni"`
	SeeDraw   bool   `json:"seeDrawings"`
	Tolerance string `json:"tolerance"`
	Speed     string `json:"speed"`
}

var settings struct {
	sync.RWMutex
	configured bool
	config
}

func current() config {
	settings.RLock()
	defer settings.RUnlock()
	return settings.config
}

func configure(c config) error {
	for _, field := range []struct {
		name  string
		value *string
		all   []string
	}{
		{"mode", &c.Mode, []string{"drive", "background", "guide", "dry"}},
		{"tolerance", &c.Tolerance, []string{"standard", "sensitive", "assistive"}},
		{"speed", &c.Speed, []string{"normal", "careful", "fast"}},
	} {
		if *field.value == "" {
			*field.value = field.all[0]
		}
		if !slices.Contains(field.all, *field.value) {
			return errors.New(field.name + " is one of " + strings.Join(field.all, ", "))
		}
	}
	settings.Lock()
	settings.configured, settings.config = true, c
	settings.Unlock()
	return nil
}

// viewing is set while a tool runs that only changes what is in view. Whoever
// shows the owner how may scroll there and bring a window forward.
var viewing atomic.Bool

func background() bool { return current().Mode == "background" }

// computerUseEnabled is off until configured, and stays off on a machine whose
// Ryoku settings turned computer use off.
func computerUseEnabled() bool {
	settings.RLock()
	on := settings.configured
	settings.RUnlock()
	return on && agentSetting("computer_use") != "false"
}

// pace is how long a look waits for the screen to hold still and how long the
// pointer takes to get somewhere.
func stillMax() time.Duration {
	switch current().Speed {
	case "careful":
		return 1500 * time.Millisecond
	case "fast":
		return 350 * time.Millisecond
	}
	return 900 * time.Millisecond
}

func glideTime() time.Duration {
	switch current().Speed {
	case "careful":
		return 400 * time.Millisecond
	case "fast":
		return 90 * time.Millisecond
	}
	return 200 * time.Millisecond
}

// agentRuntime is Ryoku's folder on every desktop, so its stop key, voice and
// password cards hold Oni Vision too.
func agentRuntime() (string, error) {
	runtime := os.Getenv("XDG_RUNTIME_DIR")
	if runtime == "" {
		return "", errors.New("XDG_RUNTIME_DIR is not set")
	}
	dir := filepath.Join(runtime, "ryoku-agent")
	return dir, os.MkdirAll(dir, 0o700)
}

func agentSetting(name string) string {
	home := os.Getenv("XDG_CONFIG_HOME")
	if home == "" {
		user, _ := os.UserHomeDir()
		home = filepath.Join(user, ".config")
	}
	body, err := os.ReadFile(filepath.Join(home, "ryoku", "agent.conf"))
	if err != nil {
		return ""
	}
	for _, line := range strings.Split(string(body), "\n") {
		key, value, ok := strings.Cut(line, "=")
		if ok && strings.TrimSpace(key) == name {
			return strings.TrimSpace(value)
		}
	}
	return ""
}

func stopPath() string {
	dir, err := agentRuntime()
	if err != nil {
		return ""
	}
	return filepath.Join(dir, "stopped")
}

// ownerStop takes the mouse and keyboard back; the task hears of it at its next action.
func ownerStop() error {
	path := stopPath()
	if path == "" {
		return errors.New("XDG_RUNTIME_DIR is not set")
	}
	return os.WriteFile(path, []byte(time.Now().Format(time.RFC3339)+"\n"), 0o600)
}

// readTask is what Ryoni says its task is doing.
func readTask() (task struct{ State, Question string }) {
	if dir, err := agentRuntime(); err == nil {
		if body, err := os.ReadFile(filepath.Join(dir, "task.json")); err == nil {
			_ = json.Unmarshal(body, &task)
		}
	}
	return task
}

func allowComputer(input bool) error {
	if !input {
		if !computerUseEnabled() {
			return errComputerOff
		}
		return nil
	}
	if err := inputBlocked(); err != nil {
		return err
	}
	markDriving()
	return nil
}

// inputBlocked says why input must wait, without announcing anything.
func inputBlocked() error {
	if !computerUseEnabled() {
		return errComputerOff
	}
	if err := inputStopped(); err != nil {
		return err
	}
	if mode := current().Mode; mode == "guide" && !viewing.Load() || mode == "dry" {
		return errPointsOnly
	}
	// an app's own controls leave the owner's mouse alone
	if ownerBusy() && !background() {
		return errOwnerBusy
	}
	return nil
}

// inputStopped holds for whatever reaches an app, by way of its keys or not.
func inputStopped() error {
	if path := stopPath(); path != "" {
		if _, err := os.Stat(path); err == nil {
			return errStopped
		}
	}
	if secureOpen() {
		return errSecure
	}
	return nil
}

// allowMouse gates what moves the owner's pointer or presses their keys.
func allowMouse() error {
	if err := allowComputer(true); err != nil {
		return err
	}
	if background() {
		return errNeedsMouse
	}
	return nil
}

// allowKeys also wants the chosen app in front in private mode, and never a password manager.
func allowKeys(ctx context.Context) error {
	if err := allowMouse(); err != nil {
		return err
	}
	c := current()
	if c.Private == "" && !c.Managers {
		return nil
	}
	state, err := openDesk().State(ctx)
	if err != nil {
		return err
	}
	at := slices.IndexFunc(state.Windows, func(w Window) bool { return w.FocusOrder == 0 })
	switch {
	case c.Private != "" && (at < 0 || !sameApp(state.Windows[at].AppID, c.Private)):
		return errPrivate
	case c.Managers && at >= 0 && isManager(state.Windows[at].AppID):
		return errManager
	}
	return nil
}

// markDriving lets Esc twice know an agent acted moments ago.
func markDriving() {
	dir, err := agentRuntime()
	if err != nil {
		return
	}
	mark := filepath.Join(dir, "driving")
	now := time.Now()
	if os.Chtimes(mark, now, now) != nil {
		_ = os.WriteFile(mark, nil, 0o600)
	}
}
