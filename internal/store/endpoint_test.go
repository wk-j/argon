package store

import (
	"slices"
	"testing"
)

func TestRoute(t *testing.T) {
	for url, want := range map[string]string{
		"http://localhost:8080/v1/orders/7?full=1":                 "/v1/orders/{id}",
		"http://x/orders/8#top":                                    "/orders/{id}",
		"http://x/orders/7/items/12":                               "/orders/{id}/items/{id}",
		"http://x/users/3f2b8c1e-9d44-4a57-8a0e-1f6f2f0d9b11/keys": "/users/{id}/keys",
		"http://x/commits/deadbeef42":                              "/commits/{id}",
		"http://x/customers/cus_9s6XKzkNRiz8i3":                    "/customers/{id}",
		"http://x/invoices/INV-2026-0042":                          "/invoices/{id}",
		"http://x/invoices/1042.pdf":                               "/invoices/{id}.pdf",
		"http://x/api/v2/reports":                                  "/api/v2/reports",
		"http://x/api/1.0/reports":                                 "/api/1.0/reports",
		"http://x/.well-known/oauth2-authorization-server":         "/.well-known/oauth2-authorization-server",
		"http://x/reset/[REDACTED:RESET_TOKEN]":                    "/reset/[REDACTED:RESET_TOKEN]",
		"http://x/facade":                                          "/facade",
		"http://x/orders/":                                         "/orders/",
		"http://x?next=http://y/z/1":                               "/",
		"http://x":                                                 "/",
	} {
		if got := Route(url); got != want {
			t.Errorf("%s: %s, want %s", url, got, want)
		}
	}
}

func TestEndpoints(t *testing.T) {
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	var session int64
	for i, r := range []struct {
		title, method, url string
		status             int // 0 for no response
	}{
		{"a", "GET", "http://x/orders/1", 500},
		{"a", "GET", "http://x/orders/2?full=1", 200},
		{"a", "POST", "http://x/orders", 0},
		{"a", "GET", "http://x/orders/3", 200},
		{"b", "GET", "http://x/orders/4", 500},
	} {
		id, err := s.Begin(&Request{Session: SessionRef{Project: "p", Title: r.title}, Method: r.method, URL: r.url})
		if err != nil {
			t.Fatal(err)
		}
		o := &Outcome{State: "done", Status: r.status}
		if r.status == 0 {
			o.State = "failed"
		}
		ex, err := s.Finish(id, o)
		if err != nil {
			t.Fatal(err)
		}
		if r.title == "a" {
			session = ex.SessionID
		}
		s.db.Exec("UPDATE exchanges SET created_at = ? WHERE id = ?", 1000+i*trendParts, id)
	}
	list, err := s.Endpoints(session, "")
	if err != nil || len(list) != 2 {
		t.Fatalf("%d endpoints, %v", len(list), err)
	}
	get, post := list[0], list[1]
	if get.Method != "GET" || get.Route != "/orders/{id}" || get.Total != 3 || get.Failed != 1 || get.Passed != 2 || get.PassedSince != 2 || get.LastFailedAt != 1000 {
		t.Errorf("GET: %+v", get)
	}
	if get.Trend[0] != trendFailed || get.Trend[trendParts-1] != trendPassed {
		t.Errorf("the trend must go from failed to passed: %v", get.Trend)
	}
	if post.NoResponse != 1 || slices.Max(post.Trend) != trendUnanswered {
		t.Errorf("POST: %+v", post)
	}
	if list, err := s.Endpoints(session, "full=1"); err != nil || len(list) != 1 || list[0].Total != 1 {
		t.Errorf("text must narrow the requests: %v %v", list, err)
	}
	found, err := s.Exchanges(Filter{SessionID: session, Method: "GET", Route: "/orders/{id}", Outcome: []string{"passed"}, Limit: 10})
	if err != nil || len(found) != 2 || found[0].URL != "http://x/orders/3" {
		t.Errorf("requests to one endpoint: %v %v", found, err)
	}
}
