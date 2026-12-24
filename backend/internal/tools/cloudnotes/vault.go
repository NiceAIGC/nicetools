package cloudnotes

import (
	"fmt"

	"gorm.io/gorm"

	"nicetools/backend/internal/config"
	vaultpkg "nicetools/backend/internal/vault"
)

// vault 与 docscan 共用密钥文件生命周期实现，但使用独立密钥与 AAD 域。
type vault = vaultpkg.Vault

func vaultOptions(cfg config.Config) vaultpkg.Options {
	return vaultpkg.Options{
		Label: "CLOUD_NOTES", KeyEnv: "CLOUD_NOTES_KEY", FileEnv: "CLOUD_NOTES_KEY_FILE",
		FileSuffix: ".cloud-notes.key", StaticDir: cfg.StaticDir,
		KeyIDs: func(db *gorm.DB) ([]string, error) {
			var ids []string
			err := db.Model(&note{}).Distinct().Limit(2).Pluck("key_id", &ids).Error
			return ids, err
		},
	}
}

func openVault(db *gorm.DB, cfg config.Config) (*vault, error) {
	return vaultpkg.Open(db, cfg, vaultOptions(cfg))
}

// 绑定账号、记录、版本与字段，防止密文被跨用户、跨记录、跨版本或跨字段调换。
func (n *note) aad(field string) []byte {
	return fmt.Appendf(nil, "cloud-notes/v1/%d/%d/%d/%s", n.UserID, n.ID, n.ContentRev, field)
}

// 分享凭据跨便签编辑保持不变，AAD 绑定归属、记录与字段但不绑定内容版本。
func (n *note) shareAAD(field string) []byte {
	return fmt.Appendf(nil, "cloud-notes/share/v1/%d/%d/%s", n.UserID, n.ID, field)
}
