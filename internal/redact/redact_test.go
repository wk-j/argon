package redact

import "testing"

func TestBodyKeepsEverythingElseAsSent(t *testing.T) {
	r, err := New([]string{"$.user.national_id", "$.items[*].pin"})
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct{ name, contentType, in, want string }{
		{"order, spacing and numbers", "", "{ \"b\":1.50,\n\t\"a\" : 12345678901234567890, \"password\":\"x\" }", "{ \"b\":1.50,\n\t\"a\" : 12345678901234567890, \"password\":\"[REDACTED:password]\" }"},
		{"configured paths", "", `{"user":{"national_id":123},"items":[{"pin":1},{"pin":"2"}],"pin":3}`, `{"user":{"national_id":"[REDACTED:national_id]"},"items":[{"pin":"[REDACTED:pin]"},{"pin":"[REDACTED:pin]"}],"pin":3}`},
		{"other spellings", "", `{"accessToken":"a","client-secret":{"x":1},"id_token":null}`, `{"accessToken":"[REDACTED:accessToken]","client-secret":"[REDACTED:client-secret]","id_token":null}`},
		{"names with escapes", "", `{"pass\u0077ord":"abc","us\"er":"x"}`, `{"pass\u0077ord":"[REDACTED:password]","us\"er":"x"}`},
		{"names twice, and bytes that are no text", "", "{\"password\":\"a\",\"n\":\"\xff\",\"password\":\"b\"}", "{\"password\":\"[REDACTED:password]\",\"n\":\"\xff\",\"password\":\"[REDACTED:password]\"}"},
		{"cut off", "", `{"a":[1,{"password":"abc","refresh_token":"d`, `{"a":[1,{"password":"[REDACTED:password]","refresh_token":"d`},
		{"not quite JSON", "", `{"n": {{N}}, "password": "abc"}`, `{"n": {{N}}, "password": "[REDACTED:password]"}`},
		{"template", "", `{"password": "{{PW}}"}`, `{"password": "{{PW}}"}`},
		{"several documents", "", "{\"password\":\"a\"}\n{\"password\":\"b\"}", "{\"password\":\"[REDACTED:password]\"}\n{\"password\":\"[REDACTED:password]\"}"},
		{"form", "application/x-www-form-urlencoded", "user=me&password=a%26b", "user=me&password=[REDACTED:password]"},
	} {
		if got := string(r.Body(c.contentType, []byte(c.in))); got != c.want {
			t.Errorf("%s:\n got %s\nwant %s", c.name, got, c.want)
		}
	}
}
