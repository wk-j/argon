// Package hurl reads, evaluates and writes the Hurl file format
// (https://hurl.dev). argon sends the requests itself; this package never
// touches the network. A construct it does not support is an error with a line
// number, never something silently skipped.
package hurl

import (
	"fmt"
	"strings"
	"time"
)

// Error is a problem at a line of a Hurl file.
type Error struct {
	Line int
	Msg  string
}

func (e *Error) Error() string { return fmt.Sprintf("line %d: %s", e.Line, e.Msg) }

// Entry is one request and what is expected of its response. String fields may
// contain {{placeholders}}.
type Entry struct {
	Line      int
	Comment   string // the comment block right above the request
	Method    string
	URL       string
	Headers   []KV
	Query     []KV
	Form      []KV
	Cookies   []KV
	BasicAuth *KV
	Multipart []Part
	Options   Options
	Body      *Body
	Response  *Response
}

type KV struct{ Key, Value string }

type Part struct {
	Key         string
	Value       string
	FileName    string // set for a file part
	ContentType string
	Data        []byte
}

// Options are the [Options] argon understands.
type Options struct {
	Variables     []Variable
	Location      bool
	MaxRedirs     int
	MaxTime       time.Duration
	Delay         time.Duration
	Retry         int
	RetryInterval time.Duration
	Insecure      bool
	Skip          bool
}

type Variable struct {
	Name  string
	Value Value
}

// Body is either text, which may contain placeholders, or fixed bytes.
type Body struct {
	Lang string // "json", "xml", "graphql" or "" for plain text
	Text string
	Raw  bool // do not expand placeholders
	Data []byte

	checked bool // Text has been read, and is JSON
}

// WithText is b with another text, such as a redacted one.
func (b *Body) WithText(text string) *Body {
	c := *b
	c.checked = b.checked && text == b.Text
	c.Text = text
	return &c
}

type Response struct {
	Version  string // "" accepts any
	Status   int    // 0 accepts any
	Headers  []KV
	Captures []Capture
	Asserts  []Assert
	Body     *Body
}

type Capture struct {
	Name   string
	Query  Query
	Redact bool
	Text   string // the query as written
}

type Assert struct {
	Query Query
	Not   bool
	Pred  string
	Value *Value
	Text  string // the whole assert as written
	Want  string // the predicate as written, or its value alone for ==
}

type Query struct {
	Name    string
	Arg     *Value
	Filters []Filter
}

type Filter struct {
	Name string
	Args []Value
}

type kind int

const (
	kString  kind = iota // Str, may contain placeholders
	kLiteral             // Any: json.Number, bool or nil
	kBytes               // Bytes
	kRegex               // Str
	kExpr                // Expr: a lone {{placeholder}}, which keeps its type
)

type Value struct {
	kind  kind
	Str   string
	Any   any
	Bytes []byte
	Expr  *Expr
}

// Expr is the inside of a {{placeholder}}.
type Expr struct {
	Name    string
	Filters []Filter
}

// TextBody makes a body of text, recognising JSON. raw text is sent as is;
// otherwise its placeholders are expanded.
func TextBody(text string, raw bool) *Body {
	if isJSON(text) {
		return &Body{Lang: "json", Text: text, Raw: raw, checked: true}
	}
	return &Body{Text: text, Raw: raw}
}

// isJSON allows {{placeholders}} for values.
func isJSON(text string) bool {
	p := &parser{src: text}
	var err error
	func() { defer p.recover(&err); p.json() }()
	return err == nil && strings.TrimSpace(p.rest()) == ""
}
