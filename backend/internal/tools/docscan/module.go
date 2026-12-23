// Package docscan 保存用户主动上传的私有签章、图片和水印模板，不接收原始文档。
package docscan

import (
	"encoding/base64"
	"fmt"
	"log"
	"os"
	"strconv"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"

	"nicetools/backend/internal/module"
	"nicetools/backend/internal/service"
)

type limits struct {
	userBytes  int64
	assetBytes int64
	counts     map[string]int64
}

func loadLimits() (limits, error) {
	var err error
	read := func(name string, fallback, max int64) int64 {
		value := os.Getenv("DOC_SCAN_" + name)
		if value == "" {
			return fallback
		}
		n, e := strconv.ParseInt(value, 10, 64)
		if e != nil || n < 1 || n > max {
			err = fmt.Errorf("DOC_SCAN_%s 须为 1–%d 的整数", name, max)
		}
		return n
	}
	cfg := limits{
		userBytes:  read("USER_BYTES", 20<<20, 1<<40),
		assetBytes: read("ASSET_BYTES", 2<<20, 16<<20),
		counts: map[string]int64{
			"signature": read("MAX_SIGNATURES", 30, 10000),
			"stamp":     read("MAX_STAMPS", 30, 10000),
			"image":     read("MAX_IMAGES", 50, 10000),
			"template":  read("MAX_TEMPLATES", 100, 10000),
		},
	}
	return cfg, err
}

type Module struct {
	db     *gorm.DB
	vault  *vault
	limits limits
}

func New() *Module { return &Module{} }

func (*Module) ID() string { return "doc-scan" }

func (*Module) Migrate(db *gorm.DB) error { return db.AutoMigrate(&asset{}) }

func (m *Module) Register(read, write, pub *gin.RouterGroup, d module.Deps) {
	m.db = d.DB
	var err error
	m.limits, err = loadLimits()
	if err == nil {
		m.vault, err = openVault(d.DB, d.Config)
	}
	if err != nil {
		// 密钥不可用时关闭云端读写，不退回明文，也不阻断本地工具和其他模块。
		m.vault = nil
		log.Printf("doc-scan: 云端素材库未启用: %v", err)
	} else if d.SetBodyLimit != nil {
		// 仅为两个上传接口容纳 base64 膨胀和 JSON 包装，解码后仍校验真实大小。
		limit := int64(base64.StdEncoding.EncodedLen(int(m.limits.assetBytes))) + 16<<10
		d.SetBodyLimit("POST", "/assets", limit)
		d.SetBodyLimit("PUT", "/assets/:id", limit)
	}
	read.GET("/assets", m.private, m.list)
	read.GET("/assets/:id", m.private, m.get)
	read.GET("/assets/:id/thumbnail", m.private, m.thumbnail)
	write.POST("/assets", m.private, m.save)
	write.PUT("/assets/:id", m.private, m.save)
	write.DELETE("/assets/:id", m.private, m.remove)
}

func (m *Module) private(c *gin.Context) {
	user := module.CurrentUser(c)
	if user == nil {
		module.Fail(c, service.Problem(401, "请先登录再使用云端素材库"))
		return
	}
	if owner, ok := c.GetQuery("owner"); ok && owner != strconv.FormatUint(uint64(user.ID), 10) {
		module.Fail(c, service.Problem(403, "当前账号已切换，请重新打开素材库"))
		return
	}
	if m.vault == nil {
		module.Fail(c, service.Problem(503, "云端素材库暂不可用，请联系管理员检查密钥和配额配置"))
		return
	}
	c.Next()
}
