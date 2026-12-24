package docscan

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"nicetools/backend/internal/config"
	"nicetools/backend/internal/model"
	"nicetools/backend/internal/service"
	"nicetools/backend/internal/store"
)

func library(t *testing.T) (*Module, config.Config, *model.User) {
	t.Helper()
	for _, key := range []string{"KEY", "KEY_FILE", "USER_BYTES", "ASSET_BYTES", "MAX_SIGNATURES", "MAX_STAMPS", "MAX_IMAGES", "MAX_TEMPLATES"} {
		t.Setenv("DOC_SCAN_"+key, "")
	}
	cfg := config.Config{DBPath: filepath.Join(t.TempDir(), "data", "private.db")}
	s, err := store.Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	m := New()
	if err := m.Migrate(s.DB); err != nil {
		t.Fatal(err)
	}
	m.db = s.DB
	m.limits, err = loadLimits()
	if err != nil {
		t.Fatal(err)
	}
	m.vault, err = openVault(s.DB, cfg)
	if err != nil {
		t.Fatal(err)
	}
	user := &model.User{Username: "author", Role: "user"}
	if err := s.DB.Create(user).Error; err != nil {
		t.Fatal(err)
	}
	return m, cfg, user
}

func watermark() input {
	return input{
		Kind:     "template",
		metadata: metadata{Name: "sensitive-name", Tags: "sensitive-tag"},
		content:  content{Template: map[string]any{"text": "sensitive-content"}},
	}
}

func problem(t *testing.T, err error, status int) {
	t.Helper()
	var p *service.Error
	if !errors.As(err, &p) || p.Status != status {
		t.Fatalf("want HTTP %d, got %v", status, err)
	}
}

func TestEncryptedStorageAndKeyRecovery(t *testing.T) {
	m, cfg, user := library(t)
	in := watermark()
	saved, err := m.store(m.db, user, 0, &in)
	if err != nil {
		t.Fatal(err)
	}
	var a asset
	if err := owned(m.db, user.ID, saved.ID).Take(&a).Error; err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(a.Metadata, []byte("sensitive")) || bytes.Contains(a.Content, []byte("sensitive")) {
		t.Fatal("private metadata or body stored as plaintext")
	}
	path := cfg.DBPath + ".doc-scan.key"
	info, err := os.Stat(path)
	if err != nil || info.Mode().Perm() != 0600 {
		t.Fatalf("unprotected key: %v %v", info, err)
	}
	reopened, err := openVault(m.db, cfg)
	if err != nil {
		t.Fatal(err)
	}
	var body content
	if err := reopened.Decode(a.Content, a.aad("content"), &body); err != nil || body.Template["text"] != in.Template["text"] {
		t.Fatalf("restart lost saved content: %v", err)
	}
	foreign := a
	foreign.UserID++
	stale := a
	stale.Version++
	other := a
	other.ID++
	for _, aad := range [][]byte{foreign.aad("content"), stale.aad("content"), other.aad("content"), a.aad("metadata")} {
		if err := reopened.Decode(a.Content, aad, &body); err == nil {
			t.Fatal("accepted substituted ciphertext")
		}
	}
	original, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if _, err := openVault(m.db, cfg); err == nil {
		t.Fatal("generated a replacement key despite existing encrypted data")
	}
	if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("unexpected replacement key: %v", err)
	}
	wrong := strings.Repeat("a", 64)
	if string(original) == wrong {
		wrong = strings.Repeat("b", 64)
	}
	t.Setenv("DOC_SCAN_KEY", wrong)
	if _, err := openVault(m.db, cfg); err == nil {
		t.Fatal("accepted wrong key")
	}
	t.Setenv("DOC_SCAN_KEY", string(original))
	if _, err := openVault(m.db, cfg); err != nil {
		t.Fatalf("explicit recovery key failed: %v", err)
	}
	if err := m.db.Delete(user).Error; err != nil {
		t.Fatal(err)
	}
	var count int64
	if err := m.db.Model(&asset{}).Where("user_id = ?", user.ID).Count(&count).Error; err != nil || count != 0 {
		t.Fatalf("account deletion retained assets: %d %v", count, err)
	}
}

func TestUnsafeKeyFileRejected(t *testing.T) {
	root := t.TempDir()
	path := filepath.Join(root, "key")
	t.Setenv("DOC_SCAN_KEY", "")
	t.Setenv("DOC_SCAN_KEY_FILE", path)
	if _, err := loadKey(config.Config{StaticDir: root}, true); err == nil {
		t.Fatal("created key in public directory")
	}
	if err := os.WriteFile(path, []byte(strings.Repeat("a", 64)), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, 0644); err != nil {
		t.Fatal(err)
	}
	if _, err := loadKey(config.Config{}, true); err == nil {
		t.Fatal("accepted world-readable key file")
	}
	if err := os.Chmod(path, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(path, path+".link"); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DOC_SCAN_KEY_FILE", path+".link")
	if _, err := loadKey(config.Config{}, true); err == nil {
		t.Fatal("accepted symlink key file")
	}
}

func TestConcurrentQuotaAndVersionChecks(t *testing.T) {
	m, _, user := library(t)
	t.Setenv("DOC_SCAN_MAX_TEMPLATES", "1")
	var err error
	m.limits, err = loadLimits()
	if err != nil {
		t.Fatal(err)
	}
	// 同一账号的并发创建只能成功一次；基于同一版本的并发修改也只能成功一次。
	compete := func(id, version uint64, rejected int) detail {
		t.Helper()
		type result struct {
			item detail
			err  error
		}
		const workers = 6
		start := make(chan struct{})
		results := make(chan result, workers)
		for range workers {
			go func() {
				in := watermark()
				in.Version = version
				<-start
				item, err := m.store(m.db, user, id, &in)
				results <- result{item, err}
			}()
		}
		close(start)
		var winner detail
		successes := 0
		for range workers {
			r := <-results
			if r.err != nil {
				problem(t, r.err, rejected)
			} else {
				winner = r.item
				successes++
			}
		}
		if successes != 1 || winner.Version != version+1 {
			t.Fatalf("bad concurrency result: %d successes, version %d", successes, winner.Version)
		}
		return winner
	}
	first := compete(0, 0, 413)
	m.limits.userBytes = first.Size
	updated := compete(first.ID, first.Version, 409)
	in := watermark()
	in.Version = updated.Version
	in.Name += "x"
	_, err = m.store(m.db, user, first.ID, &in)
	problem(t, err, 413)
	other := &model.User{Username: "second", Role: "user"}
	if err := m.db.Create(other).Error; err != nil {
		t.Fatal(err)
	}
	in = watermark()
	if _, err := m.store(m.db, other, 0, &in); err != nil {
		t.Fatalf("quota was shared by accounts: %v", err)
	}
	if err := erase(m.db, user, updated.ID, updated.Version); err != nil {
		t.Fatalf("failed write changed version: %v", err)
	}
	m.limits.assetBytes = first.Size - 1
	_, err = m.store(m.db, user, 0, &in)
	problem(t, err, 413)
	m.limits.assetBytes = first.Size
	if _, err := m.store(m.db, user, 0, &in); err != nil {
		t.Fatalf("delete did not free quota: %v", err)
	}
}

func TestAuditFailureRollsBackAllMutations(t *testing.T) {
	m, _, user := library(t)
	in := watermark()
	first, err := m.store(m.db, user, 0, &in)
	if err != nil {
		t.Fatal(err)
	}
	if err := m.db.Exec("DROP TABLE audits").Error; err != nil {
		t.Fatal(err)
	}
	if _, err := m.store(m.db, user, 0, &in); err == nil {
		t.Fatal("unaudited create succeeded")
	}
	in.Version = first.Version
	in.Name = "changed"
	if _, err := m.store(m.db, user, first.ID, &in); err == nil {
		t.Fatal("unaudited update succeeded")
	}
	if err := erase(m.db, user, first.ID, first.Version); err == nil {
		t.Fatal("unaudited delete succeeded")
	}
	var rows []asset
	if err := m.db.Where("user_id = ?", user.ID).Find(&rows).Error; err != nil || len(rows) != 1 || rows[0].ID != first.ID || rows[0].Version != first.Version {
		t.Fatalf("audit failure left private changes: %v", err)
	}
}
