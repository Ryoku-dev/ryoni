package hands

import (
	"bufio"
	"encoding/json"
	"net"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// The overlay draws the oni, its pointer and drawings. The hands tell it over
// its socket and never depend on it: with nobody listening nothing happens, and
// no action waits more than overlayBudget.

const (
	overlayBudget = 400 * time.Millisecond
	overlayAck    = 300 * time.Millisecond
)

type overlayLink struct {
	sync.Mutex
	conn net.Conn
	path string
	acks chan int
	id   int
}

var overlay overlayLink

func overlayPath() string {
	runtime := os.Getenv("XDG_RUNTIME_DIR")
	if runtime == "" {
		return ""
	}
	return filepath.Join(runtime, "ryoni", "vision.sock")
}

// write sends one line on the kept connection, dialling again once when it broke.
func (o *overlayLink) write(line map[string]any, deadline time.Time) bool {
	body, err := json.Marshal(line)
	path := overlayPath()
	if err != nil || path == "" {
		return false
	}
	body = append(body, '\n')
	for range 2 {
		if o.conn != nil && o.path == path {
			_ = o.conn.SetWriteDeadline(deadline)
			if _, err := o.conn.Write(body); err == nil {
				return true
			}
		}
		if o.conn != nil {
			_ = o.conn.Close()
			o.conn = nil
		}
		conn, err := net.DialTimeout("unix", path, 100*time.Millisecond)
		if err != nil {
			return false
		}
		acks := make(chan int, 16)
		o.conn, o.path, o.acks = conn, path, acks
		go func() {
			defer close(acks)
			lines := bufio.NewScanner(conn)
			for lines.Scan() {
				var reply struct {
					Ack *int `json:"ack"`
				}
				if json.Unmarshal(lines.Bytes(), &reply) == nil && reply.Ack != nil {
					select {
					case acks <- *reply.Ack:
					default:
					}
				}
			}
		}()
	}
	return false
}

func (o *overlayLink) send(line map[string]any) {
	o.Lock()
	defer o.Unlock()
	o.write(line, time.Now().Add(overlayBudget))
}

// sendWait sends a line with an id and waits for the overlay to say it is so.
func (o *overlayLink) sendWait(line map[string]any) {
	o.Lock()
	defer o.Unlock()
	end := time.Now().Add(overlayBudget)
	o.id++
	line["id"] = o.id
	if !o.write(line, end) {
		return
	}
	wait := time.After(min(overlayAck, time.Until(end)))
	for {
		select {
		case id, open := <-o.acks:
			if !open {
				_ = o.conn.Close()
				o.conn = nil
				return
			}
			if id == o.id {
				return
			}
		case <-wait:
			return
		}
	}
}
