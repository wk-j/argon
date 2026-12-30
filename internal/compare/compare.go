// Package compare shows what changed between two exchanges.
package compare

import (
	"bytes"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/wk-j/argon/internal/store"
)

// Line is one line of a diff. Op is " ", "-" or "+".
type Line struct {
	Op   string `json:"op"`
	Text string `json:"text"`
}

type Result struct {
	A        *store.Exchange `json:"a"`
	B        *store.Exchange `json:"b"`
	Request  []Line          `json:"request"`
	Headers  []Line          `json:"headers"` // response headers
	Response []Line          `json:"response"`
}

func Exchanges(s store.History, a, b int64) (*Result, error) {
	r := &Result{}
	var err error
	var bodies [4][]byte
	if r.A, err = s.Exchange(a); err != nil {
		return nil, fmt.Errorf("request %d: %w", a, err)
	}
	if r.B, err = s.Exchange(b); err != nil {
		return nil, fmt.Errorf("request %d: %w", b, err)
	}
	for i, hash := range []string{r.A.RequestHash, r.B.RequestHash, r.A.ResponseHash, r.B.ResponseHash} {
		if bodies[i], err = s.Body(hash); err != nil {
			return nil, err
		}
	}
	r.Request = Lines(Pretty(bodies[0]), Pretty(bodies[1]))
	r.Headers = Lines(headerText(r.A.ResponseHeaders), headerText(r.B.ResponseHeaders))
	r.Response = Lines(Pretty(bodies[2]), Pretty(bodies[3]))
	return r, nil
}

// headerText leaves Date out: it differs every time and says nothing.
func headerText(h store.Headers) string {
	var lines []string
	for _, kv := range h {
		if kv[0] != "Date" {
			lines = append(lines, kv[0]+": "+kv[1])
		}
	}
	return strings.Join(lines, "\n")
}

// Pretty indents JSON, keeping key order and numbers, and describes bytes that
// are not text.
func Pretty(body []byte) string {
	if !utf8.Valid(body) {
		return fmt.Sprintf("[%d bytes that are not text]", len(body))
	}
	var out bytes.Buffer
	if json.Indent(&out, body, "", "  ") == nil {
		return out.String()
	}
	return string(body)
}

// maxCells bounds the work of the diff; larger changes show as replaced.
const maxCells = 4_000_000

// Lines compares two texts line by line.
func Lines(a, b string) []Line {
	split := func(s string) []string {
		if s == "" {
			return nil
		}
		return strings.Split(strings.TrimSuffix(s, "\n"), "\n")
	}
	x, y := split(a), split(b)
	out := []Line{}
	add := func(op string, lines ...string) {
		for _, l := range lines {
			out = append(out, Line{op, l})
		}
	}
	head := 0
	for head < len(x) && head < len(y) && x[head] == y[head] {
		head++
	}
	add(" ", x[:head]...)
	x, y = x[head:], y[head:]
	tail := 0
	for tail < len(x) && tail < len(y) && x[len(x)-1-tail] == y[len(y)-1-tail] {
		tail++
	}
	common := slices.Clone(x[len(x)-tail:])
	x, y = x[:len(x)-tail], y[:len(y)-tail]
	if len(x)*len(y) > maxCells {
		add("-", x...)
		add("+", y...)
		add(" ", common...)
		return out
	}
	// longest[i][j] is the length of the longest common subsequence of x[i:], y[j:].
	width := len(y) + 1
	longest := make([]int32, (len(x)+1)*width)
	for i := len(x) - 1; i >= 0; i-- {
		for j := len(y) - 1; j >= 0; j-- {
			if x[i] == y[j] {
				longest[i*width+j] = longest[(i+1)*width+j+1] + 1
			} else {
				longest[i*width+j] = max(longest[(i+1)*width+j], longest[i*width+j+1])
			}
		}
	}
	i, j := 0, 0
	for i < len(x) && j < len(y) {
		switch {
		case x[i] == y[j]:
			add(" ", x[i])
			i++
			j++
		case longest[(i+1)*width+j] >= longest[i*width+j+1]:
			add("-", x[i])
			i++
		default:
			add("+", y[j])
			j++
		}
	}
	add("-", x[i:]...)
	add("+", y[j:]...)
	add(" ", common...)
	return out
}
