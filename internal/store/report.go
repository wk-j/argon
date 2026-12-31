package store

import (
	"cmp"
	"math"
	"regexp"
	"slices"
)

// Report is what a person should know about a project in a time, compared with
// a time of the same length before it. It only says what the requests show:
// each finding is a rule, and names the requests that prove it.
type Report struct {
	Now      Totals      `json:"now"`
	Before   Totals      `json:"before"`
	Again    []*Again    `json:"again"`
	Slower   []*Slower   `json:"slower"`
	Together *Outage     `json:"together,omitempty"`
	Open     []*LiveOpen `json:"open"` // at the end of the time, last tried first
	Held     []Held      `json:"held"` // most in a row first
}

type Totals struct {
	Requests  int   `json:"requests"`
	Questions int   `json:"questions"`
	Resources int   `json:"resources"`
	Broke     int   `json:"broke"`
	Fixed     int   `json:"fixed"`
	FixMS     int64 `json:"fix_ms,omitempty"` // the median from breaking to a fix
	Open      int   `json:"open"`             // at the end
}

// Again is a question that broke, was fixed, and broke again.
type Again struct {
	Last    *Exchange `json:"last"` // the request that broke last
	Open    bool      `json:"open"`
	Breaks  int       `json:"breaks"`
	Course  []Leg     `json:"course"`            // oldest first
	Version string    `json:"version,omitempty"` // of the server, when it changed as it broke last
}

// Leg is a row of tries that all passed, or all did not.
type Leg struct {
	Passed bool  `json:"passed"`
	Count  int   `json:"count"`
	From   int64 `json:"from"`
}

// Slower is an endpoint that needs much longer for an answer than it did.
type Slower struct {
	Endpoint string `json:"endpoint"` // GET /v1/reports/{id}
	Resource string `json:"resource"`
	BeforeMS int64  `json:"before_ms"` // medians
	AfterMS  int64  `json:"after_ms"`
	Larger   bool   `json:"larger"` // so is the answer
	// Points are some of its requests that passed, oldest first, among them the
	// last before it got slower and, at Split, the first after.
	Points []Point `json:"points"`
	Split  int     `json:"split"`
}

type Point struct {
	ID     int64 `json:"id"`
	At     int64 `json:"at"`
	TookMS int64 `json:"took_ms"`
}

// Outage is when several resources broke at once.
type Outage struct {
	Parts []Part `json:"parts"` // in the order they broke
	Open  int    `json:"open"`
	FixMS int64  `json:"fix_ms,omitempty"` // until the last of them was fixed, when all are
}

type Part struct {
	Resource string `json:"resource"`
	ID       int64  `json:"id"`
	At       int64  `json:"at"`
	Outcome  string `json:"outcome"`
}

// Held is a resource with nothing to say about it.
type Held struct {
	Resource string `json:"resource"`
	InARow   int    `json:"in_a_row"` // how many of its latest requests passed
	Mended   bool   `json:"mended"`   // not all did in this time
}

const (
	mostFindings = 2 // of a kind
	mostLegs     = 9
	mostOpen     = 8
	mostHeld     = 8
	leastOutage  = 3 // resources
	leastInARow  = 5 // requests that passed after one that did not

	leastFast, leastSlow = 5, 3 // requests, to say that an endpoint got slower
	slowerBy             = 2    // times
	slowerByMS           = 300
	comparedWith         = 400 // requests at most
	drawnFast, drawnSlow = 18, 14
)

// Report covers the requests of project sent from one time until another, in
// milliseconds.
func (s *Store) Report(project string, from, to int64) (*Report, error) {
	all, err := s.attempts("s.project = ? AND e.created_at < ?", project, to)
	if err != nil {
		return nil, err
	}
	all = slices.DeleteFunc(all, func(a *attempt) bool { return a.outcome == "sending" })
	slices.SortStableFunc(all, func(a, b *attempt) int { return cmp.Compare(a.at, b.at) })
	questions := questionsOf(all)

	r := &Report{Again: []*Again{}, Slower: []*Slower{}, Open: []*LiveOpen{}, Held: []Held{}}
	r.Now, r.Before = totals(questions, from, to), totals(questions, 2*from-to, from)
	var ids []int64
	var later []func(map[int64]*Exchange) // what is to be done with them

	type course struct {
		legs         []Leg
		last, before *attempt // the one that broke last, and the one that passed before it
		breaks       int
		open         bool
	}
	var again []course
	for _, q := range questions {
		var x course
		for i, a := range q.attempts {
			if n := len(x.legs); n == 0 || x.legs[n-1].Passed != a.passed() {
				x.legs = append(x.legs, Leg{Passed: a.passed(), From: a.at})
				if !a.passed() {
					x.breaks++
					x.last = a
					if i > 0 {
						x.before = q.attempts[i-1]
					}
				}
			}
			x.legs[len(x.legs)-1].Count++
		}
		if x.breaks > 1 && x.last.at >= from {
			x.open = q.open()
			again = append(again, x)
		}
	}
	slices.SortStableFunc(again, func(a, b course) int {
		switch {
		case a.open && !b.open:
			return -1
		case b.open && !a.open:
			return 1
		}
		return cmp.Or(b.breaks-a.breaks, cmp.Compare(b.last.at, a.last.at))
	})
	for _, x := range again[:min(len(again), mostFindings)] {
		f := &Again{Open: x.open, Breaks: x.breaks, Course: x.legs[max(0, len(x.legs)-mostLegs):]}
		r.Again = append(r.Again, f)
		ids = append(ids, x.last.id, x.before.id)
		later = append(later, func(found map[int64]*Exchange) {
			f.Last, f.Version = found[x.last.id], newVersion(found[x.before.id], found[x.last.id])
		})
	}

	byPlace := map[*place][]*attempt{}
	var places []*place
	for _, a := range all {
		if !a.passed() {
			continue
		}
		if byPlace[a.place] == nil {
			places = append(places, a.place)
		}
		byPlace[a.place] = append(byPlace[a.place], a)
	}
	for _, p := range places {
		if x := slower(p, byPlace[p], from); x != nil {
			r.Slower = append(r.Slower, x)
		}
	}
	slices.SortStableFunc(r.Slower, func(a, b *Slower) int { return cmp.Compare(b.AfterMS-b.BeforeMS, a.AfterMS-a.BeforeMS) })
	r.Slower = r.Slower[:min(len(r.Slower), mostFindings)]
	for _, x := range r.Slower {
		for _, p := range x.Points {
			ids = append(ids, p.ID)
		}
		later = append(later, func(found map[int64]*Exchange) {
			var fast, slow []int64 // sizes
			for i, p := range x.Points {
				if e := found[p.ID]; e == nil {
					continue // deleted meanwhile
				} else if i < x.Split {
					fast = append(fast, e.ResponseSize)
				} else {
					slow = append(slow, e.ResponseSize)
				}
			}
			x.Larger = 2*median(slow) > 3*median(fast)
		})
	}

	if group := brokeAtOnce(all, from); group != nil && len(group.each) >= leastOutage {
		r.Together = &Outage{}
		for _, a := range group.each {
			r.Together.Parts = append(r.Together.Parts, Part{a.place.resource, a.id, a.at, a.outcome})
			fix := slices.IndexFunc(a.question.attempts, func(b *attempt) bool { return b.at >= a.at && b.passed() })
			if fix < 0 {
				r.Together.Open++
			} else {
				r.Together.FixMS = max(r.Together.FixMS, a.question.attempts[fix].at-group.first.at)
			}
		}
		if r.Together.Open > 0 {
			r.Together.FixMS = 0
		}
	}

	type use struct {
		inARow int
		used   bool
		open   bool
		broken bool // its latest request did not pass
		fell   bool // some did not in this time, or it was broken when the time began
	}
	resources := map[string]*use{}
	for _, a := range all {
		u := resources[a.place.resource]
		if u == nil {
			u = &use{}
			resources[a.place.resource] = u
		}
		in := a.at >= from
		u.used = u.used || in
		u.fell = u.fell || in && (u.broken || !a.passed())
		u.broken = !a.passed()
		u.inARow++
		if u.broken {
			u.inARow = 0
		}
	}
	open := slices.DeleteFunc(questions, func(q *question) bool { return !q.open() })
	slices.SortStableFunc(open, func(a, b *question) int { return cmp.Compare(b.last().at, a.last().at) })
	for i, q := range open {
		last := q.last()
		resources[last.place.resource].open = true
		if i >= mostOpen {
			continue
		}
		first, tries := last, 0
		for _, a := range slices.Backward(q.attempts) {
			if a.passed() {
				break
			}
			first = a
			tries++
		}
		f := &LiveOpen{Broke: first.mark(), Since: first.at, Tries: tries, Again: []LiveMark{}}
		r.Open = append(r.Open, f)
		ids = append(ids, last.id)
		later = append(later, func(found map[int64]*Exchange) { f.Last = found[last.id] })
	}
	for name, u := range resources {
		if u.used && !u.open && (!u.fell || u.inARow >= leastInARow) {
			r.Held = append(r.Held, Held{name, u.inARow, u.fell})
		}
	}
	slices.SortFunc(r.Held, func(a, b Held) int { return cmp.Or(b.InARow-a.InARow, cmp.Compare(a.Resource, b.Resource)) })
	r.Held = r.Held[:min(len(r.Held), mostHeld)]

	found, err := s.byID(ids)
	if err != nil {
		return nil, err
	}
	for _, fill := range later {
		fill(found)
	}
	return r, nil
}

// questionsOf lists the questions that all ask, in the order they were first asked.
func questionsOf(all []*attempt) []*question {
	var list []*question
	seen := map[*question]bool{}
	for _, a := range all {
		if !seen[a.question] {
			seen[a.question] = true
			list = append(list, a.question)
		}
	}
	return list
}

func totals(questions []*question, from, to int64) (t Totals) {
	var fixes []int64
	resources := map[string]bool{}
	for _, q := range questions {
		var broke int64 // when, or 0
		asked := false
		for _, a := range q.attempts {
			if a.at >= to {
				break
			}
			in := a.at >= from
			if in {
				t.Requests++
				resources[a.place.resource] = true
				asked = true
			}
			switch {
			case !a.passed() && broke == 0:
				broke = a.at
				if in {
					t.Broke++
				}
			case a.passed() && broke != 0:
				if in {
					fixes = append(fixes, a.at-broke)
				}
				broke = 0
			}
		}
		if asked {
			t.Questions++
		}
		if broke != 0 {
			t.Open++
		}
	}
	t.Fixed, t.FixMS, t.Resources = len(fixes), median(fixes), len(resources)
	return t
}

// slower tells whether an endpoint got much slower at one moment since from,
// and stayed so. passed are its requests that did, oldest first.
func slower(p *place, passed []*attempt, from int64) *Slower {
	passed = passed[max(0, len(passed)-comparedWith):]
	if len(passed) < leastFast+leastSlow {
		return nil
	}
	// The moment that divides them best: where the times before it and after it
	// are most alike among themselves. Logarithms, because times vary by factors.
	var sum, before float64
	for _, a := range passed {
		sum += math.Log(float64(a.took + 1))
	}
	n, split, best := float64(len(passed)), 0, 0.0
	for i, a := range passed {
		if k := float64(i); i >= leastFast && len(passed)-i >= leastSlow {
			d := before/k - (sum-before)/(n-k)
			if gain := k * (n - k) * d * d; gain > best {
				split, best = i, gain
			}
		}
		before += math.Log(float64(a.took + 1))
	}
	if split == 0 || passed[split].at < from {
		return nil
	}
	took := func(list []*attempt) int64 {
		times := make([]int64, len(list))
		for i, a := range list {
			times[i] = a.took
		}
		return median(times)
	}
	x := &Slower{Endpoint: p.method + " " + p.route, Resource: p.resource, BeforeMS: took(passed[:split]), AfterMS: took(passed[split:])}
	if x.AfterMS < slowerBy*x.BeforeMS || x.AfterMS-x.BeforeMS < slowerByMS {
		return nil
	}
	fast, slow := passed[max(0, split-drawnFast):split], passed[split:]
	for _, a := range fast {
		x.Points = append(x.Points, Point{a.id, a.at, a.took})
	}
	x.Split = len(fast)
	count := min(len(slow), drawnSlow)
	for i := range count {
		a := slow[i*(len(slow)-1)/max(1, count-1)]
		x.Points = append(x.Points, Point{a.id, a.at, a.took})
	}
	return x
}

func median(list []int64) int64 {
	if len(list) == 0 {
		return 0
	}
	slices.Sort(list)
	return list[len(list)/2]
}

// versionLike names headers that say which version of a server answered.
var versionLike = regexp.MustCompile(`(?i)version|release|revision|commit|build|deploy|^server$|^x-powered-by$`)

// newVersion is what the server calls itself in after, when it said something
// else in before.
func newVersion(before, after *Exchange) string {
	if before == nil || after == nil {
		return ""
	}
	for _, h := range after.ResponseHeaders {
		if !versionLike.MatchString(h[0]) {
			continue
		}
		for _, was := range before.ResponseHeaders {
			if was[0] == h[0] && was[1] != h[1] {
				return h[1]
			}
		}
	}
	return ""
}
