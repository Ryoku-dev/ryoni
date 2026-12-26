// Package art holds what desktop/draw-vision.mjs painted, and Ryoni's font (IBM Plex Sans, OFL).
package art

import "embed"

//go:embed *.webp
var Sheets embed.FS

//go:embed fonts/*.ttf
var Fonts embed.FS
