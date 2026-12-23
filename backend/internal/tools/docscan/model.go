package docscan

import (
	"time"

	"nicetools/backend/internal/model"
)

// 列表只取加密的名称、标签和收藏状态，不加载或解密图像和笔迹。
type asset struct {
	ID        uint64     `gorm:"primaryKey;autoIncrement:false"`
	UserID    uint       `gorm:"not null;index"`
	User      model.User `gorm:"foreignKey:UserID;constraint:OnDelete:CASCADE"`
	Kind      string     `gorm:"not null"`
	Version   uint64     `gorm:"not null"`
	Size      int64      `gorm:"not null"`
	KeyID     string     `gorm:"not null;index"`
	Metadata  []byte     `gorm:"not null"`
	Content   []byte     `gorm:"not null"`
	Thumbnail []byte
	CreatedAt time.Time
	UpdatedAt time.Time
}

func (asset) TableName() string { return "tool_doc_scan_assets" }

type metadata struct {
	Name     string `json:"name"`
	Tags     string `json:"tags"`
	Favorite bool   `json:"favorite"`
}

type content struct {
	Graphic  *graphic       `json:"graphic,omitempty"`
	Template map[string]any `json:"template,omitempty"`
}

type graphic struct {
	PNG     string   `json:"png"`
	Width   int      `json:"width"`
	Height  int      `json:"height"`
	Strokes []stroke `json:"strokes,omitempty"`
}

type stroke struct {
	Color  string  `json:"color"`
	Width  float64 `json:"width"`
	Points []point `json:"points"`
}

type point [3]float64

type input struct {
	metadata
	content
	Kind    string `json:"kind"`
	Version uint64 `json:"version"`
}

type summary struct {
	metadata
	ID        uint64    `json:"id"`
	Version   uint64    `json:"version"`
	Kind      string    `json:"kind"`
	Size      int64     `json:"size"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
}

type detail struct {
	summary
	content
}

func (a *asset) summary(meta metadata) summary {
	return summary{
		metadata: meta, ID: a.ID, Version: a.Version, Kind: a.Kind,
		Size: a.Size, CreatedAt: a.CreatedAt, UpdatedAt: a.UpdatedAt,
	}
}
