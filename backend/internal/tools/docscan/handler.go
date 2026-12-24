package docscan

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"

	"nicetools/backend/internal/module"
	"nicetools/backend/internal/service"
)

func (m *Module) list(c *gin.Context) {
	owner := module.CurrentUser(c).ID
	var rows []asset
	err := m.db.WithContext(c.Request.Context()).Where("user_id = ?", owner).
		Omit("content", "thumbnail").Order("updated_at DESC, id DESC").Find(&rows).Error
	if err != nil {
		module.Fail(c, service.DBError(err))
		return
	}
	items := make([]summary, len(rows))
	var used int64
	for i := range rows {
		a := &rows[i]
		var meta metadata
		if err := m.vault.Decode(a.Metadata, a.aad("metadata"), &meta); err != nil {
			module.Fail(c, err)
			return
		}
		items[i] = a.summary(meta)
		used += a.Size
	}
	c.JSON(200, gin.H{
		"items": items, "owner": owner, "used": used, "limit": m.limits.userBytes,
		"asset_limit": m.limits.assetBytes, "counts": m.limits.counts,
	})
}

func assetID(c *gin.Context) (uint64, bool) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 53)
	if err != nil || id == 0 {
		module.Fail(c, service.Problem(400, "素材 ID 无效"))
		return 0, false
	}
	return id, true
}

func (m *Module) get(c *gin.Context) {
	id, ok := assetID(c)
	if !ok {
		return
	}
	var a asset
	db := m.db.WithContext(c.Request.Context())
	if err := owned(db, module.CurrentUser(c).ID, id).Omit("thumbnail").Take(&a).Error; err != nil {
		module.Fail(c, service.DBError(err))
		return
	}
	var meta metadata
	if err := m.vault.Decode(a.Metadata, a.aad("metadata"), &meta); err != nil {
		module.Fail(c, err)
		return
	}
	out := detail{summary: a.summary(meta)}
	if err := m.vault.Decode(a.Content, a.aad("content"), &out.content); err != nil {
		module.Fail(c, err)
		return
	}
	c.JSON(200, out)
}

// 比通用绑定更严格：拒绝越权字段、文档数据和第二个 JSON 值。
func bind(c *gin.Context, in *input) bool {
	dec := json.NewDecoder(c.Request.Body)
	dec.DisallowUnknownFields()
	err := dec.Decode(in)
	if err == nil {
		err = dec.Decode(&struct{}{})
		if err == io.EOF {
			return true
		}
	}
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		module.Fail(c, service.Problem(413, "素材上传内容过大，请减小图片尺寸"))
	} else {
		module.Fail(c, service.Problem(400, "素材 JSON 格式或字段无效"))
	}
	return false
}

func (m *Module) save(c *gin.Context) {
	var id uint64
	status := 201
	if c.Request.Method == http.MethodPut {
		var ok bool
		id, ok = assetID(c)
		if !ok {
			return
		}
		status = 200
	}
	var in input
	if !bind(c, &in) {
		return
	}
	if (id == 0) != (in.Version == 0) || in.Version >= 1<<53 {
		module.Fail(c, service.Problem(400, "素材版本无效"))
		return
	}
	out, err := m.store(m.db.WithContext(c.Request.Context()), module.CurrentUser(c), id, &in)
	if err != nil {
		module.Fail(c, err)
		return
	}
	c.JSON(status, out)
}

func (m *Module) remove(c *gin.Context) {
	id, ok := assetID(c)
	if !ok {
		return
	}
	version, err := strconv.ParseUint(c.Query("version"), 10, 53)
	if err != nil || version == 0 {
		module.Fail(c, service.Problem(400, "素材版本无效"))
		return
	}
	if err := erase(m.db.WithContext(c.Request.Context()), module.CurrentUser(c), id, version); err != nil {
		module.Fail(c, err)
		return
	}
	c.Status(204)
}
