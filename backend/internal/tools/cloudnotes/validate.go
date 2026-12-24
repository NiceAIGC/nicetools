package cloudnotes

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/gin-gonic/gin"

	"nicetools/backend/internal/module"
	"nicetools/backend/internal/service"
)

type createInput struct {
	Title     string     `json:"title"`
	Content   string     `json:"content"`
	Pinned    bool       `json:"pinned"`
	ExpiresAt *time.Time `json:"expires_at"`
	Password  *string    `json:"password"`
}

// optionalTime 区分“字段缺省”（Set=false）与显式 null（Set=true, Value=nil）。
type optionalTime struct {
	Set   bool
	Value *time.Time
}

func (o *optionalTime) UnmarshalJSON(data []byte) error {
	o.Set = true
	if string(data) == "null" {
		o.Value = nil
		return nil
	}
	var t time.Time
	if err := json.Unmarshal(data, &t); err != nil {
		return err
	}
	o.Value = &t
	return nil
}

type patchInput struct {
	Version   *uint64      `json:"version"`
	Title     *string      `json:"title"`
	Content   *string      `json:"content"`
	Pinned    *bool        `json:"pinned"`
	ExpiresAt optionalTime `json:"expires_at"`
}

type unlockInput struct {
	Password string `json:"password"`
}

type lockInput struct {
	Version  uint64 `json:"version"`
	Password string `json:"password"`
}

type resetLockInput struct {
	Version         uint64 `json:"version"`
	AccountPassword string `json:"account_password"`
}

type sharePutInput struct {
	Password  string     `json:"password"`
	ExpiresAt *time.Time `json:"expires_at"`
	MaxReads  *int       `json:"max_reads"`
}

type shareOpenInput struct {
	Token    string `json:"token"`
	Password string `json:"password"`
}

// bind 严格绑定 JSON：拒绝未知字段、尾随内容和超限请求体。
func bind(c *gin.Context, in any) bool {
	dec := json.NewDecoder(c.Request.Body)
	dec.DisallowUnknownFields()
	err := dec.Decode(in)
	if err == nil {
		if extra := dec.Decode(&struct{}{}); errors.Is(extra, io.EOF) {
			return true
		} else if extra == nil {
			err = errors.New("trailing json")
		} else {
			err = extra
		}
	}
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		module.Fail(c, service.Problem(413, "请求内容过大，请缩小便签正文"))
	} else {
		module.Fail(c, service.Problem(400, "请求 JSON 格式或字段无效"))
	}
	return false
}

func noteID(c *gin.Context) (uint64, bool) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 53)
	if err != nil || id == 0 {
		module.Fail(c, service.Problem(400, "便签 ID 无效"))
		return 0, false
	}
	return id, true
}

func normalizeTitle(value string) (string, error) {
	title := strings.TrimSpace(value)
	if !utf8.ValidString(title) || utf8.RuneCountInString(title) > maxTitleRunes || strings.IndexFunc(title, unicode.IsControl) >= 0 {
		return "", service.Problem(400, "便签标题须为 0–100 个字符且不能包含控制字符")
	}
	return title, nil
}

func validateContent(content string, limit int64) error {
	if !utf8.ValidString(content) {
		return service.Problem(400, "便签内容须为合法 UTF-8 文本")
	}
	if content == "" {
		return service.Problem(400, "便签内容不能为空")
	}
	if int64(len(content)) > limit {
		return service.Problem(413, "便签正文不能超过 "+strconv.FormatInt(limit, 10)+" 字节，请缩短内容")
	}
	return nil
}

func validatePassword(password string, min int) error {
	if !utf8.ValidString(password) {
		return service.Problem(400, "密码须为合法 UTF-8 文本")
	}
	n := utf8.RuneCountInString(password)
	if n < min || n > maxPasswordRunes {
		return service.Problem(400, "密码长度须为 "+strconv.Itoa(min)+"–"+strconv.Itoa(maxPasswordRunes)+" 个字符")
	}
	return nil
}

func validateExpiry(t *time.Time, now time.Time, maxDays int) error {
	if t == nil {
		return nil
	}
	if !t.After(now) {
		return service.Problem(400, "过期时间必须晚于当前时间")
	}
	if t.After(now.Add(time.Duration(maxDays) * 24 * time.Hour)) {
		return service.Problem(400, "过期时间不能超过 "+strconv.Itoa(maxDays)+" 天")
	}
	return nil
}

func utcOrNil(t *time.Time) *time.Time {
	if t == nil {
		return nil
	}
	v := t.UTC()
	return &v
}

// previewOf 取正文前 120 个非空白字符，空白折叠为单个空格，仅用于列表展示。
func previewOf(content string) string {
	var b strings.Builder
	count := 0
	space := false
	for _, r := range content {
		if count >= maxPreviewRunes {
			break
		}
		if unicode.IsSpace(r) {
			if b.Len() > 0 {
				space = true
			}
			continue
		}
		if space {
			b.WriteByte(' ')
			space = false
		}
		b.WriteRune(r)
		count++
	}
	return b.String()
}

func resolveMaxReads(in *int, cfg Config) (int, error) {
	n := cfg.ShareDefaultReads
	if in != nil {
		n = *in
	}
	if n < 0 || n > cfg.MaxShareReads {
		return 0, service.Problem(400, "分享阅读次数须为 0（不限）或不超过 "+strconv.Itoa(cfg.MaxShareReads))
	}
	return n, nil
}

// newPasswordOrEmpty 把创建请求里可选的 password 归一化为“是否设锁 + 明文”。
func newPasswordOrEmpty(p *string, cfg Config) (string, bool, error) {
	if p == nil || *p == "" {
		return "", false, nil
	}
	if err := validatePassword(*p, cfg.PasswordMin); err != nil {
		return "", false, err
	}
	return *p, true, nil
}
