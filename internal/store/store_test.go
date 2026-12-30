package store

import (
	"errors"
	"testing"
	"time"
)

func TestPruneKeepsPinnedAndNewer(t *testing.T) {
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	add := func(title string, age time.Duration) (session, id int64) {
		id, err := s.Begin(&Request{Session: SessionRef{Project: "p", Title: title}, Method: "GET", URL: "http://x/" + title, Body: []byte(title)})
		if err != nil {
			t.Fatal(err)
		}
		ex, err := s.Finish(id, &Outcome{State: "done", Status: 200})
		if err != nil {
			t.Fatal(err)
		}
		session = ex.SessionID
		at := time.Now().Add(-age).UnixMilli()
		s.db.Exec("UPDATE exchanges SET created_at = ? WHERE id = ?", at, id)
		s.db.Exec("UPDATE sessions SET created_at = ? WHERE id = ?", at, session)
		return session, id
	}
	_, old := add("old", 40*24*time.Hour)
	pinned, kept := add("pinned", 40*24*time.Hour)
	_, fresh := add("fresh", time.Hour)
	if err := s.Pin(pinned, true); err != nil {
		t.Fatal(err)
	}
	if n, err := s.Prune(time.Now().AddDate(0, 0, -30)); n != 1 || err != nil {
		t.Fatalf("deleted %d, %v", n, err)
	}
	if _, err := s.Exchange(old); !errors.Is(err, ErrNotFound) {
		t.Error("the old request is still there")
	}
	for _, id := range []int64{kept, fresh} {
		if _, err := s.Exchange(id); err != nil {
			t.Error(err)
		}
	}
	var bodies, sessions int
	s.db.QueryRow("SELECT (SELECT COUNT(*) FROM bodies), (SELECT COUNT(*) FROM sessions)").Scan(&bodies, &sessions)
	if bodies != 2 || sessions != 2 {
		t.Errorf("%d bodies and %d sessions left, want 2 and 2", bodies, sessions)
	}
}

func TestRequestsFromOtherMachinesExpire(t *testing.T) {
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	begin := func(timeout time.Duration) int64 {
		id, err := s.Begin(&Request{Session: SessionRef{Project: "p", Title: "t"}, Method: "GET", URL: "http://x/", Timeout: timeout})
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	state := func(id int64) string {
		if err := s.Recover(); err != nil {
			t.Fatal(err)
		}
		ex, err := s.Exchange(id)
		if err != nil {
			t.Fatal(err)
		}
		return ex.State
	}
	waiting, over := begin(time.Minute), begin(-2*time.Minute)
	if got := state(waiting); got != "sending" {
		t.Errorf("a request in time is %s", got)
	}
	if got := state(over); got != "interrupted" {
		t.Errorf("a request past its time is %s", got)
	}
	if ex, err := s.Finish(over, &Outcome{State: "done", Status: 200}); err != nil || ex.State != "done" {
		t.Errorf("a late result must still count: %v %v", ex, err)
	}
	if _, err := s.Finish(over, &Outcome{State: "failed"}); !errors.Is(err, ErrFinished) {
		t.Errorf("a result must not be overwritten: %v", err)
	}
	if _, err := s.Finish(999, &Outcome{State: "done"}); !errors.Is(err, ErrNotFound) {
		t.Errorf("unknown: %v", err)
	}
}
