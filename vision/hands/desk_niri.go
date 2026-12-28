package hands

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net"
	"os"
	"slices"
	"strconv"
	"time"
)

// niri, over its own socket: one JSON request a line, one reply a line.
type niriDesk struct{}

// niriAsk is swapped by tests.
var niriAsk = func(ctx context.Context, request any) (json.RawMessage, error) {
	conn, err := (&net.Dialer{Timeout: 500 * time.Millisecond}).DialContext(ctx, "unix", os.Getenv("NIRI_SOCKET"))
	if err != nil {
		return nil, fmt.Errorf("niri does not answer: %w", err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(time.Second))
	if err := json.NewEncoder(conn).Encode(request); err != nil {
		return nil, err
	}
	line, err := bufio.NewReader(conn).ReadBytes('\n')
	if err != nil {
		return nil, err
	}
	var reply struct {
		Ok  json.RawMessage `json:"Ok"`
		Err string          `json:"Err"`
	}
	if err := json.Unmarshal(line, &reply); err != nil {
		return nil, err
	}
	if reply.Err != "" {
		return nil, errors.New("niri: " + reply.Err)
	}
	return reply.Ok, nil
}

func niriRead[T any](ctx context.Context, name string) (T, error) {
	var out map[string]T
	var zero T
	raw, err := niriAsk(ctx, name)
	if err != nil {
		return zero, err
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return zero, fmt.Errorf("niri %s: %w", name, err)
	}
	return out[name], nil
}

type niriOutput struct {
	Name    string `json:"name"`
	Logical *struct {
		X      int     `json:"x"`
		Y      int     `json:"y"`
		Width  int     `json:"width"`
		Height int     `json:"height"`
		Scale  float64 `json:"scale"`
	} `json:"logical"`
}

type niriWorkspace struct {
	ID       uint64 `json:"id"`
	Output   string `json:"output"`
	IsActive bool   `json:"is_active"`
	// the one the keyboard is on
	IsFocused bool `json:"is_focused"`
}

type niriWindow struct {
	ID             uint64 `json:"id"`
	Title          string `json:"title"`
	AppID          string `json:"app_id"`
	Pid            int    `json:"pid"`
	WorkspaceID    uint64 `json:"workspace_id"`
	IsFocused      bool   `json:"is_focused"`
	IsFloating     bool   `json:"is_floating"`
	FocusTimestamp *struct {
		Secs  int64 `json:"secs"`
		Nanos int64 `json:"nanos"`
	} `json:"focus_timestamp"`
	Layout struct {
		WindowSize             [2]int      `json:"window_size"`
		TilePosInWorkspaceView *[2]float64 `json:"tile_pos_in_workspace_view"`
		WindowOffsetInTile     [2]float64  `json:"window_offset_in_tile"`
		PosInScrollingLayout   *[2]int     `json:"pos_in_scrolling_layout"`
	} `json:"layout"`
}

func (w niriWindow) focusedAt() int64 {
	if w.FocusTimestamp == nil {
		return 0
	}
	return w.FocusTimestamp.Secs*1e9 + w.FocusTimestamp.Nanos
}

func niriState(outputs map[string]niriOutput, workspaces []niriWorkspace, windows []niriWindow) State {
	var out State
	byName, byID := map[string]Output{}, map[uint64]niriWorkspace{}
	focused := ""
	for _, ws := range workspaces {
		byID[ws.ID] = ws
		if ws.IsFocused {
			focused = ws.Output
		}
	}
	for name, o := range outputs {
		output := Output{Name: name, Disabled: o.Logical == nil, Focused: name == focused}
		if l := o.Logical; l != nil {
			output.X, output.Y, output.Width, output.Height, output.Scale = l.X, l.Y, l.Width, l.Height, l.Scale
		}
		byName[name] = output
		out.Outputs = append(out.Outputs, output)
	}
	slices.SortFunc(out.Outputs, func(a, b Output) int { return a.X - b.X })
	// niri flags the focused window; the rest go by when they last had it
	slices.SortStableFunc(windows, func(a, b niriWindow) int {
		switch {
		case a.IsFocused != b.IsFocused:
			if a.IsFocused {
				return -1
			}
			return 1
		case a.focusedAt() > b.focusedAt():
			return -1
		case a.focusedAt() < b.focusedAt():
			return 1
		}
		return 0
	})
	for i, w := range windows {
		ws := byID[w.WorkspaceID]
		window := Window{ID: strconv.FormatUint(w.ID, 10), AppID: w.AppID, Title: w.Title, Pid: w.Pid,
			Workspace: strconv.FormatUint(w.WorkspaceID, 10), Output: ws.Output, FocusOrder: i, Floating: w.IsFloating,
			Width: w.Layout.WindowSize[0], Height: w.Layout.WindowSize[1], Visible: ws.IsActive}
		if at := w.Layout.TilePosInWorkspaceView; at != nil {
			origin := byName[ws.Output]
			window.X = origin.X + int(math.Round(at[0]+w.Layout.WindowOffsetInTile[0]))
			window.Y = origin.Y + int(math.Round(at[1]+w.Layout.WindowOffsetInTile[1]))
			window.Placed = true
		}
		if at := w.Layout.PosInScrollingLayout; at != nil {
			window.Column, window.Row = at[0], at[1]
		}
		out.Windows = append(out.Windows, window)
	}
	return out
}

func (niriDesk) Name() string { return "niri" }

func (niriDesk) State(ctx context.Context) (State, error) {
	outputs, err := niriRead[map[string]niriOutput](ctx, "Outputs")
	if err != nil {
		return State{}, err
	}
	workspaces, err := niriRead[[]niriWorkspace](ctx, "Workspaces")
	if err != nil {
		return State{}, err
	}
	windows, err := niriRead[[]niriWindow](ctx, "Windows")
	if err != nil {
		return State{}, err
	}
	return niriState(outputs, workspaces, windows), nil
}

func (niriDesk) Focus(ctx context.Context, id string) error {
	n, err := strconv.ParseUint(id, 10, 64)
	if err != nil {
		return fmt.Errorf("no window with ID %q", id)
	}
	_, err = niriAsk(ctx, map[string]any{"Action": map[string]any{"FocusWindow": map[string]any{"id": n}}})
	return err
}

func (d niriDesk) Watch(ctx context.Context, report func(State)) error {
	return pollWatch(ctx, d, report)
}
