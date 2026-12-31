package store

import (
	"bytes"
	"database/sql"
	"hash/maphash"
	"regexp"
	"slices"
	"strings"
)

// resource is the first part of a route that says what it is about, after any
// /api or version.
var resource = regexp.MustCompile(`^(?:/(?:api|v\d+))*/[^/]*`)

// Resource is what a route is about: /v1/orders for /v1/orders/{id}/items.
func Resource(route string) string {
	if found := resource.FindString(route); found != "" {
		return found
	}
	return route
}

// place is an endpoint of one environment.
type place struct {
	env, method, route, resource string
}

// origin is the session a request was sent in.
type origin struct {
	id             int64
	project, title string
}

// attempt is a request, as far as it matters to the question it asks.
type attempt struct {
	id, at, took int64
	session      *origin
	place        *place
	why          string
	outcome      string
	status       int
	query        bool // the URL has one
	question     *question
}

func (a *attempt) passed() bool { return a.outcome == "passed" }

// question is what one or more requests ask an API. It is answered as expected
// when the last of them passed.
//
// Two requests ask the same when they go to the same endpoint of the same
// environment and
//   - give the same reason, though the path or body differs: each run may make
//     an order of its own, or
//   - are the same request with the same checks, though the reason differs:
//     agents tend to say it in other words after a fix, or
//   - one is a replay of the other.
//
// The URL alone does not tell: GET /me is asked both with and without a token.
type question struct {
	attempts []*attempt // that are over, oldest first
}

func (q *question) last() *attempt { return q.attempts[len(q.attempts)-1] }

func (q *question) open() bool { return len(q.attempts) > 0 && !q.last().passed() }

var seed = maphash.MakeSeed()

// attempts reads the requests that match, oldest first, and sorts them into
// questions. where must not split a question: the attempts left out would be
// missing from its story.
func (s *Store) attempts(where string, args ...any) ([]*attempt, error) {
	rows, err := s.db.Query(`SELECT e.id, e.created_at, COALESCE(e.duration_ms, 0), e.session_id, s.project, s.title, e.env, e.method, e.url,
		e.why, e.hurl, COALESCE(e.request_body, ''), COALESCE(e.replay_of, 0), COALESCE(e.status, 0), `+outcome+from+` WHERE `+where+` ORDER BY e.id`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	type address struct{ env, method, url string }
	type reason struct {
		project string
		place   *place
		why     string
	}
	type same struct {
		project string
		place   *place
		request uint64
	}
	var (
		list      []*attempt
		origins   = map[int64]*origin{}
		addresses = map[address]*place{}
		places    = map[place]*place{}
		byReason  = map[reason]*question{}
		byRequest = map[same]*question{}
		byID      = map[int64]*attempt{}
	)
	for rows.Next() {
		var a attempt
		var from origin
		var to address
		var hurl, body sql.RawBytes
		var replayOf int64
		if err := rows.Scan(&a.id, &a.at, &a.took, &from.id, &from.project, &from.title, &to.env, &to.method, &to.url,
			&a.why, &hurl, &body, &replayOf, &a.status, &a.outcome); err != nil {
			return nil, err
		}
		if a.session = origins[from.id]; a.session == nil {
			a.session = &from
			origins[from.id] = a.session
		}
		if a.place = addresses[to]; a.place == nil {
			p := place{env: to.env, method: to.method, route: Route(to.url)}
			p.resource = Resource(p.route)
			if a.place = places[p]; a.place == nil {
				a.place = &p
				places[p] = a.place
			}
			addresses[to] = a.place
		}

		a.query = strings.Contains(to.url, "?")

		var h maphash.Hash
		h.SetSeed(seed)
		h.WriteString(to.url)
		h.WriteByte(0)
		if len(hurl) > 0 {
			h.Write(withoutComment(hurl))
		} else { // Hurl cannot express it
			h.Write(body)
		}
		why, request := reason{from.project, a.place, a.why}, same{from.project, a.place, h.Sum64()}
		q := byRequest[request]
		if q == nil {
			q = byReason[why]
		}
		if before := byID[replayOf]; q == nil && before != nil && before.place == a.place && before.session.project == from.project {
			q = before.question
		}
		if q == nil {
			q = &question{}
		}
		if byReason[why] == nil {
			byReason[why] = q
		}
		if byRequest[request] == nil {
			byRequest[request] = q
		}
		a.question = q
		if a.outcome != "sending" {
			q.attempts = append(q.attempts, &a)
		}
		byID[a.id] = &a
		list = append(list, &a)
	}
	return list, rows.Err()
}

// withoutComment is Hurl text without the reason above the request.
func withoutComment(hurl []byte) []byte {
	for len(hurl) > 0 && hurl[0] == '#' {
		i := bytes.IndexByte(hurl, '\n')
		if i < 0 {
			return nil
		}
		hurl = hurl[i+1:]
	}
	return hurl
}

// Try is one of the requests that ask the same question.
type Try struct {
	ID         int64  `json:"id"`
	Outcome    string `json:"outcome"`
	Status     int    `json:"status"`
	CreatedAt  int64  `json:"created_at"`
	DurationMS int64  `json:"duration_ms"`
	Why        string `json:"why"`
	SessionID  int64  `json:"session_id"`
	Session    string `json:"session"`
}

// maxTries bounds a list of tries. Only polling gets near it.
const maxTries = 500

// Tries lists the requests of the project that ask what e asks, oldest first,
// and only the newest when there are very many. e is among them, unless it is
// still being sent.
func (s *Store) Tries(e *Exchange) ([]Try, error) {
	list, err := s.attempts("s.project = ? AND e.env = ? AND e.method = ? AND route(e.url) = ?", e.Project, e.Env, e.Method, Route(e.URL))
	if err != nil {
		return nil, err
	}
	tries := []Try{}
	at := slices.IndexFunc(list, func(a *attempt) bool { return a.id == e.ID })
	if at < 0 {
		return tries, nil // deleted meanwhile
	}
	all := list[at].question.attempts
	for _, a := range all[max(0, len(all)-maxTries):] {
		tries = append(tries, Try{a.id, a.outcome, a.status, a.at, a.took, a.why, a.session.id, a.session.title})
	}
	return tries, nil
}

// placeholders is ?,?,? for n values.
func placeholders(n int) string { return "?" + strings.Repeat(",?", n-1) }
