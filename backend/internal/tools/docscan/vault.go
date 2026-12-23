package docscan

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"gorm.io/gorm"

	"nicetools/backend/internal/config"
)

type vault struct {
	cipher cipher.AEAD
	keyID  string
}

func openVault(db *gorm.DB, cfg config.Config) (*vault, error) {
	// 启动只检查密钥指纹。已有素材时严禁生成替代密钥或混用密钥。
	var ids []string
	if err := db.Model(&asset{}).Distinct().Limit(2).Pluck("key_id", &ids).Error; err != nil {
		return nil, err
	}
	key, err := loadKey(cfg, len(ids) == 0)
	if err != nil {
		return nil, err
	}
	digest := sha256.Sum256(key)
	id := hex.EncodeToString(digest[:16])
	if len(ids) > 1 || (len(ids) == 1 && ids[0] != id) {
		return nil, errors.New("密钥与已有素材不匹配，请恢复原密钥")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCMWithRandomNonce(block)
	if err != nil {
		return nil, err
	}
	return &vault{cipher: aead, keyID: id}, nil
}

func loadKey(cfg config.Config, allowCreate bool) ([]byte, error) {
	if value := os.Getenv("DOC_SCAN_KEY"); value != "" {
		return parseKey(value)
	}
	path := os.Getenv("DOC_SCAN_KEY_FILE")
	if path == "" {
		if cfg.DBPath == "" || cfg.DBPath == ":memory:" {
			return nil, errors.New("请配置 DOC_SCAN_KEY 或 DOC_SCAN_KEY_FILE")
		}
		path = cfg.DBPath + ".doc-scan.key"
	}
	path, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	dir, err := filepath.EvalSymlinks(filepath.Dir(path))
	if err != nil {
		return nil, err
	}
	if cfg.StaticDir != "" {
		root, err := filepath.Abs(cfg.StaticDir)
		if err != nil {
			return nil, err
		}
		root, err = filepath.EvalSymlinks(root)
		if err != nil {
			return nil, err
		}
		rel, err := filepath.Rel(root, dir)
		if err != nil || filepath.IsLocal(rel) {
			return nil, errors.New("密钥文件不能位于网站静态目录")
		}
	}
	parent, err := os.Stat(dir)
	if err != nil || parent.Mode().Perm()&0022 != 0 {
		return nil, errors.New("密钥目录不可由组或其他用户写入")
	}
	path = filepath.Join(dir, filepath.Base(path))
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) && allowCreate {
		return createKey(path)
	}
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 || info.Size() > 66 {
		return nil, errors.New("密钥须为仅限所有者读取的普通文件")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return parseKey(strings.TrimSpace(string(raw)))
}

func parseKey(value string) ([]byte, error) {
	key, err := hex.DecodeString(value)
	if err != nil || len(key) != 32 {
		return nil, errors.New("DOC_SCAN_KEY 或密钥文件须为 64 位十六进制数")
	}
	return key, nil
}

// 同目录 0600 临时文件写妥再发布；Link 不会覆盖并发生成的密钥。
func createKey(path string) ([]byte, error) {
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		return nil, err
	}
	file, err := os.CreateTemp(filepath.Dir(path), ".doc-scan-key-*")
	if err != nil {
		return nil, err
	}
	defer os.Remove(file.Name())
	if _, err = file.WriteString(hex.EncodeToString(key)); err == nil {
		err = file.Sync()
	}
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return nil, err
	}
	return key, os.Link(file.Name(), path)
}

// 绑定账号、记录、版本、类别及字段，防止密文被跨用户、跨版本或跨字段调换。
func (a *asset) aad(field string) []byte {
	return fmt.Appendf(nil, "doc-scan/v1/%d/%d/%d/%s/%d/%s", a.UserID, a.ID, a.Version, a.Kind, a.Size, field)
}

func (v *vault) decode(data, aad []byte, target any) error {
	plain, err := v.cipher.Open(nil, nil, data, aad)
	if err != nil {
		return err
	}
	return json.Unmarshal(plain, target)
}
