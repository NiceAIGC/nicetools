package weather

import (
	"context"
	"errors"
	"sync"
	"time"

	"gorm.io/gorm"
)

var errQuotaExceeded = errors.New("weather monthly quota exceeded")

type usageRow struct {
	Day       string    `gorm:"column:day;primaryKey;size:10"`
	Calls     int       `gorm:"column:calls;not null"`
	UpdatedAt time.Time `gorm:"column:updated_at;not null"`
}

func (usageRow) TableName() string { return "tool_weather_usage" }

type quotaGuard struct {
	db      *gorm.DB
	monthly int
	now     func() time.Time
}

func (q *quotaGuard) reserve(ctx context.Context, count int) error {
	if count <= 0 {
		return nil
	}
	now := q.now().UTC()
	today := now.Format("2006-01-02")
	month := now.Format("2006-01")
	return q.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if q.monthly > 0 {
			var used int64
			if err := tx.Model(&usageRow{}).
				Where("day LIKE ?", month+"-%").
				Select("COALESCE(SUM(calls), 0)").
				Scan(&used).Error; err != nil {
				return err
			}
			if used+int64(count) > int64(q.monthly) {
				return errQuotaExceeded
			}
		}
		return tx.Exec(
			`INSERT INTO tool_weather_usage (day, calls, updated_at)
			 VALUES (?, ?, ?)
			 ON CONFLICT(day) DO UPDATE SET calls = calls + excluded.calls, updated_at = excluded.updated_at`,
			today, count, now,
		).Error
	})
}

type limitWindow struct {
	count int
	reset time.Time
}

type rateLimiter struct {
	mu      sync.Mutex
	limit   int
	window  time.Duration
	entries map[string]limitWindow
}

func newRateLimiter(limit int, window time.Duration) *rateLimiter {
	return &rateLimiter{limit: limit, window: window, entries: make(map[string]limitWindow)}
}

func (l *rateLimiter) allow(key string, now time.Time) bool {
	if l == nil || l.limit <= 0 {
		return true
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if len(l.entries) > 10000 {
		for k, w := range l.entries {
			if !now.Before(w.reset) {
				delete(l.entries, k)
			}
		}
	}
	w := l.entries[key]
	if w.reset.IsZero() || !now.Before(w.reset) {
		w = limitWindow{reset: now.Add(l.window)}
	}
	if w.count >= l.limit {
		l.entries[key] = w
		return false
	}
	w.count++
	l.entries[key] = w
	return true
}
