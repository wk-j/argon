// Command argon is a REST client that coding agents drive and people watch.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"strings"
	"syscall"

	"github.com/wk-j/argon/internal/config"
	"github.com/wk-j/argon/internal/hurl"
	"github.com/wk-j/argon/internal/remote"
	"github.com/wk-j/argon/internal/store"
)

// version is set by release builds.
var version = "0.0.0-dev"

// Exit statuses. Agents branch on them, so they are documented in the usage
// text and the skill.
const (
	exitOK         = 0
	exitFailed     = 1
	exitUsage      = 2
	exitNoResponse = 3
	exitBlocked    = 4
)

const usage = `argon is a REST client for coding agents. Every request is recorded; people
watch them in a browser.

Sending
  argon send METHOD URL --session NAME --why REASON [flags]
      --env ENV             environment in argon.toml; needed when there are several
      --header 'K: V'       add a header (repeat)
      --body TEXT|@FILE|@-  request body; JSON is recognised
      --form 'K=V'          form field (repeat)
      --bearer NAME         Authorization: Bearer, from the variable NAME
      --user USER:{{NAME}}  basic authentication
      --expect ASSERT       422, or a Hurl assert: 'jsonpath "$.id" == 7' (repeat)
      --capture CAPTURE     a Hurl capture: 'TOKEN: jsonpath "$.token" redact' (repeat)
      --location            follow redirects
      --timeout 30s         give up after this long
      --insecure            accept an invalid TLS certificate
  argon run FILE.hurl... [--session NAME] [--why REASON] [--env ENV]
      --variable K=V        set a variable (repeat)
      --to-entry N          stop after entry N
      --continue-on-error   keep going after a failure
  argon replay ID [--env ENV] [--session NAME] [--why REASON]

Looking back
  argon list [--session NAME] [--failed] [--host H] [--text T] [--since 2h] [--limit 50] [--all]
  argon show ID [--body | --request-body | --hurl]
  argon diff ID ID
  argon export ID... | --session NAME     print requests as a Hurl file

Setting up
  argon connect [URL | local]              keep the history on an argon server, or on this machine
  argon skill setup|status|remove|show     teach coding agents to use argon
  argon update [--check] [--dry-run] [--force]

Showing the history kept on this machine
  argon serve [--addr 127.0.0.1:7350] [--open]
  argon serve --tailnet URL --addr :8080 [--users LOGIN,...] [--cli DIR]
                                           the shared server, behind Tailscale Serve
  argon prune                              delete history past its age limit now

send, run, replay, list, show and diff take --json.
{{NAME}} is a captured value, a variable in argon.toml, or an environment
variable. Environment variables are treated as secrets and never stored or
printed: ta run -s API_TOKEN -- argon send ... --bearer API_TOKEN

Exit status: 0 response received and every check passed (a 4xx or 5xx is still 0
unless a check rejects it), 1 a check failed, 2 wrong usage or configuration, or
the history could not be written, 3 no response, 4 blocked: the host does not
belong to the environment.
`

// app holds what commands need.
type app struct {
	out, err io.Writer
	in       io.Reader
	dir      string // working directory
	dataDir  string
	settings config.Settings
	history  store.History
	local    *store.Store // the history, when it is on this machine
}

type command struct {
	run   func(*app, context.Context, []string) (int, error)
	needs int
}

// What a command needs opened.
const (
	nothing = iota
	theHistory
	theLocalHistory
)

var commands = map[string]command{
	"send": {(*app).send, theHistory}, "run": {(*app).run, theHistory}, "replay": {(*app).replay, theHistory},
	"list": {(*app).list, theHistory}, "show": {(*app).show, theHistory}, "diff": {(*app).diff, theHistory}, "export": {(*app).export, theHistory},
	"serve": {(*app).serve, theLocalHistory}, "prune": {(*app).prune, theLocalHistory},
	"connect": {(*app).connect, nothing}, "skill": {(*app).skill, nothing}, "update": {(*app).update, nothing},
}

func main() { os.Exit(run(os.Args[1:])) }

func run(args []string) int {
	if len(args) == 0 {
		fmt.Fprint(os.Stderr, usage)
		return exitUsage
	}
	switch args[0] {
	case "help", "-h", "--help":
		fmt.Print(usage)
		return exitOK
	case "version", "--version":
		fmt.Println("argon", version)
		return exitOK
	}
	c, ok := commands[args[0]]
	if !ok {
		fmt.Fprintf(os.Stderr, "argon: unknown command %q; see argon help\n", args[0])
		return exitUsage
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM, syscall.SIGHUP)
	defer stop()
	a := &app{out: os.Stdout, err: os.Stderr, in: os.Stdin}
	code, err := a.start(ctx, c, args[1:])
	if errors.Is(err, flag.ErrHelp) {
		fmt.Print(usage)
		return exitOK
	}
	if err != nil {
		fmt.Fprintf(os.Stderr, "argon: %v\n", explain(err))
		return exitUsage
	}
	return code
}

func (a *app) start(ctx context.Context, c command, args []string) (int, error) {
	var err error
	if a.dir, err = os.Getwd(); err != nil {
		return 0, err
	}
	if a.dataDir, err = config.DataDir(); err != nil {
		return 0, err
	}
	if c.needs != nothing {
		if a.settings, err = config.LoadSettings(a.dataDir); err != nil {
			return 0, err
		}
		server := ""
		if c.needs == theHistory {
			if server, err = config.Server(a.dataDir); err != nil {
				return 0, err
			}
		}
		if server != "" {
			a.history = remote.New(server, userAgent())
		} else {
			if a.local, err = store.Open(a.dataDir); err != nil {
				return 0, err
			}
			defer a.local.Close()
			if err := a.local.Recover(); err != nil {
				return 0, err
			}
			a.history = a.local
		}
	}
	return c.run(a, ctx, args)
}

// explain adds what to do about an error, where argon knows.
func explain(err error) error {
	switch {
	case errors.Is(err, hurl.ErrUnknown):
		return fmt.Errorf("%w. Capture it earlier in this session, add it to vars in %s, or for a secret run argon through: ta run -s NAME -- argon ...", err, config.FileName)
	case errors.Is(err, remote.ErrUnreachable):
		return fmt.Errorf("%w. Is Tailscale running? To keep the history on this machine instead, the user can run: argon connect local", err)
	}
	return err
}

// values is a flag that may be repeated.
type values []string

func (v *values) String() string     { return strings.Join(*v, ", ") }
func (v *values) Set(s string) error { *v = append(*v, s); return nil }

func newFlags(name string) *flag.FlagSet {
	f := flag.NewFlagSet(name, flag.ContinueOnError)
	f.SetOutput(io.Discard)
	return f
}

// parse reads flags anywhere between the positional arguments.
func parse(f *flag.FlagSet, args []string) (positional []string, err error) {
	for {
		if err := f.Parse(args); err != nil {
			return nil, err
		}
		rest := f.Args()
		if len(rest) == 0 {
			return positional, nil
		}
		if used := len(args) - len(rest); used > 0 && args[used-1] == "--" {
			return append(positional, rest...), nil
		}
		positional = append(positional, rest[0])
		args = rest[1:]
	}
}

// agentName is the coding agent argon runs under, when it says so.
func agentName() string {
	if name := os.Getenv("ARGON_AGENT"); name != "" {
		return name
	}
	for _, a := range [][2]string{
		{"OMPCODE", "omp"}, {"CLAUDECODE", "Claude Code"}, {"CODEX_THREAD_ID", "Codex"}, {"CODEX_SANDBOX", "Codex"},
		{"OPENCODE", "OpenCode"}, {"CURSOR_AGENT", "Cursor"}, {"GEMINI_CLI", "Gemini CLI"},
	} {
		if os.Getenv(a[0]) != "" {
			return a[1]
		}
	}
	return ""
}
