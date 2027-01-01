package main

import (
	"context"
	"errors"
	"fmt"
	"os"

	"github.com/wk-j/argon/internal/config"
	"github.com/wk-j/argon/internal/remote"
)

func userAgent() string { return "argon/" + version }

// connect shows or changes where the history is kept.
func (a *app) connect(_ context.Context, args []string) (int, error) {
	if len(args) > 1 {
		return 0, errors.New("usage: argon connect [URL | local]")
	}
	if len(args) == 0 {
		server, err := config.Server(a.dataDir)
		if err != nil {
			return 0, err
		}
		if server == "" {
			fmt.Fprintf(a.out, "the history is kept on this machine, in %s\n", a.dataDir)
			return exitOK, nil
		}
		info, err := remote.New(server, userAgent()).Info()
		if err != nil {
			fmt.Fprintf(a.err, "argon: %v\n", err)
			return exitFailed, nil
		}
		a.printConnected(server, info)
		return exitOK, nil
	}

	server, err := config.ParseServer(args[0])
	if err != nil {
		return 0, err
	}
	var info *remote.Info
	if server != "" {
		if info, err = remote.New(server, userAgent()).Info(); err != nil {
			return 0, fmt.Errorf("nothing was changed: %w", err)
		}
	}
	if err := config.SaveServer(a.dataDir, server); err != nil {
		return 0, err
	}
	if server == "" {
		fmt.Fprintln(a.out, "the history is now kept on this machine")
	} else {
		a.printConnected(server, info)
	}
	if v := os.Getenv("ARGON_SERVER"); v != "" {
		fmt.Fprintf(a.err, "argon: ARGON_SERVER=%s is set and wins over this\n", v)
	}
	return exitOK, nil
}

func (a *app) printConnected(server string, info *remote.Info) {
	fmt.Fprintf(a.out, "the history is kept on %s (Argon %s)", server, info.Version)
	if info.User != "" {
		fmt.Fprintf(a.out, ", as %s", info.User)
	}
	fmt.Fprintln(a.out)
}
