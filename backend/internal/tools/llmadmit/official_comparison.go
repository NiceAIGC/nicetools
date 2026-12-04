package llmadmit

import (
	"context"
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
	ProbeRejected  *bool  `json:"probe_rejected,omitempty"`
	RejectionCause string `json:"rejection_cause,omitempty"`
	Prompt         *int   `json:"prompt,omitempty"`
	Completion     *int   `json:"completion,omitempty"`
	Total          *int   `json:"total,omitempty"`
	CacheRead      *int   `json:"cache_read,omitempty"`
	CacheWrite     *int   `json:"cache_write,omitempty"`
	StreamComplete *bool  `json:"stream_complete,omitempty"`
}

type officialComparison struct {
	ID          uint                   `json:"id"`
	BatchID     uint                   `gorm:"index" json:"batch_id,omitempty"`
	RunID       string                 `gorm:"index:idx_llmadmit_compare" json:"run_id"`
	CaseID      string                 `gorm:"index:idx_llmadmit_compare" json:"case_id"`
	Model       string                 `json:"model"`
	RequestSHA  string                 `json:"request_sha256"`
	MaxTokens   int                    `json:"max_tokens"`
	Protocol    string                 `json:"protocol,omitempty"`
	StartedAt   time.Time              `json:"started_at"`
	Status      string                 `json:"status"`
	Supplier    comparisonSample       `gorm:"serializer:json" json:"supplier"`
	Official    comparisonSample       `gorm:"serializer:json" json:"official"`
	Differences []string               `gorm:"serializer:json" json:"differences"`
	GLM         *glmComparisonEvidence `gorm:"serializer:json" json:"glm,omitempty"`
}

func (officialComparison) TableName() string { return "tool_llmadmit_official_comparisons" }

type comparisonPlan struct {
	Eligible      bool                `json:"eligible"`
	Reason        string              `json:"reason,omitempty"`
	Configured    bool                `json:"configured"`
	CaseName      string              `json:"case_name"`
	SupplierModel string              `json:"supplier_model"`
	OfficialModel string              `json:"official_model,omitempty"`
	Requests      []comparisonRequest `json:"requests,omitempty"`
	Latest        *officialComparison `json:"latest,omitempty"`
	WholeCase     bool                `json:"whole_case,omitempty"`
}

func planComparison(run Run, row CaseResult, configured bool) comparisonPlan {
	p := comparisonPlan{Configured: configured, CaseName: row.Name, SupplierModel: run.Model}
	switch run.Status {
	case runSucceeded, runFailed, runAborted:
	default:
		p.Reason = "原任务结束后才能对照"
		return p
	}
	switch run.Model {
	case "kimi-k3", "kimi-k3.1-pro", "kimi-k3.1-pro-highspeed":
	default:
		p.Reason = "原任务模型名没有可确认的官方同名模型，不能自动改写请求"
		return p
	}
	if !k3.IsK3Suite(run.Suite) && !k3.IsProSuite(run.Suite) {
		p.Reason = "原任务未使用 Kimi 准入标准"
		return p
	}
	p.OfficialModel = run.Model
	p.Requests = replayRequests(run, row)
	for _, request := range p.Requests {
		if request.Reason == "" {
			p.Eligible = true
			break
		}
	}
	if !p.Eligible {
		p.Reason = "没有满足原样重放条件的请求，请查看留档原因"
	} else if !configured {
		p.Reason = "后端未配置 KIMI_OFFICIAL_API_KEY"
	}
	return p
}

func (m *Module) comparisonTarget(c *gin.Context) (Run, CaseResult, bool) {
	run, ok := m.findRun(c)
	if !ok {
		return run, CaseResult{}, false
	}
	var row CaseResult
	err := m.db.Where("run_id = ? AND case_id = ?", run.ID, c.Param("cid")).First(&row).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		module.Fail(c, service.Problem(404, "原任务没有此用例的结果记录"))
	} else if err != nil {
		module.Fail(c, service.DBError(err))
	}
	return run, row, err == nil
}

func (m *Module) getComparison(c *gin.Context) {
	run, item, ok := m.comparisonTarget(c)
	if !ok {
		return
	}
	if run.Suite == "glm-5.4-v1" {
		m.getGLMComparison(c, run, item)
		return
	}
	officialKey, keyErr := m.effectiveOfficialKey(c)
	if keyErr != nil {
		module.Fail(c, service.Problem(503, "无法读取个人官方 Key，请更换或删除后重试"))
		return
	}
	p := planComparison(run, item, officialKey != "")
	var last officialComparison
	err := m.db.Where("run_id = ? AND case_id = ?", run.ID, item.CaseID).Order("id DESC").First(&last).Error
	if err == nil {
		p.Latest = &last
	} else if !errors.Is(err, gorm.ErrRecordNotFound) {
		module.Fail(c, service.DBError(err))
		return
	}
	c.JSON(http.StatusOK, p)
}

func (m *Module) startComparison(c *gin.Context) {
	run, item, ok := m.comparisonTarget(c)
	if !ok {
		return
	}
	var input struct {
		Confirm   bool   `json:"confirm"`
		RequestID string `json:"request_id"`
	}
	if c.ShouldBindJSON(&input) != nil || !input.Confirm {
		module.Fail(c, service.Problem(400, "请确认本次请求范围"))
		return
	}
	if run.Suite == "glm-5.4-v1" {
		m.startGLMComparison(c, run, item)
		return
	}
	officialKey, keyErr := m.effectiveOfficialKey(c)
	if keyErr != nil {
		module.Fail(c, service.Problem(503, "无法读取个人官方 Key，请更换或删除后重试"))
		return
	}
	plan := planComparison(run, item, officialKey != "")
	if !plan.Configured {
		module.Fail(c, service.Problem(409, "服务端尚未配置 Kimi 官方 Key，请联系维护人员"))
		return
	}
	if !plan.Eligible {
		module.Fail(c, service.Problem(409, plan.Reason))
		return
	}
	if len(run.APIKey) > 256 {
		module.Fail(c, service.Problem(400, "供应商 Key 长度不能超过 256"))
		return
	}
	if run.APIKey == "" || run.APIKey == officialKey || run.APIKey == m.officialKey ||
		strings.Contains(run.BaseURL, officialKey) || bytesContainKey([]byte(run.BaseURL), m.officialKey) {
		module.Fail(c, service.Problem(400, "原任务没有可用的独立供应商 Key，请先用供应商 Key 创建测试任务"))
		return
	}
	var request comparisonRequest
	for _, candidate := range plan.Requests {
		if candidate.ID == input.RequestID && candidate.Reason == "" {
			request = candidate
			break
		}
	}
	if request.ID == "" {
		module.Fail(c, service.Problem(409, "请选择仍可重放的原始请求"))
		return
	}
	if bytesContainKey(request.payload, officialKey) || bytesContainKey(request.payload, m.officialKey) || bytesContainKey(request.payload, run.APIKey) {
		module.Fail(c, service.Problem(400, "原始请求体含凭据，无法重放"))
		return
	}
	key := run.ID + "/" + item.CaseID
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
	result := executeComparison(c.Request.Context(), run, item.CaseID, request, officialKey, kimiOfficialBase)
	if err := m.db.Create(&result).Error; err != nil {
		module.Fail(c, service.DBError(err))
		return
	}
	c.JSON(http.StatusCreated, result)
}

func (r *Runner) tryComparisonSlot() bool {
	r.dispatchMu.Lock()
	defer r.dispatchMu.Unlock()
	if r.standby.Load() {
		return false
	}
	var queued int64
	return r.db.Model(&Run{}).Where("status = ?", runQueued).Count(&queued).Error == nil && queued == 0 && r.tryAcquire()
}

func bytesContainKey(payload []byte, key string) bool {
	return key != "" && strings.Contains(string(payload), key)
}

func executeComparison(ctx context.Context, run Run, caseID string, request comparisonRequest, key, officialBase string) officialComparison {
	result := officialComparison{RunID: run.ID, CaseID: caseID, Model: run.Model, Protocol: request.Protocol, MaxTokens: request.MaxTokens, RequestSHA: sha256Of(string(request.payload)), StartedAt: time.Now().UTC(), Status: "证据不足", Differences: []string{}}
	provider := suite.Target{BaseURL: run.BaseURL, APIKey: run.APIKey, Model: run.Model}
	official := suite.Target{BaseURL: officialBase, APIKey: key, Model: run.Model}
	client := suite.NewNoRedirectClient()
	a := callComparisonRequest(ctx, client, provider, request, "")
	z := callComparisonRequest(ctx, client, official, request, officialBase)
	result.Supplier = summarizeComparison(request, caseID, a, k3.IsProSuite(run.Suite))
	result.Official = summarizeComparison(request, caseID, z, k3.IsProSuite(run.Suite))
	result.Status, result.Differences = compareObservations(result.Supplier, result.Official)
	return result
}

func summarizeComparison(request comparisonRequest, caseID string, r suite.CallResult, strict bool) comparisonSample {
	s := comparisonSample{HTTP: r.HTTPStatus, ContentPresent: strings.TrimSpace(r.Content) != ""}
	if caseID == "M-15" || caseID == "M-27" {
		s.RejectionCause = k3.ComparisonParameterRejection(caseID, r)
		rejected := s.RejectionCause != ""
		s.ProbeRejected = &rejected
	}
	switch r.ErrKind {
	case "transport", "client":
		s.Error = r.ErrKind
	}
	switch r.FinishReason {
	case "stop", "length", "tool_calls", "content_filter":
		s.Finish = r.FinishReason
	}
	if request.Stream && r.HTTPStatus == 200 {
		s.Envelope = r.StreamAudit != nil && r.StreamAudit.Frames > 0
		complete := s.Envelope && r.StreamAudit.Done && r.StreamAudit.Finished && len(r.StreamAudit.Issues) == 0
		s.StreamComplete = &complete
		if r.StreamAudit != nil {
			setComparisonUsage(&s, r.StreamAudit.FinalUsage, "chat")
		}
		return s
	}
	if request.Protocol != "chat" {
		var envelope struct {
			Object, Type, Status string
			StopReason           string `json:"stop_reason"`
			Content              []struct{ Type, Text string }
			Output               []struct {
				Type    string
				Content []struct{ Type, Text string }
			}
			Error json.RawMessage
			Usage json.RawMessage
		}
		if json.Unmarshal([]byte(r.Raw), &envelope) == nil {
			s.Error = comparisonError(envelope.Error, s.Error)
			setComparisonUsage(&s, envelope.Usage, request.Protocol)
			if request.Protocol == "responses" {
				s.Envelope, s.Finish = envelope.Object == "response" && envelope.Status != "" && envelope.Output != nil, safeFinish(envelope.Status)
				for _, output := range envelope.Output {
					for _, part := range output.Content {
						s.ContentPresent = s.ContentPresent || (part.Type == "output_text" && strings.TrimSpace(part.Text) != "")
					}
				}
			} else {
				s.Envelope, s.Finish = envelope.Type == "message" && envelope.StopReason != "" && envelope.Content != nil, safeFinish(envelope.StopReason)
				for _, part := range envelope.Content {
					s.ContentPresent = s.ContentPresent || (part.Type == "text" && strings.TrimSpace(part.Text) != "")
				}
			}
		}
		return s
	}
	var envelope struct {
		Object  string          `json:"object"`
		Error   json.RawMessage `json:"error"`
		Usage   json.RawMessage `json:"usage"`
		Choices []struct {
			Message struct {
				Content *string `json:"content"`
			} `json:"message"`
			Finish string `json:"finish_reason"`
		} `json:"choices"`
	}
	if json.Unmarshal([]byte(r.Raw), &envelope) == nil {
		if envelope.Object == "chat.completion" && len(envelope.Choices) > 0 {
			s.Envelope = envelope.Choices[0].Finish != "" &&
				(envelope.Choices[0].Message.Content != nil || len(r.ToolCalls) > 0 || r.Reasoning != "")
		}
		s.Error = comparisonError(envelope.Error, s.Error)
		setComparisonUsage(&s, envelope.Usage, "chat")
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

func comparisonError(raw json.RawMessage, fallback string) string {
	if len(raw) > 0 && string(raw) != "null" {
		var fields map[string]json.RawMessage
		if json.Unmarshal(raw, &fields) == nil && len(fields) > 0 {
			return "upstream_error"
		}
	}
	return fallback
}

func safeFinish(value string) string {
	switch value {
	case "stop", "length", "tool_calls", "content_filter", "end_turn", "max_tokens", "tool_use", "stop_sequence",
		"completed", "incomplete", "failed", "cancelled", "in_progress", "queued":
		return value
	default:
		return ""
	}
}

func setComparisonUsage(sample *comparisonSample, raw json.RawMessage, protocol string) {
	var u struct {
		Prompt        *int `json:"prompt_tokens"`
		Completion    *int `json:"completion_tokens"`
		Input         *int `json:"input_tokens"`
		Output        *int `json:"output_tokens"`
		Total         *int `json:"total_tokens"`
		Read          *int `json:"cache_read_input_tokens"`
		Write         *int `json:"cache_creation_input_tokens"`
		PromptDetails struct {
			Cached *int `json:"cached_tokens"`
			Write  *int `json:"cache_write_tokens"`
		} `json:"prompt_tokens_details"`
		InputDetails struct {
			Cached *int `json:"cached_tokens"`
			Write  *int `json:"cache_write_tokens"`
		} `json:"input_tokens_details"`
	}
	if json.Unmarshal(raw, &u) != nil {
		return
	}
	sample.Total = u.Total
	switch protocol {
	case "chat":
		sample.Prompt, sample.Completion, sample.CacheRead, sample.CacheWrite = u.Prompt, u.Completion, u.PromptDetails.Cached, u.PromptDetails.Write
	case "responses":
		sample.Prompt, sample.Completion, sample.CacheRead, sample.CacheWrite = u.Input, u.Output, u.InputDetails.Cached, u.InputDetails.Write
	case "messages":
		sample.Prompt, sample.Completion, sample.CacheRead, sample.CacheWrite = u.Input, u.Output, u.Read, u.Write
	}
}

func compareObservations(a, z comparisonSample) (string, []string) {
	if z.ProbeRejected != nil && *z.ProbeRejected {
		if a.ProbeRejected != nil && *a.ProbeRejected {
			if a.RejectionCause != z.RejectionCause && a.RejectionCause != "" && z.RejectionCause != "" {
				return "存在差异", []string{"两侧均拒绝，但结构化错误给出的原因不同"}
			}
			return "可比指标一致", []string{"两侧均返回与本用例对应的结构化参数拒绝"}
		}
		if a.HTTP == 200 && a.Envelope {
			return "存在差异", []string{"官方明确拒绝该探针，供应商返回有效 Chat 响应"}
		}
		return "证据不足", []string{"官方明确拒绝该探针，供应商回包无法归因为同一参数"}
	}
	if (z.HTTP == 400 || z.HTTP == 422) && z.Error == "upstream_error" {
		if a.HTTP == 200 && a.Envelope {
			return "存在差异", []string{"官方返回结构化请求拒绝，供应商返回有效响应"}
		}
		return "证据不足", []string{"官方返回结构化请求拒绝，现有字段不足以确认双方拒绝原因相同"}
	}
	if z.HTTP != 200 || z.Error == "transport" || z.Error == "upstream_error" {
		reason := "HTTP " + strconv.Itoa(z.HTTP)
		if z.Error == "transport" {
			reason = "连接异常或超时"
		} else if z.Error == "upstream_error" {
			reason = "官方响应含错误对象"
		}
		return "官方请求不可用", []string{"官方请求失败（" + reason + "），本次不判断供应商异常"}
	}
	if z.ProbeRejected != nil {
		if z.Envelope && a.ProbeRejected != nil && *a.ProbeRejected {
			return "存在差异", []string{"官方返回有效 Chat 响应，供应商明确拒绝该探针"}
		}
		return "证据不足", []string{"官方返回 HTTP 200，无法单凭响应确认参数实际生效"}
	}
	changes := []string{}
	add := func(diff bool, label string) {
		if diff {
			changes = append(changes, label)
		}
	}
	add(a.HTTP != z.HTTP, "HTTP 状态")
	add(a.Error != z.Error, "解析或传输状态")
	add(a.Envelope != z.Envelope, "响应结构")
	add(a.Finish != z.Finish, "结束原因")
	add(a.ContentPresent != z.ContentPresent, "正文是否可用")
	add(boolDiff(a.JSONValid, z.JSONValid), "JSON 是否有效")
	add(boolDiff(a.ExpectedFields, z.ExpectedFields), "指定字段及值")
	add(tokenText(a.Prompt) != tokenText(z.Prompt), "输入 Token")
	add(tokenText(a.Completion) != tokenText(z.Completion), "输出 Token")
	add(tokenText(a.Total) != tokenText(z.Total), "总 Token")
	add(tokenText(a.CacheRead) != tokenText(z.CacheRead), "缓存读取 Token")
	add(tokenText(a.CacheWrite) != tokenText(z.CacheWrite), "缓存写入 Token")
	add(boolDiff(a.StreamComplete, z.StreamComplete), "SSE 完整性")
	if len(changes) > 0 {
		return "存在差异", changes
	}
	if !z.Envelope || (z.StreamComplete != nil && !*z.StreamComplete) || (z.ExpectedFields != nil && !*z.ExpectedFields) {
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
