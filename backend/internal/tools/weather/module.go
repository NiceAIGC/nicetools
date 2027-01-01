// Package weather proxies China-focused QWeather data for the browser so the
// API host and credentials never reach the frontend.
package weather

import (
	"log"
	"net"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"

	"nicetools/backend/internal/config"
	"nicetools/backend/internal/module"
	"nicetools/backend/internal/service"
)

type Module struct {
	db      *gorm.DB
	client  *qweatherClient
	cache   *responseCache
	quota   *quotaGuard
	limiter *rateLimiter
	now     func() time.Time
	mu      sync.RWMutex
}

func New() *Module { return &Module{} }

func (*Module) ID() string { return "weather" }

func (*Module) Migrate(db *gorm.DB) error {
	if err := db.AutoMigrate(&usageRow{}); err != nil {
		return err
	}
	return db.Where("day < ?", time.Now().UTC().AddDate(0, -13, 0).Format("2006-01-02")).Delete(&usageRow{}).Error
}

func (m *Module) Register(read, write, pub *gin.RouterGroup, d module.Deps) {
	m.setup(d.DB, optionsFromConfig(d.Config), time.Now)
	m.mount(read)
}

func (m *Module) setup(db *gorm.DB, opts Options, now func() time.Time) {
	if now == nil {
		now = time.Now
	}
	if opts.MonthlyLimit <= 0 {
		opts.MonthlyLimit = 45000
	}
	m.db = db
	m.now = now
	m.cache = newResponseCache(512)
	m.limiter = newRateLimiter(60, time.Minute)
	m.quota = &quotaGuard{db: db, monthly: opts.MonthlyLimit, now: now}
	client, err := newQWeatherClient(opts)
	if err != nil {
		m.client = nil
		log.Printf("weather: 天气服务未启用: %v", err)
		return
	}
	m.client = client
}

func (m *Module) mount(read *gin.RouterGroup) {
	read.GET("/overview", m.guard, m.overview)
	read.GET("/search", m.guard, m.search)
	read.GET("/resolve", m.guard, m.resolve)
	read.GET("/minutely", m.guard, m.minutely)
	read.GET("/indices", m.guard, m.indices)
}

func (m *Module) guard(c *gin.Context) {
	if m.client == nil {
		module.Fail(c, service.Problem(503, "天气服务暂未配置，请联系管理员"))
		return
	}
	if !m.limiter.allow(clientKey(c), m.now()) {
		module.Fail(c, service.Problem(429, "请求过于频繁，请稍后再试"))
		return
	}
	c.Next()
}

func optionsFromConfig(c config.Config) Options {
	return Options{
		APIHost:        c.QWeatherAPIHost,
		APIKey:         c.QWeatherAPIKey,
		KeyID:          c.QWeatherKeyID,
		ProjectID:      c.QWeatherProjectID,
		DeveloperID:    c.QWeatherDeveloperID,
		PrivateKeyFile: c.QWeatherPrivateKeyFile,
		MonthlyLimit:   c.QWeatherMonthlyLimit,
	}
}

func clientKey(c *gin.Context) string {
	host, _, err := net.SplitHostPort(c.Request.RemoteAddr)
	if err != nil {
		host = c.Request.RemoteAddr
	}
	if ip := net.ParseIP(host); ip != nil && ip.IsLoopback() {
		if xff := c.GetHeader("X-Forwarded-For"); xff != "" {
			first := strings.TrimSpace(strings.Split(xff, ",")[0])
			if first != "" {
				return first
			}
		}
		if xri := strings.TrimSpace(c.GetHeader("X-Real-IP")); xri != "" {
			return xri
		}
	}
	if host == "" {
		return "unknown"
	}
	return host
}
