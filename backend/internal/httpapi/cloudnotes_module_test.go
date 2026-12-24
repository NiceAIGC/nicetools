package httpapi

import (
	"strconv"
	"testing"

	"nicetools/backend/internal/model"
	"nicetools/backend/internal/tools/cloudnotes"
)

// 云便签模块通过平台路由：游客可打开分享提取（需 CSRF），管理员可配置/看统计，便签自身要求登录。
func TestCloudNotesModuleThroughPlatform(t *testing.T) {
	f := setup(t, cloudnotes.New())
	tool := model.Tool{
		ID: "cloud-notes", Name: "Cloud Notes", Description: "d", Emoji: "x", Tags: "[]",
		Enabled: true, GuestVisible: true, GuestUse: true, MemberVisible: true, MemberUse: true,
	}
	if err := f.store.DB.Create(&tool).Error; err != nil {
		t.Fatal(err)
	}

	admin := f.admin()
	res := admin.request("POST", "/api/tools/cloud-notes/notes", map[string]any{"title": "t", "content": "hello"}, true)
	expect(t, res, 201)
	note := decode[struct {
		ID      uint64 `json:"id"`
		Version uint64 `json:"version"`
	}](t, res)
	if note.ID == 0 || note.Version != 1 {
		t.Fatalf("unexpected note: %+v", note)
	}

	// 创建带密码的分享链接；当前阶段便签未锁定，无需解锁 token。
	res = admin.request("PUT", "/api/tools/cloud-notes/notes/"+strconv.FormatUint(note.ID, 10)+"/share", map[string]any{"max_reads": 1}, true)
	expect(t, res, 200)
	share := decode[struct {
		Token string `json:"token"`
		Share struct {
			Token    string `json:"token"`
			Password string `json:"password"`
		} `json:"share"`
	}](t, res)
	if share.Token == "" || share.Share.Token != share.Token || len(share.Share.Password) != 6 {
		t.Fatalf("share credentials missing: %+v", share)
	}
	sharePassword := share.Share.Password

	guest := f.client()
	expect(t, guest.request("GET", "/api/session", nil, false), 200)
	// 游客访问个人便签接口：登录门禁 401。
	expect(t, guest.request("GET", "/api/tools/cloud-notes/notes", nil, false), 401)
	// 分享提取：写接口必须过 CSRF。
	expect(t, guest.request("POST", "/api/tools/cloud-notes/shares/open", map[string]any{"token": share.Token, "password": sharePassword}, false), 403)
	expect(t, guest.request("POST", "/api/tools/cloud-notes/shares/open", map[string]any{"token": share.Token, "password": "wrong-pass"}, true), 403)
	res = guest.request("POST", "/api/tools/cloud-notes/shares/open", map[string]any{"token": share.Token, "password": sharePassword}, true)
	expect(t, res, 200)
	opened := decode[struct {
		Title   string `json:"title"`
		Content string `json:"content"`
	}](t, res)
	if opened.Title != "t" || opened.Content != "hello" {
		t.Fatalf("opened share: %+v", opened)
	}
	// 单次分享已用尽。
	expect(t, guest.request("POST", "/api/tools/cloud-notes/shares/open", map[string]any{"token": share.Token, "password": sharePassword}, true), 404)

	// 管理员配置与统计走平台路由；普通游客不可访问。
	expect(t, guest.request("GET", "/api/tools/cloud-notes/admin/config", nil, false), 403)
	res = admin.request("GET", "/api/tools/cloud-notes/admin/config", nil, false)
	expect(t, res, 200)
	cfg := decode[map[string]any](t, res)
	if cfg["max_notes"] != float64(200) || cfg["password_min"] != float64(6) {
		t.Fatalf("unexpected default config: %+v", cfg)
	}
	res = admin.request("GET", "/api/tools/cloud-notes/admin/stats", nil, false)
	expect(t, res, 200)
	stats := decode[struct {
		Totals struct {
			Notes      int   `json:"notes"`
			ShareReads int64 `json:"share_reads"`
			Exhausted  int   `json:"exhausted_shares"`
		} `json:"totals"`
	}](t, res)
	if stats.Totals.Notes != 1 || stats.Totals.ShareReads != 1 || stats.Totals.Exhausted != 1 {
		t.Fatalf("unexpected stats: %+v", stats.Totals)
	}

	// 非法配置被拒；合法配置生效。
	cfg["max_notes"] = float64(0)
	expect(t, admin.request("PUT", "/api/tools/cloud-notes/admin/config", cfg, true), 400)
	cfg["max_notes"] = float64(5)
	res = admin.request("PUT", "/api/tools/cloud-notes/admin/config", cfg, true)
	expect(t, res, 200)
	expect(t, admin.request("GET", "/api/tools/cloud-notes/admin/config", nil, false), 200)
}
