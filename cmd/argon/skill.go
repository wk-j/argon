package main

import (
	"bytes"
	"context"
	_ "embed"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
)

//go:embed skill/stub.md
var skillStub []byte

//go:embed skill/guide.md
var skillGuide string

// skillMark is in every skill file Argon wrote, so it never touches others.
var skillMark = []byte(`Installed by "argon skill setup"`)

const skillUsage = `Set up agents such as Claude Code and Codex to use Argon.

This installs a skill into each agent. It only tells the agent to run
"argon skill show", which prints the guide, so updating Argon updates what
agents see. All the subcommands are safe to run again.

Usage:
  argon skill [command] [flags]

Commands:
  status  Report whether Argon's skill is installed
  setup   Install Argon's skill into the agents found, or named with --agent
  remove  Remove Argon's skill from agents
  show    Print the guide that Argon's skill gives agents

Options:
  --agent AGENT  use only AGENT: claude, codex, opencode, pi or omp (repeatable; setup and remove)
  --project      use the current repository instead of your account
  --dry-run      report what would change without changing anything (setup and remove)
  --force        replace a skill named argon that Argon did not install (setup)
  --json         print the result as JSON

Status is one of: current, outdated, missing, foreign (a skill of the same name
that Argon did not install) or unreadable.
`

// skillAgent is a coding agent Argon can set up. Several read the same
// directory, which is then written once.
type skillAgent struct {
	id, name string
	configs  []string // $VARIABLE or a directory in the home directory; one of them exists when it is installed
	command  string
	skills   string // below the home directory or a repository
}

const sharedSkills = ".agents/skills"

var skillAgents = []skillAgent{
	{"claude", "Claude Code", []string{"$CLAUDE_CONFIG_DIR", ".claude"}, "claude", ".claude/skills"},
	{"codex", "Codex", []string{"$CODEX_HOME", ".codex"}, "codex", sharedSkills},
	{"opencode", "OpenCode", []string{".config/opencode"}, "opencode", sharedSkills},
	{"pi", "Pi", []string{".pi"}, "pi", sharedSkills},
	{"omp", "omp", []string{".omp"}, "omp", sharedSkills},
}

func (g skillAgent) found(home string) bool {
	for _, dir := range g.configs {
		if name, ok := strings.CutPrefix(dir, "$"); ok {
			if dir = os.Getenv(name); dir == "" {
				continue
			}
		} else {
			dir = filepath.Join(home, dir)
		}
		if info, err := os.Stat(dir); err == nil && info.IsDir() {
			return true
		}
	}
	_, err := exec.LookPath(g.command)
	return err == nil
}

// skillPlace is where skills go: an account or a repository.
type skillPlace struct {
	home    string
	project string // a repository, or "" for the account
}

func (p skillPlace) dir(g skillAgent) string {
	if p.project != "" {
		return filepath.Join(p.project, g.skills, "argon")
	}
	if dir := os.Getenv("CLAUDE_CONFIG_DIR"); g.id == "claude" && dir != "" {
		return filepath.Join(dir, "skills", "argon")
	}
	return filepath.Join(p.home, g.skills, "argon")
}

// short writes a path in the home directory with ~.
func (p skillPlace) short(path string) string {
	if rel, err := filepath.Rel(p.home, path); err == nil && filepath.IsLocal(rel) {
		return "~/" + rel
	}
	return path
}

func skillState(dir string) string {
	if _, err := os.Lstat(dir); errors.Is(err, fs.ErrNotExist) {
		return "missing"
	}
	data, err := os.ReadFile(filepath.Join(dir, "SKILL.md"))
	switch {
	case errors.Is(err, fs.ErrNotExist), errors.Is(err, syscall.ENOTDIR):
		return "foreign"
	case err != nil:
		return "unreadable"
	case bytes.Equal(data, skillStub):
		return "current"
	case bytes.Contains(data, skillMark):
		return "outdated"
	}
	return "foreign"
}

func installSkill(dir string) error {
	// A link or file in the way is replaced, not written through.
	if info, err := os.Lstat(dir); err == nil && !info.IsDir() {
		if err := os.Remove(dir); err != nil {
			return err
		}
	}
	return errors.Join(os.MkdirAll(dir, 0o755), os.WriteFile(filepath.Join(dir, "SKILL.md"), skillStub, 0o644))
}

func removeSkill(dir string) error {
	if info, err := os.Lstat(dir); err == nil && info.Mode()&fs.ModeSymlink != 0 {
		return os.Remove(dir) // the link, not what it points to
	}
	if err := os.Remove(filepath.Join(dir, "SKILL.md")); err != nil {
		return err
	}
	if err := os.Remove(dir); err != nil && !errors.Is(err, syscall.ENOTEMPTY) {
		return err
	}
	return nil
}

func (a *app) skill(_ context.Context, args []string) (int, error) {
	if len(args) == 0 || args[0] == "help" || args[0] == "-h" || args[0] == "--help" {
		fmt.Fprint(a.out, skillUsage)
		return exitOK, nil
	}
	action := args[0]
	if !slices.Contains([]string{"setup", "status", "remove", "show"}, action) {
		return 0, fmt.Errorf("unknown command %q; see argon skill --help", "skill "+action)
	}
	f := newFlags("skill " + action)
	var names values
	project, dryRun, force, asJSON := new(bool), new(bool), new(bool), new(bool)
	if action != "show" {
		project = f.Bool("project", false, "")
		asJSON = f.Bool("json", false, "")
	}
	if action == "setup" || action == "remove" {
		f.Var(&names, "agent", "")
		dryRun = f.Bool("dry-run", false, "")
	}
	if action == "setup" {
		force = f.Bool("force", false, "")
	}
	pos, err := parse(f, args[1:])
	if err != nil {
		return 0, err
	}
	if len(pos) > 0 {
		return 0, fmt.Errorf("argon skill %s takes no arguments", action)
	}
	if action == "show" {
		fmt.Fprint(a.out, skillGuide)
		return exitOK, nil
	}

	place := skillPlace{}
	if place.home, err = os.UserHomeDir(); err != nil {
		return 0, err
	}
	if *project {
		place.project = repository(a.dir)
	}
	if action == "status" {
		return a.skillStatus(place, *asJSON)
	}
	return a.skillChange(place, action == "setup", names, *dryRun, *force, *asJSON)
}

// repository is the git repository dir is in, or dir itself outside one.
func repository(dir string) string {
	for d := dir; ; d = filepath.Dir(d) {
		if _, err := os.Stat(filepath.Join(d, ".git")); err == nil {
			return d
		}
		if d == filepath.Dir(d) {
			return dir
		}
	}
}

func (a *app) skillStatus(place skillPlace, asJSON bool) (int, error) {
	type row struct {
		Agent  string `json:"agent"`
		Name   string `json:"name"`
		Found  bool   `json:"found"`
		Status string `json:"status"`
		Path   string `json:"path"`
	}
	var rows []row
	for _, g := range skillAgents {
		dir := place.dir(g)
		rows = append(rows, row{g.id, g.name, g.found(place.home), skillState(dir), dir})
	}
	if asJSON {
		return exitOK, a.printJSON(map[string]any{"agents": rows})
	}
	for i, r := range rows {
		if i > 0 {
			fmt.Fprintln(a.out)
		}
		found := "not found"
		if r.Found {
			found = "found"
		}
		fmt.Fprintf(a.out, "%s (%s)\n  skill  %-10s  %s\n", r.Name, found, r.Status, place.short(r.Path))
	}
	return exitOK, nil
}

func (a *app) skillChange(place skillPlace, setup bool, names []string, dryRun, force, asJSON bool) (int, error) {
	var agents []skillAgent
	for _, name := range names {
		i := slices.IndexFunc(skillAgents, func(g skillAgent) bool { return g.id == name })
		if i < 0 {
			return 0, fmt.Errorf("unknown agent %q; use claude, codex, opencode, pi or omp", name)
		}
		agents = append(agents, skillAgents[i])
	}
	if len(names) == 0 {
		for _, g := range skillAgents {
			// remove looks everywhere, so nothing is left behind for an agent that is gone.
			if !setup || g.found(place.home) {
				agents = append(agents, g)
			}
		}
	}

	type change struct {
		Status string   `json:"status"`
		Path   string   `json:"path"`
		Agents []string `json:"agents"`
	}
	changes := []*change{}
	for _, g := range agents {
		dir := place.dir(g)
		i := slices.IndexFunc(changes, func(c *change) bool { return c.Path == dir })
		if i < 0 {
			changes = append(changes, &change{Path: dir})
			i = len(changes) - 1
		}
		changes[i].Agents = append(changes[i].Agents, g.name)
	}
	if setup && len(changes) == 0 { // most agents read the shared directory
		changes = append(changes, &change{Path: place.dir(skillAgents[1]), Agents: []string{"no agent found"}})
	}

	code := exitOK
	for _, c := range changes {
		state := skillState(c.Path)
		var act func(string) error
		switch {
		case setup && state == "missing":
			c.Status, act = "installed", installSkill
		case setup && state == "outdated":
			c.Status, act = "updated", installSkill
		case setup && state == "foreign" && force:
			c.Status, act = "replaced", installSkill
		case !setup && (state == "current" || state == "outdated"):
			c.Status, act = "removed", removeSkill
		case state == "foreign" && !setup:
			c.Status = "left alone, foreign"
		case state == "foreign" || state == "unreadable":
			c.Status, code = "conflict, "+state, exitFailed
		default:
			c.Status = state // current for setup, missing for remove
		}
		if act == nil {
			continue
		}
		if dryRun {
			c.Status = "would be " + c.Status
		} else if err := act(c.Path); err != nil {
			return 0, err
		}
	}
	if asJSON {
		return code, a.printJSON(map[string]any{"changes": changes})
	}
	for _, c := range changes {
		fmt.Fprintf(a.out, "%s  %s  (%s)\n", c.Status, place.short(c.Path), strings.Join(c.Agents, ", "))
	}
	if code != exitOK {
		fmt.Fprintln(a.err, "argon: a skill named argon that Argon did not install was left alone; --force replaces it")
	}
	return code, nil
}
