package hands

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Hyprland, over its request socket, as `hyprctl` talks to it.
type hyprDesk struct{}

// hyprAsk is swapped by tests.
var hyprAsk = func(ctx context.Context, request string) ([]byte, error) {
	sig, runtime := os.Getenv("HYPRLAND_INSTANCE_SIGNATURE"), os.Getenv("XDG_RUNTIME_DIR")
	path := filepath.Join(runtime, "hypr", sig, ".socket.sock")
	if _, err := os.Stat(path); err != nil {
		path = filepath.Join("/tmp/hypr", sig, ".socket.sock") // before 0.40
	}
	conn, err := (&net.Dialer{Timeout: 500 * time.Millisecond}).DialContext(ctx, "unix", path)
	if err != nil {
		return nil, fmt.Errorf("Hyprland does not answer: %w", err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(time.Second))
	if _, err := io.WriteString(conn, request); err != nil {
		return nil, err
	}
	return io.ReadAll(conn)
}

type hyprMonitor struct {
	ID              int     `json:"id"`
	Name            string  `json:"name"`
	X               int     `json:"x"`
	Y               int     `json:"y"`
	Width           int     `json:"width"`
	Height          int     `json:"height"`
	Scale           float64 `json:"scale"`
	Transform       int     `json:"transform"`
	Focused         bool    `json:"focused"`
	Disabled        bool    `json:"disabled"`
	ActiveWorkspace struct {
		ID int `json:"id"`
	} `json:"activeWorkspace"`
	SpecialWorkspace struct {
		ID   int    `json:"id"`
		Name string `json:"name"`
	} `json:"specialWorkspace"`
}

type hyprClient struct {
	Address   string `json:"address"`
	Class     string `json:"class"`
	Title     string `json:"title"`
	Pid       int    `json:"pid"`
	Monitor   int    `json:"monitor"`
	Floating  bool   `json:"floating"`
	Mapped    *bool  `json:"mapped"`
	Hidden    bool   `json:"hidden"`
	At        []int  `json:"at"`
	Size      []int  `json:"size"`
	Workspace struct {
		ID int `json:"id"`
	} `json:"workspace"`
	FocusHistoryID int `json:"focusHistoryID"`
}

func hyprState(monitors, clients []byte) (State, error) {
	var mons []hyprMonitor
	var list []hyprClient
	if err := json.Unmarshal(monitors, &mons); err != nil {
		return State{}, fmt.Errorf("hyprland monitors: %w", err)
	}
	if err := json.Unmarshal(clients, &list); err != nil {
		return State{}, fmt.Errorf("hyprland clients: %w", err)
	}
	var out State
	names, shown := map[int]string{}, map[int]bool{}
	for _, m := range mons {
		names[m.ID] = m.Name
		shown[m.ActiveWorkspace.ID] = true
		if m.SpecialWorkspace.ID != 0 {
			shown[m.SpecialWorkspace.ID] = true
		}
		// width and height are the mode's: the logical size is turned and scaled
		w, h := m.Width, m.Height
		if m.Transform%2 == 1 {
			w, h = h, w
		}
		if m.Scale > 0 {
			w, h = int(float64(w)/m.Scale+0.5), int(float64(h)/m.Scale+0.5)
		}
		out.Outputs = append(out.Outputs, Output{Name: m.Name, X: m.X, Y: m.Y, Width: w, Height: h, Scale: m.Scale, Focused: m.Focused, Disabled: m.Disabled})
	}
	for _, c := range list {
		if c.Mapped != nil && !*c.Mapped {
			continue
		}
		w := Window{ID: c.Address, AppID: c.Class, Title: c.Title, Pid: c.Pid, Workspace: strconv.Itoa(c.Workspace.ID),
			Output: names[c.Monitor], FocusOrder: c.FocusHistoryID, Floating: c.Floating,
			Visible: shown[c.Workspace.ID] && !c.Hidden}
		if len(c.At) == 2 && len(c.Size) == 2 {
			w.X, w.Y, w.Width, w.Height, w.Placed = c.At[0], c.At[1], c.Size[0], c.Size[1], true
		}
		out.Windows = append(out.Windows, w)
	}
	return out, nil
}

func (hyprDesk) Name() string { return "hyprland" }

func (hyprDesk) State(ctx context.Context) (State, error) {
	monitors, err := hyprAsk(ctx, "j/monitors")
	if err != nil {
		return State{}, err
	}
	clients, err := hyprAsk(ctx, "j/clients")
	if err != nil {
		return State{}, err
	}
	return hyprState(monitors, clients)
}

var hyprAddress = regexp.MustCompile(`^0x[0-9a-fA-F]+$`)

// Focus tries the plain dispatcher, then the Lua one: a Hyprland with a Lua
// config refuses the first.
func (hyprDesk) Focus(ctx context.Context, id string) error {
	if !hyprAddress.MatchString(id) {
		return fmt.Errorf("no window with ID %q", id)
	}
	var said []string
	for _, request := range []string{"dispatch focuswindow address:" + id, `dispatch hl.dsp.focus({ window = "address:` + id + `" })`} {
		out, err := hyprAsk(ctx, request)
		if err != nil {
			return err
		}
		if reply := strings.TrimSpace(string(out)); reply == "ok" {
			return nil
		} else {
			said = append(said, reply)
		}
	}
	return errors.New("the window did not take the focus: " + strings.Join(said, "; "))
}

func (d hyprDesk) Watch(ctx context.Context, report func(State)) error {
	return pollWatch(ctx, d, report)
}
