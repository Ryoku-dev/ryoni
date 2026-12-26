package hands

import (
	"context"
	"testing"
	"time"
)

func TestTypingStopsWhenAnotherWindowComesToTheFront(t *testing.T) {
	windows := func(ids ...string) State {
		frame := State{}
		for i, id := range ids {
			frame.Windows = append(frame.Windows, Window{ID: id, FocusOrder: i})
		}
		return frame
	}
	for name, test := range map[string]struct {
		frames []State
		stops  bool
	}{
		"a dialog opens":            {[]State{windows("editor"), windows("dialog", "editor")}, true},
		"one opens behind":          {[]State{windows("editor"), windows("editor", "mail")}, false},
		"the desktop has no window": {[]State{windows("editor"), windows()}, false},
		"it opens from nothing":     {[]State{windows(), windows("dialog")}, true},
		"no answer":                 {nil, false},
	} {
		ctx, cancel := context.WithCancelCause(context.Background())
		done := make(chan struct{})
		stopWhenFrontChanges(ctx, cancel, func(_ context.Context, on func(State)) error {
			defer close(done)
			for _, frame := range test.frames {
				on(frame)
			}
			return nil
		})
		<-done
		if stopped := context.Cause(ctx) == errFrontChanged; stopped != test.stops {
			t.Errorf("%s: stopped %v", name, stopped)
		}
		cancel(nil)
	}
	began := time.Now()
	ctx, cancel := context.WithCancelCause(context.Background())
	defer cancel(nil)
	stopWhenFrontChanges(ctx, cancel, func(ctx context.Context, _ func(State)) error { <-ctx.Done(); return nil })
	if took := time.Since(began); took > time.Second {
		t.Errorf("waited %v for a desktop that says nothing", took)
	}
}
