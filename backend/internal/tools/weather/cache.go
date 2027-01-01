package weather

import (
	"errors"
	"sync"
	"time"
)

type cacheEntry struct {
	data    []byte
	expires time.Time
	stored  time.Time
}

type cacheFlight struct {
	done chan struct{}
	data []byte
	err  error
}

type responseCache struct {
	mu       sync.Mutex
	entries  map[string]cacheEntry
	inflight map[string]*cacheFlight
	max      int
}

func newResponseCache(max int) *responseCache {
	if max < 16 {
		max = 16
	}
	return &responseCache{
		entries:  make(map[string]cacheEntry, max),
		inflight: make(map[string]*cacheFlight),
		max:      max,
	}
}

func (c *responseCache) get(key string, now time.Time) ([]byte, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	entry, ok := c.entries[key]
	if !ok || !now.Before(entry.expires) {
		return nil, false
	}
	return entry.data, true
}

// getOrLoad merges concurrent misses for the same key. Failed loads are not
// cached. The returned bytes are read-only for callers.
func (c *responseCache) getOrLoad(key string, ttl time.Duration, load func() ([]byte, error)) ([]byte, error) {
	c.mu.Lock()
	if entry, ok := c.entries[key]; ok && time.Now().Before(entry.expires) {
		data := entry.data
		c.mu.Unlock()
		return data, nil
	}
	if flight, ok := c.inflight[key]; ok {
		c.mu.Unlock()
		<-flight.done
		return flight.data, flight.err
	}
	flight := &cacheFlight{done: make(chan struct{})}
	c.inflight[key] = flight
	c.mu.Unlock()

	data, err := load()
	if err == nil && len(data) == 0 {
		err = errors.New("empty upstream response")
	}

	c.mu.Lock()
	if err == nil {
		now := time.Now()
		c.entries[key] = cacheEntry{data: data, expires: now.Add(ttl), stored: now}
		if len(c.entries) > c.max {
			c.evictLocked()
		}
	}
	flight.data = data
	flight.err = err
	close(flight.done)
	delete(c.inflight, key)
	c.mu.Unlock()
	return data, err
}

func (c *responseCache) evictLocked() {
	var oldestKey string
	var oldest time.Time
	for key, entry := range c.entries {
		if oldestKey == "" || entry.stored.Before(oldest) {
			oldestKey = key
			oldest = entry.stored
		}
	}
	if oldestKey != "" {
		delete(c.entries, oldestKey)
	}
}
