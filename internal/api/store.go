// Package api exposes the engine, AI translator and quota over a small JSON HTTP API.
package api

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"sync"
	"time"

	"logsentinel/internal/ingest"
)

// Dataset is one loaded file: raw bytes (for exact line retrieval), line offsets and parsed records.
type Dataset struct {
	ID      string
	Raw     []byte
	starts  []int // byte offset of each physical line (index 0 = line 1)
	Parse   *ingest.Result
	Loaded  time.Time
	lastUse uint64 // logical clock value of the last use (never ties, unlike wall-clock time)
}

func lineStarts(b []byte) []int {
	if len(b) == 0 {
		return nil
	}
	s := []int{0}
	for off := 0; ; {
		i := bytes.IndexByte(b[off:], '\n')
		if i < 0 {
			break
		}
		off += i + 1
		if off < len(b) {
			s = append(s, off)
		}
	}
	return s
}

// MaxRawLineView bounds how much of one raw line is returned to the browser.
const MaxRawLineView = 4096

// RawLine returns physical line n (1-based) without its line ending, truncated for display.
func (d *Dataset) RawLine(n int) (string, bool, bool) {
	if n < 1 || n > len(d.starts) {
		return "", false, false
	}
	start := d.starts[n-1]
	end := len(d.Raw)
	if n < len(d.starts) {
		end = d.starts[n] // includes the newline
	}
	line := bytes.TrimRight(d.Raw[start:end], "\r\n")
	truncated := false
	if len(line) > MaxRawLineView {
		line, truncated = line[:MaxRawLineView], true
	}
	return string(line), truncated, true
}

// Store keeps a few datasets in memory (bounded, least-recently-used eviction).
type Store struct {
	mu       sync.Mutex
	max      int
	maxBytes int64
	bytes    int64
	clock    uint64
	m        map[string]*Dataset
}

// NewStore creates a store holding at most max datasets and 1 GiB of raw data.
func NewStore(max int) *Store { return NewStoreBytes(max, 1<<30) }

// NewStoreBytes also caps the total raw bytes kept in memory (least recently used are evicted first;
// the newest dataset is always kept, even if it alone exceeds the cap).
func NewStoreBytes(max int, maxBytes int64) *Store {
	if max < 1 {
		max = 4
	}
	if maxBytes < 1 {
		maxBytes = 1 << 30
	}
	return &Store{max: max, maxBytes: maxBytes, m: map[string]*Dataset{}}
}

// Add stores a dataset and returns it with a fresh unguessable ID.
func (s *Store) Add(raw []byte, res *ingest.Result) *Dataset {
	var id [12]byte
	_, _ = rand.Read(id[:])
	d := &Dataset{ID: hex.EncodeToString(id[:]), Raw: raw, starts: lineStarts(raw), Parse: res, Loaded: time.Now()}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.clock++
	d.lastUse = s.clock
	for len(s.m) > 0 && (len(s.m) >= s.max || s.bytes+int64(len(raw)) > s.maxBytes) {
		var oldest *Dataset
		for _, x := range s.m {
			if oldest == nil || x.lastUse < oldest.lastUse {
				oldest = x
			}
		}
		delete(s.m, oldest.ID)
		s.bytes -= int64(len(oldest.Raw))
	}
	s.m[d.ID] = d
	s.bytes += int64(len(raw))
	return d
}

// Get returns a dataset and marks it used.
func (s *Store) Get(id string) (*Dataset, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d, ok := s.m[id]
	if ok {
		s.clock++
		d.lastUse = s.clock
	}
	return d, ok
}
