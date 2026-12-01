package llmadmit

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"

	"nicetools/backend/internal/module"
	"nicetools/backend/internal/service"
	"nicetools/backend/internal/tools/llmadmit/k3"
	"nicetools/backend/internal/tools/llmadmit/suite"
)

const kimiOfficialBase = "https://api.moonshot.cn/v1"

type comparisonSample struct {
	HTTP           int    `json:"http"`
	Error          string `json:"error,omitempty"`
	Envelope       bool   `json:"envelope"`
	ContentPresent bool   `json:"content_present"`
	Finish         string `json:"finish,omitempty"`
	JSONValid      *bool  `json:"json_valid,omitempty"`
	ExpectedFields *bool  `json:"expected_fields,omitempty"`
	Prompt         *int   `json:"prompt,omitempty"`
	Completion     *int   `json:"completion,omitempty"`
	Total          *int   `json:"total,omitempty"`
}

type officialComparison struct {
	ID          uint             `json:"id"`
	RunID       string           `gorm:"index:idx_llmadmit_compare" json:"run_id"`
	CaseID      string           `gorm:"index:idx_llmadmit_compare" json:"case_id"`
	Model       string           `json:"model"`
	RequestSHA  string           `json:"request_sha256"`
	MaxTokens   int              `json:"max_tokens"`
	StartedAt   time.Time        `json:"started_at"`
	Status      string           `json:"status"`
	Supplier    comparisonSample `gorm:"serializer:json" json:"supplier"`
	Official    comparisonSample `gorm:"serializer:json" json:"official"`
	Differences []string         `gorm:"serializer:json" json:"differences"`
}

func (officialComparison) TableName() string { return "tool_llmadmit_official_comparisons" }

type comparisonPlan struct {
	Eligible      bool                `json:"eligible"`
	Reason        string              `json:"reason,omitempty"`
	Configured    bool                `json:"configured"`
	CaseName      string              `json:"case_name"`
	SupplierModel string              `json:"supplier_model"`
	OfficialModel string              `json:"official_model,omitempty"`
	MaxTokens     int                 `json:"-"`
	Latest        *officialComparison `json:"latest,omitempty"`
}

var comparisonCaps = map[string]int{"M-02": 32, "M-16": 512, "M-17": 1024}

func comparisonBudget(standard, id string) (int, bool) {
	cap, ok := comparisonCaps[id]
	if ok && k3.IsProSuite(standard) {
		if id == "M-02" {
			return 256, true
		}
		return 1024, true
	}
	return cap, ok
}

func probeBudget(body map[string]any) int {
	if n, ok := body["max_completion_tokens"].(int); ok {
		return n
	}
	n, _ := body["max_tokens"].(int)
	return n
}

func planComparison(run Run, item suite.Case, configured bool) comparisonPlan {
	p := comparisonPlan{Configured: configured, CaseName: item.Name, SupplierModel: run.Model}
	switch run.Status {
	case runSucceeded, runFailed, runAborted:
	default:
		p.Reason = "原任务结束后才能对照"
		return p
	}
	cap, supported := comparisonBudget(run.Suite, item.ID)
	if !supported {
		p.Reason = "此用例暂不支持官方对照。目前支持 M-02、M-16、M-17"
		return p
	}
	if (!k3.IsK3Suite(run.Suite) && !k3.IsProSuite(run.Suite)) || (run.Model != "kimi-k3" && run.Model != "kimi-k3.1-pro") {
		p.Reason = "仅支持已明确匹配的官方模型 kimi-k3 和 kimi-k3.1-pro，请核对原任务模型名称"
		return p
	}
	p.Eligible, p.OfficialModel, p.MaxTokens = true, run.Model, cap
	if !configured {
		p.Reason = "后端未配置 KIMI_OFFICIAL_API_KEY"
	}
	return p
}

func (m *Module) comparisonTarget(c *gin.Context) (Run, suite.Case, bool) {
	run, ok := m.findRun(c)
	if !ok {
		return run, suite.Case{}, false
	}
	id := c.Param("cid")
	var count int64
	if err := m.db.Model(&CaseResult{}).Where("run_id = ? AND case_id = ?", run.ID, id).Count(&count).Error; err != nil {
		module.Fail(c, service.DBError(err))
		return run, suite.Case{}, false
	}
	if count > 0 {
		for _, item := range m.runner.suites[run.Suite].Cases {
			if item.ID == id {
				return run, item, true
			}
		}
	}
	module.Fail(c, service.Problem(404, "原任务中没有可执行的此用例定义"))
	return run, suite.Case{}, false
}

func (m *Module) getComparison(c *gin.Context) {
	if !m.requireAdminUser(c) {
		return
	}
	run, item, ok := m.comparisonTarget(c)
	if !ok {
		return
	}
	p := planComparison(run, item, m.officialKey != "")
	var last officialComparison
	err := m.db.Where("run_id = ? AND case_id = ?", run.ID, item.ID).Order("id DESC").First(&last).Error
	if err == nil {
		p.Latest = &last
	} else if !errors.Is(err, gorm.ErrRecordNotFound) {
		module.Fail(c, service.DBError(err))
		return
	}
	c.JSON(http.StatusOK, p)
}

func (m *Module) startComparison(c *gin.Context) {
	if !m.requireAdminUser(c) {
		return
	}
	run, item, ok := m.comparisonTarget(c)
	if !ok {
		return
	}
	var input struct {
		Confirm bool `json:"confirm"`
	}
	if c.ShouldBindJSON(&input) != nil || !input.Confirm {
		module.Fail(c, service.Problem(400, "请确认本次请求范围"))
		return
	}
	plan := planComparison(run, item, m.officialKey != "")
	if !plan.Eligible || !plan.Configured {
		module.Fail(c, service.Problem(409, plan.Reason))
		return
	}
	if len(run.APIKey) > 256 {
		module.Fail(c, service.Problem(400, "供应商 Key 长度不能超过 256"))
		return
	}
	if run.APIKey == "" || run.APIKey == m.officialKey || strings.Contains(run.BaseURL, m.officialKey) {
		module.Fail(c, service.Problem(400, "原任务没有可用的独立供应商 Key，请先用供应商 Key 创建测试任务"))
		return
	}
	key := run.ID + "/" + item.ID
	if _, running := m.activeComparisons.LoadOrStore(key, true); running {
		module.Fail(c, service.Problem(409, "该用例正在执行官方对照"))
		return
	}
	defer m.activeComparisons.Delete(key)
	if !m.runner.tryComparisonSlot() {
		module.Fail(c, service.Problem(409, "测试队列繁忙，请稍后再试"))
		return
	}
	defer func() { m.runner.releaseSlot(); m.runner.dispatch() }()
	result := executeComparison(c.Request.Context(), run, item, plan, m.officialKey, kimiOfficialBase)
	if err := m.db.Create(&result).Error; err != nil {
		module.Fail(c, service.DBError(err))
		return
	}
	c.JSON(http.StatusCreated, result)
}

func (r *Runner) tryComparisonSlot() bool {
	r.dispatchMu.Lock()
	defer r.dispatchMu.Unlock()
	var queued int64
	return r.db.Model(&Run{}).Where("status = ?", runQueued).Count(&queued).Error == nil && queued == 0 && r.tryAcquire()
}

func executeComparison(ctx context.Context, run Run, item suite.Case, plan comparisonPlan, key, officialBase string) officialComparison {
	result := officialComparison{RunID: run.ID, CaseID: item.ID, Model: plan.OfficialModel, MaxTokens: plan.MaxTokens, StartedAt: time.Now().UTC(), Status: "证据不足", Differences: []string{}}
	provider := suite.Target{BaseURL: run.BaseURL, APIKey: run.APIKey, Model: run.Model}
	official := suite.Target{BaseURL: officialBase, APIKey: key, Model: plan.OfficialModel}
	cc := &suite.CaseCtx{Context: ctx, Target: provider, Client: suite.NewNoRedirectClient()}
	used := false
	cc.CompareChat = func(body map[string]any) suite.CallResult {
		if used {
			return suite.CallResult{ErrKind: "unsupported"}
		}
		used = true
		// 白名单用例固定为一次非流式 Chat。未来用例变化时停止，避免超出确认的预算。
		if probeBudget(body) != plan.MaxTokens || body["stream"] == true || ctx.Err() != nil {
			return suite.CallResult{ErrKind: "unsupported"}
		}
		body["model"] = provider.Model
		payload, err := json.Marshal(body)
		if err != nil {
			return suite.CallResult{ErrKind: "client"}
		}
		checksum := sha256.Sum256(payload)
		result.RequestSHA = hex.EncodeToString(checksum[:])
		a := cc.Client.ChatRaw(ctx, provider, bytes.NewReader(payload), int64(len(payload)), false, 20*time.Second)
		z := suite.NewNoRedirectClient().ChatRaw(ctx, official, bytes.NewReader(payload), int64(len(payload)), false, 20*time.Second)
		result.Supplier = summarizeComparison(item.ID, a, k3.IsProSuite(run.Suite))
		result.Official = summarizeComparison(item.ID, z, k3.IsProSuite(run.Suite))
		result.Status, result.Differences = compareObservations(result.Supplier, result.Official)
		return a
	}
	// 复用现有用例的请求构造。旧标准的 Outcome 不参与对照裁决。
	_ = item.Run(cc)
	return result
}

func summarizeComparison(caseID string, r suite.CallResult, strict bool) comparisonSample {
	s := comparisonSample{HTTP: r.HTTPStatus, ContentPresent: strings.TrimSpace(r.Content) != ""}
	switch r.ErrKind {
	case "transport", "client":
		s.Error = r.ErrKind
	}
	switch r.FinishReason {
	case "stop", "length", "tool_calls", "content_filter":
		s.Finish = r.FinishReason
	}
	var envelope struct {
		Object string          `json:"object"`
		Error  json.RawMessage `json:"error"`
		Usage  *struct {
			Prompt     *int `json:"prompt_tokens"`
			Completion *int `json:"completion_tokens"`
			Total      *int `json:"total_tokens"`
		} `json:"usage"`
		Choices []struct {
			Message struct {
				Content *string `json:"content"`
			} `json:"message"`
			Finish string `json:"finish_reason"`
		} `json:"choices"`
	}
	if json.Unmarshal([]byte(r.Raw), &envelope) == nil {
		if envelope.Object == "chat.completion" && len(envelope.Choices) > 0 {
			s.Envelope = envelope.Choices[0].Message.Content != nil && envelope.Choices[0].Finish != ""
		}
		if len(envelope.Error) > 0 && string(envelope.Error) != "null" {
			s.Error = "upstream_error"
		}
		if envelope.Usage != nil {
			s.Prompt, s.Completion, s.Total = envelope.Usage.Prompt, envelope.Usage.Completion, envelope.Usage.Total
		}
	}
	if caseID == "M-16" || caseID == "M-17" {
		var obj map[string]any
		valid := json.Unmarshal([]byte(r.Content), &obj) == nil && obj != nil
		field := "city"
		if caseID != "M-16" {
			field = "name"
		}
		matched := valid && obj[field] == "北京" && obj["temp"] == float64(26) && (!strict || caseID == "M-16" || len(obj) == 2)
		s.JSONValid, s.ExpectedFields = &valid, &matched
	}
	return s
}

func compareObservations(a, z comparisonSample) (string, []string) {
	if z.HTTP != 200 || z.Error == "transport" || z.Error == "upstream_error" {
		reason := "HTTP " + strconv.Itoa(z.HTTP)
		if z.Error == "transport" {
			reason = "连接异常或超时"
		} else if z.Error == "upstream_error" {
			reason = "官方响应含错误对象"
		}
		return "官方请求不可用", []string{"官方请求失败（" + reason + "），本次不判断供应商异常"}
	}
	changes := []string{}
	add := func(diff bool, label string) {
		if diff {
			changes = append(changes, label)
		}
	}
	add(a.HTTP != z.HTTP, "HTTP 状态")
	add(a.Error != z.Error, "解析或传输状态")
	add(a.Envelope != z.Envelope, "Chat 响应结构")
	add(a.Finish != z.Finish, "结束原因")
	add(a.ContentPresent != z.ContentPresent, "正文是否可用")
	add(boolDiff(a.JSONValid, z.JSONValid), "JSON 是否有效")
	add(boolDiff(a.ExpectedFields, z.ExpectedFields), "指定字段及值")
	add(tokenText(a.Prompt) != tokenText(z.Prompt), "输入 Token")
	add(tokenText(a.Completion) != tokenText(z.Completion), "输出 Token")
	add(tokenText(a.Total) != tokenText(z.Total), "总 Token")
	if len(changes) > 0 {
		return "存在差异", changes
	}
	if !z.Envelope || !z.ContentPresent || z.Prompt == nil || z.Completion == nil || z.Total == nil || *z.Prompt <= 0 || *z.Total <= 0 || (z.ExpectedFields != nil && !*z.ExpectedFields) {
		return "证据不足", []string{"两侧可见字段相同，但未获得足够的可验证结果"}
	}
	return "可比指标一致", changes
}

func boolDiff(a, b *bool) bool {
	if a == nil || b == nil {
		return a != b
	}
	return *a != *b
}

func tokenText(n *int) string {
	if n == nil {
		return "-"
	}
	return strconv.Itoa(*n)
}
