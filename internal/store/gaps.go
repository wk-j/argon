package store

import (
	"cmp"
	"slices"
	"strconv"
	"strings"
)

// Asked is what the requests to a resource expected of it, which shows what
// nobody has tried yet.
type Asked struct {
	Resource string `json:"resource"`
	Requests int    `json:"requests"`
	// Kinds are, in this order: that it works, wrong input, not allowed, not
	// there, and conflict. One that cannot be asked of the resource is nil.
	Kinds [kinds]*Kind `json:"kinds"`
}

// Kind is one kind of question. Nobody asked it when Count is 0.
type Kind struct {
	Count int   `json:"count"`
	Open  int   `json:"open,omitempty"` // questions that are not answered as expected
	ID    int64 `json:"id,omitempty"`   // the latest request, or the latest of those
}

const (
	works = iota
	wrongInput
	notAllowed
	notThere
	conflict
	kinds
)

// kindOf goes by the status that is expected.
func kindOf(status int) int {
	switch {
	case status == 401 || status == 403 || status == 407:
		return notAllowed
	case status == 404 || status == 410:
		return notThere
	case status == 409 || status == 412:
		return conflict
	case status >= 400 && status < 500:
		return wrongInput
	}
	return works
}

func reads(method string) bool { return method == "GET" || method == "HEAD" || method == "OPTIONS" }

// Gaps sorts all requests of a project by what they expected. The resources
// with most gaps come first.
func (s *Store) Gaps(project string) ([]*Asked, error) {
	all, err := s.attempts("s.project = ?", project)
	if err != nil {
		return nil, err
	}
	expected, err := s.expected(project)
	if err != nil {
		return nil, err
	}
	// Without a sign that the API knows who asks, "not allowed" is no gap.
	var guarded bool
	if err := s.db.QueryRow(`SELECT EXISTS (SELECT 1`+from+` WHERE s.project = ? AND (e.status IN (401, 403)
		OR e.request_headers LIKE '%"authorization"%' OR e.request_headers LIKE '%"cookie"%' OR e.request_headers LIKE '%api-key"%'))`, project).Scan(&guarded); err != nil {
		return nil, err
	}

	type about struct {
		*Asked
		writes, named, input bool
	}
	byName := map[string]*about{}
	for _, a := range all {
		if a.outcome == "sending" {
			continue
		}
		x := byName[a.place.resource]
		if x == nil {
			x = &about{Asked: &Asked{Resource: a.place.resource}}
			for k := range x.Kinds {
				x.Kinds[k] = &Kind{}
			}
			byName[a.place.resource] = x
		}
		x.Requests++
		x.writes = x.writes || !reads(a.place.method)
		x.named = x.named || strings.Contains(a.place.route, "{id}")
		x.input = x.input || a.query

		status, checked := expected[a.id]
		if !checked && a.passed() {
			status = a.status // whatever else was checked, this was fine
		}
		k := x.Kinds[kindOf(status)]
		k.Count++
		open := a.question.open() && a.question.last() == a
		if open {
			k.Open++
		}
		if open || k.Open == 0 {
			k.ID = a.id
		}
	}

	list := make([]*Asked, 0, len(byName))
	gaps := map[*Asked]int{}
	for _, x := range byName {
		input := x.writes || x.named || x.input
		for k, applies := range [kinds]bool{works: true, wrongInput: input, notAllowed: guarded && input, notThere: x.named, conflict: x.writes} {
			if x.Kinds[k].Count > 0 {
				continue
			}
			if !applies {
				x.Kinds[k] = nil
				continue
			}
			gaps[x.Asked]++
		}
		list = append(list, x.Asked)
	}
	slices.SortFunc(list, func(a, b *Asked) int {
		return cmp.Or(gaps[b]-gaps[a], b.Requests-a.Requests, cmp.Compare(a.Resource, b.Resource))
	})
	return list, nil
}

// expected is the status that each request of a project was checked for.
func (s *Store) expected(project string) (map[int64]int, error) {
	rows, err := s.db.Query(`SELECT c.exchange_id, c.expression FROM checks c JOIN exchanges e ON e.id = c.exchange_id JOIN sessions s ON s.id = e.session_id
		WHERE s.project = ? AND c.kind = 'assert' AND c.expression LIKE 'status == %'`, project)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := map[int64]int{}
	for rows.Next() {
		var id int64
		var expression string
		if err := rows.Scan(&id, &expression); err != nil {
			return nil, err
		}
		if status, err := strconv.Atoi(strings.TrimPrefix(expression, "status == ")); err == nil {
			list[id] = status
		}
	}
	return list, rows.Err()
}
