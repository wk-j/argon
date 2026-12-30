package store

import (
	"database/sql/driver"
	"fmt"
	"strings"

	"modernc.org/sqlite"
)

// Routes are worked out when they are asked for, not stored, so a better rule
// also applies to old requests.
func init() {
	sqlite.MustRegisterDeterministicScalarFunction("route", 1, func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
		url, ok := args[0].(string)
		if !ok {
			return nil, fmt.Errorf("route: want text, got %T", args[0])
		}
		return Route(url), nil
	})
}

// Route is the path of a URL with {id} for each part that names one thing, so
// /orders/7?full=1 and /orders/8 are both /orders/{id}.
func Route(url string) string {
	if _, rest, ok := strings.Cut(url, "://"); ok {
		url = rest
		if i := strings.IndexAny(url, "/?#"); i >= 0 {
			url = url[i:]
		} else {
			url = ""
		}
	}
	if i := strings.IndexAny(url, "?#"); i >= 0 {
		url = url[:i]
	}
	if !strings.HasPrefix(url, "/") {
		url = "/" + url
	}
	parts := strings.Split(url, "/")
	for i, part := range parts {
		name, extension := part, ""
		if dot := strings.LastIndexByte(part, '.'); dot > 0 && letters(part[dot+1:]) {
			name, extension = part[:dot], part[dot:] // 1042.pdf, but not 1.0
		}
		if isID(name) {
			parts[i] = "{id}" + extension
		}
	}
	return strings.Join(parts, "/")
}

func letters(s string) bool {
	return s != "" && strings.IndexFunc(s, func(r rune) bool { return (r < 'a' || r > 'z') && (r < 'A' || r > 'Z') }) < 0
}

// isID guesses whether part of a path is a number, a UUID, a hash, or a key
// such as INV-2026-0042. Words and versions such as v2 are not.
func isID(s string) bool {
	digits, hex := 0, true
	for _, r := range s {
		switch {
		case r >= '0' && r <= '9':
			digits++
		case r >= 'a' && r <= 'f', r >= 'A' && r <= 'F', r == '-':
		case r >= 'g' && r <= 'z', r >= 'G' && r <= 'Z', r == '_':
			hex = false
		default:
			return false
		}
	}
	return digits > 0 && (digits == len(s) || len(s) >= 8 && (hex || digits >= 4))
}

// trendParts is how many parts of a session's time a trend has.
const trendParts = 24

// What a part of a trend can hold, worst last. The worst one wins.
const (
	trendNone = iota
	trendPassed
	trendUnanswered // no response, or blocked
	trendFailed
)

// Endpoint is a method and route, and how a session's requests to it went.
type Endpoint struct {
	Method       string `json:"method"`
	Route        string `json:"route"`
	Total        int    `json:"total"`
	Passed       int    `json:"passed"`
	Failed       int    `json:"failed"`
	NoResponse   int    `json:"no_response"`
	Blocked      int    `json:"blocked"`
	Sending      int    `json:"sending"`
	LastAt       int64  `json:"last_at"`
	LastFailedAt int64  `json:"last_failed_at,omitempty"`
	PassedSince  int    `json:"passed_since"` // after the last failure
	Trend        []int  `json:"trend"`        // the worst result in each part of the session's time
}

// Endpoints lists what a session sent requests to, in order of first use. text
// keeps the requests that match, as in Filter.
func (s *Store) Endpoints(session int64, text string) ([]*Endpoint, error) {
	where, args := "e.session_id = ?", []any{session}
	if text != "" {
		q := like(text)
		where, args = where+" AND "+textMatch, append(args, q, q, q)
	}
	rows, err := s.db.Query(`SELECT e.method, e.url, `+outcome+`, e.created_at FROM exchanges e WHERE `+where+` ORDER BY e.id`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	type point struct {
		endpoint *Endpoint
		at       int64
		level    int
	}
	var points []point
	var first, last int64
	list, byName := []*Endpoint{}, map[[2]string]*Endpoint{}
	for rows.Next() {
		var method, url, result string
		var at int64
		if err := rows.Scan(&method, &url, &result, &at); err != nil {
			return nil, err
		}
		name := [2]string{method, Route(url)}
		e := byName[name]
		if e == nil {
			e = &Endpoint{Method: name[0], Route: name[1], Trend: make([]int, trendParts)}
			byName[name] = e
			list = append(list, e)
		}
		level := trendNone
		switch result {
		case "passed":
			e.Passed++
			e.PassedSince++
			level = trendPassed
		case "failed":
			e.Failed++
			e.LastFailedAt, e.PassedSince = at, 0
			level = trendFailed
		case "no_response":
			e.NoResponse++
			level = trendUnanswered
		case "blocked":
			e.Blocked++
			level = trendUnanswered
		case "sending":
			e.Sending++
		}
		e.Total++
		e.LastAt = max(e.LastAt, at)
		if len(points) == 0 {
			first = at
		}
		first, last = min(first, at), max(last, at)
		points = append(points, point{e, at, level})
	}
	for _, p := range points {
		part := &p.endpoint.Trend[(p.at-first)*trendParts/(last-first+1)]
		*part = max(*part, p.level)
	}
	return list, rows.Err()
}
