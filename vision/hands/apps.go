package hands

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"
)

// The installed apps, from their .desktop files.

type desktopApp struct {
	ID   string `json:"id"`
	Name string `json:"name"`

	exec, path, wmClass string
	terminal, shell     bool // needs a terminal, is one
}

func appDirs() []string {
	home := os.Getenv("XDG_DATA_HOME")
	if home == "" {
		user, _ := os.UserHomeDir()
		home = filepath.Join(user, ".local", "share")
	}
	dirs := []string{filepath.Join(home, "applications"), filepath.Join(home, "flatpak", "exports", "share", "applications")}
	roots := os.Getenv("XDG_DATA_DIRS")
	if roots == "" {
		roots = "/usr/local/share:/usr/share:/var/lib/flatpak/exports/share"
	}
	for _, root := range filepath.SplitList(roots) {
		if filepath.IsAbs(root) {
			dirs = append(dirs, filepath.Join(root, "applications"))
		}
	}
	return dirs
}

// parseEntry reads the main group of a .desktop file; ok says it is an app to list.
func parseEntry(body []byte) (desktopApp, bool) {
	app, values, group := desktopApp{}, map[string]string{}, ""
	lines := bufio.NewScanner(bytes.NewReader(body))
	for lines.Scan() {
		line := strings.TrimSpace(lines.Text())
		if strings.HasPrefix(line, "[") {
			group = line
			continue
		}
		key, value, ok := strings.Cut(line, "=")
		if ok && group == "[Desktop Entry]" {
			values[strings.TrimSpace(key)] = strings.TrimSpace(value)
		}
	}
	app.Name, app.exec, app.wmClass, app.path = cleanLabel(values["Name"]), values["Exec"], values["StartupWMClass"], values["Path"]
	app.terminal, app.shell = values["Terminal"] == "true", strings.Contains(values["Categories"], "TerminalEmulator")
	return app, app.Name != "" && app.exec != "" && values["Hidden"] != "true" && values["NoDisplay"] != "true" &&
		(values["Type"] == "" || values["Type"] == "Application")
}

var appCache struct {
	sync.Mutex
	at   time.Time
	apps []desktopApp
}

// installedApps scans at most once a minute. The first folder that names an
// id wins, also when it hides it.
func installedApps() []desktopApp {
	appCache.Lock()
	defer appCache.Unlock()
	if appCache.apps != nil && time.Since(appCache.at) < time.Minute {
		return appCache.apps
	}
	seen, apps := map[string]bool{}, []desktopApp{}
	for _, dir := range appDirs() {
		_ = filepath.WalkDir(dir, func(path string, entry fs.DirEntry, err error) error {
			if err != nil || entry.IsDir() || !strings.HasSuffix(entry.Name(), ".desktop") {
				return nil
			}
			rel, _ := filepath.Rel(dir, path)
			id := strings.ReplaceAll(filepath.ToSlash(rel), "/", "-")
			if seen[id] {
				return nil
			}
			seen[id] = true
			body, err := os.ReadFile(path)
			if app, ok := parseEntry(body); err == nil && ok {
				app.ID = id
				apps = append(apps, app)
			}
			return nil
		})
	}
	slices.SortFunc(apps, func(a, b desktopApp) int { return strings.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name)) })
	appCache.at, appCache.apps = time.Now(), apps
	return apps
}

// execArgs splits an Exec line by the desktop entry rules and drops its field
// codes: there are no files to hand over.
func execArgs(line string) ([]string, error) {
	var args []string
	var word strings.Builder
	quoted, started := false, false
	end := func() {
		if started {
			args = append(args, word.String())
		}
		word.Reset()
		started = false
	}
	runes := []rune(line)
	for i := 0; i < len(runes); i++ {
		switch r := runes[i]; {
		case r == '"':
			quoted, started = !quoted, true
		case r == '\\' && i+1 < len(runes):
			i++
			word.WriteRune(runes[i])
			started = true
		case r == '%' && i+1 < len(runes):
			i++
			if runes[i] == '%' {
				word.WriteRune('%')
				started = true
			}
		case !quoted && (r == ' ' || r == '\t'):
			end()
		default:
			word.WriteRune(r)
			started = true
		}
	}
	end()
	if quoted || len(args) == 0 {
		return nil, errors.New("this app's launcher cannot be read")
	}
	return args, nil
}

// startDetached runs a program in a session of its own, so it outlives the
// hands; tests swap it.
var startDetached = func(dir string, args []string) error {
	cmd := exec.Command(args[0], args[1:]...)
	cmd.Dir = dir
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		return err
	}
	go func() { _ = cmd.Wait() }()
	return nil
}

func launchApp(ctx context.Context, id string) (string, error) {
	if err := allowComputer(true); err != nil {
		return "", err
	}
	apps := installedApps()
	i := slices.IndexFunc(apps, func(a desktopApp) bool { return sameApp(a.ID, id) })
	if i < 0 {
		return "", fmt.Errorf("no installed app has the ID %q. Ask apps for them", id)
	}
	app := apps[i]
	if private := current().Private; private != "" && !sameApp(app.ID, private) && !(app.wmClass != "" && sameApp(app.wmClass, private)) {
		return "", errPrivate
	}
	if up := openWindow(ctx, app); up != "" {
		if err := allowMouse(); err != nil {
			// opening a second copy of their work is not what "open" meant, and raising the
			// window it is in now is the owner's move: this one can be read where it stands
			return app.Name + " was open already, in window " + up, nil
		}
		if err := bringForward(ctx, openDesk(), up); err != nil {
			return "", err
		}
		return app.Name + " was open already and is in front now", nil
	}
	args, err := execArgs(app.exec)
	if err != nil {
		return "", err
	}
	if app.terminal {
		args = append([]string{"xdg-terminal-exec"}, args...)
	}
	if err := startDetached(app.path, args); err != nil {
		return "", fmt.Errorf("%s did not start: %w", app.Name, err)
	}
	return "opened " + app.Name, nil
}

// openWindow is the window of an app used last, for "open Firefox" means that
// one. The work in a terminal is the owner's, so those always start anew.
func openWindow(ctx context.Context, app desktopApp) string {
	if app.terminal || app.shell {
		return ""
	}
	state, err := openDesk().State(ctx)
	if err != nil {
		return ""
	}
	slices.SortStableFunc(state.Windows, func(a, b Window) int { return a.FocusOrder - b.FocusOrder })
	for _, w := range state.Windows {
		if sameApp(w.AppID, app.ID) || app.wmClass != "" && sameApp(w.AppID, app.wmClass) {
			return w.ID
		}
	}
	return ""
}
