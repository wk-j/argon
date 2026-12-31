package store

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

var reportStart = time.Date(2026, 12, 30, 6, 0, 0, 0, time.UTC) // of history()

// reportInWords covers the time from after the start of the history on.
func reportInWords(t *testing.T, s *Store, after, length time.Duration) string {
	t.Helper()
	from := reportStart.Add(after)
	r, err := s.Report("p", from.UnixMilli(), from.Add(length).UnixMilli())
	if err != nil {
		t.Fatal(err)
	}
	if r.Now.Requests > 0 && r.Now.Resources == 0 {
		return "requests to no resource"
	}
	out := []string{fmt.Sprintf("%d asked, broke %d, fixed %d in %d s, open %d, was %d", r.Now.Questions, r.Now.Broke, r.Now.Fixed, r.Now.FixMS/1000, r.Now.Open, r.Before.Broke)}
	for _, x := range r.Again {
		legs := ""
		for _, l := range x.Course {
			legs += fmt.Sprintf("%d%s", l.Count, map[bool]string{true: "+", false: "-"}[l.Passed])
		}
		out = append(out, fmt.Sprintf("again #%d %s open %v %s", x.Last.ID, legs, x.Open, x.Version))
	}
	for _, x := range r.Slower {
		out = append(out, fmt.Sprintf("slower %s %d to %d at #%d larger %v", x.Endpoint, x.BeforeMS, x.AfterMS, x.Points[x.Split].ID, x.Larger))
	}
	if x := r.Together; x != nil {
		out = append(out, fmt.Sprintf("together %d from #%d open %d fixed in %d s", len(x.Parts), x.Parts[0].ID, x.Open, x.FixMS/1000))
	}
	for _, x := range r.Open {
		out = append(out, fmt.Sprintf("open #%d x%d last #%d", x.Broke.ID, x.Tries, x.Last.ID))
	}
	for _, x := range r.Held {
		out = append(out, fmt.Sprintf("held %s %d mended %v", x.Resource, x.InARow, x.Mended))
	}
	return strings.Join(out, "; ")
}

func TestReport(t *testing.T) {
	get := func(name string, status int, after time.Duration) sent {
		return sent{why: name, method: "GET", url: "http://x/" + name, status: status, failed: status == 500, checks: "status == 200", after: after}
	}
	took := func(name string, times ...int) (list []sent) {
		for _, ms := range times {
			r := get(name, 200, time.Minute)
			r.took = time.Duration(ms) * time.Millisecond
			list = append(list, r)
		}
		return list
	}
	many := func(name string, n int) []sent { return took(name, make([]int, n)...) }
	for _, c := range []struct {
		name  string
		after time.Duration
		list  []sent
		want  string
	}{
		{"broke, and broke again after a fix", 0, []sent{get("a", 200, 0), get("a", 500, 0), get("a", 200, 5*time.Minute), get("a", 500, 0), get("a", 500, 0)},
			"1 asked, broke 2, fixed 1 in 300 s, open 1, was 0; again #4 1+1-1+2- open true ; open #4 x2 last #5"},
		{"it broke again before this time", 30 * time.Minute, []sent{get("a", 500, 0), get("a", 200, 0), get("a", 500, 0), get("a", 200, time.Hour)},
			"1 asked, broke 0, fixed 1 in 3600 s, open 0, was 2"},
		{"broke once before and once in this time", 30 * time.Minute, []sent{get("a", 500, 0), get("a", 200, 0), get("a", 500, time.Hour)},
			"1 asked, broke 1, fixed 0 in 0 s, open 1, was 1; again #3 1-1+1- open true ; open #3 x1 last #3"},
		{"slower since a moment", 0, took("a", 200, 210, 190, 205, 200, 900, 880, 910),
			"1 asked, broke 0, fixed 0 in 0 s, open 0, was 0; slower GET /a 200 to 900 at #6 larger false; held /a 8 mended false"},
		{"slower, but by little", 0, took("a", 20, 21, 19, 20, 20, 90, 88, 91), "1 asked, broke 0, fixed 0 in 0 s, open 0, was 0; held /a 8 mended false"},
		{"one slow answer is no change", 0, took("a", 200, 210, 190, 205, 200, 4000, 210, 200, 190), "1 asked, broke 0, fixed 0 in 0 s, open 0, was 0; held /a 9 mended false"},
		{"slower before this time already", 7*time.Minute + 30*time.Second, took("a", 200, 210, 190, 205, 200, 900, 880, 910, 900, 905), "1 asked, broke 0, fixed 0 in 0 s, open 0, was 0; held /a 10 mended false"},
		{"three broke at once", 0, []sent{
			get("a", 200, 0), get("b", 200, 0), get("c", 200, 0), get("a", 500, time.Hour), get("b", 500, 0), get("c", 500, 0), get("a", 200, 0), get("b", 200, time.Minute), get("c", 200, time.Minute),
		}, "3 asked, broke 3, fixed 3 in 62 s, open 0, was 0; together 3 from #4 open 0 fixed in 123 s"},
		{"two at once may be chance", 0, []sent{get("a", 200, 0), get("b", 200, 0), get("a", 500, time.Hour), get("b", 500, 0)},
			"2 asked, broke 2, fixed 0 in 0 s, open 2, was 0; open #4 x1 last #4; open #3 x1 last #3"},
		{"how it was at the end of the time, not how it is now", -5 * time.Hour, []sent{get("a", 500, 0), get("a", 200, 10*time.Hour)},
			"1 asked, broke 1, fixed 0 in 0 s, open 1, was 0; open #1 x1 last #1"},
		{"mended, and what was not used is not praised", time.Hour, append(many("old", 6), append([]sent{get("a", 500, 2*time.Hour)}, many("a", 5)...)...),
			"1 asked, broke 1, fixed 1 in 60 s, open 0, was 0; held /a 5 mended true"},
		{"it never broke, however little it was asked", 0, []sent{get("a", 200, 0)}, "1 asked, broke 0, fixed 0 in 0 s, open 0, was 0; held /a 1 mended false"},
	} {
		if got := reportInWords(t, history(t, c.list), c.after, 6*time.Hour); got != c.want {
			t.Errorf("%s:\n got %s\nwant %s", c.name, got, c.want)
		}
	}
}

func TestReportNamesTheNewVersion(t *testing.T) {
	before := &Exchange{ResponseHeaders: Headers{{"Date", "1"}, {"X-Version", "2.4.0"}, {"Server", "nginx"}}}
	after := &Exchange{ResponseHeaders: Headers{{"Date", "2"}, {"Server", "nginx"}, {"X-Version", "2.4.1"}}}
	if got := newVersion(before, after); got != "2.4.1" {
		t.Errorf("got %q", got)
	}
	if got := newVersion(before, before); got != "" {
		t.Errorf("the same version is not new: %q", got)
	}
}

func TestGaps(t *testing.T) {
	ask := func(method, url string, expected, status int) sent {
		return sent{why: fmt.Sprint(method, url, expected), method: method, url: "http://x" + url, status: status, failed: expected != status, checks: fmt.Sprintf("status == %d", expected)}
	}
	words := func(list []sent) string {
		asked, err := history(t, list).Gaps("p")
		if err != nil {
			t.Fatal(err)
		}
		var out []string
		for _, a := range asked {
			line := a.Resource
			for _, k := range a.Kinds {
				switch {
				case k == nil:
					line += " ."
				case k.Open > 0:
					line += fmt.Sprintf(" %d!#%d", k.Count, k.ID)
				default:
					line += fmt.Sprintf(" %d", k.Count)
				}
			}
			out = append(out, line)
		}
		return strings.Join(out, "; ")
	}
	for _, c := range []struct {
		name string
		list []sent
		want string
	}{
		{"by what was expected, not by what came", []sent{ask("POST", "/v1/a", 201, 201), ask("POST", "/v1/a", 422, 500), ask("GET", "/v1/a/1", 404, 404), ask("GET", "/v1/a/2", 401, 401), ask("PUT", "/v1/a/1", 409, 409)}, "/v1/a 1 1!#2 1 1 1"},
		{"most gaps first", []sent{ask("GET", "/a/1", 200, 200), ask("POST", "/b/1", 200, 200)}, "/b 1 0 . 0 0; /a 1 0 . 0 ."},
		{"a health check has no input to get wrong", []sent{ask("GET", "/healthz", 200, 200)}, "/healthz 1 . . . ."},
		{"one 401 says that others can be refused too", []sent{ask("GET", "/a/1", 401, 401), ask("GET", "/b/1", 200, 200)}, "/a 0 0 1 0 .; /b 1 0 0 0 ."},
		{"without a check the answer tells", []sent{{why: "a", method: "GET", url: "http://x/a?q=1", status: 400, checks: "status >= 400"}}, "/a 0 1 . . ."},
		{"no answer was meant to work", []sent{{why: "a", method: "GET", url: "http://x/a?q=1", status: 0}}, "/a 1!#1 0 . . ."},
	} {
		if got := words(c.list); got != c.want {
			t.Errorf("%s:\n got %s\nwant %s", c.name, got, c.want)
		}
	}
}
