package store

import (
	"cmp"
	"slices"
	"time"
)

// Timeline puts every resource of a session or project on one clock.
type Timeline struct {
	Columns int `json:"columns"`
	// Stretches are the times something was sent. The time between them is left out.
	Stretches []*Stretch `json:"stretches"`
	Rows      []*Row     `json:"rows"` // most trouble first, then most requests
	// Troubles are the requests that did not pass, oldest first.
	Troubles []Trouble `json:"troubles"`
	Together *Together `json:"together,omitempty"`
}

type Stretch struct {
	From    int64 `json:"from"`
	To      int64 `json:"to"`
	Column  int   `json:"column"` // the first
	Columns int   `json:"columns"`
}

type Row struct {
	Resource   string `json:"resource"`
	Total      int    `json:"total"`
	Failed     int    `json:"failed"`
	NoResponse int    `json:"no_response"`
	Blocked    int    `json:"blocked"`
	Cells      []Cell `json:"cells"`
}

// Cell is what was sent to a resource during one column.
type Cell struct {
	Column  int    `json:"column"`
	Count   int    `json:"count"`
	Outcome string `json:"outcome"` // the worst
	ID      int64  `json:"id"`      // the first with that outcome
	Slowest int64  `json:"slowest"` // milliseconds
}

type Trouble struct {
	ID      int64  `json:"id"`
	At      int64  `json:"at"`
	Column  int    `json:"column"`
	Row     int    `json:"row"`
	Outcome string `json:"outcome"`
	Why     string `json:"why"`
}

// Together is when several resources that had worked stopped doing so at about
// the same time, which hints at one cause.
type Together struct {
	At        int64 `json:"at"`
	ID        int64 `json:"id"` // the first request that broke
	Column    int   `json:"column"`
	Columns   int   `json:"columns"`
	Resources int   `json:"resources"`
}

const (
	timelineColumns = 168
	betweenColumns  = 2  // between two stretches
	leastColumns    = 3  // of a stretch
	maxStretches    = 12 // the longest breaks are left out first
	maxTroubles     = 2000

	leastPause = 10 * time.Minute // a shorter one stays
	atOnce     = time.Minute      // between two that break together
)

var severity = map[string]int{"passed": 1, "sending": 2, "blocked": 3, "no_response": 4, "failed": 5}

// Timeline covers one session, or the whole project when session is 0. With a
// method and a route, as Route gives it, it covers only that endpoint.
func (s *Store) Timeline(project string, session int64, method, route string) (*Timeline, error) {
	where, args := Filter{Project: project, Method: method, Route: route}.where()
	all, err := s.attempts(where, args...)
	if err != nil {
		return nil, err
	}
	if session != 0 {
		all = slices.DeleteFunc(all, func(a *attempt) bool { return a.session.id != session })
	}
	t := &Timeline{Columns: timelineColumns, Stretches: []*Stretch{}, Rows: []*Row{}, Troubles: []Trouble{}}
	if len(all) == 0 {
		return t, nil
	}
	slices.SortStableFunc(all, func(a, b *attempt) int { return cmp.Compare(a.at, b.at) })
	t.Stretches = stretches(all)
	column := func(at int64) int {
		i, exact := slices.BinarySearchFunc(t.Stretches, at, func(s *Stretch, at int64) int { return cmp.Compare(s.From, at) })
		if !exact {
			i--
		}
		s := t.Stretches[i]
		return s.Column + int((at-s.From)*int64(s.Columns)/(s.To-s.From+1))
	}

	rows := map[string]*Row{}
	for _, a := range all {
		r := rows[a.place.resource]
		if r == nil {
			r = &Row{Resource: a.place.resource}
			rows[r.Resource] = r
			t.Rows = append(t.Rows, r)
		}
		r.Total++
		switch a.outcome {
		case "failed":
			r.Failed++
		case "no_response":
			r.NoResponse++
		case "blocked":
			r.Blocked++
		}
		at := column(a.at)
		if n := len(r.Cells); n == 0 || r.Cells[n-1].Column != at {
			r.Cells = append(r.Cells, Cell{Column: at})
		}
		c := &r.Cells[len(r.Cells)-1]
		c.Count++
		c.Slowest = max(c.Slowest, a.took)
		if severity[a.outcome] > severity[c.Outcome] {
			c.Outcome, c.ID = a.outcome, a.id
		}
	}
	slices.SortStableFunc(t.Rows, func(a, b *Row) int {
		return cmp.Or(b.Failed-a.Failed, b.NoResponse-a.NoResponse, b.Blocked-a.Blocked, b.Total-a.Total, cmp.Compare(a.Resource, b.Resource))
	})
	index := map[string]int{}
	for i, r := range t.Rows {
		index[r.Resource] = i
	}
	for _, a := range all {
		if severity[a.outcome] >= severity["blocked"] {
			t.Troubles = append(t.Troubles, Trouble{a.id, a.at, column(a.at), index[a.place.resource], a.outcome, a.why})
		}
	}
	t.Troubles = t.Troubles[max(0, len(t.Troubles)-maxTroubles):]
	if group := brokeAtOnce(all, 0); group != nil {
		from := column(group.first.at)
		t.Together = &Together{At: group.first.at, ID: group.first.id, Column: from, Columns: column(group.last.at) - from + 1, Resources: len(group.each)}
	}
	return t, nil
}

// stretches divides the columns among the times something was sent. all is in
// order of time.
func stretches(all []*attempt) []*Stretch {
	type pause struct {
		after  int // index of the request before it
		length int64
	}
	var pauses []pause
	var busy int64
	for i := range all[1:] {
		length := all[i+1].at - all[i].at
		if length > leastPause.Milliseconds() {
			pauses = append(pauses, pause{i, length})
		} else {
			busy += length
		}
	}
	pauses = slices.DeleteFunc(pauses, func(p pause) bool { return p.length < busy/10 })
	slices.SortFunc(pauses, func(a, b pause) int { return cmp.Compare(b.length, a.length) })
	pauses = pauses[:min(len(pauses), maxStretches-1)]
	slices.SortFunc(pauses, func(a, b pause) int { return a.after - b.after })

	list := []*Stretch{{From: all[0].at}}
	for _, p := range pauses {
		list[len(list)-1].To = all[p.after].at
		list = append(list, &Stretch{From: all[p.after+1].at})
	}
	list[len(list)-1].To = all[len(all)-1].at
	var length int64
	for _, s := range list {
		length += s.To - s.From + 1
	}
	spare := int64(timelineColumns - betweenColumns*(len(list)-1) - leastColumns*len(list))
	next := 0
	for _, s := range list {
		s.Column, s.Columns = next, leastColumns+int(spare*(s.To-s.From+1)/length)
		next += s.Columns + betweenColumns
	}
	// What rounding left over
	list[len(list)-1].Columns = timelineColumns - list[len(list)-1].Column
	return list
}

// breaks are requests that broke at about the same time.
type breaks struct {
	first, last *attempt
	each        []*attempt // the first of each resource
}

// brokeAtOnce finds the most resources that broke at once since a time, each no
// more than a minute after the one before. A resource must have passed before:
// a set of tests that never did says nothing about when.
func brokeAtOnce(all []*attempt, since int64) *breaks {
	passed := map[string]bool{}
	broken := map[*question]bool{}
	var best, now *breaks
	end := func() {
		if now != nil && len(now.each) > 1 && (best == nil || len(now.each) >= len(best.each)) {
			best = now
		}
		now = nil
	}
	for _, a := range all {
		if a.outcome == "sending" {
			continue
		}
		broke := !a.passed() && !broken[a.question]
		broken[a.question] = !a.passed()
		if a.passed() {
			passed[a.place.resource] = true
		}
		if !broke || a.at < since || a.outcome == "blocked" || !passed[a.place.resource] {
			continue
		}
		if now != nil && a.at-now.last.at > atOnce.Milliseconds() {
			end()
		}
		if now == nil {
			now = &breaks{first: a}
		}
		now.last = a
		if !slices.ContainsFunc(now.each, func(b *attempt) bool { return b.place.resource == a.place.resource }) {
			now.each = append(now.each, a)
		}
	}
	end()
	return best
}
