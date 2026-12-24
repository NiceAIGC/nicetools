package cloudnotes

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"time"

	"gorm.io/gorm"

	"nicetools/backend/internal/model"
	"nicetools/backend/internal/service"
)

func notFound() error { return service.Problem(404, "便签不存在或已过期") }

func conflict() error {
	return service.Problem(409, "便签已在其他设备更新，请重新加载或另存为新便签")
}

func lockedError() error { return service.Problem(423, "便签已锁定，请输入访问密码") }

func shareGone() error { return service.Problem(404, "分享不存在或已失效") }

func liveScope(db *gorm.DB, now time.Time) *gorm.DB {
	return db.Where("(expires_at IS NULL OR expires_at > ?)", now)
}

func loadLiveNote(db *gorm.DB, userID uint, id uint64, now time.Time) (note, error) {
	var n note
	err := liveScope(db.Where("user_id = ? AND id = ?", userID, id), now).Take(&n).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return n, notFound()
	}
	if err != nil {
		return n, service.DBError(err)
	}
	return n, nil
}

func (m *Module) decrypt(n *note, field string, data []byte) (string, error) {
	plain, err := m.vault.Open(data, n.aad(field))
	if err != nil {
		return "", err
	}
	return string(plain), nil
}

func (m *Module) sealAll(n *note, title, preview, content string) {
	n.Title = m.vault.Seal([]byte(title), n.aad("title"))
	n.Preview = m.vault.Seal([]byte(preview), n.aad("preview"))
	n.Content = m.vault.Seal([]byte(content), n.aad("content"))
}

func effectiveShareExpiry(n *note) *time.Time {
	switch {
	case n.ShareExpiresAt != nil && n.ExpiresAt != nil:
		if n.ShareExpiresAt.Before(*n.ExpiresAt) {
			return utcOrNil(n.ShareExpiresAt)
		}
		return utcOrNil(n.ExpiresAt)
	case n.ShareExpiresAt != nil:
		return utcOrNil(n.ShareExpiresAt)
	default:
		return utcOrNil(n.ExpiresAt)
	}
}

func (m *Module) shareViewOf(n *note, now time.Time, includeSecret bool) (*shareView, error) {
	if n.ShareCreatedAt == nil {
		return nil, nil
	}
	v := &shareView{
		Exists: true, ExpiresAt: effectiveShareExpiry(n), MaxReads: n.ShareMaxReads,
		ReadCount: n.ShareReadCount, CreatedAt: n.ShareCreatedAt,
	}
	v.Exhausted = n.ShareMaxReads > 0 && n.ShareReadCount >= n.ShareMaxReads
	noteExpired := n.ExpiresAt != nil && !n.ExpiresAt.After(now)
	shareExpired := n.ShareExpiresAt != nil && !n.ShareExpiresAt.After(now)
	v.Active = n.ShareTokenHash != "" && n.SharePasswordHash != "" && !v.Exhausted && !noteExpired && !shareExpired
	v.Expired = !v.Active && !v.Exhausted
	if includeSecret && v.Active && m.vault != nil {
		if len(n.ShareTokenCipher) > 0 {
			plain, err := m.vault.Open(n.ShareTokenCipher, n.shareAAD("token"))
			if err != nil {
				return nil, err
			}
			v.Token = string(plain)
		}
		if len(n.SharePasswordCipher) > 0 {
			plain, err := m.vault.Open(n.SharePasswordCipher, n.shareAAD("password"))
			if err != nil {
				return nil, err
			}
			v.Password = string(plain)
		}
	}
	return v, nil
}

func (m *Module) summaryView(n *note, now time.Time) (summary, error) {
	share, err := m.shareViewOf(n, now, !n.Locked)
	if err != nil {
		return summary{}, err
	}
	s := summary{
		ID: n.ID, Pinned: n.Pinned, Locked: n.Locked, Size: n.Size, Version: n.Version,
		ExpiresAt: utcOrNil(n.ExpiresAt), Share: share,
		CreatedAt: n.CreatedAt, UpdatedAt: n.UpdatedAt,
	}
	if n.Locked {
		return s, nil
	}
	title, err := m.decrypt(n, "title", n.Title)
	if err != nil {
		return s, err
	}
	preview, err := m.decrypt(n, "preview", n.Preview)
	if err != nil {
		return s, err
	}
	s.Title, s.Preview = &title, &preview
	return s, nil
}

func (m *Module) detailView(n *note, now time.Time) (detail, error) {
	share, err := m.shareViewOf(n, now, true)
	if err != nil {
		return detail{}, err
	}
	title, err := m.decrypt(n, "title", n.Title)
	if err != nil {
		return detail{}, err
	}
	preview, err := m.decrypt(n, "preview", n.Preview)
	if err != nil {
		return detail{}, err
	}
	content, err := m.decrypt(n, "content", n.Content)
	if err != nil {
		return detail{}, err
	}
	return detail{
		summary: summary{
			ID: n.ID, Title: &title, Preview: &preview, Pinned: n.Pinned, Locked: n.Locked,
			Size: n.Size, Version: n.Version, ExpiresAt: utcOrNil(n.ExpiresAt),
			Share: share, CreatedAt: n.CreatedAt, UpdatedAt: n.UpdatedAt,
		},
		Content: content,
	}, nil
}

func (m *Module) validUnlock(n *note, token string, now time.Time) bool {
	return n.Locked && verifyUnlock(m.vault, n, token, now)
}

// checkQuota 统计未过期便签；excludeID 用于更新时排除自身。须在事务内调用。
func checkQuota(tx *gorm.DB, userID uint, excludeID uint64, size int64, creating bool, cfg Config, now time.Time) error {
	var used struct {
		Count int64
		Bytes int64
	}
	q := liveScope(tx.Model(&note{}).Where("user_id = ?", userID), now)
	if excludeID != 0 {
		q = q.Where("id <> ?", excludeID)
	}
	if err := q.Select("COUNT(*) AS count, COALESCE(SUM(size), 0) AS bytes").Scan(&used).Error; err != nil {
		return service.DBError(err)
	}
	if creating && used.Count >= int64(cfg.MaxNotes) {
		return service.Problem(413, "便签数量已达到上限，请删除不需要的便签或联系管理员调整上限")
	}
	if used.Bytes+size > cfg.UserBytes {
		return service.Problem(413, "云端便签空间不足，请删除不需要的便签或联系管理员调整上限")
	}
	return nil
}

func targetID(id uint64) string { return strconv.FormatUint(id, 10) }

func (m *Module) createNote(ctx context.Context, user *model.User, in *createInput) (detail, error) {
	cfg := m.config()
	now := m.nowUTC()
	title, err := normalizeTitle(in.Title)
	if err != nil {
		return detail{}, err
	}
	if err := validateContent(in.Content, cfg.NoteBytes); err != nil {
		return detail{}, err
	}
	expires := utcOrNil(in.ExpiresAt)
	if err := validateExpiry(expires, now, cfg.MaxTTLDays); err != nil {
		return detail{}, err
	}
	password, wantLock, err := newPasswordOrEmpty(in.Password, cfg)
	if err != nil {
		return detail{}, err
	}
	var passwordHash string
	if wantLock {
		if passwordHash, err = hashPassword(ctx, password); err != nil {
			return detail{}, err
		}
	}
	id, err := newNoteID()
	if err != nil {
		return detail{}, err
	}
	n := note{
		ID: id, UserID: user.ID, Version: 1, ContentRev: 1, KeyID: m.vault.KeyID(),
		Locked: wantLock, Password: passwordHash, Pinned: in.Pinned,
		Size: int64(len(title) + len(in.Content)), ExpiresAt: expires,
		CreatedAt: now, UpdatedAt: now,
	}
	if wantLock {
		n.LockRev = 1
	}
	preview := previewOf(in.Content)
	m.sealAll(&n, title, preview, in.Content)
	err = m.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := checkQuota(tx, user.ID, 0, n.Size, true, cfg, now); err != nil {
			return err
		}
		if err := tx.Create(&n).Error; err != nil {
			return service.DBError(err)
		}
		return service.Audit(tx, user.Username, "cloud-notes.note.create", targetID(n.ID))
	})
	if err != nil {
		return detail{}, err
	}
	out, err := m.detailView(&n, now)
	if err != nil {
		return detail{}, err
	}
	if wantLock {
		u := issueUnlock(m.vault, &n, now, time.Duration(cfg.UnlockMinutes)*time.Minute)
		out.Unlock = &u
	}
	return out, nil
}

func (m *Module) listNotes(ctx context.Context, user *model.User, now time.Time) ([]summary, int64, int64, Config, error) {
	cfg := m.config()
	var rows []note
	err := m.db.WithContext(ctx).Where("user_id = ?", user.ID).
		Where("(expires_at IS NULL OR expires_at > ?)", now).
		Omit("content", "password_hash").
		Order("pinned DESC, updated_at DESC, id DESC").Find(&rows).Error
	if err != nil {
		return nil, 0, 0, cfg, service.DBError(err)
	}
	items := make([]summary, 0, len(rows))
	var used int64
	for i := range rows {
		s, err := m.summaryView(&rows[i], now)
		if err != nil {
			return nil, 0, 0, cfg, err
		}
		items = append(items, s)
		used += rows[i].Size
	}
	return items, int64(len(items)), used, cfg, nil
}

func (m *Module) getNote(ctx context.Context, user *model.User, id uint64, unlockToken string, now time.Time) (detail, error) {
	n, err := loadLiveNote(m.db.WithContext(ctx), user.ID, id, now)
	if err != nil {
		return detail{}, err
	}
	if n.Locked && !m.validUnlock(&n, unlockToken, now) {
		return detail{}, lockedError()
	}
	return m.detailView(&n, now)
}

func (m *Module) updateNote(ctx context.Context, user *model.User, id uint64, in *patchInput, unlockToken string, now time.Time) (detail, error) {
	cfg := m.config()
	if in.Version == nil || *in.Version == 0 || *in.Version >= 1<<53 {
		return detail{}, service.Problem(400, "便签版本无效")
	}
	if in.Title == nil && in.Content == nil && in.Pinned == nil && !in.ExpiresAt.Set {
		return detail{}, service.Problem(400, "没有需要保存的更改")
	}
	var titlePatch *string
	if in.Title != nil {
		title, err := normalizeTitle(*in.Title)
		if err != nil {
			return detail{}, err
		}
		titlePatch = &title
	}
	if in.Content != nil {
		if err := validateContent(*in.Content, cfg.NoteBytes); err != nil {
			return detail{}, err
		}
	}
	var expiresPatch *time.Time
	if in.ExpiresAt.Set {
		expiresPatch = utcOrNil(in.ExpiresAt.Value)
		if err := validateExpiry(expiresPatch, now, cfg.MaxTTLDays); err != nil {
			return detail{}, err
		}
	}
	var updated note
	err := m.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		old, err := loadLiveNote(tx, user.ID, id, now)
		if err != nil {
			return err
		}
		if old.Locked && !m.validUnlock(&old, unlockToken, now) {
			return lockedError()
		}
		if old.Version != *in.Version {
			return conflict()
		}
		title, err := m.decrypt(&old, "title", old.Title)
		if err != nil {
			return err
		}
		content, err := m.decrypt(&old, "content", old.Content)
		if err != nil {
			return err
		}
		if titlePatch != nil {
			title = *titlePatch
		}
		if in.Content != nil {
			content = *in.Content
		}
		preview := previewOf(content)
		updated = old
		updated.Version = old.Version + 1
		updated.ContentRev = old.ContentRev + 1
		updated.Pinned = old.Pinned
		if in.Pinned != nil {
			updated.Pinned = *in.Pinned
		}
		updated.ExpiresAt = old.ExpiresAt
		if in.ExpiresAt.Set {
			updated.ExpiresAt = expiresPatch
		}
		updated.Size = int64(len(title) + len(content))
		updated.UpdatedAt = now
		m.sealAll(&updated, title, preview, content)
		if err := checkQuota(tx, user.ID, id, updated.Size, false, cfg, now); err != nil {
			return err
		}
		result := tx.Model(&note{}).
			Where("id = ? AND user_id = ? AND version = ?", id, user.ID, old.Version).
			Where("(expires_at IS NULL OR expires_at > ?)", now).
			UpdateColumns(map[string]any{
				"version": updated.Version, "content_rev": updated.ContentRev,
				"title": updated.Title, "preview": updated.Preview,
				"content": updated.Content, "pinned": updated.Pinned, "size": updated.Size,
				"expires_at": updated.ExpiresAt, "updated_at": updated.UpdatedAt,
			})
		if result.Error != nil {
			return service.DBError(result.Error)
		}
		if result.RowsAffected != 1 {
			return conflict()
		}
		return service.Audit(tx, user.Username, "cloud-notes.note.update", targetID(id))
	})
	if err != nil {
		return detail{}, err
	}
	return m.detailView(&updated, now)
}

func (m *Module) deleteNote(ctx context.Context, user *model.User, id, version uint64, unlockToken string, now time.Time) error {
	if version == 0 || version >= 1<<53 {
		return service.Problem(400, "便签版本无效")
	}
	return m.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		old, err := loadLiveNote(tx, user.ID, id, now)
		if err != nil {
			return err
		}
		if old.Locked && !m.validUnlock(&old, unlockToken, now) {
			return lockedError()
		}
		if old.Version != version {
			return conflict()
		}
		result := tx.Where("id = ? AND user_id = ? AND version = ?", id, user.ID, version).Delete(&note{})
		if result.Error != nil {
			return service.DBError(result.Error)
		}
		if result.RowsAffected != 1 {
			return conflict()
		}
		return service.Audit(tx, user.Username, "cloud-notes.note.delete", targetID(id))
	})
}

func (m *Module) unlockNote(ctx context.Context, user *model.User, id uint64, password string, now time.Time) (unlockView, error) {
	cfg := m.config()
	n, err := loadLiveNote(m.db.WithContext(ctx), user.ID, id, now)
	if err != nil {
		return unlockView{}, err
	}
	if !n.Locked {
		return unlockView{}, service.Problem(409, "便签未设置访问密码")
	}
	key := "unlock:" + targetID(uint64(user.ID)) + ":" + targetID(id)
	if blocked, wait := m.limiter.blocked(key, now); blocked {
		return unlockView{}, service.Problem(429, fmt.Sprintf("尝试次数过多，请 %d 秒后重试", wait))
	}
	if len(password) > 512 {
		m.limiter.fail(key, now)
		return unlockView{}, service.Problem(403, "访问密码错误")
	}
	ok, err := checkPassword(ctx, n.Password, password)
	if err != nil {
		return unlockView{}, err
	}
	if !ok {
		m.limiter.fail(key, now)
		return unlockView{}, service.Problem(403, "访问密码错误")
	}
	m.limiter.success(key)
	return issueUnlock(m.vault, &n, now, time.Duration(cfg.UnlockMinutes)*time.Minute), nil
}

func (m *Module) applyLock(ctx context.Context, user *model.User, id uint64, in *lockInput, unlockToken string, now time.Time) (uint64, unlockView, error) {
	cfg := m.config()
	if in.Version == 0 || in.Version >= 1<<53 {
		return 0, unlockView{}, service.Problem(400, "便签版本无效")
	}
	if err := validatePassword(in.Password, cfg.PasswordMin); err != nil {
		return 0, unlockView{}, err
	}
	old, err := loadLiveNote(m.db.WithContext(ctx), user.ID, id, now)
	if err != nil {
		return 0, unlockView{}, err
	}
	if old.Locked && !m.validUnlock(&old, unlockToken, now) {
		return 0, unlockView{}, lockedError()
	}
	if old.Version != in.Version {
		return 0, unlockView{}, conflict()
	}
	hash, err := hashPassword(ctx, in.Password)
	if err != nil {
		return 0, unlockView{}, err
	}
	nowLockRev := old.LockRev + 1
	var updated note
	err = m.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		result := tx.Model(&note{}).
			Where("id = ? AND user_id = ? AND version = ?", id, user.ID, in.Version).
			Where("(expires_at IS NULL OR expires_at > ?)", now).
			UpdateColumns(map[string]any{
				"version": in.Version + 1, "locked": true, "password_hash": hash,
				"lock_rev": nowLockRev, "updated_at": now,
			})
		if result.Error != nil {
			return service.DBError(result.Error)
		}
		if result.RowsAffected != 1 {
			return conflict()
		}
		updated = old
		updated.Version = in.Version + 1
		updated.Locked = true
		updated.Password = hash
		updated.LockRev = nowLockRev
		updated.UpdatedAt = now
		return service.Audit(tx, user.Username, "cloud-notes.note.lock.set", targetID(id))
	})
	if err != nil {
		return 0, unlockView{}, err
	}
	return updated.Version, issueUnlock(m.vault, &updated, now, time.Duration(cfg.UnlockMinutes)*time.Minute), nil
}

func (m *Module) clearLock(ctx context.Context, user *model.User, id, version uint64, unlockToken string, now time.Time) (uint64, error) {
	if version == 0 || version >= 1<<53 {
		return 0, service.Problem(400, "便签版本无效")
	}
	var newVersion uint64
	err := m.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		old, err := loadLiveNote(tx, user.ID, id, now)
		if err != nil {
			return err
		}
		if !old.Locked {
			return service.Problem(409, "便签未设置访问密码")
		}
		if !m.validUnlock(&old, unlockToken, now) {
			return lockedError()
		}
		if old.Version != version {
			return conflict()
		}
		result := tx.Model(&note{}).
			Where("id = ? AND user_id = ? AND version = ?", id, user.ID, version).
			UpdateColumns(map[string]any{
				"version": version + 1, "locked": false, "password_hash": "",
				"lock_rev": old.LockRev + 1, "updated_at": now,
			})
		if result.Error != nil {
			return service.DBError(result.Error)
		}
		if result.RowsAffected != 1 {
			return conflict()
		}
		newVersion = version + 1
		return service.Audit(tx, user.Username, "cloud-notes.note.lock.remove", targetID(id))
	})
	return newVersion, err
}

func (m *Module) resetNoteLock(ctx context.Context, user *model.User, id uint64, in *resetLockInput, now time.Time) (uint64, error) {
	if in.Version == 0 || in.Version >= 1<<53 {
		return 0, service.Problem(400, "便签版本无效")
	}
	old, err := loadLiveNote(m.db.WithContext(ctx), user.ID, id, now)
	if err != nil {
		return 0, err
	}
	if !old.Locked {
		return 0, service.Problem(409, "便签未设置访问密码")
	}
	if old.Version != in.Version {
		return 0, conflict()
	}
	key := "reset:" + targetID(uint64(user.ID))
	if blocked, wait := m.limiter.blocked(key, now); blocked {
		return 0, service.Problem(429, fmt.Sprintf("尝试次数过多，请 %d 秒后重试", wait))
	}
	if !checkAccountPassword(user, in.AccountPassword) {
		m.limiter.fail(key, now)
		return 0, service.Problem(403, "账号密码错误")
	}
	m.limiter.success(key)
	var newVersion uint64
	err = m.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		result := tx.Model(&note{}).
			Where("id = ? AND user_id = ? AND version = ?", id, user.ID, in.Version).
			Where("(expires_at IS NULL OR expires_at > ?)", now).
			UpdateColumns(map[string]any{
				"version": in.Version + 1, "locked": false, "password_hash": "",
				"lock_rev": old.LockRev + 1, "updated_at": now,
			})
		if result.Error != nil {
			return service.DBError(result.Error)
		}
		if result.RowsAffected != 1 {
			return conflict()
		}
		newVersion = in.Version + 1
		return service.Audit(tx, user.Username, "cloud-notes.note.lock.reset", targetID(id))
	})
	return newVersion, err
}

func (m *Module) revokeUnlockTokens(ctx context.Context, user *model.User, id uint64, now time.Time) error {
	return m.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		old, err := loadLiveNote(tx, user.ID, id, now)
		if err != nil {
			return err
		}
		if !old.Locked {
			return nil
		}
		result := tx.Model(&note{}).
			Where("id = ? AND user_id = ? AND lock_rev = ?", id, user.ID, old.LockRev).
			UpdateColumns(map[string]any{"lock_rev": old.LockRev + 1})
		if result.Error != nil {
			return service.DBError(result.Error)
		}
		if result.RowsAffected != 1 {
			return conflict()
		}
		return service.Audit(tx, user.Username, "cloud-notes.note.lock.revoke", targetID(id))
	})
}

func (m *Module) saveShare(ctx context.Context, user *model.User, id uint64, in *sharePutInput, unlockToken string, now time.Time) (sharePutView, error) {
	cfg := m.config()
	old, err := loadLiveNote(m.db.WithContext(ctx), user.ID, id, now)
	if err != nil {
		return sharePutView{}, err
	}
	if old.Locked && !m.validUnlock(&old, unlockToken, now) {
		return sharePutView{}, lockedError()
	}
	expires := utcOrNil(in.ExpiresAt)
	if err := validateExpiry(expires, now, cfg.MaxShareTTLDays); err != nil {
		return sharePutView{}, err
	}
	if expires != nil && old.ExpiresAt != nil && expires.After(*old.ExpiresAt) {
		return sharePutView{}, service.Problem(400, "分享过期时间不能晚于便签过期时间")
	}
	maxReads, err := resolveMaxReads(in.MaxReads, cfg)
	if err != nil {
		return sharePutView{}, err
	}
	var passwordHash string
	var passwordCipher []byte
	if in.Password == "" && old.SharePasswordHash != "" && len(old.SharePasswordCipher) > 0 {
		// 提取密码设置一次后持久保存；重新生成链接或调整设置无需重设密码。
		passwordHash = old.SharePasswordHash
		passwordCipher = old.SharePasswordCipher
	} else {
		plain := in.Password
		if plain == "" {
			plain, err = generateSharePassword(cfg.PasswordMin)
			if err != nil {
				return sharePutView{}, err
			}
		} else if err := validatePassword(plain, cfg.PasswordMin); err != nil {
			return sharePutView{}, err
		}
		passwordHash, err = hashPassword(ctx, plain)
		if err != nil {
			return sharePutView{}, err
		}
		passwordCipher = m.vault.Seal([]byte(plain), old.shareAAD("password"))
	}
	token, err := randomToken(32)
	if err != nil {
		return sharePutView{}, err
	}
	tokenHash := sha256Hex(token)
	updated := old
	updated.ShareTokenHash = tokenHash
	updated.ShareTokenCipher = m.vault.Seal([]byte(token), old.shareAAD("token"))
	updated.SharePasswordHash = passwordHash
	updated.SharePasswordCipher = passwordCipher
	updated.ShareExpiresAt = expires
	updated.ShareMaxReads = maxReads
	updated.ShareReadCount = 0
	updated.ShareCreatedAt = &now
	err = m.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		result := tx.Model(&note{}).
			Where("id = ? AND user_id = ?", id, user.ID).
			Where("(expires_at IS NULL OR expires_at > ?)", now).
			UpdateColumns(map[string]any{
				"share_token_hash": updated.ShareTokenHash, "share_password_hash": updated.SharePasswordHash,
				"share_token_cipher": updated.ShareTokenCipher, "share_password_cipher": updated.SharePasswordCipher,
				"share_expires_at": updated.ShareExpiresAt, "share_max_reads": updated.ShareMaxReads,
				"share_read_count": 0, "share_created_at": updated.ShareCreatedAt,
			})
		if result.Error != nil {
			return service.DBError(result.Error)
		}
		if result.RowsAffected != 1 {
			return notFound()
		}
		return service.Audit(tx, user.Username, "cloud-notes.share.create", targetID(id))
	})
	if err != nil {
		return sharePutView{}, err
	}
	view, err := m.shareViewOf(&updated, now, true)
	if err != nil {
		return sharePutView{}, err
	}
	if view == nil {
		return sharePutView{}, service.DBError(errors.New("share view missing after save"))
	}
	return sharePutView{Token: token, Share: *view}, nil
}

func (m *Module) clearShare(ctx context.Context, user *model.User, id uint64, now time.Time) error {
	return m.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		old, err := loadLiveNote(tx, user.ID, id, now)
		if err != nil {
			return err
		}
		result := tx.Model(&note{}).
			Where("id = ? AND user_id = ?", id, user.ID).
			UpdateColumns(map[string]any{
				"share_token_hash": "", "share_token_cipher": nil,
				"share_password_hash": "", "share_password_cipher": nil,
				"share_expires_at": nil, "share_max_reads": 0, "share_read_count": 0, "share_created_at": nil,
			})
		if result.Error != nil {
			return service.DBError(result.Error)
		}
		if result.RowsAffected != 1 {
			return notFound()
		}
		if old.ShareCreatedAt != nil {
			return service.Audit(tx, user.Username, "cloud-notes.share.revoke", targetID(id))
		}
		return nil
	})
}

func shareExpired(n *note, now time.Time) bool {
	if n.ExpiresAt != nil && !n.ExpiresAt.After(now) {
		return true
	}
	if n.ShareExpiresAt != nil && !n.ShareExpiresAt.After(now) {
		return true
	}
	return n.ShareMaxReads > 0 && n.ShareReadCount >= n.ShareMaxReads
}

func (m *Module) redeemShare(ctx context.Context, user *model.User, in *shareOpenInput, now time.Time) (shareOpenView, error) {
	if in.Token == "" || len(in.Token) > 256 || in.Password == "" {
		return shareOpenView{}, service.Problem(400, "请填写分享链接与提取密码")
	}
	tokenHash := sha256Hex(in.Token)
	key := "share:" + tokenHash
	if blocked, wait := m.limiter.blocked(key, now); blocked {
		return shareOpenView{}, service.Problem(429, fmt.Sprintf("尝试次数过多，请 %d 秒后重试", wait))
	}
	var n note
	err := m.db.WithContext(ctx).Where("share_token_hash = ? AND share_token_hash <> ''", tokenHash).Take(&n).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return shareOpenView{}, shareGone()
	}
	if err != nil {
		return shareOpenView{}, service.DBError(err)
	}
	if shareExpired(&n, now) {
		return shareOpenView{}, shareGone()
	}
	if len(in.Password) > 512 {
		m.limiter.fail(key, now)
		return shareOpenView{}, service.Problem(403, "提取密码错误")
	}
	ok, err := checkPassword(ctx, n.SharePasswordHash, in.Password)
	if err != nil {
		return shareOpenView{}, err
	}
	if !ok {
		m.limiter.fail(key, now)
		return shareOpenView{}, service.Problem(403, "提取密码错误")
	}
	m.limiter.success(key)

	var out shareOpenView
	err = m.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		result := tx.Model(&note{}).
			Where("id = ? AND share_token_hash = ?", n.ID, tokenHash).
			Where("(share_expires_at IS NULL OR share_expires_at > ?)", now).
			Where("(expires_at IS NULL OR expires_at > ?)", now).
			Where("(share_max_reads = 0 OR share_read_count < share_max_reads)").
			UpdateColumns(map[string]any{"share_read_count": gorm.Expr("share_read_count + 1")})
		if result.Error != nil {
			return service.DBError(result.Error)
		}
		if result.RowsAffected != 1 {
			return shareGone()
		}
		var fresh note
		if err := tx.Where("id = ?", n.ID).Take(&fresh).Error; err != nil {
			return service.DBError(err)
		}
		title, err := m.decrypt(&fresh, "title", fresh.Title)
		if err != nil {
			return err
		}
		content, err := m.decrypt(&fresh, "content", fresh.Content)
		if err != nil {
			return err
		}
		if fresh.ShareMaxReads > 0 && fresh.ShareReadCount >= fresh.ShareMaxReads {
			// 达到次数上限：立即清除链接凭据，保留阅读计数与提取密码（重新生成链接时沿用）。
			if err := tx.Model(&note{}).Where("id = ? AND share_token_hash = ?", fresh.ID, tokenHash).
				UpdateColumns(map[string]any{"share_token_hash": "", "share_token_cipher": nil}).Error; err != nil {
				return service.DBError(err)
			}
		}
		actor := "guest"
		if user != nil {
			actor = user.Username
		}
		if err := service.Audit(tx, actor, "cloud-notes.share.open", targetID(fresh.ID)); err != nil {
			return err
		}
		left := -1
		if fresh.ShareMaxReads > 0 {
			left = fresh.ShareMaxReads - fresh.ShareReadCount
			if left < 0 {
				left = 0
			}
		}
		out = shareOpenView{
			Title: title, Content: content, CreatedAt: fresh.CreatedAt, ExpiresAt: effectiveShareExpiry(&fresh),
			MaxReads: fresh.ShareMaxReads, ReadCount: fresh.ShareReadCount, ReadsLeft: left,
		}
		return nil
	})
	if err != nil {
		return shareOpenView{}, err
	}
	return out, nil
}

// purge 分批删除已过期便签，并清除过期/用尽的分享凭据；可重复调用。
func (m *Module) purge(now time.Time) (int64, error) {
	var deleted int64
	for batch := 0; batch < 100; batch++ {
		var ids []uint64
		if err := m.db.Model(&note{}).Where("expires_at IS NOT NULL AND expires_at <= ?", now).Limit(200).Pluck("id", &ids).Error; err != nil {
			return deleted, err
		}
		if len(ids) == 0 {
			break
		}
		result := m.db.Where("id IN ?", ids).Delete(&note{})
		if result.Error != nil {
			return deleted, result.Error
		}
		deleted += result.RowsAffected
		if len(ids) < 200 {
			break
		}
	}
	if err := m.db.Model(&note{}).
		Where("share_token_hash <> '' AND ((share_max_reads > 0 AND share_read_count >= share_max_reads) OR (share_expires_at IS NOT NULL AND share_expires_at <= ?))", now).
		UpdateColumns(map[string]any{"share_token_hash": "", "share_token_cipher": nil}).Error; err != nil {
		return deleted, err
	}
	return deleted, nil
}
