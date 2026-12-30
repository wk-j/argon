package runner

import (
	"bytes"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"syscall"
	"time"
)

const captureLife = 24 * time.Hour

// capture is a value kept from a response for later requests in its session.
// Values may be secret, so they live in their own file and never in the
// database.
type capture struct {
	Directory string    `json:"directory"`
	Session   string    `json:"session"`
	Name      string    `json:"name"`
	Value     any       `json:"value"`
	Redact    bool      `json:"redact"`
	Expires   time.Time `json:"expires"`
}

type captureFile struct{ path string }

func (f captureFile) load() ([]capture, error) {
	data, err := os.ReadFile(f.path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var all []capture
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	if err := dec.Decode(&all); err != nil {
		return nil, err
	}
	now := time.Now()
	return slices.DeleteFunc(all, func(c capture) bool { return now.After(c.Expires) }), nil
}

// save adds captures, replacing those with the same name in the session.
func (f captureFile) save(added []capture) error {
	if err := os.MkdirAll(filepath.Dir(f.path), 0o700); err != nil {
		return err
	}
	lock, err := os.OpenFile(f.path+".lock", os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return err
	}
	defer lock.Close() // also releases the lock
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX); err != nil {
		return err
	}
	all, err := f.load()
	if err != nil {
		return err
	}
	for _, c := range added {
		all = slices.DeleteFunc(all, func(o capture) bool {
			return o.Directory == c.Directory && o.Session == c.Session && o.Name == c.Name
		})
		all = append(all, c)
	}
	data, err := json.Marshal(all)
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(f.path), "captures-*") // mode 0600
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	_, err = tmp.Write(data)
	if err := errors.Join(err, tmp.Close()); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), f.path)
}
