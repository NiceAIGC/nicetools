package cloudnotes

import (
	"sort"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"

	"nicetools/backend/internal/model"
	"nicetools/backend/internal/module"
	"nicetools/backend/internal/service"
)

// adminOnly 在路由中间件之外再兜底一次，避免直接调用 handler 绕过角色校验。
func (m *Module) adminOnly(c *gin.Context) bool {
	user := module.CurrentUser(c)
	if user == nil || user.Role != "admin" {
		module.Fail(c, service.Problem(403, "需要管理员权限"))
		return false
	}
	return true
}

func (m *Module) getConfig(c *gin.Context) {
	if !m.adminOnly(c) {
		return
	}
	c.JSON(200, m.config())
}

func (m *Module) putConfig(c *gin.Context) {
	if !m.adminOnly(c) {
		return
	}
	var input Config
	if !bind(c, &input) {
		return
	}
	if err := input.validate(); err != nil {
		module.Fail(c, err)
		return
	}
	user := module.CurrentUser(c)
	err := m.db.Transaction(func(tx *gorm.DB) error {
		if err := saveConfig(tx, input); err != nil {
			return service.DBError(err)
		}
		return service.Audit(tx, user.Username, "cloud-notes.config.update", "config")
	})
	if err != nil {
		module.Fail(c, err)
		return
	}
	m.setConfig(input)
	c.JSON(200, input)
}

type statRow struct {
	ID               uint64
	UserID           uint
	Version          uint64
	Locked           bool
	Pinned           bool
	Size             int64
	ExpiresAt        *time.Time
	CreatedAt        time.Time
	UpdatedAt        time.Time
	ShareCreatedAt   *time.Time
	ShareExpiresAt   *time.Time
	ShareMaxReads    int
	ShareReadCount   int
	ShareTokenExists int
}

func (m *Module) getStats(c *gin.Context) {
	if !m.adminOnly(c) {
		return
	}
	now := m.nowUTC()
	var rows []statRow
	err := m.db.WithContext(c.Request.Context()).
		Model(&note{}).
		Select("id, user_id, version, locked, pinned, size, expires_at, created_at, updated_at, share_created_at, share_expires_at, share_max_reads, share_read_count, CASE WHEN share_token_hash <> '' THEN 1 ELSE 0 END AS share_token_exists").
		Find(&rows).Error
	if err != nil {
		module.Fail(c, service.DBError(err))
		return
	}

	ids := make(map[uint]struct{})
	for i := range rows {
		ids[rows[i].UserID] = struct{}{}
	}
	userIDs := make([]uint, 0, len(ids))
	for id := range ids {
		userIDs = append(userIDs, id)
	}
	users := map[uint]model.User{}
	if len(userIDs) > 0 {
		var list []model.User
		if err := m.db.WithContext(c.Request.Context()).Select("id", "username", "display_name").Where("id IN ?", userIDs).Find(&list).Error; err != nil {
			module.Fail(c, service.DBError(err))
			return
		}
		for _, u := range list {
			users[u.ID] = u
		}
	}

	totals := totalsView{}
	userStats := make(map[uint]*userStatView)
	recent := make([]noteStatView, 0, len(rows))
	for i := range rows {
		r := &rows[i]
		expired := r.ExpiresAt != nil && !r.ExpiresAt.After(now)
		share, err := m.shareViewOf(&note{
			ShareCreatedAt: r.ShareCreatedAt, ShareExpiresAt: r.ShareExpiresAt,
			ShareMaxReads: r.ShareMaxReads, ShareReadCount: r.ShareReadCount,
			ShareTokenHash:    map[bool]string{true: "present"}[r.ShareTokenExists != 0],
			SharePasswordHash: map[bool]string{true: "present"}[r.ShareTokenExists != 0],
			ExpiresAt:         r.ExpiresAt,
		}, now, false)
		if err != nil {
			module.Fail(c, service.DBError(err))
			return
		}

		totals.Notes++
		totals.Bytes += r.Size
		if r.Locked {
			totals.Locked++
		}
		if expired {
			totals.ExpiredPending++
		}
		if share != nil {
			totals.ShareReads += int64(share.ReadCount)
			switch {
			case share.Active:
				totals.ActiveShares++
			case share.Exhausted:
				totals.ExhaustedShares++
			default:
				totals.ExpiredShares++
			}
		}

		us := userStats[r.UserID]
		if us == nil {
			u := users[r.UserID]
			us = &userStatView{UserID: r.UserID, Username: u.Username, DisplayName: u.DisplayName}
			userStats[r.UserID] = us
		}
		us.Notes++
		us.Bytes += r.Size
		if r.Locked {
			us.Locked++
		}
		if share != nil {
			us.ShareReads += int64(share.ReadCount)
			if share.Active {
				us.ActiveShares++
			}
		}

		recent = append(recent, noteStatView{
			ID: r.ID, UserID: r.UserID, Username: us.Username, Size: r.Size,
			Locked: r.Locked, Pinned: r.Pinned, Version: r.Version,
			ExpiresAt: utcOrNil(r.ExpiresAt), Expired: expired, Share: share,
			CreatedAt: r.CreatedAt, UpdatedAt: r.UpdatedAt,
		})
	}
	totals.Owners = len(userStats)

	userList := make([]userStatView, 0, len(userStats))
	for _, us := range userStats {
		userList = append(userList, *us)
	}
	sort.Slice(userList, func(i, j int) bool {
		if userList[i].Notes != userList[j].Notes {
			return userList[i].Notes > userList[j].Notes
		}
		return userList[i].Username < userList[j].Username
	})
	sort.Slice(recent, func(i, j int) bool {
		if !recent[i].UpdatedAt.Equal(recent[j].UpdatedAt) {
			return recent[i].UpdatedAt.After(recent[j].UpdatedAt)
		}
		return recent[i].ID > recent[j].ID
	})
	if len(recent) > 50 {
		recent = recent[:50]
	}

	c.JSON(200, statsView{Totals: totals, Users: userList, Recent: recent, Now: now})
}
