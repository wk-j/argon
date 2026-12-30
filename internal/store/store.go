// Package store keeps every request and response in SQLite.
package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	_ "modernc.org/sqlite"
)

const schema = `
CREATE TABLE sessions (
  id         INTEGER PRIMARY KEY,
  project    TEXT NOT NULL,
  machine    TEXT NOT NULL,
  directory  TEXT NOT NULL,
  title      TEXT NOT NULL,
  agent      TEXT NOT NULL,
  pinned     INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE (machine, directory, title)
);
CREATE TABLE bodies (
  hash    TEXT PRIMARY KEY,
  content BLOB NOT NULL
);
CREATE TABLE exchanges (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id       INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  redirect_from    INTEGER REFERENCES exchanges(id) ON DELETE SET NULL,
  replay_of        INTEGER REFERENCES exchanges(id) ON DELETE SET NULL,
  state            TEXT NOT NULL CHECK (state IN ('blocked','sending','done','failed','interrupted')),
  pid              INTEGER NOT NULL,
  env              TEXT NOT NULL,
  why              TEXT NOT NULL,
  method           TEXT NOT NULL,
  url              TEXT NOT NULL,
  host             TEXT NOT NULL,
  hurl             TEXT NOT NULL,
  request_headers  TEXT NOT NULL,
  request_body     TEXT REFERENCES bodies(hash),
  request_size     INTEGER NOT NULL,
  status           INTEGER,
  response_headers TEXT,
  response_body    TEXT REFERENCES bodies(hash),
  response_size    INTEGER,
  error            TEXT NOT NULL DEFAULT '',
  created_at       INTEGER NOT NULL,
  expires_at       INTEGER NOT NULL,
  duration_ms      INTEGER
);
CREATE INDEX exchanges_session ON exchanges(session_id, id);
CREATE INDEX exchanges_created ON exchanges(created_at);
CREATE INDEX exchanges_target ON exchanges(url, method, id);
CREATE INDEX exchanges_sending ON exchanges(id) WHERE state = 'sending';
CREATE INDEX exchanges_redirect ON exchanges(redirect_from) WHERE redirect_from IS NOT NULL;
CREATE INDEX exchanges_replay ON exchanges(replay_of) WHERE replay_of IS NOT NULL;
CREATE INDEX exchanges_request_body ON exchanges(request_body) WHERE request_body IS NOT NULL;
CREATE INDEX exchanges_response_body ON exchanges(response_body) WHERE response_body IS NOT NULL;
CREATE TABLE checks (
  exchange_id INTEGER NOT NULL REFERENCES exchanges(id) ON DELETE CASCADE,
  position    INTEGER NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('assert','capture')),
  expression  TEXT NOT NULL,
  expected    TEXT NOT NULL,
  actual      TEXT NOT NULL,
  passed      INTEGER NOT NULL,
  PRIMARY KEY (exchange_id, position)
) WITHOUT ROWID;
PRAGMA user_version = 1;
`

// MaxSend is the longest a request may take.
const MaxSend = 10 * time.Minute

// History is where exchanges are kept: a database on this machine, or an argon
// server.
type History interface {
	// Begin records a request before it is sent.
	Begin(*Request) (id int64, err error)
	// Finish records what came back.
	Finish(id int64, o *Outcome) (*Exchange, error)
	Exchange(id int64) (*Exchange, error)
	// Exchanges lists the newest matches, newest first.
	Exchanges(Filter) ([]*Exchange, error)
	Body(hash string) ([]byte, error)
}

// Store is the database.
type Store struct{ db *sql.DB }

var _ History = (*Store)(nil)

// Open opens, and on first use creates, the database in dir.
func Open(dir string) (*Store, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	file := filepath.Join(dir, "argon.db")
	f, err := os.OpenFile(file, os.O_CREATE, 0o600) // SQLite gives its -wal and -shm files the same mode
	if err != nil {
		return nil, err
	}
	f.Close()
	// Creating the database and switching it to WAL do not wait for other
	// processes as later writes do, so processes take turns opening it.
	lock, err := os.OpenFile(file+".lock", os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	defer lock.Close() // also releases the lock
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX); err != nil {
		return nil, err
	}
	dsn := (&url.URL{Scheme: "file", Path: file, RawQuery: url.Values{
		"_pragma": {"busy_timeout(10000)", "foreign_keys(1)", "synchronous(NORMAL)"},
		"_txlock": {"immediate"},
	}.Encode()}).String()
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	s := &Store{db}
	if err := s.migrate(); err != nil {
		db.Close()
		return nil, fmt.Errorf("%s: %w", file, err)
	}
	return s, nil
}

func (s *Store) Close() error { return s.db.Close() }

func (s *Store) migrate() error {
	// The database remembers this mode, so other connections need not ask for it.
	var mode string
	if err := s.db.QueryRow("PRAGMA journal_mode = WAL").Scan(&mode); err != nil {
		return err
	}
	if mode != "wal" {
		return fmt.Errorf("SQLite could not use WAL here, only %q", mode)
	}
	return s.write(func(tx *sql.Tx) error {
		var version int
		if err := tx.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
			return err
		}
		switch version {
		case 0:
			_, err := tx.Exec(schema)
			return err
		case 1:
			return nil
		}
		return errors.New("the database was made by a newer argon")
	})
}

func (s *Store) write(fn func(*sql.Tx) error) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := fn(tx); err != nil {
		return err
	}
	return tx.Commit()
}

// Headers keep duplicates.
type Headers [][2]string

func (h Headers) text() string {
	if h == nil {
		h = Headers{}
	}
	out, _ := json.Marshal(h)
	return string(out)
}

type Check struct {
	Kind       string `json:"kind"` // "assert" or "capture"
	Expression string `json:"expression"`
	Expected   string `json:"expected"`
	Actual     string `json:"actual"`
	Passed     bool   `json:"passed"`
}

// SessionRef names the session a request belongs to. The first request of a
// session creates it.
type SessionRef struct {
	Project   string `json:"project"`
	Machine   string `json:"machine"`
	Directory string `json:"directory"`
	Title     string `json:"title"`
	Agent     string `json:"agent"`
}

// Request is what is known before anything is sent. All text is redacted.
type Request struct {
	Session      SessionRef    `json:"session"`
	RedirectFrom int64         `json:"redirect_from,omitempty"`
	ReplayOf     int64         `json:"replay_of,omitempty"`
	Env          string        `json:"env"`
	Why          string        `json:"why"`
	Method       string        `json:"method"`
	URL          string        `json:"url"`
	Host         string        `json:"host"`
	Hurl         string        `json:"hurl"`
	Headers      Headers       `json:"headers"`
	Body         []byte        `json:"body,omitempty"`
	Size         int64         `json:"size"`
	Blocked      string        `json:"blocked,omitempty"` // why it was not sent, if it was not
	Timeout      time.Duration `json:"timeout"`
	PID          int           `json:"-"` // the sending process, when it is on this machine
}

// Outcome is what is known afterwards. All text is redacted.
type Outcome struct {
	State    string        `json:"state"` // "done", "failed" or "interrupted"
	Error    string        `json:"error,omitempty"`
	Status   int           `json:"status,omitempty"`
	Headers  Headers       `json:"headers"`
	Body     []byte        `json:"body,omitempty"`
	Size     int64         `json:"size"`
	Duration time.Duration `json:"duration"`
	Checks   []Check       `json:"checks,omitempty"`
}

func putBody(tx *sql.Tx, body []byte) (any, error) {
	if len(body) == 0 {
		return nil, nil
	}
	sum := sha256.Sum256(body)
	hash := hex.EncodeToString(sum[:])
	_, err := tx.Exec("INSERT INTO bodies (hash, content) VALUES (?, ?) ON CONFLICT DO NOTHING", hash, body)
	return hash, err
}

func null[T comparable](v T) any {
	var zero T
	if v == zero {
		return nil
	}
	return v
}

func (s *Store) Begin(r *Request) (id int64, err error) {
	err = s.write(func(tx *sql.Tx) error {
		now := time.Now()
		if _, err := tx.Exec(`INSERT INTO sessions (project, machine, directory, title, agent, created_at) VALUES (?,?,?,?,?,?)
			ON CONFLICT (machine, directory, title) DO UPDATE SET project = excluded.project,
			agent = CASE excluded.agent WHEN '' THEN agent ELSE excluded.agent END`,
			r.Session.Project, r.Session.Machine, r.Session.Directory, r.Session.Title, r.Session.Agent, now.UnixMilli()); err != nil {
			return err
		}
		var session int64
		if err := tx.QueryRow("SELECT id FROM sessions WHERE machine = ? AND directory = ? AND title = ?",
			r.Session.Machine, r.Session.Directory, r.Session.Title).Scan(&session); err != nil {
			return err
		}
		body, err := putBody(tx, r.Body)
		if err != nil {
			return err
		}
		state := "sending"
		if r.Blocked != "" {
			state = "blocked"
		}
		res, err := tx.Exec(`INSERT INTO exchanges (session_id, redirect_from, replay_of, state, pid, env, why, method, url, host,
			hurl, request_headers, request_body, request_size, error, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
			session, null(r.RedirectFrom), null(r.ReplayOf), state, r.PID, r.Env, r.Why, r.Method, r.URL, r.Host,
			r.Hurl, r.Headers.text(), body, r.Size, r.Blocked, now.UnixMilli(), now.Add(min(r.Timeout, MaxSend)+time.Minute).UnixMilli())
		if err != nil {
			return err
		}
		id, err = res.LastInsertId()
		return err
	})
	return id, err
}

// ErrFinished means an exchange already has its result.
var ErrFinished = errors.New("this request already has a result")

func (s *Store) Finish(id int64, o *Outcome) (*Exchange, error) {
	err := s.write(func(tx *sql.Tx) error {
		body, err := putBody(tx, o.Body)
		if err != nil {
			return err
		}
		var headers, size any
		if o.Status != 0 {
			headers, size = o.Headers.text(), o.Size
		}
		// A request given up on may still finish, for example after a laptop slept.
		err = affected(tx.Exec(`UPDATE exchanges SET state = ?, error = ?, status = ?, response_headers = ?, response_body = ?,
			response_size = ?, duration_ms = ? WHERE id = ? AND state IN ('sending', 'interrupted')`,
			o.State, o.Error, null(o.Status), headers, body, size, o.Duration.Milliseconds(), id))
		if errors.Is(err, ErrNotFound) {
			var exists bool
			if err := tx.QueryRow("SELECT EXISTS (SELECT 1 FROM exchanges WHERE id = ?)", id).Scan(&exists); err != nil {
				return err
			}
			if exists {
				return ErrFinished
			}
		}
		if err != nil {
			return err
		}
		for i, c := range o.Checks {
			if _, err := tx.Exec("INSERT INTO checks VALUES (?,?,?,?,?,?,?)", id, i, c.Kind, c.Expression, c.Expected, c.Actual, c.Passed); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return s.Exchange(id)
}

// Recover marks requests that will not finish: their argon process on this
// machine is gone, or they are past the time they were allowed.
func (s *Store) Recover() error {
	rows, err := s.db.Query("SELECT id, pid, expires_at FROM exchanges WHERE state = 'sending'")
	if err != nil {
		return err
	}
	defer rows.Close()
	var dead []int64
	for rows.Next() {
		var id, expires int64
		var pid int
		if err := rows.Scan(&id, &pid, &expires); err != nil {
			return err
		}
		if pid != 0 && errors.Is(syscall.Kill(pid, 0), syscall.ESRCH) || time.Now().UnixMilli() > expires {
			dead = append(dead, id)
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	rows.Close()
	for _, id := range dead {
		if _, err := s.db.Exec("UPDATE exchanges SET state = 'interrupted', error = 'argon stopped before the response arrived' WHERE id = ? AND state = 'sending'", id); err != nil {
			return err
		}
	}
	return nil
}

// Prune deletes exchanges made before cutoff, except in pinned sessions.
func (s *Store) Prune(cutoff time.Time) (deleted int64, err error) {
	err = s.write(func(tx *sql.Tx) error {
		res, err := tx.Exec(`DELETE FROM exchanges WHERE created_at < ? AND session_id NOT IN (SELECT id FROM sessions WHERE pinned)`, cutoff.UnixMilli())
		if err != nil {
			return err
		}
		if deleted, err = res.RowsAffected(); err != nil || deleted == 0 {
			return err
		}
		if _, err := tx.Exec(`DELETE FROM sessions WHERE NOT pinned AND created_at < ? AND NOT EXISTS (SELECT 1 FROM exchanges WHERE session_id = sessions.id)`, cutoff.UnixMilli()); err != nil {
			return err
		}
		return dropBodies(tx)
	})
	return deleted, err
}

func dropBodies(tx *sql.Tx) error {
	_, err := tx.Exec(`DELETE FROM bodies WHERE NOT EXISTS (SELECT 1 FROM exchanges WHERE request_body = hash)
		AND NOT EXISTS (SELECT 1 FROM exchanges WHERE response_body = hash)`)
	return err
}

// ErrNotFound means there is no such session or exchange.
var ErrNotFound = errors.New("not found")

func affected(res sql.Result, err error) error {
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil || n == 0 {
		return errors.Join(err, ErrNotFound)
	}
	return nil
}

func (s *Store) Pin(session int64, pinned bool) error {
	return affected(s.db.Exec("UPDATE sessions SET pinned = ? WHERE id = ?", pinned, session))
}

// ErrBusy means a session still has a request in flight.
var ErrBusy = errors.New("a request in this session is still being sent")

func (s *Store) DeleteSession(id int64) error {
	return s.write(func(tx *sql.Tx) error {
		var busy bool
		if err := tx.QueryRow("SELECT EXISTS (SELECT 1 FROM exchanges WHERE session_id = ? AND state = 'sending')", id).Scan(&busy); err != nil {
			return err
		}
		if busy {
			return ErrBusy
		}
		if err := affected(tx.Exec("DELETE FROM sessions WHERE id = ?", id)); err != nil {
			return err
		}
		return dropBodies(tx)
	})
}

// Watch calls poll at every interval, saying whether another connection has
// written since the last time, until ctx ends or poll fails.
func (s *Store) Watch(ctx context.Context, every time.Duration, poll func(changed bool) error) error {
	conn, err := s.db.Conn(ctx) // data_version only makes sense on one connection
	if err != nil {
		return err
	}
	defer conn.Close()
	last := int64(-1)
	tick := time.NewTicker(every)
	defer tick.Stop()
	for {
		var version int64
		if err := conn.QueryRowContext(ctx, "PRAGMA data_version").Scan(&version); err != nil {
			return err
		}
		if err := poll(last != -1 && version != last); err != nil {
			return err
		}
		last = version
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-tick.C:
		}
	}
}

func like(s string) string {
	return "%" + strings.NewReplacer(`\`, `\\`, "%", `\%`, "_", `\_`).Replace(s) + "%"
}
