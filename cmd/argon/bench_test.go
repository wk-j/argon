package main

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/rand"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// BenchmarkSend measures what an agent waits for: a whole Argon process, for
// every type of request, against an API that answers at once. Run it with
// `make bench`.
//
// ARGON_BENCH_BASE names an older Argon to compare with. The two take turns, so
// what else the machine does slows both alike.
func BenchmarkSend(b *testing.B) {
	bins := []benchBin{{"", buildArgon(b)}}
	if base := os.Getenv("ARGON_BENCH_BASE"); base != "" {
		bins = append(bins, benchBin{"base-", base})
	}
	api := benchAPI(b)
	for _, mode := range []string{"local", "server", "tailnet"} {
		b.Run(mode, func(b *testing.B) {
			for _, c := range benchCases(api) {
				b.Run(c.name, func(b *testing.B) {
					projects := make([]*project, len(bins))
					for i, bin := range bins {
						p := newProject(b, api.toml())
						p.bin = bin.path
						p.env = append(p.env, "API_TOKEN=a-long-secret-token")
						if mode != "local" {
							var change func(http.Handler) http.Handler
							if mode == "tailnet" {
								change = distant
							}
							s, _ := tailnet(b, nil, change)
							p.env = append(p.env, "ARGON_SERVER="+s.URL)
						}
						for name, data := range c.files {
							p.write(name, data)
						}
						for _, args := range c.before {
							p.argon(0, args...)
						}
						p.argon(c.exit, c.args...) // the first makes the database
						projects[i] = p
					}
					took := make([][]time.Duration, len(bins))
					for b.Loop() {
						for i, p := range projects {
							cmd := p.command(c.args...)
							if c.stdin != "" {
								cmd.Stdin = strings.NewReader(c.stdin)
							}
							start := time.Now()
							cmd.Run()
							took[i] = append(took[i], time.Since(start))
							if got := cmd.ProcessState.ExitCode(); got != c.exit {
								b.Fatalf("exit %d, want %d", got, c.exit)
							}
						}
					}
					b.ReportMetric(0, "ns/op") // left out: it would add both up
					for i, bin := range bins {
						slices.Sort(took[i])
						for _, m := range []struct {
							unit string
							at   int
						}{{"ms", 50}, {"ms-p90", 90}} {
							d := took[i][(len(took[i])-1)*m.at/100] - c.wait
							b.ReportMetric(float64(d.Microseconds())/1000, bin.prefix+m.unit)
						}
					}
				})
			}
		})
	}
	// What the same costs without Argon.
	if curl, err := exec.LookPath("curl"); err == nil {
		b.Run("curl/get", func(b *testing.B) {
			var took []time.Duration
			for b.Loop() {
				start := time.Now()
				if err := exec.Command(curl, "-s", api.url+"/json").Run(); err != nil {
					b.Fatal(err)
				}
				took = append(took, time.Since(start))
			}
			slices.Sort(took)
			b.ReportMetric(0, "ns/op")
			b.ReportMetric(float64(took[len(took)/2].Microseconds())/1000, "ms")
		})
	}
}

type benchBin struct{ prefix, path string }

// buildArgon builds Argon as it is released: the test binary would start slower.
func buildArgon(b *testing.B) string {
	bin := filepath.Join(b.TempDir(), "argon")
	if out, err := exec.Command("go", "build", "-trimpath", "-ldflags", "-s -w", "-o", bin, ".").CombinedOutput(); err != nil {
		b.Fatalf("%v\n%s", err, out)
	}
	return bin
}

// How far an Argon server on a tailnet was from an agent when this was written:
// DNS, TCP and TLS take several round trips, and the certificate is checked.
const (
	connecting = 38 * time.Millisecond
	roundTrip  = 10 * time.Millisecond
)

// distant makes the first request of each connection wait for connecting, and
// every request for a round trip.
func distant(h http.Handler) http.Handler {
	var known sync.Map
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, ok := known.LoadOrStore(r.RemoteAddr, true); !ok {
			time.Sleep(connecting)
		}
		time.Sleep(roundTrip)
		h.ServeHTTP(w, r)
	})
}

type benchTarget struct{ url, tls, http2, closed, far string }

func (t benchTarget) toml() string {
	var hosts []string
	for _, u := range []string{t.url, t.tls, t.http2, t.closed, t.far} {
		_, host, _ := strings.Cut(u, "://")
		hosts = append(hosts, fmt.Sprintf("%q", host))
	}
	return "project = \"bench\"\n[env.dev]\nhosts = [" + strings.Join(hosts, ", ") + "]\nvars = { base = \"" + t.url + "\" }\n"
}

// jsonOf is a JSON list of about size bytes.
func jsonOf(size int) string {
	const item = `{"id":%d,"name":"An item of a list","price":19.5,"tags":["a","b"],"owner":{"id":7,"email":"someone@example.com"}}`
	var out strings.Builder
	out.WriteString(`{"token":"a-token-of-a-session","items":[`)
	for i := 0; out.Len() < size; i++ {
		if i > 0 {
			out.WriteByte(',')
		}
		fmt.Fprintf(&out, item, i)
	}
	out.WriteString("]}")
	return out.String()
}

// benchAPI answers everything at once.
func benchAPI(b *testing.B) benchTarget {
	answers := map[string][]byte{"/json": []byte(jsonOf(1 << 10)), "/json-1mb": []byte(jsonOf(1 << 20)), "/json-9mb": []byte(jsonOf(9 << 20)), "/image": make([]byte, 200<<10)}
	rand.Read(answers["/image"])
	var small bytes.Buffer
	z := gzip.NewWriter(&small)
	z.Write([]byte(jsonOf(100 << 10)))
	z.Close()
	h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.Copy(io.Discard, r.Body)
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/image":
			w.Header().Set("Content-Type", "image/png")
		case "/empty":
			w.WriteHeader(204)
		case "/broken":
			w.WriteHeader(500)
			w.Write([]byte(`{"error":"it broke"}`))
		case "/gzip":
			w.Header().Set("Content-Encoding", "gzip")
			w.Write(small.Bytes())
		case "/stream":
			for range 20 {
				fmt.Fprintln(w, `{"event":"tick"}`)
				w.(http.Flusher).Flush()
			}
		case "/moved":
			http.Redirect(w, r, "/moved-again", http.StatusFound)
		case "/moved-again":
			http.Redirect(w, r, "/json", http.StatusFound)
		case "/cookie":
			http.SetCookie(w, &http.Cookie{Name: "sid", Value: "a-session-cookie"})
		case "/slow":
			<-r.Context().Done()
		}
		if data := answers[r.URL.Path]; r.Method != "HEAD" {
			w.Write(data)
		}
	})
	plain := httptest.NewServer(h)
	secure := httptest.NewTLSServer(h)
	second := httptest.NewUnstartedServer(h)
	second.EnableHTTP2 = true
	second.StartTLS()
	// An API on the internet: it counts from when the connection was made.
	type accepted struct{}
	far := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		time.Sleep(connecting - time.Since(r.Context().Value(accepted{}).(time.Time)))
		time.Sleep(roundTrip)
		h(w, r)
	}))
	far.Config.ConnContext = func(ctx context.Context, _ net.Conn) context.Context {
		return context.WithValue(ctx, accepted{}, time.Now())
	}
	far.Start()
	for _, s := range []*httptest.Server{plain, secure, second, far} {
		s.Config.ErrorLog = nil
		b.Cleanup(s.Close)
	}
	closed, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		b.Fatal(err)
	}
	closed.Close()
	return benchTarget{plain.URL, secure.URL, second.URL, "http://" + closed.Addr().String(), far.URL}
}

type benchCase struct {
	name   string
	args   []string
	exit   int
	stdin  string
	files  map[string]string
	before [][]string
	wait   time.Duration // that was asked for, and is not Argon's
}

func benchCases(api benchTarget) []benchCase {
	send := func(method, path string, more ...string) []string {
		if strings.HasPrefix(path, "/") {
			path = api.url + path
		}
		return append([]string{"send", method, path, "--why", "measure"}, more...)
	}
	const item = `{"name":"An item","price":19.5,"tags":["a","b"]}`
	binary := sync.OnceValue(func() string { data := make([]byte, 1<<20); rand.Read(data); return string(data) })()
	var headers []string
	for i := range 20 {
		headers = append(headers, "--header", fmt.Sprintf("X-Header-%d: value %d", i, i))
	}
	const upload = "# upload\nPOST {{base}}/json\n[MultipartFormData]\nname: a file\nfile: file,data.bin;\nHTTP 200\n"
	return []benchCase{
		{name: "get", args: send("GET", "/json")},
		{name: "get-empty", args: send("GET", "/empty")},
		{name: "head", args: send("HEAD", "/json")},
		{name: "options", args: send("OPTIONS", "/empty")},
		{name: "delete", args: send("DELETE", "/empty")},
		{name: "post-json", args: send("POST", "/json", "--body", item)},
		{name: "put-json", args: send("PUT", "/json", "--body", item)},
		{name: "patch-json", args: send("PATCH", "/json", "--body", item)},
		{name: "post-form", args: send("POST", "/json", "--form", "name=An item", "--form", "price=19.5")},
		{name: "post-stdin", args: send("POST", "/json", "--body", "@-"), stdin: item},
		{name: "post-json-1mb", args: send("POST", "/empty", "--body", "@big.json"), files: map[string]string{"big.json": jsonOf(1 << 20)}},
		{name: "post-binary-1mb", args: send("POST", "/empty", "--body", "@data.bin"), files: map[string]string{"data.bin": binary}},
		{name: "post-multipart-1mb", args: []string{"run", "up.hurl"}, files: map[string]string{"data.bin": binary, "up.hurl": upload}},
		{name: "headers-20", args: send("GET", "/json", headers...)},
		{name: "bearer", args: send("GET", "/json", "--bearer", "API_TOKEN")},
		{name: "basic-auth", args: send("GET", "/json", "--user", "me:{{API_TOKEN}}")},
		{name: "cookie", args: send("GET", "/cookie")},
		{name: "expect-status", args: send("GET", "/json", "--expect", "200")},
		{name: "expect-5", args: send("GET", "/json", "--expect", "200", "--expect", `jsonpath "$.items" count > 1`, "--expect", `jsonpath "$.items[0].id" == 0`,
			"--expect", `header "Content-Type" contains "json"`, "--expect", `body contains "price"`)},
		{name: "expect-fails", args: send("GET", "/json", "--expect", "404"), exit: exitFailed},
		{name: "capture", args: send("GET", "/json", "--capture", `TOKEN: jsonpath "$.token" redact`)},
		{name: "captured", args: send("GET", "/json", "--bearer", "TOKEN"), before: [][]string{send("GET", "/json", "--capture", `TOKEN: jsonpath "$.token" redact`)}},
		{name: "redirects-2", args: send("GET", "/moved", "--location")},
		{name: "status-500", args: send("GET", "/broken")},
		{name: "gzip-100kb", args: send("GET", "/gzip")},
		{name: "stream", args: send("GET", "/stream")},
		{name: "json-1mb", args: send("GET", "/json-1mb")},
		{name: "json-9mb", args: send("GET", "/json-9mb")},
		{name: "image-200kb", args: send("GET", "/image")},
		{name: "bearer-json-1mb", args: send("GET", "/json-1mb", "--bearer", "API_TOKEN")},
		{name: "expect-5-json-1mb", args: send("GET", "/json-1mb", "--expect", "200", "--expect", `jsonpath "$.items" count > 1`, "--expect", `jsonpath "$.items[0].id" == 0`,
			"--expect", `header "Content-Type" contains "json"`, "--expect", `body contains "price"`)},
		{name: "far-api", args: send("GET", api.far+"/json")},
		{name: "https", args: send("GET", api.tls+"/json", "--insecure")},
		{name: "http2", args: send("GET", api.http2+"/json", "--insecure")},
		{name: "as-json", args: send("GET", "/json", "--json")},
		{name: "refused", args: send("GET", api.closed+"/json"), exit: exitNoResponse},
		{name: "timeout", args: send("GET", "/slow", "--timeout", "50ms"), exit: exitNoResponse, wait: 50 * time.Millisecond},
		{name: "blocked", args: send("GET", "http://elsewhere.example.com/"), exit: exitBlocked},
		{name: "replay", args: []string{"replay", "1"}, before: [][]string{send("POST", "/json", "--body", item)}},
		{name: "run-10", args: []string{"run", "ten.hurl"}, files: map[string]string{"ten.hurl": strings.Repeat("# measure\nGET {{base}}/json\nHTTP 200\n\n", 10)}},
	}
}
