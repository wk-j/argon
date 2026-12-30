package hurl

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"unicode/utf8"
)

// ErrFormat means an entry cannot be written as Hurl without changing it.
var ErrFormat = errors.New("this body cannot be written in the Hurl format")

// Format writes the entry as Hurl text that parses back to the same request.
func (e *Entry) Format() (string, error) {
	var b strings.Builder
	line := func(format string, args ...any) { fmt.Fprintf(&b, format+"\n", args...) }
	pairs := func(section string, kvs []KV) {
		if len(kvs) == 0 {
			return
		}
		if section != "" {
			line("[%s]", section)
		}
		for _, kv := range kvs {
			line("%s: %s", escape(kv.Key, "#:"), escape(kv.Value, "#"))
		}
	}
	if e.Comment != "" {
		line("# %s", strings.Join(strings.Fields(e.Comment), " "))
	}
	line("%s %s", e.Method, escape(e.URL, "#"))
	pairs("", e.Headers)
	pairs("Query", e.Query)
	pairs("Form", e.Form)
	pairs("Cookies", e.Cookies)
	if e.BasicAuth != nil {
		pairs("BasicAuth", []KV{*e.BasicAuth})
	}
	if len(e.Multipart) > 0 {
		return "", ErrFormat // its files are not kept
	}
	var opts []string
	for _, v := range e.Options.Variables {
		text := Show(v.Value.Any)
		if v.Value.kind == kString {
			text = `"` + escape(v.Value.Str, `"`) + `"`
		}
		opts = append(opts, "variable: "+v.Name+"="+text)
	}
	if e.Options.Location {
		opts = append(opts, "location: true")
	}
	if e.Options.Insecure {
		opts = append(opts, "insecure: true")
	}
	if e.Options.MaxTime > 0 {
		opts = append(opts, fmt.Sprintf("max-time: %dms", e.Options.MaxTime.Milliseconds()))
	}
	if len(opts) > 0 {
		line("[Options]\n%s", strings.Join(opts, "\n"))
	}
	if e.Body != nil {
		text, err := e.Body.format()
		if err != nil {
			return "", err
		}
		line("%s", text)
	}
	if r := e.Response; r != nil {
		version, status := r.Version, "*"
		if version == "" {
			version = "HTTP"
		}
		if r.Status != 0 {
			status = fmt.Sprint(r.Status)
		}
		line("%s %s", version, status)
		pairs("", r.Headers)
		if len(r.Captures) > 0 {
			line("[Captures]")
			for _, c := range r.Captures {
				redact := ""
				if c.Redact {
					redact = " redact"
				}
				line("%s: %s%s", c.Name, c.Text, redact)
			}
		}
		if len(r.Asserts) > 0 {
			line("[Asserts]")
			for _, a := range r.Asserts {
				line("%s", a.Text)
			}
		}
		if r.Body != nil {
			text, err := r.Body.format()
			if err != nil {
				return "", err
			}
			line("%s", text)
		}
	}
	return b.String(), nil
}

// Literal makes a Value of a plain one. ok is false for lists, objects, bytes
// and dates, which an [Options] variable cannot hold.
func Literal(v any) (out Value, ok bool) {
	switch v := v.(type) {
	case string:
		return Value{Str: v}, true
	case nil, bool, json.Number:
		return Value{kind: kLiteral, Any: v}, true
	}
	return Value{}, false
}

// escape protects backslashes, line breaks and the bytes in special, but
// leaves placeholders alone.
func escape(s, special string) string {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if strings.HasPrefix(s[i:], "{{") {
			if end := strings.Index(s[i:], "}}"); end > 0 {
				b.WriteString(s[i : i+end+2])
				i += end + 1
				continue
			}
		}
		switch c := s[i]; {
		case c == '\n':
			b.WriteString(`\n`)
		case c == '\r':
			b.WriteString(`\r`)
		case c == '\t':
			b.WriteString(`\t`)
		case c == '\\' || strings.IndexByte(special, c) >= 0:
			b.WriteByte('\\')
			b.WriteByte(c)
		default:
			b.WriteByte(c)
		}
	}
	return b.String()
}

func (b *Body) format() (string, error) {
	encoded := func(data []byte) string { return "base64," + base64.StdEncoding.EncodeToString(data) + ";" }
	if b.Data != nil {
		return encoded(b.Data), nil
	}
	hasVars := !b.Raw && strings.Contains(b.Text, "{{")
	if b.Raw && strings.Contains(b.Text, "{{") || !utf8.ValidString(b.Text) {
		return encoded([]byte(b.Text)), nil
	}
	if b.Lang == "json" {
		p := &parser{src: b.Text}
		var err error
		func() { defer p.recover(&err); p.json() }()
		if err == nil && strings.TrimSpace(p.rest()) == "" {
			return strings.TrimSpace(b.Text), nil
		}
	}
	if b.Lang == "graphql" && !strings.Contains(b.Text, "```") {
		return "```graphql\n" + strings.TrimSuffix(b.Text, "\n") + "\n```", nil
	}
	if !strings.Contains(b.Text, "\n") {
		return "`" + escape(b.Text, "`#") + "`", nil
	}
	if strings.HasSuffix(b.Text, "\n") && !strings.ContainsAny(b.Text, "\r") {
		text := strings.NewReplacer(`\`, `\\`, "`", "\\`").Replace(b.Text)
		return "```\n" + text + "```", nil
	}
	if hasVars {
		return "", ErrFormat
	}
	return encoded([]byte(b.Text)), nil
}
