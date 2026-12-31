package store

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

// liveInWords is what is live, one project after the other.
func liveInWords(t *testing.T, s *Store, text string, after time.Duration) string {
	t.Helper()
	var last int64
	if err := s.db.QueryRow("SELECT max(created_at) FROM exchanges").Scan(&last); err != nil {
		t.Fatal(err)
	}
	list, err := s.Live(text, time.UnixMilli(last).Add(after))
	if err != nil {
		t.Fatal(err)
	}
	var out []string
	for _, p := range list {
		line := fmt.Sprintf("%s: %d marks", p.Name, len(p.Marks))
		for _, w := range p.Waiting {
			line += fmt.Sprintf(", waits #%d usually %d of %d", w.Exchange.ID, w.UsualMS, w.LimitMS)
		}
		for _, o := range p.Open {
			line += fmt.Sprintf(", open #%d to #%d x%d again %d", o.Broke.ID, o.Last.ID, o.Tries, len(o.Again))
		}
		for _, f := range p.Fixed {
			line += fmt.Sprintf(", fixed #%d from #%d by #%d", f.Broke.ID, f.Before.ID, f.Exchange.ID)
		}
		out = append(out, line)
	}
	return strings.Join(out, "; ")
}

func TestLive(t *testing.T) {
	ok := func(name string) sent {
		return sent{why: name, method: "GET", url: "http://x/" + name, status: 200, checks: "status == 200", took: 10 * time.Millisecond}
	}
	bad := func(name string) sent {
		return sent{why: name, method: "GET", url: "http://x/" + name, status: 500, checks: "status == 200", failed: true}
	}
	with := func(r sent, change func(*sent)) sent { change(&r); return r }
	later := func(r sent, after time.Duration) sent { r.after = after; return r }
	for _, c := range []struct {
		name, text string
		after      time.Duration
		list       []sent
		want       string
	}{
		{"what waits, and how long it usually takes", "", time.Second, []sent{
			with(ok("a"), func(r *sent) { r.took = 2 * time.Second }), with(ok("a"), func(r *sent) { r.took = 3 * time.Second }), with(ok("a"), func(r *sent) { r.took = 9 * time.Second }),
			with(ok("a"), func(r *sent) { r.status = -1 }), with(ok("new"), func(r *sent) { r.status = -1 }),
		}, "p: 3 marks, waits #4 usually 3000 of 30000, waits #5 usually 0 of 30000"},
		{"how long it broke is no measure", "", time.Second, []sent{
			ok("a"), with(bad("a"), func(r *sent) { r.took = 9 * time.Second }), with(ok("a"), func(r *sent) { r.status = -1 }),
		}, "p: 2 marks, waits #3 usually 10 of 30000, open #2 to #2 x1 again 0"},
		{"broke long ago, and tried again just now", "", time.Second, []sent{bad("a"), later(bad("a"), 5*time.Hour), later(bad("a"), time.Minute)}, "p: 2 marks, open #1 to #3 x3 again 2"},
		{"usual from more than an hour ago", "", time.Second, []sent{with(ok("a"), func(r *sent) { r.took = 2 * time.Second }), later(with(ok("a"), func(r *sent) { r.status = -1 }), 5*time.Hour)}, "p: 0 marks, waits #2 usually 2000 of 30000"},
		{"open, but not tried for an hour", "", time.Second, []sent{bad("a"), later(ok("b"), 2*time.Hour)}, "p: 1 marks"},
		{"fixed a moment ago", "", time.Second, []sent{ok("a"), bad("a"), bad("a"), ok("a"), ok("a")}, "p: 5 marks, fixed #2 from #3 by #4"},
		{"sent side by side, and the one that passed was over first", "", time.Second, []sent{with(bad("a"), func(r *sent) { r.took = 9 * time.Second }), ok("a")}, "p: 2 marks"},
		{"fixed a while ago", "", 3 * time.Minute, []sent{bad("a"), ok("a")}, "p: 0 marks"},
		{"fixed and broken again", "", time.Second, []sent{bad("a"), ok("a"), bad("a")}, "p: 3 marks, open #3 to #3 x1 again 0"},
		{"projects by name, and not the one that sent nothing for an hour", "", time.Second, []sent{
			with(bad("a"), func(r *sent) { r.project, r.session = "old", "o" }), later(with(ok("a"), func(r *sent) { r.project, r.session = "z", "z" }), 2*time.Hour), ok("a"),
		}, "p: 1 marks; z: 1 marks"},
		{"searched for", "b", time.Second, []sent{bad("a"), bad("b"), ok("c"), with(ok("c"), func(r *sent) { r.project, r.session = "q", "q" })}, "p: 1 marks, open #2 to #2 x1 again 0"},
		{"a slow answer counts from when it came", "", 2 * time.Minute, []sent{with(ok("a"), func(r *sent) { r.took = 100 * time.Second }), later(ok("b"), time.Millisecond)}, "p: 1 marks"},
	} {
		if got := liveInWords(t, history(t, c.list), c.text, c.after); got != c.want {
			t.Errorf("%s:\n got %s\nwant %s", c.name, got, c.want)
		}
	}
}

func TestLiveCountsWhatItLeavesOut(t *testing.T) {
	var list []sent
	for i := range maxOpen + 5 {
		list = append(list, sent{why: fmt.Sprint(i), method: "GET", url: fmt.Sprintf("http://x/a?n=%d", i), status: 500, failed: true, checks: "status == 200"})
	}
	s := history(t, list)
	live, err := s.Live("", time.Date(2026, 12, 30, 6, 1, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	if p := live[0]; p.Opened != maxOpen+5 || len(p.Open) != maxOpen || p.Open[0].Last.Why != "5" {
		t.Errorf("%d open, %d given, first %+v", p.Opened, len(p.Open), p.Open[0].Last)
	}
}
