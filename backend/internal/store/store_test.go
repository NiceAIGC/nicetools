package store

import (
	"os"
	"path/filepath"
	"testing"

	"nicetools/backend/internal/config"
	"nicetools/backend/internal/model"
)

func TestInitiallyPublicFrontendTools(t *testing.T) {
	root := t.TempDir()
	catalog := filepath.Join(root, "catalog.json")
	data := []byte(`[
		{"id":"svg-preview","name":"SVG","description":"d","emoji":"x","category":"图片工具","tags":["SVG"]},
		{"id":"two-factor","name":"2FA","description":"d","emoji":"x","category":"安全工具","tags":["2FA"]},
		{"id":"data-masking","name":"Mask","description":"d","emoji":"x","category":"安全工具","tags":["脱敏"]},
		{"id":"text-diff","name":"Diff","description":"d","emoji":"x","category":"文本工具","tags":["Diff"]},
		{"id":"js-encrypt","name":"JS","description":"d","emoji":"x","category":"安全工具","tags":["JS"]},
		{"id":"perpetual-calendar","name":"万年历","description":"d","emoji":"x","category":"效率工具","tags":["万年历"]},
		{"id":"weather","name":"天气","description":"d","emoji":"x","category":"生活工具","tags":["天气"],"backend":true}
	]`)
	if err := os.WriteFile(catalog, data, 0600); err != nil {
		t.Fatal(err)
	}
	cfg := config.Config{DBPath: filepath.Join(root, "db.sqlite"), CatalogPath: catalog}
	db, err := Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := db.Sync(catalog, "admin", "CorrectHorseBattery12!"); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"svg-preview", "two-factor", "data-masking", "text-diff", "js-encrypt", "perpetual-calendar", "weather"} {
		var tool model.Tool
		if err := db.DB.First(&tool, "id = ?", id).Error; err != nil {
			t.Fatal(err)
		}
		if !tool.Enabled || !tool.GuestVisible || !tool.GuestUse || !tool.MemberVisible || !tool.MemberUse {
			t.Fatalf("%s should default to all permissions: enabled=%v guest_visible=%v guest_use=%v member_visible=%v member_use=%v", id, tool.Enabled, tool.GuestVisible, tool.GuestUse, tool.MemberVisible, tool.MemberUse)
		}
	}
}
