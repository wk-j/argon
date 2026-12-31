package store

import (
	"cmp"
	"slices"
	"time"
)

// LiveProject is what is happening in a project now.
type LiveProject struct {
	Name    string       `json:"name"`
	LastAt  int64        `json:"last_at"` // when its latest request was sent
	Waiting []*LiveWait  `json:"waiting"` // oldest first
	Open    []*LiveOpen  `json:"open"`    // in the order they broke
	Opened  int          `json:"opened"`  // how many are open, also those left out above
	Fixed   []*LiveFixed `json:"fixed"`   // in the order they broke
	Marks   []LiveMark   `json:"marks"`   // what was answered in the last minute
}

// LiveMark is a request that is over.
type LiveMark struct {
	ID      int64  `json:"id"`
	At      int64  `json:"at"` // when it was over
	TookMS  int64  `json:"took_ms"`
	Outcome string `json:"outcome"`
	Status  int    `json:"status,omitempty"`
	Request string `json:"request"` // GET /v1/orders/{id}
	Why     string `json:"why"`
}

// LiveWait is a request that is being sent.
type LiveWait struct {
	Exchange *Exchange `json:"exchange"`
	UsualMS  int64     `json:"usual_ms,omitempty"` // how long the endpoint takes when all is well
	LimitMS  int64     `json:"limit_ms,omitempty"` // when argon gives up
}

// LiveOpen is a question that is not answered as expected.
type LiveOpen struct {
	Broke LiveMark   `json:"broke"` // the first of the tries that did not pass
	Since int64      `json:"since"` // when that was sent
	Tries int        `json:"tries"` // all of them
	Again []LiveMark `json:"again"` // those after the first, of the last minute
	Last  *Exchange  `json:"last"`
}

// LiveFixed is a question that was answered as expected at last, a moment ago.
type LiveFixed struct {
	Broke    LiveMark   `json:"broke"`
	Since    int64      `json:"since"`
	Again    []LiveMark `json:"again"`
	At       int64      `json:"at"`
	Before   *Exchange  `json:"before"` // the last try that did not pass
	Exchange *Exchange  `json:"exchange"`
}

const (
	liveFor   = time.Hour        // a project that sent nothing for longer is not live, nor a question not asked for longer
	markedFor = 70 * time.Second // a little more than the page shows
	maxMarks  = 600              // of a project
	maxOpen   = 20
	usualOf   = 50 // so many of the latest answers say how long it usually takes
)

func (a *attempt) mark() LiveMark {
	return LiveMark{a.id, a.at + a.took, a.took, a.outcome, a.status, a.place.method + " " + a.place.route, a.why}
}

// Live tells what is happening in each project that sent something in the last
// hour, by name. text keeps the requests that match.
func (s *Store) Live(text string, now time.Time) ([]*LiveProject, error) {
	hour, minute := now.Add(-liveFor).UnixMilli(), now.Add(-markedFor).UnixMilli()
	const recent = "(e.created_at >= ? OR e.state = 'sending')"
	// Where not all is well also what is older: a question may have broken long
	// ago, and how long it usually takes is known from before.
	const endpoint = "s.project, e.env, e.method, route(e.url)"
	all, err := s.attempts(recent+" OR ("+endpoint+") IN (SELECT DISTINCT "+endpoint+from+" WHERE "+recent+" AND "+outcome+" <> 'passed')", hour, hour)
	if err != nil {
		return nil, err
	}
	matches := func(*attempt) bool { return true }
	if text != "" {
		found, err := s.matching(text, recent, hour)
		if err != nil {
			return nil, err
		}
		matches = func(a *attempt) bool { return found[a.id] }
	}

	projects := map[string]*LiveProject{}
	project := func(a *attempt) *LiveProject {
		p := projects[a.session.project]
		if p == nil {
			p = &LiveProject{Name: a.session.project, Waiting: []*LiveWait{}, Open: []*LiveOpen{}, Fixed: []*LiveFixed{}, Marks: []LiveMark{}}
			projects[p.Name] = p
		}
		return p
	}
	var questions []*question
	var waiting []*attempt
	seen := map[*question]bool{}
	for _, a := range all {
		if a.outcome == "sending" {
			if matches(a) {
				p := project(a)
				p.LastAt = max(p.LastAt, a.at)
				waiting = append(waiting, a)
			}
			continue
		}
		if !seen[a.question] {
			seen[a.question] = true
			questions = append(questions, a.question)
		}
		if a.at < hour || !matches(a) {
			continue
		}
		p := project(a)
		p.LastAt = max(p.LastAt, a.at)
		if a.at+a.took >= minute {
			p.Marks = append(p.Marks, a.mark())
		}
	}

	var ids []int64
	var later []func(map[int64]*Exchange) // what is to be done with them
	lastOf := map[*LiveOpen]int64{}
	for _, q := range questions {
		var first, last, fix *attempt // of the tries that did not pass, and the one that did
		tries := 0
		var again []LiveMark
		for _, a := range q.attempts {
			switch {
			case a.passed():
				if first != nil && fix == nil {
					fix = a
				}
				continue
			case first == nil || fix != nil:
				first, fix, tries, again = a, nil, 0, []LiveMark{}
			case a.at+a.took >= minute:
				again = append(again, a.mark())
			}
			tries++
			last = a
		}
		switch {
		case first == nil:
		case fix == nil && last.at >= hour && matches(last):
			p := project(last)
			open := &LiveOpen{Broke: first.mark(), Since: first.at, Tries: tries, Again: again}
			p.Open = append(p.Open, open)
			lastOf[open] = last.id
		case fix != nil && fix.at+fix.took >= max(minute, last.at+last.took) && matches(fix): // not when they were sent side by side
			p := project(fix)
			fixed := &LiveFixed{Broke: first.mark(), Since: first.at, Again: again, At: fix.at + fix.took}
			p.Fixed = append(p.Fixed, fixed)
			ids = append(ids, last.id, fix.id)
			later = append(later, func(found map[int64]*Exchange) { fixed.Before, fixed.Exchange = found[last.id], found[fix.id] })
		}
	}
	for _, a := range waiting {
		w := &LiveWait{UsualMS: usual(all, a)}
		if err := s.db.QueryRow("SELECT max(0, expires_at - created_at - ?) FROM exchanges WHERE id = ?", time.Minute.Milliseconds(), a.id).Scan(&w.LimitMS); err != nil {
			continue // deleted meanwhile
		}
		p := project(a)
		p.Waiting = append(p.Waiting, w)
		ids = append(ids, a.id)
		later = append(later, func(found map[int64]*Exchange) { w.Exchange = found[a.id] })
	}

	list := make([]*LiveProject, 0, len(projects))
	for _, p := range projects {
		p.Marks = p.Marks[max(0, len(p.Marks)-maxMarks):]
		slices.SortFunc(p.Open, func(a, b *LiveOpen) int { return cmp.Compare(a.Broke.ID, b.Broke.ID) })
		slices.SortFunc(p.Fixed, func(a, b *LiveFixed) int { return cmp.Compare(a.Broke.ID, b.Broke.ID) })
		p.Opened = len(p.Open)
		p.Open = p.Open[max(0, len(p.Open)-maxOpen):]
		for _, open := range p.Open {
			ids = append(ids, lastOf[open])
			later = append(later, func(found map[int64]*Exchange) { open.Last = found[lastOf[open]] })
		}
		list = append(list, p)
	}
	slices.SortFunc(list, func(a, b *LiveProject) int { return cmp.Compare(a.Name, b.Name) })
	found, err := s.byID(ids)
	if err != nil {
		return nil, err
	}
	for _, fill := range later {
		fill(found)
	}
	return list, nil
}

// usual is the median time in which the endpoint of a answered as expected.
func usual(all []*attempt, a *attempt) int64 {
	var took []int64
	for _, b := range slices.Backward(all) {
		if b.place == a.place && b.session.project == a.session.project && b.passed() {
			if took = append(took, b.took); len(took) == usualOf {
				break
			}
		}
	}
	if len(took) == 0 {
		return 0
	}
	slices.Sort(took)
	return took[len(took)/2]
}

// matching finds the requests that have text in their URL, reason or a body.
func (s *Store) matching(text, where string, args ...any) (map[int64]bool, error) {
	q := like(text)
	rows, err := s.db.Query("SELECT e.id FROM exchanges e WHERE "+where+" AND "+textMatch, append(args, q, q, q)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	found := map[int64]bool{}
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		found[id] = true
	}
	return found, rows.Err()
}
