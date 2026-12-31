// Package remote keeps the history on an argon server instead of this machine.
// Everything given to it is already redacted.
package remote

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/wk-j/argon/internal/store"
)

type Client struct {
	url       string
	userAgent string
	http      *http.Client
}

var _ store.History = (*Client)(nil)

// New uses the argon server at url, which has no trailing slash.
func New(url, userAgent string) *Client {
	return &Client{url: url, userAgent: userAgent, http: &http.Client{Timeout: 2 * time.Minute}}
}

// ErrUnreachable means the server did not answer.
var ErrUnreachable = errors.New("cannot be reached")

// statusError is an answer other than success.
type statusError struct {
	code    int
	message string
}

func (e *statusError) Error() string { return e.message }

// leastPacked is about what a new connection carries before it has to wait for
// an answer. Packing less than that saves no time.
const leastPacked = 12 << 10

func (c *Client) do(method, path string, in any) ([]byte, error) {
	if in == nil {
		return c.send(method, path, nil, false)
	}
	data, err := json.Marshal(in)
	if err != nil {
		return nil, err
	}
	// A server on this machine is reached faster than data can be packed.
	if len(data) >= leastPacked && strings.HasPrefix(c.url, "https:") {
		var packed bytes.Buffer
		w, _ := gzip.NewWriterLevel(&packed, gzip.BestSpeed)
		w.Write(data)
		w.Close()
		out, err := c.send(method, path, packed.Bytes(), true)
		var answer *statusError
		if !errors.As(err, &answer) || answer.code != http.StatusBadRequest {
			return out, err
		}
		// An older server, which cannot read it and has recorded nothing.
	}
	return c.send(method, path, data, false)
}

func (c *Client) send(method, path string, data []byte, packed bool) ([]byte, error) {
	var body io.Reader
	if data != nil {
		body = bytes.NewReader(data)
	}
	req, err := http.NewRequest(method, c.url+path, body)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", c.userAgent)
	if packed {
		req.Header.Set("Content-Encoding", "gzip")
	}
	resp, err := c.http.Do(req)
	if err != nil {
		var wrapped *url.Error
		if errors.As(err, &wrapped) {
			err = wrapped.Err
		}
		return nil, fmt.Errorf("the argon server %s %w: %w", c.url, ErrUnreachable, err)
	}
	defer resp.Body.Close()
	if data, err = io.ReadAll(resp.Body); err != nil {
		return nil, fmt.Errorf("the argon server %s %w: %w", c.url, ErrUnreachable, err)
	}
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		return data, nil
	}
	if resp.StatusCode == http.StatusNotFound && path != "/api/info" {
		return nil, store.ErrNotFound
	}
	var problem struct {
		Error string `json:"error"`
	}
	if json.Unmarshal(data, &problem) != nil || problem.Error == "" {
		problem.Error = resp.Status
	}
	return nil, &statusError{resp.StatusCode, fmt.Sprintf("the argon server %s says: %s", c.url, problem.Error)}
}

func (c *Client) call(method, path string, in, out any) error {
	data, err := c.do(method, path, in)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(data, out); err != nil {
		return fmt.Errorf("%s did not answer like an argon server", c.url)
	}
	return nil
}

// Info describes the server.
type Info struct {
	Name    string `json:"name"` // always "argon"
	Version string `json:"version"`
	User    string `json:"user"`              // who the server takes the caller for
	Install string `json:"install,omitempty"` // command that installs the CLI, when the server offers it
}

func (c *Client) Info() (*Info, error) {
	var info Info
	if err := c.call("GET", "/api/info", nil, &info); err != nil {
		return nil, err
	}
	if info.Name != "argon" {
		return nil, fmt.Errorf("%s is not an argon server", c.url)
	}
	return &info, nil
}

func (c *Client) Begin(r *store.Request) (int64, error) {
	var out struct {
		ID int64 `json:"id"`
	}
	err := c.call("POST", "/api/exchanges", r, &out)
	return out.ID, err
}

// Finish tries a few times: the request was already sent, so its result is
// worth more than a moment's wait.
func (c *Client) Finish(id int64, o *store.Outcome) (*store.Exchange, error) {
	path := "/api/exchanges/" + strconv.FormatInt(id, 10)
	for try := 1; ; try++ {
		var out store.Exchange
		err := c.call("POST", path+"/finish", o, &out)
		if err == nil {
			return &out, nil
		}
		var answer *statusError
		answered := errors.As(err, &answer)
		if answered && answer.code == http.StatusConflict && try > 1 {
			return c.Exchange(id) // an earlier try arrived, only its answer was lost
		}
		if try == 4 || (answered && answer.code < 500) || errors.Is(err, store.ErrNotFound) {
			return nil, err
		}
		time.Sleep(time.Duration(try) * 500 * time.Millisecond)
	}
}

func (c *Client) Exchange(id int64) (*store.Exchange, error) {
	var out store.Exchange
	if err := c.call("GET", "/api/exchanges/"+strconv.FormatInt(id, 10), nil, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *Client) Exchanges(f store.Filter) ([]*store.Exchange, error) {
	q := url.Values{"limit": {strconv.Itoa(f.Limit)}}
	set := func(key, value string) {
		if value != "" {
			q.Set(key, value)
		}
	}
	set("project", f.Project)
	set("title", f.Session)
	set("method", f.Method)
	set("route", f.Route)
	set("outcome", strings.Join(f.Outcome, ","))
	set("host", f.Host)
	set("q", f.Text)
	if f.SessionID != 0 {
		q.Set("session", strconv.FormatInt(f.SessionID, 10))
	}
	if !f.Since.IsZero() {
		q.Set("since", strconv.FormatInt(f.Since.UnixMilli(), 10))
	}
	var out struct {
		Exchanges []*store.Exchange `json:"exchanges"`
	}
	err := c.call("GET", "/api/exchanges?"+q.Encode(), nil, &out)
	return out.Exchanges, err
}

func (c *Client) Body(hash string) ([]byte, error) {
	if hash == "" {
		return nil, nil
	}
	return c.do("GET", "/api/bodies/"+hash, nil)
}
