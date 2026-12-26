// Package hands reads the screen and moves the mouse for Oni Vision, as an MCP
// server on stdio. The code comes from Ryoku's `ryoku agent mcp`
// (cli/internal/agentdesktop, GPL-3), with Ryoku's compositor seam replaced by
// this package's own.
package hands

import (
	"fmt"
	"io"
	"os"
	"os/signal"
	"syscall"
)

// Main serves MCP on stdio until the client closes it.
func Main(args []string) int {
	if len(args) > 0 {
		fmt.Fprintln(os.Stderr, "usage: oni-vision hands")
		return 2
	}
	adoptSessionEnv()
	// told to go, it ends the call it is in first: a button or key it holds would stay down
	in, end := io.Pipe()
	go func() {
		_, err := io.Copy(end, os.Stdin)
		end.CloseWithError(err)
	}()
	told := make(chan os.Signal, 1)
	signal.Notify(told, syscall.SIGTERM, syscall.SIGINT, syscall.SIGHUP)
	go func() {
		<-told
		end.Close()
	}()
	if err := serveMCP(in, os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, "oni-vision hands:", err)
		return 1
	}
	return 0
}
