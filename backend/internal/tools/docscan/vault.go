package docscan

import (
	"fmt"

	"gorm.io/gorm"

	"nicetools/backend/internal/config"
	vaultpkg "nicetools/backend/internal/vault"
)

type vault = vaultpkg.Vault

func vaultOptions(cfg config.Config) vaultpkg.Options {
	return vaultpkg.Options{
		Label: "DOC_SCAN", KeyEnv: "DOC_SCAN_KEY", FileEnv: "DOC_SCAN_KEY_FILE",
		FileSuffix: ".doc-scan.key", StaticDir: cfg.StaticDir,
		KeyIDs: func(db *gorm.DB) ([]string, error) {
			var ids []string
			err := db.Model(&asset{}).Distinct().Limit(2).Pluck("key_id", &ids).Error
			return ids, err
		},
	}
}

func openVault(db *gorm.DB, cfg config.Config) (*vault, error) {
	return vaultpkg.Open(db, cfg, vaultOptions(cfg))
}

func loadKey(cfg config.Config, allowCreate bool) ([]byte, error) {
	return vaultpkg.LoadKey(cfg, vaultOptions(cfg), allowCreate)
}

// 绑定账号、记录、版本、类别及字段，防止密文被跨用户、跨版本或跨字段调换。
func (a *asset) aad(field string) []byte {
	return fmt.Appendf(nil, "doc-scan/v1/%d/%d/%d/%s/%d/%s", a.UserID, a.ID, a.Version, a.Kind, a.Size, field)
}
