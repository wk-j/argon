package hurl

import (
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var (
	requestLine  = regexp.MustCompile(`^[A-Z]+[ \t]+[^ \t\n]`)
	responseLine = regexp.MustCompile(`^HTTP(/[0-9.]+)?[ \t]+([0-9]+|\*)[ \t]*(#[^\n]*)?(\n|$)`)
	sectionLine  = regexp.MustCompile(`^\[([A-Z][A-Za-z]+)\]`)
	scalarBody   = regexp.MustCompile(`^(true|false|null|-?[0-9][0-9.eE+-]*)[ \t]*(\n|$)`)
	placeholderK = regexp.MustCompile(`^\{\{[^{}\n]*\}\}[^\n:]*:`)
	varName      = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_-]*$`)
)

type parser struct {
	src     string
	pos     int
	dir     string // directory file bodies are relative to
	comment string // comment block directly before pos
}

// Parse reads a whole Hurl file. dir is the directory of the file; bodies such
// as "file,data.json;" are read from it.
func Parse(src, dir string) (entries []*Entry, err error) {
	p := &parser{src: strings.ReplaceAll(strings.TrimPrefix(src, "\ufeff"), "\r\n", "\n"), dir: dir}
	defer p.recover(&err)
	for {
		p.blank()
		if p.eof() {
			return entries, nil
		}
		entries = append(entries, p.entry())
	}
}

// ParseAssert reads one assert, such as: jsonpath "$.id" == 7. A bare status
// code is short for: status == CODE.
func ParseAssert(s string) (a Assert, err error) {
	if code, err := strconv.Atoi(strings.TrimSpace(s)); err == nil {
		s = fmt.Sprintf("status == %d", code)
	}
	p := &parser{src: s}
	defer p.recover(&err)
	p.space()
	a = p.assert()
	return a, nil
}

// ParseCapture reads one capture, such as: token: jsonpath "$.token" redact.
func ParseCapture(s string) (c Capture, err error) {
	p := &parser{src: s}
	defer p.recover(&err)
	p.space()
	c = p.capture()
	return c, nil
}

func (p *parser) recover(err *error) {
	switch r := recover().(type) {
	case nil:
	case *Error:
		*err = r
	default:
		panic(r)
	}
}

func (p *parser) fail(format string, args ...any) {
	panic(&Error{1 + strings.Count(p.src[:min(p.pos, len(p.src))], "\n"), fmt.Sprintf(format, args...)})
}

func (p *parser) unsupported(what string) {
	p.fail("%s is valid Hurl but Argon does not support it", what)
}

func (p *parser) eof() bool             { return p.pos >= len(p.src) }
func (p *parser) rest() string          { return p.src[p.pos:] }
func (p *parser) at(prefix string) bool { return strings.HasPrefix(p.rest(), prefix) }

func (p *parser) take(prefix string) bool {
	if p.at(prefix) {
		p.pos += len(prefix)
		return true
	}
	return false
}

func (p *parser) space() {
	for !p.eof() && (p.src[p.pos] == ' ' || p.src[p.pos] == '\t') {
		p.pos++
	}
}

// blank skips blank lines and comments, remembering the last comment block.
func (p *parser) blank() {
	for {
		p.space()
		switch {
		case p.eof():
			return
		case p.at("\n"):
			p.pos++
			if p.comment != "" && !strings.HasSuffix(p.comment, "\n") {
				p.comment += "\n" // closed: the next comment starts a new block
			}
		case p.at("#"):
			line, _, _ := strings.Cut(p.rest(), "\n")
			p.pos += len(line)
			p.take("\n")
			text := strings.TrimSpace(strings.TrimLeft(line, "#"))
			if p.comment == "" || strings.HasSuffix(p.comment, "\n") {
				p.comment = text
			} else {
				p.comment = strings.TrimSpace(p.comment + " " + text)
			}
		default:
			return
		}
	}
}

// endLine consumes the rest of a line, which may hold only a comment.
func (p *parser) endLine() {
	p.space()
	if p.at("#") {
		line, _, _ := strings.Cut(p.rest(), "\n")
		p.pos += len(line)
	}
	if !p.eof() && !p.take("\n") {
		line, _, _ := strings.Cut(p.rest(), "\n")
		p.fail("unexpected %q", line)
	}
	p.comment = ""
}

func (p *parser) section() string {
	if m := sectionLine.FindStringSubmatch(p.rest()); m != nil {
		return m[1]
	}
	return ""
}

func (p *parser) atBody() bool {
	r := p.rest()
	if r == "" || p.section() != "" || placeholderK.MatchString(r) {
		return false
	}
	return strings.IndexByte("{[\"<`", r[0]) >= 0 || scalarBody.MatchString(r) ||
		p.at("base64,") || p.at("hex,") || p.at("file,")
}

// atPair reports whether the line is a "key: value" line.
func (p *parser) atPair() bool {
	r := p.rest()
	return r != "" && !requestLine.MatchString(r) && !responseLine.MatchString(r) && p.section() == "" && !p.atBody()
}

func (p *parser) entry() *Entry {
	e := &Entry{Line: 1 + strings.Count(p.src[:p.pos], "\n"), Comment: strings.TrimSpace(p.comment)}
	if !requestLine.MatchString(p.rest()) {
		line, _, _ := strings.Cut(p.rest(), "\n")
		p.fail("expected a request such as GET https://example.org, found %q", line)
	}
	start := p.pos
	for p.src[p.pos] >= 'A' && p.src[p.pos] <= 'Z' {
		p.pos++
	}
	e.Method = p.src[start:p.pos]
	p.space()
	e.URL = p.valueString()
	p.endLine()
	e.Headers = p.pairs()
	e.Options = Options{MaxRedirs: 10, RetryInterval: time.Second}
	for {
		p.blank()
		name := p.section()
		if name == "" {
			break
		}
		p.pos += len(name) + 2
		p.endLine()
		switch name {
		case "Query", "QueryStringParams":
			e.Query = append(e.Query, p.pairs()...)
		case "Form", "FormParams":
			e.Form = append(e.Form, p.pairs()...)
		case "Cookies":
			e.Cookies = append(e.Cookies, p.pairs()...)
		case "BasicAuth":
			if kv := p.pairs(); len(kv) == 1 {
				e.BasicAuth = &kv[0]
			} else {
				p.fail("[BasicAuth] needs exactly one user: password line")
			}
		case "Multipart", "MultipartFormData":
			p.multipart(e)
		case "Options":
			p.options(e)
		default:
			p.fail("unknown request section [%s]", name)
		}
	}
	if p.atBody() {
		e.Body = p.body()
		p.endLine()
	}
	if e.Body != nil && (e.Form != nil || e.Multipart != nil) {
		p.fail("a request cannot have both a body and form parameters")
	}
	p.blank()
	if responseLine.MatchString(p.rest()) {
		e.Response = p.response()
	}
	return e
}

func (p *parser) response() *Response {
	r := &Response{}
	m := responseLine.FindStringSubmatch(p.rest())
	if m[1] != "" {
		r.Version = "HTTP" + m[1]
	}
	if m[2] != "*" {
		r.Status, _ = strconv.Atoi(m[2])
	}
	p.pos += len(m[0])
	p.comment = ""
	r.Headers = p.pairs()
	for {
		p.blank()
		name := p.section()
		if name == "" {
			break
		}
		if name != "Captures" && name != "Asserts" {
			p.fail("unknown response section [%s]", name)
		}
		p.pos += len(name) + 2
		p.endLine()
		for {
			p.blank()
			if p.eof() || requestLine.MatchString(p.rest()) || p.section() != "" || p.atBody() {
				break
			}
			if name == "Captures" {
				r.Captures = append(r.Captures, p.capture())
			} else {
				r.Asserts = append(r.Asserts, p.assert())
			}
		}
	}
	if p.atBody() {
		r.Body = p.body()
		p.endLine()
	}
	return r
}

func (p *parser) pairs() []KV {
	var out []KV
	for {
		p.blank()
		if !p.atPair() {
			return out
		}
		key := p.key()
		out = append(out, KV{key, p.valueString()})
		p.endLine()
	}
}

func (p *parser) key() string {
	key := p.text(":\n")
	if !p.take(":") {
		p.fail("expected %q after %q", ":", key)
	}
	p.space()
	return strings.TrimSpace(key)
}

func (p *parser) valueString() string { return strings.TrimRight(p.text("#\n"), " \t") }

// text reads up to an unescaped byte in stop, resolving escapes. Placeholders
// are kept as written.
func (p *parser) text(stop string) string {
	var out strings.Builder
	for !p.eof() {
		c := p.src[p.pos]
		switch {
		case p.at("{{"):
			end := strings.Index(p.rest(), "}}")
			if end < 0 {
				p.fail("{{ without }}")
			}
			out.WriteString(p.rest()[:end+2])
			p.pos += end + 2
		case strings.IndexByte(stop, c) >= 0:
			return out.String()
		case c == '\\':
			p.escape(&out)
		default:
			out.WriteByte(c)
			p.pos++
		}
	}
	return out.String()
}

func (p *parser) escape(out *strings.Builder) {
	if p.pos+1 >= len(p.src) {
		p.fail("a lone \\ at the end")
	}
	c := p.src[p.pos+1]
	p.pos += 2
	switch c {
	case 'b':
		out.WriteByte('\b')
	case 'f':
		out.WriteByte('\f')
	case 'n':
		out.WriteByte('\n')
	case 'r':
		out.WriteByte('\r')
	case 't':
		out.WriteByte('\t')
	case 'u':
		digits, _, ok := strings.Cut(strings.TrimPrefix(p.rest(), "{"), "}")
		n, err := strconv.ParseUint(digits, 16, 32)
		if !ok || !p.at("{") || err != nil {
			p.fail(`\u must look like \u{1F600}`)
		}
		out.WriteRune(rune(n))
		p.pos += len(digits) + 2
	case '"', '\\', '#', ':', '`', ';', ' ', '{', '}', '/':
		out.WriteByte(c)
	default:
		p.pos--
		p.fail("unknown escape \\%c", c)
	}
}

func (p *parser) quoted() string {
	if !p.take(`"`) {
		p.fail("expected a quoted string")
	}
	s := p.text(`"`)
	if !p.take(`"`) {
		p.fail("string without a closing quote")
	}
	return s
}

func (p *parser) file() (name string, data []byte) {
	name = strings.TrimSpace(p.text(";\n"))
	if !p.take(";") {
		p.fail("file name without a closing ;")
	}
	if strings.Contains(name, "{{") {
		p.unsupported("a placeholder in a file name")
	}
	if !filepath.IsLocal(name) {
		p.fail("file %q is outside the directory of the Hurl file", name)
	}
	data, err := os.ReadFile(filepath.Join(p.dir, name))
	if err != nil {
		p.fail("%v", err)
	}
	return name, data
}

func (p *parser) multipart(e *Entry) {
	for {
		p.blank()
		if !p.atPair() {
			return
		}
		part := Part{Key: p.key()}
		if p.take("file,") {
			name, data := p.file()
			p.space()
			part.FileName, part.Data, part.ContentType = filepath.Base(name), data, p.valueString()
		} else {
			part.Value = p.valueString()
		}
		e.Multipart = append(e.Multipart, part)
		p.endLine()
	}
}

func (p *parser) options(e *Entry) {
	o := &e.Options
	for {
		p.blank()
		if !p.atPair() {
			return
		}
		start := p.pos
		name := p.key()
		if name == "variable" {
			key := p.text("=\n")
			if !p.take("=") || !varName.MatchString(key) {
				p.fail("variable must look like name=value")
			}
			o.Variables = append(o.Variables, Variable{key, p.variableValue()})
			p.endLine()
			continue
		}
		value := p.valueString()
		if strings.Contains(value, "{{") {
			p.pos = start
			p.unsupported("a placeholder in option " + name)
		}
		bad := func(err error) {
			if err != nil {
				p.pos = start
				p.fail("option %s: invalid value %q", name, value)
			}
		}
		var err error
		switch name {
		case "location":
			o.Location, err = strconv.ParseBool(value)
		case "insecure":
			o.Insecure, err = strconv.ParseBool(value)
		case "skip":
			o.Skip, err = strconv.ParseBool(value)
		case "max-redirs":
			o.MaxRedirs, err = strconv.Atoi(value)
		case "max-time":
			o.MaxTime, err = duration(value, time.Second)
		case "delay":
			o.Delay, err = duration(value, time.Millisecond)
		case "retry-interval":
			o.RetryInterval, err = duration(value, time.Millisecond)
		case "retry":
			o.Retry, err = strconv.Atoi(value)
			if o.Retry < 0 {
				p.pos = start
				p.unsupported("unlimited retry")
			}
		case "header":
			key, v, ok := strings.Cut(value, ":")
			if !ok {
				err = strconv.ErrSyntax
			}
			e.Headers = append(e.Headers, KV{strings.TrimSpace(key), strings.TrimSpace(v)})
		case "user":
			user, password, _ := strings.Cut(value, ":")
			e.BasicAuth = &KV{user, password}
		case "compressed", "verbose", "very-verbose", "verbosity", "no-header":
			// Argon always accepts compression; the others shape Hurl's own output.
		default:
			p.pos = start
			p.unsupported("option " + name)
		}
		bad(err)
		p.endLine()
	}
}

func (p *parser) variableValue() Value {
	if p.at(`"`) {
		return Value{Str: p.quoted()}
	}
	s := p.valueString()
	if v, ok := literal(s); ok {
		return v
	}
	return Value{Str: s}
}

// number is the number that s starts with, or "". A large body holds many, and
// a regexp would take longer than all the rest.
func number(s string) string {
	digits := func(i int) int {
		for i < len(s) && '0' <= s[i] && s[i] <= '9' {
			i++
		}
		return i
	}
	start := 0
	if strings.HasPrefix(s, "-") {
		start = 1
	}
	end := digits(start)
	if end == start {
		return ""
	}
	if end < len(s) && s[end] == '.' {
		if to := digits(end + 1); to > end+1 {
			end = to
		}
	}
	if end < len(s) && (s[end] == 'e' || s[end] == 'E') {
		from := end + 1
		if from < len(s) && (s[from] == '+' || s[from] == '-') {
			from++
		}
		if to := digits(from); to > from {
			end = to
		}
	}
	return s[:end]
}

func literal(s string) (Value, bool) {
	switch s {
	case "true", "false":
		return Value{kind: kLiteral, Any: s == "true"}, true
	case "null":
		return Value{kind: kLiteral}, true
	}
	if s != "" && number(s) == s {
		return Value{kind: kLiteral, Any: json.Number(s)}, true
	}
	return Value{}, false
}

func duration(s string, unit time.Duration) (time.Duration, error) {
	if n, err := strconv.Atoi(s); err == nil && n >= 0 {
		return time.Duration(n) * unit, nil
	}
	d, err := time.ParseDuration(s)
	if d < 0 {
		return 0, strconv.ErrRange
	}
	return d, err
}

func (p *parser) body() *Body {
	switch {
	case p.at("```"):
		return p.multiline()
	case p.take("`"):
		s := p.text("`\n")
		if !p.take("`") {
			p.fail("` without a closing `")
		}
		return &Body{Text: s}
	case p.at("base64,"), p.at("hex,"), p.at("file,"):
		return &Body{Data: p.bytes()}
	case p.at("<"):
		return p.xml()
	}
	start := p.pos
	p.json()
	return &Body{Lang: "json", Text: p.src[start:p.pos], checked: true}
}

// xml reads one XML document. It is sent as written.
func (p *parser) xml() *Body {
	dec := xml.NewDecoder(strings.NewReader(p.rest()))
	dec.CharsetReader = func(_ string, in io.Reader) (io.Reader, error) { return in, nil }
	for depth := 0; ; {
		tok, err := dec.Token()
		if err != nil {
			p.fail("XML body: %v", err)
		}
		switch tok.(type) {
		case xml.StartElement:
			depth++
		case xml.EndElement:
			depth--
			if depth == 0 {
				text := p.rest()[:dec.InputOffset()]
				p.pos += len(text)
				return &Body{Lang: "xml", Text: text, Raw: true}
			}
		}
	}
}

func (p *parser) multiline() *Body {
	p.pos += 3
	hint, _, ok := strings.Cut(p.rest(), "\n")
	end := strings.Index(p.rest(), "```")
	if end < 0 {
		p.fail("``` without a closing ```")
	}
	if !ok || end < len(hint) { // all on one line
		text := p.rest()[:end]
		p.pos += end + 3
		return &Body{Text: text}
	}
	p.pos += len(hint) + 1
	b := &Body{Lang: strings.TrimSpace(hint)}
	if b.Lang == "raw" || b.Lang == "base64" || b.Lang == "hex" {
		end := strings.Index(p.rest(), "```")
		text := p.rest()[:end]
		var err error
		switch b.Lang {
		case "raw":
			b.Text, b.Raw = text, true
		case "base64":
			b.Data, err = decode64(text)
		case "hex":
			b.Data, err = hex.DecodeString(strings.Join(strings.Fields(text), ""))
		}
		if err != nil {
			p.fail("%s body: %v", b.Lang, err)
		}
		b.Lang = ""
		p.pos += end + 3
		return b
	}
	// JSON has its own escapes, so its text is taken as written.
	if b.Lang == "json" || b.Lang == "xml" || b.Lang == "graphql" {
		end := strings.Index(p.rest(), "```")
		b.Text = p.rest()[:end]
		p.pos += end + 3
		return b
	}
	if b.Lang != "" {
		p.fail("unknown body type ```%s", b.Lang)
	}
	var out strings.Builder
	for !p.take("```") {
		switch {
		case p.eof():
			p.fail("``` without a closing ```")
		case p.at(`\`):
			p.escape(&out)
		default:
			out.WriteByte(p.src[p.pos])
			p.pos++
		}
	}
	b.Text = out.String()
	return b
}

func decode64(s string) ([]byte, error) {
	s = strings.TrimRight(strings.Join(strings.Fields(s), ""), "=")
	return base64.RawStdEncoding.DecodeString(s)
}

func (p *parser) bytes() []byte {
	if p.take("file,") {
		_, data := p.file()
		return data
	}
	isHex := p.at("hex,")
	p.pos += strings.IndexByte(p.rest(), ',') + 1
	text, _, ok := strings.Cut(p.rest(), ";")
	if !ok {
		p.fail("bytes without a closing ;")
	}
	var data []byte
	var err error
	if isHex {
		data, err = hex.DecodeString(strings.TrimSpace(text))
	} else {
		data, err = decode64(text)
	}
	if err != nil {
		p.fail("%v", err)
	}
	p.pos += len(text) + 1
	return data
}

// json skips one JSON value, in which any value may be a {{placeholder}}.
func (p *parser) json() {
	ws := func() {
		for !p.eof() && strings.IndexByte(" \t\n", p.src[p.pos]) >= 0 {
			p.pos++
		}
	}
	list := func(end string, item func()) {
		p.pos++
		ws()
		if p.take(end) {
			return
		}
		for {
			item()
			ws()
			if p.take(end) {
				return
			}
			if !p.take(",") {
				p.fail("JSON body: expected , or %s", end)
			}
			ws()
		}
	}
	str := func() {
		if !p.take(`"`) {
			p.fail("JSON body: expected a string")
		}
		for {
			if p.eof() || p.src[p.pos] == '\n' {
				p.fail("JSON body: string without a closing quote")
			}
			c := p.src[p.pos]
			p.pos++
			if c == '"' {
				return
			}
			if c == '\\' {
				p.pos++
			}
		}
	}
	ws()
	switch {
	case p.at("{{"):
		end := strings.Index(p.rest(), "}}")
		if end < 0 {
			p.fail("{{ without }}")
		}
		p.pos += end + 2
	case p.at("{"):
		list("}", func() {
			str()
			ws()
			if !p.take(":") {
				p.fail("JSON body: expected :")
			}
			p.json()
		})
	case p.at("["):
		list("]", p.json)
	case p.at(`"`):
		str()
	case p.take("true"), p.take("false"), p.take("null"):
	default:
		n := number(p.rest())
		if n == "" {
			p.fail("JSON body: expected a value")
		}
		p.pos += len(n)
	}
}

func (p *parser) word() string {
	start := p.pos
	for !p.eof() {
		c := p.src[p.pos]
		if c != '_' && c != '-' && (c < '0' || c > '9') && (c < 'A' || c > 'Z') && (c < 'a' || c > 'z') {
			break
		}
		p.pos++
	}
	return p.src[start:p.pos]
}

func (p *parser) capture() Capture {
	c := Capture{Name: p.key()}
	if !varName.MatchString(c.Name) {
		p.fail("capture name %q must start with a letter and use letters, digits, _ and - only", c.Name)
	}
	start := p.pos
	c.Query = p.query()
	c.Text = strings.TrimSpace(p.src[start:p.pos])
	p.space()
	c.Redact = p.take("redact")
	p.endLine()
	return c
}

func (p *parser) query() Query {
	q := Query{Name: p.word()}
	switch q.Name {
	case "status", "version", "url", "body", "bytes", "duration", "sha256", "md5":
	case "header", "cookie", "jsonpath", "variable":
		p.space()
		q.Arg = &Value{Str: p.quoted()}
	case "regex":
		p.space()
		v := p.regex()
		q.Arg = &v
	case "xpath", "certificate", "ip", "rawbytes", "redirects":
		p.unsupported("query " + q.Name)
	default:
		p.fail("unknown query %q", q.Name)
	}
	if q.Name == "jsonpath" && !strings.Contains(q.Arg.Str, "{{") {
		if _, err := jsonPath(q.Arg.Str); err != nil {
			p.fail("%v", err)
		}
	}
	q.Filters = p.filters()
	return q
}

func (p *parser) regex() Value {
	if !p.at("/") {
		return Value{kind: kRegex, Str: p.quoted()}
	}
	p.pos++
	var out strings.Builder
	for !p.take("/") {
		if p.eof() || p.at("\n") {
			p.fail("regex without a closing /")
		}
		if p.at(`\/`) {
			p.pos++
		} else if p.at(`\`) {
			out.WriteByte('\\')
			p.pos++
		}
		out.WriteByte(p.src[p.pos])
		p.pos++
	}
	if _, err := regexp.Compile(out.String()); err != nil {
		p.fail("%v", err)
	}
	return Value{kind: kRegex, Str: out.String()}
}

// filterArgs maps each supported filter to its arguments: s string, r regex,
// n integer.
var filterArgs = map[string]string{
	"count": "", "first": "", "last": "", "nth": "n", "jsonpath": "s", "regex": "r",
	"replace": "ss", "replaceRegex": "rs", "split": "s",
	"toInt": "", "toFloat": "", "toString": "", "toHex": "", "toDate": "s",
	"daysAfterNow": "", "daysBeforeNow": "",
	"urlEncode": "", "urlDecode": "", "urlQueryParam": "s", "htmlEscape": "", "htmlUnescape": "",
	"base64Encode": "", "base64Decode": "", "base64UrlSafeEncode": "", "base64UrlSafeDecode": "",
	"utf8Encode": "", "utf8Decode": "",
}

func (p *parser) filters() []Filter {
	var out []Filter
	for {
		start := p.pos
		p.space()
		name := p.word()
		switch name {
		case "xpath", "dateFormat", "charsetDecode", "location", "decode", "format":
			p.unsupported("filter " + name)
		}
		args, ok := filterArgs[name]
		if !ok {
			p.pos = start
			return out
		}
		f := Filter{Name: name}
		for _, kind := range args {
			p.space()
			switch kind {
			case 'r':
				f.Args = append(f.Args, p.regex())
			case 'n':
				f.Args = append(f.Args, p.value())
			default:
				f.Args = append(f.Args, Value{Str: p.quoted()})
			}
		}
		if name == "toDate" && f.Args[0].Str != "%+" {
			p.unsupported("toDate with a format other than %+")
		}
		out = append(out, f)
	}
}

var predicates = map[string]string{
	"==": "v", "!=": "v", ">": "v", ">=": "v", "<": "v", "<=": "v",
	"startsWith": "v", "endsWith": "v", "contains": "v", "includes": "v", "matches": "r",
	"exists": "", "isBoolean": "", "isCollection": "", "isDate": "", "isEmpty": "", "isFloat": "",
	"isInteger": "", "isIpv4": "", "isIpv6": "", "isIsoDate": "", "isList": "", "isNumber": "",
	"isObject": "", "isString": "", "isUuid": "",
}

func (p *parser) assert() Assert {
	start := p.pos
	a := Assert{Query: p.query()}
	p.space()
	want := p.pos
	name := p.predicate()
	if name == "not" {
		a.Not = true
		p.space()
		name = p.predicate()
	}
	a.Pred = name
	arg, ok := predicates[name]
	if !ok {
		p.pos = want
		line, _, _ := strings.Cut(p.rest(), "\n")
		p.fail("expected a predicate such as == or exists, found %q", line)
	}
	if arg != "" {
		p.space()
		if name == "==" && !a.Not {
			want = p.pos
		}
		var v Value
		if arg == "r" && !p.at("{{") {
			v = p.regex()
		} else {
			v = p.value()
		}
		a.Value = &v
	}
	a.Text = strings.TrimSpace(p.src[start:p.pos])
	a.Want = strings.TrimSpace(p.src[want:p.pos])
	if a.Value != nil && a.Value.kind == kBytes {
		if at := strings.LastIndex(a.Text, "file,"); at > 0 { // keep the content, not the file name
			a.Text = a.Text[:at] + "base64," + base64.StdEncoding.EncodeToString(a.Value.Bytes) + ";"
		}
	}
	p.endLine()
	return a
}

func (p *parser) predicate() string {
	for _, op := range []string{"==", "!=", ">=", "<=", ">", "<"} {
		if p.take(op) {
			return op
		}
	}
	return p.word()
}

func (p *parser) value() Value {
	switch {
	case p.at(`"`):
		return Value{Str: p.quoted()}
	case p.at("```"), p.at("`"):
		return Value{Str: p.body().Text}
	case p.at("base64,"), p.at("hex,"), p.at("file,"):
		return Value{kind: kBytes, Bytes: p.bytes()}
	case p.at("{{"):
		return Value{kind: kExpr, Expr: p.placeholder()}
	}
	token := number(p.rest())
	if token == "" {
		token = p.word()
		p.pos -= len(token)
	}
	v, ok := literal(token)
	if !ok {
		line, _, _ := strings.Cut(p.rest(), "\n")
		p.fail("expected a value, found %q; text needs quotes", line)
	}
	p.pos += len(token)
	return v
}

func (p *parser) placeholder() *Expr {
	p.pos += 2
	p.space()
	e := &Expr{Name: p.word()}
	if e.Name == "getEnv" {
		p.fail("use {{NAME}} instead of getEnv: Argon already looks names up in the environment")
	}
	if !varName.MatchString(e.Name) {
		p.fail("expected a variable name after {{")
	}
	e.Filters = p.filters()
	p.space()
	if !p.take("}}") {
		p.fail("{{%s without }}", e.Name)
	}
	return e
}
