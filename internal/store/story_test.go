package store

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

// sent is a request and what came back.
type sent struct {
	session, env, why, method, url, checks string
	status                                 int // 0 for no response, -1 while it is being sent
	failed                                 bool
	project                                string
	took                                   time.Duration
	after                                  time.Duration // since the one before
	replayOf                               int64
}

// history records requests one after the other, one second apart unless they
// say otherwise.
func history(t *testing.T, list []sent) *Store {
	t.Helper()
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	at := time.Date(2026, 12, 30, 6, 0, 0, 0, time.UTC)
	for _, r := range list {
		if r.session == "" {
			r.session = "s"
		}
		if r.project == "" {
			r.project = "p"
		}
		if r.after == 0 {
			r.after = time.Second
		}
		at = at.Add(r.after)
		hurl := fmt.Sprintf("# %s\n%s %s\nHTTP *\n[Asserts]\n%s\n", r.why, r.method, r.url, r.checks)
		id, err := s.Begin(&Request{Session: SessionRef{Project: r.project, Title: r.session}, Env: r.env, Why: r.why, Method: r.method, URL: r.url, Hurl: hurl, ReplayOf: r.replayOf, Timeout: 30 * time.Second})
		if err != nil {
			t.Fatal(err)
		}
		if r.status >= 0 {
			o := &Outcome{State: "done", Status: r.status, Duration: r.took, Checks: []Check{{Kind: "assert", Expression: r.checks, Passed: !r.failed}}}
			if r.status == 0 {
				o.State, o.Checks = "failed", nil
			}
			if _, err := s.Finish(id, o); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := s.db.Exec("UPDATE exchanges SET expires_at = expires_at - created_at + ?, created_at = ? WHERE id = ?", at.UnixMilli(), at.UnixMilli(), id); err != nil {
			t.Fatal(err)
		}
	}
	return s
}

// inWords is a story as text, one item in a line.
func inWords(t *testing.T, s *Store, session int64) string {
	t.Helper()
	story, err := s.Story("p", session)
	if err != nil {
		t.Fatal(err)
	}
	var lines []string
	for _, i := range story.Items {
		line := i.Kind
		switch i.Kind {
		case itemRun:
			line += fmt.Sprintf(" %d #%d-%d", i.Count, i.First, i.Last)
		case itemBroke:
			line += fmt.Sprintf(" #%d +%d", i.Exchange.ID, i.Tries)
			if i.Open {
				line += " open"
			}
			if i.Later != nil {
				line += fmt.Sprintf(" later #%d", i.Later.ID)
			}
			if i.Times > 0 {
				line += fmt.Sprintf(" %d times", i.Times)
			}
		case itemFixed:
			line += fmt.Sprintf(" #%d from #%d +%d", i.Exchange.ID, i.Before.ID, i.Tries)
		}
		lines = append(lines, line)
	}
	return strings.Join(lines, ", ")
}

func TestStory(t *testing.T) {
	ok := func(why, url string) sent {
		return sent{why: why, method: "GET", url: url, status: 200, checks: "status == 200"}
	}
	bad := func(why, url string) sent {
		return sent{why: why, method: "GET", url: url, status: 500, checks: "status == 200", failed: true}
	}
	with := func(r sent, change func(*sent)) sent { change(&r); return r }
	for _, c := range []struct {
		name    string
		session int64
		list    []sent
		want    string
	}{
		{"a fix, and the runs around it", 0, []sent{
			ok("a", "http://x/a"), ok("b", "http://x/b"), bad("order", "http://x/orders/1"), bad("order", "http://x/orders/1"), ok("a", "http://x/a"), ok("order", "http://x/orders/1"), ok("b", "http://x/b"),
		}, "run 2 #1-2, broke #3 +1, run 1 #5-5, fixed #6 from #4 +1, run 1 #7-7"},
		{"the same reason with a new order each time", 0, []sent{bad("order", "http://x/orders/1"), ok("order", "http://x/orders/2")}, "broke #1 +0, fixed #2 from #1 +0"},
		{"other words after the fix", 0, []sent{bad("order", "http://x/orders/1"), ok("order, after the fix", "http://x/orders/1")}, "broke #1 +0, fixed #2 from #1 +0"},
		{"the same URL with another expectation is another question", 0, []sent{
			with(bad("without a token", "http://x/me"), func(r *sent) { r.status, r.checks = 200, "status == 401" }), ok("with a token", "http://x/me"),
		}, "broke #1 +0 open, run 1 #2-2"},
		{"a replay in other words with other checks", 0, []sent{
			bad("order", "http://x/orders/1"), with(ok("again", "http://x/orders/1"), func(r *sent) { r.checks, r.replayOf = "status < 300", 1 }),
		}, "broke #1 +0, fixed #2 from #1 +0"},
		{"each environment has its own answer", 0, []sent{
			with(bad("order", "http://x/orders/1"), func(r *sent) { r.env = "prod" }), with(ok("order", "http://x/orders/1"), func(r *sent) { r.env = "dev" }),
		}, "broke #1 +0 open, run 1 #2-2"},
		{"a replay in another environment proves nothing about this one", 0, []sent{
			with(bad("order", "http://x/orders/1"), func(r *sent) { r.env = "prod" }), with(ok("order", "http://x/orders/1"), func(r *sent) { r.env, r.replayOf = "dev", 1 }),
		}, "broke #1 +0 open, run 1 #2-2"},
		{"one that comes and goes is told once", 0, []sent{
			bad("a", "http://x/a"), ok("a", "http://x/a"), bad("a", "http://x/a"), ok("a", "http://x/a"), bad("a", "http://x/a"), ok("a", "http://x/a"),
		}, "broke #1 +2 3 times, run 2 #2-4, fixed #6 from #5 +2"},
		{"fixed in another session", 1, []sent{bad("a", "http://x/a"), with(ok("a", "http://x/a"), func(r *sent) { r.session = "next" })}, "broke #1 +0 later #2"},
		{"broke in another session", 2, []sent{bad("a", "http://x/a"), with(ok("a", "http://x/a"), func(r *sent) { r.session = "next" })}, "fixed #2 from #1 +0"},
		{"fixed elsewhere and broken again there", 1, []sent{
			bad("a", "http://x/a"), with(ok("a", "http://x/a"), func(r *sent) { r.session = "next" }), with(bad("a", "http://x/a"), func(r *sent) { r.session = "next" }),
		}, "broke #1 +0 open"},
		{"no answer yet", 0, []sent{bad("a", "http://x/a"), with(ok("a", "http://x/a"), func(r *sent) { r.status = -1 })}, "broke #1 +0 open"},
	} {
		if got := inWords(t, history(t, c.list), c.session); got != c.want {
			t.Errorf("%s:\n got %s\nwant %s", c.name, got, c.want)
		}
	}
}

func TestAStoryNeverLosesWhatIsOpen(t *testing.T) {
	list := []sent{{why: "open", method: "GET", url: "http://x/open", status: 500, failed: true, checks: "status == 200"}}
	for i := range maxItems {
		why, url := fmt.Sprint(i), fmt.Sprintf("http://x/a?n=%d", i)
		list = append(list, sent{why: why, method: "GET", url: url, status: 500, failed: true, checks: "status == 200"}, sent{why: why, method: "GET", url: url, status: 200, checks: "status == 200"})
	}
	story, err := history(t, list).Story("p", 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(story.Items) != maxItems+1 || story.Skipped != maxItems || !story.Items[0].Open {
		t.Errorf("%d items, %d left out, first %+v", len(story.Items), story.Skipped, story.Items[0])
	}
}

func TestSessionsKnowWhatIsStillOpen(t *testing.T) {
	bad := sent{why: "a", method: "GET", url: "http://x/v1/a/1", status: 500, failed: true, checks: "status == 200"}
	silent := sent{why: "b", method: "GET", url: "http://x/v1/b", status: 0}
	fixed := sent{session: "next", why: "a", method: "GET", url: "http://x/v1/a/1", status: 200, checks: "status == 200"}
	list, err := history(t, []sent{bad, silent, fixed}).Sessions("")
	if err != nil || len(list) != 2 {
		t.Fatalf("%d sessions, %v", len(list), err)
	}
	next, first := list[0], list[1]
	if next.Open != 0 || next.Total != 1 || first.Open != 1 || first.Failed != 1 || first.NoResponse != 1 {
		t.Errorf("next %+v\nfirst %+v", next, first)
	}
	if r := first.Resources; len(r) != 2 || r[0].Name != "/v1/a" || r[0].Open != "" || r[1].Open != "no_response" {
		t.Errorf("resources %+v %+v", r[0], r[1])
	}
}

func TestTimeline(t *testing.T) {
	get := func(name string, status int, after time.Duration) sent {
		return sent{why: name, method: "GET", url: "http://x/" + name, status: status, failed: status == 500, checks: "status == 200", after: after}
	}
	s := history(t, []sent{
		get("new", 500, 0), // never passed, so it did not break
		get("a", 200, 0), get("b", 200, 0), get("c", 200, 0), get("d", 200, 0),
		get("a", 500, 8*time.Hour), get("b", 0, 30*time.Second), get("c", 200, 0),
		get("d", 500, 5*time.Minute), // much later than the others
	})
	line, err := s.Timeline("p", 0, "", "")
	if err != nil {
		t.Fatal(err)
	}
	if len(line.Stretches) != 2 {
		t.Fatalf("the night must be left out: %+v", line.Stretches)
	}
	last := line.Stretches[1]
	if last.Column+last.Columns != line.Columns {
		t.Errorf("the stretches must fill the columns: %+v", last)
	}
	for _, r := range line.Rows {
		for i, c := range r.Cells {
			if c.Column < 0 || c.Column >= line.Columns || i > 0 && c.Column <= r.Cells[i-1].Column {
				t.Errorf("%s: cell %+v", r.Resource, c)
			}
		}
	}
	if x := line.Together; x == nil || x.ID != 6 || x.Resources != 2 || x.Column < last.Column {
		t.Errorf("a and b broke together: %+v", x)
	}
	if len(line.Troubles) != 4 || line.Rows[line.Troubles[2].Row].Resource != "/b" {
		t.Errorf("troubles %+v", line.Troubles)
	}
	if line, err := s.Timeline("p", 99, "", ""); err != nil || len(line.Rows) != 0 {
		t.Errorf("an empty session: %+v %v", line, err)
	}
	if line, err := history(t, []sent{get("a", 200, 0)}).Timeline("p", 0, "", ""); err != nil || line.Stretches[0].Columns != line.Columns {
		t.Errorf("one request: %+v %v", line.Stretches[0], err)
	}
}

func TestTimelineOfAnEndpoint(t *testing.T) {
	s := history(t, []sent{
		{why: "list", method: "GET", url: "http://x/orders", status: 500, failed: true},
		{why: "read", method: "GET", url: "http://x/orders/1", status: 200},
		{why: "remove", method: "DELETE", url: "http://x/orders/1", status: 500, failed: true},
		{why: "read", method: "GET", url: "http://x/orders/2?full=1", status: 500, failed: true, after: 8 * time.Hour},
		{session: "other", why: "read", method: "GET", url: "http://x/orders/3", status: 200},
		{project: "q", session: "elsewhere", why: "read", method: "GET", url: "http://x/orders/4", status: 500, failed: true},
	})
	line, err := s.Timeline("p", 0, "GET", "/orders/{id}")
	if err != nil {
		t.Fatal(err)
	}
	if len(line.Rows) != 1 || line.Rows[0].Total != 3 || line.Rows[0].Failed != 1 {
		t.Fatalf("only the three that read an order: %d rows, the first %+v", len(line.Rows), line.Rows[0])
	}
	if len(line.Troubles) != 1 || line.Troubles[0].ID != 4 || line.Troubles[0].Row != 0 {
		t.Errorf("troubles %+v", line.Troubles)
	}
	read, err := s.Exchange(2)
	if err != nil {
		t.Fatal(err)
	}
	if line.Stretches[0].From != read.CreatedAt {
		t.Errorf("the clock must start with the endpoint's first request: %+v", line.Stretches[0])
	}
	if line, err := s.Timeline("p", read.SessionID, "GET", "/orders/{id}"); err != nil || len(line.Rows) != 1 || line.Rows[0].Total != 2 {
		t.Errorf("of one session: %+v %v", line, err)
	}
	if line, err := s.Timeline("p", 0, "PUT", "/orders/{id}"); err != nil || len(line.Rows) != 0 {
		t.Errorf("an endpoint without requests: %+v %v", line, err)
	}
}
