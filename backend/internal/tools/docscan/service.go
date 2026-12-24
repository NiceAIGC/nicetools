package docscan

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"time"

	"gorm.io/gorm"

	"nicetools/backend/internal/model"
	"nicetools/backend/internal/service"
)

func owned(db *gorm.DB, userID uint, id uint64) *gorm.DB {
	return db.Where("user_id = ? AND id = ?", userID, id)
}

func current(tx *gorm.DB, userID uint, id, version uint64) (asset, error) {
	var a asset
	if err := owned(tx, userID, id).Select("kind", "version", "created_at").Take(&a).Error; err != nil {
		return a, service.DBError(err)
	}
	if a.Version != version {
		return a, conflict()
	}
	return a, nil
}

func conflict() error {
	return service.Problem(409, "素材已更新，请重新加载或另存为新素材")
}

func changed(result *gorm.DB) error {
	if result.Error != nil {
		return service.DBError(result.Error)
	}
	if result.RowsAffected != 1 {
		return conflict()
	}
	return nil
}

// store.Open 的单连接 SQLite 串行化事务；额度检查、版本条件写入及审计不可交错。
func (m *Module) checkQuota(tx *gorm.DB, a *asset) error {
	var usage struct{ Used, Matches int64 }
	err := tx.Model(&asset{}).Where("user_id = ? AND id <> ?", a.UserID, a.ID).
		Select("COALESCE(SUM(size), 0) AS used, COUNT(CASE WHEN kind = ? THEN 1 END) AS matches", a.Kind).
		Scan(&usage).Error
	if err != nil {
		return service.DBError(err)
	}
	if usage.Used+a.Size > m.limits.userBytes {
		return service.Problem(413, "云端空间不足，请清理素材后再保存")
	}
	if usage.Matches >= m.limits.counts[a.Kind] {
		return service.Problem(413, "这类素材已达到数量上限，请删除或替换已有素材")
	}
	return nil
}

func (m *Module) prepare(userID uint, id uint64, in *input) (asset, error) {
	var a asset
	if err := in.validate(); err != nil {
		return a, err
	}
	var overhead int
	var thumbnail []byte
	if g := in.Graphic; g != nil {
		n, img, err := g.normalizePNG(m.limits.assetBytes)
		if err != nil {
			return a, err
		}
		overhead = base64.StdEncoding.EncodedLen(n) - n
		thumbnail, err = thumbnailPNG(img)
		if err != nil {
			return a, err
		}
	}
	meta, err := json.Marshal(in.metadata)
	if err != nil {
		return a, err
	}
	body, err := json.Marshal(in.content)
	if err != nil {
		return a, err
	}
	size := int64(len(meta) + len(body) - overhead)
	if size > m.limits.assetBytes {
		return a, oversized(m.limits.assetBytes)
	}
	if id == 0 {
		// 避免连续编号泄露其他账号的使用情况，同时保持 JavaScript 整数精度。
		var b [8]byte
		if _, err := rand.Read(b[:]); err != nil {
			return a, err
		}
		id = (binary.LittleEndian.Uint64(b[:]) >> 12) + 1
	}
	a = asset{ID: id, UserID: userID, Kind: in.Kind, Version: in.Version + 1, Size: size, KeyID: m.vault.KeyID()}
	a.Metadata = m.vault.Seal(meta, a.aad("metadata"))
	a.Content = m.vault.Seal(body, a.aad("content"))
	// 空预览也加密，以区分纯文字模板和尚未生成预览的旧记录。
	plainThumbnail := binary.LittleEndian.AppendUint64(nil, a.Version)
	plainThumbnail = append(plainThumbnail, thumbnail...)
	a.Thumbnail = m.vault.Seal(plainThumbnail, a.aad("thumbnail"))
	return a, nil
}

func (m *Module) store(db *gorm.DB, user *model.User, id uint64, in *input) (detail, error) {
	// 图片解码和加密不占用数据库连接。
	a, err := m.prepare(user.ID, id, in)
	if err != nil {
		return detail{}, err
	}
	err = db.Transaction(func(tx *gorm.DB) error {
		if id != 0 {
			old, err := current(tx, user.ID, id, in.Version)
			if err != nil {
				return err
			}
			a.CreatedAt = old.CreatedAt
		}
		if err := m.checkQuota(tx, &a); err != nil {
			return err
		}
		a.UpdatedAt = time.Now().UTC()
		action := "doc-scan.asset.create"
		if id == 0 {
			a.CreatedAt = a.UpdatedAt
			if err := tx.Create(&a).Error; err != nil {
				return service.DBError(err)
			}
		} else {
			action = "doc-scan.asset.update"
			result := owned(tx, user.ID, id).Model(&asset{}).Where("version = ?", in.Version).
				Updates(map[string]any{
					"kind": a.Kind, "size": a.Size, "version": a.Version, "updated_at": a.UpdatedAt,
					"metadata": a.Metadata, "content": a.Content, "thumbnail": a.Thumbnail,
				})
			if err := changed(result); err != nil {
				return err
			}
		}
		// 平台管理员可读取审计，只写类别，不含私有素材标识、名称或正文。
		return service.Audit(tx, user.Username, action, a.Kind)
	})
	if err != nil {
		return detail{}, err
	}
	return detail{summary: a.summary(in.metadata), content: in.content}, nil
}

func erase(db *gorm.DB, user *model.User, id, version uint64) error {
	return db.Transaction(func(tx *gorm.DB) error {
		a, err := current(tx, user.ID, id, version)
		if err != nil {
			return err
		}
		result := owned(tx, user.ID, id).Where("version = ?", version).Delete(&asset{})
		if err := changed(result); err != nil {
			return err
		}
		return service.Audit(tx, user.Username, "doc-scan.asset.delete", a.Kind)
	})
}
