package store

import (
	"cmp"
	"slices"
)

// Story is what happened in a session or a project, shortened to what matters:
// when a question was not answered as expected, when it was after all, and how
// many requests simply passed in between.
type Story struct {
	Items []*Item `json:"items"` // oldest first
	// Skipped is how many of the earliest items were left out.
	Skipped int         `json:"skipped"`
	Sending []*Exchange `json:"sending"`
}

// Kinds of items.
const (
	itemRun   = "run"   // requests that passed
	itemBroke = "broke" // the first of the tries that did not
	itemFixed = "fixed" // the first try that passed after those
)

type Item struct {
	Kind string `json:"kind"`
	At   int64  `json:"at"`
	// Exchange is the request itself. A run has one only when it is one request.
	Exchange *Exchange `json:"exchange,omitempty"`

	// Of a run.
	Count     int      `json:"count,omitempty"`
	First     int64    `json:"first,omitempty"` // the range of its requests
	Last      int64    `json:"last,omitempty"`
	Resources []string `json:"resources,omitempty"` // most requests first

	// Line is the same for a question's broke and fixed.
	Line int `json:"line,omitempty"`
	// Tries counts the tries after the first that did not pass either.
	Tries int `json:"tries,omitempty"`

	// Of broke.
	Latest *Exchange `json:"latest,omitempty"` // the last try, when there were several
	Varied bool      `json:"varied,omitempty"` // they did not all end the same way
	Times  int       `json:"times,omitempty"`  // how often it broke, when it comes and goes
	Open   bool      `json:"open,omitempty"`   // no later try passed, in any session
	Later  *Try      `json:"later,omitempty"`  // the try that passed, when that was in another session

	// Of fixed.
	Before *Exchange `json:"before,omitempty"` // the last try that did not pass
	Since  int64     `json:"since,omitempty"`  // when it broke
}

const (
	maxItems = 300 // of a story; those still open are always in it
	// A question that breaks more often than this comes and goes, and is one item.
	maxBreaks = 2
	maxFaces  = 8
)

// Story tells what happened in one session, or in the whole project when
// session is 0. A question may have been answered in another session of the
// project since; it is then no longer open.
func (s *Store) Story(project string, session int64) (*Story, error) {
	all, err := s.attempts("s.project = ?", project)
	if err != nil {
		return nil, err
	}
	in := func(a *attempt) bool { return session == 0 || a.session.id == session }

	// What a question went through in this session.
	type course struct {
		breaks    int
		lastBreak int64
		broke     *Item
		broken    bool
		first     *attempt // of the tries that did not pass
		latest    *attempt
	}
	courses := map[*question]*course{}
	for _, a := range all {
		if !in(a) || a.outcome == "sending" {
			continue
		}
		c := courses[a.question]
		if c == nil {
			c = &course{}
			courses[a.question] = c
		}
		if !a.passed() && !c.broken {
			c.breaks++
			c.lastBreak = a.id
		}
		c.broken = !a.passed()
	}

	story := &Story{Items: []*Item{}, Sending: []*Exchange{}}
	var run *Item
	var inRun map[string]int
	ids := map[*Item][3]int64{} // of Exchange, Latest and Before
	endRun := func() {
		if run == nil {
			return
		}
		for name := range inRun {
			run.Resources = append(run.Resources, name)
		}
		slices.SortFunc(run.Resources, func(a, b string) int { return cmp.Or(inRun[b]-inRun[a], cmp.Compare(a, b)) })
		run.Resources = run.Resources[:min(len(run.Resources), maxFaces)]
		if run.Count == 1 {
			ids[run] = [3]int64{run.First}
		}
		run = nil
	}
	add := func(i *Item) {
		endRun()
		story.Items = append(story.Items, i)
	}
	for _, c := range courses {
		c.broken = false
	}
	before := map[*question]*attempt{} // the try before, in any session
	var sending []int64
	lines := 0
	for _, a := range all {
		if a.outcome == "sending" {
			if in(a) {
				sending = append(sending, a.id)
			}
			continue
		}
		last := before[a.question]
		before[a.question] = a
		if !in(a) {
			continue
		}
		c := courses[a.question]
		comesAndGoes := c.breaks > maxBreaks
		switch {
		case !a.passed() && c.broken:
			c.broke.Tries++
			c.broke.Varied = c.broke.Varied || a.outcome != c.latest.outcome || a.status != c.latest.status
			c.latest = a
		case !a.passed():
			lines++
			c.broken, c.first, c.latest = true, a, a
			c.broke = &Item{Kind: itemBroke, At: a.at, Line: lines}
			if comesAndGoes {
				c.broke.Times = c.breaks
			}
			ids[c.broke] = [3]int64{a.id}
			add(c.broke)
		case c.broken && !(comesAndGoes && a.id < c.lastBreak):
			c.broken = false
			fixed := &Item{Kind: itemFixed, At: a.at, Line: c.broke.Line, Tries: c.broke.Tries, Since: c.first.at}
			ids[fixed] = [3]int64{a.id, 0, c.latest.id}
			add(fixed)
		case !c.broken && c.broke == nil && last != nil && !last.passed(): // broke in another session
			fixed := &Item{Kind: itemFixed, At: a.at, Since: last.at}
			ids[fixed] = [3]int64{a.id, 0, last.id}
			add(fixed)
		default:
			if run == nil {
				add(&Item{Kind: itemRun, At: a.at, First: a.id})
				run, inRun = story.Items[len(story.Items)-1], map[string]int{}
			}
			run.Count++
			run.Last = a.id
			inRun[a.place.resource]++
		}
	}
	endRun()
	for q, c := range courses {
		if !c.broken {
			continue
		}
		if c.latest != c.first {
			x := ids[c.broke]
			x[1] = c.latest.id
			ids[c.broke] = x
		}
		c.broke.Open = q.open()
		if !c.broke.Open {
			for _, a := range q.attempts {
				if a.id > c.latest.id && a.passed() {
					c.broke.Later = &Try{a.id, a.outcome, a.status, a.at, a.took, a.why, a.session.id, a.session.title}
					break
				}
			}
		}
	}
	if cut := len(story.Items) - maxItems; cut > 0 {
		kept := slices.DeleteFunc(slices.Clone(story.Items[:cut]), func(i *Item) bool { return !i.Open })
		story.Skipped = cut - len(kept)
		story.Items = append(kept, story.Items[cut:]...)
	}

	wanted := slices.Clone(sending)
	for _, i := range story.Items {
		for _, id := range ids[i] {
			if id != 0 {
				wanted = append(wanted, id)
			}
		}
	}
	found, err := s.byID(wanted)
	if err != nil {
		return nil, err
	}
	for _, i := range story.Items {
		x := ids[i]
		i.Exchange, i.Latest, i.Before = found[x[0]], found[x[1]], found[x[2]]
	}
	for _, id := range sending {
		if e := found[id]; e != nil {
			story.Sending = append(story.Sending, e)
		}
	}
	return story, nil
}

func (s *Store) byID(ids []int64) (map[int64]*Exchange, error) {
	found := map[int64]*Exchange{}
	if len(ids) == 0 {
		return found, nil
	}
	args := make([]any, len(ids))
	for i, id := range ids {
		args[i] = id
	}
	list, err := s.exchanges("SELECT "+columns+from+" WHERE e.id IN ("+placeholders(len(ids))+")", args...)
	for _, e := range list {
		found[e.ID] = e
	}
	return found, err
}
