package hands

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"slices"
	"strconv"
	"time"
)

// sway and others that speak i3's socket protocol.
type swayDesk struct{}

const (
	i3Magic   = "i3-ipc"
	i3Command = 0
	i3Outputs = 3
	i3Tree    = 4
)

// swayAsk is swapped by tests.
var swayAsk = func(ctx context.Context, kind uint32, payload string) ([]byte, error) {
	conn, err := (&net.Dialer{Timeout: 500 * time.Millisecond}).DialContext(ctx, "unix", os.Getenv("SWAYSOCK"))
	if err != nil {
		return nil, fmt.Errorf("sway does not answer: %w", err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(time.Second))
	message := binary.NativeEndian.AppendUint32([]byte(i3Magic), uint32(len(payload)))
	message = binary.NativeEndian.AppendUint32(message, kind)
	if _, err := conn.Write(append(message, payload...)); err != nil {
		return nil, err
	}
	header := make([]byte, len(i3Magic)+8)
	if _, err := io.ReadFull(conn, header); err != nil {
		return nil, err
	}
	size := binary.NativeEndian.Uint32(header[len(i3Magic):])
	if size > 16<<20 {
		return nil, errors.New("sway: reply too long")
	}
	body := make([]byte, size)
	_, err = io.ReadFull(conn, body)
	return body, err
}

type swayRect struct {
	X      int `json:"x"`
	Y      int `json:"y"`
	Width  int `json:"width"`
	Height int `json:"height"`
}

type swayNode struct {
	ID               int64    `json:"id"`
	Type             string   `json:"type"`
	Name             string   `json:"name"`
	AppID            string   `json:"app_id"`
	Pid              int      `json:"pid"`
	Focused          bool     `json:"focused"`
	Visible          *bool    `json:"visible"`
	Rect             swayRect `json:"rect"`
	WindowRect       swayRect `json:"window_rect"`
	WindowProperties struct {
		Class string `json:"class"`
	} `json:"window_properties"`
	Focus         []int64    `json:"focus"`
	Nodes         []swayNode `json:"nodes"`
	FloatingNodes []swayNode `json:"floating_nodes"`
}

func swayState(outputs, tree []byte) (State, error) {
	var outs []struct {
		Name    string   `json:"name"`
		Rect    swayRect `json:"rect"`
		Scale   float64  `json:"scale"`
		Focused bool     `json:"focused"`
		Active  *bool    `json:"active"`
	}
	var root swayNode
	if err := json.Unmarshal(outputs, &outs); err != nil {
		return State{}, fmt.Errorf("sway outputs: %w", err)
	}
	if err := json.Unmarshal(tree, &root); err != nil {
		return State{}, fmt.Errorf("sway tree: %w", err)
	}
	var out State
	for _, o := range outs {
		out.Outputs = append(out.Outputs, Output{Name: o.Name, X: o.Rect.X, Y: o.Rect.Y, Width: o.Rect.Width, Height: o.Rect.Height,
			Scale: o.Scale, Focused: o.Focused, Disabled: o.Active != nil && !*o.Active})
	}
	// walking each node's children in its focus list's order gives the history
	var walk func(n swayNode, output, workspace string, floating bool)
	walk = func(n swayNode, output, workspace string, floating bool) {
		switch n.Type {
		case "output":
			output = n.Name
		case "workspace":
			workspace = n.Name
		case "floating_con":
			floating = true
		}
		if n.Pid > 0 && len(n.Nodes) == 0 && (n.Type == "con" || n.Type == "floating_con") {
			app := n.AppID
			if app == "" {
				app = n.WindowProperties.Class
			}
			w := Window{ID: strconv.FormatInt(n.ID, 10), AppID: app, Title: n.Name, Pid: n.Pid, Workspace: workspace, Output: output,
				Floating: floating, X: n.Rect.X + n.WindowRect.X, Y: n.Rect.Y + n.WindowRect.Y,
				Width: n.WindowRect.Width, Height: n.WindowRect.Height, Placed: true, Visible: n.Visible == nil || *n.Visible}
			if w.Width <= 0 || w.Height <= 0 {
				w.X, w.Y, w.Width, w.Height = n.Rect.X, n.Rect.Y, n.Rect.Width, n.Rect.Height
			}
			w.FocusOrder = len(out.Windows) + 1
			if n.Focused {
				w.FocusOrder = 0
			}
			out.Windows = append(out.Windows, w)
			return
		}
		kids := slices.Concat(n.Nodes, n.FloatingNodes)
		rank := func(id int64) int {
			if i := slices.Index(n.Focus, id); i >= 0 {
				return i
			}
			return len(n.Focus)
		}
		slices.SortStableFunc(kids, func(a, b swayNode) int { return rank(a.ID) - rank(b.ID) })
		for _, kid := range kids {
			walk(kid, output, workspace, floating)
		}
	}
	walk(root, "", "", false)
	return out, nil
}

func (swayDesk) Name() string { return "sway" }

func (swayDesk) State(ctx context.Context) (State, error) {
	outputs, err := swayAsk(ctx, i3Outputs, "")
	if err != nil {
		return State{}, err
	}
	tree, err := swayAsk(ctx, i3Tree, "")
	if err != nil {
		return State{}, err
	}
	return swayState(outputs, tree)
}

func (swayDesk) Focus(ctx context.Context, id string) error {
	if _, err := strconv.ParseInt(id, 10, 64); err != nil {
		return fmt.Errorf("no window with ID %q", id)
	}
	body, err := swayAsk(ctx, i3Command, "[con_id="+id+"] focus")
	if err != nil {
		return err
	}
	var replies []struct {
		Success bool   `json:"success"`
		Error   string `json:"error"`
	}
	if err := json.Unmarshal(body, &replies); err != nil {
		return err
	}
	for _, r := range replies {
		if !r.Success {
			return errors.New("the window did not take the focus: " + r.Error)
		}
	}
	return nil
}

func (d swayDesk) Watch(ctx context.Context, report func(State)) error {
	return pollWatch(ctx, d, report)
}
