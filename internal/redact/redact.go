// Package redact removes secret values from everything argon stores or prints.
package redact

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"encoding/json/jsontext"
	"fmt"
	"io"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// Mark is what replaces the value of the secret called name.
func Mark(name string) string { return "[REDACTED:" + name + "]" }

// HasMark reports whether s contains a replaced value.
func HasMark(s string) bool { return strings.Contains(s, "[REDACTED:") }

var (
	// placeholder is text that already hides its value: a mark, or a {{name}}
	// in a request template.
	placeholder = regexp.MustCompile(`^(\[REDACTED:[^\]]*\]|\{\{[^{}]+\}\})$`)
	looseField  = regexp.MustCompile(`(?i)"(access[_-]?token|refresh[_-]?token|id[_-]?token|password|client[_-]?secret)"(\s*:\s*)"((?:[^"\\]|\\.)*)"`)
)

// Hidden reports whether s already hides its value.
func Hidden(s string) bool { return placeholder.MatchString(s) }

const minLearned = 8

// plainName writes name into buf in lower case, without _ and -. It gives up on
// a name that does not fit. Every field of every body passes here, so it
// allocates nothing.
func plainName(name string, buf []byte) []byte {
	for i := range len(name) {
		c := name[i]
		switch {
		case c == '_' || c == '-':
			continue
		case len(buf) == cap(buf):
			return nil
		case 'A' <= c && c <= 'Z':
			c += 'a' - 'A'
		}
		buf = append(buf, c)
	}
	return buf
}

const longestName = len("refreshtoken")

func secretField(name string) bool {
	var buf [longestName]byte
	switch string(plainName(name, buf[:0])) {
	case "accesstoken", "refreshtoken", "idtoken", "password", "clientsecret":
		return true
	}
	return false
}

// SecretParam reports whether a form or query parameter carries a secret.
func SecretParam(name string) bool {
	var buf [longestName]byte
	switch string(plainName(name, buf[:0])) {
	case "token", "apikey", "secret":
		return true
	}
	return secretField(name)
}

// SecretHeader reports whether a header carries credentials.
func SecretHeader(name string) bool {
	switch strings.ToLower(name) {
	case "authorization", "proxy-authorization", "cookie", "set-cookie", "x-api-key":
		return true
	}
	return false
}

// Redactor replaces known values, and values in places known to hold secrets.
// It learns: a password found in a request body is also hidden in the response.
type Redactor struct {
	names    map[string]string // value -> name
	paths    []Path
	replacer *strings.Replacer // nil when names changed
	forms    []string          // what replacer looks for

	// The last body, since that of a request is also in its template.
	last struct {
		form     bool
		names    int // how many were known
		in, safe []byte
	}
}

func New(paths []string) (*Redactor, error) {
	r := &Redactor{names: map[string]string{}}
	for _, s := range paths {
		p, err := ParsePath(s)
		if err != nil {
			return nil, err
		}
		if len(p) == 0 {
			return nil, fmt.Errorf("redact path %q covers the whole body", s)
		}
		r.paths = append(r.paths, p)
	}
	return r, nil
}

// Add hides value everywhere from now on. The first name for a value wins.
func (r *Redactor) Add(name, value string) {
	if value == "" || r.names[value] != "" {
		return
	}
	r.names[value] = name
	r.replacer = nil
}

// Learn is Add for a value found by its place. Short ones are left out, since
// they would match unrelated text.
func (r *Redactor) Learn(name, value string) {
	if len(value) >= minLearned && !Hidden(value) {
		r.Add(name, value)
	}
}

// Text replaces every known value, in each encoding it may appear in.
func (r *Redactor) Text(s string) string {
	if len(r.names) == 0 || s == "" {
		return s
	}
	if r.replacer == nil {
		type pair struct{ old, new string }
		var pairs []pair
		for value, name := range r.names {
			for _, form := range encodings(value) {
				pairs = append(pairs, pair{form, Mark(name)})
			}
		}
		// The longest form wins, so no tail of a value is left behind.
		slices.SortFunc(pairs, func(a, b pair) int {
			if d := len(b.old) - len(a.old); d != 0 {
				return d
			}
			return strings.Compare(a.old, b.old)
		})
		var args []string
		r.forms = r.forms[:0]
		for _, p := range pairs {
			args = append(args, p.old, p.new)
			r.forms = append(r.forms, p.old)
		}
		r.replacer = strings.NewReplacer(args...)
	}
	// Most text holds no secret, and looking for each is much faster than Replace.
	if !slices.ContainsFunc(r.forms, func(form string) bool { return strings.Contains(s, form) }) {
		return s
	}
	return r.replacer.Replace(s)
}

func encodings(value string) []string {
	query := url.QueryEscape(value)
	path := url.PathEscape(value)
	quoted, _ := json.Marshal(value)
	var plain bytes.Buffer
	enc := json.NewEncoder(&plain)
	enc.SetEscapeHTML(false)
	enc.Encode(value)
	forms := []string{
		value, query, path, strings.ReplaceAll(query, "+", "%20"),
		lowerHex(query), lowerHex(path),
		string(quoted[1 : len(quoted)-1]),
		strings.Trim(strings.TrimSpace(plain.String()), `"`),
		strings.ReplaceAll(value, "/", `\/`),
	}
	// Base64 of a longer text holds the value at one of three alignments. Only
	// the characters that depend on the value alone can be matched.
	for shift := range 3 {
		padded := append(make([]byte, shift), value...)
		for _, e := range []*base64.Encoding{base64.RawStdEncoding, base64.RawURLEncoding} {
			full := e.EncodeToString(padded)
			from, to := (shift*8+5)/6, len(padded)*8/6
			if to-from >= minLearned {
				forms = append(forms, full[from:to])
			}
			if shift == 0 {
				forms = append(forms, full)
			}
		}
	}
	slices.Sort(forms)
	forms = slices.Compact(forms)
	return slices.DeleteFunc(forms, func(s string) bool { return s == "" })
}

var hexEscape = regexp.MustCompile(`%[0-9A-F]{2}`)

func lowerHex(s string) string { return hexEscape.ReplaceAllStringFunc(s, strings.ToLower) }

// LearnHeaders remembers the credentials in headers, so they are hidden
// wherever else they show up.
func (r *Redactor) LearnHeaders(headers [][2]string) {
	for _, h := range headers {
		if !SecretHeader(h[0]) {
			continue
		}
		switch strings.ToLower(h[0]) {
		case "cookie":
			for _, part := range strings.Split(h[1], ";") {
				_, value, _ := strings.Cut(strings.TrimSpace(part), "=")
				r.Learn(h[0], value)
			}
		case "set-cookie":
			first, _, _ := strings.Cut(h[1], ";")
			_, value, _ := strings.Cut(first, "=")
			r.Learn(h[0], value)
		default:
			_, credential := splitScheme(h[1])
			r.Learn(h[0], credential)
		}
	}
}

func splitScheme(value string) (scheme, credential string) {
	if scheme, credential, ok := strings.Cut(value, " "); ok {
		return scheme + " ", credential
	}
	return "", value
}

// Headers returns a copy of headers without secret values. Cookie names and
// authorization schemes stay readable.
func (r *Redactor) Headers(headers [][2]string) [][2]string {
	out := make([][2]string, len(headers))
	for i, h := range headers {
		name, value := h[0], r.Text(h[1])
		hide := func(v string) string {
			if v == "" || Hidden(v) {
				return v
			}
			return Mark(name)
		}
		switch strings.ToLower(name) {
		case "cookie":
			parts := strings.Split(value, ";")
			for j, part := range parts {
				if key, v, ok := strings.Cut(part, "="); ok {
					parts[j] = key + "=" + hide(v)
				} else {
					parts[j] = hide(part)
				}
			}
			value = strings.Join(parts, ";")
		case "set-cookie":
			first, attrs, more := strings.Cut(value, ";")
			if key, v, ok := strings.Cut(first, "="); ok {
				first = key + "=" + hide(v)
			} else {
				first = hide(first)
			}
			value = first
			if more {
				value += ";" + attrs
			}
		case "location", "referer":
			value = r.URL(h[1])
		default:
			if SecretHeader(name) {
				scheme, credential := splitScheme(value)
				value = scheme + hide(credential)
			}
		}
		out[i] = [2]string{name, value}
	}
	return out
}

// URL hides known values and secret query parameters.
func (r *Redactor) URL(raw string) string {
	raw = r.Text(raw)
	head, query, ok := strings.Cut(raw, "?")
	if !ok {
		return raw
	}
	query, fragment, more := strings.Cut(query, "#")
	query = r.params(query)
	if more {
		query += "#" + fragment
	}
	return head + "?" + query
}

func (r *Redactor) params(s string) string {
	parts := strings.Split(s, "&")
	for i, part := range parts {
		key, value, ok := strings.Cut(part, "=")
		name, err := url.QueryUnescape(key)
		if err != nil {
			name = key
		}
		if !ok || value == "" || Hidden(value) || !SecretParam(name) {
			continue
		}
		if plain, err := url.QueryUnescape(value); err == nil {
			r.Learn(name, plain)
		}
		parts[i] = key + "=" + Mark(name)
	}
	return strings.Join(parts, "&")
}

// Body returns body without secret values, keeping its formatting.
func (r *Redactor) Body(contentType string, body []byte) []byte {
	if len(body) == 0 {
		return body
	}
	form := strings.HasPrefix(strings.ToLower(contentType), "application/x-www-form-urlencoded")
	if r.last.form == form && r.last.names == len(r.names) && bytes.Equal(r.last.in, body) {
		return r.last.safe
	}
	text := r.Text(string(body))
	if form {
		text = r.params(text)
	} else if start := strings.TrimLeft(text, " \t\r\n"); start != "" && (start[0] == '{' || start[0] == '[') {
		text = r.json(text)
	}
	// Fields found just now may repeat elsewhere in the body.
	safe := []byte(r.Text(text))
	r.last.form, r.last.names, r.last.in, r.last.safe = form, len(r.names), body, safe
	return safe
}

// json replaces the values of secret fields. It edits the text in place
// instead of re-encoding, so key order, spacing and numbers stay as sent.
func (r *Redactor) json(text string) string {
	type span struct {
		from, to int
		name     string
	}
	var spans []span
	dec := jsontext.NewDecoder(strings.NewReader(text), jsontext.AllowDuplicateNames(true), jsontext.AllowInvalidUTF8(true))
	var at []string // kept only when there are paths to compare it with
	var walk func() error
	hide := func(key string) error {
		raw, err := dec.ReadValue()
		if err != nil {
			return err
		}
		to := int(dec.InputOffset())
		var s string
		if json.Unmarshal(raw, &s) == nil {
			if s == "" || Hidden(s) {
				return nil // also covers null
			}
			r.Learn(key, s)
		}
		spans = append(spans, span{to - len(raw), to, key})
		return nil
	}
	inside := func(key string) error {
		at = append(at, key)
		defer func() { at = at[:len(at)-1] }()
		if slices.ContainsFunc(r.paths, func(p Path) bool { return p.matches(at) }) {
			return hide(key)
		}
		return walk()
	}
	walk = func() error {
		switch dec.PeekKind() {
		case '{':
			if _, err := dec.ReadToken(); err != nil {
				return err
			}
			for dec.PeekKind() != '}' {
				name, err := dec.ReadValue() // the decoder's own copy, until it reads on
				if err != nil {
					return err
				}
				name = name[1 : len(name)-1]
				if bytes.IndexByte(name, '\\') >= 0 {
					if name, err = jsontext.AppendUnquote(nil, `"`+string(name)+`"`); err != nil {
						return err
					}
				}
				switch {
				case secretField(string(name)):
					err = hide(string(name))
				case len(r.paths) > 0:
					err = inside(string(name))
				default:
					err = walk()
				}
				if err != nil {
					return err
				}
			}
			_, err := dec.ReadToken()
			return err
		case '[':
			if _, err := dec.ReadToken(); err != nil {
				return err
			}
			for i := 0; dec.PeekKind() != ']'; i++ {
				var err error
				if len(r.paths) > 0 {
					err = inside(strconv.Itoa(i))
				} else {
					err = walk()
				}
				if err != nil {
					return err
				}
			}
			_, err := dec.ReadToken()
			return err
		}
		return dec.SkipValue()
	}
	var err error
	for err == nil { // newline-delimited JSON has several values
		err = walk()
	}
	if err == io.EOF {
		err = nil
	}
	if len(spans) == 0 && err == nil {
		return text
	}
	var out strings.Builder
	last := 0
	for _, s := range spans {
		quoted, _ := json.Marshal(Mark(s.name))
		out.WriteString(text[last:s.from])
		out.Write(quoted)
		last = s.to
	}
	out.WriteString(text[last:])
	result := out.String()
	if err != nil { // cut off or not quite JSON: match the usual fields as text
		result = looseField.ReplaceAllStringFunc(result, func(m string) string {
			g := looseField.FindStringSubmatch(m)
			if g[3] == "" || Hidden(g[3]) {
				return m
			}
			r.Learn(g[1], g[3])
			return `"` + g[1] + `"` + g[2] + `"` + Mark(g[1]) + `"`
		})
	}
	return result
}
