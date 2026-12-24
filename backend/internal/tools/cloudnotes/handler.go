package cloudnotes

import (
	"strconv"

	"github.com/gin-gonic/gin"

	"nicetools/backend/internal/module"
	"nicetools/backend/internal/service"
)

func unlockHeader(c *gin.Context) string { return c.GetHeader("X-Note-Unlock") }

func versionQuery(c *gin.Context) (uint64, bool) {
	version, err := strconv.ParseUint(c.Query("version"), 10, 53)
	if err != nil || version == 0 {
		module.Fail(c, service.Problem(400, "便签版本无效"))
		return 0, false
	}
	return version, true
}

func (m *Module) list(c *gin.Context) {
	now := m.nowUTC()
	items, usedNotes, usedBytes, cfg, err := m.listNotes(c.Request.Context(), module.CurrentUser(c), now)
	if err != nil {
		module.Fail(c, err)
		return
	}
	c.JSON(200, gin.H{
		"items": items, "used_notes": usedNotes, "max_notes": cfg.MaxNotes,
		"used_bytes": usedBytes, "max_bytes": cfg.UserBytes, "note_bytes": cfg.NoteBytes,
		"policy": cfg.policy(),
	})
}

func (m *Module) get(c *gin.Context) {
	id, ok := noteID(c)
	if !ok {
		return
	}
	out, err := m.getNote(c.Request.Context(), module.CurrentUser(c), id, unlockHeader(c), m.nowUTC())
	if err != nil {
		module.Fail(c, err)
		return
	}
	c.JSON(200, out)
}

func (m *Module) create(c *gin.Context) {
	var in createInput
	if !bind(c, &in) {
		return
	}
	out, err := m.createNote(c.Request.Context(), module.CurrentUser(c), &in)
	if err != nil {
		module.Fail(c, err)
		return
	}
	c.JSON(201, out)
}

func (m *Module) update(c *gin.Context) {
	id, ok := noteID(c)
	if !ok {
		return
	}
	var in patchInput
	if !bind(c, &in) {
		return
	}
	out, err := m.updateNote(c.Request.Context(), module.CurrentUser(c), id, &in, unlockHeader(c), m.nowUTC())
	if err != nil {
		module.Fail(c, err)
		return
	}
	c.JSON(200, out)
}

func (m *Module) remove(c *gin.Context) {
	id, ok := noteID(c)
	if !ok {
		return
	}
	version, ok := versionQuery(c)
	if !ok {
		return
	}
	if err := m.deleteNote(c.Request.Context(), module.CurrentUser(c), id, version, unlockHeader(c), m.nowUTC()); err != nil {
		module.Fail(c, err)
		return
	}
	c.Status(204)
}

func (m *Module) unlock(c *gin.Context) {
	id, ok := noteID(c)
	if !ok {
		return
	}
	var in unlockInput
	if !bind(c, &in) {
		return
	}
	view, err := m.unlockNote(c.Request.Context(), module.CurrentUser(c), id, in.Password, m.nowUTC())
	if err != nil {
		module.Fail(c, err)
		return
	}
	c.JSON(200, gin.H{"unlock": view})
}

func (m *Module) handleRevokeUnlock(c *gin.Context) {
	id, ok := noteID(c)
	if !ok {
		return
	}
	if err := m.revokeUnlockTokens(c.Request.Context(), module.CurrentUser(c), id, m.nowUTC()); err != nil {
		module.Fail(c, err)
		return
	}
	c.Status(204)
}

func (m *Module) handleSetLock(c *gin.Context) {
	id, ok := noteID(c)
	if !ok {
		return
	}
	var in lockInput
	if !bind(c, &in) {
		return
	}
	version, token, err := m.applyLock(c.Request.Context(), module.CurrentUser(c), id, &in, unlockHeader(c), m.nowUTC())
	if err != nil {
		module.Fail(c, err)
		return
	}
	c.JSON(200, gin.H{"version": version, "locked": true, "unlock": token})
}

func (m *Module) handleRemoveLock(c *gin.Context) {
	id, ok := noteID(c)
	if !ok {
		return
	}
	version, ok := versionQuery(c)
	if !ok {
		return
	}
	newVersion, err := m.clearLock(c.Request.Context(), module.CurrentUser(c), id, version, unlockHeader(c), m.nowUTC())
	if err != nil {
		module.Fail(c, err)
		return
	}
	c.JSON(200, gin.H{"version": newVersion, "locked": false})
}

func (m *Module) handleResetLock(c *gin.Context) {
	id, ok := noteID(c)
	if !ok {
		return
	}
	var in resetLockInput
	if !bind(c, &in) {
		return
	}
	newVersion, err := m.resetNoteLock(c.Request.Context(), module.CurrentUser(c), id, &in, m.nowUTC())
	if err != nil {
		module.Fail(c, err)
		return
	}
	c.JSON(200, gin.H{"version": newVersion, "locked": false})
}

func (m *Module) handlePutShare(c *gin.Context) {
	id, ok := noteID(c)
	if !ok {
		return
	}
	var in sharePutInput
	if !bind(c, &in) {
		return
	}
	out, err := m.saveShare(c.Request.Context(), module.CurrentUser(c), id, &in, unlockHeader(c), m.nowUTC())
	if err != nil {
		module.Fail(c, err)
		return
	}
	c.JSON(200, out)
}

func (m *Module) handleRemoveShare(c *gin.Context) {
	id, ok := noteID(c)
	if !ok {
		return
	}
	if err := m.clearShare(c.Request.Context(), module.CurrentUser(c), id, m.nowUTC()); err != nil {
		module.Fail(c, err)
		return
	}
	c.Status(204)
}

func (m *Module) handleOpenShare(c *gin.Context) {
	if m.vault == nil {
		module.Fail(c, service.Problem(503, "云便签暂不可用，请联系管理员检查密钥和配置"))
		return
	}
	var in shareOpenInput
	if !bind(c, &in) {
		return
	}
	out, err := m.redeemShare(c.Request.Context(), module.CurrentUser(c), &in, m.nowUTC())
	if err != nil {
		module.Fail(c, err)
		return
	}
	c.JSON(200, out)
}
