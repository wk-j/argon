package redact

import (
	"fmt"
	"strconv"
	"strings"
)

type segment struct {
	key  string
	any  bool // * or [*]
	deep bool // .. before it: matches at any depth
}

// Path is a small subset of JSONPath: $.a.b, $.items[0].id, $.items[*].token,
// $..token and $['odd key'].
type Path []segment

func ParsePath(s string) (Path, error) {
	bad := func() (Path, error) {
		return nil, fmt.Errorf("%q is not a supported JSON path; use forms like $.a.b, $.items[0].id or $..token", s)
	}
	rest, ok := strings.CutPrefix(s, "$")
	if !ok {
		return bad()
	}
	path := Path{}
	for rest != "" {
		var seg segment
		if rest[0] == '[' {
			end := strings.IndexByte(rest, ']')
			if end < 2 {
				return bad()
			}
			inner := rest[1:end]
			switch {
			case inner == "*":
				seg.any = true
			case len(inner) > 2 && (inner[0] == '\'' || inner[0] == '"') && inner[len(inner)-1] == inner[0]:
				seg.key = inner[1 : len(inner)-1]
			default:
				if n, err := strconv.Atoi(inner); err != nil || n < 0 {
					return bad()
				}
				seg.key = inner
			}
			rest = rest[end+1:]
		} else {
			if rest[0] != '.' {
				return bad()
			}
			rest = rest[1:]
			if strings.HasPrefix(rest, ".") {
				seg.deep = true
				rest = rest[1:]
			}
			end := strings.IndexAny(rest, ".[")
			if end < 0 {
				end = len(rest)
			}
			if end == 0 {
				return bad()
			}
			seg.key, seg.any = rest[:end], rest[:end] == "*"
			rest = rest[end:]
		}
		path = append(path, seg)
	}
	return path, nil
}

func (p Path) matches(at []string) bool {
	if len(p) == 0 {
		return len(at) == 0
	}
	if len(at) == 0 {
		return false
	}
	if (p[0].any || p[0].key == at[0]) && p[1:].matches(at[1:]) {
		return true
	}
	return p[0].deep && p.matches(at[1:])
}
