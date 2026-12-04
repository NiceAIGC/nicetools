package llmadmit

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"nicetools/backend/internal/module"
	"nicetools/backend/internal/service"
)

type personalOfficialKey struct {
	UserID    uint   `gorm:"primaryKey;autoIncrement:false"`
	Encrypted []byte `gorm:"not null"`
	Provider  string
	BaseURL   string
	Model     string
}

func newOfficialKeyCipher(config string) cipher.AEAD {
	key, err := base64.StdEncoding.DecodeString(config)
	if err != nil || len(key) != 32 {
		return nil
	}
	block, _ := aes.NewCipher(key)
	aead, _ := cipher.NewGCM(block)
	return aead
}

func (m *Module) effectiveOfficialKey(c *gin.Context) (string, error) {
	user := module.CurrentUser(c)
	if user == nil {
		return m.officialKey, nil
	}
	var row personalOfficialKey
	err := m.db.First(&row, user.ID).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return m.officialKey, nil
	}
	if err != nil {
		return "", err
	}
	if row.BaseURL != "" && row.BaseURL != kimiOfficialBase {
		return m.officialKey, nil
	}
	return m.decryptOfficialKey(row)
}

func (m *Module) decryptOfficialKey(row personalOfficialKey) (string, error) {
	aead := m.officialKeyCipher
	if aead == nil || len(row.Encrypted) < aead.NonceSize() {
		return "", errors.New("personal official key encryption unavailable")
	}
	nonce, ciphertext := row.Encrypted[:aead.NonceSize()], row.Encrypted[aead.NonceSize():]
	key, err := aead.Open(nil, nonce, ciphertext, []byte(fmt.Sprint(row.UserID)))
	return string(key), err
}

func (m *Module) officialKeyStatus(c *gin.Context) {
	user := module.CurrentUser(c)
	var profile personalOfficialKey
	if user != nil {
		if err := m.db.Select("user_id", "provider", "base_url", "model").First(&profile, user.ID).Error; err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
			module.Fail(c, service.DBError(err))
			return
		}
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, gin.H{"personal": profile.UserID != 0, "shared": m.officialKey != "", "can_save": user != nil && m.officialKeyCipher != nil,
		"provider": profile.Provider, "base_url": profile.BaseURL, "model": profile.Model})
}

func (m *Module) putOfficialKey(c *gin.Context) {
	user := module.CurrentUser(c)
	if user == nil {
		module.Fail(c, service.Problem(403, "请登录后配置个人 Key"))
		return
	}
	aead := m.officialKeyCipher
	if aead == nil {
		module.Fail(c, service.Problem(503, "服务端尚未启用个人 Key 加密存储"))
		return
	}
	var input officialProfileInput
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 4096)
	if err := c.ShouldBindJSON(&input); err != nil {
		module.Fail(c, service.Problem(400, "请输入有效的官方 Key"))
		return
	}
	key := strings.TrimSpace(input.Key)
	if input.Provider != "" || input.BaseURL != "" || input.Model != "" {
		if err := input.validate(); err != nil {
			module.Fail(c, service.Problem(400, err.Error()))
			return
		}
	}
	if key == "" || len(key) > 256 || strings.ContainsAny(key, " \t\r\n") {
		module.Fail(c, service.Problem(400, "请输入有效的官方 Key"))
		return
	}
	nonce := make([]byte, aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		module.Fail(c, service.Problem(500, "暂时无法保存 Key"))
		return
	}
	row := personalOfficialKey{UserID: user.ID, Encrypted: aead.Seal(nonce, nonce, []byte(key), []byte(fmt.Sprint(user.ID))), Provider: input.Provider, BaseURL: input.BaseURL, Model: input.Model}
	if err := m.db.Clauses(clause.OnConflict{UpdateAll: true}).Create(&row).Error; err != nil {
		module.Fail(c, service.DBError(err))
		return
	}
	m.officialKeyStatus(c)
}

func (m *Module) deleteOfficialKey(c *gin.Context) {
	user := module.CurrentUser(c)
	if user == nil {
		module.Fail(c, service.Problem(403, "请登录后删除个人 Key"))
		return
	}
	if err := m.db.Delete(&personalOfficialKey{}, user.ID).Error; err != nil {
		module.Fail(c, service.DBError(err))
		return
	}
	m.officialKeyStatus(c)
}
