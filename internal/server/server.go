// Package server is the web UI, and the API that records what agents send from
// other machines. It never sends a request itself.
package server

import (
	"compress/gzip"
	"crypto/subtle"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"path"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/wk-j/argon/internal/compare"
	"github.com/wk-j/argon/internal/remote"
	"github.com/wk-j/argon/internal/store"
)

const (
	pageSize  = 100
	maxPage   = 10_000
	maxInline = 256 << 10 // characters of a body sent with an exchange
	maxRecord = 64 << 20  // bytes of one recorded request or response, as JSON
	pollEvery = 250 * time.Millisecond

	aliveEvery = 20 * time.Second // browsers drop a stream that is silent for a minute
)

//go:embed install.sh
var installScript string

type Options struct {
	Store   *store.Store
	Files   fs.FS // the built web UI
	Version string
	URLs    []string // where the server is opened, the main one first

	// Token guards the API when the server is for the person at this machine.
	Token string

	// Tailnet takes the caller from the headers Tailscale Serve adds, instead of
	// a token. Nothing but Tailscale Serve may reach the server then.
	Tailnet bool
	Users   []string // logins that may use it; empty means everyone on the tailnet

	// CLI holds version.txt, checksums.txt and the archives that install.sh and
	// argon update download; nil when this server offers none.
	CLI fs.FS
}

type server struct {
	Options
	hosts map[string]bool
}

func New(o Options) http.Handler {
	s := &server{o, map[string]bool{}}
	for _, u := range o.URLs {
		parsed, err := url.Parse(u)
		if err != nil {
			panic(err) // callers pass URLs they have checked
		}
		s.hosts[parsed.Host] = true
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /", s.page)
	mux.HandleFunc("GET /install.sh", s.install)
	mux.HandleFunc("GET /cli/{file}", s.download)
	mux.HandleFunc("GET /api/info", s.info)
	mux.HandleFunc("GET /api/sessions", s.sessions)
	mux.HandleFunc("POST /api/sessions/{id}/pin", s.pin)
	mux.HandleFunc("DELETE /api/sessions/{id}", s.deleteSession)
	mux.HandleFunc("GET /api/live", s.live)
	mux.HandleFunc("GET /api/story", s.story)
	mux.HandleFunc("GET /api/timeline", s.timeline)
	mux.HandleFunc("GET /api/report", s.report)
	mux.HandleFunc("GET /api/gaps", s.gaps)
	mux.HandleFunc("GET /api/endpoints", s.endpoints)
	mux.HandleFunc("GET /api/exchanges", s.exchanges)
	mux.HandleFunc("POST /api/exchanges", s.begin)
	mux.HandleFunc("GET /api/exchanges/{id}", s.exchange)
	mux.HandleFunc("POST /api/exchanges/{id}/finish", s.finish)
	mux.HandleFunc("GET /api/compare/{a}/{b}", s.compare)
	mux.HandleFunc("GET /api/bodies/{hash}", s.body)
	mux.HandleFunc("GET /api/events", s.events)
	mux.HandleFunc("GET /api/", func(w http.ResponseWriter, r *http.Request) { fail(w, http.StatusNotFound, "no such endpoint") })
	return s.guard(mux)
}

// guard decides who may use the server:
//   - Host must be this server, which defeats DNS rebinding;
//   - Origin and Sec-Fetch-Site, when present, must be this server's own page,
//     which stops other sites from using the person's browser;
//   - on a tailnet the caller must be a person Tailscale vouches for, and
//     otherwise /api/ needs the token that only the printed URL carries.
func (s *server) guard(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/healthz" { // says nothing, and is asked from inside the container
			fmt.Fprintln(w, "ok")
			return
		}
		if !s.hosts[r.Host] {
			fail(w, http.StatusForbidden, "unexpected Host header")
			return
		}
		api := strings.HasPrefix(r.URL.Path, "/api/")
		if origin := r.Header.Get("Origin"); origin != "" && !slices.Contains(s.URLs, origin) {
			fail(w, http.StatusForbidden, "cross-origin request")
			return
		}
		if site := r.Header.Get("Sec-Fetch-Site"); api && (site == "cross-site" || site == "same-site") {
			fail(w, http.StatusForbidden, "cross-origin request")
			return
		}
		h := w.Header()
		h.Set("Content-Security-Policy", "default-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		if api {
			h.Set("Cache-Control", "no-store")
		}
		switch {
		case s.Tailnet:
			user := caller(r)
			if user == "" {
				fail(w, http.StatusForbidden, "open Argon through Tailscale, from a device that belongs to a person")
				return
			}
			if len(s.Users) > 0 && !slices.Contains(s.Users, user) {
				fail(w, http.StatusForbidden, user+" may not use this Argon")
				return
			}
		case api:
			token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
			if !ok || subtle.ConstantTimeCompare([]byte(token), []byte(s.Token)) != 1 {
				fail(w, http.StatusUnauthorized, "missing or wrong token; open the URL printed by argon serve")
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

// caller is the login Tailscale Serve reports. It removes the header from what
// clients send, so they cannot choose it.
func caller(r *http.Request) string { return r.Header.Get("Tailscale-User-Login") }

func (s *server) info(w http.ResponseWriter, r *http.Request) {
	info := remote.Info{Name: "argon", Version: s.Version}
	if s.Tailnet {
		info.User = caller(r)
	}
	if s.CLI != nil {
		info.Install = "curl -fsSL " + s.URLs[0] + "/install.sh | sh"
	}
	reply(w, info, nil)
}

func (s *server) install(w http.ResponseWriter, r *http.Request) {
	if s.CLI == nil {
		fail(w, http.StatusNotFound, "this Argon does not offer the CLI")
		return
	}
	w.Header().Set("Content-Type", "text/x-shellscript; charset=utf-8")
	fmt.Fprint(w, strings.ReplaceAll(installScript, "@SERVER@", s.URLs[0]))
}

func (s *server) download(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("file")
	if s.CLI == nil {
		fail(w, http.StatusNotFound, "this Argon does not offer the CLI")
		return
	}
	if info, err := fs.Stat(s.CLI, name); err != nil || !info.Mode().IsRegular() {
		fail(w, http.StatusNotFound, "no such file")
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	http.ServeFileFS(w, r, s.CLI, name)
}

// record reads one JSON document sent by the CLI.
func record(w http.ResponseWriter, r *http.Request, v any) bool {
	body := http.MaxBytesReader(w, r.Body, maxRecord)
	var err error
	if r.Header.Get("Content-Encoding") == "gzip" {
		var unpacked io.ReadCloser
		if unpacked, err = gzip.NewReader(body); err == nil {
			body = http.MaxBytesReader(w, unpacked, maxRecord) // what was small may become large
		}
	}
	if err == nil {
		err = json.NewDecoder(body).Decode(v)
	}
	var large *http.MaxBytesError
	switch {
	case errors.As(err, &large):
		fail(w, http.StatusRequestEntityTooLarge, fmt.Sprintf("a request or response may take at most %d MB to record; lower max_body_mb", maxRecord>>20))
	case err != nil:
		fail(w, http.StatusBadRequest, "the body is not the JSON Argon sends")
	}
	return err == nil
}

func (s *server) begin(w http.ResponseWriter, r *http.Request) {
	var req store.Request
	if !record(w, r, &req) {
		return
	}
	for name, value := range map[string]string{
		"project": req.Session.Project, "session": req.Session.Title, "method": req.Method, "url": req.URL, "why": req.Why,
	} {
		if value == "" {
			fail(w, http.StatusBadRequest, name+" is missing")
			return
		}
	}
	id, err := s.Store.Begin(&req)
	reply(w, map[string]int64{"id": id}, err)
}

func (s *server) finish(w http.ResponseWriter, r *http.Request) {
	id, ok := number(w, r, "id")
	if !ok {
		return
	}
	var out store.Outcome
	if !record(w, r, &out) {
		return
	}
	if !slices.Contains([]string{"done", "failed", "interrupted"}, out.State) {
		fail(w, http.StatusBadRequest, "state must be done, failed or interrupted")
		return
	}
	ex, err := s.Store.Finish(id, &out)
	if err != nil {
		reply(w, nil, err)
		return
	}
	ex.Hurl = "" // as large as the body that was sent, and Argon only just made it
	reply(w, ex, nil)
}

// page serves the built files, and the app itself for its own routes.
func (s *server) page(w http.ResponseWriter, r *http.Request) {
	name := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
	if info, err := fs.Stat(s.Files, name); err != nil || info.IsDir() {
		if strings.HasPrefix(name, "assets/") {
			http.NotFound(w, r)
			return
		}
		name = "index.html"
	}
	if _, err := fs.Stat(s.Files, name); err != nil {
		http.Error(w, "the web UI is not built into this Argon; run `make`", http.StatusNotFound)
		return
	}
	if strings.HasPrefix(name, "assets/") { // their names change with what is in them
		w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	}
	http.ServeFileFS(w, r, s.Files, name)
}

func reply(w http.ResponseWriter, v any, err error) {
	switch {
	case errors.Is(err, store.ErrNotFound):
		fail(w, http.StatusNotFound, err.Error())
	case errors.Is(err, store.ErrBusy), errors.Is(err, store.ErrFinished):
		fail(w, http.StatusConflict, err.Error())
	case err != nil:
		fail(w, http.StatusInternalServerError, err.Error())
	case v == nil:
		w.WriteHeader(http.StatusNoContent)
	default:
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(v)
	}
}

func fail(w http.ResponseWriter, status int, message string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(map[string]string{"error": message})
}

func number(w http.ResponseWriter, r *http.Request, name string) (int64, bool) {
	n, err := strconv.ParseInt(r.PathValue(name), 10, 64)
	if err != nil {
		fail(w, http.StatusBadRequest, name+" must be a number")
	}
	return n, err == nil
}

func (s *server) sessions(w http.ResponseWriter, r *http.Request) {
	list, err := s.Store.Sessions(r.URL.Query().Get("q"))
	reply(w, list, err)
}

func (s *server) live(w http.ResponseWriter, r *http.Request) {
	list, err := s.Store.Live(r.URL.Query().Get("q"), time.Now())
	reply(w, list, err)
}

// scoped rejects a request that does not say which project it is about, or of
// which session of it.
func scoped(w http.ResponseWriter, f store.Filter) bool {
	if f.Project == "" {
		fail(w, http.StatusBadRequest, "project is missing; projects are never counted together")
	}
	return f.Project != ""
}

func (s *server) story(w http.ResponseWriter, r *http.Request) {
	if f := filter(r.URL.Query()); scoped(w, f) {
		story, err := s.Store.Story(f.Project, f.SessionID)
		reply(w, story, err)
	}
}

func (s *server) timeline(w http.ResponseWriter, r *http.Request) {
	if f := filter(r.URL.Query()); scoped(w, f) {
		timeline, err := s.Store.Timeline(f.Project, f.SessionID, f.Method, f.Route)
		reply(w, timeline, err)
	}
}

func (s *server) report(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	f := filter(q)
	if !scoped(w, f) {
		return
	}
	from, err1 := strconv.ParseInt(q.Get("from"), 10, 64)
	to, err2 := strconv.ParseInt(q.Get("to"), 10, 64)
	if err1 != nil || err2 != nil || from >= to {
		fail(w, http.StatusBadRequest, "from and to must be times in milliseconds, from before to")
		return
	}
	report, err := s.Store.Report(f.Project, from, to)
	reply(w, report, err)
}

func (s *server) gaps(w http.ResponseWriter, r *http.Request) {
	if f := filter(r.URL.Query()); scoped(w, f) {
		list, err := s.Store.Gaps(f.Project)
		reply(w, list, err)
	}
}

func (s *server) endpoints(w http.ResponseWriter, r *http.Request) {
	f := filter(r.URL.Query())
	if !scoped(w, f) {
		return
	}
	list, err := s.Store.Endpoints(f)
	reply(w, list, err)
}

func (s *server) pin(w http.ResponseWriter, r *http.Request) {
	id, ok := number(w, r, "id")
	if !ok {
		return
	}
	var body struct {
		Pinned bool `json:"pinned"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10)).Decode(&body); err != nil {
		fail(w, http.StatusBadRequest, `body must be {"pinned": true} or {"pinned": false}`)
		return
	}
	reply(w, nil, s.Store.Pin(id, body.Pinned))
}

func (s *server) deleteSession(w http.ResponseWriter, r *http.Request) {
	if id, ok := number(w, r, "id"); ok {
		reply(w, nil, s.Store.DeleteSession(id))
	}
}

// filter is what a query asks for, without its limit.
func filter(q url.Values) store.Filter {
	f := store.Filter{Text: q.Get("q"), Project: q.Get("project"), Session: q.Get("title"), Method: q.Get("method"), Route: q.Get("route"), Host: q.Get("host")}
	if since, err := strconv.ParseInt(q.Get("since"), 10, 64); err == nil {
		f.Since = time.UnixMilli(since)
	}
	f.SessionID, _ = strconv.ParseInt(q.Get("session"), 10, 64)
	f.From, _ = strconv.ParseInt(q.Get("from"), 10, 64)
	f.To, _ = strconv.ParseInt(q.Get("to"), 10, 64)
	if o := q.Get("outcome"); o != "" {
		f.Outcome = strings.Split(o, ",")
	}
	return f
}

func (s *server) exchanges(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	limit, err := strconv.Atoi(q.Get("limit"))
	if err != nil || limit < 1 {
		limit = pageSize
	}
	limit = min(limit, maxPage)
	f := filter(q)
	f.Limit = limit + 1
	list, err := s.Store.Exchanges(f)
	more := len(list) > limit
	if more {
		list = list[:limit]
	}
	reply(w, map[string]any{"exchanges": list, "more": more}, err)
}

type body struct {
	Text string `json:"text"`
	Hash string `json:"hash"`
	Size int64  `json:"size"` // as sent, before redaction or cutting
	Cut  bool   `json:"cut"`  // more is stored than shown here
}

func (s *server) inline(hash string, size int64) (*body, error) {
	data, err := s.Store.Body(hash)
	if err != nil {
		return nil, err
	}
	text := compare.Pretty(data)
	b := &body{Text: text, Hash: hash, Size: size}
	if len(text) > maxInline {
		b.Text, b.Cut = strings.ToValidUTF8(text[:maxInline], ""), true
	}
	return b, nil
}

func (s *server) exchange(w http.ResponseWriter, r *http.Request) {
	id, ok := number(w, r, "id")
	if !ok {
		return
	}
	var out struct {
		*store.Exchange
		RequestBody  *body       `json:"request_body"`
		ResponseBody *body       `json:"response_body"`
		Tries        []store.Try `json:"tries"` // of the question it asks
	}
	var err error
	if out.Exchange, err = s.Store.Exchange(id); err != nil {
		reply(w, nil, err)
		return
	}
	var err1, err2, err3 error
	out.RequestBody, err1 = s.inline(out.RequestHash, out.RequestSize)
	out.ResponseBody, err2 = s.inline(out.ResponseHash, out.ResponseSize)
	out.Tries, err3 = s.Store.Tries(out.Exchange)
	reply(w, out, errors.Join(err1, err2, err3))
}

func (s *server) compare(w http.ResponseWriter, r *http.Request) {
	a, ok := number(w, r, "a")
	if !ok {
		return
	}
	if b, ok := number(w, r, "b"); ok {
		result, err := compare.Exchanges(s.Store, a, b)
		reply(w, result, err)
	}
}

// body returns everything stored, always as plain text: a response may hold
// HTML or scripts, and must not run here.
func (s *server) body(w http.ResponseWriter, r *http.Request) {
	data, err := s.Store.Body(r.PathValue("hash"))
	if err != nil {
		reply(w, nil, err)
		return
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Write(data)
}

// events tells the page that something was written; the page then reloads
// what it shows.
func (s *server) events(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		fail(w, http.StatusInternalServerError, "streaming is not supported")
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	fmt.Fprint(w, ": connected\n\n")
	flusher.Flush()
	wrote := time.Now()
	s.Store.Watch(r.Context(), pollEvery, func(changed bool) error {
		message := "data: changed\n\n"
		if !changed {
			if time.Since(wrote) < aliveEvery {
				return nil
			}
			message = ": alive\n\n"
		}
		wrote = time.Now()
		_, err := fmt.Fprint(w, message)
		flusher.Flush()
		return err
	})
}
