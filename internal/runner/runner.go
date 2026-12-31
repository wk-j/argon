// Package runner sends Hurl entries and records them.
package runner

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"mime/multipart"
	"net/http"
	"net/http/httptrace"
	"net/textproto"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/wk-j/argon/internal/config"
	"github.com/wk-j/argon/internal/hurl"
	"github.com/wk-j/argon/internal/redact"
	"github.com/wk-j/argon/internal/store"
)

const (
	DefaultTimeout = 30 * time.Second
	redactMargin   = 64 << 10    // read past the limit, so a secret on the edge is still recognised
	maxShown       = 1000        // characters of a checked value to keep
	longestWait    = time.Second // for a connection to be used, before the API may have closed it
)

type Runner struct {
	Project   *config.Project
	EnvName   string
	Env       *config.Env
	History   store.History
	Settings  config.Settings
	Session   string
	Machine   string
	Why       string // for entries without a comment
	Agent     string
	UserAgent string
	ReplayOf  int64
	Vars      map[string]any
	Jar       http.CookieJar // nil keeps no cookies

	file     captureFile
	captured map[string]any
	used     map[string]bool // names in Vars an entry needed
	red      *redact.Redactor
	secure   *http.Transport
	insecure *http.Transport
}

// Prepare loads what earlier requests in the session captured.
func (r *Runner) Prepare(dataDir string) error {
	var err error
	if r.red, err = redact.New(r.Project.Redact); err != nil {
		return fmt.Errorf("%s: %w", config.FileName, err)
	}
	r.file = captureFile{filepath.Join(dataDir, "captures.json")}
	all, err := r.file.load()
	if err != nil {
		return err
	}
	r.captured = map[string]any{}
	for _, c := range all {
		if c.Redact {
			r.red.Add(c.Name, hurl.Show(c.Value))
		}
		if c.Directory == r.Project.Dir && c.Session == r.Session {
			r.captured[c.Name] = c.Value
		}
	}
	if r.Vars == nil {
		r.Vars = map[string]any{}
	}
	r.secure = http.DefaultTransport.(*http.Transport).Clone()
	r.insecure = r.secure.Clone()
	r.insecure.TLSClientConfig = &tls.Config{InsecureSkipVerify: true} // only for entries with insecure: true
	return nil
}

// HasCapture reports whether the session captured name.
func (r *Runner) HasCapture(name string) bool { _, ok := r.captured[name]; return ok }

// lookup resolves a {{name}}. A name found only in the process environment,
// where `ta run` puts secrets, is always treated as a secret.
func (r *Runner) lookup(name string) (any, bool) {
	if v, ok := r.Vars[name]; ok {
		r.used[name] = true
		return v, true
	}
	if v, ok := r.captured[name]; ok {
		return v, true
	}
	if v, ok := r.Env.Vars[name]; ok {
		return v, true
	}
	if v := os.Getenv(name); v != "" {
		r.red.Add(name, v)
		return v, true
	}
	return nil, false
}

type message struct {
	method  string
	url     *url.URL
	headers [][2]string
	body    []byte
}

func (m *message) header(name string) string {
	for _, h := range m.headers {
		if strings.EqualFold(h[0], name) {
			return h[1]
		}
	}
	return ""
}

func (m *message) addDefault(name, value string) {
	if value != "" && m.header(name) == "" {
		m.headers = append(m.headers, [2]string{name, value})
	}
}

// Do sends one entry, following redirects and retrying as its options say, and
// returns the last exchange. An error means nothing was sent or recorded for
// that attempt; a request that got no answer is an exchange, not an error.
func (r *Runner) Do(ctx context.Context, e *hurl.Entry) (*store.Exchange, error) {
	if err := sleep(ctx, e.Options.Delay); err != nil {
		return nil, err
	}
	r.used = map[string]bool{}
	for _, v := range e.Options.Variables {
		value, err := v.Value.Eval(r.lookup)
		if err != nil {
			return nil, err
		}
		r.Vars[v.Name] = value
	}
	for try := 0; ; try++ {
		ex, err := r.once(ctx, e)
		if err != nil || try >= e.Options.Retry || ex.State == "blocked" || ex.State == "interrupted" || Passed(ex) {
			return ex, err
		}
		if err := sleep(ctx, e.Options.RetryInterval); err != nil {
			return ex, nil
		}
	}
}

// Passed reports whether a response arrived and every check held.
func Passed(ex *store.Exchange) bool {
	return ex.State == "done" && !slices.ContainsFunc(ex.Checks, func(c store.Check) bool { return !c.Passed })
}

func sleep(ctx context.Context, d time.Duration) error {
	if d <= 0 {
		return ctx.Err()
	}
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(d):
		return nil
	}
}

func (r *Runner) once(ctx context.Context, e *hurl.Entry) (*store.Exchange, error) {
	msg, err := r.build(e)
	if err != nil {
		return nil, err
	}
	timeout := e.Options.MaxTime
	if timeout == 0 {
		timeout = DefaultTimeout
	}
	if timeout > store.MaxSend {
		return nil, fmt.Errorf("a request may take at most %s", store.MaxSend)
	}
	why := e.Comment
	if why == "" {
		why = r.Why
	}
	if why == "" {
		return nil, errors.New("say why this request is sent: --why \"...\", or a comment above it in the Hurl file")
	}

	var from int64
	for hop := 0; ; hop++ {
		sent := *msg
		if r.Jar != nil {
			sent.headers = withCookies(msg.headers, r.Jar.Cookies(msg.url))
		}
		// Learn from everything first: a secret in the body may also be in the URL.
		r.red.LearnHeaders(sent.headers)
		body := r.red.Body(sent.header("Content-Type"), sent.body)
		record := &store.Request{
			Session:      store.SessionRef{Project: r.Project.Name, Machine: r.Machine, Directory: r.Project.Dir, Title: r.red.Text(r.Session), Agent: r.Agent},
			RedirectFrom: from, ReplayOf: r.ReplayOf, Env: r.EnvName, Why: r.red.Text(why), Timeout: timeout, PID: os.Getpid(),
			Method: sent.method, URL: r.red.URL(sent.url.String()), Host: sent.url.Host,
			Headers: r.red.Headers(sent.headers), Body: r.clip(body), Size: int64(len(sent.body)),
			Blocked: r.Project.Blocked(r.EnvName, sent.url),
		}
		if hop == 0 {
			record.Hurl = r.template(e, why)
		}
		if record.Blocked != "" {
			id, err := r.History.Begin(record)
			if err != nil {
				return nil, fmt.Errorf("could not record the request, which is blocked: %w", err)
			}
			return r.History.Exchange(id)
		}
		// It connects while it is being recorded: with the history on a server, both
		// take several round trips.
		sendCtx, drop := context.WithCancel(ctx)
		defer drop()
		recorded, results := make(chan struct{}), make(chan *result, 1)
		go func() { results <- r.send(sendCtx, &sent, timeout, e.Options.Insecure, recorded) }()
		id, err := r.History.Begin(record)
		if err != nil {
			drop()
			<-results
			return nil, fmt.Errorf("could not record the request, so it was not sent: %w", err)
		}
		close(recorded)
		res := <-results
		var next *message
		if res.state == "done" && e.Options.Location {
			if next, err = redirect(msg, res, r.red); err != nil {
				res.state, res.err = "failed", err.Error()
			} else if next != nil && hop >= e.Options.MaxRedirs {
				res.state, res.err = "failed", fmt.Sprintf("more than %d redirects", e.Options.MaxRedirs)
			}
		}
		final := next == nil || res.state != "done"
		ex, err := r.finish(id, res, e, final)
		if err != nil {
			return nil, fmt.Errorf("request #%d WAS sent and %s, but its result could not be recorded: %w", id, res.summary(), err)
		}
		if final {
			return ex, nil
		}
		msg, from = next, id
	}
}

func withCookies(headers [][2]string, cookies []*http.Cookie) [][2]string {
	if len(cookies) == 0 {
		return headers
	}
	var parts []string
	for _, c := range cookies {
		parts = append(parts, c.Name+"="+c.Value)
	}
	out := slices.Clone(headers)
	for i, h := range out {
		if strings.EqualFold(h[0], "Cookie") {
			out[i] = [2]string{h[0], h[1] + "; " + strings.Join(parts, "; ")}
			return out
		}
	}
	return append(out, [2]string{"Cookie", strings.Join(parts, "; ")})
}

// build expands an entry into the message to send.
func (r *Runner) build(e *hurl.Entry) (*message, error) {
	raw, err := hurl.Expand(e.URL, r.lookup)
	if err != nil {
		return nil, err
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return nil, fmt.Errorf("%q is not a full http or https URL", r.red.URL(raw))
	}
	if u.User != nil {
		return nil, errors.New("put the user and password in --user or [BasicAuth], not in the URL")
	}
	u.Fragment = ""
	m := &message{method: e.Method, url: u}

	expand := func(kvs []hurl.KV) ([][2]string, error) {
		out := make([][2]string, 0, len(kvs))
		for _, kv := range kvs {
			key, err1 := hurl.Expand(kv.Key, r.lookup)
			value, err2 := hurl.Expand(kv.Value, r.lookup)
			if err := errors.Join(err1, err2); err != nil {
				return nil, err
			}
			out = append(out, [2]string{key, value})
		}
		return out, nil
	}
	encode := func(kvs []hurl.KV) (string, error) {
		pairs, err := expand(kvs)
		parts := make([]string, len(pairs))
		for i, p := range pairs {
			parts[i] = url.QueryEscape(p[0]) + "=" + url.QueryEscape(p[1])
		}
		return strings.Join(parts, "&"), err
	}

	query, err := encode(e.Query)
	if err != nil {
		return nil, err
	}
	if query != "" {
		if u.RawQuery != "" {
			query = u.RawQuery + "&" + query
		}
		u.RawQuery = query
	}
	headers, err := expand(e.Headers)
	if err != nil {
		return nil, err
	}
	for _, h := range headers {
		switch strings.ToLower(h[0]) {
		case "host", "transfer-encoding", "connection":
			return nil, fmt.Errorf("argon sets the %s header itself", h[0])
		case "content-length", "accept-encoding":
			continue // computed, and always gzip, whatever the file says
		}
		m.headers = append(m.headers, h)
	}
	cookies, err := expand(e.Cookies)
	if err != nil {
		return nil, err
	}
	if len(cookies) > 0 {
		parts := make([]string, len(cookies))
		for i, c := range cookies {
			parts[i] = c[0] + "=" + c[1]
		}
		m.headers = append(m.headers, [2]string{"Cookie", strings.Join(parts, "; ")})
	}
	if e.BasicAuth != nil {
		pair, err := expand([]hurl.KV{*e.BasicAuth})
		if err != nil {
			return nil, err
		}
		r.red.Learn("password", pair[0][1])
		m.headers = append(m.headers, [2]string{"Authorization", "Basic " + base64.StdEncoding.EncodeToString([]byte(pair[0][0]+":"+pair[0][1]))})
	}

	contentType := ""
	switch {
	case e.Body != nil:
		m.body, contentType, err = e.Body.Bytes(r.lookup)
	case len(e.Form) > 0:
		var form string
		form, err = encode(e.Form)
		m.body, contentType = []byte(form), "application/x-www-form-urlencoded"
	case len(e.Multipart) > 0:
		m.body, contentType, err = r.multipart(e.Multipart)
	}
	if err != nil {
		return nil, err
	}
	m.addDefault("Content-Type", contentType)
	m.addDefault("Accept", "*/*")
	m.addDefault("User-Agent", r.UserAgent)
	return m, nil
}

func (r *Runner) multipart(parts []hurl.Part) ([]byte, string, error) {
	var b bytes.Buffer
	w := multipart.NewWriter(&b)
	quote := strings.NewReplacer(`\`, `\\`, `"`, `\"`, "\r", "", "\n", "")
	for _, p := range parts {
		key, err := hurl.Expand(p.Key, r.lookup)
		if err != nil {
			return nil, "", err
		}
		if p.FileName == "" {
			value, err := hurl.Expand(p.Value, r.lookup)
			if err != nil {
				return nil, "", err
			}
			if err := w.WriteField(key, value); err != nil {
				return nil, "", err
			}
			continue
		}
		contentType := p.ContentType
		if contentType == "" {
			contentType = http.DetectContentType(p.Data)
		}
		part, err := w.CreatePart(textproto.MIMEHeader{
			"Content-Disposition": {fmt.Sprintf(`form-data; name="%s"; filename="%s"`, quote.Replace(key), quote.Replace(p.FileName))},
			"Content-Type":        {contentType},
		})
		if err != nil {
			return nil, "", err
		}
		if _, err := part.Write(p.Data); err != nil {
			return nil, "", err
		}
	}
	err := w.Close()
	return b.Bytes(), w.FormDataContentType(), err
}

// template is the entry as Hurl text to store: names stay, values typed in
// places that hold secrets do not. It is empty when Hurl cannot express it.
func (r *Runner) template(e *hurl.Entry, why string) string {
	t := *e
	t.Comment = r.red.Text(why)
	t.URL = r.red.URL(e.URL)
	t.Headers = nil
	for _, h := range e.Headers {
		h := r.red.Headers([][2]string{{h.Key, h.Value}})[0]
		t.Headers = append(t.Headers, hurl.KV{Key: h[0], Value: h[1]})
	}
	hide := func(kvs []hurl.KV, always bool) []hurl.KV {
		out := slices.Clone(kvs)
		for i, kv := range out {
			out[i].Value = r.red.Text(kv.Value)
			if (always || redact.SecretParam(kv.Key)) && !redact.Hidden(out[i].Value) {
				out[i].Value = redact.Mark(kv.Key)
			}
		}
		return out
	}
	t.Query, t.Form, t.Cookies = hide(e.Query, false), hide(e.Form, false), hide(e.Cookies, true)
	if e.BasicAuth != nil {
		t.BasicAuth = &hide([]hurl.KV{*e.BasicAuth}, true)[0]
	}
	body := func(b *hurl.Body) *hurl.Body {
		if b == nil {
			return nil
		}
		if b.Data != nil {
			c := *b
			c.Data = r.red.Body("", b.Data)
			return &c
		}
		return b.WithText(string(r.red.Body("", []byte(b.Text))))
	}
	t.Body = body(e.Body)
	t.Options.Variables = nil
	for name := range r.used {
		if v, ok := hurl.Literal(r.Vars[name]); ok {
			t.Options.Variables = append(t.Options.Variables, hurl.Variable{Name: name, Value: v})
		}
	}
	slices.SortFunc(t.Options.Variables, func(a, b hurl.Variable) int { return strings.Compare(a.Name, b.Name) })
	if e.Response != nil {
		res := *e.Response
		res.Headers = hide(res.Headers, false)
		res.Body = body(res.Body)
		res.Captures = slices.Clone(res.Captures)
		for i := range res.Captures {
			res.Captures[i].Text = r.red.Text(res.Captures[i].Text)
		}
		res.Asserts = slices.Clone(res.Asserts)
		for i := range res.Asserts {
			res.Asserts[i].Text = r.red.Text(res.Asserts[i].Text)
		}
		t.Response = &res
	}
	text, err := t.Format()
	if err != nil {
		return ""
	}
	return r.red.Text(text)
}

type result struct {
	state    string
	err      string
	version  string
	status   int
	url      string
	headers  [][2]string
	body     []byte // up to the limit and a margin
	size     int64
	duration time.Duration
}

// send connects at once, but sends nothing before recorded is closed, and
// nothing at all when ctx ends before that. The time it waits does not count.
func (r *Runner) send(ctx context.Context, m *message, timeout time.Duration, insecure bool, recorded <-chan struct{}) *result {
	transport := r.secure
	if insecure {
		transport = r.insecure
	}
	client := &http.Client{Transport: transport, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	sendCtx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	res := &result{state: "done", url: m.url.String()}
	start := time.Now()
	var waited time.Duration
	took := func() time.Duration { return time.Since(start) - waited }
	clock := time.AfterFunc(timeout, func() { cancel(context.DeadlineExceeded) })
	defer clock.Stop()
	stale := false
	// The transport calls GotConn after connecting and before it writes the
	// request, and waits for it to return.
	sendCtx = httptrace.WithClientTrace(sendCtx, &httptrace.ClientTrace{GotConn: func(got httptrace.GotConnInfo) {
		since := time.Now()
		clock.Stop()
		select {
		case <-recorded:
		case <-sendCtx.Done():
		}
		wait := time.Since(since)
		waited += wait
		stale = wait > longestWait
		if stale || sendCtx.Err() != nil {
			got.Conn.Close() // so that nothing can be written
			return
		}
		clock.Reset(timeout - took())
	}})
	fail := func(err error) *result {
		res.duration = took()
		res.state = "failed"
		var wrapped *url.Error
		switch {
		case ctx.Err() != nil:
			res.state, res.err = "interrupted", "argon was stopped before the response arrived"
		case errors.Is(err, context.DeadlineExceeded), context.Cause(sendCtx) == context.DeadlineExceeded:
			res.err = fmt.Sprintf("no complete response within %s", timeout)
		case errors.As(err, &wrapped):
			res.err = wrapped.Err.Error()
		default:
			res.err = err.Error()
		}
		return res
	}

	var body io.Reader
	if m.body != nil {
		body = bytes.NewReader(m.body)
	}
	req, err := http.NewRequestWithContext(sendCtx, m.method, m.url.String(), body)
	if err != nil {
		return fail(err)
	}
	for _, h := range m.headers {
		req.Header.Add(h[0], h[1])
	}
	resp, err := client.Do(req)
	if err != nil && stale && ctx.Err() == nil {
		return r.send(ctx, m, timeout, insecure, recorded) // on a new connection
	}
	if err != nil {
		return fail(err)
	}
	defer resp.Body.Close()
	res.version, res.status = resp.Proto, resp.StatusCode
	for _, name := range slices.Sorted(maps.Keys(resp.Header)) {
		for _, value := range resp.Header[name] {
			res.headers = append(res.headers, [2]string{name, value})
		}
	}
	if r.Jar != nil {
		r.Jar.SetCookies(m.url, resp.Cookies())
	}
	limit := int64(r.Settings.MaxBody()) + redactMargin
	res.body, err = io.ReadAll(io.LimitReader(resp.Body, limit))
	res.size = int64(len(res.body))
	if err == nil && res.size == limit {
		var more int64
		more, err = io.Copy(io.Discard, resp.Body)
		res.size += more
	}
	if enc := resp.Header.Get("Content-Encoding"); enc != "" && !strings.EqualFold(enc, "identity") {
		// Unreadable here, so secrets in it could not be found.
		res.body = []byte(fmt.Sprintf("[argon did not keep this body: it is %s-encoded, which was not asked for]", enc))
	}
	if err != nil {
		return fail(err)
	}
	res.duration = took()
	return res
}

// redirect builds the next message, or returns nil when res is not a redirect.
func redirect(m *message, res *result, red *redact.Redactor) (*message, error) {
	location := ""
	for _, h := range res.headers {
		if h[0] == "Location" {
			location = h[1]
		}
	}
	if location == "" {
		return nil, nil
	}
	next := &message{method: m.method, body: m.body}
	switch res.status {
	case 301, 302:
		if m.method == "POST" {
			next.method, next.body = "GET", nil
		}
	case 303:
		if m.method != "HEAD" {
			next.method, next.body = "GET", nil
		}
	case 307, 308:
	default:
		return nil, nil
	}
	u, err := m.url.Parse(location)
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return nil, errors.New("the redirect does not point to an http or https URL")
	}
	u.User, u.Fragment = nil, ""
	next.url = u
	sameOrigin := u.Host == m.url.Host && u.Scheme == m.url.Scheme
	for _, h := range m.headers {
		if !sameOrigin && (redact.SecretHeader(h[0]) || red.Text(h[1]) != h[1]) {
			continue
		}
		if next.body == nil && strings.EqualFold(h[0], "Content-Type") {
			continue
		}
		next.headers = append(next.headers, h)
	}
	return next, nil
}

// clip cuts a body to the configured size without splitting a character.
func (r *Runner) clip(b []byte) []byte {
	limit := r.Settings.MaxBody()
	if len(b) <= limit {
		return b
	}
	for limit > 0 && !utf8.RuneStart(b[limit]) {
		limit--
	}
	return b[:limit]
}

func (res *result) summary() string {
	if res.status != 0 {
		return fmt.Sprintf("answered with status %d", res.status)
	}
	return "got no response"
}

func (r *Runner) finish(id int64, res *result, e *hurl.Entry, final bool) (*store.Exchange, error) {
	raw := &hurl.Received{Version: res.version, Status: res.status, URL: res.url, Headers: res.headers, Body: res.body, Duration: res.duration}
	out := &store.Outcome{State: res.state, Status: res.status, Size: res.size, Duration: res.duration}

	type pending struct {
		check store.Check
		again func(*hurl.Received) string // the same value, read from the redacted response
	}
	var againChecks []hurl.Check
	var checks []pending
	if want := e.Response; want != nil && final && res.state == "done" {
		var keep []capture
		for _, c := range want.Captures {
			p := pending{check: store.Check{Kind: "capture", Expression: c.Name, Expected: c.Text, Actual: "nothing"}}
			v, ok, err := c.Query.Eval(raw, r.lookup)
			switch {
			case err != nil:
				p.check.Actual = "error: " + err.Error()
			case ok:
				p.check.Passed, p.check.Actual = true, hurl.Show(v)
				if c.Redact {
					r.red.Add(c.Name, hurl.Show(v))
				}
				r.captured[c.Name] = v
				keep = append(keep, capture{r.Project.Dir, r.Session, c.Name, plain(v), c.Redact, time.Now().Add(captureLife)})
				p.again = func(safe *hurl.Received) string {
					v, _, _ := c.Query.Eval(safe, r.lookup)
					return hurl.Show(v)
				}
			}
			checks = append(checks, p)
		}
		if len(keep) > 0 {
			if err := r.file.save(keep); err != nil {
				return nil, err
			}
		}
		for i, c := range want.Checks(raw, r.lookup) {
			checks = append(checks, pending{
				check: store.Check{Kind: "assert", Expression: c.Text, Expected: c.Expected, Actual: c.Actual, Passed: c.Passed},
				again: func(safe *hurl.Received) string {
					if againChecks == nil {
						againChecks = want.Checks(safe, r.lookup)
					}
					return againChecks[i].Actual
				},
			})
		}
	}

	r.red.LearnHeaders(res.headers)
	contentType := ""
	for _, h := range res.headers {
		if h[0] == "Content-Type" {
			contentType = h[1]
		}
	}
	out.Body = r.clip(r.red.Body(contentType, res.body))
	out.Headers = r.red.Headers(res.headers)
	safe := hurl.Received{Version: raw.Version, Status: raw.Status, URL: r.red.URL(raw.URL), Headers: out.Headers, Body: out.Body, Duration: raw.Duration}
	if safe.URL == raw.URL && slices.Equal(safe.Headers, raw.Headers) && bytes.Equal(safe.Body, raw.Body) {
		safe = *raw // which has been parsed already
	}
	for _, p := range checks {
		c := p.check
		c.Expression, c.Expected, c.Actual = r.red.Text(c.Expression), r.red.Text(c.Expected), r.red.Text(c.Actual)
		// A value in a secret field may be too short to recognise as text, but
		// reading it again from the redacted response shows its mark.
		if p.again != nil {
			if again := p.again(&safe); redact.HasMark(again) {
				c.Actual = r.red.Text(again)
			}
		}
		c.Expected, c.Actual = shorten(c.Expected), shorten(c.Actual)
		out.Checks = append(out.Checks, c)
	}
	out.Error = r.red.Text(res.err)
	if out.Error == "" && res.size > int64(r.Settings.MaxBody()) {
		out.Error = fmt.Sprintf("the body is larger than %d MB; only the start was kept", r.Settings.MaxBodyMB)
	}
	ex, err := r.History.Finish(id, out)
	if err == nil {
		ex.ResponseBody = out.Body
	}
	return ex, err
}

func shorten(s string) string {
	if len(s) <= maxShown {
		return s
	}
	end := maxShown
	for !utf8.RuneStart(s[end]) {
		end--
	}
	return s[:end] + "…"
}

// plain turns a captured value into one that survives JSON.
func plain(v any) any {
	switch v.(type) {
	case nil, string, bool, json.Number, []any, map[string]any:
		return v
	}
	return hurl.Show(v)
}
