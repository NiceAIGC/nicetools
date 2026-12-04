package llmadmit

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
	"nicetools/backend/internal/module"
	"nicetools/backend/internal/service"
	"nicetools/backend/internal/tools/llmadmit/glm54"
	"nicetools/backend/internal/tools/llmadmit/suite"
)

type glmComparisonEvidence struct {
	InFlight      string        `json:"in_flight,omitempty"`
	OfficialModel string        `json:"official_model"`
	OfficialBase  string        `json:"official_base"`
	Official      suite.Outcome `json:"official"`
	Supplier      suite.Outcome `json:"supplier"`
}

func glmComparisonStatus(a, b string) string {
	switch {
	case a == suite.StatusPassed && b == suite.StatusPassed:
		return "兼容"
	case a == suite.StatusPassed && b == suite.StatusFailed:
		return "供应商异常"
	case a == suite.StatusFailed && b == suite.StatusPassed:
		return "官方异常"
	case a == suite.StatusFailed && b == suite.StatusFailed:
		return "双方失败，需核查"
	default:
		return "证据不足"
	}
}

func (m *Module) glmOfficialProfile(c *gin.Context) (personalOfficialKey, error) {
	var row personalOfficialKey
	user := module.CurrentUser(c)
	if user == nil {
		return row, nil
	}
	err := m.db.First(&row, user.ID).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return personalOfficialKey{}, nil
	}
	return row, err
}

func (m *Module) glmPlan(c *gin.Context, run Run, item CaseResult) (comparisonPlan, personalOfficialKey, suite.Case, error) {
	p := comparisonPlan{WholeCase: true, CaseName: item.Name, SupplierModel: run.Model}
	profile, err := m.glmOfficialProfile(c)
	if err != nil {
		return p, profile, suite.Case{}, err
	}
	p.Configured = profile.Provider != "" && profile.BaseURL != "" && profile.Model != "" && len(profile.Encrypted) > 0
	p.OfficialModel = profile.Model
	switch run.Status {
	case runSucceeded, runFailed, runAborted:
	default:
		p.Reason = "原任务结束后才能对照"
		return p, profile, suite.Case{}, nil
	}
	for _, test := range glm54.Suite().Cases {
		if test.ID == item.CaseID {
			p.Eligible = !test.Disabled && !strings.HasPrefix(test.ID, "GLM-B-")
			if strings.HasPrefix(test.ID, "GLM-B-") {
				p.Reason = "性能档需单独运行"
			}
			return p, profile, test, nil
		}
	}
	p.Reason = "当前标准找不到此用例"
	return p, profile, suite.Case{}, nil
}

func (m *Module) getGLMComparison(c *gin.Context, run Run, item CaseResult) {
	p, _, _, err := m.glmPlan(c, run, item)
	if err != nil {
		module.Fail(c, service.DBError(err))
		return
	}
	var latest officialComparison
	err = m.db.Where("run_id = ? AND case_id = ? AND COALESCE(batch_id, 0) = 0", run.ID, item.CaseID).Order("id DESC").First(&latest).Error
	if err == nil {
		p.Latest = &latest
	} else if !errors.Is(err, gorm.ErrRecordNotFound) {
		module.Fail(c, service.DBError(err))
		return
	}
	c.JSON(200, p)
}

func (m *Module) startGLMComparison(c *gin.Context, run Run, item CaseResult) {
	p, profile, test, err := m.glmPlan(c, run, item)
	if err != nil {
		module.Fail(c, service.DBError(err))
		return
	}
	if !p.Eligible || !p.Configured {
		module.Fail(c, service.Problem(409, "请先配置个人官方基准，并选择已结束任务的可执行用例"))
		return
	}
	officialKey, err := m.decryptOfficialKey(profile)
	if err != nil || officialKey == "" {
		module.Fail(c, service.Problem(409, "无法读取官方基准 Key"))
		return
	}
	input := officialProfileInput{Provider: profile.Provider, BaseURL: profile.BaseURL, Model: profile.Model, Key: officialKey}
	if input.validate() != nil || run.APIKey == "" || run.APIKey == officialKey || strings.Contains(run.BaseURL, officialKey) ||
		strings.Contains(profile.BaseURL, run.APIKey) || strings.Contains(profile.Model, run.APIKey) ||
		strings.EqualFold(strings.TrimRight(run.BaseURL, "/"), input.BaseURL) {
		module.Fail(c, service.Problem(400, "官方与供应商需要独立的端点及凭据"))
		return
	}
	if !m.runner.tryComparisonSlot() {
		module.Fail(c, service.Problem(409, "测试队列繁忙，请稍后再试"))
		return
	}
	defer func() { m.runner.releaseSlot(); m.runner.dispatch() }()
	media := func(name string) string {
		if m.runner.origin == "" || run.MediaToken == "" {
			return ""
		}
		return fmt.Sprintf("%s/api/tools/llm-admission/pub/media/%s/%s", m.runner.origin, run.MediaToken, name)
	}
	// A bounded server context lets the evidence finish saving when the browser is closed.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(c.Request.Context()), 30*time.Minute)
	defer cancel()
	started := time.Now().UTC()
	supplier := suite.Target{BaseURL: run.BaseURL, APIKey: run.APIKey, Model: run.Model}
	official := suite.Target{BaseURL: input.BaseURL, APIKey: officialKey, Model: input.Model}
	evidence := evaluateGLMPair(ctx, test, supplier, official, media, suite.NewNoRedirectClient(), suite.NewBoundClient(officialProfileDial))
	result := officialComparison{RunID: run.ID, CaseID: test.ID, Model: run.Model, StartedAt: started, Protocol: "chat",
		Status: glmComparisonStatus(evidence.Official.Status, evidence.Supplier.Status), GLM: &evidence,
		Differences: []string{"使用同一细则和素材。工具返回、历史消息及唯一 Request ID 按各自线路生成并分别留档。"}}
	if err := m.db.Create(&result).Error; err != nil {
		module.Fail(c, service.DBError(err))
		return
	}
	c.JSON(http.StatusCreated, result)
}

func evaluateGLMPair(ctx context.Context, test suite.Case, supplier, official suite.Target, media func(string) string, supplierClient, officialClient *suite.Client) glmComparisonEvidence {
	return glmComparisonEvidence{OfficialModel: official.Model, OfficialBase: official.BaseURL,
		Supplier: evaluateGLMSide(ctx, test, supplier, media, supplierClient, supplier.APIKey, official.APIKey),
		Official: evaluateGLMSide(ctx, test, official, media, officialClient, supplier.APIKey, official.APIKey)}
}

func evaluateGLMSide(ctx context.Context, test suite.Case, t suite.Target, media func(string) string, client *suite.Client, secrets ...string) suite.Outcome {
	out := test.Run(&suite.CaseCtx{Context: ctx, Client: client, Target: t, MediaURL: media, CheckControl: ctx.Err})
	for i := range out.Evidence {
		result := &out.Evidence[i].Result
		if result.RequestID == "" {
			result.RequestID = glmBodyRequestID(result.Raw)
		}
	}
	// Keep all evidence fields, including nested Raw and Request, free of either credential.
	payload, err := json.Marshal(out)
	if err != nil {
		return suite.Outcome{Status: suite.StatusSkipped, Summary: "证据序列化失败"}
	}
	for _, secret := range secrets {
		if secret == "" {
			continue
		}
		s, _ := json.Marshal(secret)
		payload = []byte(strings.ReplaceAll(string(payload), string(s[1:len(s)-1]), "[REDACTED]"))
	}
	if json.Unmarshal(payload, &out) != nil {
		return suite.Outcome{Status: suite.StatusSkipped, Summary: "证据脱敏失败"}
	}
	return out
}

func glmBodyRequestID(raw string) string {
	read := func(body string) string {
		var envelope struct {
			RequestID string `json:"request_id"`
		}
		_ = json.Unmarshal([]byte(body), &envelope)
		return envelope.RequestID
	}
	if id := read(raw); id != "" {
		return id
	}
	for _, line := range strings.Split(raw, "\n") {
		if body, ok := strings.CutPrefix(strings.TrimSpace(line), "data:"); ok {
			if id := read(strings.TrimSpace(body)); id != "" {
				return id
			}
		}
	}
	return ""
}
