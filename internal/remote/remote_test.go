package remote_test

import (
	"bytes"
	"crypto/tls"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/wk-j/argon/internal/remote"
	"github.com/wk-j/argon/internal/server"
	"github.com/wk-j/argon/internal/store"
)

func TestLargeRecordsArePackedWhenTheServerCanReadThem(t *testing.T) {
	transport := http.DefaultTransport.(*http.Transport)
	defer func(c *tls.Config) { transport.TLSClientConfig = c }(transport.TLSClientConfig)
	transport.TLSClientConfig = &tls.Config{InsecureSkipVerify: true}

	large := bytes.Repeat([]byte(`{"name":"an item of a list"}`), 40_000)
	for _, c := range []struct {
		name   string
		old    bool
		body   []byte
		packed int // of the two that begin and finish
		calls  int
	}{
		{"small", false, []byte("{}"), 0, 2},
		{"large", false, large, 2, 2},
		{"large, to a server that cannot read it", true, large, 2, 4},
	} {
		t.Run(c.name, func(t *testing.T) {
			db, err := store.Open(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			var packed, calls int
			var sent int64
			srv := httptest.NewUnstartedServer(nil)
			h := server.New(server.Options{Store: db, Files: fstest.MapFS{}, Tailnet: true, URLs: []string{"https://" + srv.Listener.Addr().String()}})
			srv.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls++
				sent += r.ContentLength
				r.Header.Set("Tailscale-User-Login", "me@example.com")
				if r.Header.Get("Content-Encoding") == "gzip" {
					packed++
					if c.old {
						r.Header.Del("Content-Encoding")
					}
				}
				h.ServeHTTP(w, r)
			})
			srv.StartTLS()
			defer srv.Close()

			client := remote.New(srv.URL, "test")
			id, err := client.Begin(&store.Request{Session: store.SessionRef{Project: "shop", Title: "s"}, Env: "dev", Why: "w", Method: "POST",
				URL: "http://x/", Host: "x", Hurl: "POST http://x/\n" + string(c.body), Body: c.body, Timeout: time.Second})
			if err != nil {
				t.Fatal(err)
			}
			ex, err := client.Finish(id, &store.Outcome{State: "done", Status: 200, Body: c.body, Size: int64(len(c.body))})
			if err != nil {
				t.Fatal(err)
			}
			if packed != c.packed || calls != c.calls {
				t.Errorf("%d of %d were packed", packed, calls)
			}
			if len(c.body) > 1000 && !c.old && sent > int64(len(c.body))/4 {
				t.Errorf("%d bytes were sent", sent)
			}
			stored, err := db.Exchange(id)
			if err != nil {
				t.Fatal(err)
			}
			request, _ := db.Body(stored.RequestHash)
			response, _ := db.Body(ex.ResponseHash)
			if !bytes.Equal(request, c.body) || !bytes.Equal(response, c.body) || !strings.HasSuffix(stored.Hurl, string(c.body)) {
				t.Error("what is stored is not what was sent")
			}
			if n, _ := db.Exchanges(store.Filter{Limit: 10}); len(n) != 1 {
				t.Errorf("%d requests recorded", len(n))
			}
		})
	}
}
