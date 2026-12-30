// Package config reads a project's argon.toml and argon's own settings.
package config

import (
	"errors"
	"fmt"
	"io/fs"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/BurntSushi/toml"
)

const FileName = "argon.toml"

const example = `project = "my-api"

[env.dev]
hosts = ["localhost:8080"]
vars = { base = "http://localhost:8080" }`

// Project is one repository's argon.toml.
type Project struct {
	Name   string          `toml:"project"`
	Redact []string        `toml:"redact"`
	Envs   map[string]*Env `toml:"env"`

	Dir string `toml:"-"` // directory that holds argon.toml
}

type Env struct {
	Hosts []string          `toml:"hosts"`
	Vars  map[string]string `toml:"vars"`
}

// Find loads argon.toml from dir or the nearest directory above it.
func Find(dir string) (*Project, error) {
	for d := dir; ; d = filepath.Dir(d) {
		file := filepath.Join(d, FileName)
		data, err := os.ReadFile(file)
		if err == nil {
			p, err := parse(string(data))
			if err != nil {
				return nil, fmt.Errorf("%s: %w", file, err)
			}
			p.Dir = d
			return p, nil
		}
		if !errors.Is(err, fs.ErrNotExist) {
			return nil, err
		}
		if d == filepath.Dir(d) {
			return nil, fmt.Errorf("no %s in %s or above it: %w. Create one at the repository root, for example:\n\n%s", FileName, dir, fs.ErrNotExist, example)
		}
	}
}

func parse(text string) (*Project, error) {
	var p Project
	meta, err := toml.Decode(text, &p)
	if err != nil {
		return nil, err
	}
	if extra := meta.Undecoded(); len(extra) > 0 {
		return nil, fmt.Errorf("unknown key %q", extra[0].String())
	}
	if p.Name == "" {
		return nil, errors.New("project is missing")
	}
	if len(p.Envs) == 0 {
		return nil, errors.New("no environment; add a table such as [env.dev]")
	}
	owner := map[string]string{}
	for _, name := range p.EnvNames() {
		env := p.Envs[name]
		if len(env.Hosts) == 0 {
			return nil, fmt.Errorf("env.%s has no hosts", name)
		}
		for _, h := range env.Hosts {
			if h == "" || strings.ContainsAny(h, "/@*") {
				return nil, fmt.Errorf("env.%s: host %q must be a plain HOST or HOST:PORT", name, h)
			}
			for _, key := range hostKeys(h) {
				if other, taken := owner[key]; taken && other != name {
					return nil, fmt.Errorf("host %q is in both env.%s and env.%s; a host may belong to one environment only", h, other, name)
				}
				owner[key] = name
			}
		}
	}
	return &p, nil
}

func (p *Project) EnvNames() []string {
	names := make([]string, 0, len(p.Envs))
	for name := range p.Envs {
		names = append(names, name)
	}
	slices.Sort(names)
	return names
}

// Env picks an environment. name may be empty when there is only one.
func (p *Project) Env(name string) (string, *Env, error) {
	names := p.EnvNames()
	if name == "" && len(names) == 1 {
		name = names[0]
	}
	if env := p.Envs[name]; env != nil {
		return name, env, nil
	}
	if name == "" {
		return "", nil, fmt.Errorf("--env is required; this project has %s", strings.Join(names, ", "))
	}
	return "", nil, fmt.Errorf("no environment %q; this project has %s", name, strings.Join(names, ", "))
}

// Blocked explains why env may not send to u, or returns "" when it may.
func (p *Project) Blocked(env string, u *url.URL) string {
	key := urlKey(u)
	if p.Envs[env].has(key) {
		return ""
	}
	for _, name := range p.EnvNames() {
		if p.Envs[name].has(key) {
			return fmt.Sprintf("host %s belongs to environment %s, not %s", u.Host, name, env)
		}
	}
	return fmt.Sprintf("host %s is not listed under env.%s in %s", u.Host, env, FileName)
}

func (e *Env) has(key string) bool {
	return slices.ContainsFunc(e.Hosts, func(h string) bool { return slices.Contains(hostKeys(h), key) })
}

// hostKeys are the host:port pairs an entry allows. Without a port it allows
// the default ports only.
func hostKeys(entry string) []string {
	entry = strings.ToLower(entry)
	if host, port, err := net.SplitHostPort(entry); err == nil {
		return []string{net.JoinHostPort(host, port)}
	}
	host := strings.Trim(entry, "[]")
	return []string{net.JoinHostPort(host, "443"), net.JoinHostPort(host, "80")}
}

func urlKey(u *url.URL) string {
	port := u.Port()
	if port == "" {
		port = "80"
		if u.Scheme == "https" {
			port = "443"
		}
	}
	return net.JoinHostPort(strings.ToLower(u.Hostname()), port)
}

// Settings are argon's own limits, from config.toml in its data directory.
type Settings struct {
	KeepDays  int `toml:"keep_days"`
	MaxBodyMB int `toml:"max_body_mb"`
}

func (s Settings) MaxBody() int { return s.MaxBodyMB << 20 }

// Cutoff is the time before which exchanges may be deleted.
func (s Settings) Cutoff(now time.Time) time.Time { return now.AddDate(0, 0, -s.KeepDays) }

// DataDir is where the database lives. ARGON_HOME overrides it.
func DataDir() (string, error) {
	if dir := os.Getenv("ARGON_HOME"); dir != "" {
		return filepath.Abs(dir)
	}
	base, err := os.UserConfigDir() // ~/Library/Application Support on macOS
	if err != nil {
		return "", err
	}
	return filepath.Join(base, "argon"), nil
}

func LoadSettings(dataDir string) (Settings, error) {
	s := Settings{KeepDays: 30, MaxBodyMB: 10}
	file := filepath.Join(dataDir, "config.toml")
	meta, err := toml.DecodeFile(file, &s)
	if errors.Is(err, fs.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return s, fmt.Errorf("%s: %w", file, err)
	}
	if extra := meta.Undecoded(); len(extra) > 0 {
		return s, fmt.Errorf("%s: unknown key %q", file, extra[0].String())
	}
	if s.KeepDays < 1 || s.MaxBodyMB < 1 {
		return s, fmt.Errorf("%s: keep_days and max_body_mb must be at least 1", file)
	}
	return s, nil
}

// Server says where the history is kept: at the URL of an argon server, or on
// this machine when it is empty. ARGON_SERVER wins over argon connect.
func Server(dataDir string) (string, error) {
	if v := os.Getenv("ARGON_SERVER"); v != "" {
		server, err := ParseServer(v)
		if err != nil {
			return "", fmt.Errorf("ARGON_SERVER: %w", err)
		}
		return server, nil
	}
	file := serverFile(dataDir)
	data, err := os.ReadFile(file)
	if errors.Is(err, fs.ErrNotExist) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	server, err := ParseServer(strings.TrimSpace(string(data)))
	if err != nil {
		return "", fmt.Errorf("%s: %w", file, err)
	}
	return server, nil
}

func serverFile(dataDir string) string { return filepath.Join(dataDir, "server") }

// ParseServer checks the address of a server. "local" gives "", this machine.
func ParseServer(s string) (string, error) {
	if s == "local" {
		return "", nil
	}
	u, err := url.Parse(s)
	bad := err != nil || u.Host == "" || u.User != nil || strings.Trim(u.Path, "/") != "" || u.RawQuery != "" || u.Fragment != ""
	if !bad && u.Scheme != "https" {
		ip := net.ParseIP(u.Hostname())
		bad = u.Scheme != "http" || (u.Hostname() != "localhost" && (ip == nil || !ip.IsLoopback()))
	}
	if bad {
		return "", fmt.Errorf("%q must be an address such as https://argon.example.ts.net, or local", s)
	}
	return u.Scheme + "://" + strings.ToLower(u.Host), nil
}

// SaveServer remembers where to keep the history.
func SaveServer(dataDir, server string) error {
	if server == "" {
		if err := os.Remove(serverFile(dataDir)); !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		return nil
	}
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return err
	}
	return os.WriteFile(serverFile(dataDir), []byte(server+"\n"), 0o600)
}

// Machine is the name of this machine, to tell apart who sent what.
// ARGON_MACHINE overrides it, for containers with random host names.
func Machine() string {
	if name := os.Getenv("ARGON_MACHINE"); name != "" {
		return name
	}
	name, err := os.Hostname()
	if err != nil {
		return "unknown"
	}
	name, _, _ = strings.Cut(name, ".")
	return name
}
