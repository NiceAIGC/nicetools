package cloudnotes

import (
	"encoding/json"
	"errors"
	"log"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"nicetools/backend/internal/model"
	"nicetools/backend/internal/service"
)

// note 同时保存便签正文与（至多一个）分享凭据，避免为分享单独建表。
type note struct {
	ID         uint64     `gorm:"primaryKey;autoIncrement:false"`
	UserID     uint       `gorm:"not null;index"`
	User       model.User `gorm:"foreignKey:UserID;constraint:OnDelete:CASCADE" json:"-"`
	Version    uint64     `gorm:"not null"`
	ContentRev uint64     `gorm:"not null"`
	LockRev    uint32     `gorm:"not null;default:0"`
	KeyID      string     `gorm:"not null;index"`
	Locked     bool       `gorm:"not null"`
	Password   string     `gorm:"column:password_hash;not null;default:''"`

	Title   []byte `gorm:"not null"`
	Preview []byte `gorm:"not null"`
	Content []byte `gorm:"not null"`
	Pinned  bool   `gorm:"not null"`
	Size    int64  `gorm:"not null"`

	ExpiresAt *time.Time `gorm:"index"`

	ShareTokenHash      string `gorm:"index;not null;default:''"`
	SharePasswordHash   string `gorm:"column:share_password_hash;not null;default:''"`
	ShareTokenCipher    []byte `gorm:"column:share_token_cipher"`
	SharePasswordCipher []byte `gorm:"column:share_password_cipher"`
	ShareExpiresAt      *time.Time
	ShareMaxReads       int `gorm:"not null;default:0"`
	ShareReadCount      int `gorm:"not null;default:0"`
	ShareCreatedAt      *time.Time

	CreatedAt time.Time
	UpdatedAt time.Time
}

func (note) TableName() string { return "tool_cloud_notes_items" }

// setting 只有一行（key=config），保存管理员可调参数。
type setting struct {
	Key   string `gorm:"primaryKey"`
	Value string
}

func (setting) TableName() string { return "tool_cloud_notes_settings" }

// Config 是管理员可调参数；代码默认值见 defaultConfig，范围在校验中固定。
type Config struct {
	MaxNotes            int   `json:"max_notes"`
	NoteBytes           int64 `json:"note_bytes"`
	UserBytes           int64 `json:"user_bytes"`
	MaxTTLDays          int   `json:"max_ttl_days"`
	UnlockMinutes       int   `json:"unlock_minutes"`
	MaxShareTTLDays     int   `json:"max_share_ttl_days"`
	ShareDefaultTTLDays int   `json:"share_default_ttl_days"`
	MaxShareReads       int   `json:"max_share_reads"`
	ShareDefaultReads   int   `json:"share_default_reads"`
	CleanupMinutes      int   `json:"cleanup_minutes"`
	PasswordMin         int   `json:"password_min"`
}

const (
	configKey           = "config"
	maxNoteBytesLimit   = 1 << 20
	maxUserBytesLimit   = 1 << 30
	maxNotesLimit       = 10000
	minPasswordLength   = 4
	maxPasswordRunes    = 128
	maxTitleRunes       = 100
	maxPreviewRunes     = 120
	maxShareReadsLimit  = 100000
	maxTTLDaysLimit     = 3650
	maxShareTTLDaysHard = 365
	maxCleanupMinutes   = 1440
	maxUnlockMinutes    = 120
)

func defaultConfig() Config {
	return Config{
		MaxNotes:            200,
		NoteBytes:           256 << 10,
		UserBytes:           16 << 20,
		MaxTTLDays:          365,
		UnlockMinutes:       15,
		MaxShareTTLDays:     30,
		ShareDefaultTTLDays: 7,
		MaxShareReads:       1000,
		ShareDefaultReads:   0,
		CleanupMinutes:      5,
		PasswordMin:         6,
	}
}

func (c Config) validate() error {
	switch {
	case c.MaxNotes < 1 || c.MaxNotes > maxNotesLimit:
		return service.Problem(400, "每用户便签数量上限须为 1–10000")
	case c.NoteBytes < 1024 || c.NoteBytes > maxNoteBytesLimit:
		return service.Problem(400, "单条便签字节上限须为 1024–1048576")
	case c.UserBytes < c.NoteBytes || c.UserBytes > maxUserBytesLimit:
		return service.Problem(400, "每用户总字节上限须不小于单条上限且不超过 1073741824")
	case c.MaxTTLDays < 1 || c.MaxTTLDays > maxTTLDaysLimit:
		return service.Problem(400, "便签最长有效期须为 1–3650 天")
	case c.UnlockMinutes < 1 || c.UnlockMinutes > maxUnlockMinutes:
		return service.Problem(400, "解锁有效期须为 1–120 分钟")
	case c.MaxShareTTLDays < 1 || c.MaxShareTTLDays > maxShareTTLDaysHard:
		return service.Problem(400, "分享最长有效期须为 1–365 天")
	case c.ShareDefaultTTLDays < 1 || c.ShareDefaultTTLDays > c.MaxShareTTLDays:
		return service.Problem(400, "分享默认有效期须为 1 天且不超过分享最长有效期")
	case c.MaxShareReads < 1 || c.MaxShareReads > maxShareReadsLimit:
		return service.Problem(400, "单条分享最大阅读次数须为 1–100000")
	case c.ShareDefaultReads < 0 || c.ShareDefaultReads > c.MaxShareReads:
		return service.Problem(400, "分享默认阅读次数须为 0（不限）或不超过最大阅读次数")
	case c.CleanupMinutes < 1 || c.CleanupMinutes > maxCleanupMinutes:
		return service.Problem(400, "过期清理间隔须为 1–1440 分钟")
	case c.PasswordMin < minPasswordLength || c.PasswordMin > 32:
		return service.Problem(400, "密码最小长度须为 4–32")
	}
	return nil
}

func loadConfig(db *gorm.DB) (Config, error) {
	cfg := defaultConfig()
	var row setting
	err := db.Where("key = ?", configKey).Take(&row).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return cfg, nil
	}
	if err != nil {
		return cfg, err
	}
	var stored Config
	if err := json.Unmarshal([]byte(row.Value), &stored); err != nil {
		log.Printf("cloud-notes: 配置 JSON 无效，暂时使用默认值: %v", err)
		return cfg, nil
	}
	if err := stored.validate(); err != nil {
		log.Printf("cloud-notes: 配置取值无效，暂时使用默认值: %v", err)
		return cfg, nil
	}
	return stored, nil
}

func saveConfig(tx *gorm.DB, cfg Config) error {
	data, err := json.Marshal(cfg)
	if err != nil {
		return err
	}
	return tx.Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "key"}},
		DoUpdates: clause.AssignmentColumns([]string{"value"}),
	}).Create(&setting{Key: configKey, Value: string(data)}).Error
}

// ---- 对外 JSON 结构 ----

type unlockView struct {
	Token     string    `json:"token"`
	ExpiresAt time.Time `json:"expires_at"`
}

type shareView struct {
	Exists    bool       `json:"exists"`
	Active    bool       `json:"active"`
	Exhausted bool       `json:"exhausted"`
	Expired   bool       `json:"expired"`
	ExpiresAt *time.Time `json:"expires_at"`
	MaxReads  int        `json:"max_reads"`
	ReadCount int        `json:"read_count"`
	CreatedAt *time.Time `json:"created_at"`
	// 仅向有权限查看便签的本人返回，且仅在分享有效时返回；密文在库中静态加密。
	Token    string `json:"token,omitempty"`
	Password string `json:"password,omitempty"`
}

type summary struct {
	ID        uint64     `json:"id"`
	Title     *string    `json:"title"`
	Preview   *string    `json:"preview"`
	Pinned    bool       `json:"pinned"`
	Locked    bool       `json:"locked"`
	Size      int64      `json:"size"`
	Version   uint64     `json:"version"`
	ExpiresAt *time.Time `json:"expires_at"`
	Share     *shareView `json:"share"`
	CreatedAt time.Time  `json:"created_at"`
	UpdatedAt time.Time  `json:"updated_at"`
}

type detail struct {
	summary
	Content string      `json:"content"`
	Unlock  *unlockView `json:"unlock,omitempty"`
}

type policyView struct {
	PasswordMin         int `json:"password_min"`
	MaxTTLDays          int `json:"max_ttl_days"`
	UnlockMinutes       int `json:"unlock_minutes"`
	MaxShareTTLDays     int `json:"max_share_ttl_days"`
	ShareDefaultTTLDays int `json:"share_default_ttl_days"`
	MaxShareReads       int `json:"max_share_reads"`
	ShareDefaultReads   int `json:"share_default_reads"`
}

func (c Config) policy() policyView {
	return policyView{
		PasswordMin: c.PasswordMin, MaxTTLDays: c.MaxTTLDays, UnlockMinutes: c.UnlockMinutes,
		MaxShareTTLDays: c.MaxShareTTLDays, ShareDefaultTTLDays: c.ShareDefaultTTLDays,
		MaxShareReads: c.MaxShareReads, ShareDefaultReads: c.ShareDefaultReads,
	}
}

type shareOpenView struct {
	Title     string     `json:"title"`
	Content   string     `json:"content"`
	CreatedAt time.Time  `json:"created_at"`
	ExpiresAt *time.Time `json:"expires_at"`
	MaxReads  int        `json:"max_reads"`
	ReadCount int        `json:"read_count"`
	ReadsLeft int        `json:"reads_left"` // -1 表示不限次数
}

type sharePutView struct {
	Token string    `json:"token"`
	Share shareView `json:"share"`
}

type totalsView struct {
	Notes           int   `json:"notes"`
	Bytes           int64 `json:"bytes"`
	Locked          int   `json:"locked"`
	Owners          int   `json:"owners"`
	ActiveShares    int   `json:"active_shares"`
	ExhaustedShares int   `json:"exhausted_shares"`
	ExpiredShares   int   `json:"expired_shares"`
	ShareReads      int64 `json:"share_reads"`
	ExpiredPending  int   `json:"expired_pending"`
}

type userStatView struct {
	UserID       uint   `json:"user_id"`
	Username     string `json:"username"`
	DisplayName  string `json:"display_name"`
	Notes        int    `json:"notes"`
	Bytes        int64  `json:"bytes"`
	Locked       int    `json:"locked"`
	ActiveShares int    `json:"active_shares"`
	ShareReads   int64  `json:"share_reads"`
}

type noteStatView struct {
	ID        uint64     `json:"id"`
	UserID    uint       `json:"user_id"`
	Username  string     `json:"username"`
	Size      int64      `json:"size"`
	Locked    bool       `json:"locked"`
	Pinned    bool       `json:"pinned"`
	Version   uint64     `json:"version"`
	ExpiresAt *time.Time `json:"expires_at"`
	Expired   bool       `json:"expired"`
	Share     *shareView `json:"share"`
	CreatedAt time.Time  `json:"created_at"`
	UpdatedAt time.Time  `json:"updated_at"`
}

type statsView struct {
	Totals totalsView     `json:"totals"`
	Users  []userStatView `json:"users"`
	Recent []noteStatView `json:"recent"`
	Now    time.Time      `json:"now"`
}
