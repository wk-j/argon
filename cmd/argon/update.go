package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"

	"github.com/wk-j/argon/internal/config"
)

const maxArchive = 200 << 20

var versionName = regexp.MustCompile(`^[0-9A-Za-z.+-]{1,64}$`)

// update makes this argon the version its server has, newer or older: the two
// then speak the same API.
func (a *app) update(ctx context.Context, args []string) (int, error) {
	f := newFlags("update")
	check := f.Bool("check", false, "")
	dryRun := f.Bool("dry-run", false, "")
	force := f.Bool("force", false, "")
	pos, err := parse(f, args)
	if err != nil {
		return 0, err
	}
	if len(pos) > 0 {
		return 0, errors.New("usage: argon update [--check] [--dry-run] [--force]")
	}
	server, err := config.Server(a.dataDir)
	if err != nil {
		return 0, err
	}
	if server == "" {
		return 0, errors.New("updates come from an argon server, and none is connected; see argon connect")
	}
	data, err := download(ctx, server+"/cli/version.txt", 1<<10)
	if err != nil {
		return 0, err
	}
	latest := strings.TrimSpace(string(data))
	if !versionName.MatchString(latest) {
		return 0, fmt.Errorf("%s did not answer with a version", server)
	}
	if latest == version && !*force {
		fmt.Fprintf(a.out, "argon %s is up to date with %s\n", version, server)
		return exitOK, nil
	}
	if *check {
		fmt.Fprintf(a.out, "%s has argon %s; you have %s. Run: argon update\n", server, latest, version)
		return exitOK, nil
	}

	target, err := os.Executable()
	if err != nil {
		return 0, err
	}
	if target, err = filepath.EvalSymlinks(target); err != nil {
		return 0, err
	}
	archive := fmt.Sprintf("argon_%s_%s.tar.gz", runtime.GOOS, runtime.GOARCH)
	if *dryRun {
		fmt.Fprintf(a.out, "would update %s from %s to %s\n  from %s/cli/%s\n", target, version, latest, server, archive)
		return exitOK, nil
	}
	sums, err := download(ctx, server+"/cli/checksums.txt", 1<<20)
	if err != nil {
		return 0, err
	}
	if data, err = download(ctx, server+"/cli/"+archive, maxArchive); err != nil {
		return 0, err
	}
	if err := verify(sums, archive, data); err != nil {
		return 0, err
	}
	if err := install(data, target); err != nil {
		return 0, err
	}
	fmt.Fprintf(a.out, "updated %s from %s to %s\n", target, version, latest)
	return exitOK, nil
}

func download(ctx context.Context, url string, limit int64) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, "GET", url, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", userAgent())
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("%s: %s", url, resp.Status)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err == nil && int64(len(data)) > limit {
		err = fmt.Errorf("%s is larger than expected", url)
	}
	return data, err
}

func verify(sums []byte, name string, data []byte) error {
	sum := sha256.Sum256(data)
	for line := range strings.Lines(string(sums)) {
		if fields := strings.Fields(line); len(fields) == 2 && strings.TrimPrefix(fields[1], "*") == name {
			if fields[0] != hex.EncodeToString(sum[:]) {
				return fmt.Errorf("%s does not match its checksum; nothing was changed", name)
			}
			return nil
		}
	}
	return fmt.Errorf("checksums.txt has no entry for %s; nothing was changed", name)
}

// install replaces target with the argon in the archive. The new file is
// started once before it takes over, and the swap is a rename, so target is
// always a working argon.
func install(archive []byte, target string) error {
	gz, err := gzip.NewReader(bytes.NewReader(archive))
	if err != nil {
		return err
	}
	files := tar.NewReader(gz)
	for {
		h, err := files.Next()
		if err == io.EOF {
			return errors.New("the archive holds no argon; nothing was changed")
		}
		if err != nil {
			return err
		}
		if filepath.Base(h.Name) == "argon" && h.Typeflag == tar.TypeReg {
			break
		}
	}
	tmp, err := os.CreateTemp(filepath.Dir(target), ".argon-*")
	if err != nil {
		return fmt.Errorf("cannot write next to %s: %w", target, err)
	}
	defer os.Remove(tmp.Name())
	_, err = io.Copy(tmp, io.LimitReader(files, maxArchive))
	if err := errors.Join(err, tmp.Chmod(0o755), tmp.Close()); err != nil {
		return err
	}
	if out, err := exec.Command(tmp.Name(), "version").CombinedOutput(); err != nil {
		return fmt.Errorf("the new argon does not start, so the old one was kept: %w %s", err, out)
	}
	return os.Rename(tmp.Name(), target)
}
