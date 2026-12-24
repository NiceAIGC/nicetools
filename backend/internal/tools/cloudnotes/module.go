// Package cloudnotes 实现云便签/剪切板：账号私有便签、便签访问锁、过期清理与带密码的短期分享。
package cloudnotes

import (
	"log"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"

	"nicetools/backend/internal/module"
	"nicetools/backend/internal/service"
)

const noteRequestBody = maxNoteBytesLimit*6 + 64<<10

type Module struct {
	db      *gorm.DB
	vault   *vault
	limiter *attemptLimiter
	cfgMu   sync.RWMutex
	cfg     Config
	clock   func() time.Time
}

func (m *Module) nowUTC() time.Time {
	if m.clock != nil {
		return m.clock().UTC()
	}
	return time.Now().UTC()
}

func New() *Module {
	return &Module{limiter: newAttemptLimiter(), cfg: defaultConfig()}
}

func (*Module) ID() string { return "cloud-notes" }

func (*Module) Migrate(db *gorm.DB) error {
	return db.AutoMigrate(&note{}, &setting{})
}

func (m *Module) config() Config {
	m.cfgMu.RLock()
	defer m.cfgMu.RUnlock()
	return m.cfg
}

func (m *Module) setConfig(cfg Config) {
	m.cfgMu.Lock()
	m.cfg = cfg
	m.cfgMu.Unlock()
}

func (m *Module) Register(read, write, pub *gin.RouterGroup, d module.Deps) {
	m.db = d.DB
	cfg, err := loadConfig(d.DB)
	if err != nil {
		log.Printf("cloud-notes: 读取配置失败，使用默认值: %v", err)
		cfg = defaultConfig()
	}
	m.setConfig(cfg)
	if v, err := openVault(d.DB, d.Config); err != nil {
		// 密钥不可用时关闭云端读写，不退回明文，也不阻断其他工具。
		m.vault = nil
		log.Printf("cloud-notes: 云便签未启用: %v", err)
	} else {
		m.vault = v
	}

	if d.SetBodyLimit != nil {
		d.SetBodyLimit("POST", "/notes", noteRequestBody)
		d.SetBodyLimit("PATCH", "/notes/:id", noteRequestBody)
		for _, limit := range []struct{ method, route string }{
			{"POST", "/notes/:id/unlock"},
			{"PUT", "/notes/:id/lock"},
			{"POST", "/notes/:id/lock/reset"},
			{"PUT", "/notes/:id/share"},
			{"POST", "/shares/open"},
			{"PUT", "/admin/config"},
		} {
			d.SetBodyLimit(limit.method, limit.route, 16<<10)
		}
	}

	read.GET("/notes", m.owner, m.list)
	read.GET("/notes/:id", m.owner, m.get)
	write.POST("/notes", m.owner, m.create)
	write.PATCH("/notes/:id", m.owner, m.update)
	write.DELETE("/notes/:id", m.owner, m.remove)
	write.POST("/notes/:id/unlock", m.owner, m.unlock)
	write.DELETE("/notes/:id/unlock", m.owner, m.handleRevokeUnlock)
	write.PUT("/notes/:id/lock", m.owner, m.handleSetLock)
	write.DELETE("/notes/:id/lock", m.owner, m.handleRemoveLock)
	write.POST("/notes/:id/lock/reset", m.owner, m.handleResetLock)
	write.PUT("/notes/:id/share", m.owner, m.handlePutShare)
	write.DELETE("/notes/:id/share", m.owner, m.handleRemoveShare)
	// 分享提取允许游客（仍需平台对该工具开放游客可用），凭一次性链接与提取密码访问。
	write.POST("/shares/open", m.handleOpenShare)

	read.GET("/admin/config", m.requireAdmin, m.getConfig)
	write.PUT("/admin/config", m.requireAdmin, m.putConfig)
	read.GET("/admin/stats", m.requireAdmin, m.getStats)

	go m.cleanupLoop()
}

// owner 要求登录且密钥可用；管理员同样需要登录。
func (m *Module) owner(c *gin.Context) {
	if module.CurrentUser(c) == nil {
		module.Fail(c, service.Problem(401, "请先登录再使用云便签"))
		return
	}
	if m.vault == nil {
		module.Fail(c, service.Problem(503, "云便签暂不可用，请联系管理员检查密钥和配置"))
		return
	}
	c.Next()
}

func (m *Module) requireAdmin(c *gin.Context) {
	user := module.CurrentUser(c)
	if user == nil || user.Role != "admin" {
		module.Fail(c, service.Problem(403, "需要管理员权限"))
		return
	}
	c.Next()
}

// cleanupLoop 每分钟检查一次是否到达管理员配置的清理间隔；到期便签在访问时已即时不可见，这里负责物理删除。
func (m *Module) cleanupLoop() {
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	var last time.Time
	run := func() {
		now := time.Now().UTC()
		if !last.IsZero() && now.Sub(last) < time.Duration(m.config().CleanupMinutes)*time.Minute {
			return
		}
		if _, err := m.purge(now); err != nil {
			log.Printf("cloud-notes: 过期清理失败: %v", err)
			return
		}
		last = now
	}
	run()
	for range ticker.C {
		run()
	}
}
