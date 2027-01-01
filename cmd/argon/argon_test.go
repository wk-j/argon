package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"testing/fstest"
	"time"

	"github.com/wk-j/argon/internal/server"
	"github.com/wk-j/argon/internal/store"
)

// The tests run argon as agents do: as a separate process.
func TestMain(m *testing.M) {
	if os.Getenv("ARGON_TEST_MAIN") == "1" {
		main()
	}
	os.Exit(m.Run())
}

type project struct {
	t         testing.TB
	bin       string // the argon to run
	dir, home string
	data      string // where the database is
	env       []string
}

// inBothModes runs a test with the history on this machine and on a server.
func inBothModes(t *testing.T, test func(t *testing.T, setUp func(*project) *project)) {
	t.Run("local", func(t *testing.T) { test(t, func(p *project) *project { return p }) })
	t.Run("server", func(t *testing.T) {
		test(t, func(p *project) *project {
			s, dir := tailnet(t, nil, nil)
			p.data, p.env = dir, append(p.env, "ARGON_SERVER="+s.URL)
			return p
		})
	})
}

// tailnet runs an argon server behind a stand-in for Tailscale Serve, which
// names the caller itself. change may wrap the server.
func tailnet(t testing.TB, cli fs.FS, change func(http.Handler) http.Handler) (*httptest.Server, string) {
	t.Helper()
	dir := t.TempDir()
	db, err := store.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	front := httptest.NewUnstartedServer(nil)
	h := server.New(server.Options{Store: db, Files: fstest.MapFS{}, Version: "test", Tailnet: true, CLI: cli,
		URLs: []string{"http://" + front.Listener.Addr().String()}})
	if change != nil {
		h = change(h)
	}
	front.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Header.Set("Tailscale-User-Login", "me@example.com")
		h.ServeHTTP(w, r)
	})
	front.Start()
	t.Cleanup(front.Close)
	return front, dir
}

func newProject(t testing.TB, toml string) *project {
	p := &project{t: t, bin: os.Args[0], dir: t.TempDir(), home: t.TempDir()}
	p.data = p.home
	p.write("argon.toml", toml)
	return p
}

func devProject(t *testing.T, hosts ...string) *project {
	for i, h := range hosts {
		hosts[i] = fmt.Sprintf("%q", strings.TrimPrefix(h, "http://"))
	}
	return newProject(t, "project = \"shop\"\n[env.dev]\nhosts = ["+strings.Join(hosts, ", ")+"]\n")
}

func (p *project) write(name, text string) {
	p.t.Helper()
	if err := os.WriteFile(filepath.Join(p.dir, name), []byte(text), 0o600); err != nil {
		p.t.Fatal(err)
	}
}

func (p *project) command(args ...string) *exec.Cmd {
	cmd := exec.Command(p.bin, args...)
	cmd.Dir = p.dir
	cmd.Env = append([]string{"ARGON_TEST_MAIN=1", "ARGON_HOME=" + p.home, "HOME=" + p.home, "ARGON_SESSION=test", "ARGON_MACHINE=laptop", "PATH=" + os.Getenv("PATH")}, p.env...)
	return cmd
}

// argon runs a command and requires its exit status.
func (p *project) argon(want int, args ...string) string {
	p.t.Helper()
	var out bytes.Buffer
	cmd := p.command(args...)
	cmd.Stdout, cmd.Stderr = &out, &out
	cmd.Run()
	if got := cmd.ProcessState.ExitCode(); got != want {
		p.t.Fatalf("argon %s: exit %d, want %d\n%s", strings.Join(args, " "), got, want, out.String())
	}
	return out.String()
}

func (p *project) list(args ...string) []view {
	p.t.Helper()
	var out []view
	if err := json.Unmarshal([]byte(p.argon(0, append([]string{"list", "--json", "--limit", "1000"}, args...)...)), &out); err != nil {
		p.t.Fatal(err)
	}
	return out
}

func (p *project) stored() string {
	p.t.Helper()
	var all bytes.Buffer
	files, _ := filepath.Glob(filepath.Join(p.data, "argon.db*"))
	if len(files) == 0 {
		p.t.Fatal("no database")
	}
	for _, f := range files {
		data, err := os.ReadFile(f)
		if err != nil {
			p.t.Fatal(err)
		}
		all.Write(data)
	}
	return all.String()
}

func serve(t *testing.T, h http.HandlerFunc) *httptest.Server {
	s := httptest.NewServer(h)
	t.Cleanup(s.Close)
	return s
}

func TestSecretsAreNeverStoredOrPrinted(t *testing.T) {
	inBothModes(t, func(t *testing.T, setUp func(*project) *project) {
		const token = `tok/en+"1&2=<3> zz`
		const captured = "captured-value-0001"
		const session = "cookie-value-0002"
		const typed = "typed-password-0003"
		quoted, _ := json.Marshal(token)
		forms := map[string]string{
			"raw": token, "json": string(quoted[1 : len(quoted)-1]), "query": url.QueryEscape(token), "path": url.PathEscape(token),
			"base64": base64.StdEncoding.EncodeToString([]byte(token)), "captured": captured, "cookie": session, "typed": typed,
		}
		for shift := range 3 { // the middle of base64("x:token"), whatever comes before it
			full := base64.StdEncoding.EncodeToString([]byte(strings.Repeat("x", shift) + token))
			forms[fmt.Sprintf("base64+%d", shift)] = full[4 : len(full)-4]
		}
		var got []string
		s := serve(t, func(w http.ResponseWriter, r *http.Request) {
			body, _ := io.ReadAll(r.Body)
			got = append(got, r.Header.Get("Authorization")+string(body)+r.URL.RawQuery)
			w.Header().Set("Set-Cookie", "sid="+session+"; Path=/")
			w.Header().Set("X-Echo", url.QueryEscape(token))
			fmt.Fprintf(w, `{"note": "hello", "access_token": %q, "echo": [%s, %q, %q, %q, %q], "short": {"password": "abc"}, "sid": %q}`,
				captured, quoted, url.QueryEscape(token), url.PathEscape(token), base64.StdEncoding.EncodeToString([]byte(token)),
				base64.StdEncoding.EncodeToString([]byte("user:"+token)), session)
		})
		p := setUp(devProject(t, s.URL))
		p.env = append(p.env, "API_TOKEN="+token)
		out := p.argon(0, "send", "POST", s.URL+"/login", "--why", "log in", "--bearer", "API_TOKEN",
			"--header", "X-Copy: {{API_TOKEN}}", "--body", `{"user": "me", "password": "`+typed+`", "again": "{{API_TOKEN}}"}`,
			"--capture", `TOKEN: jsonpath "$.access_token" redact`, "--expect", `jsonpath "$.short.password" == "abc"`)
		out += p.argon(0, "send", "GET", s.URL+"/a?q={{TOKEN}}&access_token="+typed, "--why", "use it", "--user", "user:{{API_TOKEN}}")
		out += p.argon(0, "send", "POST", s.URL+"/form", "--why", "form", "--form", "password="+typed, "--form", "t={{API_TOKEN}}")
		// A failed connection reports the URL, which holds the secret.
		out += p.argon(3, "send", "GET", s.URL+"/slow?q={{API_TOKEN}}", "--why", "error text", "--timeout", "1ns")
		out += p.argon(0, "show", "1", "--json") + p.argon(0, "show", "1", "--hurl") + p.argon(0, "show", "1", "--body") + p.argon(0, "diff", "1", "2")

		if len(got) < 3 || !strings.Contains(got[0], token) || !strings.Contains(got[1], captured) {
			t.Fatalf("the server did not get the real values: %q", got)
		}
		stored := p.stored()
		for name, form := range forms {
			if strings.Contains(stored, form) {
				t.Errorf("%s form %q is in the database", name, form)
			}
			if strings.Contains(out, form) {
				t.Errorf("%s form %q was printed", name, form)
			}
		}
		for _, want := range []string{"[REDACTED:API_TOKEN]", "[REDACTED:TOKEN]", "[REDACTED:password]", `"note": "hello"`} {
			if !strings.Contains(stored, want) {
				t.Errorf("the database lacks %s", want)
			}
		}
		if strings.Contains(out, `actual": "abc"`) || !strings.Contains(out, "ok   jsonpath") {
			t.Errorf("a check on a short secret must pass without showing it:\n%s", out)
		}
		if info, err := os.Stat(filepath.Join(p.data, "argon.db")); err != nil || info.Mode().Perm() != 0o600 {
			t.Errorf("database mode: %v %v", info, err)
		}
		if info, err := os.Stat(filepath.Join(p.home, "captures.json")); err != nil || info.Mode().Perm() != 0o600 {
			t.Errorf("captures mode: %v %v", info, err)
		}
	})
}

func TestSecretAtTheEdgeOfALargeBody(t *testing.T) {
	inBothModes(t, func(t *testing.T, setUp func(*project) *project) {
		const token = "edge-secret-abcdefghijkl"
		s := serve(t, func(w http.ResponseWriter, r *http.Request) {
			io.WriteString(w, `{"pad": "`+strings.Repeat("a", 1<<20-20)+token+`", "refresh_token": "late", "more": "`+strings.Repeat("b", 1<<20)+`"}`)
		})
		p := setUp(devProject(t, s.URL))
		p.env = append(p.env, "API_TOKEN="+token)
		if err := os.WriteFile(filepath.Join(p.home, "config.toml"), []byte("max_body_mb = 1\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		out := p.argon(0, "send", "GET", s.URL, "--why", "big", "--bearer", "API_TOKEN")
		if !strings.Contains(out, "argon show 1 --body") || len(out) > 10_000 {
			t.Errorf("a long body must be cut and say how to get the rest; got %d bytes", len(out))
		}
		body := p.argon(0, "show", "1", "--body")
		if strings.Contains(body, "edge-secret") || len(body) > 1<<20 || len(body) < 1<<20-50 {
			t.Errorf("stored %d bytes, ending %q", len(body), body[len(body)-60:])
		}
		if v := p.list(); v[0].ResponseSize < 2<<20 || !strings.Contains(v[0].Error, "larger than 1 MB") {
			t.Errorf("the real size and the cut must stay visible: %+v", v[0])
		}
	})
}

func TestEveryFailureLeavesARow(t *testing.T) {
	arrived := make(chan bool, 4)
	release := make(chan bool)
	s := serve(t, func(w http.ResponseWriter, r *http.Request) { arrived <- true; <-release })
	defer close(release)
	closed := httptest.NewServer(nil)
	closed.Close()
	p := devProject(t, s.URL, closed.URL)

	if out := p.argon(3, "send", "GET", s.URL, "--why", "timeout", "--timeout", "150ms"); !strings.Contains(out, "within 150ms") {
		t.Errorf("timeout: %s", out)
	}
	<-arrived
	if out := p.argon(3, "send", "GET", closed.URL, "--why", "refused"); !strings.Contains(out, "refused") {
		t.Errorf("refused: %s", out)
	}
	for _, sig := range []syscall.Signal{syscall.SIGINT, syscall.SIGKILL} {
		cmd := p.command("send", "GET", s.URL, "--why", sig.String())
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		<-arrived
		if v := p.list(); v[0].State != "sending" {
			t.Errorf("in flight: %s", v[0].State)
		}
		cmd.Process.Signal(sig)
		cmd.Wait()
	}
	var states []string
	for _, v := range p.list() {
		states = append(states, v.Why+"="+v.State)
	}
	want := "killed=interrupted interrupt=interrupted refused=failed timeout=failed"
	if got := strings.Join(states, " "); got != want {
		t.Errorf("got  %s\nwant %s", got, want)
	}
	if n := len(p.list("--failed")); n != 4 {
		t.Errorf("--failed lists %d, want 4", n)
	}
}

func TestHostsAreLimitedToTheEnvironment(t *testing.T) {
	inBothModes(t, func(t *testing.T, setUp func(*project) *project) {
		var hits atomic.Int32
		outside := serve(t, func(w http.ResponseWriter, r *http.Request) { hits.Add(1) })
		inside := serve(t, func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, outside.URL+"/x?token=secretsecret", 302)
		})
		host := func(s *httptest.Server) string { return strings.TrimPrefix(s.URL, "http://") }
		p := setUp(newProject(t, fmt.Sprintf("project = \"shop\"\n[env.dev]\nhosts = [%q]\n[env.prod]\nhosts = [%q]\n", host(inside), host(outside))))

		if out := p.argon(4, "send", "DELETE", outside.URL, "--env", "dev", "--why", "wrong env"); !strings.Contains(out, "belongs to environment prod") {
			t.Errorf("blocked: %s", out)
		}
		p.argon(4, "send", "GET", "http://127.0.0.1:1/", "--env", "dev", "--why", "unknown host")
		p.argon(4, "send", "GET", inside.URL, "--env", "dev", "--why", "redirect", "--location")
		if hits.Load() != 0 {
			t.Fatal("a blocked host was reached")
		}
		v := p.list()
		if len(v) != 4 || v[0].State != "blocked" || v[0].RedirectFrom != v[1].ID || v[1].Status != 302 {
			t.Errorf("the redirect must be recorded and not followed: %+v", v)
		}
		if out := p.argon(2, "send", "GET", inside.URL, "--why", "no env"); !strings.Contains(out, "--env is required") {
			t.Errorf("no env: %s", out)
		}
		p.argon(0, "send", "DELETE", outside.URL, "--env", "prod", "--why", "sent without asking")
		if hits.Load() != 1 {
			t.Error("prod was not reached")
		}
		p.write("argon.toml", fmt.Sprintf("project = \"shop\"\n[env.a]\nhosts = [%q]\n[env.b]\nhosts = [%q]\n", host(inside), host(inside)))
		if out := p.argon(2, "send", "GET", inside.URL, "--env", "a", "--why", "x"); !strings.Contains(out, "one environment only") {
			t.Errorf("shared host: %s", out)
		}
	})
}

func TestRedirectsDropCredentialsForAnotherHost(t *testing.T) {
	var second atomic.Pointer[http.Request]
	b := serve(t, func(w http.ResponseWriter, r *http.Request) { second.Store(r) })
	a := serve(t, func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, b.URL, 302) })
	p := devProject(t, a.URL, b.URL)
	p.env = []string{"API_TOKEN=secret-token-1"}
	args := []string{"send", "POST", a.URL, "--why", "follow", "--bearer", "API_TOKEN", "--header", "X-Custom: {{API_TOKEN}}", "--header", "X-Plain: 1", "--body", "{}"}
	if p.argon(0, append(args, "--expect", "302")...); second.Load() != nil {
		t.Fatal("followed without --location")
	}
	p.argon(0, append(args, "--location", "--expect", "200")...)
	if r := second.Load(); r == nil || r.Method != "GET" || r.Header.Get("Authorization") != "" || r.Header.Get("X-Custom") != "" || r.Header.Get("X-Plain") != "1" {
		t.Errorf("second request: %+v", r)
	}
}

func TestParallelSendsAreAllRecorded(t *testing.T) {
	inBothModes(t, func(t *testing.T, setUp func(*project) *project) {
		s := serve(t, func(w http.ResponseWriter, r *http.Request) { fmt.Fprintf(w, `{"id": %q}`, r.URL.Query().Get("n")) })
		p := setUp(devProject(t, s.URL))
		const n = 16
		var wg sync.WaitGroup
		for i := range n {
			wg.Add(1)
			go func() {
				defer wg.Done()
				if out, err := p.command("send", "GET", fmt.Sprintf("%s/?n=%d", s.URL, i), "--why", "parallel",
					"--capture", fmt.Sprintf(`v%d: jsonpath "$.id"`, i)).CombinedOutput(); err != nil {
					t.Errorf("%v: %s", err, out)
				}
			}()
		}
		wg.Wait()
		seen := map[string]bool{}
		for _, v := range p.list() {
			if v.State == "done" {
				seen[v.URL] = true
			}
		}
		if len(seen) != n {
			t.Errorf("recorded %d of %d", len(seen), n)
		}
		for i := range n { // no capture was lost to another process
			p.argon(0, "send", "GET", fmt.Sprintf("%s/?n={{v%d}}", s.URL, i), "--why", "again", "--expect", fmt.Sprintf(`jsonpath "$.id" == "%d"`, i))
		}
	})
}

// shop accepts orders until fixed is set, then rejects negative quantities.
func shop(t *testing.T, fixed *atomic.Bool) *httptest.Server {
	return serve(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/login" {
			http.SetCookie(w, &http.Cookie{Name: "sid", Value: "session-cookie-1", Path: "/"})
			io.WriteString(w, `{"access_token": "bearer-value-1", "user": {"id": 42}}`)
			return
		}
		if r.Header.Get("Authorization") != "Bearer bearer-value-1" {
			w.WriteHeader(401)
			return
		}
		var order struct{ Quantity, User int }
		if json.NewDecoder(r.Body).Decode(&order); fixed.Load() && order.Quantity < 1 {
			w.WriteHeader(422)
			io.WriteString(w, `{"error": {"code": "invalid_quantity"}}`)
			return
		}
		w.WriteHeader(201)
		_, err := r.Cookie("sid")
		fmt.Fprintf(w, `{"id": 1368, "quantity": %d, "user": %d, "cookie": %t}`, order.Quantity, order.User, err == nil)
	})
}

const orders = `# Sign in and keep the token
POST {{base}}/login
[Form]
user: me
password: {{PASSWORD}}
HTTP 200
[Captures]
token: jsonpath "$.access_token" redact
user: jsonpath "$.user.id"

# An order keeps its quantity
POST {{base}}/orders
Authorization: Bearer {{token}}
{"quantity": 2, "user": {{user}}}
HTTP 201
Content-Type: application/json
[Asserts]
jsonpath "$.quantity" == 2
jsonpath "$.user" == {{user}}
jsonpath "$.cookie" == true
duration < 60000

# Negative quantity must be rejected
POST {{base}}/orders
Authorization: Bearer {{token}}
{"quantity": -1, "user": 42}
HTTP 422
[Asserts]
jsonpath "$.error.code" == "invalid_quantity"

# Never reached before the fix
GET {{base}}/login
HTTP *
`

func TestHurlFileReplayDiffAndExport(t *testing.T) {
	inBothModes(t, func(t *testing.T, setUp func(*project) *project) {
		var fixed atomic.Bool
		s := shop(t, &fixed)
		p := setUp(newProject(t, fmt.Sprintf("project = \"shop\"\n[env.dev]\nhosts = [%q]\nvars = { base = %q }\n", strings.TrimPrefix(s.URL, "http://"), s.URL)))
		p.env = append(p.env, "PASSWORD=hunter-two-2")
		p.write("orders.hurl", orders)

		out := p.argon(1, "run", "orders.hurl")
		if !strings.Contains(out, "FAIL status: expected 422, got 201") || strings.Contains(out, "Never reached") {
			t.Errorf("run: %s", out)
		}
		v := p.list()
		if len(v) != 3 || v[0].Why != "Negative quantity must be rejected" || v[1].Outcome != "passed" {
			t.Fatalf("a run must record each entry and stop at the failure: %+v", v)
		}

		fixed.Store(true)
		p.argon(0, "replay", "3")
		if v := p.list(); v[0].ReplayOf != 3 || v[0].Status != 422 {
			t.Errorf("replay: %+v", v[0])
		}
		diff := p.argon(0, "diff", "3", "4")
		if !strings.Contains(diff, "request body: same") || !strings.Contains(diff, `+     "code": "invalid_quantity"`) || !strings.Contains(diff, `-   "id": 1368,`) {
			t.Errorf("diff: %s", diff)
		}

		exported := p.argon(0, "export", "1", "2", "4")
		if strings.Contains(exported, "hunter") || !strings.Contains(exported, "password: {{PASSWORD}}") || !strings.Contains(exported, "# An order keeps") {
			t.Errorf("export: %s", exported)
		}
		p.write("again.hurl", exported)
		p.argon(0, "run", "again.hurl", "--session", "fresh")
		if again := p.argon(0, "export", "--session", "fresh"); again != exported {
			t.Errorf("exporting an exported file changed it:\n%s\n---\n%s", exported, again)
		}
		if _, err := exec.LookPath("hurl"); err == nil { // the real tool must read it too
			cmd := exec.Command("hurl", "--test", "--variable", "base="+s.URL, "--secret", "PASSWORD=hunter-two-2", "again.hurl")
			cmd.Dir = p.dir
			if out, err := cmd.CombinedOutput(); err != nil {
				t.Errorf("hurl: %v\n%s", err, out)
			}
		}

		p.argon(0, "send", "POST", s.URL+"/login", "--why", "typed", "--form", "password=typed-in-plain")
		if out := p.argon(2, "replay", "8"); !strings.Contains(out, "not kept") {
			t.Errorf("a request with a typed secret must not be replayed: %s", out)
		}
	})
}

func TestMistakesAreReportedBeforeSending(t *testing.T) {
	inBothModes(t, func(t *testing.T, setUp func(*project) *project) {
		var hits atomic.Int32
		s := serve(t, func(w http.ResponseWriter, r *http.Request) { hits.Add(1) })
		p := setUp(devProject(t, s.URL))
		p.write("x.hurl", "# fine\nGET "+s.URL+"\nHTTP 200\n\n# page title\nGET "+s.URL+"\nHTTP 200\n[Asserts]\nxpath \"//h1\" exists\n")
		p.write("nowhy.hurl", "GET "+s.URL+"\n")
		for _, c := range []struct {
			want string
			args []string
		}{
			{"line 9: query xpath is valid Hurl but argon does not support it", []string{"run", "x.hurl"}},
			{"say why", []string{"run", "nowhy.hurl"}},
			{"say why", []string{"send", "GET", s.URL}},
			{"{{MISSING}} has no value", []string{"send", "GET", s.URL, "--why", "x", "--bearer", "MISSING"}},
			{"unknown query", []string{"send", "GET", s.URL, "--why", "x", "--expect", "statsu == 200"}},
			{"not a full http", []string{"send", "GET", "/orders", "--why", "x"}},
			{"user and password", []string{"send", "GET", strings.Replace(s.URL, "://", "://me:pw@", 1), "--why", "x"}},
		} {
			if out := p.argon(2, c.args...); !strings.Contains(out, c.want) {
				t.Errorf("%v: %s", c.args, out)
			}
		}
		if hits.Load() != 0 || len(p.list()) != 0 {
			t.Error("something was sent or recorded")
		}
		if out := p.argon(0, "send", "GET", s.URL, "--why", "flags last", "--expect", "200"); !strings.Contains(out, "#1 GET") {
			t.Errorf("send: %s", out)
		}
	})
}

func TestRetryRecordsEveryAttempt(t *testing.T) {
	var hits atomic.Int32
	s := serve(t, func(w http.ResponseWriter, r *http.Request) {
		if hits.Add(1) < 3 {
			w.WriteHeader(503)
		}
	})
	p := devProject(t, s.URL)
	p.write("wait.hurl", "# Wait for the job\nGET "+s.URL+"\n[Options]\nretry: 5\nretry-interval: 10ms\nHTTP 200\n")
	p.argon(0, "run", "wait.hurl")
	if n := len(p.list()); n != 3 {
		t.Errorf("recorded %d attempts, want 3", n)
	}
}

func TestAnUnreachableServerSendsNothing(t *testing.T) {
	var hits atomic.Int32
	s := serve(t, func(w http.ResponseWriter, r *http.Request) { hits.Add(1) })
	gone := httptest.NewServer(nil)
	gone.Close()
	p := devProject(t, s.URL)
	p.env = append(p.env, "ARGON_SERVER="+gone.URL)
	out := p.argon(2, "send", "DELETE", s.URL, "--why", "x")
	if hits.Load() != 0 || !strings.Contains(out, "it was not sent") || !strings.Contains(out, "argon connect local") {
		t.Errorf("%d sent: %s", hits.Load(), out)
	}
}

// argon connects to the API while the request is being recorded.
func TestNothingIsSentBeforeItIsRecorded(t *testing.T) {
	for _, kind := range []string{"http", "https", "http2"} {
		t.Run(kind, func(t *testing.T) {
			t.Parallel()
			var recorded, refuse atomic.Bool
			var connections, hits, early, calls atomic.Int32
			api := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				hits.Add(1)
				if !recorded.Load() {
					early.Add(1)
				}
				fmt.Fprint(w, r.Proto)
			}))
			api.Config.ReadHeaderTimeout = 900 * time.Millisecond // of a connection that is not used
			api.Config.ErrorLog = log.New(io.Discard, "", 0)
			api.Config.ConnState = func(_ net.Conn, s http.ConnState) {
				if s == http.StateNew {
					connections.Add(1)
				}
			}
			api.EnableHTTP2 = kind == "http2"
			if kind == "http" {
				api.Start()
			} else {
				api.StartTLS()
			}
			t.Cleanup(api.Close)
			var slow atomic.Int64
			history, _ := tailnet(t, nil, func(h http.Handler) http.Handler {
				return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					calls.Add(1)
					if r.URL.Path == "/api/exchanges" {
						time.Sleep(time.Duration(slow.Load()))
						if refuse.Load() {
							http.Error(w, "disk full", 500)
							return
						}
						recorded.Store(true)
					}
					h.ServeHTTP(w, r)
				})
			})
			p := newProject(t, "project = \"shop\"\n[env.dev]\nhosts = [\""+api.Listener.Addr().String()+"\"]\n")
			p.env = append(p.env, "ARGON_SERVER="+history.URL)
			send := []string{"send", "POST", api.URL, "--why", "x", "--insecure", "--json", "--body", "{}"}

			slow.Store(int64(300 * time.Millisecond))
			refuse.Store(true)
			if out := p.argon(2, send...); hits.Load() != 0 || connections.Load() != 1 || !strings.Contains(out, "it was not sent") {
				t.Errorf("%d sent on %d connections: %s", hits.Load(), connections.Load(), out)
			}

			// The wait is neither argon's to blame on the API nor part of the timeout.
			refuse.Store(false)
			calls.Store(0)
			var v view
			if err := json.Unmarshal([]byte(p.argon(0, append(send, "--timeout", "250ms")...)), &v); err != nil {
				t.Fatal(err)
			}
			if hits.Load() != 1 || early.Load() != 0 || v.DurationMS >= 250 || !strings.HasPrefix(v.Body, "HTTP/") || (kind == "http2") != (v.Body == "HTTP/2.0") {
				t.Errorf("%d sent, %d too early, %d ms, %q", hits.Load(), early.Load(), v.DurationMS, v.Body)
			}
			if calls.Load() != 2 {
				t.Errorf("%d requests to the argon server; to begin and to finish are enough", calls.Load())
			}

			// By then the API has closed the connection.
			slow.Store(int64(1200 * time.Millisecond))
			if out := p.argon(0, send...); hits.Load() != 2 {
				t.Errorf("%d sent: %s", hits.Load(), out)
			}
		})
	}
}

func TestAResultThatCannotBeRecordedIsNotHidden(t *testing.T) {
	var hits atomic.Int32
	api := serve(t, func(w http.ResponseWriter, r *http.Request) { hits.Add(1); w.WriteHeader(201) })
	broken, _ := tailnet(t, nil, func(h http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if strings.HasSuffix(r.URL.Path, "/finish") {
				http.Error(w, "disk full", 500)
				return
			}
			h.ServeHTTP(w, r)
		})
	})
	p := devProject(t, api.URL)
	p.env = append(p.env, "ARGON_SERVER="+broken.URL)
	if out := p.argon(2, "send", "POST", api.URL, "--why", "x"); hits.Load() != 1 || !strings.Contains(out, "WAS sent and answered with status 201") {
		t.Errorf("an agent must learn that the request went out: %s", out)
	}

	// Here the result arrives, and only the answer to it is lost.
	var lost atomic.Bool
	flaky, _ := tailnet(t, nil, func(h http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if strings.HasSuffix(r.URL.Path, "/finish") && lost.CompareAndSwap(false, true) {
				h.ServeHTTP(httptest.NewRecorder(), r)
				panic(http.ErrAbortHandler)
			}
			h.ServeHTTP(w, r)
		})
	})
	p.env = append(p.env, "ARGON_SERVER="+flaky.URL)
	if out := p.argon(0, "send", "POST", api.URL, "--why", "x", "--expect", "201"); !strings.Contains(out, "ok   status == 201") {
		t.Errorf("retry: %s", out)
	}
	if v := p.list(); len(v) != 1 || v[0].Outcome != "passed" || v[0].Machine != "laptop" {
		t.Errorf("recorded %+v", v)
	}
}

func TestMachinesShareAProjectButNotASession(t *testing.T) {
	api := serve(t, func(w http.ResponseWriter, r *http.Request) {})
	s, _ := tailnet(t, nil, nil)
	var ps []*project
	for _, machine := range []string{"laptop", "desktop"} {
		p := devProject(t, api.URL)
		p.env = append(p.env, "ARGON_SERVER="+s.URL, "ARGON_MACHINE="+machine)
		p.argon(0, "send", "GET", api.URL+"/"+machine, "--why", machine)
		ps = append(ps, p)
	}
	if v := ps[0].list(); len(v) != 2 {
		t.Errorf("the laptop sees %d requests of the project, want 2", len(v))
	}
	if out := ps[0].argon(0, "export", "--session", "test"); strings.Contains(out, "/laptop") || !strings.Contains(out, "/desktop") {
		t.Errorf("export must take one session, the latest: %s", out)
	}
	ps[0].argon(0, "replay", "2") // made on the other machine
}

func TestSkill(t *testing.T) {
	p := devProject(t, "localhost")
	p.env = append(p.env, "PATH=/usr/bin:/bin") // no agent of the person running the tests
	has := func(out string, want ...string) {
		t.Helper()
		for _, w := range want {
			if !strings.Contains(strings.Join(strings.Fields(out), " "), w) {
				t.Errorf("want %q in:\n%s", w, out)
			}
		}
	}
	shared := filepath.Join(p.home, ".agents", "skills", "argon", "SKILL.md")
	has(p.argon(0, "skill", "setup", "--dry-run"), "would be installed ~/.agents/skills/argon (no agent found)")
	if _, err := os.Stat(shared); err == nil {
		t.Fatal("--dry-run wrote a file")
	}

	theirs := filepath.Join(p.home, ".claude", "skills", "argon", "SKILL.md")
	os.MkdirAll(filepath.Dir(theirs), 0o700)
	os.WriteFile(theirs, []byte("mine"), 0o600)
	os.Mkdir(filepath.Join(p.home, ".codex"), 0o700)
	os.Mkdir(filepath.Join(p.home, ".omp"), 0o700)
	has(p.argon(1, "skill", "setup"), "conflict, foreign ~/.claude/skills/argon (Claude Code)", "installed ~/.agents/skills/argon (Codex, omp)")
	has(p.argon(0, "skill", "status"), "Claude Code (found) skill foreign", "Codex (found) skill current", "Pi (not found) skill current")
	has(p.argon(0, "skill", "setup", "--agent", "codex"), "current ~/.agents")
	os.WriteFile(shared, append([]byte("old "), skillMark...), 0o600)
	has(p.argon(0, "skill", "status"), "Codex (found) skill outdated")
	has(p.argon(0, "skill", "setup", "--agent", "codex"), "updated ~/.agents")
	has(p.argon(0, "skill", "remove"), "removed ~/.agents", "left alone, foreign ~/.claude")
	if data, _ := os.ReadFile(theirs); string(data) != "mine" {
		t.Error("a skill argon did not install was changed")
	}
	if _, err := os.Stat(filepath.Dir(shared)); !os.IsNotExist(err) {
		t.Error("the directory was left behind")
	}
	has(p.argon(0, "skill", "setup", "--force", "--agent", "claude"), "replaced ~/.claude")
	has(p.argon(2, "skill", "setup", "--agent", "nope"), "unknown agent")

	os.Mkdir(filepath.Join(p.dir, ".git"), 0o700)
	os.Mkdir(filepath.Join(p.dir, "sub"), 0o700)
	cmd := p.command("skill", "setup", "--project", "--agent", "claude", "--json")
	cmd.Dir = filepath.Join(p.dir, "sub")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Errorf("%v: %s", err, out)
	}
	if _, err := os.Stat(filepath.Join(p.dir, ".claude", "skills", "argon", "SKILL.md")); err != nil {
		t.Error("--project must use the root of the repository")
	}
	has(p.argon(0, "skill", "show"), "# argon")
}

// release is what a server offers for download: this test binary as argon.
func release(t *testing.T, version string, damaged bool) fstest.MapFS {
	t.Helper()
	exe, err := os.ReadFile(os.Args[0])
	if err != nil {
		t.Fatal(err)
	}
	var archive bytes.Buffer
	gz := gzip.NewWriter(&archive)
	w := tar.NewWriter(gz)
	w.WriteHeader(&tar.Header{Name: "argon", Mode: 0o755, Size: int64(len(exe)), Typeflag: tar.TypeReg})
	w.Write(exe)
	w.Close()
	gz.Close()
	name := fmt.Sprintf("argon_%s_%s.tar.gz", runtime.GOOS, runtime.GOARCH)
	sums := fmt.Sprintf("%x  %s\n", sha256.Sum256(archive.Bytes()), name)
	if damaged {
		archive.WriteByte(0)
	}
	return fstest.MapFS{"version.txt": {Data: []byte(version + "\n")}, "checksums.txt": {Data: []byte(sums)}, name: {Data: archive.Bytes()}}
}

func TestInstallWithCurlThenUpdate(t *testing.T) {
	home := t.TempDir()
	installed := filepath.Join(home, ".local", "bin", "argon")
	run := func(name string, args ...string) (string, error) {
		cmd := exec.Command(name, args...)
		cmd.Env = []string{"HOME=" + home, "PATH=/usr/bin:/bin:/usr/sbin:/sbin", "SHELL=/usr/local/bin/fish", "ARGON_TEST_MAIN=1"}
		out, err := cmd.CombinedOutput()
		return string(out), err
	}
	install := func(url string) (string, error) { return run("sh", "-c", "curl -fsSL "+url+"/install.sh | sh") }

	bad, _ := tailnet(t, release(t, version, true), nil)
	if out, err := install(bad.URL); err == nil || !strings.Contains(out, "checksum") {
		t.Fatalf("a damaged download was accepted: %v\n%s", err, out)
	}
	if _, err := os.Stat(installed); err == nil {
		t.Fatal("a damaged download was installed")
	}
	same, _ := tailnet(t, release(t, version, false), nil)
	out, err := install(same.URL)
	if err != nil || !strings.Contains(out, "the history is kept on "+same.URL) || !strings.Contains(out, "as me@example.com") || !strings.Contains(out, "fish_add_path") {
		t.Fatalf("install: %v\n%s", err, out)
	}
	before, _ := os.Stat(installed)
	unchanged := func() bool { now, err := os.Stat(installed); return err == nil && os.SameFile(before, now) }
	expect := func(want string, keep bool, args ...string) {
		t.Helper()
		out, _ := run(installed, args...)
		if !strings.Contains(out, want) || unchanged() != keep {
			t.Errorf("argon %v: %s (unchanged: %t)", args, out, unchanged())
		}
	}
	expect("is up to date", true, "update")
	expect("nothing was changed", true, "connect", "http://127.0.0.1:1")
	expect("must be an address", true, "connect", "http://argon.example.com")

	expect("the history is kept on "+bad.URL, true, "connect", bad.URL)
	expect("checksum", true, "update", "--force")
	next, _ := tailnet(t, release(t, "9.9.9", false), nil)
	expect("the history is kept on "+next.URL, true, "connect", next.URL)
	expect("has argon 9.9.9", true, "update", "--check")
	expect("would update", true, "update", "--dry-run")
	expect("to 9.9.9", false, "update")
	expect("on this machine", false, "connect", "local")
	expect("none is connected", false, "update")
	if left, _ := filepath.Glob(filepath.Join(filepath.Dir(installed), ".argon*")); len(left) > 0 {
		t.Errorf("left behind: %v", left)
	}
}

func TestServeStopsWithAnOpenStream(t *testing.T) {
	p := devProject(t, "localhost")
	cmd := p.command("serve", "--addr", "127.0.0.1:0")
	pipe, _ := cmd.StderrPipe()
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	buf := make([]byte, 4096)
	n, _ := pipe.Read(buf)
	_, rest, _ := strings.Cut(string(buf[:n]), "http://")
	host, rest, _ := strings.Cut(rest, "/#token=")
	req, _ := http.NewRequest("GET", "http://"+host+"/api/events", nil)
	req.Header.Set("Authorization", "Bearer "+strings.Fields(rest)[0])
	resp, err := http.DefaultClient.Do(req)
	if err != nil || resp.StatusCode != 200 {
		t.Fatalf("events: %v %v", resp, err)
	}
	defer resp.Body.Close()
	cmd.Process.Signal(os.Interrupt)
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	select {
	case err := <-done:
		if err != nil {
			t.Error(err)
		}
	case <-time.After(4 * time.Second):
		cmd.Process.Kill()
		t.Error("serve did not stop")
	}
}
