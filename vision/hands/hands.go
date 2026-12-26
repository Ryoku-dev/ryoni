// Package hands reads the screen and moves the mouse for Oni Vision, as an MCP
// server on stdio. The code comes from Ryoku's `ryoku agent mcp`
// (cli/internal/agentdesktop, GPL-3), with Ryoku's compositor seam replaced by
// this package's own.
package hands

import (
	"fmt"
	"os"
)

// Main serves MCP on stdio until the client closes it.
func Main(args []string) int {
	if len(args) > 0 {
		fmt.Fprintln(os.Stderr, "usage: oni-vision hands")
		return 2
	}
	adoptSessionEnv()
	if err := serveMCP(os.Stdin, os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, "oni-vision hands:", err)
		return 1
	}
	return 0
}
