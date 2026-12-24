package cloudnotes

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"

	"nicetools/backend/internal/config"
	"nicetools/backend/internal/model"
	"nicetools/backend/internal/service"
	"nicetools/backend/internal/store"
)

type testEnv struct {
	m     *Module
	cfg   config.Config
	user  *model.User
	other *model.User
	admin *model.User
	now   time.Time
}

func newEnv(t *testing.T) *testEnv {
	t.Helper()
	for _, key := range []string{"CLOUD_NOTES_KEY", "CLOUD_NOTES_KEY_FILE"} {
		t.Setenv(key, "")
	}
	root := t.TempDir()
	cfg := config.Config{DBPath: filepath.Join(root, "data", "cloud.db")}
	s, err := store.Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	env := &testEnv{cfg: cfg, now: time.Date(2026, 12, 24, 8, 0, 0, 0, time.UTC)}
	env.m = New()
	if err := env.m.Migrate(s.DB); err != nil {
		t.Fatal(err)
	}
	env.m.db = s.DB
	env.m.clock = func() time.Time { return env.now }
	v, err := openVault(s.DB, cfg)
	if err != nil {
		t.Fatal(err)
	}
	env.m.vault = v
	hash, err := bcrypt.GenerateFromPassword([]byte("AccountPass123!"), bcrypt.MinCost)
	if err != nil {
		t.Fatal(err)
	}
	for _, u := range []*model.User{
		{Username: "alice", DisplayName: "Alice", Role: "user", PasswordHash: string(hash)},
		{Username: "bob", DisplayName: "Bob", Role: "user", PasswordHash: string(hash)},
		{Username: "root", DisplayName: "Root", Role: "admin", PasswordHash: string(hash)},
	} {
		if err := s.DB.Create(u).Error; err != nil {
			t.Fatal(err)
		}
		switch u.Username {
		case "alice":
			env.user = u
		case "bob":
			env.other = u
		default:
			env.admin = u
		}
	}
	return env
}

func wantProblem(t *testing.T, err error, status int) *service.Error {
	t.Helper()
	var p *service.Error
	if !errors.As(err, &p) || p.Status != status {
		t.Fatalf("want HTTP %d, got %v", status, err)
	}
	return p
}

func create(t *testing.T, env *testEnv, user *model.User, title, content string, password *string) detail {
	t.Helper()
	out, err := env.m.createNote(context.Background(), user, &createInput{Title: title, Content: content, Password: password})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func unlock(t *testing.T, env *testEnv, user *model.User, id uint64, password string) unlockView {
	t.Helper()
	view, err := env.m.unlockNote(context.Background(), user, id, password, env.now)
	if err != nil {
		t.Fatal(err)
	}
	return view
}

func TestEncryptedStorageLockAndRecovery(t *testing.T) {
	env := newEnv(t)
	const secret = "sk-very-secret-content-内容"
	out := create(t, env, env.user, "敏感标题", secret, ptr("NotePass123!"))
	if out.Unlock == nil || !out.Locked || out.Content != secret {
		t.Fatalf("create with password: %+v", out)
	}
	var stored note
	if err := env.m.db.First(&stored, out.ID).Error; err != nil {
		t.Fatal(err)
	}
	for _, blob := range [][]byte{stored.Title, stored.Preview, stored.Content} {
		if bytes.Contains(blob, []byte("敏感")) || bytes.Contains(blob, []byte("secret")) {
			t.Fatal("plaintext stored in encrypted column")
		}
	}
	if stored.Password == "NotePass123!" || !strings.HasPrefix(stored.Password, "$argon2id$") {
		t.Fatalf("password not hashed: %q", stored.Password)
	}
	info, err := os.Stat(env.cfg.DBPath + ".cloud-notes.key")
	if err != nil || info.Mode().Perm() != 0600 {
		t.Fatalf("key file not 0600: %v %v", info, err)
	}

	// 列表不暴露锁定便签的标题、摘要与正文。
	items, _, _, _, err := env.m.listNotes(context.Background(), env.user, env.now)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 1 || items[0].Title != nil || items[0].Preview != nil || !items[0].Locked {
		t.Fatalf("locked list leak: %+v", items)
	}
	if _, err := env.m.getNote(context.Background(), env.user, out.ID, "", env.now); err != nil {
		wantProblem(t, err, 423)
	}
	if _, err := env.m.getNote(context.Background(), env.user, out.ID, "bad-token", env.now); err != nil {
		wantProblem(t, err, 423)
	}
	got, err := env.m.getNote(context.Background(), env.user, out.ID, out.Unlock.Token, env.now)
	if err != nil || got.Content != secret || *got.Title != "敏感标题" {
		t.Fatalf("get with token: %+v %v", got, err)
	}

	// 解锁令牌过期后失效。
	env.now = env.now.Add(16 * time.Minute)
	if _, err := env.m.getNote(context.Background(), env.user, out.ID, out.Unlock.Token, env.now); err != nil {
		wantProblem(t, err, 423)
	}

	// 错误密码限流；窗口过后可继续。
	for i := 0; i < maxAttempts; i++ {
		_, err := env.m.unlockNote(context.Background(), env.user, out.ID, "wrong-password", env.now)
		wantProblem(t, err, 403)
	}
	_, err = env.m.unlockNote(context.Background(), env.user, out.ID, "NotePass123!", env.now)
	wantProblem(t, err, 429)
	env.now = env.now.Add(attemptWindow + time.Second)
	u2 := unlock(t, env, env.user, out.ID, "NotePass123!")

	// 更新后旧密文不可跨版本使用；更新不延长过期时间，且需 token。
	oldStored := stored
	env.m.setConfig(func() Config { c := env.m.config(); c.MaxTTLDays = 30; return c }())
	pinned := true
	updated, err := env.m.updateNote(context.Background(), env.user, out.ID, &patchInput{
		Version: &oldStored.Version, Content: ptr("新的正文内容"), Pinned: &pinned,
	}, u2.Token, env.now)
	if err != nil || updated.Version != oldStored.Version+1 || updated.Content != "新的正文内容" || !updated.Pinned || *updated.Title != "敏感标题" {
		t.Fatalf("update: %+v %v", updated, err)
	}
	var newStored note
	if err := env.m.db.First(&newStored, out.ID).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := env.m.vault.Open(newStored.Content, oldStored.aad("content")); err == nil {
		t.Fatal("accepted ciphertext under old version AAD")
	}
	if _, err := env.m.vault.Open(newStored.Title, newStored.aad("content")); err == nil {
		t.Fatal("accepted ciphertext under another field AAD")
	}
	// 旧版本 token 仍有效（版本变化不撤销解锁），但修改密码立即使其失效。
	if _, err := env.m.getNote(context.Background(), env.user, out.ID, u2.Token, env.now); err != nil {
		t.Fatal(err)
	}
	lockOut, token, err := env.m.applyLock(context.Background(), env.user, out.ID, &lockInput{Version: updated.Version, Password: "NewPass456!"}, u2.Token, env.now)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := env.m.getNote(context.Background(), env.user, out.ID, u2.Token, env.now); err != nil {
		wantProblem(t, err, 423)
	}
	if _, err := env.m.getNote(context.Background(), env.user, out.ID, token.Token, env.now); err != nil {
		t.Fatal(err)
	}
	// 立即重新锁定撤销全部 token。
	env.now = env.now.Add(time.Second)
	if err := env.m.revokeUnlockTokens(context.Background(), env.user, out.ID, env.now); err != nil {
		t.Fatal(err)
	}
	if _, err := env.m.getNote(context.Background(), env.user, out.ID, token.Token, env.now); err != nil {
		wantProblem(t, err, 423)
	}

	// 账号密码重设便签锁：错误账号密码拒绝，正确后移除锁定且内容保留。
	_, err = env.m.resetNoteLock(context.Background(), env.user, out.ID, &resetLockInput{Version: lockOut, AccountPassword: "bad-account-pass"}, env.now)
	wantProblem(t, err, 403)
	newVersion, err := env.m.resetNoteLock(context.Background(), env.user, out.ID, &resetLockInput{Version: lockOut, AccountPassword: "AccountPass123!"}, env.now)
	if err != nil || newVersion != lockOut+1 {
		t.Fatalf("reset lock: %d %v", newVersion, err)
	}
	after, err := env.m.getNote(context.Background(), env.user, out.ID, "", env.now)
	if err != nil || after.Locked || after.Content != "新的正文内容" {
		t.Fatalf("after reset: %+v %v", after, err)
	}

	// 密钥文件删除后，有数据时不得自动生成替代密钥。
	keyPath := env.cfg.DBPath + ".cloud-notes.key"
	if err := os.Remove(keyPath); err != nil {
		t.Fatal(err)
	}
	if _, err := openVault(env.m.db, env.cfg); err == nil {
		t.Fatal("generated replacement key with existing notes")
	}
	if _, err := os.Stat(keyPath); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("unexpected replacement key: %v", err)
	}
}

func TestOwnershipQuotaAndConflict(t *testing.T) {
	env := newEnv(t)
	first := create(t, env, env.user, "a", "content-a", nil)
	if _, err := env.m.getNote(context.Background(), env.other, first.ID, "", env.now); err != nil {
		wantProblem(t, err, 404)
	}
	if err := env.m.deleteNote(context.Background(), env.other, first.ID, first.Version, "", env.now); err != nil {
		wantProblem(t, err, 404)
	}
	items, _, _, _, err := env.m.listNotes(context.Background(), env.other, env.now)
	if err != nil || len(items) != 0 {
		t.Fatalf("other user's list: %+v %v", items, err)
	}

	cfg := env.m.config()
	cfg.MaxNotes = 1
	env.m.setConfig(cfg)
	_, err = env.m.createNote(context.Background(), env.user, &createInput{Content: "second"})
	wantProblem(t, err, 413)

	// 同一版本的并发更新只允许一个成功。
	cfg.MaxNotes = 10
	env.m.setConfig(cfg)
	pinned := true
	u1, err := env.m.updateNote(context.Background(), env.user, first.ID, &patchInput{Version: &first.Version, Pinned: &pinned}, "", env.now)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := env.m.updateNote(context.Background(), env.user, first.ID, &patchInput{Version: &first.Version, Pinned: &pinned}, "", env.now); err != nil {
		wantProblem(t, err, 409)
	}
	if err := env.m.deleteNote(context.Background(), env.user, first.ID, first.Version, "", env.now); err != nil {
		wantProblem(t, err, 409)
	}
	if err := env.m.deleteNote(context.Background(), env.user, first.ID, u1.Version, "", env.now); err != nil {
		t.Fatal(err)
	}
	create(t, env, env.user, "", "after delete", nil)

	// 单条正文字节上限。
	cfg.NoteBytes = 1024
	cfg.UserBytes = 1024
	env.m.setConfig(cfg)
	_, err = env.m.createNote(context.Background(), env.user, &createInput{Content: strings.Repeat("x", 1025)})
	wantProblem(t, err, 413)
	if _, err := env.m.createNote(context.Background(), env.user, &createInput{Content: strings.Repeat("x", 700)}); err != nil {
		t.Fatalf("first 700-byte note should fit: %v", err)
	}
	if _, err := env.m.createNote(context.Background(), env.user, &createInput{Content: strings.Repeat("x", 700)}); err == nil {
		t.Fatal("user byte quota not enforced")
	}
	if _, err := env.m.createNote(context.Background(), env.user, &createInput{Content: "   "}); err != nil {
		t.Fatal("whitespace content should be accepted")
	}
}

func TestExpiryPurgeAndValidation(t *testing.T) {
	env := newEnv(t)
	cfg := env.m.config()
	cfg.MaxNotes = 1
	cfg.MaxTTLDays = 7
	env.m.setConfig(cfg)

	expires := env.now.Add(time.Hour)
	out, err := env.m.createNote(context.Background(), env.user, &createInput{Content: "临期内容", ExpiresAt: &expires})
	if err != nil {
		t.Fatal(err)
	}
	// 过去的过期时间与超过上限的过期时间拒绝。
	past := env.now.Add(-time.Second)
	_, err = env.m.createNote(context.Background(), env.user, &createInput{Content: "x", ExpiresAt: &past})
	wantProblem(t, err, 400)
	far := env.now.Add(8 * 24 * time.Hour)
	_, err = env.m.createNote(context.Background(), env.user, &createInput{Content: "x", ExpiresAt: &far})
	wantProblem(t, err, 400)

	// 更新不自动延长过期时间。
	u1, err := env.m.updateNote(context.Background(), env.user, out.ID, &patchInput{Version: &out.Version, Content: ptr("改过")}, "", env.now)
	if err != nil || u1.ExpiresAt == nil || !u1.ExpiresAt.Equal(expires) {
		t.Fatalf("update changed expiry: %+v %v", u1, err)
	}

	env.now = env.now.Add(time.Hour + time.Second)
	if _, err := env.m.getNote(context.Background(), env.user, out.ID, "", env.now); err != nil {
		wantProblem(t, err, 404)
	}
	items, _, used, _, err := env.m.listNotes(context.Background(), env.user, env.now)
	if err != nil || len(items) != 0 || used != 0 {
		t.Fatalf("expired list: %+v %d %v", items, used, err)
	}
	// 过期记录不占配额，先于清理任务被替换。
	if _, err := env.m.createNote(context.Background(), env.user, &createInput{Content: "新的内容"}); err != nil {
		t.Fatalf("expired note still counted in quota: %v", err)
	}
	var before int64
	if err := env.m.db.Model(&note{}).Count(&before).Error; err != nil || before != 2 {
		t.Fatalf("expected expired row pending purge, got %d %v", before, err)
	}
	if deleted, err := env.m.purge(env.now); err != nil || deleted != 1 {
		t.Fatalf("purge deleted %d, err=%v", deleted, err)
	}
	var after int64
	if err := env.m.db.Model(&note{}).Count(&after).Error; err != nil || after != 1 {
		t.Fatalf("purge left %d rows: %v", after, err)
	}

	// 严格 JSON 拒绝未知字段与第二个值。
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	c.Request = httptest.NewRequest("POST", "/", strings.NewReader(`{"content":"x","unknown":1}`))
	if bind(c, &createInput{}) {
		t.Fatal("accepted unknown field")
	}
	c2, _ := gin.CreateTestContext(httptest.NewRecorder())
	c2.Request = httptest.NewRequest("POST", "/", strings.NewReader(`{"content":"x"}{"content":"y"}`))
	if bind(c2, &createInput{}) {
		t.Fatal("accepted trailing json")
	}
	// PATCH 的 expires_at 区分缺省与 null。
	c3, _ := gin.CreateTestContext(httptest.NewRecorder())
	c3.Request = httptest.NewRequest("PATCH", "/", strings.NewReader(`{"version":1,"expires_at":null}`))
	var patch patchInput
	if !bind(c3, &patch) || !patch.ExpiresAt.Set || patch.ExpiresAt.Value != nil {
		t.Fatalf("expires_at null not distinguished: %+v", patch)
	}
}

func TestShareFlow(t *testing.T) {
	env := newEnv(t)
	noteOut := create(t, env, env.user, "分享标题", "分享正文", nil)

	// 显式密码仍须满足最小长度；留空则生成 6 位数字+小写字母随机密码。
	_, err := env.m.saveShare(context.Background(), env.user, noteOut.ID, &sharePutInput{Password: "123"}, "", env.now)
	wantProblem(t, err, 400)
	maxReads := 2
	put, err := env.m.saveShare(context.Background(), env.user, noteOut.ID, &sharePutInput{MaxReads: &maxReads}, "", env.now)
	if err != nil || put.Token == "" || put.Share.Token != put.Token || !put.Share.Active || put.Share.ReadCount != 0 {
		t.Fatalf("create share: %+v %v", put, err)
	}
	generated := put.Share.Password
	if len(generated) != 6 || !regexp.MustCompile(`^[0-9a-z]{6}$`).MatchString(generated) {
		t.Fatalf("generated share password = %q", generated)
	}

	// 数据库只保存哈希和密文，不保存链接/密码明文。
	var stored note
	if err := env.m.db.First(&stored, noteOut.ID).Error; err != nil {
		t.Fatal(err)
	}
	if stored.ShareTokenHash == "" || stored.ShareTokenHash == put.Token ||
		bytes.Contains([]byte(stored.ShareTokenHash), []byte(put.Token)) {
		t.Fatal("share token stored in plaintext")
	}
	if len(stored.ShareTokenCipher) == 0 || len(stored.SharePasswordCipher) == 0 ||
		bytes.Contains(stored.ShareTokenCipher, []byte(put.Token)) ||
		bytes.Contains(stored.SharePasswordCipher, []byte(generated)) {
		t.Fatal("share credentials must be encrypted at rest")
	}

	// 本人解锁后可在详情和列表中反复取回同一链接和密码。
	detail, err := env.m.getNote(context.Background(), env.user, noteOut.ID, "", env.now)
	if err != nil || detail.Share == nil || detail.Share.Token != put.Token || detail.Share.Password != generated {
		t.Fatalf("owner detail share: %+v %v", detail.Share, err)
	}
	items, _, _, _, err := env.m.listNotes(context.Background(), env.user, env.now)
	if err != nil || len(items) != 1 || items[0].Share == nil || items[0].Share.Token != put.Token || items[0].Share.Password != generated {
		t.Fatalf("owner list share: %+v %v", items, err)
	}

	// 错误密码 → 403；游客持正确密码可提取。
	_, err = env.m.redeemShare(context.Background(), nil, &shareOpenInput{Token: put.Token, Password: "wrong-pass"}, env.now)
	wantProblem(t, err, 403)
	open1, err := env.m.redeemShare(context.Background(), nil, &shareOpenInput{Token: put.Token, Password: generated}, env.now)
	if err != nil || open1.Content != "分享正文" || open1.Title != "分享标题" || open1.CreatedAt.IsZero() || open1.ReadCount != 1 || open1.ReadsLeft != 1 {
		t.Fatalf("open share 1: %+v %v", open1, err)
	}
	open2, err := env.m.redeemShare(context.Background(), env.other, &shareOpenInput{Token: put.Token, Password: generated}, env.now)
	if err != nil || open2.ReadCount != 2 || open2.ReadsLeft != 0 {
		t.Fatalf("open share 2: %+v %v", open2, err)
	}
	_, err = env.m.redeemShare(context.Background(), env.user, &shareOpenInput{Token: put.Token, Password: generated}, env.now)
	wantProblem(t, err, 404)
	detail, err = env.m.getNote(context.Background(), env.user, noteOut.ID, "", env.now)
	if err != nil || detail.Share == nil || !detail.Share.Exhausted || detail.Share.Active ||
		detail.Share.ReadCount != 2 || detail.Share.Token != "" || detail.Share.Password != "" {
		t.Fatalf("exhausted share view: %+v %v", detail.Share, err)
	}
	if err := env.m.db.First(&stored, noteOut.ID).Error; err != nil {
		t.Fatal(err)
	}
	if stored.ShareTokenHash != "" || len(stored.ShareTokenCipher) != 0 ||
		stored.SharePasswordHash == "" || len(stored.SharePasswordCipher) == 0 {
		t.Fatal("exhausted share should drop link credential and retain password")
	}

	// 重新生成链接但不传密码：沿用原提取密码，旧链接作废并重置计数。
	put2, err := env.m.saveShare(context.Background(), env.user, noteOut.ID, &sharePutInput{MaxReads: &maxReads}, "", env.now)
	if err != nil || put2.Token == put.Token || put2.Share.Password != generated || !put2.Share.Active {
		t.Fatalf("regenerate share: %+v %v", put2, err)
	}
	_, err = env.m.redeemShare(context.Background(), nil, &shareOpenInput{Token: put.Token, Password: generated}, env.now)
	wantProblem(t, err, 404)
	if _, err := env.m.redeemShare(context.Background(), nil, &shareOpenInput{Token: put2.Token, Password: generated}, env.now); err != nil {
		t.Fatal(err)
	}

	// 编辑便签内容后，分享链接与密码仍可解密显示，分享提取得到最新内容。
	updated, err := env.m.updateNote(context.Background(), env.user, noteOut.ID, &patchInput{Version: ptr(detail.Version), Content: ptr("更新后的正文")}, "", env.now)
	if err != nil || updated.Share == nil || updated.Share.Token != put2.Token || updated.Share.Password != generated {
		t.Fatalf("share credentials lost after edit: %+v %v", updated.Share, err)
	}
	detail = updated

	// 显式更换密码：旧链接作废，新密码生效。
	custom := "CustomPass1!"
	put3, err := env.m.saveShare(context.Background(), env.user, noteOut.ID, &sharePutInput{Password: custom}, "", env.now)
	if err != nil || put3.Share.Password != custom {
		t.Fatalf("change share password: %+v %v", put3, err)
	}
	_, err = env.m.redeemShare(context.Background(), nil, &shareOpenInput{Token: put2.Token, Password: generated}, env.now)
	wantProblem(t, err, 404)
	_, err = env.m.redeemShare(context.Background(), nil, &shareOpenInput{Token: put3.Token, Password: generated}, env.now)
	wantProblem(t, err, 403)
	if opened, err := env.m.redeemShare(context.Background(), nil, &shareOpenInput{Token: put3.Token, Password: custom}, env.now); err != nil || opened.Content != "更新后的正文" {
		t.Fatalf("open after password change: %+v %v", opened, err)
	}

	// 有密码的便签创建分享必须具备解锁 token；列表对锁定便签隐藏分享凭据，解锁后的详情可见。
	lockedOut := create(t, env, env.user, "锁住的", "锁住的正文", ptr("NotePass123!"))
	_, err = env.m.saveShare(context.Background(), env.user, lockedOut.ID, &sharePutInput{}, "", env.now)
	wantProblem(t, err, 423)
	lockedShare, err := env.m.saveShare(context.Background(), env.user, lockedOut.ID, &sharePutInput{}, lockedOut.Unlock.Token, env.now)
	if err != nil || len(lockedShare.Share.Password) != 6 {
		t.Fatalf("auto-password locked share: %+v %v", lockedShare, err)
	}
	items, _, _, _, err = env.m.listNotes(context.Background(), env.user, env.now)
	if err != nil {
		t.Fatal(err)
	}
	for i := range items {
		if items[i].ID == lockedOut.ID {
			if !items[i].Locked || items[i].Share == nil || !items[i].Share.Active ||
				items[i].Share.Token != "" || items[i].Share.Password != "" {
				t.Fatalf("locked list leaked share credentials: %+v", items[i].Share)
			}
		}
	}
	lockedDetail, err := env.m.getNote(context.Background(), env.user, lockedOut.ID, lockedOut.Unlock.Token, env.now)
	if err != nil || lockedDetail.Share == nil || lockedDetail.Share.Token != lockedShare.Token || lockedDetail.Share.Password != lockedShare.Share.Password {
		t.Fatalf("unlocked detail share: %+v %v", lockedDetail.Share, err)
	}
	if opened, err := env.m.redeemShare(context.Background(), nil, &shareOpenInput{Token: lockedShare.Token, Password: lockedShare.Share.Password}, env.now); err != nil || opened.Content != "锁住的正文" {
		t.Fatalf("open locked note share: %+v %v", opened, err)
	}

	// 手动撤销：清除全部分享凭据，旧链接失效。
	if err := env.m.clearShare(context.Background(), env.user, lockedOut.ID, env.now); err != nil {
		t.Fatal(err)
	}
	_, err = env.m.redeemShare(context.Background(), nil, &shareOpenInput{Token: lockedShare.Token, Password: lockedShare.Share.Password}, env.now)
	wantProblem(t, err, 404)
	stored = note{}
	if err := env.m.db.First(&stored, lockedOut.ID).Error; err != nil {
		t.Fatal(err)
	}
	if stored.ShareTokenHash != "" || len(stored.ShareTokenCipher) != 0 ||
		stored.SharePasswordHash != "" || len(stored.SharePasswordCipher) != 0 || stored.ShareCreatedAt != nil {
		t.Fatal("revoked share credentials not cleared")
	}

	// 分享过期/上限与清理；留空标题按创建时间展示所需的 created_at 由提取接口返回。
	cfg := env.m.config()
	cfg.MaxShareTTLDays = 3
	cfg.MaxShareReads = 5
	env.m.setConfig(cfg)
	tooFar := env.now.Add(4 * 24 * time.Hour)
	_, err = env.m.saveShare(context.Background(), env.user, noteOut.ID, &sharePutInput{Password: "SharePass4!", ExpiresAt: &tooFar}, "", env.now)
	wantProblem(t, err, 400)
	reads := 9
	_, err = env.m.saveShare(context.Background(), env.user, noteOut.ID, &sharePutInput{Password: "SharePass4!", MaxReads: &reads}, "", env.now)
	wantProblem(t, err, 400)
	noteExp := env.now.Add(2 * time.Hour)
	expNote, err := env.m.createNote(context.Background(), env.user, &createInput{Content: "会先过期的便签", ExpiresAt: &noteExp})
	if err != nil {
		t.Fatal(err)
	}
	if expNote.Title == nil || *expNote.Title != "" {
		t.Fatalf("untitled note should keep empty title for time fallback: %+v", expNote.Title)
	}
	shareTooFar := env.now.Add(3 * 24 * time.Hour)
	_, err = env.m.saveShare(context.Background(), env.user, expNote.ID, &sharePutInput{Password: "SharePass5!", ExpiresAt: &shareTooFar}, "", env.now)
	wantProblem(t, err, 400)
	shortShare, err := env.m.saveShare(context.Background(), env.user, expNote.ID, &sharePutInput{Password: "SharePass5!", ExpiresAt: &noteExp}, "", env.now)
	if err != nil {
		t.Fatal(err)
	}
	openUntitled, err := env.m.redeemShare(context.Background(), nil, &shareOpenInput{Token: shortShare.Token, Password: "SharePass5!"}, env.now)
	if err != nil || openUntitled.Title != "" || openUntitled.CreatedAt.IsZero() {
		t.Fatalf("untitled share should return created_at for time title: %+v %v", openUntitled, err)
	}
	env.now = noteExp.Add(time.Second)
	_, err = env.m.redeemShare(context.Background(), nil, &shareOpenInput{Token: shortShare.Token, Password: "SharePass5!"}, env.now)
	wantProblem(t, err, 404)
	if _, err := env.m.getNote(context.Background(), env.user, expNote.ID, "", env.now); err != nil {
		wantProblem(t, err, 404)
	}
	if _, err := env.m.purge(env.now); err != nil {
		t.Fatal(err)
	}
	var remaining note
	if err := env.m.db.Where("id = ?", expNote.ID).First(&remaining).Error; !errors.Is(err, gorm.ErrRecordNotFound) {
		t.Fatalf("expired note survived purge: %v", err)
	}

	// 删除便签后分享链接失效。
	if err := env.m.deleteNote(context.Background(), env.user, noteOut.ID, detail.Version, "", env.now); err != nil {
		t.Fatal(err)
	}
	_, err = env.m.redeemShare(context.Background(), nil, &shareOpenInput{Token: put3.Token, Password: custom}, env.now)
	wantProblem(t, err, 404)
}

func TestAdminConfigAndStats(t *testing.T) {
	env := newEnv(t)
	// 默认配置由代码定义。
	c := env.m.config()
	if c.MaxNotes != 200 || c.NoteBytes != 256<<10 || c.PasswordMin != 6 || c.ShareDefaultReads != 0 {
		t.Fatalf("unexpected defaults: %+v", c)
	}
	noteOut := create(t, env, env.user, "a", "内容", nil)
	adminShare, err := env.m.saveShare(context.Background(), env.user, noteOut.ID, &sharePutInput{Password: "ShareLeakPass1!"}, "", env.now)
	if err != nil {
		t.Fatal(err)
	}

	// 管理员保存配置：非法值 400，合法值持久化并立即生效。
	call := func(method, path string, body any, admin *model.User) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		var data []byte
		if body != nil {
			data, _ = json.Marshal(body)
		}
		c.Request = httptest.NewRequest(method, path, bytes.NewReader(data))
		c.Request.Header.Set("Content-Type", "application/json")
		if admin != nil {
			c.Set("user", admin)
		}
		switch path {
		case "/admin/config":
			if method == "GET" {
				env.m.getConfig(c)
			} else {
				env.m.putConfig(c)
			}
		default:
			env.m.getStats(c)
		}
		return w
	}
	bad := env.m.config()
	bad.MaxNotes = 0
	if w := call("PUT", "/admin/config", bad, env.admin); w.Code != 400 {
		t.Fatalf("invalid config accepted: %d %s", w.Code, w.Body.String())
	}
	if w := call("PUT", "/admin/config", env.m.config(), env.user); w.Code != 403 {
		t.Fatalf("non-admin config write: %d", w.Code)
	}
	next := env.m.config()
	next.MaxNotes = 3
	next.NoteBytes = 4096
	next.UserBytes = 8192
	next.PasswordMin = 8
	next.ShareDefaultReads = 2
	next.MaxShareReads = 200
	next.CleanupMinutes = 2
	if w := call("PUT", "/admin/config", next, env.admin); w.Code != 200 {
		t.Fatalf("save config: %d %s", w.Code, w.Body.String())
	}
	if saved := env.m.config(); saved.MaxNotes != 3 || saved.PasswordMin != 8 || saved.ShareDefaultReads != 2 || saved.CleanupMinutes != 2 {
		t.Fatalf("config not applied: %+v", saved)
	}
	reloaded, err := loadConfig(env.m.db)
	if err != nil || reloaded.MaxNotes != 3 || reloaded.PasswordMin != 8 {
		t.Fatalf("config not persisted: %+v %v", reloaded, err)
	}
	// 新密码最小长度立即生效。
	if _, _, err := env.m.applyLock(context.Background(), env.user, noteOut.ID, &lockInput{Version: 1, Password: "short"}, "", env.now); err != nil {
		wantProblem(t, err, 400)
	}

	// 统计只含元数据，不含正文/标题/密码哈希。
	if w := call("GET", "/admin/stats", nil, env.admin); w.Code != 200 {
		t.Fatalf("stats status %d %s", w.Code, w.Body.String())
	} else {
		var stats statsView
		if err := json.Unmarshal(w.Body.Bytes(), &stats); err != nil {
			t.Fatal(err)
		}
		if stats.Totals.Notes != 1 || stats.Totals.ActiveShares != 1 || stats.Totals.ShareReads != 0 || len(stats.Users) != 1 || stats.Users[0].Username != "alice" || len(stats.Recent) != 1 {
			t.Fatalf("stats mismatch: %+v", stats)
		}
		body := w.Body.String()
		for _, leak := range []string{"内容", "$argon2id$", "分享", "ShareLeakPass1!", adminShare.Token, adminShare.Share.Password} {
			if strings.Contains(body, leak) {
				t.Fatalf("stats leaked %q: %s", leak, body)
			}
		}
	}
	// 非管理员不能查看。
	if w := call("GET", "/admin/stats", nil, nil); w.Code != 403 {
		t.Fatalf("guest stats: %d", w.Code)
	}
}

func ptr[T any](v T) *T { return &v }
