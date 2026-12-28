package hands

import (
	"context"
	"image"
	"image/draw"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

// What pictures and controls must not show: everything but the chosen app in
// private mode, and password managers when the owner asked for that. When the
// place of something to hide or show is not known, there is no picture at all.

// managerApps are substrings of the app ids password managers run under.
var managerApps = []string{"1password", "bitwarden", "keepassxc", "dashlane", "lastpass", "protonpass", "proton-pass", "proton pass",
	"seahorse", "org.gnome.world.secrets", "org.gnome.passwordsafe", "kwalletmanager", "enpass", "nordpass",
	"authenticator", "authy",
	// windows that only ever ask for a password
	"polkit", "policykit", "pinentry", "gcr-prompter", "askpass", "kwalletd"}

// passwordAsked is whether the system is asking for a password now. Many prompts are part of the
// desktop's own shell and no window at all, but polkit runs its helper as long as one is open.
var passwordAsked = func() bool {
	names, _ := filepath.Glob("/proc/[0-9]*/comm")
	return slices.ContainsFunc(names, func(name string) bool {
		comm, _ := os.ReadFile(name)
		return strings.HasPrefix(string(comm), "polkit-agent-he")
	})
}

func isManager(app string) bool {
	app = appKey(app)
	return slices.ContainsFunc(managerApps, func(m string) bool { return strings.Contains(app, m) })
}

func appKey(id string) string {
	return strings.TrimSuffix(strings.ToLower(strings.TrimSpace(id)), ".desktop")
}

func sameApp(a, b string) bool { return appKey(a) == appKey(b) }

type shield struct {
	private     bool
	allow, deny []image.Rectangle // global logical
	blind       string            // why no picture can be given
}

// box is the visible part of the window, which is where its content is.
func box(w Window) image.Rectangle { return image.Rect(w.X, w.Y, w.X+w.Width, w.Y+w.Height) }

// painted is the window with the edges a client draws around itself too: a shadow is a
// mark a hidden window leaves, and its shape alone says a window stands there.
func painted(w Window) image.Rectangle {
	if len(w.Extents) != 4 {
		return box(w)
	}
	return image.Rect(w.X-w.Extents[0], w.Y-w.Extents[2],
		w.X+w.Width+w.Extents[1], w.Y+w.Height+w.Extents[3])
}

// shieldFor works out what to hide from the windows open now.
func shieldFor(ctx context.Context, state State) shield {
	c := current()
	s := shield{private: c.Private != ""}
	if !s.private && !c.Managers {
		return s
	}
	if c.Managers && passwordAsked() {
		s.blind = "The system is asking for a password, so there is no picture. The owner answers that, not you."
	}
	windows := slices.Clone(state.Windows)
	for i := range windows {
		w := &windows[i]
		if w.Visible && (s.private && sameApp(w.AppID, c.Private) || c.Managers && isManager(w.AppID)) {
			place(ctx, w, state)
		}
	}
	var mine []Window
	unplaced := false
	for _, w := range windows {
		if !w.Visible {
			continue
		}
		if c.Managers && isManager(w.AppID) {
			if w.Placed {
				s.deny = append(s.deny, painted(w))
			} else {
				s.blind = "A password manager is on screen and its place is not known, so there is no picture."
			}
			continue
		}
		if s.private && sameApp(w.AppID, c.Private) {
			if w.Placed {
				mine = append(mine, w)
				s.allow = append(s.allow, box(w))
			} else {
				unplaced = true
			}
		}
	}
	if !s.private {
		return s
	}
	if len(mine) == 0 {
		s.blind = "No window of the chosen app is on screen, so there is no picture."
		if unplaced {
			s.blind = "Where the chosen app's window is cannot be known here, so there is no picture."
		}
		return s
	}
	// another app's window over the chosen one
	for _, m := range mine {
		for _, o := range windows {
			if !o.Visible || sameApp(o.AppID, c.Private) || !o.covers(m) {
				continue
			}
			if o.Placed {
				if over := painted(o).Intersect(box(m)); !over.Empty() {
					s.deny = append(s.deny, over)
				}
			} else if o.Floating && o.Output == m.Output {
				s.blind = "Another app's window may cover the chosen one, so there is no picture."
			}
		}
	}
	return s
}

// currentShield reads the desktop only when something is to be hidden.
func currentShield(ctx context.Context) (shield, error) {
	c := current()
	if c.Private == "" && !c.Managers {
		return shield{}, nil
	}
	state, err := openDesk().State(ctx)
	if err != nil {
		return shield{}, err
	}
	return shieldFor(ctx, state), nil
}

// refuses is why a global point may not be acted on: what is not shown is not touched.
func (s shield) refuses(at [2]int) error {
	p := image.Pt(at[0], at[1])
	in := func(r image.Rectangle) bool { return p.In(r) }
	switch {
	case s.private && (!slices.ContainsFunc(s.allow, in) || slices.ContainsFunc(s.deny, in)):
		return errPrivate
	case slices.ContainsFunc(s.deny, in):
		return errManager
	}
	return nil
}

// cover paints a picture of shot black where the shield says so.
func (s shield) cover(img *image.RGBA, shot capture) {
	// rounded outwards: a pixel half inside a hidden window is hidden
	scaled := func(r image.Rectangle, grow int) image.Rectangle {
		f := func(v int) int { return int(float64(v) * shot.Scale) }
		return image.Rect(f(r.Min.X-shot.X)-grow, f(r.Min.Y-shot.Y)-grow, f(r.Max.X-shot.X)+grow, f(r.Max.Y-shot.Y)+grow)
	}
	if s.private {
		kept := image.NewRGBA(img.Bounds())
		draw.Draw(kept, kept.Bounds(), image.Black, image.Point{}, draw.Src)
		for _, r := range s.allow {
			in := scaled(r, 0)
			draw.Draw(kept, in, img, in.Min, draw.Src)
		}
		copy(img.Pix, kept.Pix)
	}
	for _, r := range s.deny {
		draw.Draw(img, scaled(r, 1), image.Black, image.Point{}, draw.Src)
	}
}

// ownWindow refuses a window of another app in private mode.
func ownWindow(ctx context.Context, id string) error {
	app := current().Private
	if app == "" {
		return nil
	}
	state, err := openDesk().State(ctx)
	if err != nil {
		return err
	}
	for _, w := range state.Windows {
		if w.ID == id && sameApp(w.AppID, app) {
			return nil
		}
	}
	return errPrivate
}
