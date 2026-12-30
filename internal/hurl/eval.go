package hurl

import (
	"bytes"
	"crypto/md5"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"maps"
	"math/big"
	"net/http"
	"net/netip"
	"net/url"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/theory/jsonpath"
)

// Lookup resolves a variable. Values are string, json.Number, bool, nil,
// []byte, time.Time, []any or map[string]any.
type Lookup func(name string) (any, bool)

// Received is the response that queries read.
type Received struct {
	Version  string
	Status   int
	URL      string
	Headers  [][2]string
	Body     []byte
	Duration time.Duration

	parsed  bool
	json    any
	jsonErr error
}

// Check is the outcome of one assert.
type Check struct {
	Text     string // the assert as written
	Expected string
	Actual   string
	Passed   bool
}

// Show turns a value into text.
func Show(v any) string {
	switch v := v.(type) {
	case nil:
		return "null"
	case string:
		return v
	case json.Number:
		return v.String()
	case bool:
		return strconv.FormatBool(v)
	case time.Time:
		return v.Format(time.RFC3339Nano)
	case []byte:
		return "hex," + hex.EncodeToString(v[:min(len(v), 64)]) + ";"
	}
	out, err := json.Marshal(v)
	if err != nil {
		return fmt.Sprint(v)
	}
	return string(out)
}

// Expand replaces the {{placeholders}} in s.
func Expand(s string, vars Lookup) (string, error) { return expand(s, vars, false) }

// expand with asJSON escapes values that land inside a JSON string.
func expand(s string, vars Lookup, asJSON bool) (out string, err error) {
	if !strings.Contains(s, "{{") {
		return s, nil
	}
	p := &parser{src: s}
	defer p.recover(&err)
	var b strings.Builder
	inString := false
	for !p.eof() {
		if !p.at("{{") {
			c := s[p.pos]
			if asJSON && c == '\\' && p.pos+1 < len(s) {
				b.WriteByte(c)
				p.pos++
				c = s[p.pos]
			} else if c == '"' {
				inString = !inString
			}
			b.WriteByte(c)
			p.pos++
			continue
		}
		v, err := p.placeholder().eval(vars)
		if err != nil {
			return "", err
		}
		text := Show(v)
		if asJSON && inString {
			quoted, _ := json.Marshal(text)
			text = string(quoted[1 : len(quoted)-1])
		}
		b.WriteString(text)
	}
	return b.String(), nil
}

// ErrUnknown marks a variable that has no value.
var ErrUnknown = errors.New("has no value")

func (e *Expr) eval(vars Lookup) (any, error) {
	v, ok := vars(e.Name)
	switch {
	case ok:
	case e.Name == "newUuid":
		var u [16]byte
		rand.Read(u[:])
		u[6], u[8] = u[6]&0x0f|0x40, u[8]&0x3f|0x80
		v = fmt.Sprintf("%x-%x-%x-%x-%x", u[:4], u[4:6], u[6:8], u[8:10], u[10:])
	case e.Name == "newDate":
		v = time.Now().UTC()
	default:
		return nil, fmt.Errorf("{{%s}} %w", e.Name, ErrUnknown)
	}
	v, ok, err := apply(v, e.Filters, vars)
	if err == nil && !ok {
		err = fmt.Errorf("{{%s}}: the filters return nothing", e.Name)
	}
	return v, err
}

// Eval returns the value, with strings expanded.
func (v Value) Eval(vars Lookup) (any, error) {
	switch v.kind {
	case kLiteral:
		return v.Any, nil
	case kBytes:
		return v.Bytes, nil
	case kExpr:
		return v.Expr.eval(vars)
	}
	return Expand(v.Str, vars)
}

// Bytes returns the body to send and its implied content type.
func (b *Body) Bytes(vars Lookup) (data []byte, contentType string, err error) {
	if b.Data != nil {
		return b.Data, "", nil
	}
	text := b.Text
	if !b.Raw {
		if text, err = expand(text, vars, b.Lang == "json"); err != nil {
			return nil, "", err
		}
	}
	switch b.Lang {
	case "json":
		return []byte(text), "application/json", nil
	case "xml":
		return []byte(text), "application/xml", nil
	case "graphql":
		query, variables := text, ""
		if at := graphqlVars.FindStringIndex(text); at != nil {
			query, variables = text[:at[0]], text[at[1]:]
		}
		out := map[string]any{"query": strings.TrimSpace(query)}
		if variables != "" {
			if !json.Valid([]byte(variables)) {
				return nil, "", errors.New("graphql body: variables are not valid JSON")
			}
			out["variables"] = json.RawMessage(variables)
		}
		data, err := json.Marshal(out)
		return data, "application/json", err
	}
	return []byte(text), "", nil
}

var graphqlVars = regexp.MustCompile(`(?m)^variables[ \t]*`)

func (r *Received) decoded() (any, error) {
	if !r.parsed {
		r.parsed = true
		r.json, r.jsonErr = decodeJSON(r.Body)
	}
	return r.json, r.jsonErr
}

func decodeJSON(data []byte) (any, error) {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return nil, errors.New("body is not JSON")
	}
	return v, nil
}

func jsonPath(s string) (*jsonpath.Path, error) { return jsonpath.Parse(s) }

// selectJSON follows Hurl: no match is no value, one match is that value,
// several are a list.
func selectJSON(path string, v any) (any, bool, error) {
	p, err := jsonPath(path)
	if err != nil {
		return nil, false, err
	}
	switch found := p.Select(v); len(found) {
	case 0:
		return nil, false, nil
	case 1:
		return found[0], true, nil
	default:
		return []any(found), true, nil
	}
}

func oneOrList(values []string) (any, bool, error) {
	switch len(values) {
	case 0:
		return nil, false, nil
	case 1:
		return values[0], true, nil
	}
	list := make([]any, len(values))
	for i, v := range values {
		list[i] = v
	}
	return list, true, nil
}

func (r *Received) header(name string) []string {
	var out []string
	for _, h := range r.Headers {
		if strings.EqualFold(h[0], name) {
			out = append(out, h[1])
		}
	}
	return out
}

func (r *Received) cookie(arg string) (any, bool, error) {
	name, attr, _ := strings.Cut(strings.TrimSuffix(arg, "]"), "[")
	for _, line := range r.header("Set-Cookie") {
		c, err := http.ParseSetCookie(line)
		if err != nil || c.Name != name {
			continue
		}
		switch attr {
		case "", "Value":
			return c.Value, true, nil
		case "Domain":
			return c.Domain, c.Domain != "", nil
		case "Path":
			return c.Path, c.Path != "", nil
		case "Expires":
			return c.Expires, !c.Expires.IsZero(), nil
		case "Max-Age":
			return json.Number(strconv.Itoa(c.MaxAge)), c.MaxAge != 0, nil
		case "Secure":
			return true, c.Secure, nil
		case "HttpOnly":
			return true, c.HttpOnly, nil
		case "SameSite":
			return map[http.SameSite]string{http.SameSiteLaxMode: "Lax", http.SameSiteStrictMode: "Strict", http.SameSiteNoneMode: "None"}[c.SameSite], c.SameSite != 0, nil
		}
		return nil, false, fmt.Errorf("unknown cookie attribute %q", attr)
	}
	return nil, false, nil
}

// Eval runs the query. ok is false when it selects nothing.
func (q Query) Eval(r *Received, vars Lookup) (v any, ok bool, err error) {
	arg := ""
	if q.Arg != nil {
		if arg, err = Expand(q.Arg.Str, vars); err != nil {
			return nil, false, err
		}
	}
	ok = true
	switch q.Name {
	case "status":
		v = json.Number(strconv.Itoa(r.Status))
	case "version":
		v = strings.TrimSuffix(strings.TrimPrefix(r.Version, "HTTP/"), ".0")
		if r.Version == "HTTP/1.0" {
			v = "1.0"
		}
	case "url":
		v = r.URL
	case "body":
		if !utf8.Valid(r.Body) {
			return nil, false, errors.New("body is not text")
		}
		v = string(r.Body)
	case "bytes":
		v = r.Body
	case "duration":
		v = json.Number(strconv.FormatInt(r.Duration.Milliseconds(), 10))
	case "sha256":
		sum := sha256.Sum256(r.Body)
		v = sum[:]
	case "md5":
		sum := md5.Sum(r.Body)
		v = sum[:]
	case "header":
		v, ok, err = oneOrList(r.header(arg))
	case "cookie":
		v, ok, err = r.cookie(arg)
	case "variable":
		v, ok = vars(arg)
	case "regex":
		v, ok, err = matchFirst(arg, string(r.Body))
	case "jsonpath":
		var doc any
		if doc, err = r.decoded(); err == nil {
			v, ok, err = selectJSON(arg, doc)
		}
	}
	if err != nil || (!ok && len(q.Filters) == 0) {
		return nil, false, err
	}
	if !ok {
		// Hurl: a missing list still has a count of 0.
		if q.Filters[0].Name == "count" {
			return apply([]any{}, q.Filters, vars)
		}
		return nil, false, nil
	}
	return apply(v, q.Filters, vars)
}

func matchFirst(pattern, s string) (any, bool, error) {
	re, err := regexp.Compile(pattern)
	if err != nil {
		return nil, false, err
	}
	m := re.FindStringSubmatch(s)
	if m == nil {
		return nil, false, nil
	}
	if len(m) == 1 {
		return nil, false, errors.New("the regex needs a capture group")
	}
	return m[1], true, nil
}

func apply(v any, filters []Filter, vars Lookup) (any, bool, error) {
	for _, f := range filters {
		var ok bool
		var err error
		if v, ok, err = f.apply(v, vars); err != nil {
			return nil, false, fmt.Errorf("filter %s: %w", f.Name, err)
		}
		if !ok {
			return nil, false, nil
		}
	}
	return v, true, nil
}

func (f Filter) apply(v any, vars Lookup) (any, bool, error) {
	args := make([]any, len(f.Args))
	texts := make([]string, len(f.Args))
	for i, a := range f.Args {
		var err error
		if args[i], err = a.Eval(vars); err != nil {
			return nil, false, err
		}
		texts[i] = Show(args[i])
	}
	wrong := func() (any, bool, error) { return nil, false, fmt.Errorf("cannot be used on %s", typeName(v)) }

	switch f.Name {
	case "toString":
		return Show(v), true, nil
	case "count":
		switch v := v.(type) {
		case []any:
			return json.Number(strconv.Itoa(len(v))), true, nil
		case map[string]any:
			return json.Number(strconv.Itoa(len(v))), true, nil
		case []byte:
			return json.Number(strconv.Itoa(len(v))), true, nil
		}
		return wrong()
	case "first", "last", "nth":
		list, ok := v.([]any)
		if !ok {
			// A single JSONPath match is a scalar, but the first of one is itself.
			list = []any{v}
		}
		i := 0
		if f.Name == "last" {
			i = len(list) - 1
		} else if f.Name == "nth" {
			n, err := strconv.Atoi(texts[0])
			if err != nil {
				return nil, false, errors.New("needs an integer")
			}
			if i = n; n < 0 {
				i += len(list)
			}
		}
		if i < 0 || i >= len(list) {
			return nil, false, nil
		}
		return list[i], true, nil
	case "toInt", "toFloat":
		s := strings.TrimSpace(Show(v))
		n, err := strconv.ParseFloat(s, 64)
		if err != nil {
			return nil, false, fmt.Errorf("%q is not a number", s)
		}
		if f.Name == "toFloat" {
			if !strings.ContainsAny(s, ".eE") {
				s += ".0"
			}
			return json.Number(s), true, nil
		}
		if _, err := strconv.ParseInt(s, 10, 64); err == nil {
			return json.Number(s), true, nil
		}
		return json.Number(strconv.FormatInt(int64(n), 10)), true, nil
	case "daysAfterNow", "daysBeforeNow":
		t, ok := v.(time.Time)
		if !ok {
			return wrong()
		}
		days := int(time.Until(t).Hours() / 24)
		if f.Name == "daysBeforeNow" {
			days = -days
		}
		return json.Number(strconv.Itoa(days)), true, nil
	case "toHex", "base64Encode", "base64UrlSafeEncode", "utf8Decode":
		b, ok := v.([]byte)
		if !ok {
			return wrong()
		}
		switch f.Name {
		case "toHex":
			return hex.EncodeToString(b), true, nil
		case "base64Encode":
			return base64.StdEncoding.EncodeToString(b), true, nil
		case "base64UrlSafeEncode":
			return base64.RawURLEncoding.EncodeToString(b), true, nil
		}
		return string(b), true, nil
	case "jsonpath":
		if s, ok := v.(string); ok {
			doc, err := decodeJSON([]byte(s))
			if err != nil {
				return nil, false, errors.New("the value is not JSON")
			}
			v = doc
		}
		return selectJSON(texts[0], v)
	}

	s, ok := v.(string)
	if !ok {
		return wrong()
	}
	switch f.Name {
	case "regex":
		return matchFirst(texts[0], s)
	case "replace":
		return strings.ReplaceAll(s, texts[0], texts[1]), true, nil
	case "replaceRegex":
		re, err := regexp.Compile(texts[0])
		if err != nil {
			return nil, false, err
		}
		return re.ReplaceAllString(s, texts[1]), true, nil
	case "split":
		list := []any{}
		for _, part := range strings.Split(s, texts[0]) {
			list = append(list, part)
		}
		return list, true, nil
	case "toDate":
		t, err := time.Parse(time.RFC3339Nano, s)
		if err != nil {
			return nil, false, fmt.Errorf("%q is not an RFC 3339 date", s)
		}
		return t, true, nil
	case "urlEncode":
		return strings.ReplaceAll(url.QueryEscape(s), "+", "%20"), true, nil
	case "urlDecode":
		out, err := url.PathUnescape(s)
		return out, true, err
	case "urlQueryParam":
		u, err := url.Parse(s)
		if err != nil {
			return nil, false, errors.New("the value is not a URL")
		}
		q := u.Query()
		return q.Get(texts[0]), q.Has(texts[0]), nil
	case "htmlEscape":
		return html.EscapeString(s), true, nil
	case "htmlUnescape":
		return html.UnescapeString(s), true, nil
	case "base64Decode":
		out, err := decode64(s)
		return out, true, err
	case "base64UrlSafeDecode":
		out, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(s, "="))
		return out, true, err
	case "utf8Encode":
		return []byte(s), true, nil
	}
	panic("hurl: unhandled filter " + f.Name) // the parser accepts only known names
}

func typeName(v any) string {
	switch v := v.(type) {
	case nil:
		return "null"
	case bool:
		return "a boolean"
	case json.Number:
		return "a number"
	case string:
		return "a string"
	case []byte:
		return "bytes"
	case time.Time:
		return "a date"
	case []any:
		return "a list"
	case map[string]any:
		return "an object"
	default:
		return fmt.Sprintf("%T", v)
	}
}

// Check evaluates the assert. A failed query is a failed check, not an error.
func (a Assert) Check(r *Received, vars Lookup) Check {
	c := Check{Text: a.Text, Expected: a.Want}
	v, ok, err := a.Query.Eval(r, vars)
	if err != nil {
		c.Actual = "error: " + err.Error()
		return c
	}
	c.Actual = "nothing"
	if ok {
		c.Actual = Show(v)
	}
	if a.Pred == "exists" {
		c.Passed = ok != a.Not
		return c
	}
	if !ok {
		return c
	}
	var want any
	if a.Value != nil {
		if want, err = a.Value.Eval(vars); err != nil {
			c.Actual = "error: " + err.Error()
			return c
		}
		if a.Pred == "==" && !a.Not {
			c.Expected = Show(want)
		}
	}
	pass, err := holds(a.Pred, v, want)
	if err != nil {
		c.Actual += " (" + err.Error() + ")"
		return c
	}
	c.Passed = pass != a.Not
	return c
}

func holds(pred string, v, want any) (bool, error) {
	cannot := func() (bool, error) { return false, fmt.Errorf("%s cannot be used on %s", pred, typeName(v)) }
	switch pred {
	case "==":
		return equal(v, want), nil
	case "!=":
		return !equal(v, want), nil
	case ">", ">=", "<", "<=":
		n, ok := compare(v, want)
		if !ok {
			return false, fmt.Errorf("cannot compare %s with %s", typeName(v), typeName(want))
		}
		return map[string]bool{">": n > 0, ">=": n >= 0, "<": n < 0, "<=": n <= 0}[pred], nil
	case "startsWith", "endsWith", "contains", "includes":
		if list, ok := v.([]any); ok && (pred == "contains" || pred == "includes") {
			return slices.ContainsFunc(list, func(item any) bool { return equal(item, want) }), nil
		}
		s, ok1 := raw(v)
		sub, ok2 := raw(want)
		if !ok1 || !ok2 {
			return cannot()
		}
		switch pred {
		case "startsWith":
			return strings.HasPrefix(s, sub), nil
		case "endsWith":
			return strings.HasSuffix(s, sub), nil
		}
		return strings.Contains(s, sub), nil
	case "matches":
		s, ok := v.(string)
		if !ok {
			return cannot()
		}
		re, err := regexp.Compile(Show(want))
		if err != nil {
			return false, err
		}
		return re.MatchString(s), nil
	case "isBoolean":
		_, ok := v.(bool)
		return ok, nil
	case "isString":
		_, ok := v.(string)
		return ok, nil
	case "isNumber", "isInteger", "isFloat":
		n, ok := v.(json.Number)
		isFloat := strings.ContainsAny(n.String(), ".eE")
		return ok && (pred == "isNumber" || isFloat == (pred == "isFloat")), nil
	case "isList":
		_, ok := v.([]any)
		return ok, nil
	case "isObject":
		_, ok := v.(map[string]any)
		return ok, nil
	case "isDate":
		_, ok := v.(time.Time)
		return ok, nil
	case "isCollection":
		switch v.(type) {
		case []any, map[string]any:
			return true, nil
		}
		return false, nil
	case "isEmpty":
		switch v := v.(type) {
		case []any:
			return len(v) == 0, nil
		case map[string]any:
			return len(v) == 0, nil
		case string:
			return v == "", nil
		case []byte:
			return len(v) == 0, nil
		}
		return cannot()
	}
	s, ok := v.(string)
	if !ok {
		return cannot()
	}
	switch pred {
	case "isIsoDate":
		_, err := time.Parse(time.RFC3339Nano, s)
		return err == nil, nil
	case "isUuid":
		return uuid.MatchString(s), nil
	case "isIpv4":
		a, err := netip.ParseAddr(s)
		return err == nil && a.Is4(), nil
	case "isIpv6":
		a, err := netip.ParseAddr(s)
		return err == nil && a.Is6(), nil
	}
	panic("hurl: unhandled predicate " + pred) // the parser accepts only known names
}

var uuid = regexp.MustCompile(`(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

func raw(v any) (string, bool) {
	switch v := v.(type) {
	case string:
		return v, true
	case []byte:
		return string(v), true
	}
	return "", false
}

func equal(a, b any) bool {
	switch x := a.(type) {
	case json.Number:
		y, ok := b.(json.Number)
		n, comparable := compareNumbers(x, y)
		return ok && comparable && n == 0
	case time.Time:
		y, ok := b.(time.Time)
		return ok && x.Equal(y)
	case []any:
		y, ok := b.([]any)
		return ok && slices.EqualFunc(x, y, equal)
	case map[string]any:
		y, ok := b.(map[string]any)
		return ok && maps.EqualFunc(x, y, equal)
	}
	return reflect.DeepEqual(a, b)
}

func compare(a, b any) (int, bool) {
	switch x := a.(type) {
	case json.Number:
		if y, ok := b.(json.Number); ok {
			return compareNumbers(x, y)
		}
	case string:
		if y, ok := b.(string); ok {
			return strings.Compare(x, y), true
		}
	case time.Time:
		if y, ok := b.(time.Time); ok {
			return x.Compare(y), true
		}
	}
	return 0, false
}

// compareNumbers is exact for integers of any size.
func compareNumbers(a, b json.Number) (int, bool) {
	x, ok1 := new(big.Int).SetString(a.String(), 10)
	y, ok2 := new(big.Int).SetString(b.String(), 10)
	if ok1 && ok2 {
		return x.Cmp(y), true
	}
	f, err1 := a.Float64()
	g, err2 := b.Float64()
	if err1 != nil || err2 != nil {
		return 0, false
	}
	switch {
	case f < g:
		return -1, true
	case f > g:
		return 1, true
	}
	return 0, true
}

// Checks evaluates everything the response section expects: version, status,
// headers, asserts and body.
func (want *Response) Checks(r *Received, vars Lookup) []Check {
	if want == nil {
		return nil
	}
	var out []Check
	if want.Version != "" && want.Version != "HTTP" {
		out = append(out, Check{"version", want.Version, r.Version, strings.TrimSuffix(want.Version, ".0") == strings.TrimSuffix(r.Version, ".0")})
	}
	if want.Status != 0 {
		out = append(out, Check{"status", strconv.Itoa(want.Status), strconv.Itoa(r.Status), want.Status == r.Status})
	}
	for _, h := range want.Headers {
		c := Check{Text: "header " + strconv.Quote(h.Key)}
		value, err := Expand(h.Value, vars)
		got := r.header(h.Key)
		c.Expected, c.Actual, c.Passed = value, "nothing", err == nil && slices.Contains(got, value)
		if err != nil {
			c.Actual = "error: " + err.Error()
		} else if c.Passed {
			c.Actual = value
		} else if len(got) > 0 {
			c.Actual = strings.Join(got, ", ")
		}
		out = append(out, c)
	}
	for _, a := range want.Asserts {
		out = append(out, a.Check(r, vars))
	}
	if want.Body != nil {
		c := Check{Text: "body", Expected: "the body in the file", Actual: "a different body"}
		data, _, err := want.Body.Bytes(vars)
		if err != nil {
			c.Actual = "error: " + err.Error()
		} else if c.Passed = bytes.Equal(data, r.Body); !c.Passed && want.Body.Lang == "json" {
			expected, err1 := decodeJSON(data)
			actual, err2 := r.decoded()
			c.Passed = err1 == nil && err2 == nil && equal(expected, actual)
		}
		if c.Passed {
			c.Actual = "the same"
		}
		out = append(out, c)
	}
	return out
}
