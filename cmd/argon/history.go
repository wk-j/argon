package main

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"text/tabwriter"
	"time"
	"unicode/utf8"

	"github.com/wk-j/argon/internal/compare"
	"github.com/wk-j/argon/internal/config"
	"github.com/wk-j/argon/internal/store"
)

// maxPrinted keeps a large response from filling an agent's context.
const maxPrinted = 8 << 10

// view is an exchange as printed for an agent.
type view struct {
	ID              int64         `json:"id"`
	Outcome         string        `json:"outcome"`
	State           string        `json:"state"`
	Project         string        `json:"project"`
	Session         string        `json:"session"`
	Machine         string        `json:"machine"`
	Env             string        `json:"env"`
	Why             string        `json:"why"`
	Method          string        `json:"method"`
	URL             string        `json:"url"`
	RedirectFrom    int64         `json:"redirect_from,omitempty"`
	ReplayOf        int64         `json:"replay_of,omitempty"`
	Status          int           `json:"status,omitempty"`
	DurationMS      int64         `json:"duration_ms"`
	Error           string        `json:"error,omitempty"`
	Checks          []store.Check `json:"checks"`
	ResponseHeaders store.Headers `json:"response_headers,omitempty"`
	ResponseSize    int64         `json:"response_size"`
	Body            string        `json:"body,omitempty"`
	More            string        `json:"more,omitempty"` // how to get the rest of the body
	at              int64
}

func (a *app) view(ex *store.Exchange) (*view, error) {
	data := ex.ResponseBody
	if data == nil {
		var err error
		if data, err = a.history.Body(ex.ResponseHash); err != nil {
			return nil, err
		}
	}
	v := &view{
		ID: ex.ID, Outcome: ex.Outcome, State: ex.State, Project: ex.Project, Session: ex.Session, Machine: ex.Machine, Env: ex.Env, Why: ex.Why, Method: ex.Method, URL: ex.URL,
		RedirectFrom: ex.RedirectFrom, ReplayOf: ex.ReplayOf, Status: ex.Status, DurationMS: ex.DurationMS, Error: ex.Error,
		Checks: ex.Checks, ResponseHeaders: ex.ResponseHeaders, ResponseSize: ex.ResponseSize, at: ex.CreatedAt,
	}
	if !utf8.Valid(data) {
		v.Body = compare.Pretty(data)
		return v, nil
	}
	v.Body = string(data)
	if len(data) > maxPrinted {
		v.Body = strings.ToValidUTF8(v.Body[:maxPrinted], "")
		v.More = fmt.Sprintf("showing %d of %d bytes; the rest: argon show %d --body", len(v.Body), len(data), ex.ID)
	}
	return v, nil
}

func statusText(v *view) string {
	switch {
	case v.Status != 0:
		return strings.TrimSpace(fmt.Sprintf("%d %s", v.Status, http.StatusText(v.Status)))
	case v.State == "blocked":
		return "blocked, not sent"
	case v.State == "sending":
		return "sending"
	}
	return "no response"
}

func (a *app) printView(v *view) {
	w := a.out
	fmt.Fprintf(w, "#%d %s %s\n%s", v.ID, v.Method, v.URL, statusText(v))
	if v.State != "blocked" && v.State != "sending" {
		fmt.Fprintf(w, "  %d ms", v.DurationMS)
	}
	if v.Status != 0 {
		fmt.Fprintf(w, "  %d bytes", v.ResponseSize)
	}
	fmt.Fprintln(w)
	if v.RedirectFrom != 0 {
		fmt.Fprintf(w, "after a redirect from #%d\n", v.RedirectFrom)
	}
	if v.Error != "" {
		fmt.Fprintln(w, v.Error)
	}
	for _, c := range v.Checks {
		switch {
		case c.Kind == "capture" && c.Passed:
			fmt.Fprintf(w, "captured %s = %s\n", c.Expression, c.Actual)
		case c.Kind == "capture":
			fmt.Fprintf(w, "FAIL capture %s: %s: got %s\n", c.Expression, c.Expected, c.Actual)
		case c.Passed:
			fmt.Fprintf(w, "ok   %s\n", c.Expression)
		default:
			fmt.Fprintf(w, "FAIL %s: expected %s, got %s\n", c.Expression, c.Expected, c.Actual)
		}
	}
	for _, h := range v.ResponseHeaders {
		if h[0] == "Content-Type" || h[0] == "Location" {
			fmt.Fprintf(w, "%s: %s\n", h[0], h[1])
		}
	}
	if v.Body != "" {
		fmt.Fprintf(w, "\n%s\n", strings.TrimSuffix(v.Body, "\n"))
	}
	if v.More != "" {
		fmt.Fprintf(w, "[%s]\n", v.More)
	}
}

func ids(args []string, want int, usage string) ([]int64, error) {
	if want > 0 && len(args) != want {
		return nil, errors.New(usage)
	}
	out := make([]int64, len(args))
	for i, s := range args {
		n, err := strconv.ParseInt(strings.TrimPrefix(s, "#"), 10, 64)
		if err != nil {
			return nil, fmt.Errorf("%q is not a request ID", s)
		}
		out[i] = n
	}
	return out, nil
}

func (a *app) exchange(id int64) (*store.Exchange, error) {
	ex, err := a.history.Exchange(id)
	if errors.Is(err, store.ErrNotFound) {
		return nil, fmt.Errorf("no request #%d", id)
	}
	return ex, err
}

func (a *app) list(_ context.Context, args []string) (int, error) {
	f := newFlags("list")
	var filter store.Filter
	f.StringVar(&filter.Session, "session", "", "")
	f.StringVar(&filter.Host, "host", "", "")
	f.StringVar(&filter.Text, "text", "", "")
	f.IntVar(&filter.Limit, "limit", 50, "")
	failed := f.Bool("failed", false, "")
	since := f.Duration("since", 0, "")
	all := f.Bool("all", false, "")
	asJSON := f.Bool("json", false, "")
	pos, err := parse(f, args)
	if err != nil {
		return 0, err
	}
	if len(pos) > 0 || filter.Limit < 1 {
		return 0, errors.New("usage: argon list [--session NAME] [--failed] [--host H] [--text T] [--since 2h] [--limit 50] [--all]")
	}
	filter.Limit = min(filter.Limit, 1000)
	if *failed {
		filter.Outcome = []string{"failed", "no_response", "blocked"}
	}
	if *since > 0 {
		filter.Since = time.Now().Add(-*since)
	}
	if !*all {
		project, err := config.Find(a.dir)
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			return 0, err
		}
		if err == nil {
			filter.Project = project.Name
		}
	}
	found, err := a.history.Exchanges(filter)
	if err != nil {
		return 0, err
	}
	if *asJSON {
		out := make([]*view, len(found))
		for i, ex := range found {
			ex.ResponseHash = "" // a list has no bodies
			if out[i], err = a.view(ex); err != nil {
				return 0, err
			}
			out[i].ResponseHeaders = nil
		}
		return exitOK, a.printJSON(out)
	}
	if len(found) == 0 {
		fmt.Fprintln(a.err, "no requests match")
		return exitOK, nil
	}
	w := tabwriter.NewWriter(a.out, 0, 0, 2, ' ', 0)
	project := func(string) string { return "" }
	if filter.Project == "" { // requests of several projects
		project = func(name string) string { return name + "\t" }
	}
	fmt.Fprintf(w, "ID\tTIME\t%sRESULT\tSTATUS\tMS\tREQUEST\tWHY\n", project("PROJECT"))
	for _, ex := range found {
		status := "-"
		if ex.Status != 0 {
			status = strconv.Itoa(ex.Status)
		}
		fmt.Fprintf(w, "%d\t%s\t%s%s\t%s\t%d\t%s %s\t%s\n", ex.ID, time.UnixMilli(ex.CreatedAt).Format("01-02 15:04:05"), project(ex.Project),
			strings.ReplaceAll(ex.Outcome, "_", " "), status, ex.DurationMS, ex.Method, ex.URL, ex.Why)
	}
	return exitOK, w.Flush()
}

func (a *app) show(_ context.Context, args []string) (int, error) {
	f := newFlags("show")
	body := f.Bool("body", false, "")
	requestBody := f.Bool("request-body", false, "")
	asHurl := f.Bool("hurl", false, "")
	asJSON := f.Bool("json", false, "")
	pos, err := parse(f, args)
	if err != nil {
		return 0, err
	}
	ids, err := ids(pos, 1, "usage: argon show ID [--body | --request-body | --hurl | --json]")
	if err != nil {
		return 0, err
	}
	ex, err := a.exchange(ids[0])
	if err != nil {
		return 0, err
	}
	if *body || *requestBody {
		hash := ex.ResponseHash
		if *requestBody {
			hash = ex.RequestHash
		}
		data, err := a.history.Body(hash)
		if err != nil {
			return 0, err
		}
		_, err = a.out.Write(data)
		return exitOK, err
	}
	if *asHurl {
		return a.printHurl([]*store.Exchange{ex})
	}
	v, err := a.view(ex)
	if err != nil {
		return 0, err
	}
	request, err := a.history.Body(ex.RequestHash)
	if err != nil {
		return 0, err
	}
	if *asJSON {
		return exitOK, a.printJSON(struct {
			*view
			CreatedAt      time.Time     `json:"created_at"`
			RequestHeaders store.Headers `json:"request_headers"`
			RequestBody    string        `json:"request_body,omitempty"`
		}{v, time.UnixMilli(ex.CreatedAt), ex.RequestHeaders, cut(request)})
	}
	fmt.Fprintf(a.out, "%s\n%s, session %q, env %s, sent from %s\n\n", ex.Why, time.UnixMilli(ex.CreatedAt).Format(time.DateTime), ex.Session, ex.Env, ex.Machine)
	for _, h := range ex.RequestHeaders {
		fmt.Fprintf(a.out, "%s: %s\n", h[0], h[1])
	}
	if len(request) > 0 {
		fmt.Fprintf(a.out, "\n%s\n", cut(request))
	}
	fmt.Fprintln(a.out)
	a.printView(v)
	return exitOK, nil
}

func cut(data []byte) string {
	if !utf8.Valid(data) {
		return compare.Pretty(data)
	}
	if len(data) <= maxPrinted {
		return string(data)
	}
	return strings.ToValidUTF8(string(data[:maxPrinted]), "") + fmt.Sprintf("\n[showing %d of %d bytes]", maxPrinted, len(data))
}

func (a *app) diff(_ context.Context, args []string) (int, error) {
	f := newFlags("diff")
	asJSON := f.Bool("json", false, "")
	pos, err := parse(f, args)
	if err != nil {
		return 0, err
	}
	ids, err := ids(pos, 2, "usage: argon diff ID ID")
	if err != nil {
		return 0, err
	}
	r, err := compare.Exchanges(a.history, ids[0], ids[1])
	if err != nil {
		return 0, err
	}
	if *asJSON {
		return exitOK, a.printJSON(r)
	}
	for _, ex := range []*store.Exchange{r.A, r.B} {
		v := &view{State: ex.State, Status: ex.Status}
		fmt.Fprintf(a.out, "#%d %s %s  %s  %d ms  %s\n", ex.ID, ex.Method, ex.URL, statusText(v), ex.DurationMS, strings.ReplaceAll(ex.Outcome, "_", " "))
	}
	for _, part := range []struct {
		name  string
		lines []compare.Line
	}{{"request body", r.Request}, {"response headers", r.Headers}, {"response body", r.Response}} {
		if !slices.ContainsFunc(part.lines, func(l compare.Line) bool { return l.Op != " " }) {
			fmt.Fprintf(a.out, "\n%s: same\n", part.name)
			continue
		}
		fmt.Fprintf(a.out, "\n%s:\n", part.name)
		for _, l := range part.lines {
			fmt.Fprintf(a.out, "%s %s\n", l.Op, l.Text)
		}
	}
	return exitOK, nil
}

func (a *app) export(_ context.Context, args []string) (int, error) {
	f := newFlags("export")
	session := f.String("session", "", "")
	pos, err := parse(f, args)
	if err != nil {
		return 0, err
	}
	if (len(pos) == 0) == (*session == "") {
		return 0, errors.New("usage: argon export ID... or argon export --session NAME")
	}
	ids, err := ids(pos, 0, "")
	if err != nil {
		return 0, err
	}
	var list []*store.Exchange
	for _, id := range ids {
		ex, err := a.exchange(id)
		if err != nil {
			return 0, err
		}
		list = append(list, ex)
	}
	if *session != "" {
		project, err := config.Find(a.dir)
		if err != nil {
			return 0, err
		}
		list, err = a.history.Exchanges(store.Filter{Project: project.Name, Session: *session, Limit: 10_000})
		if err != nil {
			return 0, err
		}
		slices.Reverse(list)
		if len(list) == 0 {
			return 0, fmt.Errorf("no requests in session %q of project %s", *session, project.Name)
		}
		// Another machine or worktree may have used the same name; take the latest
		// one. Hops of a redirect belong to the request that started it.
		latest := list[len(list)-1].SessionID
		list = slices.DeleteFunc(list, func(ex *store.Exchange) bool { return ex.SessionID != latest || ex.RedirectFrom != 0 })
	}
	return a.printHurl(list)
}

func (a *app) printHurl(list []*store.Exchange) (int, error) {
	for _, ex := range list {
		if ex.RedirectFrom != 0 {
			return 0, fmt.Errorf("#%d followed a redirect; use #%d, which started it", ex.ID, a.origin(ex))
		}
		if ex.Hurl == "" {
			return 0, fmt.Errorf("#%d cannot be written as Hurl: its body was a multipart upload or could not be kept exactly", ex.ID)
		}
	}
	for i, ex := range list {
		if i > 0 {
			fmt.Fprintln(a.out)
		}
		fmt.Fprint(a.out, ex.Hurl)
	}
	return exitOK, nil
}
