package overlay

// The lines of docs/ONI-VISION.md, in and out.

type style struct {
	Mascot  string `json:"mascot"`
	Pointer string `json:"pointer"`
	Size    string `json:"size"`
	Speed   string `json:"speed"`
	Trail   bool   `json:"trail"`
	Glow    bool   `json:"glow"`
	Labels  bool   `json:"labels"`
	Follow  bool   `json:"follow"`
	Idle    bool   `json:"idle"`
	// only the pill, the drawings and the edge light show
	Hidden bool `json:"hidden"`
	// the desktop asks for less motion
	Still bool `json:"still"`
	Dark  bool `json:"dark"`
}

type cursorLine struct {
	Output string `json:"output"`
	X      int    `json:"x"`
	Y      int    `json:"y"`
	Action string `json:"action"`
	Label  string `json:"label"`
	Box    []int  `json:"box"`
	// which way a scroll goes: up, down, left or right
	Way string `json:"way"`
	Esc bool   `json:"esc"`
}

type statusLine struct {
	State   string `json:"state"`
	Title   string `json:"title"`
	Detail  string `json:"detail"`
	Say     string `json:"say"`
	Approve bool   `json:"approve"`
	Hand    bool   `json:"hand"`
	// the reply is the answer to a question, worth keeping
	Answer bool `json:"answer"`
	// when the question turns into a no, in ms since 1970
	Until int64 `json:"until"`
	// the microphone is on, so every state has the button that turns it off
	Voice bool `json:"voice"`
	// steps done and planned
	Progress []int `json:"progress"`
	Esc      bool  `json:"esc"`
	// comes back with the press, so an answer never lands on a later question
	Question int64 `json:"question"`
}

type noteLine struct {
	Output string   `json:"output"`
	Kind   string   `json:"kind"`
	X      int      `json:"x"`
	Y      int      `json:"y"`
	W      int      `json:"w"`
	H      int      `json:"h"`
	Text   string   `json:"text"`
	N      int      `json:"n"`
	Size   int      `json:"size"`
	Points [][2]int `json:"points"`
	Ink    string   `json:"ink"`
	Edge   string   `json:"edge"`
	// what is there to read and press around it, for the label to keep off
	Near [][]int `json:"near"`
	// the window it is about, for the label to stay in
	In []int `json:"in"`
	// it stays until it is erased or the task ends
	Stay bool `json:"stay"`
}

type line struct {
	Op   string `json:"op"`
	ID   int64  `json:"id"`
	Keep string `json:"keep"`
}

type outputInfo struct {
	Name   string  `json:"name"`
	X      int     `json:"x"`
	Y      int     `json:"y"`
	Width  int     `json:"width"`
	Height int     `json:"height"`
	Scale  float64 `json:"scale"`
}
