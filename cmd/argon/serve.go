package main

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/wk-j/argon/internal/config"
	"github.com/wk-j/argon/internal/server"
	"github.com/wk-j/argon/web"
)

const defaultAddr = "127.0.0.1:7350"

func (a *app) serve(ctx context.Context, args []string) (int, error) {
	f := newFlags("serve")
	addr := f.String("addr", defaultAddr, "")
	open := f.Bool("open", false, "")
	tailnet := f.String("tailnet", "", "")
	users := f.String("users", "", "")
	cli := f.String("cli", "", "")
	pos, err := parse(f, args)
	if err != nil {
		return 0, err
	}
	if len(pos) > 0 {
		return 0, errors.New("usage: argon serve [--addr 127.0.0.1:7350] [--open] or argon serve --tailnet URL --addr :8080 [--users LOGIN,...] [--cli DIR]")
	}
	if *tailnet == "" && (*users != "" || *cli != "") {
		return 0, errors.New("--users and --cli need --tailnet")
	}
	host, _, err := net.SplitHostPort(*addr)
	if err != nil {
		return 0, err
	}
	if ip := net.ParseIP(host); *tailnet == "" && host != "localhost" && (ip == nil || !ip.IsLoopback()) {
		return 0, fmt.Errorf("refusing to listen on %q: without --tailnet, argon serve is for this machine only", host)
	}

	o := server.Options{Store: a.local, Files: web.Files(), Version: version}
	if *tailnet != "" {
		url, err := config.ParseServer(*tailnet)
		if err != nil || url == "" {
			return 0, fmt.Errorf("--tailnet %q must be the https address of Tailscale Serve", *tailnet)
		}
		o.Tailnet, o.URLs = true, []string{url}
		for user := range strings.SplitSeq(*users, ",") {
			if user = strings.TrimSpace(user); user != "" {
				o.Users = append(o.Users, user)
			}
		}
		if *cli != "" {
			if _, err := os.Stat(filepath.Join(*cli, "version.txt")); err != nil {
				return 0, fmt.Errorf("--cli %s holds no release: %w", *cli, err)
			}
			o.CLI = os.DirFS(*cli)
		}
	}

	ln, err := net.Listen("tcp", *addr)
	if errors.Is(err, syscall.EADDRINUSE) && *addr == defaultAddr {
		ln, err = net.Listen("tcp", "127.0.0.1:0")
	}
	if err != nil {
		return 0, err
	}
	page := *tailnet
	if o.Tailnet {
		fmt.Fprintf(a.err, "argon: %s, listening on %s\nargon: only Tailscale Serve may reach this port, since argon believes the user it names\n", o.URLs[0], ln.Addr())
	} else {
		raw := make([]byte, 32)
		rand.Read(raw)
		o.Token = base64.RawURLEncoding.EncodeToString(raw)
		o.URLs = []string{"http://" + ln.Addr().String(), fmt.Sprintf("http://localhost:%d", ln.Addr().(*net.TCPAddr).Port)}
		// The token travels in the fragment, which browsers never send to a server.
		page = o.URLs[0] + "/#token=" + o.Token
		fmt.Fprintf(a.err, "argon: %s\nargon: anyone with this URL can read the history; press Ctrl-C to stop\n", page)
	}
	srv := &http.Server{
		Handler:           server.New(o),
		ReadHeaderTimeout: 10 * time.Second,
		BaseContext:       func(net.Listener) context.Context { return ctx }, // ends the event streams on Ctrl-C
	}
	go a.upkeep(ctx, srv)
	if *open {
		if err := exec.Command("open", page).Run(); err != nil {
			fmt.Fprintf(a.err, "argon: could not open a browser: %v\n", err)
		}
	}
	if err := srv.Serve(ln); !errors.Is(err, http.ErrServerClosed) {
		return 0, err
	}
	return exitOK, nil
}

// upkeep notices requests that will not finish and deletes old ones, until ctx
// ends; then it stops srv.
func (a *app) upkeep(ctx context.Context, srv *http.Server) {
	report := func(err error) {
		if err != nil {
			fmt.Fprintf(a.err, "argon: %v\n", err)
		}
	}
	stuck, old := time.NewTicker(5*time.Second), time.NewTicker(time.Hour)
	defer stuck.Stop()
	defer old.Stop()
	report(a.tidy())
	for {
		select {
		case <-ctx.Done():
			stop, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			srv.Shutdown(stop)
			return
		case <-stuck.C:
			report(a.local.Recover())
		case <-old.C:
			report(a.tidy())
		}
	}
}

func (a *app) prune(_ context.Context, args []string) (int, error) {
	if len(args) > 0 {
		return 0, errors.New("usage: argon prune")
	}
	n, err := a.local.Prune(a.settings.Cutoff(time.Now()))
	if err != nil {
		return 0, err
	}
	fmt.Fprintf(a.out, "deleted %d requests older than %d days\n", n, a.settings.KeepDays)
	return exitOK, nil
}
