package hands

import (
	"context"
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestClickRunsOnlyAPressingAction(t *testing.T) {
	for _, c := range []struct {
		names []string
		field bool
		want  int
	}{
		{[]string{"clipboard.copy", "menu.popup"}, false, -1}, // a GTK 4 check box
		{[]string{"clipboard.copy", "Click"}, false, 1},
		{[]string{"activate"}, true, -1}, // Enter in a text field
		{nil, false, -1},
	} {
		if got := pressAction(c.names, c.field); got != c.want {
			t.Errorf("pressAction(%q, %v) = %d, want %d", c.names, c.field, got, c.want)
		}
	}
}

func TestReadingDropsRepeats(t *testing.T) {
	snap := uiSnapshot{Refs: map[string]uiRef{"e1": {}, "e2": {}, "e3": {}, "e4": {}, "e5": {}, "e6": {}}, Elements: []uiElement{
		{Ref: "e1", Role: "label", Name: "Email", Depth: 1},
		{Ref: "e2", Role: "text box", Name: "Email", Depth: 1},
		{Ref: "e3", Role: "list item", Depth: 1},
		{Ref: "e4", Role: "label", Name: "Track 01", Depth: 2},
		{Ref: "e5", Role: "button", Name: "Play", Depth: 2},
		{Ref: "e6", Role: "list item", Depth: 1}, // nothing under it: the only way to pick that row
	}}
	snap.dropRepeats()
	var got string
	for _, el := range snap.Elements {
		got += el.Ref
	}
	if got != "e2e4e5e6" || len(snap.Refs) != 4 {
		t.Errorf("kept %s with %d refs", got, len(snap.Refs))
	}
}

func TestWaitUntilStill(t *testing.T) {
	old := stillFrame
	defer func() { stillFrame = old }()
	frames := 0
	// moves for three frames, then only a caret blinks
	stillFrame = func(context.Context, Output) []byte {
		frames++
		body := make([]byte, 26000)
		if frames <= 3 {
			for i := range body {
				body[i] = byte(frames)
			}
		} else if frames%2 == 0 {
			body[0] = 9
		}
		return body
	}
	waitUntilStill(context.Background(), Output{})
	if frames != 5 {
		t.Errorf("settled after %d frames, want 5", frames)
	}
	stillFrame = func(context.Context, Output) []byte { frames++; return []byte{byte(frames)} }
	began := time.Now()
	waitUntilStill(context.Background(), Output{})
	if took := time.Since(began); took > stillMax()+4*stillGap {
		t.Errorf("a video held the look for %v", took)
	}
}

func TestShadowInset(t *testing.T) {
	window := Window{Width: 624, Height: 700}
	// Firefox is never laid out narrower than 500 px, so a tile 453 px wide cuts it
	// off at the right: one edge of its frame is the window's and the other is not.
	tile := Window{Width: 453, Height: 658}
	for _, c := range []struct {
		frame  []int
		window Window
		dx, dy int
	}{{[]int{0, 0, 644, 720}, window, 10, 10}, {[]int{0, 0, 624, 700}, window, 0, 0},
		{[]int{20, 20, 624, 700}, window, 20, 20}, {[]int{0, 0, 656, 742}, window, 16, 10},
		{[]int{0, 0, 618, 667}, window, -3, -30}, {[]int{0, 0, 300, 200}, window, 0, 0},
		{nil, window, 0, 0},
		{[]int{0, 0, 500, 658}, tile, 0, 0}, {[]int{0, 0, 500, 633}, Window{Width: 453, Height: 633}, 0, 0},
		{[]int{0, 0, 453, 658}, tile, 0, 0}, {[]int{0, 0, 624, 760}, window, 0, 0},
		// GTK 3 counts its own shadow and says how wide each edge is
		{[]int{0, 0, 660, 547}, Window{Y: -3, Width: 640, Height: 527, Extents: []int{10, 10, 7, 13}}, 10, 7},
		{[]int{0, 0, 640, 480}, Window{Width: 640, Height: 480, Extents: []int{12, 12, 12, 12}}, 0, 0},
		{[]int{0, 0, 660, 547}, Window{Y: -3, Width: 640, Height: 527}, 10, 10},
		// GTK 4 without a compositor draws a solid border inside its own window
		{[]int{-5, -5, 640, 480}, Window{Width: 640, Height: 480}, -10, -10},
		{[]int{-30, -30, 640, 480}, Window{Width: 640, Height: 480}, -60, -60},
		{[]int{-100, -100, 640, 480}, Window{Width: 640, Height: 480}, 0, 0}} {
		if dx, dy := shadowInset(c.frame, c.window); dx != c.dx || dy != c.dy {
			t.Errorf("shadowInset(%v, %dx%d) = %d, %d", c.frame, c.window.Width, c.window.Height, dx, dy)
		}
	}
}

// With GTK's look a Qt app registers twice for its process: the bridge the theme loads
// answers with no windows and the app's own node has the frame, so every look said the
// window lists no controls.
func TestTwinRegistrations(t *testing.T) {
	for _, c := range []struct {
		name  string
		asked []appProbe
		want  int
	}{
		{"the tree is on the second", []appProbe{{answers: true}, {answers: true, kids: 1}}, 1},
		{"one app, as before", []appProbe{{answers: true, kids: 2}}, 0},
		{"the bridge is silent", []appProbe{{answers: false}, {answers: true, kids: 1}}, 1},
		{"neither has a window", []appProbe{{answers: true}, {answers: true}}, 0},
		{"a dialog holds both", []appProbe{{answers: false}, {answers: false}}, 0},
	} {
		if got := pickApp(c.asked); got != c.want {
			t.Errorf("%s: pickApp(%+v) = %d, want %d", c.name, c.asked, got, c.want)
		}
	}
}

// An X window of a GTK 4 app holds the shadow it draws for itself, and AT-SPI measures
// from the visible frame, so every box was twelve pixels too far left and too high.
func TestFrameExtents(t *testing.T) {
	for _, c := range []struct {
		name   string
		window Window
		ext    []uint32
		want   Window
	}{
		{"libadwaita", Window{X: -12, Y: -12, Width: 664, Height: 504}, []uint32{12, 12, 12, 12},
			Window{X: 0, Y: 0, Width: 640, Height: 480, Extents: []int{12, 12, 12, 12}}},
		{"Nautilus", Window{X: -25, Y: -25, Width: 690, Height: 530}, []uint32{25, 25, 25, 25},
			Window{X: 0, Y: 0, Width: 640, Height: 480, Extents: []int{25, 25, 25, 25}}},
		{"GTK 3 leaves more room under it", Window{X: -10, Y: -10, Width: 660, Height: 547}, []uint32{10, 10, 7, 13},
			Window{X: 0, Y: -3, Width: 640, Height: 527, Extents: []int{10, 10, 7, 13}}},
		{"openbox says nothing", Window{X: 320, Y: 272, Width: 640, Height: 480}, nil,
			Window{X: 320, Y: 272, Width: 640, Height: 480}},
		{"wider than the window", Window{X: 0, Y: 0, Width: 40, Height: 40}, []uint32{30, 30, 30, 30},
			Window{X: 0, Y: 0, Width: 40, Height: 40}},
	} {
		got := visibleWindow(c.window, c.ext)
		if got.X != c.want.X || got.Y != c.want.Y || got.Width != c.want.Width ||
			got.Height != c.want.Height || !slices.Equal(got.Extents, c.want.Extents) {
			t.Errorf("%s: %+v, want %+v", c.name, got, c.want)
		}
	}
}

func TestPagePixels(t *testing.T) {
	view := []int{16, 97, 500, 414}
	for _, c := range []struct {
		page []int
		want float64
	}{{[]int{24, 145, 750, 621}, 1.5}, {[]int{16, 97, 500, 414}, 1}, {[]int{16, 97, 500, 2400}, 1}, {nil, 1}} {
		if got := pagePixels(c.page, view); got != c.want {
			t.Errorf("pagePixels(%v) = %v, want %v", c.page, got, c.want)
		}
	}
}

func TestATitleBarAloneIsNotAReading(t *testing.T) {
	windows := []lookWindow{{ID: "5", Title: "Backup"}}
	bar := []uiElement{{Role: "label", Name: "Backup"}, {Role: "button", Name: "Close"}, {Role: "icon"}}
	if !onlyFrame(bar, windows, "5") || onlyFrame(append(bar, uiElement{Role: "button", Name: "Skip"}), windows, "5") {
		t.Error("a window that lists only its title bar needs a picture, one with a button does not")
	}
}

// Firefox gives a paragraph's words only as the paragraph's own text, while
// Chromium puts them in a child that is listed already.
func TestAPageParagraphIsListedOnce(t *testing.T) {
	alone := &uiNode{role: "paragraph", name: "Price: 128 EUR", prose: true, states: map[int]bool{}}
	if !alone.listed() || alone.name != "Price: 128 EUR" {
		t.Error("a paragraph with its own words is not listed")
	}
	twice := &uiNode{role: "paragraph", name: "Price: 128 EUR", prose: true, states: map[int]bool{}, kids: []*uiNode{{role: "static"}}}
	if twice.listed() {
		t.Error("the same words are listed twice")
	}
}

// With 300 links in view the focused password field was not listed, and the
// agent typed there.
func TestALongPageKeepsWhatMatters(t *testing.T) {
	snap := uiSnapshot{Refs: map[string]uiRef{}}
	add := func(el uiElement) {
		el.Ref = fmt.Sprintf("e%d", len(snap.Elements)+1)
		snap.Refs[el.Ref] = uiRef{}
		snap.Elements = append(snap.Elements, el)
	}
	add(uiElement{Role: "document web", Name: "Shop"})
	for range 200 {
		add(uiElement{Role: "link", Name: "above", Off: true})
	}
	for range 298 {
		add(uiElement{Role: "link", Name: "in view"})
	}
	add(uiElement{Role: "password text"})
	add(uiElement{Role: "button", Name: "below", Off: true})
	snap.shorten()
	count := map[string]int{}
	for _, el := range snap.Elements {
		count[el.Role+el.Name]++
	}
	if !snap.cut || len(snap.Elements) != uiElementLimit || len(snap.Refs) != uiElementLimit || count["linkin view"] != 298 || count["password text"] != 1 || count["document webShop"] != 1 {
		t.Errorf("kept %v, cut %v", count, snap.cut)
	}
	add(uiElement{Role: "link", Name: "in view"})
	snap.shorten()
	if last := snap.Elements[len(snap.Elements)-1]; last.Role != "password text" || len(snap.Elements) != uiElementLimit {
		t.Errorf("the field with the focus went, %v is last", last)
	}
	files := uiSnapshot{Refs: map[string]uiRef{}}
	for range 400 {
		files.Elements = append(files.Elements, uiElement{Role: "table cell", Name: "a file out of view"})
	}
	files.Elements = append(files.Elements, uiElement{Role: "button", Name: "Cancel", Box: []int{5, 5, 90, 30}}, uiElement{Role: "button", Name: "Save", Box: []int{100, 5, 90, 30}})
	if files.shorten(); files.Elements[len(files.Elements)-1].Name != "Save" || len(files.Elements) != uiElementLimit {
		t.Error("the files of a folder pushed Save out")
	}
	short := uiSnapshot{Elements: []uiElement{{Role: "button"}}}
	if short.shorten(); short.cut {
		t.Error("a short window is called cut")
	}
}

func TestClipboardSumTellsWhatElseIsOffered(t *testing.T) {
	types, html := "text/plain\ntext/plain;charset=utf-8\nTEXT\nSTRING\nUTF8_STRING\n", ""
	old := wlPaste
	t.Cleanup(func() { wlPaste = old })
	wlPaste = func(_ context.Context, args ...string) []byte {
		switch {
		case args[0] == "--list-types":
			return []byte(types)
		case slices.Contains(args, "text/html"):
			return []byte(html)
		}
		return []byte("echo fine")
	}
	want := fmt.Sprintf("%x", sha256.Sum256([]byte("echo fine")))
	if got := clipboardSum(context.Background()); got != want {
		t.Errorf("plain text gives %s", got)
	}
	types, html = types+"text/html\n", "<b>rm</b>"
	first := clipboardSum(context.Background())
	html = "<b>ls</b>"
	if first == want || clipboardSum(context.Background()) == first {
		t.Error("other words beside the plain ones went unseen")
	}
}

// GTK 4 calls its alerts "alert dialog", and a dialog that is not known is not
// judged as one.
func TestEveryDialogIsKnownAsOne(t *testing.T) {
	for _, role := range []string{"alert dialog", "message box", "file chooser"} {
		if known := roleAlias[role]; known != "dialog" && known != "alert" {
			t.Errorf("%s is read as %q", role, known)
		}
	}
	for role, known := range roleAlias {
		if !slices.Contains(actionableRoles, known) {
			t.Errorf("%s becomes %s, which is not listed", role, known)
		}
	}
	// what Qt 6 and GTK 3 really say, by name and number
	for _, c := range []struct {
		name   string
		number uint32
		want   string
	}{{"push button", 43, "button"}, {"alert message", 2, "alert"}, {"popup menu", 41, "menu"}, {"web document", 95, "document web"},
		{"spin box", 52, "spin button"}, {"button with drop down", 43, "button"}, {"search box", 79, "search box"}, {"text", 40, "password text"}, {"filler", 20, "filler"}} {
		if got := roleOf(c.name, c.number); got != c.want {
			t.Errorf("%s (%d) is read as %q, not %q", c.name, c.number, got, c.want)
		}
	}
}

// An owner can lock with another program than Ryoku's own.
func TestAnyLockScreenHoldsAgentsBack(t *testing.T) {
	procDir = t.TempDir()
	t.Setenv("XDG_RUNTIME_DIR", t.TempDir())
	defer func() { procDir, lockSeen.at = "/proc", time.Time{} }()
	for i, name := range []string{"bash", "hyprlock"} {
		dir := filepath.Join(procDir, strconv.Itoa(100+i))
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "comm"), []byte(name+"\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		lockSeen.at = time.Time{}
		if got := secureOpen(); got != (name == "hyprlock") {
			t.Errorf("with %s running, held is %v", name, got)
		}
	}
}

func TestAPartThatClaimsNotToShowIsLookedInto(t *testing.T) {
	main := &uiNode{states: map[int]bool{stateVisible: true}}
	if !main.mayHoldShown() {
		t.Error("Firefox calls a page's main part not showing while its links show")
	}
	if (&uiNode{states: map[int]bool{stateVisible: true}, veiled: true}).mayHoldShown() || (&uiNode{states: map[int]bool{}}).mayHoldShown() {
		t.Error("a page in a background tab, or a closed menu, was read to the bottom")
	}
}

// Asked for the $196 link, a model gave the middle it had read as the corner.
func TestAMarkLandsOnTheControlItIsAbout(t *testing.T) {
	old := session.ui
	t.Cleanup(func() { session.ui = old })
	session.ui = &savedUI{Refs: map[string]uiRef{
		"e93": {Box: []int{196, 640, 338, 48}, At: []int{294, 960, 507, 72}},
		"e94": {Box: []int{196, 651, 338, 20}},
		"e95": {Box: []int{222, 622, 35, 16}},
	}}
	session.ui.Refs["e30"] = uiRef{Name: "• 9:40 direct, 1 h 58, €62", Box: []int{640, 500, 200, 16}}
	session.ui.Refs["e2"] = uiRef{Name: "Trains at 9:40 and later", Box: []int{0, 400, 1280, 320}}
	var listed agentNote
	if placed, err := listed.findListed("9:40 Direct"); !placed || err != nil || listed.X != 640 {
		t.Errorf("words the picture lost: %+v (%v)", listed, err)
	}
	if placed, err := listed.findListed("11:15"); placed || err != nil {
		t.Errorf("words no control holds: %+v (%v)", listed, err)
	}
	for _, c := range []struct {
		name string
		n    agentNote
		want []int
	}{
		{"its middle as the corner", agentNote{Kind: "circle", X: 360, Y: 665, W: 330, H: 46}, []int{196, 640, 338, 48}},
		{"nearly on it", agentNote{Kind: "box", X: 190, Y: 650, W: 350, H: 24}, []int{196, 651, 338, 20}},
		{"its middle and no size", agentNote{Kind: "arrow", X: 239, Y: 630}, []int{222, 622, 35, 16}},
		{"a part of a picture", agentNote{Kind: "circle", X: 600, Y: 200, W: 90, H: 60}, []int{600, 200, 90, 60}},
		{"several together", agentNote{Kind: "box", X: 180, Y: 300, W: 400, H: 390}, []int{180, 300, 400, 390}},
		{"words of its own", agentNote{Kind: "write", X: 365, Y: 664}, []int{365, 664, 0, 0}},
	} {
		c.n.snap()
		if got := []int{c.n.X, c.n.Y, c.n.W, c.n.H}; !slices.Equal(got, c.want) {
			t.Errorf("%s: %v, want %v", c.name, got, c.want)
		}
	}
}

// The map of controls has no order, so a mark between two of them used to land on either.
func TestMarkedWordsThatStandTwiceAreRefused(t *testing.T) {
	old := session.ui
	t.Cleanup(func() { session.ui = old })
	session.ui = &savedUI{Refs: map[string]uiRef{
		"r1":  {Name: "Remove item", Box: []int{100, 200, 180, 28}},
		"r2":  {Name: "Remove item", Box: []int{100, 260, 180, 28}},
		"row": {Name: "Remove item from the cart", Box: []int{90, 190, 400, 120}},
		"one": {Name: "Open", Box: []int{600, 400, 90, 24}},
		"two": {Name: "Open", Box: []int{600, 400, 90, 24}},
	}}
	var twice agentNote
	placed, err := twice.findListed("Remove item")
	if placed || err == nil || !strings.Contains(err.Error(), "stands in 2 controls") {
		t.Errorf("two rows: %v %v, want a refusal naming both", placed, err)
	}
	if twice.X != 0 || twice.Y != 0 {
		t.Errorf("a refused mark was still moved to %+v", twice)
	}
	// a row that holds the words too is the bigger control: the smallest still wins
	var link agentNote
	if placed, err := link.findListed("Remove item from the cart"); !placed || err != nil || !slices.Equal([]int{link.X, link.Y, link.W, link.H}, []int{90, 190, 400, 120}) {
		t.Errorf("one control inside another: %v %v %+v", placed, err, link)
	}
	// the same place listed twice is one place
	var same agentNote
	if placed, err := same.findListed("Open"); !placed || err != nil || same.X != 600 {
		t.Errorf("one place twice: %v %v %+v", placed, err, same)
	}
	// a mark between two controls as good as each other stays where the model put it
	for _, refs := range [][]string{{"a", "b"}, {"b", "a"}} {
		session.ui.Refs = map[string]uiRef{
			refs[0]: {Name: "A", Box: []int{150, 480, 100, 40}},
			refs[1]: {Name: "B", Box: []int{160, 485, 80, 30}},
		}
		mid := agentNote{Kind: "circle", X: 200, Y: 500, W: 100, H: 40}
		mid.snap()
		if got := []int{mid.X, mid.Y, mid.W, mid.H}; !slices.Equal(got, []int{200, 500, 100, 40}) || mid.on != "" {
			t.Errorf("a tie over %v left the mark at %v on %q", refs, got, mid.on)
		}
	}
	// a mark that is moved onto one control is said by its name
	session.ui.Refs = map[string]uiRef{"a": {Name: "Search", Box: []int{150, 480, 100, 40}}}
	got := agentNote{Kind: "circle", X: 152, Y: 482, W: 96, H: 36}
	got.snap()
	if !slices.Equal([]int{got.X, got.Y, got.W, got.H}, []int{150, 480, 100, 40}) || got.on != "Search" {
		t.Errorf("moved onto a control: %+v", got)
	}
}

// A page announces its results in status regions and the like, which are no controls.
func TestLooseTextIsWhatNoControlSays(t *testing.T) {
	elements := []uiElement{{Role: "label", Name: "Listed already"}}
	got := looseText([]string{"3 trains found", "Listed already", "  ", "3 trains found", "From €62"}, elements)
	if want := []string{"3 trains found", "From €62"}; !slices.Equal(got, want) {
		t.Errorf("loose text is %q, want %q", got, want)
	}
	long := make([]string, 900)
	for i := range long {
		long[i] = strconv.Itoa(i)
	}
	if n := len(looseText(long, nil)); n != looseTextLimit {
		t.Errorf("a long page gives %d lines", n)
	}
}
