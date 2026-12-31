package hurl

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestAsserts(t *testing.T) {
	r := &Received{Version: "HTTP/1.1", Status: 201, URL: "http://x/a?b=c", Duration: 40 * time.Millisecond,
		Headers: [][2]string{{"Content-Type", "application/json"}, {"Set-Cookie", "sid=abc; Path=/; HttpOnly"}, {"Set-Cookie", "theme=dark"}},
		Body:    []byte(`{"id": 7, "big": 12345678901234567891, "price": 1.5, "name": "Bob \"B\"", "tags": ["a", "b"], "none": null, "empty": [], "at": "2026-01-02T03:04:05Z", "items": [{"id": 1, "ok": true}, {"id": 2, "ok": false}]}`)}
	vars := func(name string) (any, bool) {
		v, ok := map[string]any{"seven": json.Number("7"), "text": "7"}[name]
		return v, ok
	}
	for assert, want := range map[string]bool{
		`201`: true, `status < 300`: true, `status not == 201`: false,
		`version == "1.1"`: true, `duration < 50`: true, `url endsWith "b=c"`: true,
		`header "content-type" contains "json"`: true, `header "Set-Cookie" count == 2`: true, `header "X-No" exists`: false, `header "X-No" not exists`: true,
		`cookie "sid" == "abc"`: true, `cookie "sid[HttpOnly]" exists`: true, `cookie "theme[HttpOnly]" exists`: false,
		`jsonpath "$.id" == 7`: true, `jsonpath "$.id" == 7.0`: true, `jsonpath "$.id" == "7"`: false, `jsonpath "$.id" == {{seven}}`: true,
		`jsonpath "$.id" == {{text}}`: false, `jsonpath "$.id" == "{{seven}}"`: false, `jsonpath "$.id" toString == "7"`: true,
		`jsonpath "$.big" == 12345678901234567891`: true, `jsonpath "$.big" == 12345678901234567890`: false,
		`jsonpath "$.price" isFloat`: true, `jsonpath "$.name" == "Bob \"B\""`: true, "jsonpath \"$.name\" == `Bob \"B\"`": true,
		`jsonpath "$.tags" contains "b"`: true, `jsonpath "$.tags[*]" count == 2`: true, `jsonpath "$.tags" nth -1 == "b"`: true,
		`jsonpath "$.none" == null`: true, `jsonpath "$.none" exists`: true, `jsonpath "$.no" exists`: false, `jsonpath "$.no" == null`: false,
		`jsonpath "$.no" count == 0`: true, `jsonpath "$.empty" isEmpty`: true,
		`jsonpath "$.items[?(@.ok==true)].id" == 1`: true, `jsonpath "$.at" isIsoDate`: true, `jsonpath "$.at" toDate "%+" daysBeforeNow > 0`: true,
		`body matches /"id":\s*\d/`: true, `regex /"id": (\d)/ toInt == 7`: true, `bytes startsWith hex,7b;`: true,
		`jsonpath "$.name" > 3`: false, `variable "text" == "7"`: true,
	} {
		a, err := ParseAssert(assert)
		if err != nil {
			t.Errorf("%s: %v", assert, err)
			continue
		}
		if c := a.Check(r, vars); c.Passed != want {
			t.Errorf("%s: %v, want %v (actual %s)", assert, c.Passed, want, c.Actual)
		}
	}
}

func TestFormatParsesBack(t *testing.T) {
	bodies := []*Body{
		TextBody(`{"a": "\"q\" # {{x}}", "b": {{n}}}`, false), {Text: "plain # `tick` \\ {{x}}"}, {Text: "two\nlines ``` \\n\n"},
		{Text: "no newline\nat the end"}, {Text: `raw {{x}}`, Raw: true}, {Data: []byte{0, 1, 255}}, {Text: "query {\n  a\n}\nvariables {\"x\": 1}", Lang: "graphql"},
	}
	vars := func(name string) (any, bool) {
		if name == "n" {
			return json.Number("5"), true
		}
		return "va\"lue", true
	}
	for _, b := range bodies {
		e := &Entry{Comment: "why # not", Method: "POST", URL: `http://x/{{x}}?a=b#c\d`, Headers: []KV{{"X-A", `a # b \ c`}}, Form: nil,
			Options: Options{Location: true, MaxTime: 1500 * time.Millisecond}, Body: b}
		text, err := e.Format()
		if err != nil {
			t.Errorf("%q: %v", b.Text, err)
			continue
		}
		back, err := Parse(text, "")
		if err != nil || len(back) != 1 {
			t.Errorf("%s\n%v", text, err)
			continue
		}
		want, _, err1 := b.Bytes(vars)
		got, _, err2 := back[0].Body.Bytes(vars)
		if err1 != nil || err2 != nil || string(got) != string(want) || back[0].URL != e.URL || back[0].Headers[0] != e.Headers[0] ||
			back[0].Comment != e.Comment || !back[0].Options.Location || back[0].Options.MaxTime != e.Options.MaxTime {
			t.Errorf("changed (%v, %v):\n%s\n got %q\nwant %q", err1, err2, text, got, want)
		}
		if b.Lang == "json" && !json.Valid(got) {
			t.Errorf("a quote in a value broke the JSON: %s", got)
		}
	}
}

func TestTextThatIsNotJSON(t *testing.T) {
	for _, text := range []string{`{"a":"b\`, `{"a":"b`, `{"a":`, `[1,`, `-`, `{"a":1} x`, `1e`, ``} {
		if b := TextBody(text, false); b.Lang != "" || b.Text != text {
			t.Errorf("%q: %+v", text, b)
		}
	}
	for _, text := range []string{`-1.5e+10`, `[0, 1.25, 3E7]`, ` {"a\"\\": [true, null, {{x}}]} `} {
		if b := TextBody(text, false); b.Lang != "json" {
			t.Errorf("%q: %+v", text, b)
		}
	}
	// What was read as JSON may not be any more with another text.
	e := &Entry{Method: "POST", URL: "http://x", Body: TextBody(`{"a":1}`, false).WithText(`{"a":`)}
	if text, err := e.Format(); err != nil || !strings.Contains(text, "`{\"a\":`") {
		t.Errorf("%v\n%s", err, text)
	}
}

func TestErrorsNameTheLine(t *testing.T) {
	for src, want := range map[string]string{
		"GET http://x\nHTTP 200\n[Asserts]\nstatus = 200\n":                  "line 4: expected a predicate",
		"GET http://x\n[Options]\nproxy: a:1\n":                              "line 3: option proxy is valid Hurl but",
		"GET http://x\n\nPOST http://y\n{\"a\": 1,}\n":                       "line 4: JSON body",
		"GET http://x\n[Nope]\n":                                             "unknown request section [Nope]",
		"POST http://x\nfile,../secret;\n":                                   "outside the directory",
		"GET http://x\nHTTP 200\n[Captures]\na: header \"X\" redact extra\n": `line 4: unexpected "extra"`,
	} {
		if _, err := Parse(src, "."); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%q: %v, want %s", src, err, want)
		}
	}
}
