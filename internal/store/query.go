package store

import (
	"cmp"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"
)

// Outcomes, as shown to people and agents. A response counts as failed when a
// check fails or, with no checks, when its status is 400 or above.
const outcome = `CASE
  WHEN e.state = 'sending' THEN 'sending'
  WHEN e.state = 'blocked' THEN 'blocked'
  WHEN e.state IN ('failed','interrupted') THEN 'no_response'
  WHEN EXISTS (SELECT 1 FROM checks c WHERE c.exchange_id = e.id AND NOT c.passed) THEN 'failed'
  WHEN EXISTS (SELECT 1 FROM checks c WHERE c.exchange_id = e.id AND c.kind = 'assert') THEN 'passed'
  WHEN e.status >= 400 THEN 'failed'
  ELSE 'passed' END`

type Exchange struct {
	ID              int64   `json:"id"`
	SessionID       int64   `json:"session_id"`
	Project         string  `json:"project"`
	Session         string  `json:"session"`
	Machine         string  `json:"machine"`
	Agent           string  `json:"agent"`
	RedirectFrom    int64   `json:"redirect_from,omitempty"`
	ReplayOf        int64   `json:"replay_of,omitempty"`
	State           string  `json:"state"`
	Outcome         string  `json:"outcome"`
	Env             string  `json:"env"`
	Why             string  `json:"why"`
	Method          string  `json:"method"`
	URL             string  `json:"url"`
	Resource        string  `json:"resource"`
	Hurl            string  `json:"hurl,omitempty"`
	RequestHeaders  Headers `json:"request_headers,omitempty"`
	RequestHash     string  `json:"request_hash,omitempty"`
	RequestSize     int64   `json:"request_size"`
	Status          int     `json:"status,omitempty"`
	ResponseHeaders Headers `json:"response_headers,omitempty"`
	ResponseHash    string  `json:"response_hash,omitempty"`
	ResponseSize    int64   `json:"response_size"`
	Error           string  `json:"error,omitempty"`
	CreatedAt       int64   `json:"created_at"`
	DurationMS      int64   `json:"duration_ms"`
	Checks          []Check `json:"checks"`
}

const columns = `e.id, e.session_id, s.project, s.title, s.machine, s.agent, COALESCE(e.redirect_from, 0), COALESCE(e.replay_of, 0),
  e.state, ` + outcome + `, e.env, e.why, e.method, e.url, e.hurl, e.request_headers, COALESCE(e.request_body, ''), e.request_size,
  COALESCE(e.status, 0), COALESCE(e.response_headers, '[]'), COALESCE(e.response_body, ''), COALESCE(e.response_size, 0),
  e.error, e.created_at, COALESCE(e.duration_ms, 0)`

const from = ` FROM exchanges e JOIN sessions s ON s.id = e.session_id`

func (s *Store) exchanges(query string, args ...any) ([]*Exchange, error) {
	rows, err := s.db.Query(query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []*Exchange{}
	for rows.Next() {
		e := &Exchange{Checks: []Check{}}
		var reqHeaders, resHeaders string
		if err := rows.Scan(&e.ID, &e.SessionID, &e.Project, &e.Session, &e.Machine, &e.Agent, &e.RedirectFrom, &e.ReplayOf,
			&e.State, &e.Outcome, &e.Env, &e.Why, &e.Method, &e.URL, &e.Hurl, &reqHeaders, &e.RequestHash, &e.RequestSize,
			&e.Status, &resHeaders, &e.ResponseHash, &e.ResponseSize, &e.Error, &e.CreatedAt, &e.DurationMS); err != nil {
			return nil, err
		}
		if err := errors.Join(json.Unmarshal([]byte(reqHeaders), &e.RequestHeaders), json.Unmarshal([]byte(resHeaders), &e.ResponseHeaders)); err != nil {
			return nil, err
		}
		e.Resource = Resource(Route(e.URL))
		list = append(list, e)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()
	return list, s.addChecks(list)
}

func (s *Store) addChecks(list []*Exchange) error {
	if len(list) == 0 {
		return nil
	}
	byID := make(map[int64]*Exchange, len(list))
	args := make([]any, len(list))
	for i, e := range list {
		byID[e.ID], args[i] = e, e.ID
	}
	rows, err := s.db.Query(`SELECT exchange_id, kind, expression, expected, actual, passed FROM checks
		WHERE exchange_id IN (`+placeholders(len(list))+`) ORDER BY exchange_id, position`, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		var c Check
		if err := rows.Scan(&id, &c.Kind, &c.Expression, &c.Expected, &c.Actual, &c.Passed); err != nil {
			return err
		}
		byID[id].Checks = append(byID[id].Checks, c)
	}
	return rows.Err()
}

func (s *Store) Exchange(id int64) (*Exchange, error) {
	list, err := s.exchanges("SELECT "+columns+from+" WHERE e.id = ?", id)
	if err != nil {
		return nil, err
	}
	if len(list) == 0 {
		return nil, ErrNotFound
	}
	return list[0], nil
}

// Filter narrows a list of exchanges. Zero fields match everything.
type Filter struct {
	Project   string
	SessionID int64
	Session   string
	Method    string
	Route     string // as Route gives it
	Outcome   []string
	From, To  int64 // the first and last ID
	Host      string
	Text      string // in the URL, reason or a body
	Since     time.Time
	Within    time.Duration // still being sent, or finished no longer ago than this
	Limit     int
}

const textMatch = `(e.url LIKE ? ESCAPE '\' OR e.why LIKE ? ESCAPE '\' OR EXISTS (SELECT 1 FROM bodies b
  WHERE b.hash IN (e.request_body, e.response_body) AND CAST(b.content AS TEXT) LIKE ? ESCAPE '\'))`

// where is the condition for the exchanges e and sessions s that match.
func (f Filter) where() (string, []any) {
	where, args := []string{"1"}, []any{}
	add := func(cond string, values ...any) {
		where = append(where, cond)
		args = append(args, values...)
	}
	if f.Project != "" {
		add("s.project = ?", f.Project)
	}
	if f.SessionID != 0 {
		add("e.session_id = ?", f.SessionID)
	}
	if f.Session != "" {
		add("s.title = ?", f.Session)
	}
	if f.Method != "" {
		add("e.method = ?", f.Method)
	}
	if f.Route != "" {
		add("route(e.url) = ?", f.Route)
	}
	if len(f.Outcome) > 0 {
		values := make([]any, len(f.Outcome))
		for i, o := range f.Outcome {
			values[i] = o
		}
		add(outcome+" IN ("+placeholders(len(values))+")", values...)
	}
	if f.From != 0 {
		add("e.id >= ?", f.From)
	}
	if f.To != 0 {
		add("e.id <= ?", f.To)
	}
	if f.Host != "" {
		add("e.host = ?", f.Host)
	}
	if f.Text != "" {
		q := like(f.Text)
		add(textMatch, q, q, q)
	}
	if !f.Since.IsZero() {
		add("e.created_at >= ?", f.Since.UnixMilli())
	}
	if f.Within != 0 {
		// When an interrupted request ended is not known, only when it was given up at the latest.
		since := time.Now().Add(-f.Within)
		add(`(e.state = 'sending' OR e.created_at >= ? AND
			CASE e.state WHEN 'interrupted' THEN e.expires_at ELSE e.created_at + COALESCE(e.duration_ms, 0) END >= ?)`,
			since.Add(-MaxSend-time.Minute).UnixMilli(), since.UnixMilli())
	}
	return strings.Join(where, " AND "), args
}

func (s *Store) Exchanges(f Filter) ([]*Exchange, error) {
	where, args := f.where()
	return s.exchanges("SELECT "+columns+from+" WHERE "+where+" ORDER BY e.id DESC LIMIT ?", append(args, f.Limit)...)
}

func (s *Store) Body(hash string) ([]byte, error) {
	if hash == "" {
		return nil, nil
	}
	var b []byte
	err := s.db.QueryRow("SELECT content FROM bodies WHERE hash = ?", hash).Scan(&b)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	return b, err
}

type Session struct {
	ID         int64    `json:"id"`
	Project    string   `json:"project"`
	Machine    string   `json:"machine"`
	Directory  string   `json:"directory"`
	Title      string   `json:"title"`
	Agent      string   `json:"agent"`
	Pinned     bool     `json:"pinned"`
	StartedAt  int64    `json:"started_at"`
	LastAt     int64    `json:"last_at"`
	Envs       []string `json:"envs"`
	Total      int      `json:"total"`
	Passed     int      `json:"passed"`
	Failed     int      `json:"failed"`
	NoResponse int      `json:"no_response"`
	Blocked    int      `json:"blocked"`
	Sending    int      `json:"sending"`
	// Open counts the questions last asked here that are not answered as expected.
	Open      int     `json:"open"`
	Resources []*Used `json:"resources"` // in order of first use
}

// Used is a resource that a session sent requests to.
type Used struct {
	Name string `json:"name"`
	Open string `json:"open,omitempty"` // the worst outcome of its open questions
}

// Sessions lists sessions, most recently used first. text keeps those whose
// title, project or requests match.
func (s *Store) Sessions(text string) ([]*Session, error) {
	where, args := "1", []any{}
	if text != "" {
		q := like(text)
		where = `(s.title LIKE ? ESCAPE '\' OR s.project LIKE ? ESCAPE '\' OR EXISTS (SELECT 1 FROM exchanges e WHERE e.session_id = s.id AND ` + textMatch + `))`
		args = []any{q, q, q, q, q}
	}
	rows, err := s.db.Query(`SELECT s.id, s.project, s.machine, s.directory, s.title, s.agent, s.pinned, s.created_at FROM sessions s WHERE `+where, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list, byID := []*Session{}, map[int64]*Session{}
	for rows.Next() {
		x := &Session{Envs: []string{}, Resources: []*Used{}}
		if err := rows.Scan(&x.ID, &x.Project, &x.Machine, &x.Directory, &x.Title, &x.Agent, &x.Pinned, &x.StartedAt); err != nil {
			return nil, err
		}
		x.LastAt = x.StartedAt
		list, byID[x.ID] = append(list, x), x
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()

	all, err := s.attempts("1")
	if err != nil {
		return nil, err
	}
	type use struct {
		session  *Session
		resource string
	}
	used := map[use]*Used{}
	for _, a := range all {
		x := byID[a.session.id]
		if x == nil {
			continue
		}
		if x.Total == 0 {
			x.StartedAt, x.LastAt = a.at, a.at
		}
		x.Total++
		x.StartedAt, x.LastAt = min(x.StartedAt, a.at), max(x.LastAt, a.at)
		if !slices.Contains(x.Envs, a.place.env) {
			x.Envs = append(x.Envs, a.place.env)
		}
		r := used[use{x, a.place.resource}]
		if r == nil {
			r = &Used{Name: a.place.resource}
			used[use{x, a.place.resource}] = r
			x.Resources = append(x.Resources, r)
		}
		switch a.outcome {
		case "passed":
			x.Passed++
		case "failed":
			x.Failed++
		case "no_response":
			x.NoResponse++
		case "blocked":
			x.Blocked++
		case "sending":
			x.Sending++
			continue
		}
		if !a.passed() && a == a.question.last() {
			x.Open++
			if severity[a.outcome] > severity[r.Open] {
				r.Open = a.outcome
			}
		}
	}
	slices.SortFunc(list, func(a, b *Session) int { return cmp.Or(cmp.Compare(b.LastAt, a.LastAt), cmp.Compare(b.ID, a.ID)) })
	return list, nil
}
