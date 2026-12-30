package server

import (
	"bufio"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/wk-j/argon/internal/store"
)

func open(t *testing.T) (*store.Store, func(method, path string, change func(*http.Request)) *http.Response) {
	dir := t.TempDir()
	s, err := store.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	srv := httptest.NewUnstartedServer(nil)
	host := srv.Listener.Addr().String()
	srv.Config.Handler = New(Options{Store: s, Files: fstest.MapFS{"index.html": {Data: []byte("app")}}, Token: "secret", URLs: []string{"http://" + host}})
	srv.Start()
	t.Cleanup(srv.Close)
	return s, func(method, path string, change func(*http.Request)) *http.Response {
		r, _ := http.NewRequest(method, srv.URL+path, nil)
		r.Header.Set("Authorization", "Bearer secret")
		if change != nil {
			change(r)
		}
		resp, err := http.DefaultClient.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { resp.Body.Close() })
		return resp
	}
}

func add(t *testing.T, s *store.Store, title, body string) (session, id int64) {
	t.Helper()
	id, err := s.Begin(&store.Request{Session: store.SessionRef{Project: "shop", Title: title}, Env: "dev", Why: "w", Method: "GET", URL: "http://x/", Host: "x"})
	if err != nil {
		t.Fatal(err)
	}
	ex, err := s.Finish(id, &store.Outcome{State: "done", Status: 200, Body: []byte(body), Size: int64(len(body))})
	if err != nil {
		t.Fatal(err)
	}
	return ex.SessionID, id
}

func TestOnlyThePageItselfMayUseTheAPI(t *testing.T) {
	_, do := open(t)
	for name, c := range map[string]struct {
		change func(*http.Request)
		want   int
	}{
		"page":         {nil, 200},
		"no token":     {func(r *http.Request) { r.Header.Del("Authorization") }, 401},
		"wrong token":  {func(r *http.Request) { r.Header.Set("Authorization", "Bearer secre") }, 401},
		"other host":   {func(r *http.Request) { r.Host = "evil.example" }, 403},
		"other origin": {func(r *http.Request) { r.Header.Set("Origin", "http://evil.example") }, 403},
		"other site":   {func(r *http.Request) { r.Header.Set("Sec-Fetch-Site", "cross-site") }, 403},
	} {
		if got := do("GET", "/api/sessions", c.change).StatusCode; got != c.want {
			t.Errorf("%s: %d, want %d", name, got, c.want)
		}
	}
	if got := do("GET", "/session/12", nil); got.StatusCode != 200 || got.Header.Get("Content-Security-Policy") == "" {
		t.Errorf("app route: %d", got.StatusCode)
	}
}

func TestTailnetTrustsOnlyTheNamedPerson(t *testing.T) {
	s, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	h := New(Options{Store: s, Files: fstest.MapFS{"index.html": {Data: []byte("app")}}, Tailnet: true, Users: []string{"me@example.com"},
		URLs: []string{"https://argon.example.ts.net"}, CLI: fstest.MapFS{"version.txt": {Data: []byte("1.0.0")}}})
	for _, c := range []struct {
		name, method, path string
		headers            map[string]string
		want               int
	}{
		{"me", "GET", "/api/sessions", map[string]string{"Tailscale-User-Login": "me@example.com"}, 200},
		{"my page", "DELETE", "/api/sessions/1", map[string]string{"Tailscale-User-Login": "me@example.com", "Origin": "https://argon.example.ts.net", "Sec-Fetch-Site": "same-origin"}, 404},
		{"another site in my browser", "DELETE", "/api/sessions/1", map[string]string{"Tailscale-User-Login": "me@example.com", "Origin": "https://evil.example"}, 403},
		{"a frame without an origin", "POST", "/api/exchanges", map[string]string{"Tailscale-User-Login": "me@example.com", "Origin": "null"}, 403},
		{"someone else", "GET", "/api/sessions", map[string]string{"Tailscale-User-Login": "you@example.com"}, 403},
		{"nobody", "GET", "/api/sessions", nil, 403},
		{"nobody, the page", "GET", "/", nil, 403},
		{"nobody, the CLI", "GET", "/cli/version.txt", nil, 403},
		{"the CLI", "GET", "/cli/version.txt", map[string]string{"Tailscale-User-Login": "me@example.com"}, 200},
		{"outside the CLI directory", "GET", "/cli/..%2fargon.db", map[string]string{"Tailscale-User-Login": "me@example.com"}, 404},
		{"the installer", "GET", "/install.sh", map[string]string{"Tailscale-User-Login": "me@example.com"}, 200},
	} {
		r := httptest.NewRequest(c.method, c.path, strings.NewReader("{}"))
		r.Host = "argon.example.ts.net"
		for k, v := range c.headers {
			r.Header.Set(k, v)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != c.want {
			t.Errorf("%s: %d, want %d: %s", c.name, w.Code, c.want, w.Body)
		}
		if c.name == "the installer" && (!strings.Contains(w.Body.String(), "server=https://argon.example.ts.net\n") || strings.Contains(w.Body.String(), "@SERVER@")) {
			t.Error("the installer does not know its server")
		}
	}
	r := httptest.NewRequest("GET", "/healthz", nil) // the container asks by address
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != 200 || w.Body.String() != "ok\n" {
		t.Errorf("health: %d %s", w.Code, w.Body)
	}
}

func TestResponsesAreNeverServedAsHTML(t *testing.T) {
	s, do := open(t)
	_, id := add(t, s, "a", "<script>alert(1)</script>")
	ex, _ := s.Exchange(id)
	resp := do("GET", "/api/bodies/"+ex.ResponseHash, nil)
	if got := resp.Header.Get("Content-Type"); !strings.HasPrefix(got, "text/plain") {
		t.Errorf("content type %q", got)
	}
}

func TestDeleteAndLiveEvents(t *testing.T) {
	s, do := open(t)
	session, _ := add(t, s, "gone", "shared")
	_, kept := add(t, s, "kept", "shared")
	lines := make(chan string, 10)
	stream := do("GET", "/api/events", nil)
	go func() {
		for scan := bufio.NewScanner(stream.Body); scan.Scan(); {
			lines <- scan.Text()
		}
	}()
	<-lines // connected
	time.Sleep(2 * pollEvery)
	if got := do("DELETE", "/api/sessions/"+itoa(session), nil).StatusCode; got != 204 {
		t.Fatalf("delete: %d", got)
	}
	timeout := time.After(3 * time.Second)
	for line := ""; line != "data: changed"; {
		select {
		case line = <-lines:
		case <-timeout:
			t.Fatal("no event after a write")
		}
	}
	var detail struct {
		ResponseBody body `json:"response_body"`
	}
	json.NewDecoder(do("GET", "/api/exchanges/"+itoa(kept), nil).Body).Decode(&detail)
	if detail.ResponseBody.Text != "shared" {
		t.Error("a body still in use was deleted")
	}
	if got := do("DELETE", "/api/sessions/"+itoa(session), nil).StatusCode; got != 404 {
		t.Errorf("deleting twice: %d", got)
	}
}

func itoa(n int64) string { b, _ := json.Marshal(n); return string(b) }
