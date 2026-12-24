// Package vault 提供工具模块共用的静态加密密钥生命周期与 AES-256-GCM 封装。
// 密钥缺失、权限不安全或与已有数据不匹配时拒绝启动模块，绝不自动生成替代密钥。
package vault

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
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

// Options 描述一个工具模块的密钥来源；KeyEnv/FileEnv 均为环境变量名。
type Options struct {
	Label      string // 例如 DOC_SCAN / CLOUD_NOTES，用于错误提示
	KeyEnv     string
	FileEnv    string
	FileSuffix string // 例如 .doc-scan.key，拼在 DB_PATH 之后
	StaticDir  string
	KeyIDs     func(db *gorm.DB) ([]string, error)
}

type Vault struct {
	aead  cipher.AEAD
	key   []byte
	keyID string
}

// Open 校验密钥指纹与已有记录是否一致，并返回可复用的 AEAD 封装。
func Open(db *gorm.DB, cfg config.Config, opt Options) (*Vault, error) {
	var ids []string
	if opt.KeyIDs != nil {
		var err error
		ids, err = opt.KeyIDs(db)
		if err != nil {
			return nil, err
		}
	}
	key, err := LoadKey(cfg, opt, len(ids) == 0)
	if err != nil {
		return nil, err
	}
	digest := sha256.Sum256(key)
	id := hex.EncodeToString(digest[:16])
	if len(ids) > 1 || (len(ids) == 1 && ids[0] != id) {
		return nil, fmt.Errorf("密钥与已有数据不匹配，请恢复原密钥（%s）", opt.Label)
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCMWithRandomNonce(block)
	if err != nil {
		return nil, err
	}
	return &Vault{aead: aead, key: key, keyID: id}, nil
}

// LoadKey 按环境变量优先、密钥文件兜底的顺序读取 32 字节密钥。
// allowCreate 仅在尚无任何密文记录时为真，用于首次生成 0600 密钥文件。
func LoadKey(cfg config.Config, opt Options, allowCreate bool) ([]byte, error) {
	if value := os.Getenv(opt.KeyEnv); value != "" {
		return parseKey(value, opt.KeyEnv)
	}
	path := os.Getenv(opt.FileEnv)
	if path == "" {
		if cfg.DBPath == "" || cfg.DBPath == ":memory:" {
			return nil, fmt.Errorf("请配置 %s 或 %s", opt.KeyEnv, opt.FileEnv)
		}
		path = cfg.DBPath + opt.FileSuffix
	}
	path, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	dir, err := filepath.EvalSymlinks(filepath.Dir(path))
	if err != nil {
		return nil, err
	}
	staticDir := cfg.StaticDir
	if opt.StaticDir != "" {
		staticDir = opt.StaticDir
	}
	if staticDir != "" {
		root, err := filepath.Abs(staticDir)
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
	return parseKey(strings.TrimSpace(string(raw)), opt.KeyEnv)
}

func parseKey(value, keyEnv string) ([]byte, error) {
	key, err := hex.DecodeString(value)
	if err != nil || len(key) != 32 {
		return nil, fmt.Errorf("%s 或密钥文件须为 64 位十六进制数", keyEnv)
	}
	return key, nil
}

// createKey 先在同目录以 0600 写妥临时文件，再用 Link 发布，不会覆盖并发创建的密钥。
func createKey(path string) ([]byte, error) {
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		return nil, err
	}
	file, err := os.CreateTemp(filepath.Dir(path), ".vault-key-*")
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

func (v *Vault) KeyID() string { return v.keyID }

// Seal 加密明文并返回随机 nonce 前缀密文。
func (v *Vault) Seal(plain, aad []byte) []byte {
	return v.aead.Seal(nil, nil, plain, aad)
}

func (v *Vault) Open(ciphertext, aad []byte) ([]byte, error) {
	return v.aead.Open(nil, nil, ciphertext, aad)
}

// Decode 解密 JSON 密文；AAD 由调用方按模块/记录/字段构造。
func (v *Vault) Decode(data, aad []byte, target any) error {
	plain, err := v.aead.Open(nil, nil, data, aad)
	if err != nil {
		return err
	}
	return json.Unmarshal(plain, target)
}

// Sign 为无状态令牌生成 HMAC-SHA256；与内容加密密钥做域分离。
func (v *Vault) Sign(data []byte) []byte {
	mac := hmac.New(sha256.New, v.key)
	mac.Write([]byte("nicetools/vault/mac/v1\x00"))
	mac.Write(data)
	return mac.Sum(nil)
}

func (v *Vault) Verify(data, sig []byte) bool {
	if len(sig) != sha256.Size {
		return false
	}
	return subtle.ConstantTimeCompare(v.Sign(data), sig) == 1
}
