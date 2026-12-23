package httpapi

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"nicetools/backend/internal/model"
	"nicetools/backend/internal/service"
	"nicetools/backend/internal/tools/docscan"
)

const docScanAssets = "/api/tools/doc-scan/assets"

type cloudItem struct {
	ID        uint64         `json:"id"`
	Version   uint64         `json:"version"`
	Size      int64          `json:"size"`
	Name      string         `json:"name"`
	Tags      string         `json:"tags"`
	Favorite  bool           `json:"favorite"`
	CreatedAt string         `json:"created_at"`
	UpdatedAt string         `json:"updated_at"`
	Template  map[string]any `json:"template"`
	Graphic   map[string]any `json:"graphic"`
}

type cloudList struct {
	Owner uint        `json:"owner"`
	Used  int64       `json:"used"`
	Items []cloudItem `json:"items"`
}

func docScanFixture(t *testing.T) *fixture {
	t.Helper()
	for _, key := range []string{"KEY", "KEY_FILE", "USER_BYTES", "ASSET_BYTES", "MAX_SIGNATURES", "MAX_STAMPS", "MAX_IMAGES", "MAX_TEMPLATES"} {
		t.Setenv("DOC_SCAN_"+key, "")
	}
	f := setup(t, docscan.New())
	tool := model.Tool{ID: "doc-scan", Enabled: true, GuestVisible: true, GuestUse: true, MemberVisible: true, MemberUse: true}
	if err := f.store.DB.Create(&tool).Error; err != nil {
		t.Fatal(err)
	}
	return f
}

func TestDocScanPrivateLibrary(t *testing.T) {
	f := docScanFixture(t)
	guest := f.client()
	expect(t, guest.request("GET", "/api/session", nil, false), 200)
	expect(t, guest.request("GET", docScanAssets, nil, false), 401)
	expect(t, guest.request("POST", docScanAssets, nil, true), 401)

	admin := f.admin()
	user := createUser(t, admin, "author", "user", nil)
	member := f.client()
	member.login(user.Username, adminPassword)
	body := map[string]any{
		"kind": "template", "name": "内部审阅模板", "tags": "机密", "favorite": true,
		"template": map[string]any{"text": "仅供 {自定义内容} 审阅", "custom": "甲方", "scope": "all"},
	}
	expect(t, member.request("POST", docScanAssets, body, false), 403)
	body["user_id"] = user.ID + 1
	expect(t, member.request("POST", docScanAssets, body, true), 400)
	delete(body, "user_id")
	res := member.request("POST", docScanAssets, body, true)
	expect(t, res, 201)
	item := decode[cloudItem](t, res)
	if item.ID == 0 || item.Version != 1 || item.Size <= 0 || item.CreatedAt == "" || item.UpdatedAt == "" || item.Template["custom"] != "甲方" {
		t.Fatalf("invalid created item: %+v", item)
	}
	path := docScanAssets + "/" + strconv.FormatUint(item.ID, 10)
	res = member.request("GET", docScanAssets, nil, false)
	expect(t, res, 200)
	list := decode[cloudList](t, res)
	if list.Owner != user.ID || list.Used != item.Size || len(list.Items) != 1 || list.Items[0].ID != item.ID ||
		list.Items[0].Name != body["name"] || list.Items[0].Tags != body["tags"] || !list.Items[0].Favorite ||
		list.Items[0].Template != nil || res.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("unexpected private listing: %+v", list)
	}
	res = member.request("GET", path, nil, false)
	expect(t, res, 200)
	if res.Header().Get("Cache-Control") != "no-store" || decode[cloudItem](t, res).Template["custom"] != "甲方" {
		t.Fatal("private content not returned safely")
	}
	expect(t, member.request("GET", path+"/thumbnail", nil, false), 204)
	expect(t, member.request("POST", docScanAssets+"?owner="+strconv.FormatUint(uint64(user.ID)+1, 10), body, true), 403)

	// 管理员也没有读取、引用或修改其他账号私有素材的特权；版本冲突不能暴露记录存在。
	res = admin.request("GET", docScanAssets, nil, false)
	expect(t, res, 200)
	other := decode[cloudList](t, res)
	if other.Owner == user.ID || other.Used != 0 || other.Items == nil || len(other.Items) != 0 {
		t.Fatalf("cross-account list: %+v", other)
	}
	missing := admin.request("GET", docScanAssets+"/9007199254740991", nil, false)
	expect(t, missing, 404)
	res = admin.request("GET", path, nil, false)
	expect(t, res, 404)
	if res.Body.String() != missing.Body.String() || res.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("foreign records must be indistinguishable from missing records")
	}
	ref := map[string]any{"kind": "template", "name": "引用", "template": map[string]any{"text": "copy", "assetId": item.ID}}
	expect(t, admin.request("POST", docScanAssets, ref, true), 400)
	body["version"] = 2
	expect(t, admin.request("PUT", path, body, true), 404)
	expect(t, admin.request("DELETE", path+"?version=1", nil, true), 404)

	body["version"], body["name"], body["favorite"] = 1, "重命名", false
	expect(t, member.request("PUT", path, body, false), 403)
	expect(t, member.request("DELETE", path+"?version=1", nil, false), 403)
	res = member.request("PUT", path, body, true)
	expect(t, res, 200)
	updated := decode[cloudItem](t, res)
	if updated.Version != 2 || updated.ID != item.ID || updated.Name != "重命名" || updated.Favorite || updated.CreatedAt != item.CreatedAt {
		t.Fatalf("update: %+v", updated)
	}
	expect(t, member.request("PUT", path, body, true), 409)
	expect(t, member.request("DELETE", path, nil, true), 400)
	expect(t, member.request("DELETE", path+"?version=1", nil, true), 409)
	expect(t, member.request("DELETE", path+"?version=2", nil, true), 204)
	expect(t, member.request("GET", path, nil, false), 404)
	var events []model.Audit
	if err := f.store.DB.Where("action LIKE ?", "doc-scan.%").Order("id").Find(&events).Error; err != nil {
		t.Fatal(err)
	}
	if len(events) != 3 {
		t.Fatalf("incorrect audit records: %+v", events)
	}
	for i, action := range []string{"create", "update", "delete"} {
		if events[i].Actor != user.Username || events[i].Action != "doc-scan.asset."+action || events[i].Target != "template" {
			t.Fatalf("incorrect or sensitive audit: %+v", events[i])
		}
	}
	policy := service.PolicyInput{Enabled: true, MemberVisible: true}
	expect(t, admin.request("PUT", "/api/admin/tools/doc-scan", policy, true), 200)
	expect(t, member.request("GET", docScanAssets, nil, false), 403)
	expect(t, member.request("POST", docScanAssets, body, true), 403)
}

func TestDocScanBoundedTransparentUploads(t *testing.T) {
	f := docScanFixture(t)
	admin := f.admin()
	// 未压缩的透明 PNG 超过平台通用的 1 MiB，解码后仍在素材配额内。
	img := image.NewNRGBA(image.Rect(0, 0, 600, 512))
	img.SetNRGBA(1, 1, color.NRGBA{R: 200, A: 127})
	for y := 10; y < 30; y++ {
		for x := 10; x < 30; x++ {
			img.SetNRGBA(x, y, color.NRGBA{R: 200, A: 127})
		}
	}
	var buf bytes.Buffer
	enc := png.Encoder{CompressionLevel: png.NoCompression}
	if err := enc.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	const prefix = "data:image/png;base64,"
	g := map[string]any{
		"png": prefix + base64.StdEncoding.EncodeToString(buf.Bytes()), "width": 600, "height": 512,
		"strokes": []any{map[string]any{"color": "#ab1290", "width": 3, "points": [][]float64{{1, 1, 1.2}, {24, 16, 0.6}}}},
	}
	body := map[string]any{"kind": "signature", "name": "签名", "graphic": g}
	res := admin.request("POST", docScanAssets, body, true)
	expect(t, res, 201)
	created := decode[cloudItem](t, res)
	path := docScanAssets + "/" + strconv.FormatUint(created.ID, 10)
	thumbnail := path + "/thumbnail"
	guest := f.client()
	expect(t, guest.request("GET", thumbnail, nil, false), 401)
	member := f.client()
	user := createUser(t, admin, "other", "user", nil)
	member.login(user.Username, adminPassword)
	res = member.request("GET", thumbnail+"?version=1", nil, false)
	expect(t, res, 404)
	missing := member.request("GET", docScanAssets+"/9007199254740991/thumbnail", nil, false)
	expect(t, missing, 404)
	if res.Body.String() != missing.Body.String() {
		t.Fatal("thumbnail revealed a foreign asset")
	}
	checkThumbnail := func(res *httptest.ResponseRecorder) {
		t.Helper()
		expect(t, res, 200)
		if res.Header().Get("Cache-Control") != "no-store" || res.Header().Get("Cross-Origin-Resource-Policy") != "same-origin" || res.Header().Get("Content-Type") != "image/png" {
			t.Fatalf("unsafe thumbnail headers: %v", res.Header())
		}
		picture, err := png.Decode(bytes.NewReader(res.Body.Bytes()))
		if err != nil {
			t.Fatal(err)
		}
		if b := picture.Bounds(); b.Dx() != 96 || b.Dy() != 82 || res.Body.Len() > 2048 {
			t.Fatalf("unexpected thumbnail bounds or size: %v, %d bytes", b, res.Body.Len())
		}
		_, _, _, alpha := picture.At(3, 3).RGBA()
		_, _, _, clear := picture.At(50, 50).RGBA()
		if alpha != 127*257 || clear != 0 {
			t.Fatalf("incorrect thumbnail transparency: %d %d", alpha, clear)
		}
	}
	checkThumbnail(admin.request("GET", thumbnail+"?version=1", nil, false))
	var previous struct{ Thumbnail []byte }
	if err := f.store.DB.Table("tool_doc_scan_assets").Where("id = ?", created.ID).Select("thumbnail").Take(&previous).Error; err != nil {
		t.Fatal(err)
	}
	if len(previous.Thumbnail) < 8 || bytes.HasPrefix(previous.Thumbnail[8:], []byte("\x89PNG")) {
		t.Fatal("thumbnail ciphertext missing or stored in plaintext")
	}
	body["version"] = created.Version
	expect(t, admin.request("PUT", path, body, true), 200)
	expect(t, admin.request("GET", thumbnail+"?version=1", nil, false), 409)
	// The previous backend can update original content without updating thumbnail storage.
	if err := f.store.DB.Table("tool_doc_scan_assets").Where("id = ?", created.ID).UpdateColumn("thumbnail", previous.Thumbnail).Error; err != nil {
		t.Fatal(err)
	}
	checkThumbnail(admin.request("GET", thumbnail+"?version=2", nil, false))
	res = admin.request("GET", path, nil, false)
	expect(t, res, 200)
	item := decode[cloudItem](t, res)
	encoded, _ := item.Graphic["png"].(string)
	if !strings.HasPrefix(encoded, prefix) || item.Graphic["strokes"] == nil {
		t.Fatal("missing saved graphic or vector strokes")
	}
	back, err := png.Decode(base64.NewDecoder(base64.StdEncoding, strings.NewReader(encoded[len(prefix):])))
	if err != nil {
		t.Fatal(err)
	}
	_, _, _, clear := back.At(0, 0).RGBA()
	_, _, _, partial := back.At(1, 1).RGBA()
	if clear != 0 || partial != 127*257 {
		t.Fatalf("lost transparency: %d %d", clear, partial)
	}
	g["png"] = prefix + strings.Repeat("A", 3<<20)
	expect(t, admin.request("PUT", path, body, true), 413)
	delete(body, "version")
	expect(t, admin.request("POST", docScanAssets, body, true), 413)

	// 其他写接口仍应在通用上限内完成绑定，不可随素材路由扩大。
	large := strings.Repeat(" ", 1<<20) + `{"name":"other"}`
	req := httptest.NewRequest("POST", "http://example.test/api/admin/groups", strings.NewReader(large))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-CSRF-Token", admin.csrf)
	for key, value := range admin.cookies {
		req.AddCookie(&http.Cookie{Name: key, Value: value})
	}
	res = httptest.NewRecorder()
	f.router.ServeHTTP(res, req)
	expect(t, res, 400)
}
