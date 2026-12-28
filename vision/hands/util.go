package hands

import (
	"fmt"
	"strconv"
	"strings"
	"unicode"
)

// cleanLabel is an app's own words made safe to put on one line.
func cleanLabel(text string) string {
	var out strings.Builder
	for _, r := range text {
		if out.Len() >= 240 {
			break
		}
		// "Send\nnow" is two words
		if r == '\n' || r == '\r' || r == '\t' {
			r = ' '
		}
		if !unicode.IsControl(r) && !unicode.In(r, unicode.Cf) {
			out.WriteRune(r)
		}
	}
	return strings.TrimSpace(out.String())
}

func atoiAll(values ...string) ([]int, error) {
	out := make([]int, len(values))
	for i, v := range values {
		n, err := strconv.Atoi(strings.TrimSpace(v))
		if err != nil {
			return nil, fmt.Errorf("%q is not a whole number", v)
		}
		out[i] = n
	}
	return out, nil
}
