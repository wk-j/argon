package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http/cookiejar"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/wk-j/argon/internal/config"
	"github.com/wk-j/argon/internal/hurl"
	"github.com/wk-j/argon/internal/redact"
	"github.com/wk-j/argon/internal/runner"
	"github.com/wk-j/argon/internal/store"
)

var methodName = regexp.MustCompile(`^[A-Z]+$`)

// target are the flags every sending command shares.
type target struct {
	env, session, why string
	json              bool
}

func (a *app) runner(t target, vars map[string]any) (*runner.Runner, error) {
	project, err := config.Find(a.dir)
	if err != nil {
		return nil, err
	}
	name, env, err := project.Env(t.env)
	if err != nil {
		return nil, err
	}
	if t.session == "" {
		return nil, errors.New("--session is required: name the task these requests belong to (or set ARGON_SESSION)")
	}
	r := &runner.Runner{
		Project: project, EnvName: name, Env: env, History: a.history, Settings: a.settings,
		Session: t.session, Machine: config.Machine(), Why: t.why, Agent: agentName(), UserAgent: userAgent(), Vars: vars,
	}
	return r, r.Prepare(a.dataDir)
}

func (a *app) send(ctx context.Context, args []string) (int, error) {
	f := newFlags("send")
	var t target
	var headers, forms, expects, captures values
	f.StringVar(&t.env, "env", "", "")
	f.StringVar(&t.session, "session", os.Getenv("ARGON_SESSION"), "")
	f.StringVar(&t.why, "why", "", "")
	f.BoolVar(&t.json, "json", false, "")
	f.Var(&headers, "header", "")
	f.Var(&headers, "H", "")
	f.Var(&forms, "form", "")
	f.Var(&expects, "expect", "")
	f.Var(&captures, "capture", "")
	body := f.String("body", "", "")
	bearer := f.String("bearer", "", "")
	user := f.String("user", "", "")
	timeout := f.Duration("timeout", 0, "")
	location := f.Bool("location", false, "")
	insecure := f.Bool("insecure", false, "")
	pos, err := parse(f, args)
	if err != nil {
		return 0, err
	}
	if len(pos) != 2 {
		return 0, errors.New("usage: argon send METHOD URL --session NAME --why REASON [flags]")
	}
	e := &hurl.Entry{Method: strings.ToUpper(pos[0]), URL: pos[1]}
	if !methodName.MatchString(e.Method) {
		return 0, fmt.Errorf("%q is not an HTTP method", pos[0])
	}
	if *timeout < 0 {
		return 0, errors.New("--timeout must be positive")
	}
	e.Options = hurl.Options{Location: *location, Insecure: *insecure, MaxTime: *timeout, MaxRedirs: 10}
	for _, h := range headers {
		key, value, ok := strings.Cut(h, ":")
		if !ok || strings.TrimSpace(key) == "" {
			return 0, fmt.Errorf("header %q must look like 'Name: value'", key)
		}
		e.Headers = append(e.Headers, hurl.KV{Key: strings.TrimSpace(key), Value: strings.TrimSpace(value)})
	}
	for _, kv := range forms {
		key, value, ok := strings.Cut(kv, "=")
		if !ok {
			return 0, fmt.Errorf("form field %q must look like name=value", key)
		}
		e.Form = append(e.Form, hurl.KV{Key: key, Value: value})
	}
	if *user != "" {
		name, password, ok := strings.Cut(*user, ":")
		if !ok {
			return 0, errors.New("--user must look like NAME:{{PASSWORD_VARIABLE}}")
		}
		e.BasicAuth = &hurl.KV{Key: name, Value: password}
	}
	if *body != "" {
		if len(e.Form) > 0 {
			return 0, errors.New("use either --body or --form")
		}
		if e.Body, err = a.readBody(*body); err != nil {
			return 0, err
		}
	}
	if *bearer != "" {
		if *user != "" {
			return 0, errors.New("use either --bearer or --user")
		}
		e.Headers = append(e.Headers, hurl.KV{Key: "Authorization", Value: "Bearer {{" + *bearer + "}}"})
	}
	if len(expects)+len(captures) > 0 {
		e.Response = &hurl.Response{}
	}
	for _, s := range expects {
		assert, err := hurl.ParseAssert(s)
		if err != nil {
			return 0, fmt.Errorf("--expect %s: %w", s, err)
		}
		e.Response.Asserts = append(e.Response.Asserts, assert)
	}
	for _, s := range captures {
		c, err := hurl.ParseCapture(s)
		if err != nil {
			return 0, fmt.Errorf("--capture %s: %w", s, err)
		}
		e.Response.Captures = append(e.Response.Captures, c)
	}
	r, err := a.runner(t, nil)
	if err != nil {
		return 0, err
	}
	return a.one(ctx, r, e, t.json)
}

// readBody reads a --body value. A file is sent as it is; text on the command
// line may use placeholders.
func (a *app) readBody(s string) (*hurl.Body, error) {
	name, isFile := strings.CutPrefix(s, "@")
	if !isFile {
		return hurl.TextBody(s, false), nil
	}
	var data []byte
	var err error
	if name == "-" {
		data, err = io.ReadAll(a.in)
	} else {
		data, err = os.ReadFile(name)
	}
	if err != nil {
		return nil, err
	}
	if !utf8.Valid(data) {
		return &hurl.Body{Data: data}, nil
	}
	return hurl.TextBody(string(data), true), nil
}

// one sends a single entry and prints the result.
func (a *app) one(ctx context.Context, r *runner.Runner, e *hurl.Entry, asJSON bool) (int, error) {
	ex, err := r.Do(ctx, e)
	if err != nil {
		return 0, err
	}
	if err := a.tidy(); err != nil {
		return 0, err
	}
	v, err := a.view(ex)
	if err != nil {
		return 0, err
	}
	if asJSON {
		return exitFor(ex), a.printJSON(v)
	}
	a.printView(v)
	return exitFor(ex), nil
}

func exitFor(ex *store.Exchange) int {
	switch {
	case ex.State == "blocked":
		return exitBlocked
	case ex.State != "done":
		return exitNoResponse
	case !runner.Passed(ex):
		return exitFailed
	}
	return exitOK
}

func (a *app) run(ctx context.Context, args []string) (int, error) {
	f := newFlags("run")
	var t target
	var variables values
	f.StringVar(&t.env, "env", "", "")
	f.StringVar(&t.session, "session", os.Getenv("ARGON_SESSION"), "")
	f.StringVar(&t.why, "why", "", "")
	f.BoolVar(&t.json, "json", false, "")
	f.Var(&variables, "variable", "")
	toEntry := f.Int("to-entry", 0, "")
	keepGoing := f.Bool("continue-on-error", false, "")
	files, err := parse(f, args)
	if err != nil {
		return 0, err
	}
	if len(files) == 0 {
		return 0, errors.New("usage: argon run FILE.hurl... [--session NAME] [--why REASON] [flags]")
	}
	// Read every file first: a mistake in the last one must not leave the
	// others half done.
	parsed := make([][]*hurl.Entry, len(files))
	for i, file := range files {
		data, err := os.ReadFile(file)
		if err != nil {
			return 0, err
		}
		if parsed[i], err = hurl.Parse(string(data), filepath.Dir(file)); err != nil {
			return 0, fmt.Errorf("%s: %w", file, err)
		}
		if *toEntry > 0 && *toEntry < len(parsed[i]) {
			parsed[i] = parsed[i][:*toEntry]
		}
		for _, e := range parsed[i] {
			if e.Comment == "" && t.why == "" {
				return 0, fmt.Errorf("%s: line %d: say why this request is sent: a comment above it, or --why for all", file, e.Line)
			}
		}
	}
	code := exitOK
	views := []*view{}
	for i, file := range files {
		vars := map[string]any{}
		for _, kv := range variables {
			key, value, ok := strings.Cut(kv, "=")
			if !ok {
				return 0, fmt.Errorf("variable %q must look like name=value", key)
			}
			vars[key] = value
		}
		here := t
		if here.session == "" {
			here.session = filepath.Base(file)
		}
		r, err := a.runner(here, vars)
		if err != nil {
			return 0, err
		}
		r.Jar, _ = cookiejar.New(nil) // like Hurl, the requests of a file share cookies
		for _, e := range parsed[i] {
			if e.Options.Skip {
				continue
			}
			ex, err := r.Do(ctx, e)
			if err != nil {
				return 0, fmt.Errorf("%s: line %d: %w", file, e.Line, err)
			}
			v, err := a.view(ex)
			if err != nil {
				return 0, err
			}
			views = append(views, v)
			result := exitFor(ex)
			if !t.json {
				if result == exitOK {
					v.Body, v.More = "", "" // a passing file should not flood the reader
					v.ResponseHeaders = nil
				}
				a.printView(v)
				fmt.Fprintln(a.out)
			}
			if result != exitOK && code == exitOK {
				code = result
			}
			if ex.State == "interrupted" || (result != exitOK && !*keepGoing) {
				break
			}
		}
		if ctx.Err() != nil || (code != exitOK && !*keepGoing) {
			break
		}
	}
	if err := a.tidy(); err != nil {
		return 0, err
	}
	if t.json {
		return code, a.printJSON(map[string]any{"passed": code == exitOK, "requests": views})
	}
	return code, nil
}

func (a *app) replay(ctx context.Context, args []string) (int, error) {
	f := newFlags("replay")
	var t target
	f.StringVar(&t.env, "env", "", "")
	f.StringVar(&t.session, "session", os.Getenv("ARGON_SESSION"), "")
	f.StringVar(&t.why, "why", "", "")
	f.BoolVar(&t.json, "json", false, "")
	pos, err := parse(f, args)
	if err != nil {
		return 0, err
	}
	ids, err := ids(pos, 1, "usage: argon replay ID [--env ENV] [--session NAME] [--why REASON]")
	if err != nil {
		return 0, err
	}
	ex, err := a.exchange(ids[0])
	if err != nil {
		return 0, err
	}
	switch {
	case ex.RedirectFrom != 0:
		return 0, fmt.Errorf("#%d followed a redirect; replay #%d, which started it", ex.ID, a.origin(ex))
	case ex.Hurl == "":
		return 0, fmt.Errorf("#%d cannot be sent again from history: its body was a multipart upload or could not be kept exactly", ex.ID)
	case redact.HasMark(ex.Hurl):
		return 0, fmt.Errorf("#%d held a secret typed as text, which was not kept. Send it again with the secret as {{NAME}}", ex.ID)
	}
	entries, err := hurl.Parse(ex.Hurl, a.dir)
	if err != nil {
		return 0, err
	}
	if t.env == "" {
		t.env = ex.Env
	}
	if t.session == "" {
		t.session = ex.Session
	}
	e := entries[0]
	if t.why != "" {
		e.Comment = t.why
	}
	r, err := a.runner(t, nil)
	if err != nil {
		return 0, err
	}
	r.ReplayOf = ex.ID
	return a.one(ctx, r, e, t.json)
}

func (a *app) origin(ex *store.Exchange) int64 {
	for ex.RedirectFrom != 0 {
		next, err := a.history.Exchange(ex.RedirectFrom)
		if err != nil {
			break
		}
		ex = next
	}
	return ex.ID
}

func (a *app) printJSON(v any) error {
	enc := json.NewEncoder(a.out)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	return enc.Encode(v)
}

// tidy applies the age limit to a history on this machine; a server does it
// itself. It is one indexed lookup when nothing is old.
func (a *app) tidy() error {
	if a.local == nil {
		return nil
	}
	_, err := a.local.Prune(a.settings.Cutoff(time.Now()))
	return err
}
