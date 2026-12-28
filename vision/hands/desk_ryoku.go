package hands

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"os/exec"
	"slices"
	"strings"
)

// Ryoku answers for whichever compositor it runs, through `ryoku wm`.
type ryokuDesk struct{}

type ryokuState struct {
	FocusedOutput string `json:"focusedOutput"`
	Outputs       []struct {
		Name            string  `json:"name"`
		X               int     `json:"x"`
		Y               int     `json:"y"`
		Width           int     `json:"width"`
		Height          int     `json:"height"`
		Scale           float64 `json:"scale"`
		Focused         bool    `json:"focused"`
		Disabled        bool    `json:"disabled"`
		ActiveWorkspace string  `json:"activeWorkspace"`
	} `json:"outputs"`
	Windows []ryokuWindow `json:"windows"`
}

type ryokuWindow struct {
	ID         string `json:"id"`
	AppID      string `json:"appId"`
	Title      string `json:"title"`
	Workspace  string `json:"workspace"`
	Output     string `json:"output"`
	Pid        int    `json:"pid"`
	FocusOrder int    `json:"focusOrder"`
	Floating   bool   `json:"floating"`
	X          int    `json:"x"`
	Y          int    `json:"y"`
	Width      int    `json:"width"`
	Height     int    `json:"height"`
	Placed     bool   `json:"placed"`
	Column     int    `json:"column"`
	Row        int    `json:"row"`
}

func (s ryokuState) state() State {
	var out State
	active := map[string]string{}
	for _, o := range s.Outputs {
		active[o.Name] = o.ActiveWorkspace
		out.Outputs = append(out.Outputs, Output{Name: o.Name, X: o.X, Y: o.Y, Width: o.Width, Height: o.Height,
			Scale: o.Scale, Focused: o.Focused || o.Name == s.FocusedOutput, Disabled: o.Disabled})
	}
	for _, w := range s.Windows {
		out.Windows = append(out.Windows, Window{ID: w.ID, AppID: w.AppID, Title: w.Title, Workspace: w.Workspace,
			Output: w.Output, Pid: w.Pid, FocusOrder: w.FocusOrder, Floating: w.Floating, X: w.X, Y: w.Y,
			Width: w.Width, Height: w.Height, Placed: w.Placed, Column: w.Column, Row: w.Row,
			// a workspace nobody named as shown counts as shown, so masks err wide
			Visible: active[w.Output] == "" || w.Workspace == "" || w.Workspace == active[w.Output]})
	}
	return out
}

func parseRyoku(body []byte) (State, error) {
	var s ryokuState
	if err := json.Unmarshal(body, &s); err != nil {
		return State{}, fmt.Errorf("ryoku wm state: %w", err)
	}
	return s.state(), nil
}

func (ryokuDesk) Name() string { return "ryoku" }

func (ryokuDesk) State(ctx context.Context) (State, error) {
	body, err := exec.CommandContext(ctx, "ryoku", "wm", "state").Output()
	if err != nil {
		return State{}, fmt.Errorf("ryoku wm state: %w", err)
	}
	state, err := parseRyoku(body)
	if err == nil {
		openScratchpads(ctx, state.Windows)
	}
	return state, err
}

// openScratchpads marks the windows of a Hyprland special workspace: Ryoku names
// only the workspace below it as shown. With no answer they count as shown.
func openScratchpads(ctx context.Context, windows []Window) {
	special := func(w Window) bool { return strings.HasPrefix(w.Workspace, "special:") }
	if !slices.ContainsFunc(windows, special) {
		return
	}
	var monitors []hyprMonitor
	body, err := hyprAsk(ctx, "j/monitors")
	known := err == nil && json.Unmarshal(body, &monitors) == nil
	for i := range windows {
		if special(windows[i]) {
			windows[i].Visible = !known || slices.ContainsFunc(monitors, func(m hyprMonitor) bool { return m.SpecialWorkspace.Name == windows[i].Workspace })
		}
	}
}

func (ryokuDesk) Focus(ctx context.Context, id string) error {
	if out, err := exec.CommandContext(ctx, "ryoku", "wm", "act", "window.focus", id).CombinedOutput(); err != nil {
		return fmt.Errorf("the window did not take the focus: %s", strings.TrimSpace(string(out)+" "+err.Error()))
	}
	return nil
}

func (ryokuDesk) Watch(ctx context.Context, report func(State)) error {
	cmd := exec.CommandContext(ctx, "ryoku", "wm", "watch", "windows")
	pipe, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	defer func() { _ = cmd.Wait() }()
	lines := bufio.NewScanner(pipe)
	lines.Buffer(nil, 4<<20)
	for lines.Scan() {
		var frame struct {
			Kind    string        `json:"kind"`
			Windows []ryokuWindow `json:"windows"`
		}
		if json.Unmarshal(lines.Bytes(), &frame) == nil && frame.Kind == "windows" {
			report(ryokuState{Windows: frame.Windows}.state())
		}
	}
	return lines.Err()
}
