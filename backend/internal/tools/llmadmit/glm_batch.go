package llmadmit

import (
	"context"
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

type glmBatch struct {
	ID            uint      `json:"id"`
	UserID        uint      `gorm:"index" json:"-"`
	RunID         string    `gorm:"index" json:"run_id"`
	State         string    `json:"state"`
	CaseIDs       []string  `gorm:"serializer:json" json:"case_ids"`
	Current       string    `json:"current_case"`
	Phase         string    `json:"phase"`
	ProfileDigest string    `json:"-"`
	CreatedAt     time.Time `json:"created_at"`
}

type glmBatchCaseView struct {
	CaseID   string `json:"case_id"`
	Status   string `json:"status"`
	Supplier string `json:"supplier"`
	Official string `json:"official"`
}

func glmBatchCases(mode string, picked []string) ([]suite.Case, error) {
	if mode != "default" && mode != "all" && mode != "selected" {
		return nil, errors.New("请选择默认、全部或自定义范围")
	}
	want := map[string]bool{}
	if mode == "selected" {
		for _, id := range picked {
			want[id] = true
		}
	}
	cases := []suite.Case{}
	for _, item := range glm54.Suite().Cases {
		if item.Disabled || strings.HasPrefix(item.ID, "GLM-B-") {
			continue
		}
		if mode == "all" || mode == "default" && !item.DefaultSkip || want[item.ID] {
			cases = append(cases, item)
			delete(want, item.ID)
		}
	}
	if len(cases) == 0 || len(want) != 0 {
		return nil, errors.New("选中范围为空或含不可执行用例")
	}
	return cases, nil
}

func (m *Module) glmBatchSource(c *gin.Context) (Run, uint, bool) {
	run, ok := m.findRun(c)
	if !ok {
		return run, 0, false
	}
	user := module.CurrentUser(c)
	if user == nil {
		module.Fail(c, service.Problem(403, "请登录后使用批量对照"))
		return run, 0, false
	}
	if run.Suite != "glm-5.4-v1" || (run.Status != runSucceeded && run.Status != runFailed && run.Status != runAborted) {
		module.Fail(c, service.Problem(409, "批量对照需要一个已结束的 GLM-5.4 任务"))
		return run, 0, false
	}
	return run, user.ID, true
}

func (m *Module) readGLMBatch(c *gin.Context) {
	run, user, ok := m.glmBatchSource(c)
	if !ok {
		return
	}
	q := m.db.Where("user_id = ? AND run_id = ?", user, run.ID)
	if id := c.Query("id"); id != "" {
		q = q.Where("id = ?", id)
	} else {
		q = q.Order("id DESC")
	}
	var batch glmBatch
	if err := q.First(&batch).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			c.JSON(200, gin.H{"batch": nil})
			return
		}
		module.Fail(c, service.DBError(err))
		return
	}
	views := []glmBatchCaseView{}
	if err := m.db.Model(&officialComparison{}).Where("batch_id = ?", batch.ID).Order("id").
		Select("case_id, status, json_extract(glm, '$.supplier.status') as supplier, json_extract(glm, '$.official.status') as official").
		Scan(&views).Error; err != nil {
		module.Fail(c, service.DBError(err))
		return
	}
	counts := map[string]int{}
	done, supplierFailed, officialFailed := 0, 0, 0
	for _, row := range views {
		if row.Status != "" {
			counts[row.Status]++
			done++
		}
		if row.Supplier == suite.StatusFailed {
			supplierFailed++
		}
		if row.Official == suite.StatusFailed {
			officialFailed++
		}
	}
	result := gin.H{"batch": batch, "cases": views, "summary": counts, "done": done, "supplier_failed": supplierFailed, "official_failed": officialFailed, "supplier_model": run.Model}
	if c.Query("evidence") == "1" {
		var rows []officialComparison
		if err := m.db.Where("batch_id = ?", batch.ID).Order("id").Find(&rows).Error; err != nil {
			module.Fail(c, service.DBError(err))
			return
		}
		result["evidence"] = rows
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(200, result)
}

func (m *Module) glmBatchTargets(c *gin.Context, run Run) (suite.Target, suite.Target, string, error) {
	profile, err := m.glmOfficialProfile(c)
	if err != nil {
		return suite.Target{}, suite.Target{}, "", err
	}
	key, err := m.decryptOfficialKey(profile)
	input := officialProfileInput{Provider: profile.Provider, BaseURL: profile.BaseURL, Model: profile.Model, Key: key}
	if err != nil || key == "" || input.validate() != nil || run.APIKey == "" || run.APIKey == key ||
		strings.Contains(run.BaseURL, key) || strings.Contains(input.BaseURL, run.APIKey) || strings.Contains(input.Model, run.APIKey) ||
		strings.EqualFold(strings.TrimRight(run.BaseURL, "/"), input.BaseURL) {
		return suite.Target{}, suite.Target{}, "", errors.New("请配置独立的官方与供应商端点及凭据")
	}
	digest := sha256Of(string(profile.Encrypted) + "\n" + input.BaseURL + "\n" + input.Model)
	return suite.Target{BaseURL: run.BaseURL, APIKey: run.APIKey, Model: run.Model},
		suite.Target{BaseURL: input.BaseURL, APIKey: key, Model: input.Model}, digest, nil
}

func (m *Module) claimGLMBatch(c *gin.Context, run Run, user uint) (func(), bool) {
	key := fmt.Sprintf("glm-batch/%d/%s", user, run.ID)
	if _, ok := m.activeComparisons.LoadOrStore(key, true); ok {
		module.Fail(c, service.Problem(409, "此任务已有批量对照执行中"))
		return nil, false
	}
	if !m.runner.tryComparisonSlot() {
		m.activeComparisons.Delete(key)
		module.Fail(c, service.Problem(409, "测试队列繁忙，请稍后继续"))
		return nil, false
	}
	return func() { m.activeComparisons.Delete(key); m.runner.releaseSlot(); m.runner.dispatch() }, true
}

func (m *Module) createGLMBatch(c *gin.Context) {
	run, user, ok := m.glmBatchSource(c)
	if !ok {
		return
	}
	var input struct {
		Mode    string   `json:"mode"`
		CaseIDs []string `json:"case_ids"`
	}
	if c.ShouldBindJSON(&input) != nil {
		module.Fail(c, service.Problem(400, "测试范围无效"))
		return
	}
	cases, err := glmBatchCases(input.Mode, input.CaseIDs)
	if err != nil {
		module.Fail(c, service.Problem(400, err.Error()))
		return
	}
	supplier, official, digest, err := m.glmBatchTargets(c, run)
	if err != nil {
		module.Fail(c, service.Problem(409, "请在官方配置中保存有效的个人基准，并确认供应商凭据"))
		return
	}
	release, ok := m.claimGLMBatch(c, run, user)
	if !ok {
		return
	}
	var unfinished int64
	if err := m.db.Model(&glmBatch{}).Where("user_id = ? AND run_id = ? AND state <> ?", user, run.ID, "completed").Count(&unfinished).Error; err != nil || unfinished > 0 {
		release()
		module.Fail(c, service.Problem(409, "已有未完成的批量对照，请继续原任务"))
		return
	}
	batch := glmBatch{UserID: user, RunID: run.ID, State: "running", ProfileDigest: digest}
	for _, item := range cases {
		batch.CaseIDs = append(batch.CaseIDs, item.ID)
	}
	if err := m.db.Create(&batch).Error; err != nil {
		release()
		module.Fail(c, service.DBError(err))
		return
	}
	go m.runGLMBatch(batch, run, cases, supplier, official, release)
	c.JSON(http.StatusAccepted, batch)
}

func (m *Module) controlGLMBatch(c *gin.Context) {
	run, user, ok := m.glmBatchSource(c)
	if !ok {
		return
	}
	var batch glmBatch
	if err := m.db.Where("id = ? AND user_id = ? AND run_id = ?", c.Param("bid"), user, run.ID).First(&batch).Error; err != nil {
		module.Fail(c, service.DBError(err))
		return
	}
	if c.Param("action") == "pause" {
		result := m.db.Model(&batch).Where("state = ?", "running").Update("state", "pausing")
		if result.Error != nil || result.RowsAffected != 1 {
			module.Fail(c, service.Problem(409, "任务当前不可暂停"))
			return
		}
		c.JSON(200, gin.H{"state": "pausing"})
		return
	}
	if c.Param("action") != "resume" || batch.State != "paused" && batch.State != "interrupted" {
		module.Fail(c, service.Problem(409, "任务当前不可继续"))
		return
	}
	supplier, official, digest, err := m.glmBatchTargets(c, run)
	if err != nil || digest != batch.ProfileDigest {
		module.Fail(c, service.Problem(409, "官方配置已变更或不可用，无法沿用原基准继续"))
		return
	}
	cases, err := glmBatchCases("selected", batch.CaseIDs)
	if err != nil {
		module.Fail(c, service.Problem(409, "原测试范围已不可用"))
		return
	}
	release, ok := m.claimGLMBatch(c, run, user)
	if !ok {
		return
	}
	result := m.db.Model(&batch).Where("state IN ?", []string{"paused", "interrupted"}).Update("state", "running")
	if result.Error != nil || result.RowsAffected != 1 {
		release()
		module.Fail(c, service.Problem(409, "任务已被其他执行器领取"))
		return
	}
	go m.runGLMBatch(batch, run, cases, supplier, official, release)
	c.JSON(http.StatusAccepted, gin.H{"state": "running"})
}

func (m *Module) runGLMBatch(batch glmBatch, run Run, cases []suite.Case, supplier, official suite.Target, release func()) {
	defer release()
	supplierClient, officialClient := suite.NewNoRedirectClient(), suite.NewBoundClient(officialProfileDial)
	media := func(name string) string {
		if m.runner.origin == "" || run.MediaToken == "" {
			return ""
		}
		return fmt.Sprintf("%s/api/tools/llm-admission/pub/media/%s/%s", m.runner.origin, run.MediaToken, name)
	}
	evaluate := func(item suite.Case, side string) suite.Outcome {
		target, client := supplier, supplierClient
		if side == "official" {
			target, client = official, officialClient
		}
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Minute)
		defer cancel()
		return evaluateGLMSide(ctx, item, target, media, client, supplier.APIKey, official.APIKey)
	}
	if err := m.executeGLMBatch(batch, run.Model, official, cases, evaluate); err != nil {
		m.db.Model(&glmBatch{}).Where("id = ? AND state IN ?", batch.ID, []string{"running", "pausing"}).Update("state", "interrupted")
	}
}

func (m *Module) executeGLMBatch(batch glmBatch, supplierModel string, official suite.Target, cases []suite.Case, evaluate func(suite.Case, string) suite.Outcome) error {
	job := func() *gorm.DB { return m.db.Model(&glmBatch{}).Where("id = ?", batch.ID) }
	for _, item := range cases {
		var current glmBatch
		if err := m.db.Select("state").First(&current, batch.ID).Error; err != nil {
			return err
		}
		if current.State == "pausing" {
			return job().Updates(map[string]any{"state": "paused", "phase": ""}).Error
		}
		if current.State != "running" {
			return nil
		}
		var row officialComparison
		err := m.db.Where("batch_id = ? AND case_id = ?", batch.ID, item.ID).First(&row).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			row = officialComparison{BatchID: batch.ID, RunID: batch.RunID, CaseID: item.ID, Model: supplierModel, Protocol: "chat",
				StartedAt: time.Now().UTC(), GLM: &glmComparisonEvidence{OfficialModel: official.Model, OfficialBase: official.BaseURL}}
			if err = m.db.Create(&row).Error; err != nil {
				return err
			}
		} else if err != nil {
			return err
		}
		if row.Status != "" {
			continue
		}
		for _, side := range []string{"supplier", "official"} {
			out := &row.GLM.Supplier
			if side == "official" {
				out = &row.GLM.Official
			}
			if out.Status != "" {
				continue
			}
			if err = job().Updates(map[string]any{"current": item.ID, "phase": side}).Error; err != nil {
				return err
			}
			if row.GLM.InFlight == side {
				*out = suite.Outcome{Status: suite.StatusSkipped, Summary: "上次中断时请求可能已计费，执行结果无法确认，未自动重发"}
			} else {
				row.GLM.InFlight = side
				if err = m.db.Save(&row).Error; err != nil {
					return err
				}
				*out = evaluate(item, side)
			}
			row.GLM.InFlight = ""
			if err = m.db.Save(&row).Error; err != nil {
				return err
			}
		}
		row.Status = glmComparisonStatus(row.GLM.Official.Status, row.GLM.Supplier.Status)
		if err = m.db.Save(&row).Error; err != nil {
			return err
		}
	}
	return job().Updates(map[string]any{"state": "completed", "current": "", "phase": ""}).Error
}
